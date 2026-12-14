use std::collections::BTreeMap;
use std::process::Command;

use crate::config::BootGuardConfig;
use crate::render::boot_guard_svg::BootGuardHitboxes;
use crate::render::DisplaySpec;

// Linux evdev event types & codes
pub const EV_SYN: u16 = 0x00;
pub const EV_KEY: u16 = 0x01;
pub const EV_ABS: u16 = 0x03;

pub const SYN_REPORT: u16 = 0x00;
pub const SYN_MT_REPORT: u16 = 0x02;

pub const BTN_TOUCH: u16 = 0x14a;

pub const ABS_X: u16 = 0x00;
pub const ABS_Y: u16 = 0x01;
pub const ABS_MT_SLOT: u16 = 0x2f;
pub const ABS_MT_POSITION_X: u16 = 0x35;
pub const ABS_MT_POSITION_Y: u16 = 0x36;
pub const ABS_MT_TRACKING_ID: u16 = 0x39;

/// Platform-independent parsed Linux `input_event`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InputEvent {
    pub timestamp_us: i64,
    pub ev_type: u16,
    pub code: u16,
    pub value: i32,
}

/// Parse raw 16-byte Linux `input_event` records (32-bit kernel, e.g. ARMv7 Linux 4.1.15 on Kobo).
/// Layout: `tv_sec: i32, tv_usec: i32, type: u16, code: u16, value: i32`.
pub fn parse_raw_input_events_16(bytes: &[u8]) -> Vec<InputEvent> {
    let mut out = Vec::with_capacity(bytes.len() / 16);
    for chunk in bytes.chunks_exact(16) {
        let tv_sec = i32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]) as i64;
        let tv_usec = i32::from_le_bytes([chunk[4], chunk[5], chunk[6], chunk[7]]) as i64;
        let ev_type = u16::from_le_bytes([chunk[8], chunk[9]]);
        let code = u16::from_le_bytes([chunk[10], chunk[11]]);
        let value = i32::from_le_bytes([chunk[12], chunk[13], chunk[14], chunk[15]]);
        out.push(InputEvent {
            timestamp_us: tv_sec.saturating_mul(1_000_000).saturating_add(tv_usec),
            ev_type,
            code,
            value,
        });
    }
    out
}

/// Parse raw 24-byte Linux `input_event` records (64-bit Linux kernels).
/// Layout: `tv_sec: i64, tv_usec: i64, type: u16, code: u16, value: i32`.
pub fn parse_raw_input_events_24(bytes: &[u8]) -> Vec<InputEvent> {
    let mut out = Vec::with_capacity(bytes.len() / 24);
    for chunk in bytes.chunks_exact(24) {
        let tv_sec = i64::from_le_bytes([
            chunk[0], chunk[1], chunk[2], chunk[3], chunk[4], chunk[5], chunk[6], chunk[7],
        ]);
        let tv_usec = i64::from_le_bytes([
            chunk[8], chunk[9], chunk[10], chunk[11], chunk[12], chunk[13], chunk[14], chunk[15],
        ]);
        let ev_type = u16::from_le_bytes([chunk[16], chunk[17]]);
        let code = u16::from_le_bytes([chunk[18], chunk[19]]);
        let value = i32::from_le_bytes([chunk[20], chunk[21], chunk[22], chunk[23]]);
        out.push(InputEvent {
            timestamp_us: tv_sec.saturating_mul(1_000_000).saturating_add(tv_usec),
            ev_type,
            code,
            value,
        });
    }
    out
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FbinkEnvState {
    pub view_width: Option<u32>,
    pub view_height: Option<u32>,
    pub device_codename: Option<String>,
    pub device_id: Option<u32>,
    pub current_rota: Option<u8>,
    pub touch_swap_axes: Option<bool>,
    pub touch_mirror_x: Option<bool>,
    pub touch_mirror_y: Option<bool>,
}

fn parse_bool_flag(raw: &str) -> Option<bool> {
    match raw.trim() {
        "1" | "true" | "TRUE" | "yes" => Some(true),
        "0" | "false" | "FALSE" | "no" => Some(false),
        _ => None,
    }
}

/// Parse `fbink -e` semicolon/newline-delimited `key=value` output.
pub fn parse_fbink_env(raw: &str) -> FbinkEnvState {
    let mut state = FbinkEnvState::default();
    for segment in raw.split(|c| c == ';' || c == '\n') {
        let trimmed = segment.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Some((key, val)) = trimmed.split_once('=') else {
            continue;
        };
        let key = key.trim();
        let val = val.trim().trim_matches('\'').trim_matches('"');
        match key {
            "viewWidth" => state.view_width = val.parse::<u32>().ok(),
            "viewHeight" => state.view_height = val.parse::<u32>().ok(),
            "deviceCodename" => {
                if !val.is_empty() {
                    state.device_codename = Some(val.to_string());
                }
            }
            "deviceId" => state.device_id = val.parse::<u32>().ok(),
            "currentRota" => state.current_rota = val.parse::<u8>().ok(),
            "touchSwapAxes" => state.touch_swap_axes = parse_bool_flag(val),
            "touchMirrorX" => state.touch_mirror_x = parse_bool_flag(val),
            "touchMirrorY" => state.touch_mirror_y = parse_bool_flag(val),
            _ => {}
        }
    }
    state
}

/// Query `fbink -e` if available (returns `None` on macOS or if binary is missing).
pub fn probe_fbink_env(fbink_bin: &str) -> Option<FbinkEnvState> {
    let output = Command::new(fbink_bin).arg("-e").output().ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    Some(parse_fbink_env(&stdout))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TouchAxisRange {
    pub min_x: i32,
    pub max_x: i32,
    pub min_y: i32,
    pub max_y: i32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TouchCalibration {
    pub fb_width: u32,
    pub fb_height: u32,
    pub raw_min_x: i32,
    pub raw_max_x: i32,
    pub raw_min_y: i32,
    pub raw_max_y: i32,
    pub swap_axes: bool,
    pub mirror_x: bool,
    pub mirror_y: bool,
}

/// Default portrait touch transform flags for known Kobo devices (matching KOReader / FBInk).
/// Returns `(swap_axes, mirror_x, mirror_y)`.
pub fn default_kobo_touch_flags(
    profile_id: &str,
    fbink_env: Option<&FbinkEnvState>,
) -> (bool, bool, bool) {
    if let Some(env) = fbink_env {
        if let (Some(sw), Some(mx), Some(my)) = (
            env.touch_swap_axes,
            env.touch_mirror_x,
            env.touch_mirror_y,
        ) {
            return (sw, mx, my);
        }
        let codename = env
            .device_codename
            .as_deref()
            .unwrap_or("")
            .to_ascii_lowercase();
        let dev_id = env.device_id.unwrap_or(0);
        // Clara 2E (Goldfinch / 386), Clara HD (Nova / 376), Nia (Luna / 382),
        // Libra 2 (Io / 388), Libra H2O (Storm / 384), Forma (Frost / 377)
        if matches!(
            codename.as_str(),
            "goldfinch" | "nova" | "luna" | "io" | "storm" | "frost"
        ) || matches!(dev_id, 386 | 376 | 382 | 388 | 384 | 377)
        {
            return (true, true, false);
        }
    }

    if profile_id.starts_with("kobo-") {
        (true, true, false)
    } else {
        (false, false, false)
    }
}

impl TouchCalibration {
    pub fn resolve(
        spec: &DisplaySpec,
        boot_cfg: &BootGuardConfig,
        fbink_env: Option<&FbinkEnvState>,
        hw_range: Option<TouchAxisRange>,
    ) -> Self {
        let fb_width = fbink_env
            .and_then(|e| e.view_width)
            .unwrap_or(spec.portrait_width)
            .max(1);
        let fb_height = fbink_env
            .and_then(|e| e.view_height)
            .unwrap_or(spec.portrait_height)
            .max(1);

        let (def_swap, def_mx, def_my) = default_kobo_touch_flags(&spec.profile_id, fbink_env);
        let swap_axes = boot_cfg.touch_swap_axes.unwrap_or(def_swap);
        let mirror_x = boot_cfg.touch_mirror_x.unwrap_or(def_mx);
        let mirror_y = boot_cfg.touch_mirror_y.unwrap_or(def_my);

        // Fallback axis spans if kernel EVIOCGABS reports max <= min
        let (fallback_max_x, fallback_max_y) = if swap_axes {
            (fb_height.saturating_sub(1) as i32, fb_width.saturating_sub(1) as i32)
        } else {
            (fb_width.saturating_sub(1) as i32, fb_height.saturating_sub(1) as i32)
        };

        let raw_min_x = hw_range
            .filter(|r| r.max_x > r.min_x)
            .map(|r| r.min_x)
            .unwrap_or(0);
        let raw_max_x = boot_cfg
            .touch_max_x
            .filter(|&m| m > raw_min_x)
            .or_else(|| hw_range.filter(|r| r.max_x > r.min_x).map(|r| r.max_x))
            .unwrap_or(fallback_max_x);

        let raw_min_y = hw_range
            .filter(|r| r.max_y > r.min_y)
            .map(|r| r.min_y)
            .unwrap_or(0);
        let raw_max_y = boot_cfg
            .touch_max_y
            .filter(|&m| m > raw_min_y)
            .or_else(|| hw_range.filter(|r| r.max_y > r.min_y).map(|r| r.max_y))
            .unwrap_or(fallback_max_y);

        Self {
            fb_width,
            fb_height,
            raw_min_x,
            raw_max_x,
            raw_min_y,
            raw_max_y,
            swap_axes,
            mirror_x,
            mirror_y,
        }
    }

    /// Map raw evdev touch coordinates `(raw_x, raw_y)` into physical portrait framebuffer
    /// pixel coordinates `(fb_x, fb_y)` in `[0..fb_width-1, 0..fb_height-1]`.
    pub fn map_raw_to_framebuffer(&self, raw_x: i32, raw_y: i32) -> (f64, f64) {
        let nx = normalize_axis(raw_x, self.raw_min_x, self.raw_max_x);
        let ny = normalize_axis(raw_y, self.raw_min_y, self.raw_max_y);

        let (mut fx, mut fy) = if self.swap_axes { (ny, nx) } else { (nx, ny) };
        if self.mirror_x {
            fx = 1.0 - fx;
        }
        if self.mirror_y {
            fy = 1.0 - fy;
        }

        let px = fx * (self.fb_width.saturating_sub(1) as f64);
        let py = fy * (self.fb_height.saturating_sub(1) as f64);
        (px, py)
    }
}

fn normalize_axis(val: i32, min: i32, max: i32) -> f64 {
    if max <= min {
        return 0.0;
    }
    ((val - min) as f64 / (max - min) as f64).clamp(0.0, 1.0)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TouchDecision {
    None,
    RestoreTriggered,
    EnterNowTriggered,
}

#[derive(Debug, Clone, Copy, Default)]
struct MtSlot {
    tracking_id: i32,
    raw_x: Option<i32>,
    raw_y: Option<i32>,
}

#[derive(Debug, Clone, Copy)]
struct ActivePress {
    slot: i32,
    tracking_id: i32,
    started_at_ms: u64,
}

/// Anti-ghost-touch state machine for the 30-second cold-boot guard (ADR-012).
///
/// Key protections against intermittent ghost touches:
/// 1. Restore button requires continuous contact on the *same* `ABS_MT_SLOT` + `ABS_MT_TRACKING_ID`
///    staying inside `hitboxes.restore_button` for at least `restore_hold_ms` (default 3000 ms).
///    Short spikes, lifted contacts, drifted points, or new tracking IDs reset the hold timer.
/// 2. Enter-Now button requires a deliberate press lasting at least `enter_now_min_press_ms`
///    (default 150 ms) that either releases inside the button or stays held for >= 500 ms.
///    Short 5–50 ms ghost spikes are silently ignored.
pub struct BootGuardTouchMachine {
    calibration: TouchCalibration,
    hitboxes: BootGuardHitboxes,
    restore_hold_ms: u64,
    enter_now_min_press_ms: u64,

    // Multi-touch protocol B state
    current_slot: i32,
    slots: BTreeMap<i32, MtSlot>,
    seen_mt_protocol: bool,

    // Protocol A / single-touch fallback state
    proto_a_contact_seq: i32,
    proto_a_x: Option<i32>,
    proto_a_y: Option<i32>,
    single_touch_down: bool,
    single_touch_seq: i32,
    single_x: Option<i32>,
    single_y: Option<i32>,

    // Active button tracking
    restore_hold: Option<ActivePress>,
    enter_press: Option<ActivePress>,
    last_contact_fb: Option<(f64, f64)>,
}

impl BootGuardTouchMachine {
    pub fn new(
        calibration: TouchCalibration,
        hitboxes: BootGuardHitboxes,
        restore_hold_seconds: u32,
        enter_now_min_press_ms: u32,
    ) -> Self {
        Self {
            calibration,
            hitboxes,
            restore_hold_ms: (restore_hold_seconds.max(1) as u64) * 1000,
            enter_now_min_press_ms: enter_now_min_press_ms as u64,
            current_slot: 0,
            slots: BTreeMap::new(),
            seen_mt_protocol: false,
            proto_a_contact_seq: 1,
            proto_a_x: None,
            proto_a_y: None,
            single_touch_down: false,
            single_touch_seq: 1,
            single_x: None,
            single_y: None,
            restore_hold: None,
            enter_press: None,
            last_contact_fb: None,
        }
    }

    pub fn calibration(&self) -> TouchCalibration {
        self.calibration
    }

    pub fn hitboxes(&self) -> BootGuardHitboxes {
        self.hitboxes
    }

    pub fn is_holding_restore(&self) -> bool {
        self.restore_hold.is_some()
    }

    pub fn restore_hold_progress_secs(&self, now_ms: u64) -> f64 {
        match self.restore_hold {
            Some(hold) => {
                let elapsed = now_ms.saturating_sub(hold.started_at_ms);
                (elapsed as f64 / 1000.0).min(self.restore_hold_ms as f64 / 1000.0)
            }
            None => 0.0,
        }
    }

    pub fn last_contact_fb(&self) -> Option<(f64, f64)> {
        self.last_contact_fb
    }

    /// Feed a single Linux evdev event at monotonic clock `now_ms`.
    pub fn process_event(&mut self, ev: InputEvent, now_ms: u64) -> TouchDecision {
        match ev.ev_type {
            EV_ABS => match ev.code {
                ABS_MT_SLOT => {
                    self.seen_mt_protocol = true;
                    self.current_slot = ev.value;
                }
                ABS_MT_TRACKING_ID => {
                    self.seen_mt_protocol = true;
                    let slot = self.slots.entry(self.current_slot).or_insert(MtSlot {
                        tracking_id: -1,
                        raw_x: None,
                        raw_y: None,
                    });
                    slot.tracking_id = ev.value;
                    if ev.value < 0 {
                        slot.raw_x = None;
                        slot.raw_y = None;
                    }
                }
                ABS_MT_POSITION_X => {
                    self.seen_mt_protocol = true;
                    let slot = self.slots.entry(self.current_slot).or_insert(MtSlot {
                        tracking_id: 0,
                        raw_x: None,
                        raw_y: None,
                    });
                    if slot.tracking_id < 0 {
                        // Some drivers omit ABS_MT_TRACKING_ID on Protocol A
                        slot.tracking_id = self.proto_a_contact_seq;
                    }
                    slot.raw_x = Some(ev.value);
                    self.proto_a_x = Some(ev.value);
                }
                ABS_MT_POSITION_Y => {
                    self.seen_mt_protocol = true;
                    let slot = self.slots.entry(self.current_slot).or_insert(MtSlot {
                        tracking_id: 0,
                        raw_x: None,
                        raw_y: None,
                    });
                    if slot.tracking_id < 0 {
                        slot.tracking_id = self.proto_a_contact_seq;
                    }
                    slot.raw_y = Some(ev.value);
                    self.proto_a_y = Some(ev.value);
                }
                ABS_X => {
                    self.single_x = Some(ev.value);
                }
                ABS_Y => {
                    self.single_y = Some(ev.value);
                }
                _ => {}
            },
            EV_KEY if ev.code == BTN_TOUCH => {
                if ev.value == 0 {
                    self.single_touch_down = false;
                    // On release of all contacts, clear any lingering active slots
                    for slot in self.slots.values_mut() {
                        slot.tracking_id = -1;
                    }
                } else {
                    self.single_touch_down = true;
                    self.single_touch_seq = self.single_touch_seq.saturating_add(1);
                }
            }
            EV_SYN if ev.code == SYN_MT_REPORT => {
                // Protocol A: empty packet means finger lifted
                if self.proto_a_x.is_none() && self.proto_a_y.is_none() {
                    for slot in self.slots.values_mut() {
                        slot.tracking_id = -1;
                    }
                    self.proto_a_contact_seq = self.proto_a_contact_seq.saturating_add(1);
                }
                self.proto_a_x = None;
                self.proto_a_y = None;
            }
            EV_SYN if ev.code == SYN_REPORT => {
                return self.evaluate_state(now_ms);
            }
            _ => {}
        }

        TouchDecision::None
    }

    /// Periodic time tick (call every ~50ms even when no new evdev events arrive,
    /// because a stationary finger held on the touchscreen stops emitting motion events!).
    pub fn tick(&mut self, now_ms: u64) -> TouchDecision {
        self.evaluate_state(now_ms)
    }

    fn active_contacts(&self) -> Vec<(i32, i32, f64, f64)> {
        let mut contacts = Vec::new();
        if self.seen_mt_protocol {
            for (&slot_id, slot) in &self.slots {
                if slot.tracking_id >= 0 {
                    if let (Some(rx), Some(ry)) = (slot.raw_x, slot.raw_y) {
                        let (fx, fy) = self.calibration.map_raw_to_framebuffer(rx, ry);
                        contacts.push((slot_id, slot.tracking_id, fx, fy));
                    }
                }
            }
        } else if self.single_touch_down {
            if let (Some(rx), Some(ry)) = (self.single_x, self.single_y) {
                let (fx, fy) = self.calibration.map_raw_to_framebuffer(rx, ry);
                contacts.push((0, self.single_touch_seq, fx, fy));
            }
        }
        contacts
    }

    fn evaluate_state(&mut self, now_ms: u64) -> TouchDecision {
        let contacts = self.active_contacts();
        if let Some(&(_, _, fx, fy)) = contacts.first() {
            self.last_contact_fb = Some((fx, fy));
        }

        // 1. Evaluate Restore Long-Press (highest priority)
        if let Some(hold) = self.restore_hold {
            let still_holding_same_contact = contacts.iter().any(|&(slot, tid, fx, fy)| {
                slot == hold.slot
                    && tid == hold.tracking_id
                    && self.hitboxes.restore_button.contains(fx, fy)
            });

            if still_holding_same_contact {
                if now_ms.saturating_sub(hold.started_at_ms) >= self.restore_hold_ms {
                    return TouchDecision::RestoreTriggered;
                }
            } else {
                // Contact lifted, drifted outside restore button, or changed tracking_id -> reset!
                self.restore_hold = None;
            }
        }

        if self.restore_hold.is_none() {
            if let Some(&(slot, tid, _, _)) = contacts
                .iter()
                .find(|&&(_, _, fx, fy)| self.hitboxes.restore_button.contains(fx, fy))
            {
                self.restore_hold = Some(ActivePress {
                    slot,
                    tracking_id: tid,
                    started_at_ms: now_ms,
                });
                // Cancel any enter press if user switched to restore
                self.enter_press = None;
                return TouchDecision::None;
            }
        }

        // 2. Evaluate Enter-Now Button (anti-ghost-touch short tap / hold)
        if let Some(press) = self.enter_press {
            let matching = contacts
                .iter()
                .find(|&&(slot, tid, _, _)| slot == press.slot && tid == press.tracking_id);

            match matching {
                Some(&(_, _, fx, fy)) => {
                    if !self.hitboxes.enter_now_button.contains(fx, fy) {
                        // Finger drifted out of button -> cancel
                        self.enter_press = None;
                    } else {
                        // Deliberate sustained press on Enter Now (>= 500ms) triggers immediately
                        let hold_confirm_ms = self.enter_now_min_press_ms.max(500);
                        if now_ms.saturating_sub(press.started_at_ms) >= hold_confirm_ms {
                            self.enter_press = None;
                            return TouchDecision::EnterNowTriggered;
                        }
                    }
                }
                None => {
                    // Finger lifted! Accept only if press lasted >= enter_now_min_press_ms
                    let duration_ms = now_ms.saturating_sub(press.started_at_ms);
                    self.enter_press = None;
                    if duration_ms >= self.enter_now_min_press_ms {
                        return TouchDecision::EnterNowTriggered;
                    }
                }
            }
        } else if self.restore_hold.is_none() {
            if let Some(&(slot, tid, _, _)) = contacts
                .iter()
                .find(|&&(_, _, fx, fy)| self.hitboxes.enter_now_button.contains(fx, fy))
            {
                self.enter_press = Some(ActivePress {
                    slot,
                    tracking_id: tid,
                    started_at_ms: now_ms,
                });
            }
        }

        TouchDecision::None
    }
}

// =============================================================================
// Linux `/dev/input/eventX` non-blocking reader + EVIOCGABS ioctl
// =============================================================================

#[cfg(target_os = "linux")]
pub struct LinuxEvdevReader {
    fd: libc::c_int,
    device_path: String,
    abs_range: Option<TouchAxisRange>,
}

#[cfg(target_os = "linux")]
#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
struct LinuxInputAbsInfo {
    value: i32,
    minimum: i32,
    maximum: i32,
    fuzz: i32,
    flat: i32,
    resolution: i32,
}

#[cfg(target_os = "linux")]
fn eviocgabs(abs: u16) -> libc::c_ulong {
    // _IOR('E', 0x40 + abs, struct input_absinfo)
    // size_of::<LinuxInputAbsInfo>() == 24 (0x18), 'E' == 0x45, IOC_READ == 2
    let size = std::mem::size_of::<LinuxInputAbsInfo>() as u32;
    let req: u32 = (2u32 << 30) | (size << 16) | ((b'E' as u32) << 8) | (0x40u32 + abs as u32);
    req as libc::c_ulong
}

#[cfg(target_os = "linux")]
fn read_abs_info(fd: libc::c_int, abs: u16) -> Option<LinuxInputAbsInfo> {
    let mut info = LinuxInputAbsInfo::default();
    let rc = unsafe { libc::ioctl(fd, eviocgabs(abs) as _, &mut info as *mut LinuxInputAbsInfo) };
    if rc == 0 && info.maximum > info.minimum {
        Some(info)
    } else {
        None
    }
}

#[cfg(target_os = "linux")]
impl LinuxEvdevReader {
    pub fn open(device_path: &str) -> Result<Self, String> {
        use std::ffi::CString;

        let c_path = CString::new(device_path)
            .map_err(|_| format!("Invalid touch device path \"{device_path}\""))?;
        let fd = unsafe {
            libc::open(
                c_path.as_ptr(),
                libc::O_RDONLY | libc::O_NONBLOCK | libc::O_CLOEXEC,
            )
        };
        if fd < 0 {
            let err = std::io::Error::last_os_error();
            return Err(format!("Failed to open evdev \"{device_path}\": {err}"));
        }

        let abs_x = read_abs_info(fd, ABS_MT_POSITION_X).or_else(|| read_abs_info(fd, ABS_X));
        let abs_y = read_abs_info(fd, ABS_MT_POSITION_Y).or_else(|| read_abs_info(fd, ABS_Y));
        let abs_range = match (abs_x, abs_y) {
            (Some(x), Some(y)) => Some(TouchAxisRange {
                min_x: x.minimum,
                max_x: x.maximum,
                min_y: y.minimum,
                max_y: y.maximum,
            }),
            _ => None,
        };

        Ok(Self {
            fd,
            device_path: device_path.to_string(),
            abs_range,
        })
    }

    pub fn device_path(&self) -> &str {
        &self.device_path
    }

    pub fn abs_range(&self) -> Option<TouchAxisRange> {
        self.abs_range
    }

    /// Wait up to `timeout_ms` for input events and drain all available records non-blockingly.
    pub fn poll_and_drain(&self, timeout_ms: i32) -> Result<Vec<InputEvent>, String> {
        let mut pfd = libc::pollfd {
            fd: self.fd,
            events: libc::POLLIN,
            revents: 0,
        };

        let poll_rc = unsafe { libc::poll(&mut pfd as *mut libc::pollfd, 1, timeout_ms) };
        if poll_rc < 0 {
            let err = std::io::Error::last_os_error();
            if err.raw_os_error() == Some(libc::EINTR) {
                return Ok(Vec::new());
            }
            return Err(format!("poll() on \"{}\" failed: {err}", self.device_path));
        }

        if poll_rc == 0 || (pfd.revents & libc::POLLIN) == 0 {
            return Ok(Vec::new());
        }

        let mut raw_buf = [0u8; 4096];
        let mut all_events = Vec::new();
        loop {
            let n = unsafe {
                libc::read(
                    self.fd,
                    raw_buf.as_mut_ptr() as *mut libc::c_void,
                    raw_buf.len(),
                )
            };
            if n < 0 {
                let err = std::io::Error::last_os_error();
                if err.raw_os_error() == Some(libc::EAGAIN)
                    || err.raw_os_error() == Some(libc::EWOULDBLOCK)
                    || err.raw_os_error() == Some(libc::EINTR)
                {
                    break;
                }
                return Err(format!("read() on \"{}\" failed: {err}", self.device_path));
            }
            if n == 0 {
                break;
            }
            let slice = &raw_buf[..n as usize];
            #[cfg(target_pointer_width = "32")]
            {
                // 32-bit ARM Linux 4.1.15 kernel always emits 16-byte struct input_event
                // even when userspace musl uses 64-bit time_t.
                all_events.extend(parse_raw_input_events_16(slice));
            }
            #[cfg(target_pointer_width = "64")]
            {
                all_events.extend(parse_raw_input_events_24(slice));
            }
        }

        Ok(all_events)
    }

    /// Drain any stale buffered events before entering the boot guard.
    pub fn flush_pending(&self) {
        let _ = self.poll_and_drain(0);
    }
}

#[cfg(target_os = "linux")]
impl Drop for LinuxEvdevReader {
    fn drop(&mut self) {
        unsafe {
            libc::close(self.fd);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::render::boot_guard_svg::compute_boot_guard_hitboxes;
    use crate::render::Orientation;

    fn clara_spec() -> DisplaySpec {
        DisplaySpec::from_dimensions(1072, 1448, "kobo-clara-2e", None)
    }

    fn clara_calibration() -> TouchCalibration {
        TouchCalibration {
            fb_width: 1072,
            fb_height: 1448,
            raw_min_x: 0,
            raw_max_x: 1447,
            raw_min_y: 0,
            raw_max_y: 1071,
            swap_axes: true,
            mirror_x: true,
            mirror_y: false,
        }
    }

    /// Invert `clara_calibration()` to synthesize raw evdev coordinates for a desired framebuffer point.
    fn fb_to_clara_raw(fb_x: f64, fb_y: f64) -> (i32, i32) {
        // fx = 1 - ny => ny = 1 - fb_x / 1071 => raw_y = ny * 1071 = 1071 - fb_x
        // fy = nx => raw_x = fb_y
        let raw_x = fb_y.round() as i32;
        let raw_y = (1071.0 - fb_x).round() as i32;
        (raw_x, raw_y)
    }

    fn mt_frame(slot: i32, tracking_id: i32, raw_x: Option<i32>, raw_y: Option<i32>) -> Vec<InputEvent> {
        let mut evs = vec![
            InputEvent {
                timestamp_us: 0,
                ev_type: EV_ABS,
                code: ABS_MT_SLOT,
                value: slot,
            },
            InputEvent {
                timestamp_us: 0,
                ev_type: EV_ABS,
                code: ABS_MT_TRACKING_ID,
                value: tracking_id,
            },
        ];
        if let Some(x) = raw_x {
            evs.push(InputEvent {
                timestamp_us: 0,
                ev_type: EV_ABS,
                code: ABS_MT_POSITION_X,
                value: x,
            });
        }
        if let Some(y) = raw_y {
            evs.push(InputEvent {
                timestamp_us: 0,
                ev_type: EV_ABS,
                code: ABS_MT_POSITION_Y,
                value: y,
            });
        }
        evs.push(InputEvent {
            timestamp_us: 0,
            ev_type: EV_SYN,
            code: SYN_REPORT,
            value: 0,
        });
        evs
    }

    #[test]
    fn parses_fbink_env_for_clara_2e() {
        let sample = "FBINK_VERSION='v1.25.0 for Kobo';viewWidth=1072;viewHeight=1448;deviceName='Clara 2E';deviceId=386;deviceCodename='Goldfinch';currentRota=3;";
        let env = parse_fbink_env(sample);
        assert_eq!(env.view_width, Some(1072));
        assert_eq!(env.view_height, Some(1448));
        assert_eq!(env.device_codename.as_deref(), Some("Goldfinch"));
        assert_eq!(env.device_id, Some(386));
        assert_eq!(env.current_rota, Some(3));

        let cal = TouchCalibration::resolve(
            &clara_spec(),
            &BootGuardConfig::default(),
            Some(&env),
            None,
        );
        assert!(cal.swap_axes);
        assert!(cal.mirror_x);
        assert!(!cal.mirror_y);
        assert_eq!(cal.raw_max_x, 1447);
        assert_eq!(cal.raw_max_y, 1071);
    }

    #[test]
    fn parses_32bit_16byte_input_events() {
        let mut buf = Vec::new();
        // Event 1: ABS_MT_POSITION_X = 640 at t=10.5s
        buf.extend_from_slice(&10i32.to_le_bytes());
        buf.extend_from_slice(&500_000i32.to_le_bytes());
        buf.extend_from_slice(&EV_ABS.to_le_bytes());
        buf.extend_from_slice(&ABS_MT_POSITION_X.to_le_bytes());
        buf.extend_from_slice(&640i32.to_le_bytes());
        // Event 2: SYN_REPORT
        buf.extend_from_slice(&10i32.to_le_bytes());
        buf.extend_from_slice(&500_001i32.to_le_bytes());
        buf.extend_from_slice(&EV_SYN.to_le_bytes());
        buf.extend_from_slice(&SYN_REPORT.to_le_bytes());
        buf.extend_from_slice(&0i32.to_le_bytes());

        let events = parse_raw_input_events_16(&buf);
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].timestamp_us, 10_500_000);
        assert_eq!(events[0].ev_type, EV_ABS);
        assert_eq!(events[0].code, ABS_MT_POSITION_X);
        assert_eq!(events[0].value, 640);
        assert_eq!(events[1].ev_type, EV_SYN);
    }

    #[test]
    fn ignores_ghost_touch_short_spikes_and_requires_3s_continuous_restore_hold() {
        let spec = clara_spec();
        let hitboxes = compute_boot_guard_hitboxes(&spec, Orientation::LandscapeRight, false);
        let cal = clara_calibration();
        let mut machine = BootGuardTouchMachine::new(cal, hitboxes, 3, 150);

        let rx_center = hitboxes.restore_button.x + hitboxes.restore_button.width / 2.0;
        let ry_center = hitboxes.restore_button.y + hitboxes.restore_button.height / 2.0;
        let (raw_x, raw_y) = fb_to_clara_raw(rx_center, ry_center);

        // 1. Short ghost spike on Restore button (1200 ms, then lifted) -> must NOT trigger
        for ev in mt_frame(0, 10, Some(raw_x), Some(raw_y)) {
            assert_eq!(machine.process_event(ev, 1000), TouchDecision::None);
        }
        assert!(machine.is_holding_restore());
        assert_eq!(machine.tick(2200), TouchDecision::None);
        assert!((machine.restore_hold_progress_secs(2200) - 1.2).abs() < 0.05);

        for ev in mt_frame(0, -1, None, None) {
            assert_eq!(machine.process_event(ev, 2250), TouchDecision::None);
        }
        assert!(!machine.is_holding_restore());
        assert_eq!(machine.restore_hold_progress_secs(2250), 0.0);

        // 2. Rapid repeated ghost pulses (different tracking IDs) -> must NOT accumulate across lifts
        for i in 0..5 {
            let base = 3000 + i * 700;
            for ev in mt_frame(0, 20 + i as i32, Some(raw_x), Some(raw_y)) {
                assert_eq!(machine.process_event(ev, base), TouchDecision::None);
            }
            assert_eq!(machine.tick(base + 500), TouchDecision::None);
            for ev in mt_frame(0, -1, None, None) {
                assert_eq!(machine.process_event(ev, base + 550), TouchDecision::None);
            }
        }
        assert!(!machine.is_holding_restore());

        // 3. Drifting out of restore button mid-hold -> resets hold
        for ev in mt_frame(0, 40, Some(raw_x), Some(raw_y)) {
            assert_eq!(machine.process_event(ev, 10_000), TouchDecision::None);
        }
        assert_eq!(machine.tick(12_000), TouchDecision::None);
        let (out_x, out_y) = fb_to_clara_raw(10.0, 10.0);
        for ev in mt_frame(0, 40, Some(out_x), Some(out_y)) {
            assert_eq!(machine.process_event(ev, 12_100), TouchDecision::None);
        }
        assert!(!machine.is_holding_restore());

        // 4. Genuine continuous 3.0s hold -> triggers Restore!
        for ev in mt_frame(0, 50, Some(raw_x), Some(raw_y)) {
            assert_eq!(machine.process_event(ev, 20_000), TouchDecision::None);
        }
        assert_eq!(machine.tick(22_900), TouchDecision::None);
        assert_eq!(machine.tick(23_000), TouchDecision::RestoreTriggered);
    }

    #[test]
    fn enter_now_ignores_brief_ghost_spike_but_accepts_deliberate_tap() {
        let spec = clara_spec();
        let hitboxes = compute_boot_guard_hitboxes(&spec, Orientation::LandscapeRight, false);
        let cal = clara_calibration();
        let mut machine = BootGuardTouchMachine::new(cal, hitboxes, 3, 150);

        let ex_center = hitboxes.enter_now_button.x + hitboxes.enter_now_button.width / 2.0;
        let ey_center = hitboxes.enter_now_button.y + hitboxes.enter_now_button.height / 2.0;
        let (raw_x, raw_y) = fb_to_clara_raw(ex_center, ey_center);

        // 40 ms ghost spike -> ignored
        for ev in mt_frame(0, 1, Some(raw_x), Some(raw_y)) {
            assert_eq!(machine.process_event(ev, 1000), TouchDecision::None);
        }
        for ev in mt_frame(0, -1, None, None) {
            assert_eq!(machine.process_event(ev, 1040), TouchDecision::None);
        }

        // 220 ms deliberate tap -> accepted on release
        for ev in mt_frame(0, 2, Some(raw_x), Some(raw_y)) {
            assert_eq!(machine.process_event(ev, 2000), TouchDecision::None);
        }
        let mut triggered = false;
        for ev in mt_frame(0, -1, None, None) {
            if machine.process_event(ev, 2220) == TouchDecision::EnterNowTriggered {
                triggered = true;
            }
        }
        assert!(triggered, "deliberate 220ms tap should trigger EnterNow");
    }
}
