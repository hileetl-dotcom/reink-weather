use std::collections::{BTreeSet, HashMap};

use crate::model::{
    ConfidenceLevel, LocationRef, NormalizedForecastSlot, PrecipitationInfo, ProviderFetchOutcome,
    ProviderWeightConfig, SegmentSourceType, SynthesizedForecastSegment,
    SynthesizedForecastSourceDetail, SynthesizedPrecipitation, SynthesizedTemperature,
    TemperatureRange, WeatherCondition,
};
use crate::time_utils::{
    TAIPEI_OFFSET_SECONDS, format_epoch_ms_with_offset, parse_rfc3339_ms, round_1, round_2,
};

pub const DEFAULT_PRIMARY_PROVIDER_ID: &str = "cwa";

#[derive(Debug, Clone, Copy)]
pub struct ConfidenceThresholds {
    pub medium_temp_spread_c: f64,
    pub low_temp_spread_c: f64,
    pub medium_probability_spread: i32,
    pub low_probability_spread: i32,
    pub conflict_dry_max_pop: i32,
    pub conflict_wet_min_pop: i32,
    pub same_side_wet_min_pop: i32,
    pub medium_probability_min_wet_pop: i32,
    pub effective_rain_min_mm: f64,
}

impl Default for ConfidenceThresholds {
    fn default() -> Self {
        Self {
            medium_temp_spread_c: 3.0,
            low_temp_spread_c: 5.0,
            medium_probability_spread: 25,
            low_probability_spread: 40,
            conflict_dry_max_pop: 30,
            conflict_wet_min_pop: 60,
            same_side_wet_min_pop: 50,
            medium_probability_min_wet_pop: 40,
            effective_rain_min_mm: 0.3,
        }
    }
}

pub struct WeightedSlot<'a> {
    pub slot: &'a NormalizedForecastSlot,
    pub weight: f64,
}

pub fn normalize_primary_provider_id(raw: Option<&str>) -> Option<String> {
    let s = raw?;
    let trimmed = s.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("none") {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn clamp_pop(value: f64) -> i32 {
    value.round().clamp(0.0, 100.0) as i32
}

fn weighted_average(values: &[f64], weights: &[f64]) -> f64 {
    let mut sum = 0.0;
    let mut total_weight = 0.0;
    for (v, w) in values.iter().zip(weights.iter()) {
        sum += v * w;
        total_weight += w;
    }
    if total_weight > 0.0 {
        sum / total_weight
    } else {
        0.0
    }
}

pub fn get_effective_rain_probability(
    precip: &PrecipitationInfo,
    effective_rain_min_mm: f64,
) -> Option<i32> {
    if precip.probability_available == Some(false) {
        return None;
    }
    if let Some(mm) = precip.amount_mm {
        if mm < effective_rain_min_mm {
            return Some(0);
        }
    }
    Some(clamp_pop(precip.probability))
}

pub fn compute_comparable_rain_probabilities(
    entries: &[WeightedSlot<'_>],
    effective_rain_min_mm: f64,
) -> Vec<i32> {
    let native_entries: Vec<&WeightedSlot<'_>> = entries
        .iter()
        .filter(|entry| entry.slot.precipitation.probability_available != Some(false))
        .collect();
    if native_entries.is_empty() {
        return Vec::new();
    }

    let mut verified_pops = Vec::new();
    for entry in &native_entries {
        let p = &entry.slot.precipitation;
        if p.amount_mm.is_none_or(|mm| mm >= effective_rain_min_mm) {
            verified_pops.push(clamp_pop(p.probability));
        }
    }

    let unverified_ceiling = verified_pops.iter().copied().max().unwrap_or(0);

    native_entries
        .into_iter()
        .map(|entry| {
            let raw_pop = clamp_pop(entry.slot.precipitation.probability);
            if let Some(mm) = entry.slot.precipitation.amount_mm {
                if mm < effective_rain_min_mm {
                    return raw_pop.min(unverified_ceiling);
                }
            }
            raw_pop
        })
        .collect()
}

fn select_representative_condition(entries: &[WeightedSlot<'_>]) -> (WeatherCondition, String) {
    if entries.is_empty() {
        return (
            WeatherCondition::Unknown,
            WeatherCondition::Unknown.label_zh().to_string(),
        );
    }

    if entries.len() == 1 {
        let only = entries[0].slot;
        let text = if only.weather_text.trim().is_empty() {
            only.weather_code.label_zh().to_string()
        } else {
            only.weather_text.trim().to_string()
        };
        return (only.weather_code, text);
    }

    let known: Vec<&WeightedSlot<'_>> = entries
        .iter()
        .filter(|e| e.slot.weather_code != WeatherCondition::Unknown)
        .collect();
    if known.is_empty() {
        let first = entries[0].slot;
        let text = if first.weather_text.trim().is_empty() {
            WeatherCondition::Unknown.label_zh().to_string()
        } else {
            first.weather_text.trim().to_string()
        };
        return (WeatherCondition::Unknown, text);
    }

    let selected = if known
        .iter()
        .any(|e| e.slot.weather_code == WeatherCondition::Thunderstorm)
    {
        WeatherCondition::Thunderstorm
    } else if known
        .iter()
        .any(|e| e.slot.weather_code == WeatherCondition::HeavyRain)
    {
        WeatherCondition::HeavyRain
    } else {
        let mut weights_by_cond: HashMap<WeatherCondition, f64> = HashMap::new();
        for entry in &known {
            *weights_by_cond.entry(entry.slot.weather_code).or_insert(0.0) += entry.weight;
        }
        let mut best_cond = known[0].slot.weather_code;
        let mut best_weight = -1.0_f64;
        for (cond, w) in weights_by_cond {
            if w > best_weight || (w == best_weight && cond.severity() > best_cond.severity()) {
                best_cond = cond;
                best_weight = w;
            }
        }
        best_cond
    };

    let mut best_text_entry: Option<&WeightedSlot<'_>> = None;
    for entry in &known {
        if entry.slot.weather_code != selected {
            continue;
        }
        if best_text_entry.is_none_or(|cur| entry.weight > cur.weight) {
            best_text_entry = Some(entry);
        }
    }

    let text = best_text_entry
        .map(|e| e.slot.weather_text.trim())
        .filter(|t| !t.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| selected.label_zh().to_string());

    (selected, text)
}

pub fn evaluate_segment_confidence(
    entries: &[WeightedSlot<'_>],
    temp_divergence_c: f64,
    thresholds: &ConfidenceThresholds,
) -> ConfidenceLevel {
    if entries.len() <= 1 {
        return ConfidenceLevel::Medium;
    }

    let effective_pops =
        compute_comparable_rain_probabilities(entries, thresholds.effective_rain_min_mm);

    let mut effective_pop_spread = 0;
    let mut max_effective_pop = 0;
    let mut is_same_side_pop_consensus = true;
    let mut has_cross_decision_line_conflict = false;

    if effective_pops.len() >= 2 {
        let min_eff = effective_pops.iter().copied().min().unwrap_or(0);
        let max_eff = effective_pops.iter().copied().max().unwrap_or(0);
        effective_pop_spread = max_eff - min_eff;
        max_effective_pop = max_eff;

        let all_dry_side = effective_pops
            .iter()
            .all(|&pop| pop < thresholds.conflict_dry_max_pop);
        let all_wet_side = effective_pops
            .iter()
            .all(|&pop| pop >= thresholds.same_side_wet_min_pop);
        is_same_side_pop_consensus = all_dry_side || all_wet_side;

        has_cross_decision_line_conflict =
            min_eff < thresholds.conflict_dry_max_pop && max_eff >= thresholds.conflict_wet_min_pop;
    }

    let has_clear_like = entries.iter().any(|e| e.slot.weather_code.is_clear_like());
    let has_severe_wet = entries.iter().any(|e| e.slot.weather_code.is_severe_wet());
    let has_severe_condition_conflict = has_clear_like && has_severe_wet;

    if temp_divergence_c >= thresholds.low_temp_spread_c
        || (!is_same_side_pop_consensus && effective_pop_spread >= thresholds.low_probability_spread)
        || has_cross_decision_line_conflict
        || has_severe_condition_conflict
    {
        return ConfidenceLevel::Low;
    }

    if temp_divergence_c >= thresholds.medium_temp_spread_c
        || (!is_same_side_pop_consensus
            && effective_pop_spread >= thresholds.medium_probability_spread
            && max_effective_pop >= thresholds.medium_probability_min_wet_pop)
    {
        return ConfidenceLevel::Medium;
    }

    ConfidenceLevel::High
}

pub fn fuse_weighted_slots(
    raw_entries: &[WeightedSlot<'_>],
    location: &LocationRef,
    source_type: SegmentSourceType,
    matched_event_title: Option<&str>,
    start_time: String,
    end_time: String,
    primary_provider_id: Option<&str>,
    thresholds: &ConfidenceThresholds,
) -> Result<SynthesizedForecastSegment, String> {
    if raw_entries.is_empty() {
        return Err("Cannot fuse an empty slot list".to_string());
    }

    let effective_entries: Vec<WeightedSlot<'_>> = {
        let positive: Vec<WeightedSlot<'_>> = raw_entries
            .iter()
            .filter(|e| e.weight > 0.0)
            .map(|e| WeightedSlot {
                slot: e.slot,
                weight: e.weight,
            })
            .collect();
        if positive.is_empty() {
            raw_entries
                .iter()
                .map(|e| WeightedSlot {
                    slot: e.slot,
                    weight: 1.0,
                })
                .collect()
        } else {
            positive
        }
    };

    let anchor_id = normalize_primary_provider_id(primary_provider_id);
    let anchor_entry = anchor_id
        .as_deref()
        .and_then(|aid| effective_entries.iter().find(|e| e.slot.provider == aid));

    let sources: Vec<String> = effective_entries
        .iter()
        .map(|e| e.slot.provider.clone())
        .collect();
    let weights: Vec<f64> = effective_entries.iter().map(|e| e.weight).collect();
    let min_cs: Vec<f64> = effective_entries
        .iter()
        .map(|e| e.slot.temperature.min_c)
        .collect();
    let max_cs: Vec<f64> = effective_entries
        .iter()
        .map(|e| e.slot.temperature.max_c)
        .collect();

    let (min_c, max_c, apparent_c, probability, condition, weather_text) =
        if let Some(anchor) = anchor_entry {
            let min_c = round_1(anchor.slot.temperature.min_c);
            let max_c = round_1(anchor.slot.temperature.max_c);
            let apparent_c = anchor.slot.temperature.apparent_c.map(round_1);
            let probability = clamp_pop(anchor.slot.precipitation.probability);
            let condition = anchor.slot.weather_code;
            let text = if anchor.slot.weather_text.trim().is_empty() {
                condition.label_zh().to_string()
            } else {
                anchor.slot.weather_text.trim().to_string()
            };
            (min_c, max_c, apparent_c, probability, condition, text)
        } else {
            let min_c = round_1(weighted_average(&min_cs, &weights));
            let max_c = round_1(weighted_average(&max_cs, &weights));

            let native_pop_entries: Vec<&WeightedSlot<'_>> = effective_entries
                .iter()
                .filter(|e| e.slot.precipitation.probability_available != Some(false))
                .collect();
            let pop_vals: Vec<f64> = if native_pop_entries.is_empty() {
                effective_entries
                    .iter()
                    .map(|e| e.slot.precipitation.probability)
                    .collect()
            } else {
                native_pop_entries
                    .iter()
                    .map(|e| e.slot.precipitation.probability)
                    .collect()
            };
            let pop_weights: Vec<f64> = if native_pop_entries.is_empty() {
                weights.clone()
            } else {
                native_pop_entries.iter().map(|e| e.weight).collect()
            };
            let probability = clamp_pop(weighted_average(&pop_vals, &pop_weights));

            let app_vals: Vec<f64> = effective_entries
                .iter()
                .filter_map(|e| e.slot.temperature.apparent_c)
                .collect();
            let app_weights: Vec<f64> = effective_entries
                .iter()
                .filter(|e| e.slot.temperature.apparent_c.is_some())
                .map(|e| e.weight)
                .collect();
            let apparent_c = if app_vals.is_empty() {
                None
            } else {
                Some(round_1(weighted_average(&app_vals, &app_weights)))
            };

            let (condition, text) = select_representative_condition(&effective_entries);
            (min_c, max_c, apparent_c, probability, condition, text)
        };

    let min_of_mins = min_cs.iter().copied().fold(f64::INFINITY, f64::min);
    let max_of_mins = min_cs.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let min_of_maxs = max_cs.iter().copied().fold(f64::INFINITY, f64::min);
    let max_of_maxs = max_cs.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let temp_divergence_c = round_1((max_of_mins - min_of_mins).max(max_of_maxs - min_of_maxs));

    let effective_pops = compute_comparable_rain_probabilities(
        &effective_entries,
        thresholds.effective_rain_min_mm,
    );
    let min_eff_prob = effective_pops.iter().copied().min().unwrap_or(probability);
    let max_eff_prob = effective_pops.iter().copied().max().unwrap_or(probability);
    let effective_prob_divergence = max_eff_prob - min_eff_prob;

    let is_multi_source = effective_entries.len() > 1;
    let spread_min_max_c = if is_multi_source && temp_divergence_c > 0.0 {
        Some([round_1(min_of_mins), round_1(max_of_maxs)])
    } else {
        None
    };

    let probability_spread = if effective_pops.len() >= 2 && effective_prob_divergence > 0 {
        Some([min_eff_prob.clamp(0, 100), max_eff_prob.clamp(0, 100)])
    } else {
        None
    };

    let confidence = evaluate_segment_confidence(&effective_entries, temp_divergence_c, thresholds);

    let source_details: Vec<SynthesizedForecastSourceDetail> = effective_entries
        .iter()
        .map(|entry| {
            let s = entry.slot;
            let text = if s.weather_text.trim().is_empty() {
                s.weather_code.label_zh().to_string()
            } else {
                s.weather_text.trim().to_string()
            };
            SynthesizedForecastSourceDetail {
                provider: s.provider.clone(),
                temperature: TemperatureRange {
                    min_c: round_1(s.temperature.min_c),
                    max_c: round_1(s.temperature.max_c),
                    apparent_c: s.temperature.apparent_c.map(round_1),
                },
                precipitation: PrecipitationInfo {
                    probability: clamp_pop(s.precipitation.probability) as f64,
                    amount_mm: s.precipitation.amount_mm.map(round_2),
                    probability_available: if s.precipitation.probability_available == Some(false) {
                        Some(false)
                    } else {
                        None
                    },
                },
                condition: s.weather_code,
                weather_text: text,
            }
        })
        .collect();

    Ok(SynthesizedForecastSegment {
        location: location.clone(),
        source_type,
        matched_event_title: matched_event_title
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        start_time,
        end_time,
        sources,
        source_details,
        temperature: SynthesizedTemperature {
            min_c,
            max_c,
            apparent_c,
            spread_min_max_c,
        },
        precipitation: SynthesizedPrecipitation {
            probability,
            probability_spread,
        },
        condition,
        weather_text,
        confidence,
    })
}

struct ParsedSlotEntry<'a> {
    slot: &'a NormalizedForecastSlot,
    provider_id: String,
    weight: f64,
    start_ms: i64,
    end_ms: i64,
    original_duration_ms: i64,
    fetched_at_ms: i64,
}

pub fn align_and_fuse_outcomes(
    location: &LocationRef,
    outcomes: &[ProviderFetchOutcome],
    source_type: SegmentSourceType,
    matched_event_title: Option<&str>,
    window: Option<(i64, i64)>,
    provider_configs: &[ProviderWeightConfig],
    primary_provider_id: Option<&str>,
    thresholds: &ConfidenceThresholds,
) -> Result<Vec<SynthesizedForecastSegment>, String> {
    let config_map: HashMap<&str, &ProviderWeightConfig> = provider_configs
        .iter()
        .map(|c| (c.provider_id.as_str(), c))
        .collect();

    let mut timestamp_labels: HashMap<i64, String> = HashMap::new();
    let mut parsed_entries: Vec<ParsedSlotEntry<'_>> = Vec::new();
    let mut provider_order: Vec<String> = Vec::new();

    for outcome in outcomes {
        if !outcome.ok {
            continue;
        }
        if let Some(cfg) = config_map.get(outcome.provider_id.as_str()) {
            if !cfg.enabled {
                continue;
            }
        }
        let weight = config_map
            .get(outcome.provider_id.as_str())
            .map(|c| c.weight)
            .unwrap_or(1.0);

        for slot in &outcome.slots {
            let raw_start_ms = parse_rfc3339_ms(&slot.start_time)?;
            let raw_end_ms = parse_rfc3339_ms(&slot.end_time)?;
            if raw_start_ms >= raw_end_ms {
                return Err(format!(
                    "Slot startTime \"{}\" must be earlier than endTime \"{}\"",
                    slot.start_time, slot.end_time
                ));
            }

            let (clipped_start, clipped_end) = if let Some((ws, we)) = window {
                (raw_start_ms.max(ws), raw_end_ms.min(we))
            } else {
                (raw_start_ms, raw_end_ms)
            };
            if clipped_start >= clipped_end {
                continue;
            }

            timestamp_labels
                .entry(raw_start_ms)
                .or_insert_with(|| slot.start_time.clone());
            timestamp_labels
                .entry(raw_end_ms)
                .or_insert_with(|| slot.end_time.clone());

            let provider_id = if slot.provider.is_empty() {
                outcome.provider_id.clone()
            } else {
                slot.provider.clone()
            };
            if !provider_order.contains(&provider_id) {
                provider_order.push(provider_id.clone());
            }

            let fetched_at_ms = parse_rfc3339_ms(&slot.fetched_at).unwrap_or(0);
            parsed_entries.push(ParsedSlotEntry {
                slot,
                provider_id,
                weight,
                start_ms: clipped_start,
                end_ms: clipped_end,
                original_duration_ms: raw_end_ms - raw_start_ms,
                fetched_at_ms,
            });
        }
    }

    if parsed_entries.is_empty() {
        return Ok(Vec::new());
    }

    let mut boundaries = BTreeSet::new();
    for entry in &parsed_entries {
        boundaries.insert(entry.start_ms);
        boundaries.insert(entry.end_ms);
    }
    let boundaries: Vec<i64> = boundaries.into_iter().collect();

    let mut segments = Vec::new();
    for pair in boundaries.windows(2) {
        let interval_start = pair[0];
        let interval_end = pair[1];
        if interval_start >= interval_end {
            continue;
        }

        let mut by_provider: HashMap<&str, &ParsedSlotEntry<'_>> = HashMap::new();
        for entry in &parsed_entries {
            if entry.start_ms <= interval_start && entry.end_ms >= interval_end {
                let replace = match by_provider.get(entry.provider_id.as_str()) {
                    None => true,
                    Some(existing) => {
                        entry.original_duration_ms < existing.original_duration_ms
                            || (entry.original_duration_ms == existing.original_duration_ms
                                && entry.fetched_at_ms > existing.fetched_at_ms)
                    }
                };
                if replace {
                    by_provider.insert(entry.provider_id.as_str(), entry);
                }
            }
        }

        if by_provider.is_empty() {
            continue;
        }

        // Preserve insertion order of providers (matches JS Map iteration order)
        let mut weighted_slots = Vec::new();
        for pid in &provider_order {
            if let Some(entry) = by_provider.get(pid.as_str()) {
                weighted_slots.push(WeightedSlot {
                    slot: entry.slot,
                    weight: entry.weight,
                });
            }
        }

        let start_time = timestamp_labels
            .get(&interval_start)
            .cloned()
            .unwrap_or_else(|| format_epoch_ms_with_offset(interval_start, TAIPEI_OFFSET_SECONDS));
        let end_time = timestamp_labels
            .get(&interval_end)
            .cloned()
            .unwrap_or_else(|| format_epoch_ms_with_offset(interval_end, TAIPEI_OFFSET_SECONDS));

        segments.push(fuse_weighted_slots(
            &weighted_slots,
            location,
            source_type,
            matched_event_title,
            start_time,
            end_time,
            primary_provider_id,
            thresholds,
        )?);
    }

    Ok(segments)
}

pub fn select_primary_condition(segments: &[SynthesizedForecastSegment]) -> WeatherCondition {
    if segments.is_empty() {
        return WeatherCondition::Unknown;
    }

    let mut highest_wet: Option<WeatherCondition> = None;
    for seg in segments {
        if seg.condition.is_wet() {
            if highest_wet.is_none_or(|cur| seg.condition.severity() > cur.severity()) {
                highest_wet = Some(seg.condition);
            }
        }
    }
    if let Some(wet) = highest_wet {
        return wet;
    }

    let mut duration_by_cond: HashMap<WeatherCondition, i64> = HashMap::new();
    for seg in segments {
        if seg.condition == WeatherCondition::Unknown {
            continue;
        }
        let duration = match (
            parse_rfc3339_ms(&seg.start_time),
            parse_rfc3339_ms(&seg.end_time),
        ) {
            (Ok(s), Ok(e)) if e > s => e - s,
            _ => 1,
        };
        *duration_by_cond.entry(seg.condition).or_insert(0) += duration;
    }

    if duration_by_cond.is_empty() {
        return WeatherCondition::Unknown;
    }

    let mut best_cond = WeatherCondition::Unknown;
    let mut best_duration = -1_i64;
    for (cond, dur) in duration_by_cond {
        if dur > best_duration || (dur == best_duration && cond.severity() > best_cond.severity()) {
            best_cond = cond;
            best_duration = dur;
        }
    }
    best_cond
}
