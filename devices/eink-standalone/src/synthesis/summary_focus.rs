use chrono::{DateTime, TimeZone, Timelike, Utc};

use crate::model::{
    SegmentSourceType, SummaryFocusDay, SummaryMode, SynthesizedForecastSegment,
    SynthesizedForecastSummaryFocus,
};
use crate::time_utils::{
    TAIPEI_OFFSET_SECONDS, format_epoch_ms_with_offset, parse_rfc3339_ms, taipei_offset,
};

pub const DEFAULT_TOMORROW_SWITCH_HOUR: u8 = 21;
pub const DEFAULT_OVERNIGHT_END_HOUR: u8 = 6;

const HOUR_MS: i64 = 3600 * 1000;
const DAY_MS: i64 = 24 * HOUR_MS;

#[derive(Debug, Clone, Copy)]
pub struct SummaryFocusOptions {
    pub mode: SummaryMode,
    pub reference_time: Option<DateTime<Utc>>,
    pub switch_to_tomorrow_hour: u8,
    pub overnight_end_hour: u8,
}

impl Default for SummaryFocusOptions {
    fn default() -> Self {
        Self {
            mode: SummaryMode::SmartDay,
            reference_time: None,
            switch_to_tomorrow_hour: DEFAULT_TOMORROW_SWITCH_HOUR,
            overnight_end_hour: DEFAULT_OVERNIGHT_END_HOUR,
        }
    }
}

struct SmartDayFocusWindow {
    target_day: SummaryFocusDay,
    label: &'static str,
    day_start_ms: i64,
    overnight_end_ms: i64,
    active_start_ms: i64,
    day_end_ms: i64,
}

pub fn compute_smart_day_end_ms(
    reference_time: DateTime<Utc>,
    switch_to_tomorrow_hour: u8,
    overnight_end_hour: u8,
) -> i64 {
    compute_smart_day_focus_window(reference_time, switch_to_tomorrow_hour, overnight_end_hour)
        .day_end_ms
}

fn compute_smart_day_focus_window(
    reference_time: DateTime<Utc>,
    switch_to_tomorrow_hour: u8,
    overnight_end_hour: u8,
) -> SmartDayFocusWindow {
    let switch_hour = switch_to_tomorrow_hour.min(23);
    let overnight_end = overnight_end_hour.min(12);

    let now_ms = reference_time.timestamp_millis();
    let offset = taipei_offset();
    let local = reference_time.with_timezone(&offset);
    let hour = local.hour() as u8;

    let midnight_naive = local
        .date_naive()
        .and_hms_opt(0, 0, 0)
        .expect("valid midnight");
    let today_midnight_ms = offset
        .from_local_datetime(&midnight_naive)
        .single()
        .expect("fixed offset is unambiguous")
        .timestamp_millis();

    if hour >= switch_hour {
        let day_start_ms = today_midnight_ms + DAY_MS;
        let overnight_end_ms = day_start_ms + (overnight_end as i64) * HOUR_MS;
        let day_end_ms = day_start_ms + DAY_MS;
        return SmartDayFocusWindow {
            target_day: SummaryFocusDay::Tomorrow,
            label: "明日預報",
            day_start_ms,
            overnight_end_ms,
            active_start_ms: overnight_end_ms,
            day_end_ms,
        };
    }

    let day_start_ms = today_midnight_ms;
    let overnight_end_ms = day_start_ms + (overnight_end as i64) * HOUR_MS;
    let active_start_ms = if hour < overnight_end {
        overnight_end_ms
    } else {
        now_ms
    };
    let day_end_ms = day_start_ms + DAY_MS;

    SmartDayFocusWindow {
        target_day: SummaryFocusDay::Today,
        label: "今日預報",
        day_start_ms,
        overnight_end_ms,
        active_start_ms,
        day_end_ms,
    }
}

fn compute_raw_range(segments: &[&SynthesizedForecastSegment]) -> (String, String) {
    let mut earliest = segments[0];
    let mut latest = segments[0];
    let mut earliest_ms = parse_rfc3339_ms(&earliest.start_time).unwrap_or(0);
    let mut latest_ms = parse_rfc3339_ms(&latest.end_time).unwrap_or(0);

    for &seg in segments {
        let s_ms = parse_rfc3339_ms(&seg.start_time).unwrap_or(0);
        let e_ms = parse_rfc3339_ms(&seg.end_time).unwrap_or(0);
        if s_ms < earliest_ms {
            earliest = seg;
            earliest_ms = s_ms;
        }
        if e_ms > latest_ms {
            latest = seg;
            latest_ms = e_ms;
        }
    }
    (earliest.start_time.clone(), latest.end_time.clone())
}

pub fn select_summary_segments<'a>(
    all_segments: &'a [SynthesizedForecastSegment],
    options: &SummaryFocusOptions,
    fallback_now: DateTime<Utc>,
) -> (Vec<&'a SynthesizedForecastSegment>, SynthesizedForecastSummaryFocus) {
    let all_refs: Vec<&'a SynthesizedForecastSegment> = all_segments.iter().collect();
    let (full_start, full_end) = compute_raw_range(&all_refs);

    if options.mode != SummaryMode::SmartDay {
        let focus = SynthesizedForecastSummaryFocus {
            mode: SummaryMode::FullRange,
            target_day: SummaryFocusDay::Custom,
            label: "全區間預報".to_string(),
            start_time: full_start,
            end_time: full_end,
            excluded_overnight: false,
            segment_count: all_refs.len(),
        };
        return (all_refs, focus);
    }

    let reference_time = options.reference_time.unwrap_or(fallback_now);
    let now_ms = reference_time.timestamp_millis();
    let window = compute_smart_day_focus_window(
        reference_time,
        options.switch_to_tomorrow_hour,
        options.overnight_end_hour,
    );

    let mut selected = Vec::new();
    let mut excluded_overnight = false;

    for seg in all_segments {
        let Ok(seg_start_ms) = parse_rfc3339_ms(&seg.start_time) else {
            continue;
        };
        let Ok(seg_end_ms) = parse_rfc3339_ms(&seg.end_time) else {
            continue;
        };
        if seg_start_ms >= seg_end_ms {
            continue;
        }
        if seg_end_ms <= window.day_start_ms || seg_start_ms >= window.day_end_ms {
            continue;
        }

        if seg_end_ms <= window.overnight_end_ms {
            if seg.source_type == SegmentSourceType::Schedule && seg_end_ms > now_ms {
                selected.push(seg);
            } else if seg.source_type == SegmentSourceType::Default {
                excluded_overnight = true;
            }
            continue;
        }

        if seg_end_ms > window.active_start_ms {
            selected.push(seg);
        }
    }

    if selected.is_empty() {
        let focus = SynthesizedForecastSummaryFocus {
            mode: SummaryMode::FullRange,
            target_day: SummaryFocusDay::Custom,
            label: "全區間預報".to_string(),
            start_time: full_start,
            end_time: full_end,
            excluded_overnight: false,
            segment_count: all_refs.len(),
        };
        return (all_refs, focus);
    }

    let (raw_start, raw_end) = compute_raw_range(&selected);
    let raw_start_ms = parse_rfc3339_ms(&raw_start).unwrap_or(window.day_start_ms);
    let raw_end_ms = parse_rfc3339_ms(&raw_end).unwrap_or(window.day_end_ms);
    let clamped_start = raw_start_ms.max(window.day_start_ms);
    let clamped_end = raw_end_ms.min(window.day_end_ms);

    let focus_start = if clamped_start == raw_start_ms {
        raw_start
    } else {
        format_epoch_ms_with_offset(clamped_start, TAIPEI_OFFSET_SECONDS)
    };
    let focus_end = if clamped_end == raw_end_ms {
        raw_end
    } else {
        format_epoch_ms_with_offset(clamped_end, TAIPEI_OFFSET_SECONDS)
    };

    let focus = SynthesizedForecastSummaryFocus {
        mode: SummaryMode::SmartDay,
        target_day: window.target_day,
        label: window.label.to_string(),
        start_time: focus_start,
        end_time: focus_end,
        excluded_overnight,
        segment_count: selected.len(),
    };

    (selected, focus)
}
