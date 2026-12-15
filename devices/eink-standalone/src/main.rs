use std::fs;
use std::path::{Path, PathBuf};
use std::process;
use std::time::Instant;

use chrono::Utc;
use reink_standalone::config::{DevicePlatform, ScheduleSyncSnapshot, StandaloneConfig};
use reink_standalone::daemon::{
    BootGuardOutcome, BootGuardRunOptions, DaemonOptions, fetch_and_synthesize_forecast,
    run_boot_guard, run_daemon,
};
use reink_standalone::evdev::{TouchCalibration, probe_fbink_env};
use reink_standalone::fbink::{read_peak_rss_kb, refresh_screen_with_fbink_for_platform};
use reink_standalone::http::DEFAULT_HTTP_TIMEOUT_SECS;
use reink_standalone::kobo::{
    AgentLogger, disable_udev_autostart, install_signal_handlers, install_udev_autostart,
};
use reink_standalone::model::SynthesizedForecastResponse;
use reink_standalone::platform::{
    apply_frontlight_for_platform, create_platform_backend, default_paths_for_platform,
    perform_platform_safe_restore, read_battery_for_platform,
};
use reink_standalone::render::boot_guard_svg::{
    BootGuardRenderOptions, compute_boot_guard_hitboxes, render_boot_guard_svg,
};
use reink_standalone::render::weather_svg::{WeatherRenderOptions, render_weather_svg};
use reink_standalone::render::{
    DisplaySpec, FooterStatus, Orientation, load_fonts, render_boot_guard_png, render_weather_png,
};
use reink_standalone::schedule::compute_next_sleep_plan;

const DEFAULT_CONFIG_PATH: &str = "/mnt/onboard/.adds/reink-weather/config.json";
const DEFAULT_BINARY_PATH: &str = "/usr/local/reink-weather/bin/reink-standalone";
const DEFAULT_TMP_PNG_PATH: &str = "/tmp/reink-standalone-weather.png";

#[derive(Debug, Clone, PartialEq, Eq)]
enum RunMode {
    None,
    CheckConfig,
    DryRun,
    Once,
    Daemon,
    BootGuardOnly,
    ProbeTouch(u64),
    Restore,
    InstallAutostart,
    UninstallAutostart,
    RenderWeather(PathBuf),
    RenderBootGuard(PathBuf),
}

struct CliArgs {
    config_path: PathBuf,
    mode: RunMode,
    json_output: bool,
    timeout_secs: u64,
    preview: bool,
    orientation_override: Option<String>,
    font_overrides: Vec<String>,
    output_path: Option<PathBuf>,
    save_svg_path: Option<PathBuf>,
    from_forecast_path: Option<PathBuf>,
    no_fbink: bool,
    countdown_remaining: Option<u32>,
    hold_progress_secs: f64,
    // Slice 3/4 daemon / lifecycle / safe trial options
    cold_boot: bool,
    keep_gui: bool,
    no_rtc_mem: bool,
    interval_override_secs: Option<u32>,
    max_cycles: Option<u32>,
    max_duration_secs: Option<u32>,
    max_consecutive_failures: Option<u32>,
    trial_mode: bool,
    trial_report_path: Option<PathBuf>,
    restore_on_exit: bool,
    execute_restore: bool,
    wipe_config: bool,
    restore_reason: String,
    binary_path: PathBuf,
    log_path: Option<PathBuf>,
}

fn print_usage() {
    eprintln!(
        "reink-standalone {} (ADR-012)\n\
         Usage:\n\
         \treink-standalone [--config <path>] <mode> [options]\n\n\
         Modes:\n\
         \t--check-config                 Validate config.json, fonts, and next sleep plan\n\
         \t--dry-run                      Fetch forecasts, run ADR-010 synthesis, print summary\n\
         \t--once                         Fetch, synthesize, render PNG locally, and refresh via FBInk\n\
         \t--daemon                       Run full Standalone RTC deep sleep loop (add --cold-boot for 30s guard)\n\
         \t--boot-guard-only              Run interactive 30s cold-boot guard & evdev touch test only\n\
         \t--probe-touch [secs]           Probe evdev touch calibration & live hitbox coordinates (default 10s)\n\
         \t--restore                      Disable autostart (if any), wipe CWA_API_KEY, and restore native UI\n\
         \t--install-autostart            Install non-invasive Kobo udev rule & cold-boot launcher script\n\
         \t--uninstall-autostart          Remove non-invasive Kobo udev autostart rule\n\
         \t--render-weather <out.png>     Render weather dashboard PNG to file (no FBInk)\n\
         \t--render-boot-guard <out.png>  Render 30s cold-boot guard PNG to file (no FBInk)\n\n\
         Options:\n\
         \t--config <path>                Path to config.json (default: {DEFAULT_CONFIG_PATH})\n\
         \t--cold-boot                    Show 30s anti-ghost-touch boot guard before starting --daemon loop\n\
         \t--keep-gui                     Do not stop or restart native UI (nickel / lab126_gui; debug mode)\n\
         \t--no-rtc-mem                   Stay awake instead of suspending to /sys/power/state=mem\n\
         \t--interval <secs>              Override refresh interval in --daemon mode (min 15s)\n\
         \t--max-cycles <n>               Stop --daemon cleanly after N weather cycles\n\
         \t--max-duration <secs>          Stop --daemon cleanly after N wall-clock seconds (includes RTC sleep)\n\
         \t--max-failures <n>             Stop --daemon cleanly after N consecutive failures\n\
         \t--trial                        Anti-brick safe trial mode (no autostart, bounded cycles/duration, guaranteed restore & trial-result.json)\n\
         \t--trial-report <path>          Override trial-result.json output path\n\
         \t--no-restore-on-exit           Do not restore native UI on --max-cycles or SIGTERM exit (ignored in --trial)\n\
         \t--execute-restore              Actually run safe restore if triggered during --boot-guard-only\n\
         \t--wipe-config                  Delete entire config.json (not just CWA_API_KEY) during --restore\n\
         \t--reason <text>                Reason tag recorded during --restore (default: manual_restore)\n\
         \t--binary <path>                Binary path written into udev boot script (default: {DEFAULT_BINARY_PATH})\n\
         \t--log <path>                   Override daemon log path (default: platform-specific)\n\
         \t--output <path>                Override PNG output path in --once mode (default: {DEFAULT_TMP_PNG_PATH})\n\
         \t--save-svg <path>              Also write intermediate SVG to file\n\
         \t--from-forecast <json>         Load SynthesizedForecastResponse JSON offline for --render-weather\n\
         \t--preview                      Skip device rotation for desktop viewing (landscape stays horizontal)\n\
         \t--orientation <orient>         Override orientation (landscape-right | landscape-left | portrait)\n\
         \t--font <path>                  Override font path (repeatable; replaces config.device.fontPaths)\n\
         \t--no-fbink                     Skip FBInk screen refresh\n\
         \t--countdown <secs>             Countdown seconds for --render-boot-guard or --boot-guard-only\n\
         \t--hold-progress <secs>         Active restore-button hold seconds for --render-boot-guard\n\
         \t--json                         Output structured JSON summary\n\
         \t--timeout <secs>               HTTP request timeout in seconds (default: {DEFAULT_HTTP_TIMEOUT_SECS})\n\
         \t-h, --help                     Show this help message",
        env!("CARGO_PKG_VERSION")
    );
}

fn parse_args() -> Result<CliArgs, String> {
    let mut args = std::env::args().skip(1).peekable();
    let mut config_path = PathBuf::from(DEFAULT_CONFIG_PATH);
    let mut mode = RunMode::None;
    let mut json_output = false;
    let mut timeout_secs = DEFAULT_HTTP_TIMEOUT_SECS;
    let mut preview = false;
    let mut orientation_override = None;
    let mut font_overrides = Vec::new();
    let mut output_path = None;
    let mut save_svg_path = None;
    let mut from_forecast_path = None;
    let mut no_fbink = false;
    let mut countdown_remaining = None;
    let mut hold_progress_secs = 0.0;
    let mut cold_boot = false;
    let mut keep_gui = false;
    let mut no_rtc_mem = false;
    let mut interval_override_secs = None;
    let mut max_cycles = None;
    let mut max_duration_secs = None;
    let mut max_consecutive_failures = None;
    let mut trial_mode = false;
    let mut trial_report_path = None;
    let mut restore_on_exit = true;
    let mut execute_restore = false;
    let mut wipe_config = false;
    let mut restore_reason = "manual_restore".to_string();
    let mut binary_path = PathBuf::from(DEFAULT_BINARY_PATH);
    let mut log_path = None;

    while let Some(arg) = args.next() {
        match arg.as_str() {
            "-h" | "--help" => {
                print_usage();
                process::exit(0);
            }
            "--config" => {
                let val = args
                    .next()
                    .ok_or_else(|| "--config requires a file path".to_string())?;
                config_path = PathBuf::from(val);
            }
            "--check-config" => mode = RunMode::CheckConfig,
            "--dry-run" => mode = RunMode::DryRun,
            "--once" => mode = RunMode::Once,
            "--daemon" => mode = RunMode::Daemon,
            "--boot-guard-only" => mode = RunMode::BootGuardOnly,
            "--probe-touch" => {
                let secs = if args.peek().is_some_and(|v| !v.starts_with('-')) {
                    let val = args.next().unwrap();
                    val.parse::<u64>()
                        .map_err(|_| format!("Invalid --probe-touch duration: \"{val}\""))?
                } else {
                    10
                };
                mode = RunMode::ProbeTouch(secs);
            }
            "--restore" => mode = RunMode::Restore,
            "--install-autostart" => mode = RunMode::InstallAutostart,
            "--uninstall-autostart" => mode = RunMode::UninstallAutostart,
            "--render-weather" => {
                let val = args
                    .next()
                    .ok_or_else(|| "--render-weather requires an output PNG path".to_string())?;
                mode = RunMode::RenderWeather(PathBuf::from(val));
            }
            "--render-boot-guard" => {
                let val = args
                    .next()
                    .ok_or_else(|| "--render-boot-guard requires an output PNG path".to_string())?;
                mode = RunMode::RenderBootGuard(PathBuf::from(val));
            }
            "--cold-boot" => cold_boot = true,
            "--keep-gui" => keep_gui = true,
            "--no-rtc-mem" => no_rtc_mem = true,
            "--interval" => {
                let val = args
                    .next()
                    .ok_or_else(|| "--interval requires seconds".to_string())?;
                interval_override_secs = Some(
                    val.parse::<u32>()
                        .map_err(|_| format!("Invalid --interval value: \"{val}\""))?,
                );
            }
            "--max-cycles" => {
                let val = args
                    .next()
                    .ok_or_else(|| "--max-cycles requires an integer".to_string())?;
                max_cycles = Some(
                    val.parse::<u32>()
                        .map_err(|_| format!("Invalid --max-cycles value: \"{val}\""))?,
                );
            }
            "--max-duration" => {
                let val = args
                    .next()
                    .ok_or_else(|| "--max-duration requires seconds".to_string())?;
                max_duration_secs = Some(
                    val.parse::<u32>()
                        .map_err(|_| format!("Invalid --max-duration value: \"{val}\""))?,
                );
            }
            "--max-failures" => {
                let val = args
                    .next()
                    .ok_or_else(|| "--max-failures requires an integer".to_string())?;
                max_consecutive_failures = Some(
                    val.parse::<u32>()
                        .map_err(|_| format!("Invalid --max-failures value: \"{val}\""))?,
                );
            }
            "--trial" => trial_mode = true,
            "--trial-report" => {
                let val = args
                    .next()
                    .ok_or_else(|| "--trial-report requires a file path".to_string())?;
                trial_report_path = Some(PathBuf::from(val));
            }
            "--no-restore-on-exit" => restore_on_exit = false,
            "--execute-restore" => execute_restore = true,
            "--wipe-config" => wipe_config = true,
            "--reason" => {
                let val = args
                    .next()
                    .ok_or_else(|| "--reason requires a string".to_string())?;
                restore_reason = val;
            }
            "--binary" => {
                let val = args
                    .next()
                    .ok_or_else(|| "--binary requires a file path".to_string())?;
                binary_path = PathBuf::from(val);
            }
            "--log" => {
                let val = args
                    .next()
                    .ok_or_else(|| "--log requires a file path".to_string())?;
                log_path = Some(PathBuf::from(val));
            }
            "--output" => {
                let val = args
                    .next()
                    .ok_or_else(|| "--output requires a file path".to_string())?;
                output_path = Some(PathBuf::from(val));
            }
            "--save-svg" => {
                let val = args
                    .next()
                    .ok_or_else(|| "--save-svg requires a file path".to_string())?;
                save_svg_path = Some(PathBuf::from(val));
            }
            "--from-forecast" => {
                let val = args
                    .next()
                    .ok_or_else(|| "--from-forecast requires a JSON file path".to_string())?;
                from_forecast_path = Some(PathBuf::from(val));
            }
            "--preview" => preview = true,
            "--orientation" => {
                let val = args
                    .next()
                    .ok_or_else(|| "--orientation requires a value".to_string())?;
                orientation_override = Some(val);
            }
            "--font" => {
                let val = args
                    .next()
                    .ok_or_else(|| "--font requires a font file or directory path".to_string())?;
                font_overrides.push(val);
            }
            "--no-fbink" => no_fbink = true,
            "--countdown" => {
                let val = args
                    .next()
                    .ok_or_else(|| "--countdown requires an integer".to_string())?;
                countdown_remaining = Some(
                    val.parse::<u32>()
                        .map_err(|_| format!("Invalid --countdown value: \"{val}\""))?,
                );
            }
            "--hold-progress" => {
                let val = args
                    .next()
                    .ok_or_else(|| "--hold-progress requires a number".to_string())?;
                hold_progress_secs = val
                    .parse::<f64>()
                    .map_err(|_| format!("Invalid --hold-progress value: \"{val}\""))?;
            }
            "--json" => json_output = true,
            "--timeout" => {
                let val = args
                    .next()
                    .ok_or_else(|| "--timeout requires a positive integer".to_string())?;
                timeout_secs = val
                    .parse::<u64>()
                    .map_err(|_| format!("Invalid --timeout value: \"{val}\""))?;
            }
            other => {
                return Err(format!("Unknown argument: \"{other}\""));
            }
        }
    }

    Ok(CliArgs {
        config_path,
        mode,
        json_output,
        timeout_secs,
        preview,
        orientation_override,
        font_overrides,
        output_path,
        save_svg_path,
        from_forecast_path,
        no_fbink,
        countdown_remaining,
        hold_progress_secs,
        cold_boot,
        keep_gui,
        no_rtc_mem,
        interval_override_secs,
        max_cycles,
        max_duration_secs,
        max_consecutive_failures,
        trial_mode,
        trial_report_path,
        restore_on_exit,
        execute_restore,
        wipe_config,
        restore_reason,
        binary_path,
        log_path,
    })
}

fn effective_font_paths(args: &CliArgs, config: &StandaloneConfig) -> Vec<String> {
    if !args.font_overrides.is_empty() {
        args.font_overrides.clone()
    } else {
        config.device.font_paths.clone()
    }
}

fn effective_orientation(args: &CliArgs, config: &StandaloneConfig) -> Result<Orientation, String> {
    let raw = args
        .orientation_override
        .as_deref()
        .unwrap_or(&config.device.orientation);
    Orientation::parse(raw)
}

fn build_display_spec(config: &StandaloneConfig) -> DisplaySpec {
    DisplaySpec::from_dimensions(
        config.device.width,
        config.device.height,
        &config.device.profile_id,
        None,
    )
}

fn write_file_ensuring_parent(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|err| {
                format!("Failed to create directory \"{}\": {err}", parent.display())
            })?;
        }
    }
    fs::write(path, bytes)
        .map_err(|err| format!("Failed to write \"{}\": {err}", path.display()))
}

fn load_forecast_from_json(path: &Path) -> Result<SynthesizedForecastResponse, String> {
    let raw = fs::read_to_string(path)
        .map_err(|err| format!("Failed to read forecast JSON \"{}\": {err}", path.display()))?;
    if let Ok(direct) = serde_json::from_str::<SynthesizedForecastResponse>(&raw) {
        return Ok(direct);
    }
    let val: serde_json::Value = serde_json::from_str(&raw)
        .map_err(|err| format!("Invalid JSON in \"{}\": {err}", path.display()))?;
    if let Some(inner) = val.get("forecast") {
        return serde_json::from_value::<SynthesizedForecastResponse>(inner.clone())
            .map_err(|err| format!("Invalid \"forecast\" payload in \"{}\": {err}", path.display()));
    }
    Err(format!(
        "File \"{}\" does not match SynthesizedForecastResponse JSON",
        path.display()
    ))
}

fn run_probe_touch(
    config: &StandaloneConfig,
    orientation: Orientation,
    duration_secs: u64,
) -> Result<(), String> {
    let platform = config.device.effective_platform();
    let backend = create_platform_backend(platform, Some(config));
    let spec = build_display_spec(config);
    let hitboxes = compute_boot_guard_hitboxes(&spec, orientation, false);
    let fbink_env = if backend.supports_fbink_env_probe() {
        probe_fbink_env(&config.device.fbink_bin)
    } else {
        None
    };

    println!(
        "=== reink-standalone --probe-touch ({duration_secs}s, platform={}) ===",
        platform.as_str()
    );
    println!("Touch device: {}", config.boot_guard.touch_device);
    println!("FBInk env: {:?}", fbink_env);

    #[cfg(target_os = "linux")]
    {
        use std::time::Duration;
        use reink_standalone::evdev::{
            ABS_MT_POSITION_X, ABS_MT_POSITION_Y, ABS_MT_SLOT, ABS_MT_TRACKING_ID, EV_ABS, EV_SYN,
            LinuxEvdevReader, SYN_REPORT,
        };

        let reader = LinuxEvdevReader::open(&config.boot_guard.touch_device)?;
        println!("EVIOCGABS range: {:?}", reader.abs_range());
        let cal = TouchCalibration::resolve(
            &spec,
            &config.boot_guard,
            fbink_env.as_ref(),
            reader.abs_range(),
        );
        println!("Resolved calibration: {:?}", cal);
        println!("Restore hitbox (FB): {:?}", hitboxes.restore_button);
        println!("EnterNow hitbox (FB): {:?}", hitboxes.enter_now_button);
        println!("Listening for touch events...");

        reader.flush_pending();
        let deadline = Instant::now() + Duration::from_secs(duration_secs.max(1));
        let mut slot = 0i32;
        let mut tid = -1i32;
        let mut rx: Option<i32> = None;
        let mut ry: Option<i32> = None;

        while Instant::now() < deadline {
            for ev in reader.poll_and_drain(100)? {
                match (ev.ev_type, ev.code) {
                    (EV_ABS, ABS_MT_SLOT) => slot = ev.value,
                    (EV_ABS, ABS_MT_TRACKING_ID) => tid = ev.value,
                    (EV_ABS, ABS_MT_POSITION_X) => rx = Some(ev.value),
                    (EV_ABS, ABS_MT_POSITION_Y) => ry = Some(ev.value),
                    (EV_SYN, SYN_REPORT) => {
                        if tid < 0 {
                            println!("  [UP]   slot={slot}");
                        } else if let (Some(x), Some(y)) = (rx, ry) {
                            let (fx, fy) = cal.map_raw_to_framebuffer(x, y);
                            let in_restore = hitboxes.restore_button.contains(fx, fy);
                            let in_enter = hitboxes.enter_now_button.contains(fx, fy);
                            println!(
                                "  [DOWN] slot={slot} tid={tid} raw=({x},{y}) -> fb=({fx:.1},{fy:.1}) restore={in_restore} enter={in_enter}"
                            );
                        }
                    }
                    _ => {}
                }
            }
        }
        Ok(())
    }

    #[cfg(not(target_os = "linux"))]
    {
        let cal = TouchCalibration::resolve(&spec, &config.boot_guard, fbink_env.as_ref(), None);
        println!("Resolved calibration (non-Linux host): {:?}", cal);
        println!("Restore hitbox (FB): {:?}", hitboxes.restore_button);
        println!("EnterNow hitbox (FB): {:?}", hitboxes.enter_now_button);
        Ok(())
    }
}

fn infer_platform_fallback(
    config_path: &Path,
    maybe_cfg: Option<&StandaloneConfig>,
) -> DevicePlatform {
    if let Some(cfg) = maybe_cfg {
        return cfg.device.effective_platform();
    }
    let path_str = config_path.to_string_lossy();
    if path_str.starts_with("/var/local/") || path_str.starts_with("/mnt/us/") {
        DevicePlatform::Kindle
    } else {
        DevicePlatform::Kobo
    }
}

fn run() -> Result<(), String> {
    let total_start = Instant::now();
    let args = parse_args()?;

    // Handle --restore even if config.json is missing or corrupted (safety first!)
    if args.mode == RunMode::Restore {
        let maybe_cfg = StandaloneConfig::load_from_path(&args.config_path).ok();
        let platform = infer_platform_fallback(&args.config_path, maybe_cfg.as_ref());
        let defaults = default_paths_for_platform(platform);
        let logger = AgentLogger::new(
            args.log_path
                .clone()
                .or_else(|| Some(PathBuf::from(defaults.log_file))),
            maybe_cfg.as_ref().and_then(|c| c.effective_cwa_api_key()),
            maybe_cfg
                .as_ref()
                .map(|c| c.schedule.timezone_offset_minutes)
                .unwrap_or(480),
            !args.json_output,
        );
        let mut backend = create_platform_backend(platform, maybe_cfg.as_ref());
        let report = perform_platform_safe_restore(
            &args.config_path,
            maybe_cfg.as_ref(),
            backend.as_mut(),
            &args.restore_reason,
            args.wipe_config,
            args.keep_gui,
            &logger,
        );
        if args.json_output {
            let payload = serde_json::json!({
                "ok": true,
                "platform": report.platform.as_str(),
                "reason": report.reason,
                "udevRuleRemoved": report.autostart_removed,
                "autostartRemoved": report.autostart_removed,
                "cwaApiKeyWiped": report.cwa_api_key_wiped,
                "scheduleRemoved": report.schedule_removed,
                "restoreFlagRemoved": report.restore_flag_removed,
                "nickelRestored": report.ui_restored,
                "uiRestored": report.ui_restored,
            });
            println!(
                "{}",
                serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?
            );
        } else {
            println!(
                "Safe restore complete (platform={}, reason={}, autostartRemoved={}, keyWiped={}, scheduleRemoved={}, flagRemoved={}, uiRestored={})",
                report.platform.as_str(),
                report.reason,
                report.autostart_removed,
                report.cwa_api_key_wiped,
                report.schedule_removed,
                report.restore_flag_removed,
                report.ui_restored
            );
        }
        return Ok(());
    }

    if args.mode == RunMode::UninstallAutostart {
        let maybe_cfg = StandaloneConfig::load_from_path(&args.config_path).ok();
        let platform = infer_platform_fallback(&args.config_path, maybe_cfg.as_ref());
        if !platform.supports_autostart() {
            if args.json_output {
                let payload = serde_json::json!({
                    "ok": true,
                    "platform": platform.as_str(),
                    "removed": false,
                });
                println!(
                    "{}",
                    serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?
                );
            } else {
                println!(
                    "{} uses safe resident mode (no autostart hook to remove)",
                    platform.display_name()
                );
            }
            return Ok(());
        }
        let udev_path = maybe_cfg
            .as_ref()
            .map(|c| c.boot_guard.udev_rule_path.as_str())
            .unwrap_or("/etc/udev/rules.d/99-reink-standalone.rules");
        let removed = disable_udev_autostart(Path::new(udev_path))?;
        if args.json_output {
            let payload = serde_json::json!({
                "ok": true,
                "platform": platform.as_str(),
                "udevRulePath": udev_path,
                "removed": removed,
            });
            println!(
                "{}",
                serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?
            );
        } else {
            println!(
                "udev autostart ({udev_path}): {}",
                if removed { "removed" } else { "already absent" }
            );
        }
        return Ok(());
    }

    let config = StandaloneConfig::load_from_path(&args.config_path)?;
    let platform = config.device.effective_platform();
    let defaults = default_paths_for_platform(platform);
    let now = Utc::now();
    let sleep_plan = compute_next_sleep_plan(now, &config.schedule);

    match &args.mode {
        RunMode::None => {
            return Err(
                "Please specify a mode: --check-config, --dry-run, --once, --daemon, \
                 --boot-guard-only, --probe-touch, --restore, --install-autostart, \
                 --uninstall-autostart, --render-weather <out.png>, or --render-boot-guard <out.png>."
                    .to_string(),
            );
        }
        RunMode::Restore | RunMode::UninstallAutostart => unreachable!(),
        RunMode::InstallAutostart => {
            if !platform.supports_autostart() {
                return Err(format!(
                    "Cold-boot autostart is not supported on {} (safe resident mode: zero rootfs edits; reboot restores stock UI).",
                    platform.display_name()
                ));
            }
            install_udev_autostart(
                Path::new(&config.boot_guard.udev_rule_path),
                Path::new(&config.boot_guard.boot_script_path),
                &args.binary_path,
                &args.config_path,
                &config.boot_guard.restore_flag_path,
            )?;
            if args.json_output {
                let payload = serde_json::json!({
                    "ok": true,
                    "platform": platform.as_str(),
                    "udevRulePath": config.boot_guard.udev_rule_path,
                    "bootScriptPath": config.boot_guard.boot_script_path,
                    "binaryPath": args.binary_path.display().to_string(),
                    "configPath": args.config_path.display().to_string(),
                });
                println!(
                    "{}",
                    serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?
                );
            } else {
                println!(
                    "Installed udev autostart:\n  rule:   {}\n  script: {}\n  binary: {}\n  config: {}",
                    config.boot_guard.udev_rule_path,
                    config.boot_guard.boot_script_path,
                    args.binary_path.display(),
                    args.config_path.display()
                );
            }
            return Ok(());
        }
        RunMode::ProbeTouch(secs) => {
            let orientation = effective_orientation(&args, &config)?;
            return run_probe_touch(&config, orientation, *secs);
        }
        RunMode::BootGuardOnly => {
            install_signal_handlers();
            let mut bg_config = config.clone();
            if let Some(secs) = args.countdown_remaining {
                bg_config.boot_guard.countdown_seconds = secs.max(1);
            }
            let font_paths = effective_font_paths(&args, &bg_config);
            let fonts = load_fonts(&font_paths)?;
            let orientation = effective_orientation(&args, &bg_config)?;
            let logger = AgentLogger::new(
                args.log_path.clone(),
                bg_config.effective_cwa_api_key(),
                bg_config.schedule.timezone_offset_minutes,
                !args.json_output,
            );

            let mut backend = create_platform_backend(platform, Some(&bg_config));
            backend.stop_native_ui(args.keep_gui, &logger);

            let outcome = run_boot_guard(
                BootGuardRunOptions {
                    config: &bg_config,
                    fonts: &fonts,
                    orientation,
                    no_fbink: args.no_fbink,
                    stop_file_path: Path::new(defaults.stop_file),
                },
                backend.as_ref(),
                &logger,
            )?;

            let mut restored = false;
            if args.execute_restore
                && matches!(
                    outcome,
                    BootGuardOutcome::RestoreLongPress | BootGuardOutcome::RestoreFlag { .. }
                )
            {
                let report = perform_platform_safe_restore(
                    &args.config_path,
                    Some(&bg_config),
                    backend.as_mut(),
                    outcome.as_str(),
                    args.wipe_config,
                    args.keep_gui,
                    &logger,
                );
                restored = report.ui_restored;
            }

            if args.json_output {
                let payload = serde_json::json!({
                    "ok": true,
                    "platform": platform.as_str(),
                    "outcome": outcome.as_str(),
                    "executedRestore": args.execute_restore,
                    "nickelRestored": restored,
                    "uiRestored": restored,
                });
                println!(
                    "{}",
                    serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?
                );
            } else {
                println!(
                    "Boot guard finished: outcome={} (executedRestore={})",
                    outcome.as_str(),
                    args.execute_restore
                );
            }
            return Ok(());
        }
        RunMode::Daemon => {
            let font_paths = effective_font_paths(&args, &config);
            let orientation = effective_orientation(&args, &config)?;
            return run_daemon(DaemonOptions {
                config_path: args.config_path.clone(),
                config,
                font_paths,
                orientation,
                orientation_overridden: args.orientation_override.is_some(),
                timeout_secs: args.timeout_secs,
                cold_boot: args.cold_boot,
                keep_gui: args.keep_gui,
                no_fbink: args.no_fbink,
                no_rtc_mem: args.no_rtc_mem,
                interval_override_secs: args.interval_override_secs,
                max_cycles: args.max_cycles,
                max_duration_secs: args.max_duration_secs,
                max_consecutive_failures: args.max_consecutive_failures,
                trial_mode: args.trial_mode,
                trial_report_path: args.trial_report_path.clone(),
                restore_on_exit: args.restore_on_exit,
                log_path: args.log_path.clone(),
                echo_stderr: true,
            });
        }
        RunMode::CheckConfig => {
            let cwa_active =
                config.providers.cwa.enabled && config.effective_cwa_api_key().is_some();
            let font_paths = effective_font_paths(&args, &config);
            let font_status = load_fonts(&font_paths);
            let effective_schedule_path = config.effective_schedule_file();
            let schedule_exists = effective_schedule_path.exists();
            let schedule_load = ScheduleSyncSnapshot::load_from_path(&effective_schedule_path);
            let now_ms = now.timestamp_millis();
            let (
                schedule_ok,
                schedule_error,
                schedule_synced_at,
                schedule_horizon_days,
                schedule_override_loc,
                schedule_event_count,
                schedule_upcoming_count,
            ) = match &schedule_load {
                Ok(Some(snap)) => (
                    true,
                    None,
                    Some(snap.synced_at.clone()),
                    snap.horizon_days,
                    snap.override_location.as_ref().map(|l| l.name.clone()),
                    Some(snap.events.len()),
                    Some(snap.count_upcoming(now_ms)),
                ),
                Ok(None) => (true, None, None, None, None, None, None),
                Err(err) => (false, Some(err.clone()), None, None, None, None, None),
            };
            if args.json_output {
                let payload = serde_json::json!({
                    "ok": true,
                    "version": env!("CARGO_PKG_VERSION"),
                    "platform": platform.as_str(),
                    "supportsAutostart": platform.supports_autostart(),
                    "location": config.location.name,
                    "openMeteoEnabled": config.providers.open_meteo.enabled,
                    "cwaActive": cwa_active,
                    "fontsOk": font_status.is_ok(),
                    "fontFaces": font_status.as_ref().map(|f| f.loaded_faces).unwrap_or(0),
                    "fontFamilies": font_status.as_ref().map(|f| f.families.clone()).unwrap_or_default(),
                    "nextSleep": sleep_plan,
                    "sync": {
                        "reloadOnConfigChange": config.sync.reload_on_config_change,
                        "scheduleFile": effective_schedule_path.display().to_string(),
                        "scheduleExists": schedule_exists,
                        "scheduleOk": schedule_ok,
                        "scheduleError": schedule_error,
                        "scheduleSyncedAt": schedule_synced_at,
                        "scheduleHorizonDays": schedule_horizon_days,
                        "scheduleOverrideLocation": schedule_override_loc,
                        "scheduleEventCount": schedule_event_count,
                        "scheduleUpcomingEventCount": schedule_upcoming_count,
                    },
                    "bootGuard": {
                        "countdownSeconds": config.boot_guard.countdown_seconds,
                        "restoreHoldSeconds": config.boot_guard.restore_hold_seconds,
                        "restoreFlagPath": config.boot_guard.restore_flag_path,
                        "touchDevice": config.boot_guard.touch_device,
                        "udevRulePath": config.boot_guard.udev_rule_path,
                    }
                });
                println!(
                    "{}",
                    serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?
                );
            } else {
                println!("Config OK: {} ({})", config.location.name, config.location.id);
                println!(
                    "Device: {} [platform={}, autostart={}] ({}x{}, orientation={})",
                    config.device.profile_id,
                    platform.as_str(),
                    platform.supports_autostart(),
                    config.device.width,
                    config.device.height,
                    config.device.orientation
                );
                println!(
                    "Providers: open-meteo={} (model={}), cwa={}",
                    config.providers.open_meteo.enabled,
                    config.providers.open_meteo.model,
                    if cwa_active { "active" } else { "disabled/no-key" }
                );
                match &schedule_load {
                    Ok(Some(snap)) => println!(
                        "Schedule: {} (syncedAt={}, override={:?}, events={}, upcoming={})",
                        effective_schedule_path.display(),
                        snap.synced_at,
                        snap.override_location.as_ref().map(|l| l.name.as_str()),
                        snap.events.len(),
                        snap.count_upcoming(now_ms)
                    ),
                    Ok(None) => println!(
                        "Schedule: {} (not present; using config.json location)",
                        effective_schedule_path.display()
                    ),
                    Err(err) => println!(
                        "Schedule: WARNING ({}; {})",
                        effective_schedule_path.display(),
                        err
                    ),
                }
                match font_status {
                    Ok(f) => println!(
                        "Fonts: OK ({} faces, families={:?})",
                        f.loaded_faces, f.families
                    ),
                    Err(e) => println!("Fonts: WARNING ({e})"),
                }
                println!(
                    "Boot guard: {}s countdown (step {}s), {}s hold, touch={}, restoreFlag={}",
                    config.boot_guard.countdown_seconds,
                    config.boot_guard.countdown_step_seconds,
                    config.boot_guard.restore_hold_seconds,
                    config.boot_guard.touch_device,
                    config.boot_guard.restore_flag_path
                );
                println!(
                    "Next sleep: {}s (inNightSleep={}, wakeAt={})",
                    sleep_plan.seconds,
                    sleep_plan.in_night_sleep,
                    sleep_plan.expected_next_wake_at
                );
            }
            return Ok(());
        }
        RunMode::DryRun => {
            let (forecast, outcomes) = fetch_and_synthesize_forecast(&config, args.timeout_secs, now)?;
            if args.json_output {
                let payload = serde_json::json!({
                    "forecast": forecast,
                    "nextSleep": sleep_plan,
                });
                println!(
                    "{}",
                    serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?
                );
                return Ok(());
            }

            println!("=== reink-standalone dry-run ===");
            println!("Headline: {}", forecast.summary.headline);
            if let Some(focus) = &forecast.summary.focus {
                println!(
                    "Focus: {} ({} ~ {}, {} segments)",
                    focus.label, focus.start_time, focus.end_time, focus.segment_count
                );
            }
            println!(
                "Confidence: {:?} | Divergence: {} | Umbrella: {}",
                forecast.summary.confidence,
                forecast.summary.has_divergence,
                forecast.summary.umbrella_recommended
            );
            for adv in &forecast.summary.advisories {
                println!("  - {adv}");
            }
            println!("Providers:");
            for outcome in &outcomes {
                if outcome.ok {
                    println!("  [OK]   {}: {} slots", outcome.provider_id, outcome.slots.len());
                } else {
                    println!(
                        "  [FAIL] {}: {}",
                        outcome.provider_id,
                        outcome.error.as_deref().unwrap_or("unknown")
                    );
                }
            }
            println!(
                "Segments ({} total, showing first 6):",
                forecast.segments.len()
            );
            for seg in forecast.segments.iter().take(6) {
                println!(
                    "  {} -> {} | {:.1}–{:.1}°C | PoP {}% | {} ({:?})",
                    seg.start_time,
                    seg.end_time,
                    seg.temperature.min_c,
                    seg.temperature.max_c,
                    seg.precipitation.probability,
                    seg.weather_text,
                    seg.confidence
                );
            }
            println!(
                "Next sleep: {}s (night={}, wakeAt={})",
                sleep_plan.seconds,
                sleep_plan.in_night_sleep,
                sleep_plan.expected_next_wake_at
            );
            return Ok(());
        }
        RunMode::RenderBootGuard(out_path) => {
            let font_paths = effective_font_paths(&args, &config);
            let font_start = Instant::now();
            let fonts = load_fonts(&font_paths)?;
            let font_ms = font_start.elapsed().as_millis();

            let orientation = effective_orientation(&args, &config)?;
            let spec = build_display_spec(&config);
            let batt = read_battery_for_platform(platform);
            let remaining = args
                .countdown_remaining
                .unwrap_or(config.boot_guard.countdown_seconds);

            let opts = BootGuardRenderOptions {
                orientation,
                preview: args.preview,
                spec: spec.clone(),
                font_family: fonts.css_font_family.clone(),
                location_name: config.location.name.clone(),
                countdown_total_seconds: config.boot_guard.countdown_seconds,
                countdown_remaining_seconds: remaining,
                countdown_step_seconds: config.boot_guard.countdown_step_seconds,
                restore_hold_seconds: config.boot_guard.restore_hold_seconds,
                restore_hold_progress_seconds: args.hold_progress_secs,
                restore_flag_path: config.boot_guard.restore_flag_path.clone(),
                battery_level: batt.level,
                is_charging: batt.is_charging,
            };

            if let Some(svg_path) = &args.save_svg_path {
                let svg_doc = render_boot_guard_svg(&opts);
                write_file_ensuring_parent(svg_path, svg_doc.svg.as_bytes())?;
            }

            let render_start = Instant::now();
            let rendered = render_boot_guard_png(opts, &fonts)?;
            let render_ms = render_start.elapsed().as_millis();

            write_file_ensuring_parent(out_path, &rendered.png)?;
            let hitboxes = compute_boot_guard_hitboxes(&spec, orientation, args.preview);

            if args.json_output {
                let payload = serde_json::json!({
                    "ok": true,
                    "output": out_path.display().to_string(),
                    "width": rendered.width,
                    "height": rendered.height,
                    "bytes": rendered.png.len(),
                    "orientation": rendered.orientation.as_str(),
                    "rotatedForDevice": rendered.rotated_for_device,
                    "fontLoadMs": font_ms,
                    "renderMs": render_ms,
                    "peakRssKb": read_peak_rss_kb(),
                    "hitboxes": {
                        "restore": {
                            "x": hitboxes.restore_button.x,
                            "y": hitboxes.restore_button.y,
                            "width": hitboxes.restore_button.width,
                            "height": hitboxes.restore_button.height
                        },
                        "enterNow": {
                            "x": hitboxes.enter_now_button.x,
                            "y": hitboxes.enter_now_button.y,
                            "width": hitboxes.enter_now_button.width,
                            "height": hitboxes.enter_now_button.height
                        }
                    }
                });
                println!(
                    "{}",
                    serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?
                );
            } else {
                println!(
                    "Rendered boot-guard PNG: {} ({}x{}, {} bytes, rotated={}, fontMs={}, renderMs={})",
                    out_path.display(),
                    rendered.width,
                    rendered.height,
                    rendered.png.len(),
                    rendered.rotated_for_device,
                    font_ms,
                    render_ms
                );
            }
            return Ok(());
        }
        RunMode::RenderWeather(out_path) => {
            let font_paths = effective_font_paths(&args, &config);
            let font_start = Instant::now();
            let fonts = load_fonts(&font_paths)?;
            let font_ms = font_start.elapsed().as_millis();

            let fetch_start = Instant::now();
            let forecast = if let Some(json_path) = &args.from_forecast_path {
                load_forecast_from_json(json_path)?
            } else {
                fetch_and_synthesize_forecast(&config, args.timeout_secs, now)?.0
            };
            let fetch_ms = fetch_start.elapsed().as_millis();

            let orientation = effective_orientation(&args, &config)?;
            let spec = build_display_spec(&config);
            let batt = read_battery_for_platform(platform);

            let opts = WeatherRenderOptions {
                orientation,
                preview: args.preview,
                spec,
                font_family: fonts.css_font_family.clone(),
                footer: Some(FooterStatus {
                    mode_label: Some("Standalone".to_string()),
                    battery_level: batt.level,
                    is_charging: batt.is_charging,
                    next_wake_at: Some(sleep_plan.expected_next_wake_at.clone()),
                    next_refresh_seconds: Some(sleep_plan.seconds),
                }),
                timezone_offset_minutes: config.schedule.timezone_offset_minutes,
            };

            if let Some(svg_path) = &args.save_svg_path {
                let svg_doc = render_weather_svg(&forecast, &opts);
                write_file_ensuring_parent(svg_path, svg_doc.svg.as_bytes())?;
            }

            let render_start = Instant::now();
            let rendered = render_weather_png(&forecast, opts, &fonts)?;
            let render_ms = render_start.elapsed().as_millis();

            write_file_ensuring_parent(out_path, &rendered.png)?;

            if args.json_output {
                let payload = serde_json::json!({
                    "ok": true,
                    "output": out_path.display().to_string(),
                    "headline": forecast.summary.headline,
                    "width": rendered.width,
                    "height": rendered.height,
                    "bytes": rendered.png.len(),
                    "orientation": rendered.orientation.as_str(),
                    "rotatedForDevice": rendered.rotated_for_device,
                    "fontFaces": rendered.loaded_font_faces,
                    "fontLoadMs": font_ms,
                    "fetchMs": fetch_ms,
                    "renderMs": render_ms,
                    "totalMs": total_start.elapsed().as_millis(),
                    "peakRssKb": read_peak_rss_kb(),
                });
                println!(
                    "{}",
                    serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?
                );
            } else {
                println!(
                    "Rendered weather PNG: {} ({}x{}, {} bytes, rotated={}, fetchMs={}, fontMs={}, renderMs={})",
                    out_path.display(),
                    rendered.width,
                    rendered.height,
                    rendered.png.len(),
                    rendered.rotated_for_device,
                    fetch_ms,
                    font_ms,
                    render_ms
                );
                println!("Headline: {}", forecast.summary.headline);
            }
            return Ok(());
        }
        RunMode::Once => {
            let font_paths = effective_font_paths(&args, &config);
            let font_start = Instant::now();
            let fonts = load_fonts(&font_paths)?;
            let font_ms = font_start.elapsed().as_millis();

            let fetch_start = Instant::now();
            let (forecast, outcomes) =
                fetch_and_synthesize_forecast(&config, args.timeout_secs, now)?;
            let fetch_ms = fetch_start.elapsed().as_millis();

            let orientation = effective_orientation(&args, &config)?;
            let spec = build_display_spec(&config);
            let batt = read_battery_for_platform(platform);

            let opts = WeatherRenderOptions {
                orientation,
                preview: args.preview,
                spec,
                font_family: fonts.css_font_family.clone(),
                footer: Some(FooterStatus {
                    mode_label: Some("Standalone".to_string()),
                    battery_level: batt.level,
                    is_charging: batt.is_charging,
                    next_wake_at: Some(sleep_plan.expected_next_wake_at.clone()),
                    next_refresh_seconds: Some(sleep_plan.seconds),
                }),
                timezone_offset_minutes: config.schedule.timezone_offset_minutes,
            };

            if let Some(svg_path) = &args.save_svg_path {
                let svg_doc = render_weather_svg(&forecast, &opts);
                write_file_ensuring_parent(svg_path, svg_doc.svg.as_bytes())?;
            }

            let render_start = Instant::now();
            let rendered = render_weather_png(&forecast, opts, &fonts)?;
            let render_ms = render_start.elapsed().as_millis();

            let png_path = args
                .output_path
                .clone()
                .unwrap_or_else(|| PathBuf::from(DEFAULT_TMP_PNG_PATH));
            write_file_ensuring_parent(&png_path, &rendered.png)?;

            let fbink_ms = if args.no_fbink {
                None
            } else {
                apply_frontlight_for_platform(
                    platform,
                    config.device.frontlight_level,
                    config.device.warmth_level,
                );
                let elapsed = refresh_screen_with_fbink_for_platform(
                    &config.device.fbink_bin,
                    &png_path,
                    true,
                    platform,
                )?;
                Some(elapsed.as_millis())
            };

            let total_ms = total_start.elapsed().as_millis();
            let peak_rss_kb = read_peak_rss_kb();

            if args.json_output {
                let provider_summary: Vec<_> = outcomes
                    .iter()
                    .map(|o| {
                        serde_json::json!({
                            "id": o.provider_id,
                            "ok": o.ok,
                            "slots": o.slots.len(),
                            "error": o.error,
                        })
                    })
                    .collect();
                let payload = serde_json::json!({
                    "ok": true,
                    "headline": forecast.summary.headline,
                    "confidence": forecast.summary.confidence,
                    "hasDivergence": forecast.summary.has_divergence,
                    "providers": provider_summary,
                    "pngPath": png_path.display().to_string(),
                    "width": rendered.width,
                    "height": rendered.height,
                    "bytes": rendered.png.len(),
                    "orientation": rendered.orientation.as_str(),
                    "rotatedForDevice": rendered.rotated_for_device,
                    "batteryLevel": batt.level,
                    "isCharging": batt.is_charging,
                    "nextSleep": sleep_plan,
                    "timings": {
                        "fontLoadMs": font_ms,
                        "fetchAndSynthMs": fetch_ms,
                        "renderMs": render_ms,
                        "fbinkMs": fbink_ms,
                        "totalMs": total_ms,
                    },
                    "peakRssKb": peak_rss_kb,
                });
                println!(
                    "{}",
                    serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?
                );
            } else {
                println!("=== reink-standalone --once ===");
                println!("Headline: {}", forecast.summary.headline);
                for outcome in &outcomes {
                    if outcome.ok {
                        println!("  [OK]   {}: {} slots", outcome.provider_id, outcome.slots.len());
                    } else {
                        println!(
                            "  [FAIL] {}: {}",
                            outcome.provider_id,
                            outcome.error.as_deref().unwrap_or("unknown")
                        );
                    }
                }
                println!(
                    "PNG: {} ({}x{}, {} bytes, orientation={}, rotated={})",
                    png_path.display(),
                    rendered.width,
                    rendered.height,
                    rendered.png.len(),
                    rendered.orientation.as_str(),
                    rendered.rotated_for_device
                );
                if let Some(level) = batt.level {
                    println!(
                        "Battery: {}% (charging={:?})",
                        level,
                        batt.is_charging.unwrap_or(false)
                    );
                }
                println!(
                    "Timings: font={}ms, fetch+synth={}ms, render={}ms, fbink={}, total={}ms",
                    font_ms,
                    fetch_ms,
                    render_ms,
                    fbink_ms
                        .map(|ms| format!("{ms}ms"))
                        .unwrap_or_else(|| "skipped".to_string()),
                    total_ms
                );
                if let Some(rss) = peak_rss_kb {
                    println!("Peak RSS (VmHWM): {} KiB ({:.1} MiB)", rss, rss as f64 / 1024.0);
                }
                println!(
                    "Next sleep: {}s (night={}, wakeAt={})",
                    sleep_plan.seconds,
                    sleep_plan.in_night_sleep,
                    sleep_plan.expected_next_wake_at
                );
            }
            return Ok(());
        }
    }
}

fn main() {
    if let Err(err) = run() {
        eprintln!("Error: {err}");
        process::exit(1);
    }
}
