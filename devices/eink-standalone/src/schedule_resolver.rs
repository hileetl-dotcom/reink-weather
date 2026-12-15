use std::cmp::Ordering;
use std::collections::{BTreeSet, HashMap, HashSet};

use crate::config::{ScheduleEventSnapshot, ScheduleSyncSnapshot, StandaloneLocationConfig};
use crate::model::SegmentSourceType;
use crate::time_utils::{TAIPEI_OFFSET_SECONDS, format_epoch_ms_with_offset, parse_rfc3339_ms};

/// Battery guardrail (ADR-013 §4.1): cap unique locations fetched per display cycle
/// (including the effective default location) to prevent fragmented itineraries from
/// draining battery or extending Wi-Fi wake time.
pub const MAX_UNIQUE_LOCATIONS_PER_CYCLE: usize = 4;

#[derive(Debug, Clone, PartialEq)]
pub struct ResolvedScheduleSegment {
    pub location: StandaloneLocationConfig,
    pub source_type: SegmentSourceType,
    pub matched_event_id: Option<String>,
    pub matched_event_title: Option<String>,
    pub start_ms: i64,
    pub end_ms: i64,
    pub start_time: String,
    pub end_time: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ScheduleResolutionOutput {
    pub effective_default: StandaloneLocationConfig,
    pub resolved_by: String,
    pub segments: Vec<ResolvedScheduleSegment>,
    pub unique_locations: Vec<StandaloneLocationConfig>,
    pub capped_event_count: usize,
    pub skipped_invalid_event_count: usize,
}

struct ActiveScheduleEvent<'a> {
    event: &'a ScheduleEventSnapshot,
    clipped_start_ms: i64,
    clipped_end_ms: i64,
    original_start_ms: i64,
    original_duration_ms: i64,
    updated_at_ms: i64,
}

/// Overlap precedence matching `packages/core/src/schedule/schedule-location-resolver.ts`:
/// 1. Shorter original duration wins (`original_duration_ms` ascending)
/// 2. Newer `updatedAt` wins (`updated_at_ms` descending; missing => 0)
/// 3. Later original start time wins (`original_start_ms` descending)
/// 4. Lexicographically smaller `event.id` wins (deterministic tie-breaker)
fn compare_event_precedence(a: &ActiveScheduleEvent<'_>, b: &ActiveScheduleEvent<'_>) -> Ordering {
    a.original_duration_ms
        .cmp(&b.original_duration_ms)
        .then_with(|| b.updated_at_ms.cmp(&a.updated_at_ms))
        .then_with(|| b.original_start_ms.cmp(&a.original_start_ms))
        .then_with(|| a.event.id.cmp(&b.event.id))
}

fn can_merge_segments(prev: &ResolvedScheduleSegment, next: &ResolvedScheduleSegment) -> bool {
    prev.source_type == next.source_type
        && prev.location.id == next.location.id
        && prev.matched_event_id == next.matched_event_id
        && prev.matched_event_title == next.matched_event_title
        && prev.end_ms == next.start_ms
}

fn merge_adjacent_segments(segments: Vec<ResolvedScheduleSegment>) -> Vec<ResolvedScheduleSegment> {
    let mut merged: Vec<ResolvedScheduleSegment> = Vec::with_capacity(segments.len());
    for seg in segments {
        if let Some(prev) = merged.last_mut() {
            if can_merge_segments(prev, &seg) {
                prev.end_ms = seg.end_ms;
                prev.end_time = seg.end_time;
                continue;
            }
        }
        merged.push(seg);
    }
    merged
}

fn compute_resolved_by(segments: &[ResolvedScheduleSegment]) -> String {
    let has_schedule = segments
        .iter()
        .any(|seg| seg.source_type == SegmentSourceType::Schedule);
    let has_default = segments
        .iter()
        .any(|seg| seg.source_type == SegmentSourceType::Default);

    if has_schedule && has_default {
        "mixed".to_string()
    } else if has_schedule {
        "schedule".to_string()
    } else {
        "default".to_string()
    }
}

fn collect_unique_locations(segments: &[ResolvedScheduleSegment]) -> Vec<StandaloneLocationConfig> {
    let mut seen = HashSet::new();
    let mut unique = Vec::new();
    for seg in segments {
        if seen.insert(seg.location.id.clone()) {
            unique.push(seg.location.clone());
        }
    }
    unique
}

/// Offline 3-tier location & schedule segment resolver (ADR-013 §4.1):
/// 1. Overlapping valid events in `schedule.json` (`Schedule`)
/// 2. `schedule.json` `overrideLocation` when present and valid (`Default`)
/// 3. Fallback `config.json` static `location` (`Default`)
///
/// Also enforces the per-cycle unique-location battery guardrail (`max_unique_locations`).
pub fn resolve_schedule_segments(
    config_location: &StandaloneLocationConfig,
    snapshot: Option<&ScheduleSyncSnapshot>,
    window_start_ms: i64,
    window_end_ms: i64,
    max_unique_locations: usize,
) -> ScheduleResolutionOutput {
    resolve_schedule_segments_with_labels(
        config_location,
        snapshot,
        window_start_ms,
        window_end_ms,
        None,
        None,
        max_unique_locations,
    )
}

pub fn resolve_schedule_segments_with_labels(
    config_location: &StandaloneLocationConfig,
    snapshot: Option<&ScheduleSyncSnapshot>,
    window_start_ms: i64,
    window_end_ms: i64,
    window_start_label: Option<&str>,
    window_end_label: Option<&str>,
    max_unique_locations: usize,
) -> ScheduleResolutionOutput {
    let effective_default = snapshot
        .and_then(|s| s.override_location.as_ref())
        .filter(|loc| loc.is_valid())
        .unwrap_or(config_location)
        .clone();

    let start_label = window_start_label
        .map(str::to_string)
        .unwrap_or_else(|| format_epoch_ms_with_offset(window_start_ms, TAIPEI_OFFSET_SECONDS));
    let end_label = window_end_label
        .map(str::to_string)
        .unwrap_or_else(|| format_epoch_ms_with_offset(window_end_ms, TAIPEI_OFFSET_SECONDS));

    if window_start_ms >= window_end_ms {
        let fallback = ResolvedScheduleSegment {
            location: effective_default.clone(),
            source_type: SegmentSourceType::Default,
            matched_event_id: None,
            matched_event_title: None,
            start_ms: window_start_ms,
            end_ms: window_end_ms,
            start_time: start_label,
            end_time: end_label,
        };
        return ScheduleResolutionOutput {
            effective_default: effective_default.clone(),
            resolved_by: "default".to_string(),
            segments: vec![fallback],
            unique_locations: vec![effective_default],
            capped_event_count: 0,
            skipped_invalid_event_count: 0,
        };
    }

    let mut timestamp_labels: HashMap<i64, String> = HashMap::new();
    timestamp_labels.insert(window_start_ms, start_label);
    timestamp_labels.insert(window_end_ms, end_label);

    let mut boundaries = BTreeSet::new();
    boundaries.insert(window_start_ms);
    boundaries.insert(window_end_ms);

    let mut active_events: Vec<ActiveScheduleEvent<'_>> = Vec::new();
    let mut skipped_invalid_event_count = 0usize;

    if let Some(snap) = snapshot {
        for event in &snap.events {
            let Ok(event_start_ms) = parse_rfc3339_ms(&event.start_time) else {
                skipped_invalid_event_count += 1;
                continue;
            };
            let Ok(event_end_ms) = parse_rfc3339_ms(&event.end_time) else {
                skipped_invalid_event_count += 1;
                continue;
            };
            if event_start_ms >= event_end_ms || !event.location.is_valid() {
                skipped_invalid_event_count += 1;
                continue;
            }

            // Outside query window -> silently ignore
            if event_end_ms <= window_start_ms || event_start_ms >= window_end_ms {
                continue;
            }

            let clipped_start_ms = event_start_ms.max(window_start_ms);
            let clipped_end_ms = event_end_ms.min(window_end_ms);

            if clipped_start_ms == event_start_ms {
                timestamp_labels
                    .entry(clipped_start_ms)
                    .or_insert_with(|| event.start_time.clone());
            }
            if clipped_end_ms == event_end_ms {
                timestamp_labels
                    .entry(clipped_end_ms)
                    .or_insert_with(|| event.end_time.clone());
            }

            boundaries.insert(clipped_start_ms);
            boundaries.insert(clipped_end_ms);

            let updated_at_ms = event
                .updated_at
                .as_deref()
                .and_then(|raw| parse_rfc3339_ms(raw).ok())
                .unwrap_or(0);

            active_events.push(ActiveScheduleEvent {
                event,
                clipped_start_ms,
                clipped_end_ms,
                original_start_ms: event_start_ms,
                original_duration_ms: event_end_ms - event_start_ms,
                updated_at_ms,
            });
        }
    }

    let boundaries: Vec<i64> = boundaries.into_iter().collect();
    let mut raw_segments: Vec<ResolvedScheduleSegment> = Vec::new();

    for pair in boundaries.windows(2) {
        let seg_start_ms = pair[0];
        let seg_end_ms = pair[1];
        if seg_start_ms >= seg_end_ms {
            continue;
        }

        let mut covering: Vec<&ActiveScheduleEvent<'_>> = active_events
            .iter()
            .filter(|entry| {
                entry.clipped_start_ms <= seg_start_ms && entry.clipped_end_ms >= seg_end_ms
            })
            .collect();

        let seg_start_time = timestamp_labels
            .get(&seg_start_ms)
            .cloned()
            .unwrap_or_else(|| format_epoch_ms_with_offset(seg_start_ms, TAIPEI_OFFSET_SECONDS));
        let seg_end_time = timestamp_labels
            .get(&seg_end_ms)
            .cloned()
            .unwrap_or_else(|| format_epoch_ms_with_offset(seg_end_ms, TAIPEI_OFFSET_SECONDS));

        let next_segment = if covering.is_empty() {
            ResolvedScheduleSegment {
                location: effective_default.clone(),
                source_type: SegmentSourceType::Default,
                matched_event_id: None,
                matched_event_title: None,
                start_ms: seg_start_ms,
                end_ms: seg_end_ms,
                start_time: seg_start_time,
                end_time: seg_end_time,
            }
        } else {
            covering.sort_by(|a, b| compare_event_precedence(a, b));
            let winner = covering[0];
            ResolvedScheduleSegment {
                location: winner.event.location.clone(),
                source_type: SegmentSourceType::Schedule,
                matched_event_id: Some(winner.event.id.clone()),
                matched_event_title: Some(winner.event.title.clone()),
                start_ms: seg_start_ms,
                end_ms: seg_end_ms,
                start_time: seg_start_time,
                end_time: seg_end_time,
            }
        };

        raw_segments.push(next_segment);
    }

    let mut segments = merge_adjacent_segments(raw_segments);

    // Enforce battery guardrail: max unique locations per cycle (including effective_default)
    let cap = max_unique_locations.max(1);
    let initial_unique_ids: HashSet<&str> =
        segments.iter().map(|s| s.location.id.as_str()).collect();
    let mut capped_event_count = 0usize;

    if initial_unique_ids.len() > cap {
        // Because excess schedule segments downgrade to `effective_default`, reserve
        // `effective_default.id` first so the final set of unique locations never exceeds `cap`.
        let mut allowed_ids: HashSet<String> = HashSet::new();
        allowed_ids.insert(effective_default.id.clone());

        for seg in &mut segments {
            if allowed_ids.contains(&seg.location.id) {
                continue;
            }
            if allowed_ids.len() < cap {
                allowed_ids.insert(seg.location.id.clone());
            } else {
                seg.location = effective_default.clone();
                seg.source_type = SegmentSourceType::Default;
                seg.matched_event_id = None;
                seg.matched_event_title = None;
                capped_event_count += 1;
            }
        }

        segments = merge_adjacent_segments(segments);
    }

    let resolved_by = compute_resolved_by(&segments);
    let unique_locations = collect_unique_locations(&segments);

    ScheduleResolutionOutput {
        effective_default,
        resolved_by,
        segments,
        unique_locations,
        capped_event_count,
        skipped_invalid_event_count,
    }
}
