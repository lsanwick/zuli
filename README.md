This project intends to reconstruct and document the protocol used to interact with Zuli smartplugs,
additionally providing a Python utility that implements this protocol. This project is mostly driven
by curiosity, though it is published with the hope that someone might find realistic use out of the
work that I have done.

## About Zuli smartplugs

Zuli smartplugs were announced
on Kickstarter in 2015 with an iOS app announced at launch and an Android app promised shortly
thereafter. The company has recently discontinued support for both apps, though it is still possible
to use their smartplugs since they operate locally using Bluetooth.

## Setup

### Prerequisites

- Python 3.7 or higher
- Bluetooth adapter (for macOS, Linux, or Windows)
- A Zuli smartplug

### Installation

1. Clone or navigate to this repository:
   ```bash
   cd zuli
   ```

2. Create and activate a virtual environment (if not already created):
   ```bash
   python3 -m venv venv
   source venv/bin/activate  # On macOS/Linux
   # or
   venv\Scripts\activate  # On Windows
   ```

3. Install dependencies:
   ```bash
   pip install -r requirements.txt
   ```

## Usage

### Web Interface (Recommended)

Start the API server:

```bash
uvicorn api:app --reload --host 0.0.0.0 --port 8000
```

Then open your browser and navigate to `http://localhost:8000` to access the web interface.

The web interface provides:
- Device discovery and management
- Power controls (on/off with brightness)
- Mode settings (dimmable/appliance)
- Power consumption readings
- Clock synchronization
- Schedule management

### CLI Application

Run the interactive CLI application:

```bash
python3 zuli.py
```

The application will automatically scan for and connect to Zuli smartplugs in the background. Once ready, you'll see a prompt (`>>>`) where you can enter commands.

### Available Commands

- `devices` - List all connected device addresses
- `on [brightness]` - Turn on the plug (brightness 0-100, optional)
- `off` - Turn off the plug
- `mode [dimmable|appliance]` - Set the plug mode
- `power` - Read current power consumption
- `time` - Get the plug's current time
- `synctime` - Sync the plug's clock with your system time
- `schedules` - List all schedules on the plug
- `add_schedule <weekdays> <time> <action>` - Add a schedule (weekdays: 7-digit string like "1111111", time: HH:MM:SS, action: on/off)
- `remove_schedule <id>` - Remove a schedule by ID
- `quit` - Exit the application

### Examples

```bash
# Turn on all connected plugs
>>> on

# Turn on at 50% brightness
>>> on 50

# Turn off
>>> off

# Set to appliance mode
>>> mode appliance

# Read power consumption
>>> power

# List connected devices
>>> devices

# Add a schedule to turn on every day at 8:00 AM
>>> add_schedule 1111111 08:00:00 on

# View all schedules
>>> schedules
```

### Device Filtering

You can target specific devices by providing partial addresses:

```bash
# Turn on only devices starting with "AA:BB:CC"
>>> on -d AA:BB:CC
```

## API Usage

The API server provides REST endpoints for programmatic control:

### Endpoints

- `GET /api/devices` - List all discovered devices
- `POST /api/devices/discover` - Manually trigger device discovery
- `POST /api/on` - Turn on device(s) (body: `{"brightness": 0-100, "devices": []}`)
- `POST /api/off` - Turn off device(s) (body: `{"devices": []}`)
- `POST /api/mode` - Set mode (body: `{"mode": "dimmable"|"appliance", "devices": []}`)
- `GET /api/power?devices_filter=ADDRESS` - Read power consumption
- `GET /api/time?devices_filter=ADDRESS` - Get device clock time
- `POST /api/synctime` - Sync device clock (body: `{"devices": []}`)
- `GET /api/schedules?devices_filter=ADDRESS` - Get all schedules
- `POST /api/schedules/add` - Add schedule (body: `{"weekdays": "1111111", "time": "HH:MM:SS", "action": "on"|"off", "devices": []}`)
- `POST /api/schedules/remove` - Remove schedule (body: `{"schedule_id": 1, "devices": []}`)

### API Documentation

When the API server is running, interactive API documentation is available at:
- Swagger UI: `http://localhost:8000/docs`
- ReDoc: `http://localhost:8000/redoc`

### Example API Usage

```bash
# Turn on all devices at 50% brightness
curl -X POST http://localhost:8000/api/on \
  -H "Content-Type: application/json" \
  -d '{"brightness": 50}'

# Turn off specific device
curl -X POST http://localhost:8000/api/off \
  -H "Content-Type: application/json" \
  -d '{"devices": ["AA:BB:CC:DD:EE:FF"]}'

# Read power consumption
curl http://localhost:8000/api/power

# Get schedules
curl http://localhost:8000/api/schedules
```

## Troubleshooting

- **Bluetooth permissions**: On macOS, ensure Terminal/Python has Bluetooth permissions in System Preferences > Security & Privacy > Privacy > Bluetooth
- **No devices found**: Make sure your Zuli plug is powered on and in range
- **Connection issues**: Try restarting the application or power cycling the plug
