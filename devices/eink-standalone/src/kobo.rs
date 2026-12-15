use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread;
use std::time::{Duration, Instant};

use chrono::{FixedOffset, Utc};

use crate::config::{StandaloneConfig, redact_secret};
use crate::fbink::{read_device_battery, show_fbink_centered_message};

pub const DEFAULT_PID_FILE: &str = "/tmp/reink-standalone.pid";
pub const DEFAULT_NICKEL_ENV_JSON: &str = "/tmp/reink-nickel-env.json";
pub const DEFAULT_NICKEL_ENV_SH: &str = "/tmp/reink-nickel-env.sh";
pub const DEFAULT_PERSISTED_NICKEL_ENV_JSON: &str =
    "/mnt/onboard/.adds/reink-weather/nickel-env.json";
pub const DEFAULT_WPA_CMD_JSON: &str = "/tmp/reink-wpa-cmd.json";
pub const DEFAULT_LOG_FILE: &str = "/mnt/onboard/.adds/reink-weather/standalone.log";
pub const DEFAULT_STOP_FILE: &str = "/mnt/onboard/.adds/reink-weather/STOP";

const RTC_SINCE_EPOCH_PATH: &str = "/sys/class/rtc/rtc0/since_epoch";
const RTC_WAKEALARM_PATH: &str = "/sys/class/rtc/rtc0/wakealarm";
const SYS_POWER_STATE_PATH: &str = "/sys/power/state";
const SICKEL_FROZEN_PATH: &str = "/mnt/onboard/.kobo/sickel_frozen";
const LOG_ROTATE_MAX_BYTES: u64 = 204_800; // 200 KiB
const SYSTEM_PATH: &str = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

#[cfg(target_os = "linux")]
const NTX_IO_DEVICE: &str = "/dev/ntx_io";
#[cfg(target_os = "linux")]
const CM_WIFI_CTRL: libc::c_ulong = 208;

static TERMINATE_REQUESTED: AtomicBool = AtomicBool::new(false);
static RELOAD_REQUESTED: AtomicBool = AtomicBool::new(false);

#[cfg(unix)]
extern "C" fn handle_termination_signal(_sig: libc::c_int) {
    TERMINATE_REQUESTED.store(true, Ordering::Relaxed);
}

#[cfg(unix)]
extern "C" fn handle_reload_signal(_sig: libc::c_int) {
    RELOAD_REQUESTED.store(true, Ordering::Relaxed);
}

/// Register async-signal-safe `SIGINT`/`SIGTERM` (shutdown) and `SIGHUP` (hot-reload) handlers.
pub fn install_signal_handlers() {
    #[cfg(unix)]
    unsafe {
        libc::signal(
            libc::SIGINT,
            handle_termination_signal as *const () as libc::sighandler_t,
        );
        libc::signal(
            libc::SIGTERM,
            handle_termination_signal as *const () as libc::sighandler_t,
        );
        libc::signal(
            libc::SIGHUP,
            handle_reload_signal as *const () as libc::sighandler_t,
        );
    }
}

pub fn is_termination_requested() -> bool {
    TERMINATE_REQUESTED.load(Ordering::Relaxed)
}

pub fn request_termination() {
    TERMINATE_REQUESTED.store(true, Ordering::Relaxed);
}

pub fn reset_termination_flag() {
    TERMINATE_REQUESTED.store(false, Ordering::Relaxed);
}

pub fn is_reload_requested() -> bool {
    RELOAD_REQUESTED.load(Ordering::Relaxed)
}

pub fn take_reload_requested() -> bool {
    RELOAD_REQUESTED.swap(false, Ordering::Relaxed)
}

pub fn request_reload() {
    RELOAD_REQUESTED.store(true, Ordering::Relaxed);
}

pub fn reset_reload_flag() {
    RELOAD_REQUESTED.store(false, Ordering::Relaxed);
}

/// SD/flash-friendly rotating logger that always redacts `CWA_API_KEY`.
#[derive(Debug, Clone)]
pub struct AgentLogger {
    log_path: Option<PathBuf>,
    secret: String,
    tz_offset_seconds: i32,
    echo_stderr: bool,
}

impl AgentLogger {
    pub fn new(
        log_path: Option<PathBuf>,
        secret: Option<String>,
        tz_offset_minutes: i32,
        echo_stderr: bool,
    ) -> Self {
        Self {
            log_path,
            secret: secret.unwrap_or_default(),
            tz_offset_seconds: tz_offset_minutes * 60,
            echo_stderr,
        }
    }

    pub fn log(&self, message: &str) {
        let sanitized = redact_secret(message, &self.secret);
        let offset = FixedOffset::east_opt(self.tz_offset_seconds)
            .unwrap_or_else(|| FixedOffset::east_opt(8 * 3600).expect("valid +08:00"));
        let ts = Utc::now().with_timezone(&offset).format("%Y-%m-%d %H:%M:%S");
        let line = format!("[{ts}] {sanitized}\n");

        if self.echo_stderr {
            eprint!("{line}");
        }

        if let Some(path) = &self.log_path {
            if let Some(parent) = path.parent() {
                if !parent.as_os_str().is_empty() {
                    let _ = fs::create_dir_all(parent);
                }
            }
            if let Ok(meta) = fs::metadata(path) {
                if meta.len() > LOG_ROTATE_MAX_BYTES {
                    let rotated = PathBuf::from(format!("{}.1", path.display()));
                    let _ = fs::rename(path, rotated);
                }
            }
            if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(path) {
                let _ = f.write_all(line.as_bytes());
            }
        }
    }
}

/// Replace any existing daemon recorded in `pid_file`, then write current PID.
pub fn acquire_pid_file(pid_file: &Path, logger: &AgentLogger) {
    let my_pid = std::process::id();
    if let Ok(raw) = fs::read_to_string(pid_file) {
        if let Ok(old_pid) = raw.trim().parse::<u32>() {
            if old_pid > 1 && old_pid != my_pid {
                #[cfg(unix)]
                unsafe {
                    if libc::kill(old_pid as libc::pid_t, 0) == 0 {
                        logger.log(&format!(
                            "Stopping previous reink-standalone instance (pid={old_pid})"
                        ));
                        libc::kill(old_pid as libc::pid_t, libc::SIGTERM);
                        thread::sleep(Duration::from_secs(1));
                    }
                }
            }
        }
    }
    let _ = fs::write(pid_file, format!("{my_pid}\n"));
}

pub fn remove_pid_file(pid_file: &Path) {
    let _ = fs::remove_file(pid_file);
}

/// Parse NUL-delimited `/proc/<pid>/environ` bytes into a sorted key-value map.
pub fn parse_proc_environ_bytes(bytes: &[u8]) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    for entry in bytes.split(|&b| b == 0) {
        if entry.is_empty() {
            continue;
        }
        let text = String::from_utf8_lossy(entry);
        let Some((key, val)) = text.split_once('=') else {
            continue;
        };
        if is_valid_env_name(key) {
            map.insert(key.to_string(), val.to_string());
        }
    }
    map
}

fn is_valid_env_name(name: &str) -> bool {
    let mut chars = name.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !(first.is_ascii_alphabetic() || first == '_') {
        return false;
    }
    chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// Format an environment map as POSIX shell `export KEY='...'` lines (compatible with `KoboDriver`).
pub fn format_shell_env_exports(env: &BTreeMap<String, String>) -> String {
    let mut out = String::new();
    for (k, v) in env {
        if !is_valid_env_name(k) {
            continue;
        }
        let escaped = v.replace('\'', "'\\''");
        out.push_str(&format!("export {k}='{escaped}'\n"));
    }
    out
}

/// Parse NUL-delimited `/proc/<pid>/cmdline` bytes into argv.
pub fn parse_proc_cmdline_bytes(bytes: &[u8]) -> Vec<String> {
    bytes
        .split(|&b| b == 0)
        .filter(|s| !s.is_empty())
        .map(|s| String::from_utf8_lossy(s).to_string())
        .collect()
}

/// Wipe `providers.cwa.apiKey` in `config.json` (or delete the entire config file if requested).
/// Returns `Ok(true)` if the file was modified or deleted, `Ok(false)` if not found / already clean.
pub fn wipe_cwa_api_key_in_config(
    config_path: &Path,
    delete_whole_config: bool,
) -> Result<bool, String> {
    if !config_path.exists() {
        return Ok(false);
    }

    if delete_whole_config {
        fs::remove_file(config_path).map_err(|err| {
            format!(
                "Failed to remove config file \"{}\": {err}",
                config_path.display()
            )
        })?;
        return Ok(true);
    }

    let raw = fs::read_to_string(config_path).map_err(|err| {
        format!(
            "Failed to read config file \"{}\" for key wipe: {err}",
            config_path.display()
        )
    })?;

    let mut val: serde_json::Value = serde_json::from_str(&raw).map_err(|err| {
        format!(
            "Failed to parse config JSON \"{}\" for key wipe: {err}",
            config_path.display()
        )
    })?;

    let mut changed = false;
    if let Some(cwa_obj) = val
        .get_mut("providers")
        .and_then(|p| p.get_mut("cwa"))
        .and_then(|c| c.as_object_mut())
    {
        let existing_non_empty = cwa_obj
            .get("apiKey")
            .and_then(|k| k.as_str())
            .is_some_and(|s| !s.trim().is_empty());
        if existing_non_empty {
            cwa_obj.insert("apiKey".to_string(), serde_json::Value::String(String::new()));
            changed = true;
        }
    }

    if !changed {
        return Ok(false);
    }

    let serialized = serde_json::to_string_pretty(&val)
        .map_err(|err| format!("Failed to serialize scrubbed config JSON: {err}"))?
        + "\n";

    let tmp_path = PathBuf::from(format!("{}.wipe.tmp", config_path.display()));
    {
        let mut f = fs::File::create(&tmp_path).map_err(|err| {
            format!(
                "Failed to create temp file \"{}\": {err}",
                tmp_path.display()
            )
        })?;
        f.write_all(serialized.as_bytes()).map_err(|err| {
            format!("Failed to write scrubbed config \"{}\": {err}", tmp_path.display())
        })?;
        let _ = f.sync_all();
    }
    fs::rename(&tmp_path, config_path).map_err(|err| {
        let _ = fs::remove_file(&tmp_path);
        format!(
            "Failed to replace config file \"{}\": {err}",
            config_path.display()
        )
    })?;

    Ok(true)
}

/// Remove the non-invasive udev autostart rule so cold boots return cleanly to stock Kobo UI.
pub fn disable_udev_autostart(udev_rule_path: &Path) -> Result<bool, String> {
    if !udev_rule_path.exists() {
        return Ok(false);
    }
    fs::remove_file(udev_rule_path).map_err(|err| {
        format!(
            "Failed to remove udev rule \"{}\": {err}",
            udev_rule_path.display()
        )
    })?;
    Ok(true)
}

/// Generate the canonical non-invasive Kobo udev rule content (`99-reink-standalone.rules`).
/// Triggers once after `/etc/init.d/rcS` mounts `/mnt/onboard` and starts `nickel`
/// (`ENV{STARTUP}!="1"` skips early pre-mount `udevadm trigger` when `/etc/udev.tgz` is absent).
pub fn render_udev_rule(boot_script_path: &str) -> String {
    format!(
        "# ReInk Weather Standalone autostart (ADR-012) — non-invasive, zero /etc/init.d/rcS edits\n\
         # Fires on rcS late `udevadm trigger` after /mnt/onboard is mounted and nickel is started.\n\
         KERNEL==\"loop0\", ACTION==\"add\", ENV{{STARTUP}}!=\"1\", RUN+=\"{boot_script_path}\"\n"
    )
}

/// Generate the canonical POSIX `/bin/sh` udev launcher wrapper (`reink-standalone-boot.sh`).
pub fn render_udev_boot_script(
    binary_path: &str,
    config_path: &str,
    restore_flag_path: &str,
    udev_rule_path: &str,
) -> String {
    let lines = [
        "#!/bin/sh",
        "# ReInk Weather — Non-invasive Kobo udev cold-boot launcher (ADR-012)",
        "# Immediately forks into background so udevd is never blocked.",
        "",
        "export PATH=\"/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin\"",
        "",
        &format!("BIN=\"{binary_path}\""),
        &format!("CFG=\"{config_path}\""),
        &format!("RESTORE_FLAG=\"{restore_flag_path}\""),
        &format!("UDEV_RULE=\"{udev_rule_path}\""),
        "LOCK_DIR=\"/tmp/reink-standalone-boot.lock\"",
        "",
        "# Atomic single-shot boot guard so repeated udev events never double-launch",
        "if ! mkdir \"$LOCK_DIR\" 2>/dev/null; then",
        "  exit 0",
        "fi",
        "",
        "(",
        "  # Wait up to 30s for /mnt/onboard to be mounted",
        "  WAITED=0",
        "  while [ \"$WAITED\" -lt 30 ]; do",
        "    if [ -d /mnt/onboard/.kobo ]; then",
        "      break",
        "    fi",
        "    sleep 1",
        "    WAITED=$((WAITED + 1))",
        "  done",
        "",
        "  # Escape hatch check first: if .kobo/reink-restore exists, disable autostart & wipe key",
        "  # without interrupting nickel boot.",
        "  if [ -e \"$RESTORE_FLAG\" ]; then",
        "    if [ -x \"$BIN\" ]; then",
        "      \"$BIN\" --config \"$CFG\" --restore --reason restore_flag --keep-gui >/dev/null 2>&1 || true",
        "    else",
        "      rm -f \"$UDEV_RULE\" \"$RESTORE_FLAG\" 2>/dev/null || true",
        "    fi",
        "    sync",
        "    exit 0",
        "  fi",
        "",
        "  if [ ! -x \"$BIN\" ] || [ ! -f \"$CFG\" ]; then",
        "    exit 0",
        "  fi",
        "",
        "  # Give rcS / nickel a brief window to initialize env & dbus so hot-restore snapshot is complete",
        "  NWAIT=0",
        "  while [ \"$NWAIT\" -lt 12 ]; do",
        "    if pidof nickel >/dev/null 2>&1; then",
        "      sleep 2",
        "      break",
        "    fi",
        "    sleep 1",
        "    NWAIT=$((NWAIT + 1))",
        "  done",
        "",
        "  exec \"$BIN\" --config \"$CFG\" --daemon --cold-boot",
        ") </dev/null >/dev/null 2>&1 &",
        "exit 0",
        "",
    ];
    lines.join("\n")
}

/// Install the non-invasive udev autostart rule and launcher wrapper script.
pub fn install_udev_autostart(
    udev_rule_path: &Path,
    boot_script_path: &Path,
    binary_path: &Path,
    config_path: &Path,
    restore_flag_path: &str,
) -> Result<(), String> {
    if let Some(parent) = boot_script_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create \"{}\": {e}", parent.display()))?;
    }
    if let Some(parent) = udev_rule_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create \"{}\": {e}", parent.display()))?;
    }

    let script = render_udev_boot_script(
        &binary_path.display().to_string(),
        &config_path.display().to_string(),
        restore_flag_path,
        &udev_rule_path.display().to_string(),
    );
    fs::write(boot_script_path, script)
        .map_err(|e| format!("Failed to write \"{}\": {e}", boot_script_path.display()))?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let perms = fs::Permissions::from_mode(0o755);
        fs::set_permissions(boot_script_path, perms)
            .map_err(|e| format!("Failed to chmod +x \"{}\": {e}", boot_script_path.display()))?;
    }

    let rule = render_udev_rule(&boot_script_path.display().to_string());
    fs::write(udev_rule_path, rule)
        .map_err(|e| format!("Failed to write \"{}\": {e}", udev_rule_path.display()))?;

    sync_filesystems();
    Ok(())
}

/// Check if any escape hatch condition is currently active.
pub fn check_escape_hatch(restore_flag_path: &Path, stop_file_path: &Path) -> Option<String> {
    if is_termination_requested() {
        return Some("signal".to_string());
    }
    if restore_flag_path.exists() {
        return Some("restore_flag".to_string());
    }
    if stop_file_path.exists() {
        return Some("stop_file".to_string());
    }
    None
}

pub fn sync_filesystems() {
    #[cfg(unix)]
    unsafe {
        libc::sync();
    }
}

fn resolve_command_path(program: &str) -> String {
    if program.contains('/') {
        return program.to_string();
    }
    for dir in SYSTEM_PATH.split(':') {
        let candidate = format!("{dir}/{program}");
        if Path::new(&candidate).exists() {
            return candidate;
        }
    }
    program.to_string()
}

pub(crate) fn system_command(program: &str) -> Command {
    let mut cmd = Command::new(resolve_command_path(program));
    cmd.env("PATH", SYSTEM_PATH);
    cmd
}

pub fn find_first_pid(process_name: &str) -> Option<u32> {
    let output = system_command("pidof").arg(process_name).output().ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    stdout
        .split_whitespace()
        .next()
        .and_then(|s| s.parse::<u32>().ok())
}

pub fn is_process_running(process_name: &str) -> bool {
    find_first_pid(process_name).is_some()
}

/// Snapshot `/proc/<nickel_pid>/environ` to `/tmp/reink-nickel-env.{json,sh}` and persist a backup copy.
pub fn backup_nickel_env(logger: &AgentLogger) -> Option<BTreeMap<String, String>> {
    let pid = find_first_pid("nickel")?;
    let raw = fs::read(format!("/proc/{pid}/environ")).ok()?;
    let env_map = parse_proc_environ_bytes(&raw);
    if env_map.is_empty() {
        return None;
    }

    if let Ok(json) = serde_json::to_string_pretty(&env_map) {
        let _ = fs::write(DEFAULT_NICKEL_ENV_JSON, &json);
        // Persist a copy for cold-boot fallback only if content changed (flash-friendly)
        let persisted = Path::new(DEFAULT_PERSISTED_NICKEL_ENV_JSON);
        let unchanged = fs::read_to_string(persisted)
            .ok()
            .is_some_and(|existing| existing == json);
        if !unchanged {
            if let Some(parent) = persisted.parent() {
                let _ = fs::create_dir_all(parent);
            }
            let _ = fs::write(persisted, &json);
        }
    }

    let sh = format_shell_env_exports(&env_map);
    let _ = fs::write(DEFAULT_NICKEL_ENV_SH, sh);
    logger.log(&format!(
        "Backed up nickel environment (pid={pid}, vars={})",
        env_map.len()
    ));
    Some(env_map)
}

pub fn load_backed_up_nickel_env() -> BTreeMap<String, String> {
    for path in [DEFAULT_NICKEL_ENV_JSON, DEFAULT_PERSISTED_NICKEL_ENV_JSON] {
        if let Ok(raw) = fs::read_to_string(path) {
            if let Ok(map) = serde_json::from_str::<BTreeMap<String, String>>(&raw) {
                if !map.is_empty() {
                    return map;
                }
            }
        }
    }

    // Minimal safe defaults matching /etc/init.d/rcS
    let mut fallback = BTreeMap::new();
    fallback.insert("NICKEL_HOME".to_string(), "/mnt/onboard/.kobo".to_string());
    fallback.insert("LD_LIBRARY_PATH".to_string(), "/usr/local/Kobo".to_string());
    fallback.insert("LANG".to_string(), "en_US.UTF-8".to_string());
    fallback
}

/// Snapshot `/proc/<wpa_supplicant_pid>/cmdline` so cold Wi-Fi reconnect uses exact Kobo flags.
pub fn backup_wpa_cmdline(logger: &AgentLogger) -> Option<Vec<String>> {
    let pid = find_first_pid("wpa_supplicant")?;
    let raw = fs::read(format!("/proc/{pid}/cmdline")).ok()?;
    let argv = parse_proc_cmdline_bytes(&raw);
    if argv.is_empty() {
        return None;
    }
    if let Ok(json) = serde_json::to_string(&argv) {
        let _ = fs::write(DEFAULT_WPA_CMD_JSON, json);
    }
    logger.log(&format!("Backed up wpa_supplicant cmdline (pid={pid})"));
    Some(argv)
}

fn load_backed_up_wpa_cmdline() -> Option<Vec<String>> {
    let raw = fs::read_to_string(DEFAULT_WPA_CMD_JSON).ok()?;
    let argv = serde_json::from_str::<Vec<String>>(&raw).ok()?;
    if argv.is_empty() { None } else { Some(argv) }
}

pub(crate) fn run_best_effort(program: &str, args: &[&str]) -> bool {
    system_command(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

/// Safe `sickel`-first shutdown of Kobo native UI (prevents watchdog `sickel_frozen` reboot)
/// and stops boot-time `on-animator.sh`/`pickel` so loading dots never overwrite the boot guard.
pub fn stop_kobo_ui(logger: &AgentLogger) {
    backup_nickel_env(logger);
    backup_wpa_cmdline(logger);

    // Always stop Kobo's cold-boot loading animator even if nickel is already gone
    run_best_effort(
        "killall",
        &["-TERM", "on-animator.sh", "update-animator.sh", "pickel"],
    );

    if !is_process_running("sickel") && !is_process_running("nickel") {
        run_best_effort(
            "killall",
            &["-KILL", "on-animator.sh", "update-animator.sh", "pickel"],
        );
        logger.log("Kobo UI (nickel/sickel) already stopped");
        return;
    }

    logger.log("Stopping Kobo UI (sickel-first order)...");
    run_best_effort(
        "killall",
        &["-TERM", "sickel-launcher.sh", "sickel"],
    );
    thread::sleep(Duration::from_secs(1));
    run_best_effort(
        "killall",
        &["-TERM", "nickel", "hindenburg", "fontickel", "strickel"],
    );
    thread::sleep(Duration::from_secs(1));
    run_best_effort(
        "killall",
        &[
            "-KILL",
            "on-animator.sh",
            "update-animator.sh",
            "pickel",
            "sickel-launcher.sh",
            "sickel",
            "nickel",
            "hindenburg",
            "fontickel",
            "strickel",
        ],
    );
    logger.log("Kobo UI stopped safely");
}

/// 6-second reboot-free hot restore of Kobo native reading interface (`hindenburg` + `nickel`).
/// Cleanly tears down any standalone Wi-Fi/wpa_supplicant/moal state before spawning `nickel`
/// so `nickel` initializes Wi-Fi from a clean hardware state without colliding on a duplicate
/// `wpa_supplicant` (verified on Kobo Clara 2E FW 4.38.23852).
pub fn hot_restore_kobo_ui(
    fbink_bin: &str,
    ntx_io_bin: &str,
    banner: &str,
    wifi: Option<&mut WifiController>,
    logger: &AgentLogger,
) -> bool {
    show_fbink_centered_message(fbink_bin, banner);

    if is_process_running("nickel") {
        logger.log("Kobo UI (nickel) is already running");
        return true;
    }

    // Tear down Wi-Fi cleanly before launching nickel so nickel does not collide with
    // an existing wpa_supplicant/dhcpcd/moal and power-off Wi-Fi during startup.
    if let Some(wc) = wifi {
        wc.wifi_power_off(logger);
    } else {
        let mut detected = WifiController::detect(ntx_io_bin, logger);
        detected.wifi_power_off(logger);
    }
    run_best_effort("killall", &["dhcpcd-dbus"]);
    thread::sleep(Duration::from_secs(1));

    let env_map = load_backed_up_nickel_env();
    let _ = fs::remove_file(SICKEL_FROZEN_PATH);

    logger.log(&format!(
        "Hot-restoring Kobo UI (hindenburg + nickel, env_vars={})...",
        env_map.len()
    ));

    let mut hindenburg = Command::new("/usr/local/Kobo/hindenburg");
    hindenburg
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .envs(&env_map);
    let _ = hindenburg.spawn();

    thread::sleep(Duration::from_secs(1));

    let mut nickel = Command::new("/usr/local/Kobo/nickel");
    nickel
        .args(["-platform", "kobo", "-skipFontLoad"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .envs(&env_map);
    if let Err(err) = nickel.spawn() {
        logger.log(&format!("Failed to spawn nickel: {err}"));
        return false;
    }

    for _ in 0..6 {
        thread::sleep(Duration::from_millis(500));
        if is_process_running("nickel") {
            logger.log("Kobo UI hot-restored successfully");
            return true;
        }
    }

    logger.log("WARNING: nickel did not appear within 3s after hot-restore");
    false
}

/// Control Kobo NTX Wi-Fi hardware power via `/dev/ntx_io` `ioctl(208, 0/1)`,
/// falling back to the external `ntx-io` binary if present.
pub fn ntx_io_wifi_power(ntx_io_bin: &str, enable: bool, logger: &AgentLogger) -> bool {
    let arg_val: u32 = if enable { 1 } else { 0 };

    #[cfg(target_os = "linux")]
    {
        use std::ffi::CString;
        if let Ok(c_dev) = CString::new(NTX_IO_DEVICE) {
            let fd = unsafe { libc::open(c_dev.as_ptr(), libc::O_RDWR | libc::O_CLOEXEC) };
            if fd >= 0 {
                let rc = unsafe { libc::ioctl(fd, CM_WIFI_CTRL as _, arg_val as libc::c_ulong) };
                unsafe {
                    libc::close(fd);
                }
                if rc == 0 {
                    logger.log(&format!("ntx_io ioctl(208, {arg_val}) OK"));
                    return true;
                }
                let err = std::io::Error::last_os_error();
                logger.log(&format!(
                    "Direct /dev/ntx_io ioctl(208, {arg_val}) failed ({err}); trying fallback binary"
                ));
            }
        }
    }

    if Path::new(ntx_io_bin).exists() {
        let ok = run_best_effort(ntx_io_bin, &["208", if enable { "1" } else { "0" }]);
        logger.log(&format!(
            "Fallback {ntx_io_bin} 208 {arg_val} -> {}",
            if ok { "OK" } else { "FAILED" }
        ));
        return ok;
    }

    false
}

#[derive(Debug, Clone)]
pub struct WifiController {
    pub module: String,
    pub iface: String,
    pub platform: String,
    pub wpa_conf: Option<String>,
    pub ntx_io_bin: String,
    powered_off: bool,
}

fn proc_modules_contains(module_name: &str) -> bool {
    let Ok(content) = fs::read_to_string("/proc/modules") else {
        return false;
    };
    content
        .lines()
        .any(|line| line.split_whitespace().next() == Some(module_name))
}

impl WifiController {
    /// Detect Kobo Wi-Fi chip (`moal` / `dhd` / `8189fs` / `8723ds`), interface, platform, and wpa_supplicant.conf.
    pub fn detect(ntx_io_bin: &str, logger: &AgentLogger) -> Self {
        let env_map = load_backed_up_nickel_env();
        let platform = env_map
            .get("PLATFORM")
            .cloned()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "mx6sll-ntx".to_string());

        let mut module = env_map
            .get("WIFI_MODULE")
            .cloned()
            .filter(|s| !s.is_empty())
            .unwrap_or_default();

        if module.is_empty() {
            if proc_modules_contains("moal")
                || Path::new(&format!("/drivers/{platform}/wifi/moal.ko")).exists()
            {
                module = "moal".to_string();
            } else if proc_modules_contains("dhd") {
                module = "dhd".to_string();
            } else if proc_modules_contains("8189fs") {
                module = "8189fs".to_string();
            } else if proc_modules_contains("8723ds") {
                module = "8723ds".to_string();
            } else {
                module = "moal".to_string();
            }
        }

        let mut iface = env_map
            .get("INTERFACE")
            .cloned()
            .filter(|s| !s.is_empty())
            .unwrap_or_default();
        if iface.is_empty() {
            if module == "moal" {
                iface = "mlan0".to_string();
            } else if Path::new("/sys/class/net/wlan0").exists() {
                iface = "wlan0".to_string();
            } else if Path::new("/sys/class/net/eth0").exists() {
                iface = "eth0".to_string();
            } else {
                iface = "mlan0".to_string();
            }
        }

        let wpa_conf = [
            "/etc/wpa_supplicant/wpa_supplicant.conf",
            "/etc/wpa_supplicant/wpa_supplicant-conf",
            "/var/run/wpa_supplicant.conf",
        ]
        .iter()
        .find(|p| Path::new(p).exists())
        .map(|p| (*p).to_string());

        logger.log(&format!(
            "Wi-Fi hardware detected: mod={module} iface={iface} platform={platform} wpa_conf={:?}",
            wpa_conf
        ));

        Self {
            module,
            iface,
            platform,
            wpa_conf,
            ntx_io_bin: ntx_io_bin.to_string(),
            powered_off: false,
        }
    }

    pub fn is_powered_off(&self) -> bool {
        self.powered_off
    }

    /// Check if Wi-Fi interface currently holds an IPv4 address and routing entry.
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

        let has_route = system_command("route")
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
                });
        has_route
    }

    /// Power down Wi-Fi modules and hardware rail so SDIO host permits `echo mem > /sys/power/state`.
    pub fn wifi_power_off(&mut self, logger: &AgentLogger) {
        logger.log(&format!(
            "Wi-Fi power off (mod={} iface={})",
            self.module, self.iface
        ));
        run_best_effort("dhcpcd", &["-d", "-k", &self.iface]);
        run_best_effort("wpa_cli", &["-i", &self.iface, "terminate"]);
        run_best_effort("killall", &["wpa_supplicant", "dhcpcd", "udhcpc"]);
        run_best_effort("ifconfig", &[&self.iface, "down"]);

        if self.module == "moal" {
            run_best_effort("rmmod", &["moal"]);
            run_best_effort("rmmod", &["mlan"]);
            ntx_io_wifi_power(&self.ntx_io_bin, false, logger);
        } else {
            run_best_effort("rmmod", &[&self.module]);
            run_best_effort("rmmod", &["sdio_wifi_pwr"]);
            ntx_io_wifi_power(&self.ntx_io_bin, false, logger);
        }
        self.powered_off = true;
    }

    /// Cold power-on Wi-Fi chip, reload kernel modules, start `wpa_supplicant`, and request DHCP lease.
    pub fn wifi_power_on(&mut self, logger: &AgentLogger) {
        logger.log(&format!(
            "Wi-Fi power on (mod={} iface={})",
            self.module, self.iface
        ));
        if self.module == "moal" {
            if !proc_modules_contains("moal") {
                ntx_io_wifi_power(&self.ntx_io_bin, true, logger);
                thread::sleep(Duration::from_secs(1));
                let mlan_ko = format!("/drivers/{}/wifi/mlan.ko", self.platform);
                let moal_ko = format!("/drivers/{}/wifi/moal.ko", self.platform);
                run_best_effort("insmod", &[&mlan_ko]);
                run_best_effort(
                    "insmod",
                    &[&moal_ko, "mod_para=nxp/wifi_mod_para_sd8987.conf"],
                );
            }
        } else if !proc_modules_contains(&self.module) {
            let pwr_ko = format!("/drivers/{}/wifi/sdio_wifi_pwr.ko", self.platform);
            if Path::new(&pwr_ko).exists() {
                run_best_effort("insmod", &[&pwr_ko]);
            } else {
                ntx_io_wifi_power(&self.ntx_io_bin, true, logger);
            }
            thread::sleep(Duration::from_secs(1));
            let mod_ko = format!("/drivers/{}/wifi/{}.ko", self.platform, self.module);
            run_best_effort("insmod", &[&mod_ko]);
        }

        for _ in 0..10 {
            if run_best_effort("ifconfig", &[&self.iface, "up"]) {
                break;
            }
            thread::sleep(Duration::from_secs(1));
        }

        let _ = fs::create_dir_all("/var/run/wpa_supplicant");

        if !is_process_running("wpa_supplicant") {
            if let Some(saved_argv) = load_backed_up_wpa_cmdline() {
                let mut cmd = system_command(&saved_argv[0]);
                if saved_argv.len() > 1 {
                    cmd.args(&saved_argv[1..]);
                }
                let _ = cmd
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status();
            } else if let Some(conf) = &self.wpa_conf {
                run_best_effort(
                    "wpa_supplicant",
                    &[
                        "-D",
                        "nl80211",
                        "-s",
                        "-i",
                        &self.iface,
                        "-c",
                        conf,
                        "-C",
                        "/var/run/wpa_supplicant",
                        "-B",
                    ],
                );
            }
        }

        if !self.is_wifi_ready() {
            if !run_best_effort("dhcpcd", &["-d", "-z", &self.iface]) {
                run_best_effort("udhcpc", &["-i", &self.iface, "-n", "-q"]);
            }
        }
        self.powered_off = false;
    }

    /// Ensure Wi-Fi is up and has an IPv4 route, returning elapsed reconnect seconds.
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
                return Err("Interrupted by signal during Wi-Fi connect".to_string());
            }
            waited_ticks += 1;
            // On cold boot, dhcpcd may run before WPA2 association finishes; nudge dhcpcd if not running.
            if waited_ticks % 6 == 0 && !is_process_running("dhcpcd") {
                if !run_best_effort("dhcpcd", &["-d", "-z", &self.iface]) {
                    run_best_effort("udhcpc", &["-i", &self.iface, "-n", "-q"]);
                }
            }
            thread::sleep(Duration::from_secs(1));
        }

        Err(format!(
            "Wi-Fi interface {} did not obtain IP/route within {}s",
            self.iface, timeout_secs
        ))
    }
}

pub fn read_rtc_epoch() -> i64 {
    if let Ok(raw) = fs::read_to_string(RTC_SINCE_EPOCH_PATH) {
        if let Ok(epoch) = raw.trim().parse::<i64>() {
            if epoch > 0 {
                return epoch;
            }
        }
    }
    Utc::now().timestamp()
}

pub fn clear_wakealarm() {
    let _ = fs::write(RTC_WAKEALARM_PATH, "0\n");
}

pub fn set_wakealarm(target_epoch: i64) -> Result<(), String> {
    clear_wakealarm();
    fs::write(RTC_WAKEALARM_PATH, format!("{target_epoch}\n"))
        .map_err(|err| format!("Failed to write RTC wakealarm ({target_epoch}): {err}"))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SleepOutcome {
    WokeNormally { slept_seconds: i64, used_rtc_mem: bool },
    EscapeTriggered { reason: String },
}

/// Sleep for `sleep_seconds` using hardware `bd71828-rtc` + `mem` deep sleep when on battery.
/// While plugged into USB power, sleeps in 2-second slices to preserve SSH/charging without suspending USB.
pub fn sleep_until_next(
    sleep_seconds: u32,
    wifi: &mut WifiController,
    restore_flag_path: &Path,
    stop_file_path: &Path,
    allow_rtc_mem: bool,
    logger: &AgentLogger,
) -> SleepOutcome {
    let clamped = sleep_seconds.max(15) as i64;
    let t0 = read_rtc_epoch();
    let target = t0 + clamped;
    let initial_usb = read_device_battery().usb_online == Some(true);

    logger.log(&format!(
        "SLEEP start duration={clamped}s target_epoch={target} usb_online={initial_usb} allow_rtc_mem={allow_rtc_mem}"
    ));

    let mut wifi_down = false;
    let mut used_rtc_mem = false;

    if allow_rtc_mem && !initial_usb {
        wifi.wifi_power_off(logger);
        wifi_down = true;
        thread::sleep(Duration::from_secs(1));
    }

    loop {
        if let Some(reason) = check_escape_hatch(restore_flag_path, stop_file_path) {
            clear_wakealarm();
            return SleepOutcome::EscapeTriggered { reason };
        }

        let now = read_rtc_epoch();
        let rem = target - now;
        if rem <= 0 {
            break;
        }

        let usb_now = read_device_battery().usb_online == Some(true);
        if !allow_rtc_mem || usb_now {
            // If woken from battery RTC deep sleep by plugging in USB power, bring Wi-Fi back
            // online immediately so SSH / MUI dashboard restore works while charging!
            if usb_now && wifi_down {
                logger.log(
                    "USB power detected during sleep; restoring Wi-Fi for SSH / remote restore access",
                );
                match wifi.ensure_wifi_connected(25, logger) {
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
            wifi.wifi_power_off(logger);
            wifi_down = true;
            thread::sleep(Duration::from_secs(1));
            continue;
        }

        if rem <= 4 {
            thread::sleep(Duration::from_secs(rem as u64));
            break;
        }

        if let Err(err) = set_wakealarm(target) {
            logger.log(&format!("RTC wakealarm setup failed ({err}); falling back to sleep"));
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
                    read_device_battery().usb_online == Some(true)
                ));
                if rem2 > 4 {
                    // Brief settle after early wake (e.g. power-button/PMIC event) so kernel PM
                    // finishes resuming before re-entering mem sleep (avoids immediate EPERM).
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
    SleepOutcome::WokeNormally {
        slept_seconds: total_slept,
        used_rtc_mem,
    }
}

#[derive(Debug, Clone)]
pub struct SafeRestoreReport {
    pub reason: String,
    pub udev_rule_removed: bool,
    pub cwa_api_key_wiped: bool,
    pub restore_flag_removed: bool,
    pub nickel_restored: bool,
}

/// Complete ADR-012 safe restore sequence:
/// 1. Clear RTC wakealarm
/// 2. Remove non-invasive `udev` autostart rule
/// 3. Wipe `CWA_API_KEY` from `config.json` (or remove entire config when `delete_whole_config = true`)
/// 4. Remove `.kobo/reink-restore`, `STOP`, and PID files
/// 5. Power Wi-Fi back on if powered off
/// 6. Hot-restore Kobo native UI (`hindenburg` + `nickel`, ~6s, reboot-free) unless `keep_gui = true`
pub fn perform_safe_restore(
    config_path: &Path,
    config: Option<&StandaloneConfig>,
    reason: &str,
    delete_whole_config: bool,
    keep_gui: bool,
    mut wifi: Option<&mut WifiController>,
    logger: &AgentLogger,
) -> SafeRestoreReport {
    logger.log(&format!(
        "=== SAFE RESTORE START (reason={reason}, delete_config={delete_whole_config}, keep_gui={keep_gui}) ==="
    ));

    let fbink_bin = config
        .map(|c| c.device.fbink_bin.as_str())
        .unwrap_or("/usr/bin/fbink");
    let ntx_io_bin = config
        .map(|c| c.device.ntx_io_bin.as_str())
        .unwrap_or("/usr/local/reink-weather/bin/ntx-io");
    let restore_flag_path = config
        .map(|c| c.boot_guard.restore_flag_path.as_str())
        .unwrap_or("/mnt/onboard/.kobo/reink-restore");
    let udev_rule_path = config
        .map(|c| c.boot_guard.udev_rule_path.as_str())
        .unwrap_or("/etc/udev/rules.d/99-reink-standalone.rules");

    clear_wakealarm();

    let udev_rule_removed = match disable_udev_autostart(Path::new(udev_rule_path)) {
        Ok(removed) => {
            logger.log(&format!(
                "udev autostart rule ({udev_rule_path}): {}",
                if removed { "removed" } else { "already absent" }
            ));
            removed
        }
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

    let restore_flag_removed = if Path::new(restore_flag_path).exists() {
        fs::remove_file(restore_flag_path).is_ok()
    } else {
        false
    };
    let _ = fs::remove_file(DEFAULT_STOP_FILE);
    remove_pid_file(Path::new(DEFAULT_PID_FILE));

    sync_filesystems();

    let nickel_restored = if keep_gui {
        if let Some(ref mut wc) = wifi {
            if wc.is_powered_off() {
                wc.wifi_power_on(logger);
            }
        }
        logger.log("keep_gui=true: skipping nickel hot-restore");
        is_process_running("nickel")
    } else {
        let banner = format!("ReInk Restoring Kobo UI ({reason})...");
        hot_restore_kobo_ui(fbink_bin, ntx_io_bin, &banner, wifi, logger)
    };

    logger.log(&format!(
        "=== SAFE RESTORE COMPLETE (udev_removed={udev_rule_removed}, key_wiped={cwa_api_key_wiped}, flag_removed={restore_flag_removed}, nickel_restored={nickel_restored}) ==="
    ));

    SafeRestoreReport {
        reason: reason.to_string(),
        udev_rule_removed,
        cwa_api_key_wiped,
        restore_flag_removed,
        nickel_restored,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_tmp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("time")
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("reink-kobo-test-{tag}-{nanos}"));
        fs::create_dir_all(&dir).expect("create tmp dir");
        dir
    }

    #[test]
    fn parses_proc_environ_and_formats_shell_exports() {
        let raw = b"NICKEL_HOME=/mnt/onboard/.kobo\0WIFI_MODULE=moal\0QUOTE=it's ok\0INVALID-KEY=1\0";
        let map = parse_proc_environ_bytes(raw);
        assert_eq!(map.get("NICKEL_HOME").map(String::as_str), Some("/mnt/onboard/.kobo"));
        assert_eq!(map.get("WIFI_MODULE").map(String::as_str), Some("moal"));
        assert_eq!(map.get("QUOTE").map(String::as_str), Some("it's ok"));
        assert!(!map.contains_key("INVALID-KEY"));

        let sh = format_shell_env_exports(&map);
        assert!(sh.contains("export NICKEL_HOME='/mnt/onboard/.kobo'\n"));
        assert!(sh.contains("export QUOTE='it'\\''s ok'\n"));
    }

    #[test]
    fn wipes_cwa_api_key_and_disables_udev_autostart() {
        let dir = unique_tmp_dir("wipe");
        let cfg_path = dir.join("config.json");
        let udev_path = dir.join("99-reink-standalone.rules");
        let script_path = dir.join("reink-standalone-boot.sh");
        let bin_path = dir.join("reink-standalone");
        let flag_path = dir.join("reink-restore");

        let sample = include_str!("../config.example.json")
            .replace("\"apiKey\": \"\"", "\"apiKey\": \"CWA-SECRET-TEST-KEY-9999\"");
        fs::write(&cfg_path, sample).expect("write config");
        fs::write(&flag_path, "").expect("write restore flag");

        install_udev_autostart(
            &udev_path,
            &script_path,
            &bin_path,
            &cfg_path,
            &flag_path.display().to_string(),
        )
        .expect("install autostart");
        assert!(udev_path.exists());
        assert!(script_path.exists());

        let rule_text = fs::read_to_string(&udev_path).expect("read udev");
        assert!(rule_text.contains("KERNEL==\"loop0\""));
        assert!(rule_text.contains("ENV{STARTUP}!=\"1\""));

        let script_text = fs::read_to_string(&script_path).expect("read script");
        assert!(script_text.contains("--daemon --cold-boot"));
        assert!(script_text.contains("--restore --reason restore_flag"));

        // Wipe key while preserving rest of config
        let wiped = wipe_cwa_api_key_in_config(&cfg_path, false).expect("wipe key");
        assert!(wiped);
        let after = fs::read_to_string(&cfg_path).expect("read wiped config");
        assert!(!after.contains("CWA-SECRET-TEST-KEY-9999"));
        let parsed = StandaloneConfig::parse_json(&after).expect("still valid config");
        assert!(parsed.providers.cwa.api_key.is_empty());
        assert_eq!(parsed.location.id, "tw-taipei-daan");

        // Second wipe is idempotent
        assert!(!wipe_cwa_api_key_in_config(&cfg_path, false).expect("idempotent"));

        // Disable udev rule
        assert!(disable_udev_autostart(&udev_path).expect("disable udev"));
        assert!(!udev_path.exists());
        assert!(!disable_udev_autostart(&udev_path).expect("idempotent udev"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn logger_redacts_secret_and_rotates() {
        let dir = unique_tmp_dir("log");
        let log_path = dir.join("standalone.log");
        let logger = AgentLogger::new(
            Some(log_path.clone()),
            Some("CWA-TOP-SECRET-123".to_string()),
            480,
            false,
        );
        logger.log("Fetching CWA with key CWA-TOP-SECRET-123 failed");
        let text = fs::read_to_string(&log_path).expect("read log");
        assert!(!text.contains("CWA-TOP-SECRET-123"));
        assert!(text.contains("[REDACTED]"));

        let _ = fs::remove_dir_all(&dir);
    }
}
