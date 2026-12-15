use chrono::{DateTime, FixedOffset, NaiveDateTime, TimeZone, Utc};

pub const TAIPEI_OFFSET_SECONDS: i32 = 8 * 3600;

pub fn taipei_offset() -> FixedOffset {
    FixedOffset::east_opt(TAIPEI_OFFSET_SECONDS).expect("valid +08:00 offset")
}

pub fn format_taipei_iso(dt: DateTime<Utc>) -> String {
    format_epoch_ms_with_offset(dt.timestamp_millis(), TAIPEI_OFFSET_SECONDS)
}

pub fn format_epoch_ms_with_offset(epoch_ms: i64, offset_seconds: i32) -> String {
    let offset = FixedOffset::east_opt(offset_seconds).unwrap_or_else(taipei_offset);
    let dt = DateTime::<Utc>::from_timestamp_millis(epoch_ms)
        .unwrap_or_else(|| DateTime::<Utc>::from_timestamp(0, 0).expect("unix epoch"))
        .with_timezone(&offset);
    dt.format("%Y-%m-%dT%H:%M:%S%:z").to_string()
}

pub fn parse_rfc3339_ms(raw: &str) -> Result<i64, String> {
    let trimmed = raw.trim();
    DateTime::parse_from_rfc3339(trimmed)
        .map(|dt| dt.timestamp_millis())
        .map_err(|err| format!("Invalid RFC3339 timestamp \"{trimmed}\": {err}"))
}

/// Normalize CWA local datetime ("2026-12-11 12:00:00" or "2026-12-11T12:00:00") or ISO8601+TZ into RFC3339 (+08:00).
pub fn normalize_cwa_timestamp(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
        let _ = dt;
        return Ok(trimmed.to_string());
    }

    for fmt in ["%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S"] {
        if let Ok(naive) = NaiveDateTime::parse_from_str(trimmed, fmt) {
            let offset = taipei_offset();
            let dt = offset
                .from_local_datetime(&naive)
                .single()
                .ok_or_else(|| format!("Ambiguous CWA timestamp \"{trimmed}\""))?;
            return Ok(dt.format("%Y-%m-%dT%H:%M:%S%:z").to_string());
        }
    }

    Err(format!("Invalid CWA timestamp format: \"{trimmed}\""))
}

pub fn round_1(value: f64) -> f64 {
    (value * 10.0).round() / 10.0
}

pub fn round_2(value: f64) -> f64 {
    (value * 100.0).round() / 100.0
}

/// Normalize Taiwanese county/township spelling: 台 -> 臺
pub fn normalize_taiwan_name(raw: &str) -> String {
    raw.trim().replace('台', "臺")
}
