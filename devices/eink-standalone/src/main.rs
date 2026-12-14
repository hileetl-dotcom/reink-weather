use std::fs;
use std::path::{Path, PathBuf};
use std::process;
use std::time::Instant;

use chrono::Utc;
use reink_standalone::config::StandaloneConfig;
use reink_standalone::fbink::{
    apply_frontlight_if_configured, read_device_battery, read_peak_rss_kb,
    refresh_screen_with_fbink,
};
use reink_standalone::http::{DEFAULT_HTTP_TIMEOUT_SECS, HttpClient};
use reink_standalone::model::{SummaryMode, SynthesizedForecastResponse};
use reink_standalone::providers::fetch_all_providers;
use reink_standalone::render::boot_guard_svg::{
    BootGuardRenderOptions, compute_boot_guard_hitboxes, render_boot_guard_svg,
};
use reink_standalone::render::weather_svg::{WeatherRenderOptions, render_weather_svg};
use reink_standalone::render::{
    DisplaySpec, FooterStatus, Orientation, load_fonts, render_boot_guard_png, render_weather_png,
};
use reink_standalone::schedule::compute_next_sleep_plan;
use reink_standalone::synthesis::summary_focus::{SummaryFocusOptions, compute_smart_day_end_ms};
use reink_standalone::synthesis::{SynthesisEngineOptions, SynthesizeInput, synthesize_forecast};

const DEFAULT_CONFIG_PATH: &str = "/mnt/onboard/.adds/reink-weather/config.json";
const DEFAULT_TMP_PNG_PATH: &str = "/tmp/reink-standalone-weather.png";

#[derive(Debug, Clone, PartialEq, Eq)]
enum RunMode {
    None,
    CheckConfig,
    DryRun,
    Once,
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
         \t--render-weather <out.png>     Render weather dashboard PNG to file (no FBInk)\n\
         \t--render-boot-guard <out.png>  Render 30s cold-boot guard PNG to file (no FBInk)\n\n\
         Options:\n\
         \t--config <path>                Path to config.json (default: {DEFAULT_CONFIG_PATH})\n\
         \t--output <path>                Override PNG output path in --once mode (default: {DEFAULT_TMP_PNG_PATH})\n\
         \t--save-svg <path>              Also write intermediate SVG to file\n\
         \t--from-forecast <json>         Load SynthesizedForecastResponse JSON offline for --render-weather\n\
         \t--preview                      Skip device rotation for desktop viewing (landscape stays horizontal)\n\
         \t--orientation <orient>         Override orientation (landscape-right | landscape-left | portrait)\n\
         \t--font <path>                  Override font path (repeatable; replaces config.device.fontPaths)\n\
         \t--no-fbink                     Skip FBInk screen refresh in --once mode\n\
         \t--countdown <secs>             Remaining countdown seconds for --render-boot-guard\n\
         \t--hold-progress <secs>         Active restore-button hold seconds for --render-boot-guard\n\
         \t--json                         Output structured JSON summary\n\
         \t--timeout <secs>               HTTP request timeout in seconds (default: {DEFAULT_HTTP_TIMEOUT_SECS})\n\
         \t-h, --help                     Show this help message",
        env!("CARGO_PKG_VERSION")
    );
}

fn parse_args() -> Result<CliArgs, String> {
    let mut args = std::env::args().skip(1);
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

fn fetch_and_synthesize(
    config: &StandaloneConfig,
    timeout_secs: u64,
    now: chrono::DateTime<Utc>,
) -> Result<
    (
        SynthesizedForecastResponse,
        Vec<reink_standalone::model::ProviderFetchOutcome>,
    ),
    String,
> {
    let http = HttpClient::new(timeout_secs);
    let outcomes = fetch_all_providers(config, &http, now);

    let location_ref = config.location.to_location_ref();
    let window_start_ms = now.timestamp_millis();
    let mut window_end_ms =
        window_start_ms + (config.display.forecast_hours as i64) * 3600 * 1000;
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

fn load_forecast_from_json(path: &Path) -> Result<SynthesizedForecastResponse, String> {
    let raw = fs::read_to_string(path)
        .map_err(|err| format!("Failed to read forecast JSON \"{}\": {err}", path.display()))?;
    // Accept either raw SynthesizedForecastResponse or wrapper { "forecast": ... } from --dry-run --json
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

fn run() -> Result<(), String> {
    let total_start = Instant::now();
    let args = parse_args()?;
    let config = StandaloneConfig::load_from_path(&args.config_path)?;
    let now = Utc::now();
    let sleep_plan = compute_next_sleep_plan(now, &config.schedule);

    match &args.mode {
        RunMode::None => {
            return Err(
                "Please specify a mode: --check-config, --dry-run, --once, --render-weather <out.png>, or --render-boot-guard <out.png>. \
                 Full RTC/evdev daemon mode arrives in Slice 3 (SESSION-019)."
                    .to_string(),
            );
        }
        RunMode::CheckConfig => {
            let cwa_active =
                config.providers.cwa.enabled && config.effective_cwa_api_key().is_some();
            let font_paths = effective_font_paths(&args, &config);
            let font_status = load_fonts(&font_paths);
            if args.json_output {
                let payload = serde_json::json!({
                    "ok": true,
                    "location": config.location.name,
                    "openMeteoEnabled": config.providers.open_meteo.enabled,
                    "cwaActive": cwa_active,
                    "fontsOk": font_status.is_ok(),
                    "fontFaces": font_status.as_ref().map(|f| f.loaded_faces).unwrap_or(0),
                    "fontFamilies": font_status.as_ref().map(|f| f.families.clone()).unwrap_or_default(),
                    "nextSleep": sleep_plan,
                });
                println!(
                    "{}",
                    serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?
                );
            } else {
                println!("Config OK: {} ({})", config.location.name, config.location.id);
                println!(
                    "Device: {} ({}x{}, orientation={})",
                    config.device.profile_id,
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
                match font_status {
                    Ok(f) => println!(
                        "Fonts: OK ({} faces, families={:?})",
                        f.loaded_faces, f.families
                    ),
                    Err(e) => println!("Fonts: WARNING ({e})"),
                }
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
            let (forecast, outcomes) = fetch_and_synthesize(&config, args.timeout_secs, now)?;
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
            let batt = read_device_battery();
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
                fetch_and_synthesize(&config, args.timeout_secs, now)?.0
            };
            let fetch_ms = fetch_start.elapsed().as_millis();

            let orientation = effective_orientation(&args, &config)?;
            let spec = build_display_spec(&config);
            let batt = read_device_battery();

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
            let (forecast, outcomes) = fetch_and_synthesize(&config, args.timeout_secs, now)?;
            let fetch_ms = fetch_start.elapsed().as_millis();

            let orientation = effective_orientation(&args, &config)?;
            let spec = build_display_spec(&config);
            let batt = read_device_battery();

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
                apply_frontlight_if_configured(
                    config.device.frontlight_level,
                    config.device.warmth_level,
                );
                let elapsed =
                    refresh_screen_with_fbink(&config.device.fbink_bin, &png_path, true)?;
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
