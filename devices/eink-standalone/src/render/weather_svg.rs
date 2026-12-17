use std::collections::HashSet;

use chrono::{DateTime, Datelike, FixedOffset, Timelike, Utc};

use crate::model::{
    ConfidenceLevel, PrecipitationInfo, SegmentSourceType, SynthesizedForecastResponse,
    SynthesizedForecastSegment, SynthesizedForecastSummaryFocus, SynthesizedPrecipitation,
    SynthesizedTemperature, SummaryFocusDay, SummaryMode, WeatherCondition,
};
use crate::render::icons::{render_droplet_icon, render_umbrella_icon, render_weather_icon};
use crate::render::{
    BASE_LANDSCAPE_HEIGHT, BASE_LANDSCAPE_WIDTH, BASE_PORTRAIT_HEIGHT, BASE_PORTRAIT_WIDTH,
    DisplaySpec, FooterStatus, Orientation, RenderedSvg, build_fitted_transform, escape_xml,
    wrap_svg_for_device,
};

const OVERNIGHT_END_HOUR: u32 = 6;
const MAX_OVERNIGHT_SLOT_MS: i64 = 6 * 60 * 60 * 1000;
const WEEKDAY_ZH: [&str; 7] = ["週日", "週一", "週二", "週三", "週四", "週五", "週六"];

pub const DEFAULT_FONT_FAMILY: &str = "'Noto Sans CJK TC', 'PingFang TC', sans-serif";

#[derive(Debug, Clone)]
pub struct WeatherRenderOptions {
    pub orientation: Orientation,
    pub preview: bool,
    pub spec: DisplaySpec,
    pub font_family: String,
    pub footer: Option<FooterStatus>,
    pub timezone_offset_minutes: i32,
}

impl Default for WeatherRenderOptions {
    fn default() -> Self {
        Self {
            orientation: Orientation::LandscapeRight,
            preview: false,
            spec: DisplaySpec::from_dimensions(1072, 1448, "kobo-clara-2e", None),
            font_family: DEFAULT_FONT_FAMILY.to_string(),
            footer: None,
            timezone_offset_minutes: 480,
        }
    }
}

#[derive(Debug, Clone)]
pub struct DisplaySegment {
    pub segment: SynthesizedForecastSegment,
    pub is_overnight_merged: bool,
}

fn condition_label(condition: WeatherCondition) -> &'static str {
    match condition {
        WeatherCondition::Clear => "晴朗",
        WeatherCondition::PartlyCloudy => "晴時多雲",
        WeatherCondition::Cloudy => "多雲陰天",
        WeatherCondition::Rain => "降雨",
        WeatherCondition::HeavyRain => "大雨",
        WeatherCondition::Thunderstorm => "雷雨",
        WeatherCondition::Fog => "有霧",
        WeatherCondition::Unknown => "未知",
    }
}

fn resolved_by_label(resolved_by: &str) -> &'static str {
    match resolved_by {
        "schedule" => "行程主導",
        "mixed" => "行程＋預設",
        _ => "預設地區",
    }
}

fn confidence_rank(level: ConfidenceLevel) -> u8 {
    match level {
        ConfidenceLevel::Low => 0,
        ConfidenceLevel::Medium => 1,
        ConfidenceLevel::High => 2,
    }
}

pub(crate) fn char_display_units(ch: char) -> f64 {
    let code = ch as u32;
    if code >= 0x2E80 || (0xFF00..=0xFFEF).contains(&code) {
        return 1.0;
    }
    if ch == ' ' {
        return 0.35;
    }
    if matches!(ch, '°' | '%' | '–' | '—') {
        return 0.72;
    }
    if (0x41..=0x5A).contains(&code) {
        return 0.68;
    }
    0.56
}

pub(crate) fn measure_units(text: &str) -> f64 {
    text.chars().map(char_display_units).sum()
}

pub(crate) fn truncate_text(text: &str, max_units: f64) -> String {
    let normalized = text.trim();
    if measure_units(normalized) <= max_units {
        return normalized.to_string();
    }
    let ellipsis_units = 0.9;
    let mut acc = String::new();
    let mut units = 0.0;
    for ch in normalized.chars() {
        let u = char_display_units(ch);
        if units + u + ellipsis_units > max_units {
            break;
        }
        acc.push(ch);
        units += u;
    }
    format!("{}…", acc.trim_end())
}

fn is_cjk_line_start_forbidden(ch: char) -> bool {
    matches!(
        ch,
        '%' | '°' | '。' | '，' | '、' | '；' | '：' | '！' | '？' | '）' | '」' | '』' | '》' | '】' | '.' | ','
    )
}

pub(crate) fn wrap_text(text: &str, max_units: f64, max_lines: usize) -> Vec<String> {
    let normalized: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if normalized.is_empty() || max_lines == 0 {
        return Vec::new();
    }

    let chars: Vec<char> = normalized.chars().collect();
    let mut lines = Vec::new();
    let mut current = String::new();
    let mut current_units = 0.0;

    for (i, &ch) in chars.iter().enumerate() {
        let u = char_display_units(ch);
        let effective_limit = if is_cjk_line_start_forbidden(ch) {
            max_units + 0.9
        } else {
            max_units
        };
        if current_units + u > effective_limit && !current.is_empty() {
            if lines.len() == max_lines - 1 {
                let remaining: String = current
                    .chars()
                    .chain(chars[i..].iter().copied())
                    .collect();
                lines.push(truncate_text(&remaining, max_units));
                return lines;
            }
            lines.push(current.trim_end().to_string());
            if ch == ' ' {
                current.clear();
                current_units = 0.0;
            } else {
                current = ch.to_string();
                current_units = u;
            }
        } else {
            current.push(ch);
            current_units += u;
        }
    }

    if !current.trim().is_empty() {
        lines.push(current.trim().to_string());
    }

    lines.truncate(max_lines);
    lines
}

#[derive(Debug, Clone, Copy)]
struct LocalParts {
    month: u32,
    day: u32,
    hour: u32,
    minute: u32,
    second: u32,
    weekday_sun0: usize,
    day_number: i64,
}

fn parse_local_parts(iso: &str, offset_minutes: i32) -> Option<LocalParts> {
    let dt = DateTime::parse_from_rfc3339(iso.trim()).ok()?;
    let offset = FixedOffset::east_opt(offset_minutes * 60)
        .unwrap_or_else(|| FixedOffset::east_opt(8 * 3600).expect("valid +08:00"));
    let local = dt.with_timezone(&offset);
    let weekday_sun0 = local.weekday().num_days_from_sunday() as usize;
    let epoch_days = local
        .date_naive()
        .and_hms_opt(0, 0, 0)?
        .and_utc()
        .timestamp()
        .div_euclid(86_400);
    Some(LocalParts {
        month: local.month(),
        day: local.day(),
        hour: local.hour(),
        minute: local.minute(),
        second: local.second(),
        weekday_sun0,
        day_number: epoch_days,
    })
}

fn parse_ms(iso: &str) -> Option<i64> {
    DateTime::parse_from_rfc3339(iso.trim())
        .ok()
        .map(|dt| dt.timestamp_millis())
}

fn format_header_date(iso: &str, offset_minutes: i32) -> (String, String) {
    let Some(parts) = parse_local_parts(iso, offset_minutes) else {
        let fallback = iso.chars().take(10).collect();
        return (fallback, String::new());
    };
    let weekday = WEEKDAY_ZH.get(parts.weekday_sun0).copied().unwrap_or("");
    (
        format!("{}月{}日 {}", parts.month, parts.day, weekday),
        format!("更新 {:02}:{:02}", parts.hour, parts.minute),
    )
}

fn format_segment_day_tag(segment_start_iso: &str, reference_iso: &str, offset_minutes: i32) -> String {
    let Some(seg) = parse_local_parts(segment_start_iso, offset_minutes) else {
        return String::new();
    };
    if let Some(ref_parts) = parse_local_parts(reference_iso, offset_minutes) {
        let diff = seg.day_number - ref_parts.day_number;
        if diff == 0 {
            return "今天".to_string();
        }
        if diff == 1 {
            return "明天".to_string();
        }
        if diff == 2 {
            return "後天".to_string();
        }
    }
    format!("{}/{}", seg.month, seg.day)
}

fn format_segment_time_range(start_iso: &str, end_iso: &str, offset_minutes: i32) -> String {
    match (
        parse_local_parts(start_iso, offset_minutes),
        parse_local_parts(end_iso, offset_minutes),
    ) {
        (Some(s), Some(e)) => format!("{:02}:{:02}–{:02}:{:02}", s.hour, s.minute, e.hour, e.minute),
        _ => {
            let s: String = start_iso.chars().skip(11).take(5).collect();
            let e: String = end_iso.chars().skip(11).take(5).collect();
            format!("{s}–{e}")
        }
    }
}

fn format_focus_time_span(start_iso: &str, end_iso: &str, offset_minutes: i32) -> String {
    match (
        parse_local_parts(start_iso, offset_minutes),
        parse_local_parts(end_iso, offset_minutes),
    ) {
        (Some(s), Some(e)) => {
            let end_label = if e.day_number > s.day_number && e.hour == 0 && e.minute == 0 {
                "24:00".to_string()
            } else {
                format!("{:02}:{:02}", e.hour, e.minute)
            };
            format!("{:02}:{:02}–{end_label}", s.hour, s.minute)
        }
        _ => format_segment_time_range(start_iso, end_iso, offset_minutes),
    }
}

struct HeroFocusBadge {
    label: String,
    is_tomorrow: bool,
}

fn build_hero_focus_badge(
    focus: Option<&SynthesizedForecastSummaryFocus>,
    offset_minutes: i32,
) -> Option<HeroFocusBadge> {
    let focus = focus?;
    if focus.mode != SummaryMode::SmartDay {
        return None;
    }
    let span = format_focus_time_span(&focus.start_time, &focus.end_time, offset_minutes);
    Some(HeroFocusBadge {
        label: format!("{} · {span}", focus.label),
        is_tomorrow: focus.target_day == SummaryFocusDay::Tomorrow,
    })
}

#[derive(Debug, Clone, Copy)]
struct OvernightSlotMeta {
    start_ms: i64,
    end_ms: i64,
    day_number: i64,
}

fn get_qualifying_overnight_meta(
    seg: &SynthesizedForecastSegment,
    offset_minutes: i32,
) -> Option<OvernightSlotMeta> {
    if seg.source_type == SegmentSourceType::Schedule {
        return None;
    }
    let start_ms = parse_ms(&seg.start_time)?;
    let end_ms = parse_ms(&seg.end_time)?;
    if end_ms <= start_ms || end_ms - start_ms >= MAX_OVERNIGHT_SLOT_MS {
        return None;
    }
    let start_parts = parse_local_parts(&seg.start_time, offset_minutes)?;
    let end_parts = parse_local_parts(&seg.end_time, offset_minutes)?;

    let starts_in_overnight = start_parts.hour < OVERNIGHT_END_HOUR;
    let ends_in_overnight_same_day = end_parts.day_number == start_parts.day_number
        && (end_parts.hour < OVERNIGHT_END_HOUR
            || (end_parts.hour == OVERNIGHT_END_HOUR && end_parts.minute == 0));

    if !starts_in_overnight || !ends_in_overnight_same_day {
        return None;
    }

    Some(OvernightSlotMeta {
        start_ms,
        end_ms,
        day_number: start_parts.day_number,
    })
}

fn merge_overnight_segment_group(group: &[&SynthesizedForecastSegment]) -> DisplaySegment {
    let first = group[0];
    let last = group[group.len() - 1];

    let min_c = group
        .iter()
        .map(|s| s.temperature.min_c)
        .fold(f64::INFINITY, f64::min);
    let max_c = group
        .iter()
        .map(|s| s.temperature.max_c)
        .fold(f64::NEG_INFINITY, f64::max);

    let apparent_vals: Vec<f64> = group
        .iter()
        .filter_map(|s| s.temperature.apparent_c)
        .collect();
    let apparent_c = if apparent_vals.is_empty() {
        None
    } else {
        let avg = apparent_vals.iter().sum::<f64>() / apparent_vals.len() as f64;
        Some((avg * 10.0).round() / 10.0)
    };

    let max_prob = group
        .iter()
        .map(|s| s.precipitation.probability)
        .max()
        .unwrap_or(0);

    let mut representative = first;
    for &candidate in group.iter().skip(1) {
        let cand_sev = candidate.condition.severity();
        let best_sev = representative.condition.severity();
        if cand_sev > best_sev
            || (cand_sev == best_sev
                && candidate.precipitation.probability > representative.precipitation.probability)
        {
            representative = candidate;
        }
    }

    let mut seen_sources = HashSet::new();
    let mut sources = Vec::new();
    for seg in group {
        for src in &seg.sources {
            if seen_sources.insert(src.clone()) {
                sources.push(src.clone());
            }
        }
    }

    let mut confidence = first.confidence;
    for seg in group {
        if confidence_rank(seg.confidence) < confidence_rank(confidence) {
            confidence = seg.confidence;
        }
    }

    let temp_spreads: Vec<[f64; 2]> = group
        .iter()
        .filter_map(|s| s.temperature.spread_min_max_c)
        .collect();
    let spread_min_max_c = if temp_spreads.is_empty() {
        None
    } else {
        let lo = temp_spreads.iter().map(|s| s[0]).fold(f64::INFINITY, f64::min);
        let hi = temp_spreads
            .iter()
            .map(|s| s[1])
            .fold(f64::NEG_INFINITY, f64::max);
        Some([lo, hi])
    };

    let prob_spreads: Vec<[i32; 2]> = group
        .iter()
        .filter_map(|s| s.precipitation.probability_spread)
        .collect();
    let probability_spread = if prob_spreads.is_empty() {
        None
    } else {
        let lo = prob_spreads.iter().map(|s| s[0]).min().unwrap_or(0);
        let hi = prob_spreads.iter().map(|s| s[1]).max().unwrap_or(0);
        Some([lo, hi])
    };

    DisplaySegment {
        segment: SynthesizedForecastSegment {
            location: first.location.clone(),
            source_type: SegmentSourceType::Default,
            matched_event_title: None,
            start_time: first.start_time.clone(),
            end_time: last.end_time.clone(),
            sources,
            source_details: Vec::new(),
            temperature: SynthesizedTemperature {
                min_c,
                max_c,
                apparent_c,
                spread_min_max_c,
            },
            precipitation: SynthesizedPrecipitation {
                probability: max_prob,
                probability_spread,
            },
            condition: representative.condition,
            weather_text: representative.weather_text.clone(),
            confidence,
        },
        is_overnight_merged: true,
    }
}

/// Consolidate adjacent same-day overnight slots (00:00–06:00) into a single `深夜` card.
pub fn consolidate_display_segments(
    segments: &[SynthesizedForecastSegment],
    offset_minutes: i32,
) -> Vec<DisplaySegment> {
    let mut result = Vec::new();
    let mut i = 0;

    while i < segments.len() {
        let current = &segments[i];
        let Some(current_meta) = get_qualifying_overnight_meta(current, offset_minutes) else {
            result.push(DisplaySegment {
                segment: current.clone(),
                is_overnight_merged: false,
            });
            i += 1;
            continue;
        };

        let mut group = vec![current];
        let mut prev_meta = current_meta;
        let mut j = i + 1;

        while j < segments.len() {
            let next = &segments[j];
            let Some(next_meta) = get_qualifying_overnight_meta(next, offset_minutes) else {
                break;
            };
            if next.location.id != current.location.id
                || next_meta.day_number != prev_meta.day_number
                || next_meta.start_ms != prev_meta.end_ms
            {
                break;
            }
            group.push(next);
            prev_meta = next_meta;
            j += 1;
        }

        if group.len() >= 2 {
            result.push(merge_overnight_segment_group(&group));
        } else {
            result.push(DisplaySegment {
                segment: current.clone(),
                is_overnight_merged: false,
            });
        }
        i = j;
    }

    result
}

fn find_hero_subtitle_segment<'a>(
    forecast: &'a SynthesizedForecastResponse,
    offset_minutes: i32,
) -> Option<&'a SynthesizedForecastSegment> {
    let segments = &forecast.segments;
    if segments.is_empty() {
        return None;
    }
    let Some(focus) = forecast.summary.focus.as_ref() else {
        return segments.first();
    };
    if focus.mode != SummaryMode::SmartDay {
        return segments.first();
    }
    let (Some(focus_start_ms), Some(focus_end_ms)) =
        (parse_ms(&focus.start_time), parse_ms(&focus.end_time))
    else {
        return segments.first();
    };

    segments
        .iter()
        .find(|seg| {
            if get_qualifying_overnight_meta(seg, offset_minutes).is_some() {
                return false;
            }
            match (parse_ms(&seg.start_time), parse_ms(&seg.end_time)) {
                (Some(s), Some(e)) => e > focus_start_ms && s < focus_end_ms,
                _ => false,
            }
        })
        .or_else(|| segments.first())
}

fn format_short_range_footer(start_iso: &str, end_iso: &str, offset_minutes: i32) -> String {
    match (
        parse_local_parts(start_iso, offset_minutes),
        parse_local_parts(end_iso, offset_minutes),
    ) {
        (Some(s), Some(e)) => format!(
            "{}/{} {:02}:{:02} – {}/{} {:02}:{:02}",
            s.month, s.day, s.hour, s.minute, e.month, e.day, e.hour, e.minute
        ),
        _ => format!("{start_iso} – {end_iso}"),
    }
}

fn format_temp_range(min_c: f64, max_c: f64, include_unit: bool) -> String {
    let lo = min_c.round() as i64;
    let hi = max_c.round() as i64;
    if lo == hi {
        return format!("{lo}°C");
    }
    if include_unit {
        format!("{lo}°–{hi}°C")
    } else {
        format!("{lo}°–{hi}°")
    }
}

fn format_apparent_summary_range(min_c: Option<f64>, max_c: Option<f64>) -> Option<String> {
    match (min_c, max_c) {
        (Some(lo), Some(hi)) => Some(format!("體感 {}", format_temp_range(lo, hi, true))),
        _ => None,
    }
}

fn format_apparent_single(apparent_c: Option<f64>) -> Option<String> {
    apparent_c.map(|v| format!("體感 {}°", v.round() as i64))
}

fn format_provider_footer_name(provider_id: &str) -> String {
    match provider_id.trim().to_ascii_lowercase().as_str() {
        "cwa" => "CWA".to_string(),
        "open-meteo" => "Open-Meteo".to_string(),
        other => other.to_ascii_uppercase(),
    }
}

fn collect_unique_sources(segments: &[SynthesizedForecastSegment]) -> String {
    let mut seen = HashSet::new();
    let mut ordered = Vec::new();
    for seg in segments {
        for src in &seg.sources {
            let formatted = format_provider_footer_name(src);
            if seen.insert(formatted.clone()) {
                ordered.push(formatted);
            }
        }
    }
    if ordered.is_empty() {
        "WEATHER".to_string()
    } else {
        ordered.join(" / ")
    }
}

fn build_segment_divergence_label(seg: &SynthesizedForecastSegment) -> Option<String> {
    if seg.confidence != ConfidenceLevel::Low {
        return None;
    }
    if let Some([lo, hi]) = seg.precipitation.probability_spread {
        return Some(format!("⚠ 分歧 {lo}–{hi}%"));
    }
    if let Some([lo, hi]) = seg.temperature.spread_min_max_c {
        return Some(format!("⚠ 溫差 {}–{}°", lo.round() as i64, hi.round() as i64));
    }
    Some("⚠ 來源分歧".to_string())
}

fn format_footer_next_wake(
    iso: &str,
    next_refresh_seconds: Option<u32>,
    offset_minutes: i32,
) -> Option<String> {
    let parts = parse_local_parts(iso, offset_minutes)?;
    if next_refresh_seconds.is_some_and(|s| s < 120) {
        Some(format!("{:02}:{:02}:{:02}", parts.hour, parts.minute, parts.second))
    } else {
        Some(format!("{:02}:{:02}", parts.hour, parts.minute))
    }
}

fn build_device_footer_label(
    footer: Option<&FooterStatus>,
    fallback: &str,
    offset_minutes: i32,
) -> String {
    let Some(footer) = footer else {
        return fallback.to_string();
    };

    let mut tokens: Vec<String> = Vec::new();
    if let Some(mode_label) = &footer.mode_label {
        let trimmed = mode_label.trim();
        if !trimmed.is_empty() {
            tokens.push(trimmed.to_string());
        }
    }
    if let Some(level) = footer.battery_level {
        if footer.is_charging == Some(true) {
            tokens.push(format!("電量 {level}%（充電中）"));
        } else {
            tokens.push(format!("電量 {level}%"));
        }
    }
    if let Some(next_wake) = &footer.next_wake_at {
        if let Some(formatted) =
            format_footer_next_wake(next_wake, footer.next_refresh_seconds, offset_minutes)
        {
            tokens.push(format!("下次 {formatted}"));
        }
    }

    if tokens.is_empty() {
        fallback.to_string()
    } else {
        tokens.join(" · ")
    }
}

fn render_landscape_content(
    forecast: &SynthesizedForecastResponse,
    font_family: &str,
    footer: Option<&FooterStatus>,
    fallback_footer: &str,
    offset_minutes: i32,
) -> String {
    let w = BASE_LANDSCAPE_WIDTH;
let right_x: i32 = 1564;
    let h = BASE_LANDSCAPE_HEIGHT;
    let summary = &forecast.summary;
    let segments = &forecast.segments;
    let (date_label, time_label) = format_header_date(&forecast.generated_at, offset_minutes);
    let resolved_label = resolved_by_label(&forecast.resolved_by);
    let is_schedule_driven = forecast.resolved_by != "default";

    let location_text = truncate_text(&summary.location_label, 15.0);
    let location_text_width = (measure_units(&location_text) * 56.0).round() as i32;
    let badge_x = (56 + location_text_width + 24).min(960);
    let badge_text_width = (measure_units(resolved_label) * 24.0).round() as i32 + 34;

    let cond_label = condition_label(summary.primary_condition);
    let hero_focus_badge = build_hero_focus_badge(summary.focus.as_ref(), offset_minutes);
    let first_seg_text = find_hero_subtitle_segment(forecast, offset_minutes)
        .map(|s| s.weather_text.trim())
        .unwrap_or("");
    let hero_subtitle = if !first_seg_text.is_empty() && first_seg_text != cond_label {
        truncate_text(
            &format!("{cond_label} · {first_seg_text}"),
            if hero_focus_badge.is_some() { 13.0 } else { 19.0 },
        )
    } else {
        cond_label.to_string()
    };

    let headline_lines = wrap_text(&summary.headline, 19.0, 2);
    let fallback_advisory = vec!["目前預報天氣穩定，無特別降雨或溫差警示。".to_string()];
    let raw_advisories = if summary.advisories.is_empty() {
        &fallback_advisory
    } else {
        &summary.advisories
    };

    let mut advisory_entries: Vec<Vec<String>> = Vec::new();
    let mut used_advisory_lines = 0usize;
    let max_total_advisory_lines = 5usize;
    for item in raw_advisories {
        if used_advisory_lines >= max_total_advisory_lines {
            break;
        }
        let remaining = (max_total_advisory_lines - used_advisory_lines).min(2);
        let wrapped = wrap_text(item, 19.5, remaining);
        if !wrapped.is_empty() {
            used_advisory_lines += wrapped.len();
            advisory_entries.push(wrapped);
        }
    }

    let display_segments = consolidate_display_segments(segments, offset_minutes);
    let visible_segments: Vec<&DisplaySegment> = display_segments.iter().take(6).collect();
    let has_merged_overnight = visible_segments.iter().any(|s| s.is_overnight_merged);
    let mut parts: Vec<String> = Vec::with_capacity(128);

    // Background
    parts.push(format!(
        r##"<rect x="0" y="0" width="{w}" height="{h}" fill="#FFFFFF"/>"##
    ));

    // ===== 1. Header =====
    parts.push(format!(
        r##"<text x="56" y="114" font-family="{font_family}" font-size="56" font-weight="700" fill="#000000">{}</text>"##,
        escape_xml(&location_text)
    ));
    let badge_fill = if is_schedule_driven { "#000000" } else { "#FFFFFF" };
    let badge_fg = if is_schedule_driven { "#FFFFFF" } else { "#000000" };
    parts.push(format!(
        r##"<rect x="{badge_x}" y="72" width="{badge_text_width}" height="46" rx="23" fill="{badge_fill}" stroke="#000000" stroke-width="2.5"/>"##
    ));
    parts.push(format!(
        r##"<text x="{:.1}" y="103" text-anchor="middle" font-family="{font_family}" font-size="24" font-weight="700" fill="{badge_fg}">{}</text>"##,
        badge_x as f64 + badge_text_width as f64 / 2.0,
        escape_xml(resolved_label)
    ));

    parts.push(format!(
        r##"<text x="{right_x}" y="96" text-anchor="end" font-family="{font_family}" font-size="38" font-weight="700" fill="#000000">{}</text>"##,
        escape_xml(&date_label)
    ));
    parts.push(format!(
        r##"<text x="{right_x}" y="132" text-anchor="end" font-family="{font_family}" font-size="24" font-weight="500" fill="#555555">{}</text>"##,
        escape_xml(&time_label)
    ));
    parts.push(r##"<line x1="56" y1="154" x2="{right_x}" y2="154" stroke="#000000" stroke-width="4"/>"##.to_string());

    // ===== 2. Hero Left Card =====
    parts.push(
        r##"<rect x="56" y="182" width="952" height="360" rx="20" fill="#FFFFFF" stroke="#000000" stroke-width="3"/>"##
            .to_string(),
    );
    parts.push(render_weather_icon(summary.primary_condition, 86.0, 244.0, 220.0));

    let hero_apparent =
        format_apparent_summary_range(summary.apparent_temp_min_c, summary.apparent_temp_max_c);
    let has_apparent = hero_apparent.is_some();

    parts.push(format!(
        r##"<text x="338" y="{}" font-family="{font_family}" font-size="34" font-weight="700" fill="#222222">{}</text>"##,
        if has_apparent { 242 } else { 246 },
        escape_xml(&hero_subtitle)
    ));
    if let Some(badge) = &hero_focus_badge {
        let focus_pill_w = ((measure_units(&badge.label) * 21.0).round() as i32 + 32).min(350);
        let focus_pill_x = 972 - focus_pill_w;
        let focus_pill_y = 206;
        let focus_pill_fill = if badge.is_tomorrow { "#000000" } else { "#F2F2F2" };
        let focus_pill_fg = if badge.is_tomorrow { "#FFFFFF" } else { "#111111" };
        parts.push(format!(
            r##"<rect x="{focus_pill_x}" y="{focus_pill_y}" width="{focus_pill_w}" height="40" rx="20" fill="{focus_pill_fill}" stroke="#000000" stroke-width="2"/>"##
        ));
        parts.push(format!(
            r##"<text x="{:.1}" y="{}" text-anchor="middle" font-family="{font_family}" font-size="21" font-weight="700" fill="{focus_pill_fg}">{}</text>"##,
            focus_pill_x as f64 + focus_pill_w as f64 / 2.0,
            focus_pill_y + 27,
            escape_xml(&badge.label)
        ));
    }

    let hero_temp = format_temp_range(summary.temp_min_c, summary.temp_max_c, true);
    parts.push(format!(
        r##"<text x="334" y="{}" font-family="{font_family}" font-size="{}" font-weight="700" letter-spacing="-2" fill="#000000">{}</text>"##,
        if has_apparent { 356 } else { 378 },
        if has_apparent { 112 } else { 118 },
        escape_xml(&hero_temp)
    ));
    if let Some(apparent_text) = &hero_apparent {
        parts.push(format!(
            r##"<text x="338" y="396" font-family="{font_family}" font-size="25" font-weight="500" fill="#555555">{}</text>"##,
            escape_xml(apparent_text)
        ));
    }

    parts.push(format!(
        r##"<line x1="338" y1="{}" x2="972" y2="{}" stroke="#CCCCCC" stroke-width="2"/>"##,
        if has_apparent { 418 } else { 414 },
        if has_apparent { 418 } else { 414 }
    ));

    parts.push(render_droplet_icon(338.0, 444.0, 42.0, "#000000"));
    parts.push(format!(
        r##"<text x="392" y="462" font-family="{font_family}" font-size="22" font-weight="500" fill="#444444">最高降雨機率</text>"##
    ));
    parts.push(format!(
        r##"<text x="392" y="508" font-family="{font_family}" font-size="42" font-weight="700" fill="#000000">{}%</text>"##,
        summary.max_rain_probability
    ));

    let (umbrella_fill, umbrella_fg, umbrella_label) = if summary.umbrella_recommended {
        ("#000000", "#FFFFFF", "建議攜帶雨具")
    } else {
        ("#FFFFFF", "#111111", "暫不需帶傘")
    };
    parts.push(format!(
        r##"<rect x="652" y="438" width="320" height="76" rx="38" fill="{umbrella_fill}" stroke="#000000" stroke-width="3"/>"##
    ));
    parts.push(render_umbrella_icon(686.0, 456.0, 38.0, umbrella_fg));
    parts.push(format!(
        r##"<text x="740" y="488" font-family="{font_family}" font-size="30" font-weight="700" fill="{umbrella_fg}">{umbrella_label}</text>"##
    ));

    // ===== 2b. Hero Right Advisories Card =====
    parts.push(
        r##"<rect x="1036" y="182" width="556" height="360" rx="20" fill="#F2F2F2" stroke="#000000" stroke-width="3"/>"##
            .to_string(),
    );
    parts.push(format!(
        r##"<text x="1068" y="230" font-family="{font_family}" font-size="26" font-weight="700" fill="#000000">重點摘要與提醒</text>"##
    ));
    parts.push(r##"<line x1="1068" y1="248" x2="1560" y2="248" stroke="#000000" stroke-width="2"/>"##.to_string());

    let mut right_y = 290;
    for line in &headline_lines {
        parts.push(format!(
            r##"<text x="1068" y="{right_y}" font-family="{font_family}" font-size="27" font-weight="700" fill="#000000">{}</text>"##,
            escape_xml(line)
        ));
        right_y += 38;
    }

    right_y += 10;
    for entry_lines in &advisory_entries {
        parts.push(format!(
            r##"<rect x="1070" y="{}" width="10" height="10" rx="2" fill="#000000"/>"##,
            right_y - 18
        ));
        for line in entry_lines {
            parts.push(format!(
                r##"<text x="1094" y="{right_y}" font-family="{font_family}" font-size="24" font-weight="500" fill="#222222">{}</text>"##,
                escape_xml(line)
            ));
            right_y += 34;
        }
        right_y += 6;
    }

    // ===== 3. Segments Row =====
    let is_tomorrow_focus = hero_focus_badge.as_ref().is_some_and(|b| b.is_tomorrow);
    parts.push(format!(
        r##"<text x="56" y="596" font-family="{font_family}" font-size="30" font-weight="700" fill="#000000">{}</text>"##,
        if is_tomorrow_focus {
            "近期分時段預報"
        } else {
            "分時段預報"
        }
    ));
    let count_prefix = if is_tomorrow_focus { "從現在起 · " } else { "" };
    let segment_count_label = if has_merged_overnight {
        format!(
            "{count_prefix}共 {} 欄（顯示前 {} 欄 · 深夜合併）",
            display_segments.len(),
            visible_segments.len()
        )
    } else {
        format!(
            "{count_prefix}共 {} 個時段（顯示前 {} 段）",
            segments.len(),
            visible_segments.len()
        )
    };
    parts.push(format!(
        r##"<text x="{right_x}" y="596" text-anchor="end" font-family="{font_family}" font-size="22" font-weight="500" fill="#555555">{}</text>"##,
        escape_xml(&segment_count_label)
    ));

    if visible_segments.is_empty() {
        parts.push(
            r##"<rect x="56" y="618" width="1508" height="512" rx="18" fill="#FAFAFA" stroke="#888888" stroke-width="2" stroke-dasharray="10 8"/>"##
                .to_string(),
        );
        parts.push(format!(
            r##"<text x="824" y="886" text-anchor="middle" font-family="{font_family}" font-size="32" font-weight="500" fill="#555555">目前查詢區間尚無分時段預報資料</text>"##
        ));
    } else {
        let col_count = visible_segments.len().max(1);
        let gap = 16.0;
        let total_width = 1508.0;
        let card_w = (total_width - gap * (col_count as f64 - 1.0)) / col_count as f64;
        let card_y = 618.0;
        let card_h = 516.0;
        let has_any_apparent = visible_segments
            .iter()
            .any(|s| s.segment.temperature.apparent_c.is_some());

        for (i, disp) in visible_segments.iter().enumerate() {
            let seg = &disp.segment;
            let cx = 56.0 + (i as f64) * (card_w + gap);
            let center_x = cx + card_w / 2.0;
            let is_schedule = seg.source_type == SegmentSourceType::Schedule;
            let is_overnight = disp.is_overnight_merged;

            let header_h = 88.0;
            let card_fill = if is_overnight { "#F7F7F7" } else { "#FFFFFF" };
            let header_fill = if is_schedule {
                "#000000"
            } else if is_overnight {
                "#E4E4E4"
            } else {
                "#EDEDED"
            };
            let border_stroke = if is_overnight { "#555555" } else { "#000000" };
            let border_width = if is_schedule {
                3.5
            } else if is_overnight {
                2.0
            } else {
                2.5
            };
            let border_dash = if is_overnight {
                r##" stroke-dasharray="8 5""##
            } else {
                ""
            };

            parts.push(format!(
                r##"<rect x="{cx:.1}" y="{card_y:.0}" width="{card_w:.1}" height="{card_h:.0}" rx="16" fill="{card_fill}"/>"##
            ));
            parts.push(format!(
                r##"<path d="M {:.1} {:.0} H {:.1} Q {:.1} {:.0} {:.1} {:.0} V {:.0} H {:.1} V {:.0} Q {:.1} {:.0} {:.1} {:.0} Z" fill="{header_fill}"/>"##,
                cx + 16.0,
                card_y,
                cx + card_w - 16.0,
                cx + card_w,
                card_y,
                cx + card_w,
                card_y + 16.0,
                card_y + header_h,
                cx,
                card_y + 16.0,
                cx,
                card_y,
                cx + 16.0,
                card_y
            ));
            parts.push(format!(
                r##"<line x1="{cx:.1}" y1="{:.0}" x2="{:.1}" y2="{:.0}" stroke="{border_stroke}" stroke-width="{}"/>"##,
                card_y + header_h,
                cx + card_w,
                card_y + header_h,
                if is_overnight { "1.5" } else { "2" }
            ));
            parts.push(format!(
                r##"<rect x="{cx:.1}" y="{card_y:.0}" width="{card_w:.1}" height="{card_h:.0}" rx="16" fill="none" stroke="{border_stroke}" stroke-width="{border_width}"{border_dash}/>"##
            ));

            let base_day_tag =
                format_segment_day_tag(&seg.start_time, &forecast.generated_at, offset_minutes);
            let day_tag = if is_overnight {
                format!("{base_day_tag} · 深夜")
            } else {
                base_day_tag
            };
            let time_range =
                format_segment_time_range(&seg.start_time, &seg.end_time, offset_minutes);
            let header_fg = if is_schedule {
                "#FFFFFF"
            } else if is_overnight {
                "#333333"
            } else {
                "#000000"
            };
            let header_sub_fg = if is_schedule {
                "#E0E0E0"
            } else if is_overnight {
                "#555555"
            } else {
                "#444444"
            };

            parts.push(format!(
                r##"<text x="{center_x:.1}" y="{:.0}" text-anchor="middle" font-family="{font_family}" font-size="22" font-weight="700" fill="{header_sub_fg}">{}</text>"##,
                card_y + 34.0,
                escape_xml(&day_tag)
            ));
            parts.push(format!(
                r##"<text x="{center_x:.1}" y="{:.0}" text-anchor="middle" font-family="{font_family}" font-size="26" font-weight="700" fill="{header_fg}">{}</text>"##,
                card_y + 70.0,
                escape_xml(&time_range)
            ));

            let max_sub_units = ((card_w - 24.0) / 22.0).floor().max(8.0);
            let subtitle_text = if let Some(ev) = &seg.matched_event_title {
                truncate_text(&format!("行程：{ev}"), max_sub_units)
            } else {
                truncate_text(&seg.location.name, max_sub_units)
            };
            parts.push(format!(
                r##"<text x="{center_x:.1}" y="{:.0}" text-anchor="middle" font-family="{font_family}" font-size="21" font-weight="{}" fill="{}">{}</text>"##,
                card_y + 124.0,
                if is_schedule { 700 } else { 500 },
                if is_schedule { "#000000" } else { "#555555" },
                escape_xml(&subtitle_text)
            ));

            let icon_size = 112.0;
            parts.push(render_weather_icon(
                seg.condition,
                center_x - icon_size / 2.0,
                card_y + 144.0,
                icon_size,
            ));

            let max_cond_units = ((card_w - 24.0) / 24.0).floor().max(7.0);
            let raw_cond = if seg.weather_text.trim().is_empty() {
                condition_label(seg.condition)
            } else {
                seg.weather_text.as_str()
            };
            let cond_text = truncate_text(raw_cond, max_cond_units);
            parts.push(format!(
                r##"<text x="{center_x:.1}" y="{:.0}" text-anchor="middle" font-family="{font_family}" font-size="24" font-weight="700" fill="#111111">{}</text>"##,
                card_y + 298.0,
                escape_xml(&cond_text)
            ));

            let seg_apparent = format_apparent_single(seg.temperature.apparent_c);
            let temp_y = if has_any_apparent {
                card_y + 356.0
            } else {
                card_y + 368.0
            };
            parts.push(format!(
                r##"<text x="{center_x:.1}" y="{temp_y:.0}" text-anchor="middle" font-family="{font_family}" font-size="44" font-weight="700" fill="#000000">{}</text>"##,
                escape_xml(&format_temp_range(
                    seg.temperature.min_c,
                    seg.temperature.max_c,
                    false
                ))
            ));
            if let Some(app_text) = &seg_apparent {
                parts.push(format!(
                    r##"<text x="{center_x:.1}" y="{:.0}" text-anchor="middle" font-family="{font_family}" font-size="20" font-weight="500" fill="#555555">{}</text>"##,
                    card_y + 388.0,
                    escape_xml(app_text)
                ));
            }

            let pop = seg.precipitation.probability.clamp(0, 100);
            let droplet_y = if has_any_apparent {
                card_y + 416.0
            } else {
                card_y + 404.0
            };
            let pop_text_y = if has_any_apparent {
                card_y + 440.0
            } else {
                card_y + 428.0
            };
            let bar_y = if has_any_apparent {
                card_y + 470.0
            } else {
                card_y + 458.0
            };
            parts.push(render_droplet_icon(center_x - 54.0, droplet_y, 28.0, "#000000"));
            parts.push(format!(
                r##"<text x="{:.1}" y="{pop_text_y:.0}" font-family="{font_family}" font-size="30" font-weight="700" fill="#000000">{pop}%</text>"##,
                center_x - 18.0
            ));

            let bar_pad = 24.0;
            let bar_w = card_w - bar_pad * 2.0;
            let bar_fill_w = ((bar_w * pop as f64) / 100.0).round();
            parts.push(format!(
                r##"<rect x="{:.1}" y="{bar_y:.0}" width="{bar_w:.1}" height="18" rx="9" fill="#E2E2E2" stroke="#444444" stroke-width="1.5"/>"##,
                cx + bar_pad
            ));
            if bar_fill_w > 0.0 {
                parts.push(format!(
                    r##"<rect x="{:.1}" y="{bar_y:.0}" width="{:.1}" height="18" rx="9" fill="{}"/>"##,
                    cx + bar_pad,
                    bar_fill_w.max(12.0),
                    if pop >= 50 { "#000000" } else { "#555555" }
                ));
            }

            if let Some(div_label) = build_segment_divergence_label(seg) {
                let div_y = if has_any_apparent {
                    card_y + 508.0
                } else {
                    card_y + 500.0
                };
                parts.push(format!(
                    r##"<text x="{center_x:.1}" y="{div_y:.0}" text-anchor="middle" font-family="{font_family}" font-size="18" font-weight="700" fill="#000000">{}</text>"##,
                    escape_xml(&div_label)
                ));
            }
        }
    }

    // ===== 4. Footer =====
    let sources_text = collect_unique_sources(segments);
    let range_text =
        format_short_range_footer(&forecast.date_range.start, &forecast.date_range.end, offset_minutes);
    let right_footer = build_device_footer_label(footer, fallback_footer, offset_minutes);
    parts.push(format!(
        r##"<text x="56" y="1184" font-family="{font_family}" font-size="21" font-weight="500" fill="#555555">資料來源：{}  ·  查詢區間：{}</text>"##,
        escape_xml(&sources_text),
        escape_xml(&range_text)
    ));
    parts.push(format!(
        r##"<text x="{right_x}" y="1184" text-anchor="end" font-family="{font_family}" font-size="21" font-weight="500" fill="#555555">{}</text>"##,
        escape_xml(&right_footer)
    ));

    parts.join("\n")
}

fn render_portrait_content(
    forecast: &SynthesizedForecastResponse,
    font_family: &str,
    footer: Option<&FooterStatus>,
    fallback_footer: &str,
    offset_minutes: i32,
) -> String {
    let w = BASE_PORTRAIT_WIDTH;
    let h = BASE_PORTRAIT_HEIGHT;
    let summary = &forecast.summary;
    let segments = &forecast.segments;
    let (date_label, time_label) = format_header_date(&forecast.generated_at, offset_minutes);
    let resolved_label = resolved_by_label(&forecast.resolved_by);
    let is_schedule_driven = forecast.resolved_by != "default";

    let location_text = truncate_text(&summary.location_label, 11.0);
    let cond_label = condition_label(summary.primary_condition);
    let hero_focus_badge = build_hero_focus_badge(summary.focus.as_ref(), offset_minutes);
    let first_seg_text = find_hero_subtitle_segment(forecast, offset_minutes)
        .map(|s| s.weather_text.trim())
        .unwrap_or("");
    let hero_subtitle = if !first_seg_text.is_empty() && first_seg_text != cond_label {
        truncate_text(
            &format!("{cond_label} · {first_seg_text}"),
            if hero_focus_badge.is_some() { 13.0 } else { 18.0 },
        )
    } else {
        cond_label.to_string()
    };

    let headline_lines = wrap_text(&summary.headline, 36.0, 2);
    let fallback_advisories = vec!["目前預報天氣穩定，無特別降雨或溫差警示。".to_string()];
    let advisories: Vec<&String> = if summary.advisories.is_empty() {
        fallback_advisories.iter().collect()
    } else {
        summary.advisories.iter().take(3).collect()
    };

    let display_segments = consolidate_display_segments(segments, offset_minutes);
    let visible_segments: Vec<&DisplaySegment> = display_segments.iter().take(6).collect();
    let has_merged_overnight = visible_segments.iter().any(|s| s.is_overnight_merged);
    let mut parts: Vec<String> = Vec::with_capacity(128);

    parts.push(format!(
        r##"<rect x="0" y="0" width="{w}" height="{h}" fill="#FFFFFF"/>"##
    ));

    // Header
    parts.push(format!(
        r##"<text x="56" y="110" font-family="{font_family}" font-size="52" font-weight="700" fill="#000000">{}</text>"##,
        escape_xml(&location_text)
    ));
    parts.push(format!(
        r##"<text x="1180" y="92" text-anchor="end" font-family="{font_family}" font-size="34" font-weight="700" fill="#000000">{}</text>"##,
        escape_xml(&date_label)
    ));
    parts.push(format!(
        r##"<text x="1180" y="128" text-anchor="end" font-family="{font_family}" font-size="22" font-weight="500" fill="#555555">{} · {}</text>"##,
        escape_xml(&time_label),
        escape_xml(resolved_label)
    ));
    parts.push(r##"<line x1="56" y1="150" x2="1180" y2="150" stroke="#000000" stroke-width="4"/>"##.to_string());

    // Hero Card
    parts.push(
        r##"<rect x="56" y="176" width="1124" height="316" rx="20" fill="#FFFFFF" stroke="#000000" stroke-width="3"/>"##
            .to_string(),
    );
    parts.push(render_weather_icon(summary.primary_condition, 88.0, 228.0, 210.0));
    let hero_apparent =
        format_apparent_summary_range(summary.apparent_temp_min_c, summary.apparent_temp_max_c);
    let has_apparent = hero_apparent.is_some();

    parts.push(format!(
        r##"<text x="336" y="{}" font-family="{font_family}" font-size="32" font-weight="700" fill="#222222">{}</text>"##,
        if has_apparent { 230 } else { 236 },
        escape_xml(&hero_subtitle)
    ));
    if let Some(badge) = &hero_focus_badge {
        let focus_pill_w = ((measure_units(&badge.label) * 20.0).round() as i32 + 30).min(340);
        let focus_pill_x = 1144 - focus_pill_w;
        let focus_pill_y = 198;
        let focus_pill_fill = if badge.is_tomorrow { "#000000" } else { "#F2F2F2" };
        let focus_pill_fg = if badge.is_tomorrow { "#FFFFFF" } else { "#111111" };
        parts.push(format!(
            r##"<rect x="{focus_pill_x}" y="{focus_pill_y}" width="{focus_pill_w}" height="38" rx="19" fill="{focus_pill_fill}" stroke="#000000" stroke-width="2"/>"##
        ));
        parts.push(format!(
            r##"<text x="{:.1}" y="{}" text-anchor="middle" font-family="{font_family}" font-size="20" font-weight="700" fill="{focus_pill_fg}">{}</text>"##,
            focus_pill_x as f64 + focus_pill_w as f64 / 2.0,
            focus_pill_y + 26,
            escape_xml(&badge.label)
        ));
    }

    parts.push(format!(
        r##"<text x="332" y="{}" font-family="{font_family}" font-size="{}" font-weight="700" letter-spacing="-2" fill="#000000">{}</text>"##,
        if has_apparent { 336 } else { 356 },
        if has_apparent { 102 } else { 108 },
        escape_xml(&format_temp_range(summary.temp_min_c, summary.temp_max_c, true))
    ));
    if let Some(apparent_text) = &hero_apparent {
        parts.push(format!(
            r##"<text x="336" y="376" font-family="{font_family}" font-size="24" font-weight="500" fill="#555555">{}</text>"##,
            escape_xml(apparent_text)
        ));
    }
    parts.push(render_droplet_icon(
        336.0,
        if has_apparent { 412.0 } else { 404.0 },
        38.0,
        "#000000",
    ));
    parts.push(format!(
        r##"<text x="384" y="{}" font-family="{font_family}" font-size="34" font-weight="700" fill="#000000">最高降雨 {}%</text>"##,
        if has_apparent { 442 } else { 434 },
        summary.max_rain_probability
    ));

    let (umbrella_fill, umbrella_fg, umbrella_label) = if summary.umbrella_recommended {
        ("#000000", "#FFFFFF", "建議帶傘")
    } else {
        ("#FFFFFF", "#000000", "暫免帶傘")
    };
    parts.push(format!(
        r##"<rect x="854" y="{}" width="290" height="68" rx="34" fill="{umbrella_fill}" stroke="#000000" stroke-width="3"/>"##,
        if has_apparent { 398 } else { 390 }
    ));
    parts.push(render_umbrella_icon(
        888.0,
        if has_apparent { 414.0 } else { 406.0 },
        36.0,
        umbrella_fg,
    ));
    parts.push(format!(
        r##"<text x="940" y="{}" font-family="{font_family}" font-size="28" font-weight="700" fill="{umbrella_fg}">{umbrella_label}</text>"##,
        if has_apparent { 444 } else { 436 }
    ));

    // Advisories Card
    parts.push(format!(
        r##"<rect x="56" y="516" width="1124" height="206" rx="18" fill="{}" stroke="#000000" stroke-width="2.5"/>"##,
        if is_schedule_driven { "#EFEFEF" } else { "#F4F4F4" }
    ));
    let mut ay = 562;
    for line in &headline_lines {
        parts.push(format!(
            r##"<text x="88" y="{ay}" font-family="{font_family}" font-size="27" font-weight="700" fill="#000000">{}</text>"##,
            escape_xml(line)
        ));
        ay += 36;
    }
    ay += 4;
    for item in &advisories {
        parts.push(format!(
            r##"<rect x="90" y="{}" width="9" height="9" rx="2" fill="#000000"/>"##,
            ay - 16
        ));
        parts.push(format!(
            r##"<text x="112" y="{ay}" font-family="{font_family}" font-size="23" font-weight="500" fill="#222222">{}</text>"##,
            escape_xml(&truncate_text(item, 41.0))
        ));
        ay += 34;
    }

    // Timeline rows
    let is_tomorrow_focus = hero_focus_badge.as_ref().is_some_and(|b| b.is_tomorrow);
    parts.push(format!(
        r##"<text x="56" y="772" font-family="{font_family}" font-size="28" font-weight="700" fill="#000000">{}</text>"##,
        if is_tomorrow_focus {
            "近期分時段預報"
        } else {
            "分時段預報"
        }
    ));
    if has_merged_overnight {
        parts.push(format!(
            r##"<text x="1180" y="772" text-anchor="end" font-family="{font_family}" font-size="21" font-weight="500" fill="#555555">深夜 00:00–06:00 已合併</text>"##
        ));
    }

    let row_start_y = 794;
    let row_h = 120;
    let row_gap = 14;
    for (i, disp) in visible_segments.iter().enumerate() {
        let seg = &disp.segment;
        let ry = row_start_y + (i as i32) * (row_h + row_gap);
        let is_schedule = seg.source_type == SegmentSourceType::Schedule;
        let is_overnight = disp.is_overnight_merged;

        let row_fill = if is_overnight { "#F7F7F7" } else { "#FFFFFF" };
        let row_stroke = if is_overnight { "#555555" } else { "#000000" };
        let row_dash = if is_overnight {
            r##" stroke-dasharray="8 5""##
        } else {
            ""
        };
        parts.push(format!(
            r##"<rect x="56" y="{ry}" width="1124" height="{row_h}" rx="16" fill="{row_fill}" stroke="{row_stroke}" stroke-width="{}"{row_dash}/>"##,
            if is_schedule { "3.5" } else { "2" }
        ));

        let base_day_tag =
            format_segment_day_tag(&seg.start_time, &forecast.generated_at, offset_minutes);
        let day_tag = if is_overnight {
            format!("{base_day_tag} · 深夜")
        } else {
            base_day_tag
        };
        let time_range =
            format_segment_time_range(&seg.start_time, &seg.end_time, offset_minutes);
        parts.push(format!(
            r##"<text x="84" y="{}" font-family="{font_family}" font-size="22" font-weight="700" fill="#555555">{}</text>"##,
            ry + 48,
            escape_xml(&day_tag)
        ));
        parts.push(format!(
            r##"<text x="84" y="{}" font-family="{font_family}" font-size="28" font-weight="700" fill="{}">{}</text>"##,
            ry + 86,
            if is_overnight { "#333333" } else { "#000000" },
            escape_xml(&time_range)
        ));

        parts.push(render_weather_icon(seg.condition, 312.0, (ry + 18) as f64, 84.0));

        let raw_cond = if seg.weather_text.trim().is_empty() {
            condition_label(seg.condition)
        } else {
            seg.weather_text.as_str()
        };
        let cond = truncate_text(raw_cond, 12.0);
        let loc = if let Some(ev) = &seg.matched_event_title {
            truncate_text(&format!("行程：{ev}"), 14.0)
        } else {
            truncate_text(&seg.location.name, 14.0)
        };
        parts.push(format!(
            r##"<text x="424" y="{}" font-family="{font_family}" font-size="28" font-weight="700" fill="#000000">{}</text>"##,
            ry + 52,
            escape_xml(&cond)
        ));
        parts.push(format!(
            r##"<text x="424" y="{}" font-family="{font_family}" font-size="22" font-weight="500" fill="#555555">{}</text>"##,
            ry + 88,
            escape_xml(&loc)
        ));

        let seg_apparent = format_apparent_single(seg.temperature.apparent_c);
        let temp_str = format_temp_range(seg.temperature.min_c, seg.temperature.max_c, false);
        if let Some(app_text) = &seg_apparent {
            parts.push(format!(
                r##"<text x="880" y="{}" text-anchor="end" font-family="{font_family}" font-size="38" font-weight="700" fill="#000000">{}</text>"##,
                ry + 58,
                escape_xml(&temp_str)
            ));
            parts.push(format!(
                r##"<text x="880" y="{}" text-anchor="end" font-family="{font_family}" font-size="21" font-weight="500" fill="#555555">{}</text>"##,
                ry + 92,
                escape_xml(app_text)
            ));
        } else {
            parts.push(format!(
                r##"<text x="880" y="{}" text-anchor="end" font-family="{font_family}" font-size="40" font-weight="700" fill="#000000">{}</text>"##,
                ry + 74,
                escape_xml(&temp_str)
            ));
        }

        let pop = seg.precipitation.probability.clamp(0, 100);
        let div_label = build_segment_divergence_label(seg);
        let bar_y = if div_label.is_some() { ry + 68 } else { ry + 78 };
        let droplet_y = if div_label.is_some() { ry + 26 } else { ry + 34 };
        let pop_y = if div_label.is_some() { ry + 52 } else { ry + 60 };
        parts.push(render_droplet_icon(920.0, droplet_y as f64, 28.0, "#000000"));
        parts.push(format!(
            r##"<text x="956" y="{pop_y}" font-family="{font_family}" font-size="30" font-weight="700" fill="#000000">{pop}%</text>"##
        ));
        parts.push(format!(
            r##"<rect x="920" y="{bar_y}" width="224" height="16" rx="8" fill="#E2E2E2" stroke="#444444" stroke-width="1.5"/>"##
        ));
        let bar_fill = ((224.0 * pop as f64) / 100.0).round() as i32;
        if bar_fill > 0 {
            parts.push(format!(
                r##"<rect x="920" y="{bar_y}" width="{}" height="16" rx="8" fill="{}"/>"##,
                bar_fill.max(12),
                if pop >= 50 { "#000000" } else { "#555555" }
            ));
        }
        if let Some(div_text) = div_label {
            parts.push(format!(
                r##"<text x="1032" y="{}" text-anchor="middle" font-family="{font_family}" font-size="17" font-weight="700" fill="#000000">{}</text>"##,
                ry + 108,
                escape_xml(&div_text)
            ));
        }
    }

    // Footer
    let sources_text = collect_unique_sources(segments);
    let range_text =
        format_short_range_footer(&forecast.date_range.start, &forecast.date_range.end, offset_minutes);
    let right_footer = build_device_footer_label(footer, fallback_footer, offset_minutes);
    parts.push(format!(
        r##"<text x="56" y="1616" font-family="{font_family}" font-size="20" font-weight="500" fill="#555555">來源：{} · {}</text>"##,
        escape_xml(&sources_text),
        escape_xml(&range_text)
    ));
    parts.push(format!(
        r##"<text x="1180" y="1616" text-anchor="end" font-family="{font_family}" font-size="20" font-weight="500" fill="#555555">{}</text>"##,
        escape_xml(&right_footer)
    ));

    parts.join("\n")
}

/// Render a synthesized weather forecast into a high-contrast e-ink SVG string.
/// Mirrors `renderKindleWeatherSvg` in `apps/api/src/render/kindle-svg.ts`.
pub fn render_weather_svg(
    forecast: &SynthesizedForecastResponse,
    options: &WeatherRenderOptions,
) -> RenderedSvg {
    let spec = &options.spec;
    let font_family = options.font_family.as_str();

    if options.orientation == Orientation::Portrait {
        let fallback_footer = format!(
            "{} · {}×{}",
            spec.device_label, spec.portrait_width, spec.portrait_height
        );
        let body = render_portrait_content(
            forecast,
            font_family,
            options.footer.as_ref(),
            &fallback_footer,
            options.timezone_offset_minutes,
        );
        let fit = build_fitted_transform(
            BASE_PORTRAIT_WIDTH,
            BASE_PORTRAIT_HEIGHT,
            spec.portrait_width,
            spec.portrait_height,
        );
        return wrap_svg_for_device(body, spec, options.orientation, options.preview, fit);
    }

    let fallback_footer = format!(
        "{} · {}×{}",
        spec.device_label, spec.landscape_width, spec.landscape_height
    );
    let body = render_landscape_content(
        forecast,
        font_family,
        options.footer.as_ref(),
        &fallback_footer,
        options.timezone_offset_minutes,
    );
    let fit = build_fitted_transform(
        BASE_LANDSCAPE_WIDTH,
        BASE_LANDSCAPE_HEIGHT,
        spec.landscape_width,
        spec.landscape_height,
    );
    wrap_svg_for_device(body, spec, options.orientation, options.preview, fit)
}

#[allow(dead_code)]
fn _assert_types_used(_: Option<PrecipitationInfo>, _: Option<DateTime<Utc>>) {}
