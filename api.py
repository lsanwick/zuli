"""
FastAPI server for Zuli smartplug control
"""
import asyncio
from datetime import datetime, time
from typing import List, Optional
from fastapi import FastAPI, HTTPException, BackgroundTasks
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
from pydantic import BaseModel
import zcs
import smartplug
from bleak import BleakScanner, BleakClient

app = FastAPI(title="Zuli Smartplug API", version="1.0.0")

# Enable CORS for frontend
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Global device management
devices: dict[str, BleakClient] = {}
discovery_task: Optional[asyncio.Task] = None

# Pydantic models for request/response
class DeviceInfo(BaseModel):
    address: str
    connected: bool

class TurnOnRequest(BaseModel):
    brightness: int = 0
    devices: List[str] = []

class TurnOffRequest(BaseModel):
    devices: List[str] = []

class SetModeRequest(BaseModel):
    mode: str  # "dimmable" or "appliance"
    devices: List[str] = []

class AddScheduleRequest(BaseModel):
    weekdays: str = "1111111"  # 7-digit string
    time: str  # HH:MM:SS format
    action: str  # "on" or "off"
    devices: List[str] = []

class RemoveScheduleRequest(BaseModel):
    schedule_id: int
    devices: List[str] = []

class ScheduleResponse(BaseModel):
    id: int
    schedule_id: int
    action: str
    time: str
    weekdays: List[bool]
    enabled: bool
    description: str

class PowerReading(BaseModel):
    current_amps: str
    power_watts: str
    power_factor: int
    voltage_volts: str

def filter_devices(addresses: List[str]) -> List[BleakClient]:
    """Filter devices by address (empty list returns all)"""
    if len(addresses) == 0:
        return list(devices.values())

    filtered = []
    for addr in addresses:
        for k, v in devices.items():
            if k.startswith(addr):
                filtered.append(v)
    return filtered

async def discover_devices():
    """Background task to discover and connect to Zuli devices"""
    global devices
    while True:
        try:
            async with BleakScanner() as scanner:
                connect_tasks = set()
                async for (device, advertisement_data) in scanner.advertisement_data():
                    if advertisement_data.local_name == zcs.ZULI_LOCAL_NAME:
                        if device.address not in devices:
                            client = BleakClient(device)
                            devices[device.address] = client
                            task = asyncio.create_task(client.connect())
                            connect_tasks.add(task)
                            task.add_done_callback(connect_tasks.discard)
        except Exception as e:
            # Log error and continue scanning
            print(f"Discovery error: {e}")
            await asyncio.sleep(5)  # Wait before retrying

@app.on_event("startup")
async def startup_event():
    """Start device discovery on startup"""
    global discovery_task
    discovery_task = asyncio.create_task(discover_devices())

@app.on_event("shutdown")
async def shutdown_event():
    """Disconnect all devices on shutdown"""
    global discovery_task
    if discovery_task:
        discovery_task.cancel()
    await asyncio.gather(
        *[client.disconnect() for client in devices.values()],
        return_exceptions=True
    )

@app.get("/")
async def root():
    """Serve the frontend"""
    return FileResponse("frontend/index.html")

# Mount static files for frontend assets (must be after root route)
app.mount("/static", StaticFiles(directory="frontend/static"), name="static")

@app.get("/api/devices")
async def get_devices() -> List[DeviceInfo]:
    """Get list of all discovered devices"""
    return [
        DeviceInfo(
            address=address,
            connected=client.is_connected if hasattr(client, 'is_connected') else True
        )
        for address, client in devices.items()
    ]

@app.post("/api/devices/discover")
async def start_discovery(background_tasks: BackgroundTasks):
    """Manually trigger device discovery"""
    background_tasks.add_task(discover_devices)
    return {"message": "Discovery started"}

@app.post("/api/on")
async def turn_on(request: TurnOnRequest):
    """Turn on smartplug(s)"""
    if not devices:
        raise HTTPException(status_code=404, detail="No devices connected")

    target_devices = filter_devices(request.devices)
    if not target_devices:
        raise HTTPException(status_code=404, detail="No matching devices found")

    results = []
    errors = []
    async for response in smartplug.on(target_devices, request.brightness):
        if isinstance(response, bytearray):
            status_code, status_name = zcs.check_response_status(response)
            if status_code == zcs.STATUS_SUCCESS:
                results.append({"status": "success", "response": response.hex()})
            else:
                errors.append(f"Device error: {status_name} (0x{status_code:02x})")
                results.append({"status": "error", "status_code": status_code, "status_name": status_name, "response": response.hex()})
        else:
            results.append({"status": "success", "response": str(response)})

    if errors:
        raise HTTPException(status_code=400, detail="; ".join(errors))

    return {"message": f"Turned on {len(target_devices)} device(s)", "results": results}

@app.post("/api/off")
async def turn_off(request: TurnOffRequest):
    """Turn off smartplug(s)"""
    if not devices:
        raise HTTPException(status_code=404, detail="No devices connected")

    target_devices = filter_devices(request.devices)
    if not target_devices:
        raise HTTPException(status_code=404, detail="No matching devices found")

    results = []
    errors = []
    async for response in smartplug.off(target_devices):
        if isinstance(response, bytearray):
            status_code, status_name = zcs.check_response_status(response)
            if status_code == zcs.STATUS_SUCCESS:
                results.append({"status": "success", "response": response.hex()})
            else:
                errors.append(f"Device error: {status_name} (0x{status_code:02x})")
                results.append({"status": "error", "status_code": status_code, "status_name": status_name, "response": response.hex()})
        else:
            results.append({"status": "success", "response": str(response)})

    if errors:
        raise HTTPException(status_code=400, detail="; ".join(errors))

    return {"message": f"Turned off {len(target_devices)} device(s)", "results": results}

@app.post("/api/mode")
async def set_mode(request: SetModeRequest):
    """Set mode (dimmable or appliance)"""
    if not devices:
        raise HTTPException(status_code=404, detail="No devices connected")

    if request.mode not in ["dimmable", "appliance"]:
        raise HTTPException(status_code=400, detail="Mode must be 'dimmable' or 'appliance'")

    target_devices = filter_devices(request.devices)
    if not target_devices:
        raise HTTPException(status_code=404, detail="No matching devices found")

    is_appliance = request.mode == "appliance"
    results = []
    errors = []
    async for response in smartplug.set_mode(target_devices, is_appliance):
        if isinstance(response, bytearray):
            status_code, status_name = zcs.check_response_status(response)
            if status_code == zcs.STATUS_SUCCESS:
                results.append({"status": "success", "response": response.hex()})
            else:
                errors.append(f"Device error: {status_name} (0x{status_code:02x})")
                results.append({"status": "error", "status_code": status_code, "status_name": status_name, "response": response.hex()})
        else:
            results.append({"status": "success", "response": str(response)})

    if errors:
        raise HTTPException(status_code=400, detail="; ".join(errors))

    return {"message": f"Set mode to {request.mode} on {len(target_devices)} device(s)", "results": results}

@app.get("/api/mode")
async def get_mode(devices_filter: Optional[str] = None):
    """Get device mode"""
    if not devices:
        raise HTTPException(status_code=404, detail="No devices connected")

    device_list = devices_filter.split(",") if devices_filter else []
    target_devices = filter_devices(device_list)
    if not target_devices:
        raise HTTPException(status_code=404, detail="No matching devices found")

    results = []
    async for response in smartplug.get_mode(target_devices):
        if response is not None:
            mode_str = "appliance" if response else "dimmable"
            results.append({"mode": mode_str, "is_appliance": response})
        else:
            results.append({"mode": "unknown", "is_appliance": None})

    return {"results": results}

@app.get("/api/power")
async def read_power(devices_filter: Optional[str] = None):
    """Read power consumption"""
    if not devices:
        raise HTTPException(status_code=404, detail="No devices connected")

    device_list = devices_filter.split(",") if devices_filter else []
    target_devices = filter_devices(device_list)
    if not target_devices:
        raise HTTPException(status_code=404, detail="No matching devices found")

    results = []
    async for response in smartplug.read_power(target_devices):
        if isinstance(response, tuple):
            results.append({
                "current_amps": response[0],
                "power_watts": response[1],
                "power_factor": response[2],
                "voltage_volts": response[3]
            })
        else:
            results.append({"response": str(response)})

    return {"results": results}

@app.get("/api/time")
async def get_time(devices_filter: Optional[str] = None):
    """Get device clock time"""
    if not devices:
        raise HTTPException(status_code=404, detail="No devices connected")

    device_list = devices_filter.split(",") if devices_filter else []
    target_devices = filter_devices(device_list)
    if not target_devices:
        raise HTTPException(status_code=404, detail="No matching devices found")

    results = []
    async for response in smartplug.get_clock(target_devices):
        results.append({"time": response.isoformat()})

    return {"results": results}

@app.post("/api/synctime")
async def sync_time(request: TurnOffRequest):
    """Sync device clock with system time"""
    if not devices:
        raise HTTPException(status_code=404, detail="No devices connected")

    target_devices = filter_devices(request.devices)
    if not target_devices:
        raise HTTPException(status_code=404, detail="No matching devices found")

    results = []
    errors = []
    async for response in smartplug.sync_clock(target_devices):
        if isinstance(response, bytearray):
            status_code, status_name = zcs.check_response_status(response)
            if status_code == zcs.STATUS_SUCCESS:
                results.append({"status": "success", "response": response.hex()})
            else:
                errors.append(f"Device error: {status_name} (0x{status_code:02x})")
                results.append({"status": "error", "status_code": status_code, "status_name": status_name, "response": response.hex()})
        else:
            results.append({"status": "success", "response": str(response)})

    if errors:
        raise HTTPException(status_code=400, detail="; ".join(errors))

    return {"message": f"Synced time on {len(target_devices)} device(s)", "results": results}

@app.get("/api/version")
async def get_version(devices_filter: Optional[str] = None):
    """Get firmware version (raw bytes)"""
    if not devices:
        raise HTTPException(status_code=404, detail="No devices connected")

    device_list = devices_filter.split(",") if devices_filter else []
    target_devices = filter_devices(device_list)
    if not target_devices:
        raise HTTPException(status_code=404, detail="No matching devices found")

    results = []
    async for response in smartplug.get_version(target_devices):
        # Response is now a dict with command, status, status_name, version_bytes, and version_string
        version_bytes = response["version_bytes"]
        results.append({
            "command": response["command"],
            "command_hex": f"0x{response['command']:02x}" if response["command"] is not None else None,
            "status": response["status"],
            "status_hex": f"0x{response['status']:02x}" if response["status"] is not None else None,
            "status_name": response["status_name"],
            "version_hex": version_bytes.hex(),
            "version_bytes": list(version_bytes),
            "version_length": len(version_bytes),
            "version_string": response.get("version_string")
        })

    return {"results": results}

@app.get("/api/schedules")
async def get_schedules(devices_filter: Optional[str] = None):
    """Get all schedules from device(s)"""
    if not devices:
        raise HTTPException(status_code=404, detail="No devices connected")

    device_list = devices_filter.split(",") if devices_filter else []
    target_devices = filter_devices(device_list)
    if not target_devices:
        raise HTTPException(status_code=404, detail="No matching devices found")

    # Get schedules from first device (schedules are per-device)
    results = []
    async for schedule in smartplug.get_client_schedules(target_devices):
        results.append({
            "id": schedule.id,
            "schedule_id": schedule.schedule_id,
            "action": "on" if schedule.action == zcs.Schedule.ACTION_ON else "off",
            "time": schedule.time.isoformat(),
            "weekdays": schedule.weekdays,
            "enabled": schedule.enabled,
            "description": str(schedule)
        })

    return {"results": results}

@app.post("/api/schedules/add")
async def add_schedule(request: AddScheduleRequest):
    """Add a schedule"""
    if not devices:
        raise HTTPException(status_code=404, detail="No devices connected")

    if request.action not in ["on", "off"]:
        raise HTTPException(status_code=400, detail="Action must be 'on' or 'off'")

    if len(request.weekdays) != 7 or not all(c in "01" for c in request.weekdays):
        raise HTTPException(status_code=400, detail="Weekdays must be a 7-digit string of 0s and 1s")

    try:
        schedule_time = time.fromisoformat(request.time)
    except ValueError:
        raise HTTPException(status_code=400, detail="Time must be in HH:MM:SS format")

    target_devices = filter_devices(request.devices)
    if not target_devices:
        raise HTTPException(status_code=404, detail="No matching devices found")

    weekdays_bool = [c == '1' for c in request.weekdays]
    schedule = zcs.Schedule(
        time=schedule_time,
        weekdays=weekdays_bool,
        action=zcs.Schedule.ACTION_OFF if request.action == "off" else zcs.Schedule.ACTION_ON
    )

    results = []
    errors = []
    async for response in smartplug.add_schedule(target_devices, schedule):
        if isinstance(response, bytearray):
            status_code, status_name = zcs.check_response_status(response)
            if status_code == zcs.STATUS_SUCCESS:
                results.append({"status": "success", "response": response.hex()})
            else:
                errors.append(f"Device error: {status_name} (0x{status_code:02x})")
                results.append({"status": "error", "status_code": status_code, "status_name": status_name, "response": response.hex()})
        else:
            results.append({"status": "success", "response": str(response)})

    if errors:
        raise HTTPException(status_code=400, detail="; ".join(errors))

    return {"message": f"Added schedule to {len(target_devices)} device(s)", "results": results}

@app.post("/api/schedules/remove")
async def remove_schedule(request: RemoveScheduleRequest):
    """Remove a schedule by schedule_id"""
    if not devices:
        raise HTTPException(status_code=404, detail="No devices connected")

    target_devices = filter_devices(request.devices)
    if not target_devices:
        raise HTTPException(status_code=404, detail="No matching devices found")

    # Find the schedule by schedule_id
    schedule_found = None
    async for schedule in smartplug.get_client_schedules(target_devices):
        if schedule.schedule_id == request.schedule_id:
            schedule_found = schedule
            break

    if not schedule_found:
        raise HTTPException(status_code=404, detail=f"Schedule with ID {request.schedule_id} not found")

    # Remove the schedule using the schedule object
    results = []
    errors = []
    async for response in smartplug.remove_schedule_by_object(target_devices, schedule_found):
        if isinstance(response, bytearray):
            status_code, status_name = zcs.check_response_status(response)
            if status_code == zcs.STATUS_SUCCESS:
                results.append({"status": "success", "response": response.hex()})
            else:
                errors.append(f"Device error: {status_name} (0x{status_code:02x})")
                results.append({"status": "error", "status_code": status_code, "status_name": status_name, "response": response.hex()})
        else:
            results.append({"status": "success", "response": str(response)})

    if errors:
        raise HTTPException(status_code=400, detail="; ".join(errors))

    return {"message": f"Removed schedule {request.schedule_id} from {len(target_devices)} device(s)", "results": results}

