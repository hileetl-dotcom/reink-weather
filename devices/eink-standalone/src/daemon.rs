use std::fs;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::config::{DevicePlatform, ScheduleSyncSnapshot, StandaloneConfig};
use crate::evdev::{BootGuardTouchMachine, TouchCalibration, TouchDecision, probe_fbink_env};
use crate::fbink::read_peak_rss_kb;
use crate::http::{HttpClient, JsonFetcher};
use crate::kobo::{
    AgentLogger, DEFAULT_PID_FILE, acquire_pid_file, check_escape_hatch, clear_wakealarm,
    install_signal_handlers, is_termination_requested, remove_pid_file,
};
use crate::model::{LocationRef, ProviderFetchOutcome, SummaryMode, SynthesizedForecastResponse};
use crate::platform::{
    ConfigReloadWatcher, PlatformBackend, PlatformSleepOutcome, create_platform_backend,
    default_paths_for_platform, perform_platform_safe_restore, sleep_until_next_with_platform,
};
use crate::providers::fetch_providers_for_locations;
use crate::render::boot_guard_svg::{BootGuardRenderOptions, compute_boot_guard_hitboxes};
use crate::render::weather_svg::WeatherRenderOptions;
use crate::render::{
    DisplaySpec, FooterStatus, LoadedFonts, Orientation, load_fonts, render_boot_guard_png,
    render_weather_png,
};
use crate::schedule::{NextSleepPlan, compute_next_sleep_plan};
use crate::schedule_resolver::{MAX_UNIQUE_LOCATIONS_PER_CYCLE, resolve_schedule_segments};
use crate::synthesis::summary_focus::{SummaryFocusOptions, compute_smart_day_end_ms};
use crate::synthesis::{
    SynthesisEngineOptions, SynthesisTarget, SynthesizeTargetsInput, synthesize_targets,
};

const TMP_WEATHER_PNG: &str = "/tmp/reink-standalone-weather.png";
const TMP_BOOT_GUARD_PNG: &str = "/tmp/reink-standalone-boot-guard.png";
const MAX_FETCH_ATTEMPTS: u32 = 3;
pub const DEFAULT_TRIAL_REPORT_FILE: &str = "/mnt/onboard/.adds/reink-weather/trial-result.json";
pub const DEFAULT_TRIAL_MAX_CYCLES: u32 = 2;
pub const DEFAULT_TRIAL_MAX_DURATION_SECS: u32 = 600;
pub const DEFAULT_TRIAL_MAX_CONSECUTIVE_FAILURES: u32 = 2;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrialReport {
    pub status: String,
    pub passed: bool,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub cycles_completed: u32,
    pub cycles_succeeded: u32,
    pub cycles_target: Option<u32>,
    pub max_duration_seconds: Option<u32>,
    pub rtc_mem_sleep_count: u32,
    pub wifi_reconnect_seconds: Vec<u32>,
    pub peak_rss_kb: Option<u64>,
    pub exit_reason: String,
    pub last_error: Option<String>,
    pub restored: bool,
    pub profile_id: String,
}

/// Clamp planned sleep duration against a wall-clock deadline (using `Utc::now()` so
/// hardware RTC `mem` deep sleep duration counts toward the trial time limit).
/// Returns `None` when the deadline has been reached (or < 5s remain).
pub fn compute_clamped_sleep_seconds(
    planned_sleep_secs: u32,
    started_at: DateTime<Utc>,
    now: DateTime<Utc>,
    max_duration_secs: Option<u32>,
) -> Option<u32> {
    match max_duration_secs {
        None => Some(planned_sleep_secs.max(15)),
        Some(limit) => {
            let elapsed = (now - started_at).num_seconds().max(0) as u64;
            let limit_u64 = limit as u64;
            if elapsed >= limit_u64 {
                return None;
            }
            let remaining = (limit_u64 - elapsed) as u32;
            if remaining < 5 {
                return None;
            }
            Some(planned_sleep_secs.min(remaining).max(5))
        }
    }
}

pub fn write_trial_report(path: &Path, report: &TrialReport) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("Failed to create \"{}\": {e}", parent.display()))?;
        }
    }
    let json = serde_json::to_string_pretty(report)
        .map_err(|e| format!("Failed to serialize trial report: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, format!("{json}\n"))
        .map_err(|e| format!("Failed to write temp trial report: {e}"))?;
    fs::rename(&tmp, path)
        .map_err(|e| format!("Failed to commit trial report \"{}\": {e}", path.display()))
}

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
    backend: &dyn PlatformBackend,
    fonts: &LoadedFonts,
    spec: &DisplaySpec,
    orientation: Orientation,
    remaining_secs: u32,
    hold_progress_secs: f64,
    full_refresh: bool,
    no_fbink: bool,
) -> Result<(), String> {
    let batt = backend.read_battery();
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
        let _ = backend.refresh_screen(&config.device.fbink_bin, tmp_path, full_refresh)?;
    }
    Ok(())
}

/// Run the interactive 30-second cold-boot guard with stepped countdown refreshes,
/// anti-ghost-touch 3-second continuous long-press Restore detection, and escape-flag polling.
pub fn run_boot_guard(
    opts: BootGuardRunOptions<'_>,
    backend: &dyn PlatformBackend,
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
    // Avoid `fbink -e` on platforms where it is unsupported/unstable (e.g. Kindle PW5 FBInk 1.25.0)
    let fbink_env = if backend.supports_fbink_env_probe() {
        probe_fbink_env(&config.device.fbink_bin)
    } else {
        None
    };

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
        backend,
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
                    backend,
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
                backend,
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
                backend,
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
    fetch_and_synthesize_forecast_with_fetcher(config, &http, now, None)
}

pub fn fetch_and_synthesize_forecast_with_fetcher(
    config: &StandaloneConfig,
    http: &dyn JsonFetcher,
    now: chrono::DateTime<Utc>,
    logger: Option<&AgentLogger>,
) -> Result<(SynthesizedForecastResponse, Vec<ProviderFetchOutcome>), String> {
    let log_msg = |msg: String| {
        if let Some(l) = logger {
            l.log(&msg);
        } else {
            eprintln!("{msg}");
        }
    };

    let schedule_path = config.effective_schedule_file();
    let snapshot = match ScheduleSyncSnapshot::load_from_path(&schedule_path) {
        Ok(snap) => snap,
        Err(err) => {
            log_msg(format!(
                "WARNING: Failed to load schedule file \"{}\": {err}; falling back to config.json location",
                schedule_path.display()
            ));
            None
        }
    };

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

    let resolution = resolve_schedule_segments(
        &config.location,
        snapshot.as_ref(),
        window_start_ms,
        window_end_ms,
        MAX_UNIQUE_LOCATIONS_PER_CYCLE,
    );

    if resolution.capped_event_count > 0 {
        log_msg(format!(
            "WARNING: SCHEDULE_CAP downgraded {} schedule segment(s) to default \"{}\" (max_unique_locations={})",
            resolution.capped_event_count,
            resolution.effective_default.name,
            MAX_UNIQUE_LOCATIONS_PER_CYCLE
        ));
    }

    let outcomes_by_loc =
        fetch_providers_for_locations(config, &resolution.unique_locations, http, now);

    let loc_refs: Vec<LocationRef> = resolution
        .segments
        .iter()
        .map(|seg| seg.location.to_location_ref())
        .collect();
    let empty_outcomes: Vec<ProviderFetchOutcome> = Vec::new();
    let targets: Vec<SynthesisTarget<'_>> = resolution
        .segments
        .iter()
        .zip(loc_refs.iter())
        .map(|(seg, loc_ref)| {
            let outcomes = outcomes_by_loc
                .get(&seg.location.id)
                .map(Vec::as_slice)
                .unwrap_or(&empty_outcomes);
            SynthesisTarget {
                location: loc_ref,
                outcomes,
                source_type: seg.source_type,
                matched_event_title: seg.matched_event_title.as_deref(),
                window: Some((seg.start_ms, seg.end_ms)),
            }
        })
        .collect();

    let synth_opts = SynthesisEngineOptions {
        primary_provider_id: config.providers.primary_provider_id.clone(),
        ..SynthesisEngineOptions::default()
    };

    let forecast = synthesize_targets(
        &SynthesizeTargetsInput {
            targets: &targets,
            provider_configs: &[],
            generated_at: None,
            now,
            summary_focus: Some(SummaryFocusOptions {
                mode: config.display.summary_mode,
                reference_time: Some(now),
                switch_to_tomorrow_hour: config.display.switch_to_tomorrow_hour,
                overnight_end_hour: config.display.overnight_end_hour,
            }),
        },
        &synth_opts,
    )?;

    // Preserve unique-location order when returning provider outcomes for telemetry/CLI summary
    let mut flat_outcomes = Vec::new();
    for loc in &resolution.unique_locations {
        if let Some(list) = outcomes_by_loc.get(&loc.id) {
            flat_outcomes.extend(list.iter().cloned());
        }
    }

    Ok((forecast, flat_outcomes))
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
    pub orientation_overridden: bool,
    pub timeout_secs: u64,
    pub cold_boot: bool,
    pub keep_gui: bool,
    pub no_fbink: bool,
    pub no_rtc_mem: bool,
    pub interval_override_secs: Option<u32>,
    pub max_cycles: Option<u32>,
    pub max_duration_secs: Option<u32>,
    pub max_consecutive_failures: Option<u32>,
    pub trial_mode: bool,
    pub trial_report_path: Option<PathBuf>,
    pub restore_on_exit: bool,
    pub log_path: Option<PathBuf>,
    pub echo_stderr: bool,
}

struct TrialTracker {
    report_path: PathBuf,
    report: TrialReport,
}

impl TrialTracker {
    fn new(
        report_path: PathBuf,
        started_at: DateTime<Utc>,
        cycles_target: Option<u32>,
        max_duration_seconds: Option<u32>,
        profile_id: String,
    ) -> Self {
        let report = TrialReport {
            status: "running".to_string(),
            passed: false,
            started_at: started_at.to_rfc3339(),
            finished_at: None,
            cycles_completed: 0,
            cycles_succeeded: 0,
            cycles_target,
            max_duration_seconds,
            rtc_mem_sleep_count: 0,
            wifi_reconnect_seconds: Vec::new(),
            peak_rss_kb: None,
            exit_reason: "running".to_string(),
            last_error: None,
            restored: false,
            profile_id,
        };
        Self {
            report_path,
            report,
        }
    }

    fn flush(&self, logger: &AgentLogger) {
        if let Err(err) = write_trial_report(&self.report_path, &self.report) {
            logger.log(&format!("WARNING: {err}"));
        }
    }

    fn finalize(&mut self, exit_reason: &str, restored: bool, logger: &AgentLogger) {
        self.report.finished_at = Some(Utc::now().to_rfc3339());
        self.report.exit_reason = exit_reason.to_string();
        self.report.restored = restored;
        self.report.peak_rss_kb = read_peak_rss_kb().or(self.report.peak_rss_kb);

        let met_cycles = match self.report.cycles_target {
            Some(target) if target > 0 => self.report.cycles_succeeded >= target,
            _ => self.report.cycles_succeeded >= 1,
        };
        let clean_exit = matches!(exit_reason, "max_cycles" | "max_duration");
        let passed = self.report.cycles_succeeded >= 1
            && self.report.last_error.is_none()
            && (met_cycles || (exit_reason == "max_duration" && clean_exit));

        self.report.passed = passed;
        self.report.status = if passed {
            "passed".to_string()
        } else if matches!(
            exit_reason,
            "boot_guard_long_press" | "restore_flag" | "stop_file" | "signal"
        ) {
            "aborted".to_string()
        } else {
            "failed".to_string()
        };

        self.flush(logger);
    }
}

fn finish_non_destructive_stop(
    config: &StandaloneConfig,
    backend: &mut dyn PlatformBackend,
    stop_file_path: &Path,
    keep_gui: bool,
    restore_on_exit: bool,
    reason: &str,
    logger: &AgentLogger,
) {
    logger.log(&format!(
        "Stopping standalone loop cleanly (platform={}, reason={reason}, restore_on_exit={restore_on_exit})",
        backend.platform().as_str()
    ));
    clear_wakealarm();
    let _ = fs::remove_file(stop_file_path);
    remove_pid_file(Path::new(DEFAULT_PID_FILE));
    if !keep_gui && restore_on_exit {
        let banner = match backend.platform() {
            DevicePlatform::Kobo => {
                format!("ReInk Standalone Stopped ({reason}). Restoring Kobo UI...")
            }
            DevicePlatform::Kindle => {
                format!("ReInk Standalone Stopped ({reason}). Restoring Kindle UI (30-60s)...")
            }
        };
        backend.restore_native_ui(&config.device.fbink_bin, &banner, logger);
    } else if backend.is_wifi_powered_off() {
        backend.wifi_power_on(logger);
    }
}

/// Safely hot-reload `config.json` in place (e.g. triggered by `SIGHUP` or USB-awake file update).
/// Keeps the existing valid configuration untouched if reading or parsing fails.
pub fn reload_config_in_place(
    config_path: &Path,
    config: &mut StandaloneConfig,
    spec: &mut DisplaySpec,
    orientation: &mut Orientation,
    orientation_overridden: bool,
    reload_watcher: &mut ConfigReloadWatcher,
    reason: &str,
    logger: &AgentLogger,
) -> bool {
    match StandaloneConfig::load_from_path(config_path) {
        Ok(new_cfg) => {
            let prev_loc = config.location.name.clone();
            let next_loc = new_cfg.location.name.clone();
            if !orientation_overridden {
                if let Ok(parsed_orient) = Orientation::parse(&new_cfg.device.orientation) {
                    *orientation = parsed_orient;
                }
            }
            *spec = DisplaySpec::from_dimensions(
                new_cfg.device.width,
                new_cfg.device.height,
                &new_cfg.device.profile_id,
                None,
            );
            let effective_sched = new_cfg.effective_schedule_file();
            reload_watcher.update_schedule_path(
                Some(effective_sched.clone()),
                new_cfg.sync.reload_on_config_change,
            );
            *config = new_cfg;
            logger.log(&format!(
                "CONFIG_RELOADED trigger={reason} location=\"{prev_loc}\"->\"{next_loc}\" interval={}s scheduleFile=\"{}\"",
                config.schedule.refresh_interval_seconds,
                effective_sched.display()
            ));
            match ScheduleSyncSnapshot::load_from_path(&effective_sched) {
                Ok(Some(snap)) => {
                    let upcoming = snap.count_upcoming(Utc::now().timestamp_millis());
                    let override_name = snap
                        .override_location
                        .as_ref()
                        .map(|l| l.name.as_str())
                        .unwrap_or("-");
                    logger.log(&format!(
                        "SCHEDULE_RELOADED trigger={reason} override=\"{override_name}\" events={} upcoming={} syncedAt={}",
                        snap.events.len(),
                        upcoming,
                        snap.synced_at
                    ));
                }
                Ok(None) => {
                    if reason == "schedule_modified" || reason == "sighup" {
                        logger.log(&format!(
                            "SCHEDULE_RELOADED trigger={reason} absent (using config.json location)"
                        ));
                    }
                }
                Err(err) => {
                    logger.log(&format!(
                        "WARNING: Hot-reload ({reason}) failed to parse schedule \"{}\": {err}; falling back to config.json location",
                        effective_sched.display()
                    ));
                }
            }
            true
        }
        Err(err) => {
            reload_watcher.refresh_stamps();
            logger.log(&format!(
                "WARNING: Hot-reload ({reason}) failed to parse \"{}\": {err}; keeping previous config",
                config_path.display()
            ));
            false
        }
    }
}

/// Full ADR-012 Standalone daemon lifecycle (unified across Kobo and Kindle):
/// escape-flag check -> platform UI stop -> optional 30s cold-boot guard ->
/// silent weather fetch/render/FBInk + hardware RTC `mem` deep sleep loop
/// (with USB-awake Wi-Fi restore and `SIGHUP`/mtime hot-reload support).
pub fn run_daemon(opts: DaemonOptions) -> Result<(), String> {
    install_signal_handlers();

    let mut config = opts.config;
    let platform = config.device.effective_platform();
    let defaults = default_paths_for_platform(platform);
    let mut orientation = opts.orientation;

    let started_at_utc = Utc::now();
    let effective_restore_on_exit = if opts.trial_mode {
        true
    } else {
        opts.restore_on_exit
    };
    let effective_max_cycles =
        if opts.trial_mode && opts.max_cycles.is_none() && opts.max_duration_secs.is_none() {
            Some(DEFAULT_TRIAL_MAX_CYCLES)
        } else {
            opts.max_cycles
        };
    let effective_max_duration_secs = if opts.trial_mode && opts.max_duration_secs.is_none() {
        Some(DEFAULT_TRIAL_MAX_DURATION_SECS)
    } else {
        opts.max_duration_secs
    };
    let effective_max_failures = if opts.trial_mode && opts.max_consecutive_failures.is_none() {
        Some(DEFAULT_TRIAL_MAX_CONSECUTIVE_FAILURES)
    } else {
        opts.max_consecutive_failures
    };

    let mut trial_tracker = if opts.trial_mode || opts.trial_report_path.is_some() {
        Some(TrialTracker::new(
            opts.trial_report_path
                .clone()
                .unwrap_or_else(|| PathBuf::from(defaults.trial_report_file)),
            started_at_utc,
            effective_max_cycles,
            effective_max_duration_secs,
            config.device.profile_id.clone(),
        ))
    } else {
        None
    };

    let logger = AgentLogger::new(
        opts.log_path
            .clone()
            .or_else(|| Some(PathBuf::from(defaults.log_file))),
        config.effective_cwa_api_key(),
        config.schedule.timezone_offset_minutes,
        opts.echo_stderr,
    );

    acquire_pid_file(Path::new(DEFAULT_PID_FILE), &logger);

    let mut backend = create_platform_backend(platform, Some(&config));

    // Anti-brick guarantee for trial mode: ensure any autostart rule is NOT present
    if opts.trial_mode {
        match backend.disable_autostart(Some(&config), &logger) {
            Ok(true) => logger.log("TRIAL_MODE: removed existing autostart rule for safety"),
            Ok(false) => {}
            Err(err) => {
                logger.log(&format!("WARNING: TRIAL_MODE failed to check autostart: {err}"))
            }
        }
    }

    if let Some(ref tracker) = trial_tracker {
        tracker.flush(&logger);
    }

    let restore_flag_path = PathBuf::from(&config.boot_guard.restore_flag_path);
    let stop_file_path = PathBuf::from(defaults.stop_file);
    let mut reload_watcher = ConfigReloadWatcher::new(
        opts.config_path.clone(),
        Some(config.effective_schedule_file()),
        config.sync.reload_on_config_change,
    );

    logger.log(&format!(
        "=== REINK STANDALONE DAEMON START (platform={}, pid={}, trial={}, cold_boot={}, keep_gui={}, max_cycles={:?}, max_duration={:?}s, max_failures={:?}, interval_override={:?}) ===",
        platform.as_str(),
        std::process::id(),
        opts.trial_mode,
        opts.cold_boot,
        opts.keep_gui,
        effective_max_cycles,
        effective_max_duration_secs,
        effective_max_failures,
        opts.interval_override_secs
    ));

    // Immediate escape check before modifying native UI
    if restore_flag_path.exists() {
        if let Some(ref mut tracker) = trial_tracker {
            tracker.finalize("restore_flag", !opts.keep_gui, &logger);
        }
        perform_platform_safe_restore(
            &opts.config_path,
            Some(&config),
            backend.as_mut(),
            "restore_flag",
            false,
            opts.keep_gui,
            &logger,
        );
        return Ok(());
    }

    let fonts = load_fonts(&opts.font_paths)?;
    logger.log(&format!(
        "Loaded {} font faces ({:?})",
        fonts.loaded_faces, fonts.families
    ));

    backend.stop_native_ui(opts.keep_gui, &logger);

    if !opts.no_fbink {
        backend.apply_frontlight(config.device.frontlight_level, config.device.warmth_level);
    }

    // 30-second cold-boot guard (ONLY on cold boot; never shown again after RTC deep sleep wake)
    if opts.cold_boot {
        match run_boot_guard(
            BootGuardRunOptions {
                config: &config,
                fonts: &fonts,
                orientation,
                no_fbink: opts.no_fbink,
                stop_file_path: &stop_file_path,
            },
            backend.as_ref(),
            &logger,
        )? {
            BootGuardOutcome::RestoreLongPress => {
                if let Some(ref mut tracker) = trial_tracker {
                    tracker.finalize("boot_guard_long_press", !opts.keep_gui, &logger);
                }
                perform_platform_safe_restore(
                    &opts.config_path,
                    Some(&config),
                    backend.as_mut(),
                    "boot_guard_long_press",
                    false,
                    opts.keep_gui,
                    &logger,
                );
                return Ok(());
            }
            BootGuardOutcome::RestoreFlag { reason } => {
                if let Some(ref mut tracker) = trial_tracker {
                    tracker.finalize(&reason, !opts.keep_gui && effective_restore_on_exit, &logger);
                }
                if reason == "restore_flag" {
                    perform_platform_safe_restore(
                        &opts.config_path,
                        Some(&config),
                        backend.as_mut(),
                        &reason,
                        false,
                        opts.keep_gui,
                        &logger,
                    );
                } else {
                    finish_non_destructive_stop(
                        &config,
                        backend.as_mut(),
                        &stop_file_path,
                        opts.keep_gui,
                        effective_restore_on_exit,
                        &reason,
                        &logger,
                    );
                }
                return Ok(());
            }
            BootGuardOutcome::Interrupted => {
                if let Some(ref mut tracker) = trial_tracker {
                    tracker.finalize("signal", !opts.keep_gui && effective_restore_on_exit, &logger);
                }
                finish_non_destructive_stop(
                    &config,
                    backend.as_mut(),
                    &stop_file_path,
                    opts.keep_gui,
                    effective_restore_on_exit,
                    "signal",
                    &logger,
                );
                return Ok(());
            }
            BootGuardOutcome::EnterNow | BootGuardOutcome::CountdownExpired => {}
        }
    }

    let mut spec = DisplaySpec::from_dimensions(
        config.device.width,
        config.device.height,
        &config.device.profile_id,
        None,
    );

    let mut cycle: u32 = 0;
    let mut consecutive_failures: u32 = 0;

    loop {
        if let Some(reason) = check_escape_hatch(&restore_flag_path, &stop_file_path) {
            if let Some(ref mut tracker) = trial_tracker {
                tracker.finalize(&reason, !opts.keep_gui && effective_restore_on_exit, &logger);
            }
            if reason == "restore_flag" {
                perform_platform_safe_restore(
                    &opts.config_path,
                    Some(&config),
                    backend.as_mut(),
                    &reason,
                    false,
                    opts.keep_gui,
                    &logger,
                );
            } else {
                finish_non_destructive_stop(
                    &config,
                    backend.as_mut(),
                    &stop_file_path,
                    opts.keep_gui,
                    effective_restore_on_exit,
                    &reason,
                    &logger,
                );
            }
            return Ok(());
        }

        // Check for hot-reload requests before starting the next cycle
        if let Some(reason) = reload_watcher.check_reload_trigger() {
            reload_config_in_place(
                &opts.config_path,
                &mut config,
                &mut spec,
                &mut orientation,
                opts.orientation_overridden,
                &mut reload_watcher,
                &reason,
                &logger,
            );
        }

        // Check wall-clock max duration before starting a new cycle (counts RTC deep sleep time)
        if let Some(limit_secs) = effective_max_duration_secs {
            let elapsed = (Utc::now() - started_at_utc).num_seconds().max(0) as u64;
            if elapsed >= limit_secs as u64 {
                if let Some(ref mut tracker) = trial_tracker {
                    tracker.finalize(
                        "max_duration",
                        !opts.keep_gui && effective_restore_on_exit,
                        &logger,
                    );
                }
                finish_non_destructive_stop(
                    &config,
                    backend.as_mut(),
                    &stop_file_path,
                    opts.keep_gui,
                    effective_restore_on_exit,
                    "max_duration",
                    &logger,
                );
                return Ok(());
            }
        }

        cycle = cycle.saturating_add(1);
        let cycle_start = Instant::now();

        // 1. Ensure Wi-Fi is online (cold power-on after RTC mem sleep)
        let wifi_secs = match backend.ensure_wifi_connected(25, &logger) {
            Ok(secs) => {
                if let Some(ref mut tracker) = trial_tracker {
                    tracker.report.wifi_reconnect_seconds.push(secs as u32);
                }
                secs
            }
            Err(err) => {
                consecutive_failures = consecutive_failures.saturating_add(1);
                let batt = backend.read_battery();
                logger.log(&format!(
                    "CYCLE={cycle} WIFI_ERR fail={consecutive_failures} batt={:?} err={err}",
                    batt.level
                ));
                if let Some(ref mut tracker) = trial_tracker {
                    tracker.report.cycles_completed = cycle;
                    tracker.report.last_error = Some(format!("Wi-Fi timeout: {err}"));
                    tracker.flush(&logger);
                }
                if !opts.no_fbink {
                    backend.show_footer_message(
                        &config.device.fbink_bin,
                        &format!(
                            "Standalone ERR ({consecutive_failures}): Wi-Fi timeout | Batt:{}%",
                            batt.level
                                .map(|b| b.to_string())
                                .unwrap_or_else(|| "?".to_string())
                        ),
                    );
                }

                if effective_max_failures.is_some_and(|max| consecutive_failures >= max) {
                    if let Some(ref mut tracker) = trial_tracker {
                        tracker.finalize(
                            "max_failures",
                            !opts.keep_gui && effective_restore_on_exit,
                            &logger,
                        );
                    }
                    finish_non_destructive_stop(
                        &config,
                        backend.as_mut(),
                        &stop_file_path,
                        opts.keep_gui,
                        effective_restore_on_exit,
                        "max_failures",
                        &logger,
                    );
                    return Ok(());
                }

                if effective_max_cycles.is_some_and(|max| cycle >= max) {
                    if let Some(ref mut tracker) = trial_tracker {
                        tracker.finalize(
                            "max_cycles",
                            !opts.keep_gui && effective_restore_on_exit,
                            &logger,
                        );
                    }
                    finish_non_destructive_stop(
                        &config,
                        backend.as_mut(),
                        &stop_file_path,
                        opts.keep_gui,
                        effective_restore_on_exit,
                        "max_cycles",
                        &logger,
                    );
                    return Ok(());
                }

                let retry_sleep = compute_effective_sleep_plan(&config, opts.interval_override_secs)
                    .seconds
                    .min(300)
                    .max(15);
                let Some(clamped_sleep) = compute_clamped_sleep_seconds(
                    retry_sleep,
                    started_at_utc,
                    Utc::now(),
                    effective_max_duration_secs,
                ) else {
                    if let Some(ref mut tracker) = trial_tracker {
                        tracker.finalize(
                            "max_duration",
                            !opts.keep_gui && effective_restore_on_exit,
                            &logger,
                        );
                    }
                    finish_non_destructive_stop(
                        &config,
                        backend.as_mut(),
                        &stop_file_path,
                        opts.keep_gui,
                        effective_restore_on_exit,
                        "max_duration",
                        &logger,
                    );
                    return Ok(());
                };
                match sleep_until_next_with_platform(
                    clamped_sleep,
                    backend.as_mut(),
                    &restore_flag_path,
                    &stop_file_path,
                    &mut reload_watcher,
                    !opts.no_rtc_mem,
                    &logger,
                ) {
                    PlatformSleepOutcome::WokeNormally { used_rtc_mem, .. } => {
                        if used_rtc_mem {
                            if let Some(ref mut tracker) = trial_tracker {
                                tracker.report.rtc_mem_sleep_count =
                                    tracker.report.rtc_mem_sleep_count.saturating_add(1);
                                tracker.flush(&logger);
                            }
                        }
                        continue;
                    }
                    PlatformSleepOutcome::ReloadRequested { reason, .. } => {
                        reload_config_in_place(
                            &opts.config_path,
                            &mut config,
                            &mut spec,
                            &mut orientation,
                            opts.orientation_overridden,
                            &mut reload_watcher,
                            &reason,
                            &logger,
                        );
                        continue;
                    }
                    PlatformSleepOutcome::EscapeTriggered { reason } => {
                        if let Some(ref mut tracker) = trial_tracker {
                            tracker.finalize(
                                &reason,
                                !opts.keep_gui && effective_restore_on_exit,
                                &logger,
                            );
                        }
                        if reason == "restore_flag" {
                            perform_platform_safe_restore(
                                &opts.config_path,
                                Some(&config),
                                backend.as_mut(),
                                &reason,
                                false,
                                opts.keep_gui,
                                &logger,
                            );
                        } else {
                            finish_non_destructive_stop(
                                &config,
                                backend.as_mut(),
                                &stop_file_path,
                                opts.keep_gui,
                                effective_restore_on_exit,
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

        let http = HttpClient::new(opts.timeout_secs);
        for attempt in 1..=MAX_FETCH_ATTEMPTS {
            match fetch_and_synthesize_forecast_with_fetcher(
                &config,
                &http,
                Utc::now(),
                Some(&logger),
            ) {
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

        let sleep_plan = compute_effective_sleep_plan(&config, opts.interval_override_secs);

        // 3. Render PNG & full-refresh FBInk
        let mut cycle_ok = false;
        match fetch_result {
            Some((forecast, outcomes)) => {
                consecutive_failures = 0;
                let batt = backend.read_battery();
                let mode_label = if opts.trial_mode {
                    "Trial".to_string()
                } else {
                    "Standalone".to_string()
                };
                let render_opts = WeatherRenderOptions {
                    orientation,
                    preview: false,
                    spec: spec.clone(),
                    font_family: fonts.css_font_family.clone(),
                    footer: Some(FooterStatus {
                        mode_label: Some(mode_label),
                        battery_level: batt.level,
                        is_charging: batt.is_charging,
                        next_wake_at: Some(sleep_plan.expected_next_wake_at.clone()),
                        next_refresh_seconds: Some(sleep_plan.seconds),
                    }),
                    timezone_offset_minutes: config.schedule.timezone_offset_minutes,
                };

                let render_start = Instant::now();
                match render_weather_png(&forecast, render_opts, &fonts) {
                    Ok(rendered) => {
                        let render_ms = render_start.elapsed().as_millis();
                        let png_path = Path::new(TMP_WEATHER_PNG);
                        if let Err(err) = write_png_tmp(png_path, &rendered.png) {
                            logger.log(&format!("CYCLE={cycle} PNG write error: {err}"));
                            if let Some(ref mut tracker) = trial_tracker {
                                tracker.report.last_error = Some(format!("PNG write error: {err}"));
                            }
                        } else {
                            let mut fbink_ok = true;
                            let fbink_ms = if opts.no_fbink {
                                None
                            } else {
                                backend.apply_frontlight(
                                    config.device.frontlight_level,
                                    config.device.warmth_level,
                                );
                                match backend.refresh_screen(
                                    &config.device.fbink_bin,
                                    png_path,
                                    true,
                                ) {
                                    Ok(d) => Some(d.as_millis()),
                                    Err(err) => {
                                        fbink_ok = false;
                                        logger.log(&format!("CYCLE={cycle} FBInk error: {err}"));
                                        if let Some(ref mut tracker) = trial_tracker {
                                            tracker.report.last_error =
                                                Some(format!("FBInk error: {err}"));
                                        }
                                        None
                                    }
                                }
                            };

                            if fbink_ok {
                                cycle_ok = true;
                            }

                            let providers_ok: Vec<String> = outcomes
                                .iter()
                                .filter(|o| o.ok)
                                .map(|o| format!("{}:{}", o.provider_id, o.slots.len()))
                                .collect();

                            let peak_rss = read_peak_rss_kb();
                            if let Some(ref mut tracker) = trial_tracker {
                                tracker.report.peak_rss_kb = peak_rss;
                            }

                            logger.log(&format!(
                                "CYCLE={cycle} OK platform={} providers=[{}] wifi={}s fetch={}ms render={}ms fbink={:?}ms total={}ms batt={:?}% rss={:?}KiB next={}s wake={}",
                                platform.as_str(),
                                providers_ok.join(","),
                                wifi_secs,
                                fetch_ms,
                                render_ms,
                                fbink_ms,
                                cycle_start.elapsed().as_millis(),
                                batt.level,
                                peak_rss,
                                sleep_plan.seconds,
                                sleep_plan.expected_next_wake_at
                            ));
                        }
                    }
                    Err(err) => {
                        logger.log(&format!("CYCLE={cycle} RENDER error: {err}"));
                        if let Some(ref mut tracker) = trial_tracker {
                            tracker.report.last_error = Some(format!("Render error: {err}"));
                        }
                    }
                }
            }
            None => {
                consecutive_failures = consecutive_failures.saturating_add(1);
                let batt = backend.read_battery();
                logger.log(&format!(
                    "CYCLE={cycle} ALL_PROVIDERS_FAILED fail={consecutive_failures} err={last_fetch_err}"
                ));
                if let Some(ref mut tracker) = trial_tracker {
                    tracker.report.last_error = Some(format!("Fetch failed: {last_fetch_err}"));
                }
                if !opts.no_fbink {
                    backend.show_footer_message(
                        &config.device.fbink_bin,
                        &format!(
                            "Standalone ERR ({consecutive_failures}): fetch failed | Batt:{}%",
                            batt.level
                                .map(|b| b.to_string())
                                .unwrap_or_else(|| "?".to_string())
                        ),
                    );
                }
            }
        }

        if let Some(ref mut tracker) = trial_tracker {
            tracker.report.cycles_completed = cycle;
            if cycle_ok {
                tracker.report.cycles_succeeded = tracker.report.cycles_succeeded.saturating_add(1);
            }
            tracker.flush(&logger);
        }

        // 4. Check bounded failure / cycle limits
        if effective_max_failures.is_some_and(|max| consecutive_failures >= max) {
            if let Some(ref mut tracker) = trial_tracker {
                tracker.finalize(
                    "max_failures",
                    !opts.keep_gui && effective_restore_on_exit,
                    &logger,
                );
            }
            finish_non_destructive_stop(
                &config,
                backend.as_mut(),
                &stop_file_path,
                opts.keep_gui,
                effective_restore_on_exit,
                "max_failures",
                &logger,
            );
            return Ok(());
        }

        if effective_max_cycles.is_some_and(|max| cycle >= max) {
            if let Some(ref mut tracker) = trial_tracker {
                tracker.finalize(
                    "max_cycles",
                    !opts.keep_gui && effective_restore_on_exit,
                    &logger,
                );
            }
            finish_non_destructive_stop(
                &config,
                backend.as_mut(),
                &stop_file_path,
                opts.keep_gui,
                effective_restore_on_exit,
                "max_cycles",
                &logger,
            );
            return Ok(());
        }

        // 5. Enter hardware RTC mem deep sleep until next cycle (clamped to max_duration if set)
        let desired_sleep_secs = if consecutive_failures > 0 {
            sleep_plan.seconds.min(300).max(15)
        } else {
            sleep_plan.seconds
        };

        let Some(sleep_secs) = compute_clamped_sleep_seconds(
            desired_sleep_secs,
            started_at_utc,
            Utc::now(),
            effective_max_duration_secs,
        ) else {
            if let Some(ref mut tracker) = trial_tracker {
                tracker.finalize(
                    "max_duration",
                    !opts.keep_gui && effective_restore_on_exit,
                    &logger,
                );
            }
            finish_non_destructive_stop(
                &config,
                backend.as_mut(),
                &stop_file_path,
                opts.keep_gui,
                effective_restore_on_exit,
                "max_duration",
                &logger,
            );
            return Ok(());
        };

        match sleep_until_next_with_platform(
            sleep_secs,
            backend.as_mut(),
            &restore_flag_path,
            &stop_file_path,
            &mut reload_watcher,
            !opts.no_rtc_mem,
            &logger,
        ) {
            PlatformSleepOutcome::WokeNormally {
                slept_seconds,
                used_rtc_mem,
            } => {
                if used_rtc_mem {
                    if let Some(ref mut tracker) = trial_tracker {
                        tracker.report.rtc_mem_sleep_count =
                            tracker.report.rtc_mem_sleep_count.saturating_add(1);
                        tracker.flush(&logger);
                    }
                }
                logger.log(&format!(
                    "CYCLE={cycle} WAKE slept={slept_seconds}s rtc_mem={used_rtc_mem}"
                ));
            }
            PlatformSleepOutcome::ReloadRequested {
                slept_seconds,
                reason,
            } => {
                logger.log(&format!(
                    "CYCLE={cycle} RELOAD_WAKE trigger={reason} slept={slept_seconds}s"
                ));
                reload_config_in_place(
                    &opts.config_path,
                    &mut config,
                    &mut spec,
                    &mut orientation,
                    opts.orientation_overridden,
                    &mut reload_watcher,
                    &reason,
                    &logger,
                );
            }
            PlatformSleepOutcome::EscapeTriggered { reason } => {
                if let Some(ref mut tracker) = trial_tracker {
                    tracker.finalize(
                        &reason,
                        !opts.keep_gui && effective_restore_on_exit,
                        &logger,
                    );
                }
                if reason == "restore_flag" {
                    perform_platform_safe_restore(
                        &opts.config_path,
                        Some(&config),
                        backend.as_mut(),
                        &reason,
                        false,
                        opts.keep_gui,
                        &logger,
                    );
                } else {
                    finish_non_destructive_stop(
                        &config,
                        backend.as_mut(),
                        &stop_file_path,
                        opts.keep_gui,
                        effective_restore_on_exit,
                        &reason,
                        &logger,
                    );
                }
                return Ok(());
            }
        }
    }
}
