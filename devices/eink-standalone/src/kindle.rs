use std::thread;
use std::time::{Duration, Instant};

use crate::config::DevicePlatform;
use crate::fbink::{
    DeviceBatteryInfo, parse_online_flag, read_trimmed, show_fbink_centered_message_for_platform,
};
use crate::kobo::{AgentLogger, is_termination_requested, run_best_effort, system_command};

pub const DEFAULT_KINDLE_CONFIG_PATH: &str = "/var/local/reink-weather/config.json";
pub const DEFAULT_KINDLE_SCHEDULE_FILE: &str = "/var/local/reink-weather/schedule.json";
pub const DEFAULT_KINDLE_BINARY_PATH: &str = "/var/local/reink-weather/bin/reink-standalone";
pub const DEFAULT_KINDLE_FBINK_BIN: &str = "/var/local/kmc/kindlehf/bin/fbink";
pub const DEFAULT_KINDLE_LOG_FILE: &str = "/mnt/us/reink-weather/standalone.log";
pub const DEFAULT_KINDLE_STOP_FILE: &str = "/mnt/us/reink-weather/STOP";
pub const DEFAULT_KINDLE_RESTORE_FLAG: &str = "/mnt/us/reink-weather/reink-restore";
pub const DEFAULT_KINDLE_TRIAL_REPORT_FILE: &str = "/mnt/us/reink-weather/trial-result.json";

const KINDLE_WIFI_IFACE: &str = "wlan0";

fn run_capture_stdout(program: &str, args: &[&str]) -> Option<String> {
    let output = system_command(program).args(args).output().ok()?;
    if !output.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

pub fn lipc_get_prop(publisher: &str, prop: &str) -> Option<String> {
    run_capture_stdout("lipc-get-prop", &[publisher, prop]).filter(|s| !s.is_empty())
}

pub fn lipc_set_prop(publisher: &str, prop: &str, value: &str) -> bool {
    run_best_effort("lipc-set-prop", &[publisher, prop, value])
}

pub fn parse_kindle_batt_level(raw: Option<&str>) -> Option<u8> {
    let digits: String = raw?.chars().filter(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        return None;
    }
    digits.parse::<u8>().ok().filter(|&v| v <= 100)
}

pub fn parse_kindle_is_charging(raw: Option<&str>) -> Option<bool> {
    let trimmed = raw?.trim();
    match trimmed {
        "1" | "true" | "TRUE" | "yes" => Some(true),
        "0" | "false" | "FALSE" | "no" => Some(false),
        _ => None,
    }
}

pub fn parse_initctl_running(raw: &str) -> bool {
    raw.to_ascii_lowercase().contains("running")
}

/// Best-effort read of Kindle battery and USB/AC power telemetry.
/// Verified on Kindle Paperwhite 5 (FW 5.19.2):
/// - `lipc-get-prop com.lab126.powerd battLevel` / `isCharging`
/// - `/sys/class/power_supply/bd71827_ac/online` (reports `1` when USB/AC connected, even at 100% full)
/// - `/sys/class/power_supply/bd71827_bat/{capacity,status}`
/// - `/sys/class/net/usb0/carrier`
pub fn read_kindle_battery() -> DeviceBatteryInfo {
    let lipc_level = parse_kindle_batt_level(
        lipc_get_prop("com.lab126.powerd", "battLevel").as_deref(),
    );
    let sysfs_level = read_trimmed("/sys/class/power_supply/bd71827_bat/capacity")
        .or_else(|| read_trimmed("/sys/class/power_supply/battery/capacity"))
        .and_then(|s| s.parse::<u8>().ok())
        .filter(|&v| v <= 100);
    let level = lipc_level.or(sysfs_level);

    let lipc_charging = parse_kindle_is_charging(
        lipc_get_prop("com.lab126.powerd", "isCharging").as_deref(),
    );
    let sysfs_status = read_trimmed("/sys/class/power_supply/bd71827_bat/status")
        .or_else(|| read_trimmed("/sys/class/power_supply/battery/status"))
        .map(|s| s.to_ascii_lowercase());

    let ac_online = parse_online_flag(read_trimmed("/sys/class/power_supply/bd71827_ac/online"));
    let usb_carrier = parse_online_flag(read_trimmed("/sys/class/net/usb0/carrier"));
    let usb_ps = parse_online_flag(read_trimmed("/sys/class/power_supply/usb/online"));

    let usb_online = match (ac_online, usb_carrier, usb_ps) {
        (Some(true), _, _) | (_, Some(true), _) | (_, _, Some(true)) => Some(true),
        (Some(false), _, _) | (_, Some(false), _) | (_, _, Some(false)) => {
            if lipc_charging == Some(true) || sysfs_status.as_deref() == Some("charging") {
                Some(true)
            } else {
                Some(false)
            }
        }
        (None, None, None) => {
            if lipc_charging == Some(true) || sysfs_status.as_deref() == Some("charging") {
                Some(true)
            } else {
                None
            }
        }
    };

    let is_charging = lipc_charging.or_else(|| match sysfs_status.as_deref() {
        Some("charging") => Some(true),
        Some("full") if usb_online == Some(true) => Some(true),
        Some(s) if !s.is_empty() => Some(false),
        _ => None,
    });

    DeviceBatteryInfo {
        level,
        is_charging,
        usb_online,
    }
}

/// Apply Kindle frontlight (`flIntensity`, 0–24) and optional warm light (`currentAmberLevel`, 0–24).
pub fn apply_kindle_frontlight(frontlight: Option<u8>, warmth: Option<u8>) {
    if let Some(level) = frontlight {
        let clamped = level.min(24).to_string();
        let _ = lipc_set_prop("com.lab126.powerd", "flIntensity", &clamped);
    }
    if let Some(level) = warmth {
        let clamped = level.min(24).to_string();
        let _ = lipc_set_prop("com.lab126.powerd", "currentAmberLevel", &clamped);
    }
}

pub fn is_kindle_gui_running() -> bool {
    run_capture_stdout("initctl", &["status", "lab126_gui"])
        .is_some_and(|out| parse_initctl_running(&out))
}

/// Put Kindle `powerd` into keep-awake state and stop `lab126_gui` via Upstart.
/// Leaves `cmd`, `wifid`, and `powerd` intact so Wi-Fi & RTC suspend remain fully functional.
pub fn stop_kindle_ui(keep_gui: bool, logger: &AgentLogger) {
    if keep_gui {
        logger.log("Kindle keep_gui=true: leaving lab126_gui and powerd screensaver untouched");
        return;
    }

    let _ = lipc_set_prop("com.lab126.powerd", "abortSuspend", "1");
    let _ = lipc_set_prop("com.lab126.powerd", "wakeUp", "1");
    let _ = lipc_set_prop("com.lab126.powerd", "preventScreenSaver", "1");
    let _ = lipc_set_prop("com.lab126.powerd", "disableScreenOff", "1");

    if !is_kindle_gui_running() {
        logger.log("Kindle UI (lab126_gui) already stopped");
        return;
    }

    logger.log("Stopping Kindle UI (initctl stop lab126_gui)...");
    if run_best_effort("initctl", &["stop", "lab126_gui"]) {
        logger.log("Kindle UI (lab126_gui) stopped cleanly");
    } else {
        logger.log("WARNING: initctl stop lab126_gui returned non-zero status");
    }
}

/// Restore Kindle native reading UI (`lab126_gui`), re-enable Wi-Fi, and clear keep-awake flags.
/// Displays an immediate FBInk progress screen because `lab126_gui` takes ~30–60s to repaint.
pub fn restore_kindle_ui(fbink_bin: &str, banner: &str, logger: &AgentLogger) -> bool {
    show_fbink_centered_message_for_platform(fbink_bin, banner, DevicePlatform::Kindle);

    let _ = lipc_set_prop("com.lab126.cmd", "wirelessEnable", "1");
    let _ = lipc_set_prop("com.lab126.powerd", "preventScreenSaver", "0");
    let _ = lipc_set_prop("com.lab126.powerd", "disableScreenOff", "0");

    if is_kindle_gui_running() {
        logger.log("Kindle UI (lab126_gui) is already running");
        return true;
    }

    logger.log("Restoring Kindle UI (initctl start lab126_gui, ~30-60s repaint)...");
    let _ = run_best_effort("initctl", &["start", "lab126_gui"]);

    for _ in 0..10 {
        thread::sleep(Duration::from_millis(500));
        if is_kindle_gui_running() {
            logger.log("Kindle UI (lab126_gui) start accepted by Upstart");
            return true;
        }
    }

    logger.log("WARNING: lab126_gui did not report running within 5s after restore");
    false
}

/// Kindle Wi-Fi controller via `lipc-set-prop com.lab126.cmd wirelessEnable 0/1`.
/// Verified on PW5 (5.19.2): `wirelessEnable 0` releases `WLAN timeout` wakelock for clean
/// `echo mem > /sys/power/state`, and `wirelessEnable 1` reconnects DHCP in ~3–6s.
#[derive(Debug, Clone)]
pub struct KindleWifiController {
    pub iface: String,
    powered_off: bool,
}

impl Default for KindleWifiController {
    fn default() -> Self {
        Self::new()
    }
}

impl KindleWifiController {
    pub fn new() -> Self {
        Self {
            iface: KINDLE_WIFI_IFACE.to_string(),
            powered_off: false,
        }
    }

    pub fn is_powered_off(&self) -> bool {
        self.powered_off
    }

    pub fn is_wifi_ready(&self) -> bool {
        let has_ip = system_command("ifconfig")
            .arg(&self.iface)
            .output()
            .ok()
            .is_some_and(|o| String::from_utf8_lossy(&o.stdout).contains("inet addr:"))
            || system_command("ip")
                .args(["-4", "addr", "show", &self.iface])
                .output()
                .ok()
                .is_some_and(|o| String::from_utf8_lossy(&o.stdout).contains("inet "));
        if !has_ip {
            return false;
        }

        system_command("route")
            .arg("-n")
            .output()
            .ok()
            .is_some_and(|o| String::from_utf8_lossy(&o.stdout).contains(&self.iface))
            || system_command("ip")
                .args(["route", "show"])
                .output()
                .ok()
                .is_some_and(|o| {
                    String::from_utf8_lossy(&o.stdout).contains(&format!(" dev {}", self.iface))
                })
    }

    pub fn wifi_power_off(&mut self, logger: &AgentLogger) {
        logger.log(&format!(
            "Kindle Wi-Fi power off (lipc wirelessEnable 0, iface={})",
            self.iface
        ));
        let _ = lipc_set_prop("com.lab126.cmd", "wirelessEnable", "0");
        self.powered_off = true;
    }

    pub fn wifi_power_on(&mut self, logger: &AgentLogger) {
        logger.log(&format!(
            "Kindle Wi-Fi power on (lipc wirelessEnable 1, iface={})",
            self.iface
        ));
        let _ = lipc_set_prop("com.lab126.cmd", "wirelessEnable", "1");
        self.powered_off = false;
    }

    pub fn ensure_wifi_connected(
        &mut self,
        timeout_secs: u64,
        logger: &AgentLogger,
    ) -> Result<u64, String> {
        let start = Instant::now();
        let mut need_settle = false;
        if !self.is_wifi_ready() {
            need_settle = true;
            self.wifi_power_on(logger);
        }

        let deadline = start + Duration::from_secs(timeout_secs.max(5));
        let mut waited_ticks: u32 = 0;
        while Instant::now() < deadline {
            if self.is_wifi_ready() {
                if need_settle {
                    thread::sleep(Duration::from_secs(1));
                }
                return Ok(start.elapsed().as_secs());
            }
            if is_termination_requested() {
                return Err("Interrupted by signal during Kindle Wi-Fi connect".to_string());
            }
            waited_ticks += 1;
            if waited_ticks % 12 == 0 {
                let _ = lipc_set_prop("com.lab126.cmd", "wirelessEnable", "1");
            }
            thread::sleep(Duration::from_secs(1));
        }

        Err(format!(
            "Kindle Wi-Fi interface {} did not obtain IP/route within {}s",
            self.iface, timeout_secs
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::{parse_initctl_running, parse_kindle_batt_level, parse_kindle_is_charging};

    #[test]
    fn parses_kindle_lipc_and_initctl_outputs() {
        assert_eq!(parse_kindle_batt_level(Some("98")), Some(98));
        assert_eq!(parse_kindle_batt_level(Some(" 100%\n")), Some(100));
        assert_eq!(parse_kindle_batt_level(Some("105")), None);
        assert_eq!(parse_kindle_batt_level(Some("")), None);
        assert_eq!(parse_kindle_batt_level(None), None);

        assert_eq!(parse_kindle_is_charging(Some("1")), Some(true));
        assert_eq!(parse_kindle_is_charging(Some("0")), Some(false));
        assert_eq!(parse_kindle_is_charging(Some("unknown")), None);

        assert!(parse_initctl_running("lab126_gui start/running, process 1234"));
        assert!(!parse_initctl_running("lab126_gui stop/waiting"));
    }
}
