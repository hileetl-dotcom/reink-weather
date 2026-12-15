use std::collections::BTreeMap;

use chrono::{DateTime, NaiveDateTime, TimeZone, Timelike};
use serde::Deserialize;

use crate::config::OpenMeteoConfig;
use crate::http::JsonFetcher;
use crate::model::{
    LocationRef, NormalizedForecastSlot, PrecipitationInfo, TemperatureRange, WeatherCondition,
};
use crate::time_utils::{format_epoch_ms_with_offset, round_1, round_2};

pub const OPEN_METEO_PROVIDER_ID: &str = "open-meteo";
pub const OPEN_METEO_DEFAULT_MODEL: &str = "best_match";
pub const OPEN_METEO_HOURLY_FIELDS: &str =
    "temperature_2m,apparent_temperature,precipitation_probability,precipitation,weather_code";

const WMO_LIGHT_DRIZZLE_CODE: i32 = 51;
const DRIZZLE_FILTER_MAX_POP: i32 = 30;
const THREE_HOURS_MS: i64 = 3 * 3600 * 1000;

#[derive(Debug, Deserialize)]
struct OpenMeteoErrorResponse {
    error: Option<bool>,
    reason: Option<String>,
}

#[derive(Debug, Deserialize)]
struct OpenMeteoForecastPayload {
    utc_offset_seconds: Option<i32>,
    hourly: OpenMeteoHourly,
}

#[derive(Debug, Deserialize)]
struct OpenMeteoHourly {
    time: Vec<String>,
    temperature_2m: Vec<Option<f64>>,
    #[serde(default)]
    apparent_temperature: Option<Vec<Option<f64>>>,
    #[serde(default)]
    precipitation_probability: Option<Vec<Option<f64>>>,
    #[serde(default)]
    precipitation: Option<Vec<Option<f64>>>,
    weather_code: Vec<Option<f64>>,
}

#[derive(Default)]
struct HourlyBucket {
    temps: Vec<f64>,
    apparents: Vec<f64>,
    probs: Vec<f64>,
    precip_amounts: Vec<f64>,
    weather_codes: Vec<f64>,
}

pub fn map_wmo_weather_code(code: i32) -> (WeatherCondition, &'static str) {
    match code {
        0 => (WeatherCondition::Clear, "晴朗"),
        1 => (WeatherCondition::Clear, "大致晴朗"),
        2 => (WeatherCondition::PartlyCloudy, "晴時多雲"),
        3 => (WeatherCondition::Cloudy, "陰天"),
        45 => (WeatherCondition::Fog, "有霧"),
        48 => (WeatherCondition::Fog, "凍霧"),
        51 => (WeatherCondition::Rain, "毛毛雨"),
        53 => (WeatherCondition::Rain, "細雨"),
        55 => (WeatherCondition::Rain, "濃毛毛雨"),
        56 => (WeatherCondition::Rain, "輕微凍毛毛雨"),
        57 => (WeatherCondition::Rain, "濃凍毛毛雨"),
        61 => (WeatherCondition::Rain, "小雨"),
        63 => (WeatherCondition::Rain, "中雨"),
        65 => (WeatherCondition::HeavyRain, "大雨"),
        66 => (WeatherCondition::Rain, "輕微凍雨"),
        67 => (WeatherCondition::HeavyRain, "強凍雨"),
        71 => (WeatherCondition::Rain, "小雪"),
        73 => (WeatherCondition::Rain, "中雪"),
        75 => (WeatherCondition::HeavyRain, "大雪"),
        77 => (WeatherCondition::Rain, "霰"),
        80 => (WeatherCondition::Rain, "短暫陣雨"),
        81 => (WeatherCondition::Rain, "陣雨"),
        82 => (WeatherCondition::HeavyRain, "強陣雨"),
        85 => (WeatherCondition::Rain, "短暫陣雪"),
        86 => (WeatherCondition::HeavyRain, "強陣雪"),
        95 => (WeatherCondition::Thunderstorm, "雷雨"),
        96 => (WeatherCondition::Thunderstorm, "雷雨伴小冰雹"),
        99 => (WeatherCondition::Thunderstorm, "雷雨伴大冰雹"),
        _ => (WeatherCondition::Unknown, "天氣變化"),
    }
}

pub fn build_open_meteo_url(location: &LocationRef, cfg: &OpenMeteoConfig) -> Result<String, String> {
    let lat = location
        .lat
        .filter(|v| v.is_finite() && (-90.0..=90.0).contains(v))
        .ok_or_else(|| format!("Open-Meteo requires valid lat for \"{}\"", location.name))?;
    let lon = location
        .lon
        .filter(|v| v.is_finite() && (-180.0..=180.0).contains(v))
        .ok_or_else(|| format!("Open-Meteo requires valid lon for \"{}\"", location.name))?;

    let base = cfg.base_url.trim_end_matches('/');
    let forecast_days = cfg.forecast_days.clamp(1, 16);
    let tz = if cfg.timezone.trim().is_empty() {
        "Asia/Taipei"
    } else {
        cfg.timezone.trim()
    };

    let mut url = format!(
        "{base}?latitude={lat}&longitude={lon}&hourly={}&timezone={}&forecast_days={forecast_days}",
        urlencoding::encode(OPEN_METEO_HOURLY_FIELDS),
        urlencoding::encode(tz)
    );
    let model = cfg.model.trim();
    if !model.is_empty() && model != OPEN_METEO_DEFAULT_MODEL {
        url.push_str("&models=");
        url.push_str(&urlencoding::encode(model));
    }
    Ok(url)
}

fn parse_hourly_timestamp_to_bucket_ms(raw_time: &str, utc_offset_seconds: i32) -> Result<i64, String> {
    let trimmed = raw_time.trim();
    for fmt in ["%Y-%m-%dT%H:%M", "%Y-%m-%dT%H:%M:%S"] {
        if let Ok(naive) = NaiveDateTime::parse_from_str(trimmed, fmt) {
            let bucket_hour = (naive.hour() / 3) * 3;
            let bucket_naive = naive
                .date()
                .and_hms_opt(bucket_hour, 0, 0)
                .ok_or_else(|| format!("Invalid Open-Meteo timestamp \"{raw_time}\""))?;
            let local_utc_ms = chrono::Utc.from_utc_datetime(&bucket_naive).timestamp_millis();
            return Ok(local_utc_ms - (utc_offset_seconds as i64) * 1000);
        }
    }

    if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
        let shifted = dt.timestamp_millis() + (utc_offset_seconds as i64) * 1000;
        let shifted_dt = DateTime::from_timestamp_millis(shifted)
            .ok_or_else(|| format!("Invalid Open-Meteo timestamp \"{raw_time}\""))?;
        let bucket_hour = (shifted_dt.hour() / 3) * 3;
        let bucket_naive = shifted_dt
            .date_naive()
            .and_hms_opt(bucket_hour, 0, 0)
            .ok_or_else(|| format!("Invalid Open-Meteo timestamp \"{raw_time}\""))?;
        let local_utc_ms = chrono::Utc.from_utc_datetime(&bucket_naive).timestamp_millis();
        return Ok(local_utc_ms - (utc_offset_seconds as i64) * 1000);
    }

    Err(format!("Invalid Open-Meteo hourly timestamp: \"{raw_time}\""))
}

fn estimate_fallback_probability(
    amount_mm: Option<f64>,
    condition: WeatherCondition,
    drizzle_max_mm: f64,
) -> f64 {
    if let Some(mm) = amount_mm {
        if mm >= 5.0 {
            return 80.0;
        }
        if mm >= 1.0 {
            return 65.0;
        }
        if mm >= drizzle_max_mm {
            return 45.0;
        }
        return 0.0;
    }
    match condition {
        WeatherCondition::Thunderstorm | WeatherCondition::HeavyRain => 75.0,
        WeatherCondition::Rain => 50.0,
        _ => 0.0,
    }
}

fn select_bucket_weather(
    weather_codes: &[f64],
    amount_mm: Option<f64>,
    probability: i32,
    probability_available: bool,
    drizzle_max_mm: f64,
) -> (WeatherCondition, &'static str) {
    if weather_codes.is_empty() {
        return (WeatherCondition::Unknown, "天氣變化");
    }

    let should_filter_light_drizzle = amount_mm.is_some_and(|mm| mm < drizzle_max_mm)
        && (!probability_available || probability < DRIZZLE_FILTER_MAX_POP);

    let mut best_condition = WeatherCondition::Unknown;
    let mut best_text = "天氣變化";
    let mut best_severity = -2;
    let mut best_code = -1;

    for &raw_code in weather_codes {
        let code = raw_code.round() as i32;
        let (condition, text) = if should_filter_light_drizzle && code == WMO_LIGHT_DRIZZLE_CODE {
            (WeatherCondition::Cloudy, "多雲")
        } else {
            map_wmo_weather_code(code)
        };
        let severity = condition.severity();
        if severity > best_severity || (severity == best_severity && code > best_code) {
            best_severity = severity;
            best_code = code;
            best_condition = condition;
            best_text = text;
        }
    }

    (best_condition, best_text)
}

pub fn parse_open_meteo_forecast(
    raw_payload: &serde_json::Value,
    location: &LocationRef,
    fetched_at: &str,
    drizzle_max_mm: f64,
) -> Result<Vec<NormalizedForecastSlot>, String> {
    if let Ok(err_resp) = serde_json::from_value::<OpenMeteoErrorResponse>(raw_payload.clone()) {
        if err_resp.error == Some(true) {
            return Err(format!(
                "Open-Meteo API error: {}",
                err_resp.reason.unwrap_or_else(|| "unknown reason".to_string())
            ));
        }
    }

    let payload: OpenMeteoForecastPayload = serde_json::from_value(raw_payload.clone())
        .map_err(|err| format!("Open-Meteo response schema validation failed: {err}"))?;

    let effective_drizzle = if drizzle_max_mm.is_finite() && drizzle_max_mm >= 0.0 {
        drizzle_max_mm
    } else {
        0.3
    };
    let utc_offset_seconds = payload.utc_offset_seconds.unwrap_or(8 * 3600);
    let hourly = &payload.hourly;

    let mut buckets: BTreeMap<i64, HourlyBucket> = BTreeMap::new();

    for (i, raw_time) in hourly.time.iter().enumerate() {
        let bucket_start_ms = parse_hourly_timestamp_to_bucket_ms(raw_time, utc_offset_seconds)?;
        let bucket = buckets.entry(bucket_start_ms).or_default();

        if let Some(Some(temp)) = hourly.temperature_2m.get(i) {
            if temp.is_finite() {
                bucket.temps.push(*temp);
            }
        }
        if let Some(Some(app)) = hourly.apparent_temperature.as_ref().and_then(|v| v.get(i)) {
            if app.is_finite() {
                bucket.apparents.push(*app);
            }
        }
        if let Some(Some(pop)) = hourly
            .precipitation_probability
            .as_ref()
            .and_then(|v| v.get(i))
        {
            if pop.is_finite() {
                bucket.probs.push(*pop);
            }
        }
        if let Some(Some(precip)) = hourly.precipitation.as_ref().and_then(|v| v.get(i)) {
            if precip.is_finite() {
                bucket.precip_amounts.push(precip.max(0.0));
            }
        }
        if let Some(Some(code)) = hourly.weather_code.get(i) {
            if code.is_finite() {
                bucket.weather_codes.push(*code);
            }
        }
    }

    let mut slots = Vec::new();
    for (bucket_start_ms, bucket) in buckets {
        if bucket.temps.is_empty() {
            continue;
        }

        let min_c = round_1(
            bucket
                .temps
                .iter()
                .copied()
                .fold(f64::INFINITY, f64::min),
        );
        let max_c = round_1(
            bucket
                .temps
                .iter()
                .copied()
                .fold(f64::NEG_INFINITY, f64::max),
        );
        let apparent_c = if bucket.apparents.is_empty() {
            None
        } else {
            let sum: f64 = bucket.apparents.iter().sum();
            Some(round_1(sum / (bucket.apparents.len() as f64)))
        };

        let amount_mm = if bucket.precip_amounts.is_empty() {
            None
        } else {
            let sum: f64 = bucket.precip_amounts.iter().sum();
            Some(round_2(sum))
        };

        let probability_available = !bucket.probs.is_empty();
        let raw_max_prob = if probability_available {
            bucket
                .probs
                .iter()
                .copied()
                .fold(f64::NEG_INFINITY, f64::max)
                .round()
                .clamp(0.0, 100.0) as i32
        } else {
            0
        };

        let (condition, text) = select_bucket_weather(
            &bucket.weather_codes,
            amount_mm,
            raw_max_prob,
            probability_available,
            effective_drizzle,
        );

        let probability = if probability_available {
            raw_max_prob as f64
        } else {
            estimate_fallback_probability(amount_mm, condition, effective_drizzle)
        };

        let start_time = format_epoch_ms_with_offset(bucket_start_ms, utc_offset_seconds);
        let end_time =
            format_epoch_ms_with_offset(bucket_start_ms + THREE_HOURS_MS, utc_offset_seconds);

        slots.push(NormalizedForecastSlot {
            provider: OPEN_METEO_PROVIDER_ID.to_string(),
            location_id: location.id.clone(),
            start_time,
            end_time,
            temperature: TemperatureRange {
                min_c,
                max_c,
                apparent_c,
            },
            precipitation: PrecipitationInfo {
                probability,
                amount_mm,
                probability_available: if probability_available {
                    None
                } else {
                    Some(false)
                },
            },
            weather_code: condition,
            weather_text: text.to_string(),
            extras: None,
            fetched_at: fetched_at.to_string(),
        });
    }

    if slots.is_empty() {
        return Err("Open-Meteo response contained no valid hourly temperature data".to_string());
    }

    Ok(slots)
}

pub fn fetch_open_meteo_forecast(
    http: &dyn JsonFetcher,
    location: &LocationRef,
    cfg: &OpenMeteoConfig,
    fetched_at: &str,
) -> Result<Vec<NormalizedForecastSlot>, String> {
    let url = build_open_meteo_url(location, cfg)?;
    let raw_json = http.get_json(&url, &[])?;
    parse_open_meteo_forecast(&raw_json, location, fetched_at, cfg.drizzle_max_mm)
}
