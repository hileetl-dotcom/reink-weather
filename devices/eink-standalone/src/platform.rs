use std::fs;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, SystemTime};

use crate::config::{DevicePlatform, StandaloneConfig};
use crate::fbink::{
    DeviceBatteryInfo, apply_frontlight_if_configured, read_device_battery,
    refresh_screen_with_fbink_for_platform, show_fbink_centered_message_for_platform,
    show_fbink_footer_message_for_platform,
};
use crate::kindle::{
    DEFAULT_KINDLE_BINARY_PATH, DEFAULT_KINDLE_CONFIG_PATH, DEFAULT_KINDLE_FBINK_BIN,
    DEFAULT_KINDLE_LOG_FILE, DEFAULT_KINDLE_RESTORE_FLAG, DEFAULT_KINDLE_SCHEDULE_FILE,
    DEFAULT_KINDLE_STOP_FILE, DEFAULT_KINDLE_TRIAL_REPORT_FILE, KindleWifiController,
    apply_kindle_frontlight, is_kindle_gui_running, read_kindle_battery, restore_kindle_ui,
    stop_kindle_ui,
};
use crate::kobo::{
    AgentLogger, DEFAULT_LOG_FILE, DEFAULT_PID_FILE, DEFAULT_STOP_FILE, WifiController,
    backup_nickel_env, backup_wpa_cmdline, check_escape_hatch, clear_wakealarm,
    disable_udev_autostart, hot_restore_kobo_ui, is_process_running, read_rtc_epoch,
    remove_pid_file, set_wakealarm, stop_kobo_ui, sync_filesystems, take_reload_requested,
    wipe_cwa_api_key_in_config,
};

const SYS_POWER_STATE_PATH: &str = "/sys/power/state";
const DEFAULT_KOBO_CONFIG_PATH: &str = "/mnt/onboard/.adds/reink-weather/config.json";
const DEFAULT_KOBO_SCHEDULE_FILE: &str = "/mnt/onboard/.adds/reink-weather/schedule.json";
const DEFAULT_KOBO_BINARY_PATH: &str = "/usr/local/reink-weather/bin/reink-standalone";
const DEFAULT_KOBO_FBINK_BIN: &str = "/usr/bin/fbink";
const DEFAULT_KOBO_RESTORE_FLAG: &str = "/mnt/onboard/.kobo/reink-restore";
const DEFAULT_KOBO_TRIAL_REPORT_FILE: &str = "/mnt/onboard/.adds/reink-weather/trial-result.json";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PlatformPaths {
    pub config_path: &'static str,
    pub schedule_file: &'static str,
    pub binary_path: &'static str,
    pub fbink_bin: &'static str,
    pub log_file: &'static str,
    pub stop_file: &'static str,
    pub restore_flag: &'static str,
    pub trial_report_file: &'static str,
}

pub fn default_paths_for_platform(platform: DevicePlatform) -> PlatformPaths {
    match platform {
        DevicePlatform::Kobo => PlatformPaths {
            config_path: DEFAULT_KOBO_CONFIG_PATH,
            schedule_file: DEFAULT_KOBO_SCHEDULE_FILE,
            binary_path: DEFAULT_KOBO_BINARY_PATH,
            fbink_bin: DEFAULT_KOBO_FBINK_BIN,
            log_file: DEFAULT_LOG_FILE,
            stop_file: DEFAULT_STOP_FILE,
            restore_flag: DEFAULT_KOBO_RESTORE_FLAG,
            trial_report_file: DEFAULT_KOBO_TRIAL_REPORT_FILE,
        },
        DevicePlatform::Kindle => PlatformPaths {
            config_path: DEFAULT_KINDLE_CONFIG_PATH,
            schedule_file: DEFAULT_KINDLE_SCHEDULE_FILE,
            binary_path: DEFAULT_KINDLE_BINARY_PATH,
            fbink_bin: DEFAULT_KINDLE_FBINK_BIN,
            log_file: DEFAULT_KINDLE_LOG_FILE,
            stop_file: DEFAULT_KINDLE_STOP_FILE,
            restore_flag: DEFAULT_KINDLE_RESTORE_FLAG,
            trial_report_file: DEFAULT_KINDLE_TRIAL_REPORT_FILE,
        },
    }
}

/// Platform-specific hardware abstraction for Kobo and Kindle devices sharing one ARMv7 binary.
pub trait PlatformBackend {
    fn platform(&self) -> DevicePlatform;
    fn display_name(&self) -> &'static str {
        self.platform().display_name()
    }
    fn supports_autostart(&self) -> bool {
        self.platform().supports_autostart()
    }
    /// Kindle PW5 FBInk 1.25.0 segfaults on `fbink -e`; return `false` on Kindle to skip it safely.
    fn supports_fbink_env_probe(&self) -> bool;

    fn read_battery(&self) -> DeviceBatteryInfo;
    fn apply_frontlight(&self, frontlight: Option<u8>, warmth: Option<u8>);
    fn refresh_screen(
        &self,
        fbink_bin: &str,
        png_path: &Path,
        full_refresh: bool,
    ) -> Result<Duration, String> {
        refresh_screen_with_fbink_for_platform(fbink_bin, png_path, full_refresh, self.platform())
    }
    fn show_centered_message(&self, fbink_bin: &str, message: &str) {
        show_fbink_centered_message_for_platform(fbink_bin, message, self.platform());
    }
    fn show_footer_message(&self, fbink_bin: &str, message: &str) {
        show_fbink_footer_message_for_platform(fbink_bin, message, self.platform());
    }

    fn stop_native_ui(&mut self, keep_gui: bool, logger: &AgentLogger);
    fn restore_native_ui(&mut self, fbink_bin: &str, banner: &str, logger: &AgentLogger) -> bool;
    fn is_native_ui_running(&self) -> bool;

    fn is_wifi_powered_off(&self) -> bool;
    fn wifi_power_off(&mut self, logger: &AgentLogger);
    fn wifi_power_on(&mut self, logger: &AgentLogger);
    fn ensure_wifi_connected(
        &mut self,
        timeout_secs: u64,
        logger: &AgentLogger,
    ) -> Result<u64, String>;

    /// Remove platform autostart hook if supported (no-op on Kindle).
    fn disable_autostart(
        &self,
        config: Option<&StandaloneConfig>,
        logger: &AgentLogger,
    ) -> Result<bool, String>;

    /// Settling delay after powering off Wi-Fi before requesting kernel `mem` suspend.
    fn wifi_off_settle_secs(&self) -> u64 {
        1
    }
}

pub struct KoboPlatform {
    ntx_io_bin: String,
    wifi: Option<WifiController>,
}

impl KoboPlatform {
    pub fn new(ntx_io_bin: String) -> Self {
        Self {
            ntx_io_bin,
            wifi: None,
        }
    }

    fn wifi_mut(&mut self, logger: &AgentLogger) -> &mut WifiController {
        if self.wifi.is_none() {
            self.wifi = Some(WifiController::detect(&self.ntx_io_bin, logger));
        }
        self.wifi.as_mut().expect("wifi initialized")
    }
}

impl PlatformBackend for KoboPlatform {
    fn platform(&self) -> DevicePlatform {
        DevicePlatform::Kobo
    }

    fn supports_fbink_env_probe(&self) -> bool {
        true
    }

    fn read_battery(&self) -> DeviceBatteryInfo {
        read_device_battery()
    }

    fn apply_frontlight(&self, frontlight: Option<u8>, warmth: Option<u8>) {
        apply_frontlight_if_configured(frontlight, warmth);
    }

    fn stop_native_ui(&mut self, keep_gui: bool, logger: &AgentLogger) {
        if keep_gui {
            backup_nickel_env(logger);
            backup_wpa_cmdline(logger);
        } else {
            stop_kobo_ui(logger);
        }
        // Detect Wi-Fi hardware immediately after backing up nickel/wpa state
        let _ = self.wifi_mut(logger);
    }

    fn restore_native_ui(&mut self, fbink_bin: &str, banner: &str, logger: &AgentLogger) -> bool {
        let ntx_io_bin = self.ntx_io_bin.clone();
        hot_restore_kobo_ui(fbink_bin, &ntx_io_bin, banner, self.wifi.as_mut(), logger)
    }

    fn is_native_ui_running(&self) -> bool {
        is_process_running("nickel")
    }

    fn is_wifi_powered_off(&self) -> bool {
        self.wifi.as_ref().is_some_and(|w| w.is_powered_off())
    }

    fn wifi_power_off(&mut self, logger: &AgentLogger) {
        self.wifi_mut(logger).wifi_power_off(logger);
    }

    fn wifi_power_on(&mut self, logger: &AgentLogger) {
        self.wifi_mut(logger).wifi_power_on(logger);
    }

    fn ensure_wifi_connected(
        &mut self,
        timeout_secs: u64,
        logger: &AgentLogger,
    ) -> Result<u64, String> {
        self.wifi_mut(logger)
            .ensure_wifi_connected(timeout_secs, logger)
    }

    fn disable_autostart(
        &self,
        config: Option<&StandaloneConfig>,
        logger: &AgentLogger,
    ) -> Result<bool, String> {
        let udev_rule_path = config
            .map(|c| c.boot_guard.udev_rule_path.as_str())
            .unwrap_or("/etc/udev/rules.d/99-reink-standalone.rules");
        let removed = disable_udev_autostart(Path::new(udev_rule_path))?;
        logger.log(&format!(
            "udev autostart rule ({udev_rule_path}): {}",
            if removed { "removed" } else { "already absent" }
        ));
        Ok(removed)
    }
}

pub struct KindlePlatform {
    wifi: KindleWifiController,
}

impl KindlePlatform {
    pub fn new() -> Self {
        Self {
            wifi: KindleWifiController::new(),
        }
    }
}

impl Default for KindlePlatform {
    fn default() -> Self {
        Self::new()
    }
}

impl PlatformBackend for KindlePlatform {
    fn platform(&self) -> DevicePlatform {
        DevicePlatform::Kindle
    }

    fn supports_fbink_env_probe(&self) -> bool {
        false
    }

    fn read_battery(&self) -> DeviceBatteryInfo {
        read_kindle_battery()
    }

    fn apply_frontlight(&self, frontlight: Option<u8>, warmth: Option<u8>) {
        apply_kindle_frontlight(frontlight, warmth);
    }

    fn stop_native_ui(&mut self, keep_gui: bool, logger: &AgentLogger) {
        stop_kindle_ui(keep_gui, logger);
    }

    fn restore_native_ui(&mut self, fbink_bin: &str, banner: &str, logger: &AgentLogger) -> bool {
        self.wifi.wifi_power_on(logger);
        restore_kindle_ui(fbink_bin, banner, logger)
    }

    fn is_native_ui_running(&self) -> bool {
        is_kindle_gui_running()
    }

    fn is_wifi_powered_off(&self) -> bool {
        self.wifi.is_powered_off()
    }

    fn wifi_power_off(&mut self, logger: &AgentLogger) {
        self.wifi.wifi_power_off(logger);
    }

    fn wifi_power_on(&mut self, logger: &AgentLogger) {
        self.wifi.wifi_power_on(logger);
    }

    fn ensure_wifi_connected(
        &mut self,
        timeout_secs: u64,
        logger: &AgentLogger,
    ) -> Result<u64, String> {
        self.wifi.ensure_wifi_connected(timeout_secs, logger)
    }

    fn disable_autostart(
        &self,
        _config: Option<&StandaloneConfig>,
        logger: &AgentLogger,
    ) -> Result<bool, String> {
        logger.log("Kindle safe resident mode: no rootfs autostart hook to remove");
        Ok(false)
    }

    fn wifi_off_settle_secs(&self) -> u64 {
        2
    }
}

pub fn create_platform_backend(
    platform: DevicePlatform,
    config: Option<&StandaloneConfig>,
) -> Box<dyn PlatformBackend> {
    match platform {
        DevicePlatform::Kobo => {
            let ntx_io_bin = config
                .map(|c| c.device.ntx_io_bin.clone())
                .unwrap_or_else(|| "/usr/local/reink-weather/bin/ntx-io".to_string());
            Box::new(KoboPlatform::new(ntx_io_bin))
        }
        DevicePlatform::Kindle => Box::new(KindlePlatform::new()),
    }
}

pub fn read_battery_for_platform(platform: DevicePlatform) -> DeviceBatteryInfo {
    match platform {
        DevicePlatform::Kobo => read_device_battery(),
        DevicePlatform::Kindle => read_kindle_battery(),
    }
}

pub fn apply_frontlight_for_platform(
    platform: DevicePlatform,
    frontlight: Option<u8>,
    warmth: Option<u8>,
) {
    match platform {
        DevicePlatform::Kobo => apply_frontlight_if_configured(frontlight, warmth),
        DevicePlatform::Kindle => apply_kindle_frontlight(frontlight, warmth),
    }
}

/// Lightweight file modification stamp (`mtime` + byte size) used to detect USB-awake
/// updates to `config.json` or an external synced `schedule.json` without polling hashes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FileStamp {
    pub modified: Option<SystemTime>,
    pub len: u64,
}

impl FileStamp {
    pub fn read(path: &Path) -> Option<Self> {
        let meta = fs::metadata(path).ok()?;
        Some(Self {
            modified: meta.modified().ok(),
            len: meta.len(),
        })
    }
}

/// Watches `config.json` (and optional `sync.scheduleFile`) for changes pushed over SSH
/// while the device is awake on USB power.
#[derive(Debug, Clone)]
pub struct ConfigReloadWatcher {
    enabled: bool,
    config_path: PathBuf,
    config_stamp: Option<FileStamp>,
    schedule_path: Option<PathBuf>,
    schedule_stamp: Option<FileStamp>,
}

impl ConfigReloadWatcher {
    pub fn new(config_path: PathBuf, schedule_path: Option<PathBuf>, enabled: bool) -> Self {
        let config_stamp = FileStamp::read(&config_path);
        let schedule_stamp = schedule_path.as_deref().and_then(FileStamp::read);
        Self {
            enabled,
            config_path,
            config_stamp,
            schedule_path,
            schedule_stamp,
        }
    }

    pub fn update_schedule_path(&mut self, schedule_path: Option<PathBuf>, enabled: bool) {
        self.enabled = enabled;
        self.schedule_path = schedule_path;
        self.refresh_stamps();
    }

    pub fn refresh_stamps(&mut self) {
        self.config_stamp = FileStamp::read(&self.config_path);
        self.schedule_stamp = self.schedule_path.as_deref().and_then(FileStamp::read);
    }

    /// Returns a human-readable reload reason when `SIGHUP` or a watched file change is detected.
    pub fn check_reload_trigger(&mut self) -> Option<String> {
        if take_reload_requested() {
            self.refresh_stamps();
            return Some("sighup".to_string());
        }
        if !self.enabled {
            return None;
        }
        let current_cfg = FileStamp::read(&self.config_path);
        if current_cfg != self.config_stamp && current_cfg.is_some() {
            self.config_stamp = current_cfg;
            return Some("config_modified".to_string());
        }
        if let Some(ref sched_path) = self.schedule_path {
            let current_sched = FileStamp::read(sched_path);
            if current_sched != self.schedule_stamp {
                self.schedule_stamp = current_sched;
                return Some("schedule_modified".to_string());
            }
        }
        None
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PlatformSleepOutcome {
    WokeNormally { slept_seconds: i64, used_rtc_mem: bool },
    ReloadRequested { slept_seconds: i64, reason: String },
    EscapeTriggered { reason: String },
}

/// Shared hardware RTC `mem` deep-sleep loop for both Kobo and Kindle.
/// - On battery (`usb_online == false`): powers off Wi-Fi, writes UTC epoch to `rtc0/wakealarm`,
///   and suspends via `/sys/power/state = mem`.
/// - On USB power (`usb_online == true`): immediately brings Wi-Fi back online for SSH/console
///   access and polls in 2s slices for escape flags, `SIGHUP`, or config/schedule file updates.
pub fn sleep_until_next_with_platform(
    sleep_seconds: u32,
    backend: &mut dyn PlatformBackend,
    restore_flag_path: &Path,
    stop_file_path: &Path,
    reload_watcher: &mut ConfigReloadWatcher,
    allow_rtc_mem: bool,
    logger: &AgentLogger,
) -> PlatformSleepOutcome {
    let clamped = sleep_seconds.max(15) as i64;
    let t0 = read_rtc_epoch();
    let target = t0 + clamped;
    let initial_usb = backend.read_battery().usb_online == Some(true);

    logger.log(&format!(
        "SLEEP start platform={} duration={clamped}s target_epoch={target} usb_online={initial_usb} allow_rtc_mem={allow_rtc_mem}",
        backend.platform().as_str()
    ));

    let mut wifi_down = false;
    let mut used_rtc_mem = false;
    let settle_secs = backend.wifi_off_settle_secs();

    if allow_rtc_mem && !initial_usb {
        backend.wifi_power_off(logger);
        wifi_down = true;
        thread::sleep(Duration::from_secs(settle_secs));
    }

    loop {
        if let Some(reason) = check_escape_hatch(restore_flag_path, stop_file_path) {
            clear_wakealarm();
            return PlatformSleepOutcome::EscapeTriggered { reason };
        }

        if let Some(reason) = reload_watcher.check_reload_trigger() {
            clear_wakealarm();
            let slept = (read_rtc_epoch() - t0).max(0);
            logger.log(&format!(
                "SLEEP interrupted for hot-reload (reason={reason}, slept={slept}s)"
            ));
            return PlatformSleepOutcome::ReloadRequested {
                slept_seconds: slept,
                reason,
            };
        }

        let now = read_rtc_epoch();
        let rem = target - now;
        if rem <= 0 {
            break;
        }

        let usb_now = backend.read_battery().usb_online == Some(true);
        if !allow_rtc_mem || usb_now {
            if usb_now && wifi_down {
                logger.log(
                    "USB power detected during sleep; restoring Wi-Fi for SSH / remote sync & restore access",
                );
                match backend.ensure_wifi_connected(25, logger) {
                    Ok(secs) => {
                        logger.log(&format!(
                            "USB awake Wi-Fi ready in {secs}s (staying awake while USB is connected)"
                        ));
                    }
                    Err(err) => {
                        logger.log(&format!(
                            "WARNING: USB awake Wi-Fi reconnect failed ({err}); staying awake while USB is connected"
                        ));
                    }
                }
                wifi_down = false;
            }
            let step = rem.min(2) as u64;
            thread::sleep(Duration::from_secs(step));
            continue;
        }

        if !wifi_down {
            backend.wifi_power_off(logger);
            wifi_down = true;
            thread::sleep(Duration::from_secs(settle_secs));
            continue;
        }

        if rem <= 4 {
            thread::sleep(Duration::from_secs(rem as u64));
            break;
        }

        if let Err(err) = set_wakealarm(target) {
            logger.log(&format!(
                "RTC wakealarm setup failed ({err}); falling back to sleep"
            ));
            thread::sleep(Duration::from_secs(rem.min(5) as u64));
            continue;
        }

        sync_filesystems();
        let mem_res = fs::write(SYS_POWER_STATE_PATH, "mem\n");
        let now2 = read_rtc_epoch();
        let slept = now2 - t0;
        let rem2 = target - now2;
        match mem_res {
            Ok(()) => {
                used_rtc_mem = true;
                logger.log(&format!(
                    "RTC_WAKE rc=0 slept={slept}s remaining={rem2}s usb={}",
                    backend.read_battery().usb_online == Some(true)
                ));
                if rem2 > 4 {
                    thread::sleep(Duration::from_secs(2));
                }
            }
            Err(err) => {
                logger.log(&format!(
                    "RTC_WAKE failed ({err}) slept={slept}s remaining={rem2}s; retrying in 3s"
                ));
                thread::sleep(Duration::from_secs(3));
            }
        }
    }

    clear_wakealarm();
    let total_slept = (read_rtc_epoch() - t0).max(0);
    PlatformSleepOutcome::WokeNormally {
        slept_seconds: total_slept,
        used_rtc_mem,
    }
}

#[derive(Debug, Clone)]
pub struct PlatformRestoreReport {
    pub platform: DevicePlatform,
    pub reason: String,
    pub autostart_removed: bool,
    pub cwa_api_key_wiped: bool,
    pub schedule_removed: bool,
    pub restore_flag_removed: bool,
    pub ui_restored: bool,
}

/// Unified safe restore sequence for both Kobo and Kindle:
/// 1. Clear RTC wakealarm
/// 2. Remove platform autostart hook if supported (Kobo `udev`; Kindle no-op)
/// 3. Wipe `CWA_API_KEY` from `config.json` (or delete entire config when `delete_whole_config = true`)
/// 4. Remove restore flag, `STOP`, and PID files
/// 5. Restore native reading UI (Kobo 6s hot-restore `nickel`, Kindle `initctl start lab126_gui`)
pub fn perform_platform_safe_restore(
    config_path: &Path,
    config: Option<&StandaloneConfig>,
    backend: &mut dyn PlatformBackend,
    reason: &str,
    delete_whole_config: bool,
    keep_gui: bool,
    logger: &AgentLogger,
) -> PlatformRestoreReport {
    let platform = backend.platform();
    let defaults = default_paths_for_platform(platform);

    logger.log(&format!(
        "=== SAFE RESTORE START (platform={}, reason={reason}, delete_config={delete_whole_config}, keep_gui={keep_gui}) ===",
        platform.as_str()
    ));

    let fbink_bin = config
        .map(|c| c.device.fbink_bin.as_str())
        .unwrap_or(defaults.fbink_bin);
    let restore_flag_path = config
        .map(|c| c.boot_guard.restore_flag_path.as_str())
        .unwrap_or(defaults.restore_flag);

    clear_wakealarm();

    let autostart_removed = match backend.disable_autostart(config, logger) {
        Ok(removed) => removed,
        Err(err) => {
            logger.log(&format!("WARNING: {err}"));
            false
        }
    };

    let cwa_api_key_wiped = match wipe_cwa_api_key_in_config(config_path, delete_whole_config) {
        Ok(wiped) => {
            logger.log(&format!(
                "config secret scrub ({}): {}",
                config_path.display(),
                if wiped { "wiped" } else { "already clean/absent" }
            ));
            wiped
        }
        Err(err) => {
            logger.log(&format!("WARNING: {err}"));
            false
        }
    };

    let schedule_path = config
        .map(|c| c.effective_schedule_file())
        .unwrap_or_else(|| PathBuf::from(defaults.schedule_file));
    let schedule_removed = if schedule_path.exists() {
        match fs::remove_file(&schedule_path) {
            Ok(()) => {
                logger.log(&format!(
                    "schedule privacy scrub ({}): removed",
                    schedule_path.display()
                ));
                true
            }
            Err(err) => {
                logger.log(&format!(
                    "WARNING: failed to remove schedule file \"{}\": {err}",
                    schedule_path.display()
                ));
                false
            }
        }
    } else {
        false
    };

    let restore_flag_removed = if Path::new(restore_flag_path).exists() {
        fs::remove_file(restore_flag_path).is_ok()
    } else {
        false
    };
    let _ = fs::remove_file(defaults.stop_file);
    remove_pid_file(Path::new(DEFAULT_PID_FILE));

    sync_filesystems();

    let ui_restored = if keep_gui {
        if backend.is_wifi_powered_off() {
            backend.wifi_power_on(logger);
        }
        logger.log(&format!(
            "keep_gui=true: skipping {} UI restore",
            backend.display_name()
        ));
        backend.is_native_ui_running()
    } else {
        let banner = match platform {
            DevicePlatform::Kobo => format!("ReInk Restoring Kobo UI ({reason})..."),
            DevicePlatform::Kindle => {
                format!("ReInk Restoring Kindle UI ({reason}, 30-60s)...")
            }
        };
        backend.restore_native_ui(fbink_bin, &banner, logger)
    };

    logger.log(&format!(
        "=== SAFE RESTORE COMPLETE (platform={}, autostart_removed={autostart_removed}, key_wiped={cwa_api_key_wiped}, schedule_removed={schedule_removed}, flag_removed={restore_flag_removed}, ui_restored={ui_restored}) ===",
        platform.as_str()
    ));

    PlatformRestoreReport {
        platform,
        reason: reason.to_string(),
        autostart_removed,
        cwa_api_key_wiped,
        schedule_removed,
        restore_flag_removed,
        ui_restored,
    }
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    use crate::config::{DevicePlatform, StandaloneConfig};
    use crate::kobo::{AgentLogger, request_reload, reset_reload_flag};

    use super::{
        ConfigReloadWatcher, create_platform_backend, default_paths_for_platform,
        perform_platform_safe_restore,
    };

    fn unique_tmp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("time")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("reink-platform-test-{tag}-{nanos}"));
        fs::create_dir_all(&dir).expect("create tmp dir");
        dir
    }

    #[test]
    fn resolves_platform_default_paths_and_capabilities() {
        let kobo_paths = default_paths_for_platform(DevicePlatform::Kobo);
        assert_eq!(kobo_paths.fbink_bin, "/usr/bin/fbink");
        assert!(kobo_paths.config_path.starts_with("/mnt/onboard/"));

        let kindle_paths = default_paths_for_platform(DevicePlatform::Kindle);
        assert_eq!(kindle_paths.fbink_bin, "/var/local/kmc/kindlehf/bin/fbink");
        assert_eq!(kindle_paths.config_path, "/var/local/reink-weather/config.json");
        assert_eq!(kindle_paths.log_file, "/mnt/us/reink-weather/standalone.log");

        let kobo_backend = create_platform_backend(DevicePlatform::Kobo, None);
        assert!(kobo_backend.supports_autostart());
        assert!(kobo_backend.supports_fbink_env_probe());

        let kindle_backend = create_platform_backend(DevicePlatform::Kindle, None);
        assert!(!kindle_backend.supports_autostart());
        assert!(!kindle_backend.supports_fbink_env_probe());
    }

    #[test]
    fn config_reload_watcher_detects_sighup_config_and_schedule_changes() {
        reset_reload_flag();
        let dir = unique_tmp_dir("reload-watcher");
        let cfg_path = dir.join("config.json");
        let sched_path = dir.join("schedule.json");

        fs::write(&cfg_path, "{\"v\":1}").expect("write cfg");
        let mut watcher = ConfigReloadWatcher::new(cfg_path.clone(), Some(sched_path.clone()), true);
        assert_eq!(watcher.check_reload_trigger(), None);

        // 1. SIGHUP trigger
        request_reload();
        assert_eq!(watcher.check_reload_trigger().as_deref(), Some("sighup"));
        assert_eq!(watcher.check_reload_trigger(), None);

        // 2. config.json content length change
        fs::write(&cfg_path, "{\"v\":1,\"updated\":true}").expect("update cfg");
        assert_eq!(
            watcher.check_reload_trigger().as_deref(),
            Some("config_modified")
        );
        assert_eq!(watcher.check_reload_trigger(), None);

        // 3. external schedule.json created
        fs::write(&sched_path, "{\"events\":[]}").expect("write schedule");
        assert_eq!(
            watcher.check_reload_trigger().as_deref(),
            Some("schedule_modified")
        );
        assert_eq!(watcher.check_reload_trigger(), None);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn kindle_safe_restore_wipes_api_key_without_touching_autostart() {
        let dir = unique_tmp_dir("kindle-restore");
        let cfg_path = dir.join("config.json");
        let flag_path = dir.join("reink-restore");
        let log_path = dir.join("standalone.log");

        let secret = "CWA-KINDLE-SECRET-9876";
        let mut cfg = StandaloneConfig::parse_json(include_str!("../config.example.json"))
            .expect("example config");
        cfg.device.platform = Some(DevicePlatform::Kindle);
        cfg.device.profile_id = "kindle-pw5".to_string();
        cfg.providers.cwa.api_key = secret.to_string();
        cfg.boot_guard.restore_flag_path = flag_path.display().to_string();

        fs::write(
            &cfg_path,
            serde_json::to_string_pretty(&cfg).expect("serialize"),
        )
        .expect("write cfg");
        fs::write(&flag_path, "restore").expect("write flag");

        let logger = AgentLogger::new(Some(log_path.clone()), Some(secret.to_string()), 480, false);
        let mut backend = create_platform_backend(DevicePlatform::Kindle, Some(&cfg));
        let report = perform_platform_safe_restore(
            &cfg_path,
            Some(&cfg),
            backend.as_mut(),
            "manual_restore",
            false,
            true,
            &logger,
        );

        assert_eq!(report.platform, DevicePlatform::Kindle);
        assert!(!report.autostart_removed);
        assert!(report.cwa_api_key_wiped);
        assert!(report.restore_flag_removed);
        assert!(!flag_path.exists());

        let after = fs::read_to_string(&cfg_path).expect("read scrubbed config");
        assert!(!after.contains(secret));

        let log_text = fs::read_to_string(&log_path).expect("read log");
        assert!(!log_text.contains(secret));
        assert!(log_text.contains("platform=kindle"));

        let _ = fs::remove_dir_all(&dir);
    }
}
