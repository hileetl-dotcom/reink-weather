use std::path::PathBuf;
use std::process;

use chrono::Utc;
use reink_standalone::config::StandaloneConfig;
use reink_standalone::http::{DEFAULT_HTTP_TIMEOUT_SECS, HttpClient};
use reink_standalone::model::SummaryMode;
use reink_standalone::providers::fetch_all_providers;
use reink_standalone::schedule::compute_next_sleep_plan;
use reink_standalone::synthesis::summary_focus::{SummaryFocusOptions, compute_smart_day_end_ms};
use reink_standalone::synthesis::{SynthesisEngineOptions, SynthesizeInput, synthesize_forecast};

const DEFAULT_CONFIG_PATH: &str = "/mnt/onboard/.adds/reink-weather/config.json";

struct CliArgs {
    config_path: PathBuf,
    dry_run: bool,
    check_config: bool,
    json_output: bool,
    timeout_secs: u64,
}

fn print_usage() {
    eprintln!(
        "reink-standalone {} (ADR-012)\n\
         Usage:\n\
         \treink-standalone [--config <path>] [--dry-run] [--check-config] [--json] [--timeout <secs>]\n\n\
         Options:\n\
         \t--config <path>   Path to config.json (default: {DEFAULT_CONFIG_PATH})\n\
         \t--dry-run         Fetch forecasts, run ADR-010 synthesis, and print summary (no e-ink refresh)\n\
         \t--check-config    Validate config.json and print next sleep plan, then exit\n\
         \t--json            Output full JSON result\n\
         \t--timeout <secs>  HTTP request timeout in seconds (default: {DEFAULT_HTTP_TIMEOUT_SECS})\n\
         \t-h, --help        Show this help message",
        env!("CARGO_PKG_VERSION")
    );
}

fn parse_args() -> Result<CliArgs, String> {
    let mut args = std::env::args().skip(1);
    let mut config_path = PathBuf::from(DEFAULT_CONFIG_PATH);
    let mut dry_run = false;
    let mut check_config = false;
    let mut json_output = false;
    let mut timeout_secs = DEFAULT_HTTP_TIMEOUT_SECS;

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
            "--dry-run" => dry_run = true,
            "--check-config" => check_config = true,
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
        dry_run,
        check_config,
        json_output,
        timeout_secs,
    })
}

fn run() -> Result<(), String> {
    let args = parse_args()?;
    let config = StandaloneConfig::load_from_path(&args.config_path)?;
    let now = Utc::now();
    let sleep_plan = compute_next_sleep_plan(now, &config.schedule);

    if args.check_config {
        let cwa_active = config.providers.cwa.enabled && config.effective_cwa_api_key().is_some();
        if args.json_output {
            let payload = serde_json::json!({
                "ok": true,
                "location": config.location.name,
                "openMeteoEnabled": config.providers.open_meteo.enabled,
                "cwaActive": cwa_active,
                "nextSleep": sleep_plan,
            });
            println!(
                "{}",
                serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?
            );
        } else {
            println!("Config OK: {} ({})", config.location.name, config.location.id);
            println!(
                "Providers: open-meteo={} (model={}), cwa={}",
                config.providers.open_meteo.enabled,
                config.providers.open_meteo.model,
                if cwa_active { "active" } else { "disabled/no-key" }
            );
            println!(
                "Next sleep: {}s (inNightSleep={}, wakeAt={})",
                sleep_plan.seconds, sleep_plan.in_night_sleep, sleep_plan.expected_next_wake_at
            );
        }
        return Ok(());
    }

    if !args.dry_run {
        return Err(
            "Only --check-config and --dry-run are enabled in Slice 1 (SESSION-017). \
             Local rendering (--once) and Kobo RTC/boot-guard daemon arrive in Slice 2–3."
                .to_string(),
        );
    }

    let http = HttpClient::new(args.timeout_secs);
    let outcomes = fetch_all_providers(&config, &http, now);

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
        sleep_plan.seconds, sleep_plan.in_night_sleep, sleep_plan.expected_next_wake_at
    );

    Ok(())
}

fn main() {
    if let Err(err) = run() {
        eprintln!("Error: {err}");
        process::exit(1);
    }
}
