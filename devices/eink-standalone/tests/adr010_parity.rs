use std::fs;
use std::path::Path;

use chrono::{DateTime, Utc};
use serde::Deserialize;

use reink_standalone::model::{
    ConfidenceLevel, LocationRef, NormalizedForecastSlot, ProviderFetchOutcome, SummaryFocusDay,
    SummaryMode, WeatherCondition,
};
use reink_standalone::synthesis::summary_focus::SummaryFocusOptions;
use reink_standalone::synthesis::{SynthesisEngineOptions, SynthesizeInput, synthesize_forecast};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SharedFixtureFile {
    schema_version: u32,
    cases: Vec<SharedFixtureCase>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SharedFixtureCase {
    id: String,
    location: LocationRef,
    primary_provider_id: Option<String>,
    generated_at: String,
    #[serde(default)]
    summary_focus: Option<FixtureSummaryFocus>,
    outcomes: Vec<FixtureOutcome>,
    expected: FixtureExpected,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FixtureSummaryFocus {
    mode: SummaryMode,
    reference_time: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FixtureOutcome {
    provider_id: String,
    ok: bool,
    #[serde(default)]
    slots: Vec<NormalizedForecastSlot>,
    #[serde(default)]
    error: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FixtureExpected {
    summary: FixtureExpectedSummary,
    segments: Vec<FixtureExpectedSegment>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FixtureExpectedSummary {
    headline: String,
    location_label: String,
    temp_min_c: f64,
    temp_max_c: f64,
    max_rain_probability: i32,
    primary_condition: WeatherCondition,
    umbrella_recommended: bool,
    confidence: ConfidenceLevel,
    has_divergence: bool,
    advisories: Vec<String>,
    #[serde(default)]
    focus: Option<FixtureExpectedFocus>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FixtureExpectedFocus {
    mode: SummaryMode,
    target_day: SummaryFocusDay,
    label: String,
    excluded_overnight: bool,
    segment_count: usize,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FixtureExpectedSegment {
    start_time: String,
    end_time: String,
    temp_min_c: f64,
    temp_max_c: f64,
    rain_probability: i32,
    #[serde(default)]
    probability_spread: Option<[i32; 2]>,
    condition: WeatherCondition,
    weather_text: String,
    confidence: ConfidenceLevel,
}

#[test]
fn matches_all_shared_ts_rust_adr010_synthesis_fixtures() {
    let fixture_path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../packages/core/tests/fixtures/adr010-synthesis-cases.json");
    let raw = fs::read_to_string(&fixture_path)
        .unwrap_or_else(|err| panic!("Failed to read {}: {err}", fixture_path.display()));
    let fixture: SharedFixtureFile =
        serde_json::from_str(&raw).expect("Failed to deserialize shared ADR-010 fixture JSON");

    assert_eq!(fixture.schema_version, 1);
    assert!(fixture.cases.len() >= 8);

    for case in &fixture.cases {
        let outcomes: Vec<ProviderFetchOutcome> = case
            .outcomes
            .iter()
            .map(|item| ProviderFetchOutcome {
                provider_id: item.provider_id.clone(),
                ok: item.ok,
                slots: item.slots.clone(),
                error: item.error.clone(),
            })
            .collect();

        let now = DateTime::parse_from_rfc3339(&case.generated_at)
            .expect("valid generatedAt")
            .with_timezone(&Utc);

        let summary_focus = case.summary_focus.as_ref().map(|sf| SummaryFocusOptions {
            mode: sf.mode,
            reference_time: Some(
                DateTime::parse_from_rfc3339(&sf.reference_time)
                    .expect("valid referenceTime")
                    .with_timezone(&Utc),
            ),
            ..SummaryFocusOptions::default()
        });

        let opts = SynthesisEngineOptions {
            primary_provider_id: case.primary_provider_id.clone(),
            ..SynthesisEngineOptions::default()
        };

        let result = synthesize_forecast(
            &SynthesizeInput {
                location: &case.location,
                outcomes: &outcomes,
                provider_configs: &[],
                generated_at: Some(&case.generated_at),
                now,
                window: None,
                summary_focus,
            },
            &opts,
        )
        .unwrap_or_else(|err| panic!("Synthesis failed for case {}: {err}", case.id));

        let exp = &case.expected.summary;
        assert_eq!(result.summary.headline, exp.headline, "case {}", case.id);
        assert_eq!(
            result.summary.location_label, exp.location_label,
            "case {}",
            case.id
        );
        assert_eq!(result.summary.temp_min_c, exp.temp_min_c, "case {}", case.id);
        assert_eq!(result.summary.temp_max_c, exp.temp_max_c, "case {}", case.id);
        assert_eq!(
            result.summary.max_rain_probability, exp.max_rain_probability,
            "case {}",
            case.id
        );
        assert_eq!(
            result.summary.primary_condition, exp.primary_condition,
            "case {}",
            case.id
        );
        assert_eq!(
            result.summary.umbrella_recommended, exp.umbrella_recommended,
            "case {}",
            case.id
        );
        assert_eq!(result.summary.confidence, exp.confidence, "case {}", case.id);
        assert_eq!(
            result.summary.has_divergence, exp.has_divergence,
            "case {}",
            case.id
        );
        assert_eq!(
            result.summary.advisories, exp.advisories,
            "case {}",
            case.id
        );

        if let Some(exp_focus) = &exp.focus {
            let actual_focus = result
                .summary
                .focus
                .as_ref()
                .unwrap_or_else(|| panic!("Missing focus in case {}", case.id));
            assert_eq!(actual_focus.mode, exp_focus.mode, "case {}", case.id);
            assert_eq!(
                actual_focus.target_day, exp_focus.target_day,
                "case {}",
                case.id
            );
            assert_eq!(actual_focus.label, exp_focus.label, "case {}", case.id);
            assert_eq!(
                actual_focus.excluded_overnight, exp_focus.excluded_overnight,
                "case {}",
                case.id
            );
            assert_eq!(
                actual_focus.segment_count, exp_focus.segment_count,
                "case {}",
                case.id
            );
        }

        assert_eq!(
            result.segments.len(),
            case.expected.segments.len(),
            "segment count mismatch in case {}",
            case.id
        );

        for (i, (actual_seg, exp_seg)) in result
            .segments
            .iter()
            .zip(case.expected.segments.iter())
            .enumerate()
        {
            assert_eq!(
                actual_seg.start_time, exp_seg.start_time,
                "case {} seg {i}",
                case.id
            );
            assert_eq!(
                actual_seg.end_time, exp_seg.end_time,
                "case {} seg {i}",
                case.id
            );
            assert_eq!(
                actual_seg.temperature.min_c, exp_seg.temp_min_c,
                "case {} seg {i}",
                case.id
            );
            assert_eq!(
                actual_seg.temperature.max_c, exp_seg.temp_max_c,
                "case {} seg {i}",
                case.id
            );
            assert_eq!(
                actual_seg.precipitation.probability, exp_seg.rain_probability,
                "case {} seg {i}",
                case.id
            );
            if let Some(exp_spread) = exp_seg.probability_spread {
                assert_eq!(
                    actual_seg.precipitation.probability_spread,
                    Some(exp_spread),
                    "case {} seg {i}",
                    case.id
                );
            }
            assert_eq!(
                actual_seg.condition, exp_seg.condition,
                "case {} seg {i}",
                case.id
            );
            assert_eq!(
                actual_seg.weather_text, exp_seg.weather_text,
                "case {} seg {i}",
                case.id
            );
            assert_eq!(
                actual_seg.confidence, exp_seg.confidence,
                "case {} seg {i}",
                case.id
            );
        }
    }
}
