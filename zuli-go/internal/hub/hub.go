// Package hub owns the BLE world for the zuli server: one background scanner,
// one serialized device worker, the plug registry, and the desired-state
// store. HTTP handlers never touch a *zuli.Device directly; they call hub
// methods, which serialize everything through the worker.
package hub

import (
	"context"
	"fmt"
	"sort"
	"sync"
	"time"

	"github.com/lsanwick/zuli-go"
)

const (
	// scanWindow is how long each background scan listens.
	scanWindow = 6 * time.Second
	// scanGap is the pause between scan windows.
	scanGap = 2 * time.Second
	// opTimeout bounds any single device operation.
	opTimeout = 25 * time.Second
	// maxSubscribers caps SSE listeners (slow consumers get dropped, not blocked).
	maxSubscribers = 8
)

// Plug is the JSON view of a registry entry.
type Plug struct {
	Key        string    `json:"key"`
	Name       string    `json:"name"`
	Serial     string    `json:"serial,omitempty"`
	Addr       string    `json:"addr"`
	LastSeen   time.Time `json:"last_seen"`
	Connected  bool      `json:"connected"`
	RSSI       int       `json:"rssi"`
	Advertised bool      `json:"advertised"`
}

// DeviceSchedule is the JSON view of a wire schedule record.
type DeviceSchedule struct {
	Action     byte `json:"action"`
	Hour       byte `json:"hour"`
	Minute     byte `json:"minute"`
	Second     byte `json:"second"`
	Weekdays   byte `json:"weekdays"` // Sunday-first bitmask
	Enabled    bool `json:"enabled"`
	ScheduleID byte `json:"schedule_id"`
}

func deviceScheduleDTO(r zuli.ScheduleRecord) DeviceSchedule {
	return DeviceSchedule{
		Action: r.Action, Hour: r.Hour, Minute: r.Minute, Second: r.Second,
		Weekdays: r.Weekdays, Enabled: r.Enabled, ScheduleID: r.ScheduleID,
	}
}

// Power is the JSON view of a power telemetry reading.
type Power struct {
	CurrentMA uint16 `json:"current_ma"`
	PowerMW   uint32 `json:"power_mw"`
	PFMilli   uint16 `json:"pf_milli"`
}

// SyncReport is the JSON view of a sync run.
type SyncReport struct {
	SchedulesAdded   []string `json:"schedules_added"`
	SchedulesRemoved []string `json:"schedules_removed"`
	ClockSet         bool     `json:"clock_set"`
	BrightnessSet    int      `json:"brightness_set"`
}

func syncReportDTO(r zuli.SyncReport) SyncReport {
	return SyncReport{
		SchedulesAdded: r.SchedulesAdded, SchedulesRemoved: r.SchedulesRemoved,
		ClockSet: r.ClockSet, BrightnessSet: r.BrightnessSet,
	}
}

// Snapshot is the live state of the connected plug.
type Snapshot struct {
	Connected  bool             `json:"connected"`
	Key        string           `json:"key,omitempty"`
	Name       string           `json:"name,omitempty"`
	Serial     string           `json:"serial,omitempty"`
	On         bool             `json:"on"`
	Brightness int              `json:"brightness"`
	Mode       byte             `json:"mode"`
	Version    string           `json:"version,omitempty"`
	Schedules  []DeviceSchedule `json:"schedules,omitempty"`
	Power      *Power           `json:"power,omitempty"`
	LastSync   *SyncReport      `json:"last_sync,omitempty"`
	LastError  string           `json:"last_error,omitempty"`
	Scanning   bool             `json:"scanning"`
}

// State is the full document pushed to clients.
type State struct {
	Plugs    []Plug      `json:"plugs"`
	Snapshot Snapshot    `json:"snapshot"`
	Sync     *SyncReport `json:"sync,omitempty"` // set on the sync response only
}

// op is one queued device operation.
type op struct {
	fn   func(ctx context.Context) error
	resp chan error
}

// Hub coordinates BLE access. Create with New and run with Run.
type Hub struct {
	reg   *zuli.Registry
	store *zuli.FileStore

	ops chan *op

	mu   sync.Mutex
	dev  *zuli.Device
	st   Snapshot
	rssi map[string]int // last RSSI per addr from scans
	adv  map[string]bool

	// Event fan-out.
	subsMu sync.Mutex
	subs   map[chan State]struct{}

	scanMu   sync.Mutex // held while a scan window runs; connect waits on it
	connectM sync.Mutex // held while connecting; scanner waits on it
}

// New builds a hub over the registry and store. Call Run to start the
// scanner and worker goroutines.
func New(reg *zuli.Registry, store *zuli.FileStore) *Hub {
	return &Hub{
		reg:   reg,
		store: store,
		ops:   make(chan *op, 8),
		rssi:  map[string]int{},
		adv:   map[string]bool{},
		subs:  map[chan State]struct{}{},
	}
}

// Run starts the worker and scanner loops; it returns when ctx is done.
func (h *Hub) Run(ctx context.Context) {
	go h.worker(ctx)
	go h.scanner(ctx)
}

// --- worker ---------------------------------------------------------------

func (h *Hub) worker(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case o := <-h.ops:
			opCtx, cancel := context.WithTimeout(ctx, opTimeout)
			var err error
			if o.fn != nil {
				err = o.fn(opCtx)
			}
			cancel()
			h.mu.Lock()
			if err != nil {
				h.st.LastError = err.Error()
			} else {
				h.st.LastError = ""
			}
			h.mu.Unlock()
			o.resp <- err
		}
	}
}

// dispatch queues an op and waits for its result (bounded by opTimeout).
func (h *Hub) dispatch(fn func(ctx context.Context) error) error {
	o := &op{fn: fn, resp: make(chan error, 1)}
	select {
	case h.ops <- o:
	case <-time.After(opTimeout):
		return fmt.Errorf("zuli-hub: worker busy")
	}
	select {
	case err := <-o.resp:
		return err
	case <-time.After(opTimeout + 2*time.Second):
		return fmt.Errorf("zuli-hub: worker timed out")
	}
}

func (h *Hub) current() *zuli.Device {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.dev
}

// snapshotInto re-reads on/off, brightness and mode from the device.
func (h *Hub) snapshotInto(ctx context.Context) error {
	dev := h.current()
	if dev == nil {
		return nil
	}
	on, b, err := dev.Read(ctx)
	if err != nil {
		return fmt.Errorf("read: %w", err)
	}
	mode, err := dev.Mode(ctx)
	if err != nil {
		return fmt.Errorf("mode: %w", err)
	}
	h.mu.Lock()
	h.st.On, h.st.Brightness, h.st.Mode = on, b, mode
	h.mu.Unlock()
	return nil
}

// --- public API -----------------------------------------------------------

// State renders the full state document.
func (h *Hub) State() State {
	h.mu.Lock()
	st := h.st
	st.Schedules = append([]DeviceSchedule(nil), h.st.Schedules...)
	if p := h.st.Power; p != nil {
		cp := *p
		st.Power = &cp
	}
	if s := h.st.LastSync; s != nil {
		cp := *s
		st.LastSync = &cp
	}
	connectedKey := h.st.Key
	h.mu.Unlock()

	plugs := h.reg.List()
	// Sort: most recently seen first (List sorts by name; connected plug
	// floats up visually in the UI anyway).
	sort.SliceStable(plugs, func(i, j int) bool {
		return plugs[i].LastSeen.After(plugs[j].LastSeen)
	})
	out := make([]Plug, 0, len(plugs))
	for _, p := range plugs {
		out = append(out, Plug{
			Key:        p.Key(),
			Name:       p.Name,
			Serial:     p.Serial,
			Addr:       p.Addr,
			LastSeen:   p.LastSeen,
			Connected:  p.Key() == connectedKey && connectedKey != "",
			RSSI:       h.rssi[p.Addr],
			Advertised: h.adv[p.Addr],
		})
	}
	return State{Plugs: out, Snapshot: st}
}

// Connect scans for and connects the named plug.
func (h *Hub) Connect(key string) error {
	h.connectM.Lock()
	defer h.connectM.Unlock()
	return h.dispatch(func(ctx context.Context) error {
		info, ok := h.reg.Find(key)
		if !ok {
			return fmt.Errorf("plug %q not in registry", key)
		}
		dev, err := zuli.Connect(ctx, &zuli.ScanOptions{Timeout: 20 * time.Second})
		if err != nil {
			return err
		}
		serial, serr := dev.Serial(ctx)
		if serr == nil && serial != "" {
			if _, aerr := h.reg.Attach(info.Addr, serial); aerr != nil {
				serial = "" // attachment is best-effort
			}
		}
		newKey := info.Addr
		if serial != "" {
			newKey = serial
		}
		h.mu.Lock()
		h.dev = dev
		h.st = Snapshot{Connected: true, Key: newKey, Name: info.Name, Serial: serial}
		h.mu.Unlock()
		return h.snapshotInto(ctx)
	})
}

// Disconnect releases the current connection.
func (h *Hub) Disconnect() error {
	return h.dispatch(func(ctx context.Context) error {
		h.mu.Lock()
		dev := h.dev
		h.dev = nil
		h.st = Snapshot{}
		h.mu.Unlock()
		if dev == nil {
			return nil
		}
		return dev.Disconnect()
	})
}

// On turns the plug on at the given brightness (default: configured brightness).
func (h *Hub) On(brightness int) error {
	if brightness < 0 || brightness > 100 {
		return fmt.Errorf("brightness %d out of range", brightness)
	}
	return h.dispatch(func(ctx context.Context) error {
		dev := h.current()
		if dev == nil {
			return fmt.Errorf("not connected")
		}
		if brightness == 0 {
			cb, err := dev.ConfiguredBrightness(ctx)
			if err == nil && cb > 0 {
				brightness = cb
			} else {
				brightness = 100
			}
		}
		if err := dev.On(ctx, brightness); err != nil {
			return err
		}
		return h.snapshotInto(ctx)
	})
}

// Off turns the plug off.
func (h *Hub) Off() error {
	return h.dispatch(func(ctx context.Context) error {
		dev := h.current()
		if dev == nil {
			return fmt.Errorf("not connected")
		}
		if err := dev.Off(ctx); err != nil {
			return err
		}
		return h.snapshotInto(ctx)
	})
}

// Refresh re-reads live state, version and power telemetry.
func (h *Hub) Refresh() error {
	return h.dispatch(func(ctx context.Context) error {
		dev := h.current()
		if dev == nil {
			return fmt.Errorf("not connected")
		}
		if err := h.snapshotInto(ctx); err != nil {
			return err
		}
		if v, err := dev.Version(ctx); err == nil {
			h.mu.Lock()
			h.st.Version = v
			h.mu.Unlock()
		}
		if p, err := dev.Power(ctx); err == nil {
			h.mu.Lock()
			h.st.Power = &Power{CurrentMA: p.CurrentMA, PowerMW: p.PowerMW, PFMilli: p.PFMilli}
			h.mu.Unlock()
		}
		return nil
	})
}

// DeviceSchedules re-reads and caches the schedules stored on the plug.
func (h *Hub) DeviceSchedules() ([]DeviceSchedule, error) {
	err := h.dispatch(func(ctx context.Context) error {
		dev := h.current()
		if dev == nil {
			return fmt.Errorf("not connected")
		}
		recs, err := dev.Schedules(ctx)
		if err != nil {
			return err
		}
		out := make([]DeviceSchedule, 0, len(recs))
		for _, r := range recs {
			out = append(out, deviceScheduleDTO(r))
		}
		h.mu.Lock()
		h.st.Schedules = out
		h.mu.Unlock()
		return nil
	})
	if err != nil {
		return nil, err
	}
	return h.CachedSchedules(), nil
}

// CachedSchedules returns the last schedules read from the device (may be empty).
func (h *Hub) CachedSchedules() []DeviceSchedule {
	h.mu.Lock()
	defer h.mu.Unlock()
	return append([]DeviceSchedule(nil), h.st.Schedules...)
}

// SyncWithReport reconciles the plug with its stored desired state.
func (h *Hub) SyncWithReport() (SyncReport, error) {
	var report SyncReport
	err := h.dispatch(func(ctx context.Context) error {
		dev := h.current()
		if dev == nil {
			return fmt.Errorf("not connected")
		}
		h.mu.Lock()
		serial := h.st.Serial
		h.mu.Unlock()
		if serial == "" {
			return fmt.Errorf("no serial known; reconnect once to learn it")
		}
		desired, err := h.store.Load(serial)
		if err != nil {
			return fmt.Errorf("load desired state: %w", err)
		}
		rep, err := zuli.Sync(ctx, dev, desired)
		if err != nil {
			return err
		}
		report = syncReportDTO(rep)
		h.mu.Lock()
		h.st.LastSync = &report
		h.mu.Unlock()
		return h.snapshotInto(ctx)
	})
	return report, err
}

// FindPlug reports whether a plug exists under the given registry key.
func (h *Hub) FindPlug(key string) (zuli.PlugInfo, bool) { return h.reg.Find(key) }

// Broadcast pushes the current state to all subscribers.
func (h *Hub) Broadcast() { h.broadcast() }

// Rename sets a plug's display name.
func (h *Hub) Rename(key, name string) error {
	if name == "" || len(name) > 60 {
		return fmt.Errorf("name must be 1-60 characters")
	}
	if _, err := h.reg.Rename(key, name); err != nil {
		return err
	}
	h.mu.Lock()
	if h.st.Connected && h.st.Key == key {
		h.st.Name = name
	}
	h.mu.Unlock()
	return nil
}

// Desired loads the stored desired state for a plug's serial.
func (h *Hub) Desired(key string) (zuli.DesiredState, bool, error) {
	info, ok := h.reg.Find(key)
	if !ok {
		return zuli.DesiredState{}, false, fmt.Errorf("plug %q not in registry", key)
	}
	serial := info.Serial
	if serial == "" {
		h.mu.Lock()
		if h.st.Connected && h.st.Key == key {
			serial = h.st.Serial
		}
		h.mu.Unlock()
	}
	if serial == "" {
		return zuli.DefaultState(), false, nil // not connected/know serial yet
	}
	st, err := h.store.Load(serial)
	if err != nil {
		return zuli.DefaultState(), false, nil
	}
	return st, true, nil
}

// SetDesired validates and persists a desired state for a plug's serial.
func (h *Hub) SetDesired(key string, st zuli.DesiredState) error {
	info, ok := h.reg.Find(key)
	if !ok {
		return fmt.Errorf("plug %q not in registry", key)
	}
	if err := st.Validate(); err != nil {
		return err
	}
	serial := info.Serial
	if serial == "" {
		h.mu.Lock()
		if h.st.Connected && h.st.Key == key {
			serial = h.st.Serial
		}
		h.mu.Unlock()
	}
	if serial == "" {
		return fmt.Errorf("connect the plug once before editing its desired state")
	}
	st.UpdatedAt = time.Now()
	return h.store.Save(serial, st)
}

// --- events ---------------------------------------------------------------

// Subscribe registers an event channel; callers must drain or drop it
// promptly. The channel is closed on Unsubscribe or hub shutdown.
func (h *Hub) Subscribe() (<-chan State, func()) {
	ch := make(chan State, 4)
	h.subsMu.Lock()
	h.subs[ch] = struct{}{}
	h.subsMu.Unlock()
	return ch, func() {
		h.subsMu.Lock()
		if _, ok := h.subs[ch]; ok {
			delete(h.subs, ch)
			close(ch)
		}
		h.subsMu.Unlock()
	}
}

// broadcast pushes the current state to all subscribers, dropping slow ones.
func (h *Hub) broadcast() {
	st := h.State()
	h.subsMu.Lock()
	for ch := range h.subs {
		select {
		case ch <- st:
		default: // slow consumer; drop this update
		}
	}
	h.subsMu.Unlock()
}

// --- scanner ----------------------------------------------------------------

func (h *Hub) scanner(ctx context.Context) {
	for {
		if ctx.Err() != nil {
			return
		}
		// Pause while connecting or connected: the plug only advertises
		// while disconnected, and scan/connect must not overlap.
		h.connectM.Lock()
		h.mu.Lock()
		connected := h.dev != nil
		h.mu.Unlock()
		h.connectM.Unlock()
		if connected {
			time.Sleep(scanWindow + scanGap)
			continue
		}

		h.scanMu.Lock()
		h.mu.Lock()
		h.st.Scanning = true
		h.mu.Unlock()
		sctx, cancel := context.WithTimeout(ctx, scanWindow+3*time.Second)
		devs, err := zuli.ScanAll(sctx, &zuli.ScanOptions{Timeout: scanWindow})
		cancel()
		h.mu.Lock()
		h.st.Scanning = false
		for _, sd := range devs {
			h.rssi[sd.Addr] = sd.Advert.RSSI
			h.adv[sd.Addr] = sd.Advert.Available
		}
		h.mu.Unlock()
		h.scanMu.Unlock()

		if err == nil {
			for _, sd := range devs {
				if _, isNew, terr := h.reg.Touch(sd.Addr); terr == nil && isNew {
					// New plug discovered; broadcast will pick it up.
				}
			}
		}
		h.broadcast()

		select {
		case <-ctx.Done():
			return
		case <-time.After(scanGap):
		}
	}
}
