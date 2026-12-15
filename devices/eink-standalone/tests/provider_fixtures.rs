use std::fs;
use std::path::Path;

use reink_standalone::model::{LocationRef, WeatherCondition};
use reink_standalone::providers::cwa::{parse_cwa_36h_forecast, parse_cwa_township_3day_forecast};
use reink_standalone::providers::open_meteo::parse_open_meteo_forecast;

fn load_fixture_json(filename: &str) -> serde_json::Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../packages/core/tests/fixtures")
        .join(filename);
    let raw = fs::read_to_string(&path)
        .unwrap_or_else(|err| panic!("Failed to read {}: {err}", path.display()));
    serde_json::from_str(&raw).expect("valid JSON fixture")
}

#[test]
fn parses_shared_open_meteo_taipei_fixture() {
    let payload = load_fixture_json("open-meteo-taipei.json");
    let location = LocationRef {
        id: "tw-taipei-daan".to_string(),
        name: "臺北市大安區".to_string(),
        country_code: "TW".to_string(),
        county: "臺北市".to_string(),
        township: Some("大安區".to_string()),
        lat: Some(25.0264),
        lon: Some(121.5435),
    };

    let slots = parse_open_meteo_forecast(&payload, &location, "2026-12-13T08:00:00+08:00", 0.3)
        .expect("should parse open-meteo fixture");
    assert!(!slots.is_empty());
    assert_eq!(slots[0].provider, "open-meteo");
    assert_eq!(slots[0].location_id, "tw-taipei-daan");
    for slot in &slots {
        assert!(slot.temperature.min_c <= slot.temperature.max_c);
        assert!((0.0..=100.0).contains(&slot.precipitation.probability));
    }
}

#[test]
fn parses_shared_cwa_36h_fixture() {
    let payload = load_fixture_json("cwa-f-c0032-001.json");
    let location = LocationRef {
        id: "tw-taipei".to_string(),
        name: "臺北市".to_string(),
        country_code: "TW".to_string(),
        county: "臺北市".to_string(),
        township: None,
        lat: Some(25.033),
        lon: Some(121.5654),
    };

    let slots = parse_cwa_36h_forecast(&payload, &location, "2026-12-11T12:00:00+08:00")
        .expect("should parse CWA F-C0032-001 fixture");
    assert_eq!(slots.len(), 3);
    assert_eq!(slots[0].provider, "cwa");
    for slot in &slots {
        assert_ne!(slot.weather_code, WeatherCondition::Unknown);
        assert!(slot.temperature.min_c <= slot.temperature.max_c);
    }
}

#[test]
fn parses_shared_cwa_township_3day_fixture() {
    let payload = load_fixture_json("cwa-f-d0047-061-taipei.json");
    let location = LocationRef {
        id: "tw-taipei-daan".to_string(),
        name: "臺北市大安區".to_string(),
        country_code: "TW".to_string(),
        county: "臺北市".to_string(),
        township: Some("大安區".to_string()),
        lat: Some(25.0264),
        lon: Some(121.5435),
    };

    let slots = parse_cwa_township_3day_forecast(&payload, &location, "2026-12-11T12:00:00+08:00")
        .expect("should parse CWA F-D0047-061 fixture");
    assert!(!slots.is_empty());
    assert_eq!(slots[0].provider, "cwa");
    for slot in &slots {
        assert!(slot.temperature.min_c <= slot.temperature.max_c);
        assert!((0.0..=100.0).contains(&slot.precipitation.probability));
    }
}
