const API_BASE = '/api';
let selectedDevice = null; // Single selected device address
let deviceModes = {}; // Track mode for each device: 'appliance' or 'dimmable'
let allDevices = []; // Store all available devices

// Utility functions
function showStatus(message, type = 'info') {
    const statusEl = document.getElementById('statusMessage');
    statusEl.textContent = message;
    const colors = {
        success: 'bg-green-500 text-white',
        error: 'bg-red-500 text-white',
        info: 'bg-blue-500 text-white'
    };
    statusEl.className = `fixed bottom-4 right-4 px-4 py-3 rounded shadow-lg transition-opacity duration-300 z-50 max-w-sm ${colors[type] || colors.info} opacity-100`;
    setTimeout(() => {
        statusEl.classList.remove('opacity-100');
        statusEl.classList.add('opacity-0');
    }, 3000);
}

async function apiCall(endpoint, options = {}) {
    try {
        const response = await fetch(`${API_BASE}${endpoint}`, {
            headers: {
                'Content-Type': 'application/json',
                ...options.headers
            },
            ...options
        });

        if (!response.ok) {
            const error = await response.json();
            throw new Error(error.detail || 'Request failed');
        }

        return await response.json();
    } catch (error) {
        showStatus(`Error: ${error.message}`, 'error');
        throw error;
    }
}

// Refresh all state for the selected device
async function refreshDeviceState() {
    if (!selectedDevice) {
        // Clear all state when no device is selected
        document.getElementById('powerResults').innerHTML = '';
        document.getElementById('timeResults').innerHTML = '';
        document.getElementById('schedulesList').innerHTML = '<p class="text-sm text-gray-600">Select a device to view schedules</p>';
        return;
    }

    // Fetch device mode
    try {
        const modeResult = await apiCall(`/mode?devices_filter=${selectedDevice}`);
        if (modeResult.results && modeResult.results.length > 0) {
            const mode = modeResult.results[0].mode;
            deviceModes[selectedDevice] = mode;
            updateBrightnessForMode();
            updateModeButtons(mode);
        }
    } catch (error) {
        console.error('Failed to fetch mode:', error);
    }

    // Check if device is on/off via power reading
    try {
        const powerResult = await apiCall(`/power?devices_filter=${selectedDevice}`);
        if (powerResult.results && powerResult.results.length > 0) {
            const power = powerResult.results[0];
            // Parse power value to determine if on/off
            const powerValue = parseFloat(power.power_watts.replace(' watts', ''));
            updatePowerState(powerValue > 0);
        }
    } catch (error) {
        console.error('Failed to fetch power state:', error);
    }

    // Refresh schedules with retry logic
    await loadSchedulesWithRetry();
}

function updateModeButtons(mode) {
    const btnAppliance = document.getElementById('btnAppliance');
    const btnDimmable = document.getElementById('btnDimmable');

    if (mode === 'appliance') {
        btnAppliance.classList.remove('bg-gray-500');
        btnAppliance.classList.add('bg-purple-600');
        btnDimmable.classList.remove('bg-purple-600');
        btnDimmable.classList.add('bg-gray-500');
    } else if (mode === 'dimmable') {
        btnDimmable.classList.remove('bg-gray-500');
        btnDimmable.classList.add('bg-purple-600');
        btnAppliance.classList.remove('bg-purple-600');
        btnAppliance.classList.add('bg-gray-500');
    }
}

function updatePowerState(isOn) {
    const btnOn = document.getElementById('btnOn');
    const btnOff = document.getElementById('btnOff');

    if (isOn) {
        btnOn.classList.remove('bg-purple-600');
        btnOn.classList.add('bg-green-600');
        btnOff.classList.remove('bg-red-600');
        btnOff.classList.add('bg-gray-400');
    } else {
        btnOff.classList.remove('bg-gray-400');
        btnOff.classList.add('bg-red-600');
        btnOn.classList.remove('bg-green-600');
        btnOn.classList.add('bg-purple-600');
    }
}

// Load schedules with retry logic
async function loadSchedulesWithRetry(maxRetries = 3, delay = 2000) {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
            await loadSchedules();
            return; // Success, exit retry loop
        } catch (error) {
            if (attempt < maxRetries) {
                console.log(`Schedule load attempt ${attempt} failed, retrying in ${delay}ms...`);
                await new Promise(resolve => setTimeout(resolve, delay));
            } else {
                console.error('Failed to load schedules after retries:', error);
                const schedulesList = document.getElementById('schedulesList');
                schedulesList.innerHTML = '<p class="text-sm text-yellow-600">Schedules not yet available. Please try again in a moment.</p>';
            }
        }
    }
}

// Update brightness slider based on device mode
function updateBrightnessForMode() {
    const brightnessSlider = document.getElementById('brightness');
    const brightnessValue = document.getElementById('brightnessValue');

    if (!selectedDevice) {
        brightnessSlider.disabled = true;
        brightnessSlider.classList.add('opacity-50', 'cursor-not-allowed');
        return;
    }

    const isApplianceMode = deviceModes[selectedDevice] === 'appliance';

    if (isApplianceMode) {
        brightnessSlider.value = 100;
        brightnessValue.textContent = '100%';
        brightnessSlider.disabled = true;
        brightnessSlider.classList.add('opacity-50', 'cursor-not-allowed');
    } else {
        brightnessSlider.disabled = false;
        brightnessSlider.classList.remove('opacity-50', 'cursor-not-allowed');
    }
}

// Device management
async function loadDevices() {
    try {
        const data = await apiCall('/devices');
        allDevices = data;
        const deviceSelector = document.getElementById('deviceSelector');
        const currentSelection = deviceSelector.value;

        // Clear existing options except the first one
        deviceSelector.innerHTML = '<option value="">-- Select a device --</option>';

        if (data.length === 0) {
            deviceSelector.innerHTML = '<option value="">No devices found</option>';
            updateDeviceStatus(null);
            return;
        }

        // Add devices to selector
        data.forEach(device => {
            const option = document.createElement('option');
            option.value = device.address;
            option.textContent = `${device.address} ${device.connected ? '✓' : '✗'}`;
            deviceSelector.appendChild(option);
        });

        // Restore selection if it still exists
        if (currentSelection && data.some(d => d.address === currentSelection)) {
            deviceSelector.value = currentSelection;
            selectedDevice = currentSelection;
        } else if (data.length > 0 && !selectedDevice) {
            // Auto-select first device if none selected
            deviceSelector.value = data[0].address;
            selectedDevice = data[0].address;
        }

        updateDeviceStatus(selectedDevice ? data.find(d => d.address === selectedDevice) : null);

        // Refresh state if device is selected
        if (selectedDevice) {
            await refreshDeviceState();
        }
    } catch (error) {
        console.error('Failed to load devices:', error);
    }
}

function updateDeviceStatus(device) {
    const statusEl = document.getElementById('deviceStatus');
    if (!device) {
        statusEl.textContent = 'No device selected';
        statusEl.className = 'mt-2 text-xs text-gray-500';
        return;
    }

    if (device.connected) {
        statusEl.textContent = `✓ Connected`;
        statusEl.className = 'mt-2 text-xs text-green-600 font-medium';
    } else {
        statusEl.textContent = `✗ Disconnected`;
        statusEl.className = 'mt-2 text-xs text-red-600 font-medium';
    }
}

// Handle device selection change
document.getElementById('deviceSelector').addEventListener('change', async (e) => {
    selectedDevice = e.target.value || null;
    const device = selectedDevice ? allDevices.find(d => d.address === selectedDevice) : null;
    updateDeviceStatus(device);
    updateBrightnessForMode();

    if (selectedDevice) {
        await refreshDeviceState();
    } else {
        // Clear state when no device selected
        document.getElementById('powerResults').innerHTML = '';
        document.getElementById('timeResults').innerHTML = '';
        document.getElementById('schedulesList').innerHTML = '<p class="text-sm text-gray-600">Select a device to view schedules</p>';
    }
});

function getSelectedDevices() {
    return selectedDevice ? [selectedDevice] : [];
}

// Power controls
document.getElementById('btnOn').addEventListener('click', async () => {
    if (!selectedDevice) {
        showStatus('Please select a device first', 'error');
        return;
    }

    const brightness = parseInt(document.getElementById('brightness').value);
    try {
        const result = await apiCall('/on', {
            method: 'POST',
            body: JSON.stringify({
                brightness: brightness,
                devices: getSelectedDevices()
            })
        });
        showStatus(result.message, 'success');
        // Update power state after turning on
        setTimeout(() => updatePowerState(true), 500);
    } catch (error) {
        console.error('Failed to turn on:', error);
    }
});

document.getElementById('btnOff').addEventListener('click', async () => {
    if (!selectedDevice) {
        showStatus('Please select a device first', 'error');
        return;
    }

    try {
        const result = await apiCall('/off', {
            method: 'POST',
            body: JSON.stringify({
                devices: getSelectedDevices()
            })
        });
        showStatus(result.message, 'success');
        // Update power state after turning off
        setTimeout(() => updatePowerState(false), 500);
    } catch (error) {
        console.error('Failed to turn off:', error);
    }
});

document.getElementById('brightness').addEventListener('input', (e) => {
    document.getElementById('brightnessValue').textContent = e.target.value + '%';
});

// Mode controls
document.getElementById('btnAppliance').addEventListener('click', async () => {
    if (!selectedDevice) {
        showStatus('Please select a device first', 'error');
        return;
    }

    try {
        const result = await apiCall('/mode', {
            method: 'POST',
            body: JSON.stringify({
                mode: 'appliance',
                devices: getSelectedDevices()
            })
        });
        deviceModes[selectedDevice] = 'appliance';
        updateBrightnessForMode();
        updateModeButtons('appliance');
        showStatus(result.message, 'success');
    } catch (error) {
        console.error('Failed to set mode:', error);
    }
});

document.getElementById('btnDimmable').addEventListener('click', async () => {
    if (!selectedDevice) {
        showStatus('Please select a device first', 'error');
        return;
    }

    try {
        const result = await apiCall('/mode', {
            method: 'POST',
            body: JSON.stringify({
                mode: 'dimmable',
                devices: getSelectedDevices()
            })
        });
        deviceModes[selectedDevice] = 'dimmable';
        updateBrightnessForMode();
        updateModeButtons('dimmable');
        showStatus(result.message, 'success');
    } catch (error) {
        console.error('Failed to set mode:', error);
    }
});

// Power reading
document.getElementById('btnReadPower').addEventListener('click', async () => {
    if (!selectedDevice) {
        showStatus('Please select a device first', 'error');
        return;
    }

    const resultsEl = document.getElementById('powerResults');
    resultsEl.innerHTML = '<p class="text-sm text-gray-600">Reading power...</p>';

    try {
        const result = await apiCall(`/power?devices_filter=${selectedDevice}`);

        if (result.results && result.results.length > 0) {
            const r = result.results[0];
            resultsEl.innerHTML = `
                <div class="text-xs bg-white p-2 rounded border-l-2 border-blue-500">
                    <strong>Current:</strong> ${r.current_amps}<br>
                    <strong>Power:</strong> ${r.power_watts}<br>
                    <strong>Voltage:</strong> ${r.voltage_volts}<br>
                    <strong>Power Factor:</strong> ${r.power_factor}
                </div>
            `;
        } else {
            resultsEl.innerHTML = '<p class="text-sm text-gray-600">No power data available</p>';
        }
    } catch (error) {
        resultsEl.innerHTML = '<p class="text-sm text-red-600">Failed to read power</p>';
        console.error('Failed to read power:', error);
    }
});

// Time controls
document.getElementById('btnGetTime').addEventListener('click', async () => {
    if (!selectedDevice) {
        showStatus('Please select a device first', 'error');
        return;
    }

    const resultsEl = document.getElementById('timeResults');
    resultsEl.innerHTML = '<p class="text-sm text-gray-600">Getting time...</p>';

    try {
        const result = await apiCall(`/time?devices_filter=${selectedDevice}`);

        if (result.results && result.results.length > 0) {
            resultsEl.innerHTML = `
                <div class="text-xs bg-white p-2 rounded border-l-2 border-gray-500">
                    <strong>Device Time:</strong> ${result.results[0].time}
                </div>
            `;
        } else {
            resultsEl.innerHTML = '<p class="text-sm text-gray-600">No time data available</p>';
        }
    } catch (error) {
        resultsEl.innerHTML = '<p class="text-sm text-red-600">Failed to get time</p>';
        console.error('Failed to get time:', error);
    }
});

document.getElementById('btnSyncTime').addEventListener('click', async () => {
    if (!selectedDevice) {
        showStatus('Please select a device first', 'error');
        return;
    }

    try {
        const result = await apiCall('/synctime', {
            method: 'POST',
            body: JSON.stringify({
                devices: getSelectedDevices()
            })
        });
        showStatus(result.message, 'success');
    } catch (error) {
        console.error('Failed to sync time:', error);
    }
});

// Version reading
document.getElementById('btnGetVersion').addEventListener('click', async () => {
    if (!selectedDevice) {
        showStatus('Please select a device first', 'error');
        return;
    }

    const resultsEl = document.getElementById('versionResults');
    resultsEl.innerHTML = '<p class="text-sm text-gray-600">Getting version...</p>';

    try {
        const result = await apiCall(`/version?devices_filter=${selectedDevice}`);

        if (result.results && result.results.length > 0) {
            const version = result.results[0];
            const statusColor = version.status === 0 ? 'text-green-600' : 'text-yellow-600';
            resultsEl.innerHTML = `
                <div class="text-xs bg-white p-2 rounded border-l-2 border-purple-500">
                    ${version.version_string ? `<strong>Version:</strong> ${version.version_string}<br>` : ''}
                    <strong>Command:</strong> ${version.command_hex || 'N/A'} (${version.command || 'N/A'})<br>
                    <strong>Status:</strong> <span class="${statusColor}">${version.status_hex || 'N/A'} - ${version.status_name}</span><br>
                    <strong>Version Hex:</strong> ${version.version_hex || 'N/A'}<br>
                    <strong>Version Bytes:</strong> [${version.version_bytes.join(', ') || 'N/A'}]<br>
                    <strong>Length:</strong> ${version.version_length} bytes
                </div>
            `;
        } else {
            resultsEl.innerHTML = '<p class="text-sm text-gray-600">No version data available</p>';
        }
    } catch (error) {
        resultsEl.innerHTML = '<p class="text-sm text-red-600">Failed to get version</p>';
        console.error('Failed to get version:', error);
    }
});

// Schedules
async function loadSchedules() {
    if (!selectedDevice) {
        document.getElementById('schedulesList').innerHTML = '<p class="text-sm text-gray-600">Select a device to view schedules</p>';
        return;
    }

    const schedulesList = document.getElementById('schedulesList');
    schedulesList.innerHTML = '<p class="text-sm text-gray-600">Loading schedules...</p>';

    try {
        const result = await apiCall(`/schedules?devices_filter=${selectedDevice}`);

        if (result.results && result.results.length > 0) {
            schedulesList.innerHTML = result.results.map(schedule => `
                <div class="bg-white p-3 rounded border border-gray-200 mb-2 flex justify-between items-center">
                    <div class="flex-1">
                        <div class="text-sm font-medium text-gray-700">${schedule.description}</div>
                        <div class="text-xs text-gray-500">ID: ${schedule.schedule_id} | Time: ${schedule.time}</div>
                    </div>
                    <button class="px-3 py-1 bg-red-500 text-white rounded hover:bg-red-600 transition text-xs" onclick="removeSchedule(${schedule.schedule_id})">Remove</button>
                </div>
            `).join('');
        } else {
            schedulesList.innerHTML = '<p class="text-sm text-gray-600">No schedules found</p>';
        }
    } catch (error) {
        schedulesList.innerHTML = '<p class="text-sm text-red-600">Failed to load schedules</p>';
        console.error('Failed to load schedules:', error);
    }
}

async function removeSchedule(scheduleId) {
    if (!confirm('Are you sure you want to remove this schedule?')) {
        return;
    }

    try {
        const result = await apiCall('/schedules/remove', {
            method: 'POST',
            body: JSON.stringify({
                schedule_id: scheduleId,
                devices: getSelectedDevices()
            })
        });
        showStatus(result.message, 'success');
        await loadSchedules();
    } catch (error) {
        console.error('Failed to remove schedule:', error);
    }
}

// Day toggle management
const dayLabels = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
let dayStates = [true, true, true, true, true, true, true]; // All days enabled by default

function initializeDayToggles() {
    const toggles = document.querySelectorAll('.day-toggle');
    toggles.forEach((toggle, index) => {
        toggle.addEventListener('click', () => {
            dayStates[index] = !dayStates[index];
            updateDayToggleAppearance(toggle, dayStates[index]);
        });
        updateDayToggleAppearance(toggle, dayStates[index]);
    });
}

function updateDayToggleAppearance(toggle, isActive) {
    if (isActive) {
        toggle.className = 'day-toggle px-3 py-2 rounded text-sm font-medium transition bg-purple-600 text-white hover:bg-purple-700';
    } else {
        toggle.className = 'day-toggle px-3 py-2 rounded text-sm font-medium transition bg-gray-200 text-gray-600 hover:bg-gray-300';
    }
}

function getWeekdaysString() {
    return dayStates.map(state => state ? '1' : '0').join('');
}

function resetDayToggles() {
    dayStates = [true, true, true, true, true, true, true];
    const toggles = document.querySelectorAll('.day-toggle');
    toggles.forEach((toggle, index) => {
        updateDayToggleAppearance(toggle, dayStates[index]);
    });
}

document.getElementById('btnRefreshSchedules').addEventListener('click', loadSchedules);

document.getElementById('btnAddSchedule').addEventListener('click', async () => {
    if (!selectedDevice) {
        showStatus('Please select a device first', 'error');
        return;
    }

    const weekdays = getWeekdaysString();
    const time = document.getElementById('scheduleTime').value;
    const action = document.getElementById('scheduleAction').value;

    // Check if at least one day is selected
    if (!dayStates.some(state => state)) {
        showStatus('Please select at least one day', 'error');
        return;
    }

    if (!/^\d{2}:\d{2}:\d{2}$/.test(time)) {
        showStatus('Time must be in HH:MM:SS format', 'error');
        return;
    }

    try {
        const result = await apiCall('/schedules/add', {
            method: 'POST',
            body: JSON.stringify({
                weekdays: weekdays,
                time: time,
                action: action,
                devices: getSelectedDevices()
            })
        });
        showStatus(result.message, 'success');
        resetDayToggles();
        document.getElementById('scheduleTime').value = '';
        await loadSchedules();
    } catch (error) {
        console.error('Failed to add schedule:', error);
    }
});

// Refresh devices button
document.getElementById('refreshDevices').addEventListener('click', async () => {
    showStatus('Refreshing devices...', 'info');
    await loadDevices();
    showStatus('Devices refreshed', 'success');
});

// Initialize
loadDevices();
initializeDayToggles();

// Auto-refresh devices every 10 seconds
setInterval(loadDevices, 10000);
