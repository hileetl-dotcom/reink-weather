pub mod advisories;
pub mod fusion;
pub mod summary_focus;

use chrono::{DateTime, Utc};

use crate::model::{
    ConfidenceLevel, DateRange, LocationRef, ProviderFetchOutcome, ProviderWeightConfig,
    SegmentSourceType, SynthesizedForecastResponse, SynthesizedForecastSegment,
    SynthesizedForecastSummary, WeatherCondition,
};
use crate::time_utils::{format_taipei_iso, parse_rfc3339_ms};

use self::advisories::{
    AdvisoryThresholds, CorroboratorRainDivergence, LifestyleAdvisoryInput,
    build_forecast_headline, evaluate_lifestyle_advisories, format_provider_short_name,
};
use self::fusion::{
    ConfidenceThresholds, DEFAULT_PRIMARY_PROVIDER_ID, align_and_fuse_outcomes,
    get_effective_rain_probability, normalize_primary_provider_id, select_primary_condition,
};
use self::summary_focus::{SummaryFocusOptions, select_summary_segments};

#[derive(Debug, Clone)]
pub struct SynthesisEngineOptions {
    pub primary_provider_id: Option<String>,
    pub advisory_thresholds: AdvisoryThresholds,
    pub confidence_thresholds: ConfidenceThresholds,
}

impl Default for SynthesisEngineOptions {
    fn default() -> Self {
        Self {
            primary_provider_id: Some(DEFAULT_PRIMARY_PROVIDER_ID.to_string()),
            advisory_thresholds: AdvisoryThresholds::default(),
            confidence_thresholds: ConfidenceThresholds::default(),
        }
    }
}

pub struct SynthesizeInput<'a> {
    pub location: &'a LocationRef,
    pub outcomes: &'a [ProviderFetchOutcome],
    pub provider_configs: &'a [ProviderWeightConfig],
    pub generated_at: Option<&'a str>,
    pub now: DateTime<Utc>,
    pub window: Option<(i64, i64)>,
    pub summary_focus: Option<SummaryFocusOptions>,
}

pub struct SynthesisTarget<'a> {
    pub location: &'a LocationRef,
    pub outcomes: &'a [ProviderFetchOutcome],
    pub source_type: SegmentSourceType,
    pub matched_event_title: Option<&'a str>,
    pub window: Option<(i64, i64)>,
}

pub struct SynthesizeTargetsInput<'a> {
    pub targets: &'a [SynthesisTarget<'a>],
    pub provider_configs: &'a [ProviderWeightConfig],
    pub generated_at: Option<&'a str>,
    pub now: DateTime<Utc>,
    pub summary_focus: Option<SummaryFocusOptions>,
}

fn detect_corroborator_rain_divergence(
    segments: &[&SynthesizedForecastSegment],
    primary_provider_id: Option<&str>,
    corroborator_pop_threshold: i32,
    effective_rain_min_mm: f64,
) -> Option<CorroboratorRainDivergence> {
    let mut best_segment: Option<&SynthesizedForecastSegment> = None;
    let mut best_corroborator_pop = -1;

    for &segment in segments {
        if segment.source_details.len() < 2 {
            continue;
        }
        for detail in &segment.source_details {
            if let Some(pid) = primary_provider_id {
                if detail.provider == pid {
                    continue;
                }
            }
            if let Some(eff_pop) =
                get_effective_rain_probability(&detail.precipitation, effective_rain_min_mm)
            {
                if eff_pop >= corroborator_pop_threshold && eff_pop > best_corroborator_pop {
                    best_corroborator_pop = eff_pop;
                    best_segment = Some(segment);
                }
            }
        }
    }

    let seg = best_segment?;
    if best_corroborator_pop < 0 {
        return None;
    }

    let mut ordered: Vec<_> = seg
        .source_details
        .iter()
        .filter(|d| d.precipitation.probability_available != Some(false))
        .collect();

    if let Some(pid) = primary_provider_id {
        ordered.sort_by_key(|d| if d.provider == pid { 0 } else { 1 });
    }

    let comparison_text = ordered
        .into_iter()
        .map(|d| {
            format!(
                "{} {}%",
                format_provider_short_name(&d.provider),
                d.precipitation.probability.round() as i32
            )
        })
        .collect::<Vec<_>>()
        .join(" / ");

    Some(CorroboratorRainDivergence {
        comparison_text,
        max_corroborator_probability: best_corroborator_pop,
    })
}

pub fn synthesize_forecast(
    input: &SynthesizeInput<'_>,
    options: &SynthesisEngineOptions,
) -> Result<SynthesizedForecastResponse, String> {
    let target = SynthesisTarget {
        location: input.location,
        outcomes: input.outcomes,
        source_type: SegmentSourceType::Default,
        matched_event_title: None,
        window: input.window,
    };
    synthesize_targets(
        &SynthesizeTargetsInput {
            targets: std::slice::from_ref(&target),
            provider_configs: input.provider_configs,
            generated_at: input.generated_at,
            now: input.now,
            summary_focus: input.summary_focus.clone(),
        },
        options,
    )
}

pub fn synthesize_targets(
    input: &SynthesizeTargetsInput<'_>,
    options: &SynthesisEngineOptions,
) -> Result<SynthesizedForecastResponse, String> {
    let primary_id = normalize_primary_provider_id(options.primary_provider_id.as_deref());

    let mut all_segments = Vec::new();
    for target in input.targets {
        let mut target_segments = align_and_fuse_outcomes(
            target.location,
            target.outcomes,
            target.source_type,
            target.matched_event_title,
            target.window,
            input.provider_configs,
            primary_id.as_deref(),
            &options.confidence_thresholds,
        )?;
        all_segments.append(&mut target_segments);
    }

    if all_segments.is_empty() {
        let mut failed: Vec<String> = Vec::new();
        for target in input.targets {
            for o in target.outcomes.iter().filter(|o| !o.ok) {
                let entry = format!(
                    "{}: {}",
                    o.provider_id,
                    o.error.as_deref().unwrap_or("unknown error")
                );
                if !failed.contains(&entry) {
                    failed.push(entry);
                }
            }
        }
        let note = if failed.is_empty() {
            String::new()
        } else {
            format!(" (failed providers: {})", failed.join("; "))
        };
        return Err(format!("No valid forecast slots available for synthesis{note}"));
    }

    all_segments.sort_by_key(|seg| parse_rfc3339_ms(&seg.start_time).unwrap_or(0));

    let has_schedule = all_segments
        .iter()
        .any(|s| s.source_type == SegmentSourceType::Schedule);
    let has_default = all_segments
        .iter()
        .any(|s| s.source_type == SegmentSourceType::Default);
    let resolved_by = if has_schedule && has_default {
        "mixed"
    } else if has_schedule {
        "schedule"
    } else {
        "default"
    }
    .to_string();

    let date_range = {
        let mut earliest = &all_segments[0];
        let mut latest = &all_segments[0];
        let mut e_ms = parse_rfc3339_ms(&earliest.start_time).unwrap_or(0);
        let mut l_ms = parse_rfc3339_ms(&latest.end_time).unwrap_or(0);
        for seg in &all_segments {
            let s = parse_rfc3339_ms(&seg.start_time).unwrap_or(0);
            let e = parse_rfc3339_ms(&seg.end_time).unwrap_or(0);
            if s < e_ms {
                earliest = seg;
                e_ms = s;
            }
            if e > l_ms {
                latest = seg;
                l_ms = e;
            }
        }
        DateRange {
            start: earliest.start_time.clone(),
            end: latest.end_time.clone(),
        }
    };

    let fallback_now = input
        .generated_at
        .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
        .map(|dt| dt.with_timezone(&Utc))
        .unwrap_or(input.now);

    let (summary_segments, focus) = if let Some(focus_opts) = &input.summary_focus {
        let (segs, focus) = select_summary_segments(&all_segments, focus_opts, fallback_now);
        (segs, Some(focus))
    } else {
        (all_segments.iter().collect(), None)
    };

    let mut unique_names: Vec<String> = Vec::new();
    for seg in &summary_segments {
        if !unique_names.contains(&seg.location.name) {
            unique_names.push(seg.location.name.clone());
        }
    }
    let location_label = unique_names.join(" → ");

    let temp_min_c = summary_segments
        .iter()
        .map(|s| s.temperature.min_c)
        .fold(f64::INFINITY, f64::min);
    let temp_max_c = summary_segments
        .iter()
        .map(|s| s.temperature.max_c)
        .fold(f64::NEG_INFINITY, f64::max);

    let apparent_temps: Vec<f64> = summary_segments
        .iter()
        .filter_map(|s| s.temperature.apparent_c)
        .collect();
    let apparent_temp_min_c = if apparent_temps.is_empty() {
        None
    } else {
        Some(apparent_temps.iter().copied().fold(f64::INFINITY, f64::min))
    };
    let apparent_temp_max_c = if apparent_temps.is_empty() {
        None
    } else {
        Some(
            apparent_temps
                .iter()
                .copied()
                .fold(f64::NEG_INFINITY, f64::max),
        )
    };

    let max_rain_probability = summary_segments
        .iter()
        .map(|s| s.precipitation.probability)
        .max()
        .unwrap_or(0);

    let summary_owned: Vec<SynthesizedForecastSegment> =
        summary_segments.iter().map(|s| (*s).clone()).collect();
    let primary_condition = select_primary_condition(&summary_owned);
    let all_conditions: Vec<WeatherCondition> =
        summary_segments.iter().map(|s| s.condition).collect();

    let primary_needs_umbrella = max_rain_probability
        >= options.advisory_thresholds.umbrella_probability_threshold
        || primary_condition == WeatherCondition::HeavyRain
        || primary_condition == WeatherCondition::Thunderstorm
        || all_conditions.contains(&WeatherCondition::HeavyRain)
        || all_conditions.contains(&WeatherCondition::Thunderstorm);

    let corroborator_divergence = if !primary_needs_umbrella {
        detect_corroborator_rain_divergence(
            &summary_segments,
            primary_id.as_deref(),
            options
                .advisory_thresholds
                .corroborator_umbrella_probability_threshold,
            options.advisory_thresholds.effective_rain_min_mm,
        )
    } else {
        None
    };

    let advisory_result = evaluate_lifestyle_advisories(
        &LifestyleAdvisoryInput {
            temp_min_c,
            temp_max_c,
            max_rain_probability,
            primary_condition,
            conditions: &all_conditions,
            corroborator_divergence: corroborator_divergence.as_ref(),
        },
        &options.advisory_thresholds,
    );

    let headline = build_forecast_headline(
        &location_label,
        temp_min_c,
        temp_max_c,
        max_rain_probability,
        primary_condition,
        advisory_result.umbrella_recommended,
        corroborator_divergence.is_some(),
    );

    let summary_confidence = summary_segments
        .iter()
        .map(|s| s.confidence)
        .min()
        .unwrap_or(ConfidenceLevel::High);

    let has_divergence = summary_segments
        .iter()
        .any(|s| s.confidence == ConfidenceLevel::Low)
        || corroborator_divergence.is_some();

    let generated_at = input
        .generated_at
        .map(str::to_string)
        .unwrap_or_else(|| format_taipei_iso(input.now));

    Ok(SynthesizedForecastResponse {
        generated_at,
        date_range,
        resolved_by,
        summary: SynthesizedForecastSummary {
            headline,
            location_label,
            temp_min_c,
            temp_max_c,
            apparent_temp_min_c,
            apparent_temp_max_c,
            max_rain_probability,
            primary_condition,
            umbrella_recommended: advisory_result.umbrella_recommended,
            advisories: advisory_result.advisories,
            confidence: summary_confidence,
            has_divergence,
            focus,
        },
        segments: all_segments,
    })
}
