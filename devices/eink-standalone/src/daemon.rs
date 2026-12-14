use std::fs;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, Instant};

use chrono::Utc;

use crate::config::StandaloneConfig;
use crate::evdev::{BootGuardTouchMachine, TouchCalibration, TouchDecision, probe_fbink_env};
use crate::fbink::{
    apply_frontlight_if_configured, read_device_battery, read_peak_rss_kb,
    refresh_screen_with_fbink, show_fbink_footer_message,
};
use crate::http::HttpClient;
use crate::kobo::{
    AgentLogger, DEFAULT_LOG_FILE, DEFAULT_PID_FILE, DEFAULT_STOP_FILE, SleepOutcome,
    WifiController, acquire_pid_file, backup_nickel_env, backup_wpa_cmdline, check_escape_hatch,
    clear_wakealarm, hot_restore_kobo_ui, install_signal_handlers, is_termination_requested,
    perform_safe_restore, remove_pid_file, sleep_until_next, stop_kobo_ui,
};
use crate::model::{ProviderFetchOutcome, SummaryMode, SynthesizedForecastResponse};
use crate::providers::fetch_all_providers;
use crate::render::boot_guard_svg::{BootGuardRenderOptions, compute_boot_guard_hitboxes};
use crate::render::weather_svg::WeatherRenderOptions;
use crate::render::{
    DisplaySpec, FooterStatus, LoadedFonts, Orientation, load_fonts, render_boot_guard_png,
    render_weather_png,
};
use crate::schedule::{NextSleepPlan, compute_next_sleep_plan};
use crate::synthesis::summary_focus::{SummaryFocusOptions, compute_smart_day_end_ms};
use crate::synthesis::{SynthesisEngineOptions, SynthesizeInput, synthesize_forecast};

const TMP_WEATHER_PNG: &str = "/tmp/reink-standalone-weather.png";
const TMP_BOOT_GUARD_PNG: &str = "/tmp/reink-standalone-boot-guard.png";
const MAX_FETCH_ATTEMPTS: u32 = 3;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BootGuardOutcome {
    CountdownExpired,
    EnterNow,
    RestoreLongPress,
    RestoreFlag { reason: String },
    Interrupted,
}

impl BootGuardOutcome {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::CountdownExpired => "countdown_expired",
            Self::EnterNow => "enter_now",
            Self::RestoreLongPress => "restore_long_press",
            Self::RestoreFlag { .. } => "restore_flag",
            Self::Interrupted => "interrupted",
        }
    }
}

pub struct BootGuardRunOptions<'a> {
    pub config: &'a StandaloneConfig,
    pub fonts: &'a LoadedFonts,
    pub orientation: Orientation,
    pub no_fbink: bool,
    pub stop_file_path: &'a Path,
}

fn write_png_tmp(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create \"{}\": {e}", parent.display()))?;
        }
    }
    fs::write(path, bytes).map_err(|e| format!("Failed to write \"{}\": {e}", path.display()))
}

fn paint_boot_guard_frame(
    config: &StandaloneConfig,
    fonts: &LoadedFonts,
    spec: &DisplaySpec,
    orientation: Orientation,
    remaining_secs: u32,
    hold_progress_secs: f64,
    full_refresh: bool,
    no_fbink: bool,
) -> Result<(), String> {
    let batt = read_device_battery();
    let opts = BootGuardRenderOptions {
        orientation,
        preview: false,
        spec: spec.clone(),
        font_family: fonts.css_font_family.clone(),
        location_name: config.location.name.clone(),
        countdown_total_seconds: config.boot_guard.countdown_seconds.max(1),
        countdown_remaining_seconds: remaining_secs,
        countdown_step_seconds: config.boot_guard.countdown_step_seconds.max(1),
        restore_hold_seconds: config.boot_guard.restore_hold_seconds.max(1),
        restore_hold_progress_seconds: hold_progress_secs,
        restore_flag_path: config.boot_guard.restore_flag_path.clone(),
        battery_level: batt.level,
        is_charging: batt.is_charging,
    };

    let rendered = render_boot_guard_png(opts, fonts)?;
    let tmp_path = Path::new(TMP_BOOT_GUARD_PNG);
    write_png_tmp(tmp_path, &rendered.png)?;

    if !no_fbink {
        let _ = refresh_screen_with_fbink(&config.device.fbink_bin, tmp_path, full_refresh)?;
    }
    Ok(())
}

/// Run the interactive 30-second cold-boot guard with stepped countdown refreshes,
/// anti-ghost-touch 3-second continuous long-press Restore detection, and escape-flag polling.
pub fn run_boot_guard(
    opts: BootGuardRunOptions<'_>,
    logger: &AgentLogger,
) -> Result<BootGuardOutcome, String> {
    let config = opts.config;
    let restore_flag_path = Path::new(&config.boot_guard.restore_flag_path);

    if let Some(reason) = check_escape_hatch(restore_flag_path, opts.stop_file_path) {
        if reason == "signal" {
            return Ok(BootGuardOutcome::Interrupted);
        }
        return Ok(BootGuardOutcome::RestoreFlag { reason });
    }

    let spec = DisplaySpec::from_dimensions(
        config.device.width,
        config.device.height,
        &config.device.profile_id,
        None,
    );
    let hitboxes = compute_boot_guard_hitboxes(&spec, opts.orientation, false);
    let fbink_env = probe_fbink_env(&config.device.fbink_bin);

    #[cfg(target_os = "linux")]
    let reader = match crate::evdev::LinuxEvdevReader::open(&config.boot_guard.touch_device) {
        Ok(r) => {
            r.flush_pending();
            Some(r)
        }
        Err(err) => {
            logger.log(&format!(
                "WARNING: Touch reader unavailable ({err}); boot guard will continue with countdown & restore-flag polling"
            ));
            None
        }
    };

    #[cfg(target_os = "linux")]
    let hw_range = reader.as_ref().and_then(|r| r.abs_range());
    #[cfg(not(target_os = "linux"))]
    let hw_range = None;

    let calibration =
        TouchCalibration::resolve(&spec, &config.boot_guard, fbink_env.as_ref(), hw_range);
    let mut machine = BootGuardTouchMachine::new(
        calibration,
        hitboxes,
        config.boot_guard.restore_hold_seconds,
        config.boot_guard.enter_now_min_press_ms,
    );

    let total_secs = config.boot_guard.countdown_seconds.max(1);
    let step_secs = config.boot_guard.countdown_step_seconds.max(1);
    let hold_target_secs = config.boot_guard.restore_hold_seconds.max(1) as f64;

    logger.log(&format!(
        "BOOT_GUARD start total={}s step={}s hold={}s touch={} cal=(swap={},mx={},my={},x={}..{},y={}..{}) restore_btn=({:.0},{:.0},{:.0}x{:.0}) enter_btn=({:.0},{:.0},{:.0}x{:.0})",
        total_secs,
        step_secs,
        config.boot_guard.restore_hold_seconds,
        config.boot_guard.touch_device,
        calibration.swap_axes,
        calibration.mirror_x,
        calibration.mirror_y,
        calibration.raw_min_x,
        calibration.raw_max_x,
        calibration.raw_min_y,
        calibration.raw_max_y,
        hitboxes.restore_button.x,
        hitboxes.restore_button.y,
        hitboxes.restore_button.width,
        hitboxes.restore_button.height,
        hitboxes.enter_now_button.x,
        hitboxes.enter_now_button.y,
        hitboxes.enter_now_button.width,
        hitboxes.enter_now_button.height,
    ));

    // Initial full-refresh render of the boot guard screen
    paint_boot_guard_frame(
        config,
        opts.fonts,
        &spec,
        opts.orientation,
        total_secs,
        0.0,
        true,
        opts.no_fbink,
    )?;

    let loop_origin = Instant::now();
    let mut last_tick = loop_origin;
    let mut countdown_elapsed_ms: u64 = 0;
    let mut last_displayed_countdown = total_secs;
    let mut last_escape_check = loop_origin;
    let mut rendered_holding = false;
    let mut last_rendered_hold_secs: f64 = 0.0;

    loop {
        #[cfg(target_os = "linux")]
        let events = if let Some(ref r) = reader {
            r.poll_and_drain(50).unwrap_or_default()
        } else {
            thread::sleep(Duration::from_millis(50));
            Vec::new()
        };

        #[cfg(not(target_os = "linux"))]
        let events: Vec<crate::evdev::InputEvent> = {
            thread::sleep(Duration::from_millis(50));
            Vec::new()
        };

        let now = Instant::now();
        let now_ms = now.duration_since(loop_origin).as_millis() as u64;
        let delta_ms = now.duration_since(last_tick).as_millis() as u64;
        last_tick = now;

        for ev in events {
            match machine.process_event(ev, now_ms) {
                TouchDecision::RestoreTriggered => {
                    logger.log("BOOT_GUARD outcome=restore_long_press");
                    return Ok(BootGuardOutcome::RestoreLongPress);
                }
                TouchDecision::EnterNowTriggered => {
                    logger.log("BOOT_GUARD outcome=enter_now");
                    return Ok(BootGuardOutcome::EnterNow);
                }
                TouchDecision::None => {}
            }
        }

        match machine.tick(now_ms) {
            TouchDecision::RestoreTriggered => {
                logger.log("BOOT_GUARD outcome=restore_long_press");
                return Ok(BootGuardOutcome::RestoreLongPress);
            }
            TouchDecision::EnterNowTriggered => {
                logger.log("BOOT_GUARD outcome=enter_now");
                return Ok(BootGuardOutcome::EnterNow);
            }
            TouchDecision::None => {}
        }

        // Check escape flags / signals every ~500ms
        if now.duration_since(last_escape_check) >= Duration::from_millis(500) {
            last_escape_check = now;
            if let Some(reason) = check_escape_hatch(restore_flag_path, opts.stop_file_path) {
                if reason == "signal" {
                    logger.log("BOOT_GUARD outcome=interrupted");
                    return Ok(BootGuardOutcome::Interrupted);
                }
                logger.log(&format!("BOOT_GUARD outcome=restore_flag ({reason})"));
                return Ok(BootGuardOutcome::RestoreFlag { reason });
            }
        }

        let holding = machine.is_holding_restore();
        if !holding {
            // Pause auto-enter countdown while user is actively holding Restore button
            countdown_elapsed_ms = countdown_elapsed_ms.saturating_add(delta_ms);
        }

        let remaining_secs = total_secs.saturating_sub((countdown_elapsed_ms / 1000) as u32);
        if remaining_secs == 0 && !holding {
            logger.log("BOOT_GUARD outcome=countdown_expired");
            return Ok(BootGuardOutcome::CountdownExpired);
        }

        // 1. Visual feedback during active Restore hold
        if holding {
            let hold_secs = machine.restore_hold_progress_secs(now_ms);
            let should_draw_hold = (!rendered_holding && hold_secs >= 0.35)
                || (rendered_holding
                    && hold_secs - last_rendered_hold_secs >= 1.25
                    && hold_secs <= hold_target_secs - 0.35);
            if should_draw_hold {
                let _ = paint_boot_guard_frame(
                    config,
                    opts.fonts,
                    &spec,
                    opts.orientation,
                    last_displayed_countdown,
                    hold_secs,
                    false,
                    opts.no_fbink,
                );
                rendered_holding = true;
                last_rendered_hold_secs = hold_secs;
            }
            continue;
        }

        // 2. Clear holding highlight if finger lifted/drifted before 3s
        if rendered_holding {
            let _ = paint_boot_guard_frame(
                config,
                opts.fonts,
                &spec,
                opts.orientation,
                last_displayed_countdown,
                0.0,
                false,
                opts.no_fbink,
            );
            rendered_holding = false;
            last_rendered_hold_secs = 0.0;
        }

        // 3. Stepped countdown redraw (e.g. 30 -> 25 -> 20 -> 15 -> 10 -> 5)
        let quantized = ((remaining_secs + step_secs - 1) / step_secs)
            .saturating_mul(step_secs)
            .min(total_secs);
        if quantized < last_displayed_countdown && quantized > 0 {
            let _ = paint_boot_guard_frame(
                config,
                opts.fonts,
                &spec,
                opts.orientation,
                quantized,
                0.0,
                false,
                opts.no_fbink,
            );
            last_displayed_countdown = quantized;
        }
    }
}

pub fn fetch_and_synthesize_forecast(
    config: &StandaloneConfig,
    timeout_secs: u64,
    now: chrono::DateTime<Utc>,
) -> Result<(SynthesizedForecastResponse, Vec<ProviderFetchOutcome>), String> {
    let http = HttpClient::new(timeout_secs);
    let outcomes = fetch_all_providers(config, &http, now);

    let location_ref = config.location.to_location_ref();
    let window_start_ms = now.timestamp_millis();
    let mut window_end_ms = window_start_ms + (config.display.forecast_hours as i64) * 3600 * 1000;
    if config.display.summary_mode == SummaryMode::SmartDay {
        let smart_end_ms = compute_smart_day_end_ms(
            now,
            config.display.switch_to_tomorrow_hour,
            config.display.overnight_end_hour,
        );
        if window_end_ms < smart_end_ms {
            window_end_ms = smart_end_ms;
        }
    }

    let synth_opts = SynthesisEngineOptions {
        primary_provider_id: config.providers.primary_provider_id.clone(),
        ..SynthesisEngineOptions::default()
    };

    let forecast = synthesize_forecast(
        &SynthesizeInput {
            location: &location_ref,
            outcomes: &outcomes,
            provider_configs: &[],
            generated_at: None,
            now,
            window: Some((window_start_ms, window_end_ms)),
            summary_focus: Some(SummaryFocusOptions {
                mode: config.display.summary_mode,
                reference_time: Some(now),
                switch_to_tomorrow_hour: config.display.switch_to_tomorrow_hour,
                overnight_end_hour: config.display.overnight_end_hour,
            }),
        },
        &synth_opts,
    )?;

    Ok((forecast, outcomes))
}

fn compute_effective_sleep_plan(
    config: &StandaloneConfig,
    interval_override_secs: Option<u32>,
) -> NextSleepPlan {
    let mut sched = config.schedule.clone();
    if let Some(override_secs) = interval_override_secs {
        sched.refresh_interval_seconds = override_secs.max(15);
        sched.night_sleep_enabled = false;
    }
    compute_next_sleep_plan(Utc::now(), &sched)
}

pub struct DaemonOptions {
    pub config_path: PathBuf,
    pub config: StandaloneConfig,
    pub font_paths: Vec<String>,
    pub orientation: Orientation,
    pub timeout_secs: u64,
    pub cold_boot: bool,
    pub keep_gui: bool,
    pub no_fbink: bool,
    pub no_rtc_mem: bool,
    pub interval_override_secs: Option<u32>,
    pub max_cycles: Option<u32>,
    pub restore_on_exit: bool,
    pub log_path: Option<PathBuf>,
    pub echo_stderr: bool,
}

fn finish_non_destructive_stop(
    config: &StandaloneConfig,
    wifi: &mut WifiController,
    keep_gui: bool,
    restore_on_exit: bool,
    reason: &str,
    logger: &AgentLogger,
) {
    logger.log(&format!(
        "Stopping standalone loop cleanly (reason={reason}, restore_on_exit={restore_on_exit})"
    ));
    clear_wakealarm();
    let _ = fs::remove_file(DEFAULT_STOP_FILE);
    remove_pid_file(Path::new(DEFAULT_PID_FILE));
    if !keep_gui && restore_on_exit {
        let banner = format!("ReInk Standalone Stopped ({reason}). Restoring Kobo UI...");
        hot_restore_kobo_ui(
            &config.device.fbink_bin,
            &config.device.ntx_io_bin,
            &banner,
            Some(wifi),
            logger,
        );
    } else if wifi.is_powered_off() {
        wifi.wifi_power_on(logger);
    }
}

/// Full ADR-012 Standalone daemon lifecycle:
/// escape-flag check -> sickel-first UI stop -> optional 30s cold-boot guard ->
/// silent weather fetch/render/FBInk + hardware RTC `mem` deep sleep loop.
pub fn run_daemon(opts: DaemonOptions) -> Result<(), String> {
    install_signal_handlers();

    let logger = AgentLogger::new(
        opts.log_path
            .clone()
            .or_else(|| Some(PathBuf::from(DEFAULT_LOG_FILE))),
        opts.config.effective_cwa_api_key(),
        opts.config.schedule.timezone_offset_minutes,
        opts.echo_stderr,
    );

    acquire_pid_file(Path::new(DEFAULT_PID_FILE), &logger);

    let restore_flag_path = PathBuf::from(&opts.config.boot_guard.restore_flag_path);
    let stop_file_path = PathBuf::from(DEFAULT_STOP_FILE);

    logger.log(&format!(
        "=== REINK STANDALONE DAEMON START (pid={}, cold_boot={}, keep_gui={}, max_cycles={:?}, interval_override={:?}) ===",
        std::process::id(),
        opts.cold_boot,
        opts.keep_gui,
        opts.max_cycles,
        opts.interval_override_secs
    ));

    // Immediate escape check before modifying Kobo UI
    if restore_flag_path.exists() {
        perform_safe_restore(
            &opts.config_path,
            Some(&opts.config),
            "restore_flag",
            false,
            opts.keep_gui,
            None,
            &logger,
        );
        return Ok(());
    }

    let fonts = load_fonts(&opts.font_paths)?;
    logger.log(&format!(
        "Loaded {} font faces ({:?})",
        fonts.loaded_faces, fonts.families
    ));

    if opts.keep_gui {
        backup_nickel_env(&logger);
        backup_wpa_cmdline(&logger);
    } else {
        stop_kobo_ui(&logger);
    }

    let mut wifi = WifiController::detect(&opts.config.device.ntx_io_bin, &logger);

    if !opts.no_fbink {
        apply_frontlight_if_configured(
            opts.config.device.frontlight_level,
            opts.config.device.warmth_level,
        );
    }

    // 30-second cold-boot guard (ONLY on cold boot; never shown again after RTC deep sleep wake)
    if opts.cold_boot {
        match run_boot_guard(
            BootGuardRunOptions {
                config: &opts.config,
                fonts: &fonts,
                orientation: opts.orientation,
                no_fbink: opts.no_fbink,
                stop_file_path: &stop_file_path,
            },
            &logger,
        )? {
            BootGuardOutcome::RestoreLongPress => {
                perform_safe_restore(
                    &opts.config_path,
                    Some(&opts.config),
                    "boot_guard_long_press",
                    false,
                    opts.keep_gui,
                    Some(&mut wifi),
                    &logger,
                );
                return Ok(());
            }
            BootGuardOutcome::RestoreFlag { reason } => {
                if reason == "restore_flag" {
                    perform_safe_restore(
                        &opts.config_path,
                        Some(&opts.config),
                        &reason,
                        false,
                        opts.keep_gui,
                        Some(&mut wifi),
                        &logger,
                    );
                } else {
                    finish_non_destructive_stop(
                        &opts.config,
                        &mut wifi,
                        opts.keep_gui,
                        opts.restore_on_exit,
                        &reason,
                        &logger,
                    );
                }
                return Ok(());
            }
            BootGuardOutcome::Interrupted => {
                finish_non_destructive_stop(
                    &opts.config,
                    &mut wifi,
                    opts.keep_gui,
                    opts.restore_on_exit,
                    "signal",
                    &logger,
                );
                return Ok(());
            }
            BootGuardOutcome::EnterNow | BootGuardOutcome::CountdownExpired => {}
        }
    }

    let spec = DisplaySpec::from_dimensions(
        opts.config.device.width,
        opts.config.device.height,
        &opts.config.device.profile_id,
        None,
    );

    let mut cycle: u32 = 0;
    let mut consecutive_failures: u32 = 0;

    loop {
        if let Some(reason) = check_escape_hatch(&restore_flag_path, &stop_file_path) {
            if reason == "restore_flag" {
                perform_safe_restore(
                    &opts.config_path,
                    Some(&opts.config),
                    &reason,
                    false,
                    opts.keep_gui,
                    Some(&mut wifi),
                    &logger,
                );
            } else {
                finish_non_destructive_stop(
                    &opts.config,
                    &mut wifi,
                    opts.keep_gui,
                    opts.restore_on_exit,
                    &reason,
                    &logger,
                );
            }
            return Ok(());
        }

        cycle = cycle.saturating_add(1);
        let cycle_start = Instant::now();

        // 1. Ensure Wi-Fi is online (cold power-on after RTC mem sleep)
        let wifi_secs = match wifi.ensure_wifi_connected(25, &logger) {
            Ok(secs) => secs,
            Err(err) => {
                consecutive_failures = consecutive_failures.saturating_add(1);
                let batt = read_device_battery();
                logger.log(&format!(
                    "CYCLE={cycle} WIFI_ERR fail={consecutive_failures} batt={:?} err={err}",
                    batt.level
                ));
                if !opts.no_fbink {
                    show_fbink_footer_message(
                        &opts.config.device.fbink_bin,
                        &format!(
                            "Standalone ERR ({consecutive_failures}): Wi-Fi timeout | Batt:{}%",
                            batt.level.map(|b| b.to_string()).unwrap_or_else(|| "?".to_string())
                        ),
                    );
                }

                if opts.max_cycles.is_some_and(|max| cycle >= max) {
                    finish_non_destructive_stop(
                        &opts.config,
                        &mut wifi,
                        opts.keep_gui,
                        opts.restore_on_exit,
                        "max_cycles",
                        &logger,
                    );
                    return Ok(());
                }

                let retry_sleep = compute_effective_sleep_plan(&opts.config, opts.interval_override_secs)
                    .seconds
                    .min(300)
                    .max(15);
                match sleep_until_next(
                    retry_sleep,
                    &mut wifi,
                    &restore_flag_path,
                    &stop_file_path,
                    !opts.no_rtc_mem,
                    &logger,
                ) {
                    SleepOutcome::WokeNormally { .. } => continue,
                    SleepOutcome::EscapeTriggered { reason } => {
                        if reason == "restore_flag" {
                            perform_safe_restore(
                                &opts.config_path,
                                Some(&opts.config),
                                &reason,
                                false,
                                opts.keep_gui,
                                Some(&mut wifi),
                                &logger,
                            );
                        } else {
                            finish_non_destructive_stop(
                                &opts.config,
                                &mut wifi,
                                opts.keep_gui,
                                opts.restore_on_exit,
                                &reason,
                                &logger,
                            );
                        }
                        return Ok(());
                    }
                }
            }
        };

        // 2. Fetch + synthesize with retry/backoff for post-wake network stabilization
        let fetch_start = Instant::now();
        let mut fetch_result: Option<(SynthesizedForecastResponse, Vec<ProviderFetchOutcome>)> =
            None;
        let mut last_fetch_err = String::new();

        for attempt in 1..=MAX_FETCH_ATTEMPTS {
            match fetch_and_synthesize_forecast(&opts.config, opts.timeout_secs, Utc::now()) {
                Ok(res) => {
                    fetch_result = Some(res);
                    break;
                }
                Err(err) => {
                    last_fetch_err = err;
                    logger.log(&format!(
                        "CYCLE={cycle} FETCH attempt={attempt}/{MAX_FETCH_ATTEMPTS} failed: {last_fetch_err}"
                    ));
                    if attempt < MAX_FETCH_ATTEMPTS {
                        if is_termination_requested() || restore_flag_path.exists() {
                            break;
                        }
                        thread::sleep(Duration::from_secs((attempt * 2) as u64));
                    }
                }
            }
        }
        let fetch_ms = fetch_start.elapsed().as_millis();

        let sleep_plan = compute_effective_sleep_plan(&opts.config, opts.interval_override_secs);

        // 3. Render PNG & full-refresh FBInk
        match fetch_result {
            Some((forecast, outcomes)) => {
                consecutive_failures = 0;
                let batt = read_device_battery();
                let render_opts = WeatherRenderOptions {
                    orientation: opts.orientation,
                    preview: false,
                    spec: spec.clone(),
                    font_family: fonts.css_font_family.clone(),
                    footer: Some(FooterStatus {
                        mode_label: Some("Standalone".to_string()),
                        battery_level: batt.level,
                        is_charging: batt.is_charging,
                        next_wake_at: Some(sleep_plan.expected_next_wake_at.clone()),
                        next_refresh_seconds: Some(sleep_plan.seconds),
                    }),
                    timezone_offset_minutes: opts.config.schedule.timezone_offset_minutes,
                };

                let render_start = Instant::now();
                match render_weather_png(&forecast, render_opts, &fonts) {
                    Ok(rendered) => {
                        let render_ms = render_start.elapsed().as_millis();
                        let png_path = Path::new(TMP_WEATHER_PNG);
                        if let Err(err) = write_png_tmp(png_path, &rendered.png) {
                            logger.log(&format!("CYCLE={cycle} PNG write error: {err}"));
                        } else {
                            let fbink_ms = if opts.no_fbink {
                                None
                            } else {
                                apply_frontlight_if_configured(
                                    opts.config.device.frontlight_level,
                                    opts.config.device.warmth_level,
                                );
                                match refresh_screen_with_fbink(
                                    &opts.config.device.fbink_bin,
                                    png_path,
                                    true,
                                ) {
                                    Ok(d) => Some(d.as_millis()),
                                    Err(err) => {
                                        logger.log(&format!("CYCLE={cycle} FBInk error: {err}"));
                                        None
                                    }
                                }
                            };

                            let providers_ok: Vec<String> = outcomes
                                .iter()
                                .filter(|o| o.ok)
                                .map(|o| format!("{}:{}", o.provider_id, o.slots.len()))
                                .collect();

                            logger.log(&format!(
                                "CYCLE={cycle} OK providers=[{}] wifi={}s fetch={}ms render={}ms fbink={:?}ms total={}ms batt={:?}% rss={:?}KiB next={}s wake={}",
                                providers_ok.join(","),
                                wifi_secs,
                                fetch_ms,
                                render_ms,
                                fbink_ms,
                                cycle_start.elapsed().as_millis(),
                                batt.level,
                                read_peak_rss_kb(),
                                sleep_plan.seconds,
                                sleep_plan.expected_next_wake_at
                            ));
                        }
                    }
                    Err(err) => {
                        logger.log(&format!("CYCLE={cycle} RENDER error: {err}"));
                    }
                }
            }
            None => {
                consecutive_failures = consecutive_failures.saturating_add(1);
                let batt = read_device_battery();
                logger.log(&format!(
                    "CYCLE={cycle} ALL_PROVIDERS_FAILED fail={consecutive_failures} err={last_fetch_err}"
                ));
                if !opts.no_fbink {
                    show_fbink_footer_message(
                        &opts.config.device.fbink_bin,
                        &format!(
                            "Standalone ERR ({consecutive_failures}): fetch failed | Batt:{}%",
                            batt.level.map(|b| b.to_string()).unwrap_or_else(|| "?".to_string())
                        ),
                    );
                }
            }
        }

        // 4. Check bounded test cycle limit
        if opts.max_cycles.is_some_and(|max| cycle >= max) {
            finish_non_destructive_stop(
                &opts.config,
                &mut wifi,
                opts.keep_gui,
                opts.restore_on_exit,
                "max_cycles",
                &logger,
            );
            return Ok(());
        }

        // 5. Enter hardware RTC mem deep sleep until next cycle
        let sleep_secs = if consecutive_failures > 0 {
            sleep_plan.seconds.min(300).max(15)
        } else {
            sleep_plan.seconds
        };

        match sleep_until_next(
            sleep_secs,
            &mut wifi,
            &restore_flag_path,
            &stop_file_path,
            !opts.no_rtc_mem,
            &logger,
        ) {
            SleepOutcome::WokeNormally {
                slept_seconds,
                used_rtc_mem,
            } => {
                logger.log(&format!(
                    "CYCLE={cycle} WAKE slept={slept_seconds}s rtc_mem={used_rtc_mem}"
                ));
            }
            SleepOutcome::EscapeTriggered { reason } => {
                if reason == "restore_flag" {
                    perform_safe_restore(
                        &opts.config_path,
                        Some(&opts.config),
                        &reason,
                        false,
                        opts.keep_gui,
                        Some(&mut wifi),
                        &logger,
                    );
                } else {
                    finish_non_destructive_stop(
                        &opts.config,
                        &mut wifi,
                        opts.keep_gui,
                        opts.restore_on_exit,
                        &reason,
                        &logger,
                    );
                }
                return Ok(());
            }
        }
    }
}
