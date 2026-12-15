use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use chrono::{DateTime, Utc};
use serde::Deserialize;

use reink_standalone::config::{
    DevicePlatform, SCHEDULE_SYNC_SCHEMA_VERSION, ScheduleEventSnapshot, ScheduleSyncSnapshot,
    StandaloneConfig, StandaloneLocationConfig,
};
use reink_standalone::daemon::{fetch_and_synthesize_forecast_with_fetcher, reload_config_in_place};
use reink_standalone::http::JsonFetcher;
use reink_standalone::kobo::AgentLogger;
use reink_standalone::model::SegmentSourceType;
use reink_standalone::platform::{
    ConfigReloadWatcher, create_platform_backend, perform_platform_safe_restore,
};
use reink_standalone::render::weather_svg::{WeatherRenderOptions, render_weather_svg};
use reink_standalone::render::{DisplaySpec, Orientation};
use reink_standalone::schedule_resolver::{
    MAX_UNIQUE_LOCATIONS_PER_CYCLE, resolve_schedule_segments,
    resolve_schedule_segments_with_labels,
};
use reink_standalone::providers::fetch_providers_for_locations;
use reink_standalone::time_utils::parse_rfc3339_ms;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ScheduleFixtureFile {
    schema_version: u32,
    cases: Vec<ScheduleFixtureCase>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ScheduleFixtureCase {
    id: String,
    window: FixtureWindow,
    config_location: StandaloneLocationConfig,
    override_location: Option<StandaloneLocationConfig>,
    events: Vec<ScheduleEventSnapshot>,
    expected: FixtureExpected,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FixtureWindow {
    start_time: String,
    end_time: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FixtureExpected {
    resolved_by: String,
    segments: Vec<FixtureExpectedSegment>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FixtureExpectedSegment {
    location_id: String,
    location_name: String,
    source_type: SegmentSourceType,
    matched_event_id: Option<String>,
    matched_event_title: Option<String>,
    start_time: String,
    end_time: String,
}

fn unique_tmp_dir(tag: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system time")
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("reink-sched-sync-{tag}-{nanos}"));
    fs::create_dir_all(&dir).expect("create tmp dir");
    dir
}

fn make_loc(
    id: &str,
    name: &str,
    country_code: &str,
    county: &str,
    township: Option<&str>,
    lat: f64,
    lon: f64,
    dataset: Option<&str>,
) -> StandaloneLocationConfig {
    StandaloneLocationConfig {
        id: id.to_string(),
        name: name.to_string(),
        country_code: country_code.to_string(),
        county: county.to_string(),
        township: township.map(str::to_string),
        lat,
        lon,
        cwa_dataset_3_day: dataset.map(str::to_string),
    }
}

struct MockFetcher {
    calls: Mutex<Vec<String>>,
    cwa_taipei_json: serde_json::Value,
    cwa_36h_json: serde_json::Value,
    open_meteo_json: serde_json::Value,
}

impl MockFetcher {
    fn from_repo_fixtures() -> Self {
        let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../packages/core/tests/fixtures");
        let cwa_taipei_json: serde_json::Value = serde_json::from_str(
            &fs::read_to_string(base.join("cwa-f-d0047-061-taipei.json"))
                .expect("read cwa taipei fixture"),
        )
        .expect("parse cwa taipei fixture");
        let cwa_36h_json: serde_json::Value = serde_json::from_str(
            &fs::read_to_string(base.join("cwa-f-c0032-001.json")).expect("read cwa 36h fixture"),
        )
        .expect("parse cwa 36h fixture");
        let open_meteo_json: serde_json::Value = serde_json::from_str(
            &fs::read_to_string(base.join("open-meteo-taipei.json"))
                .expect("read open-meteo fixture"),
        )
        .expect("parse open-meteo fixture");
        Self {
            calls: Mutex::new(Vec::new()),
            cwa_taipei_json,
            cwa_36h_json,
            open_meteo_json,
        }
    }

    fn recorded_calls(&self) -> Vec<String> {
        self.calls.lock().expect("lock").clone()
    }
}

impl JsonFetcher for MockFetcher {
    fn get_json(&self, url: &str, _headers: &[(&str, &str)]) -> Result<serde_json::Value, String> {
        self.calls.lock().expect("lock").push(url.to_string());
        if url.contains("F-D0047-061") {
            return Ok(self.cwa_taipei_json.clone());
        }
        if url.contains("F-C0032-001") {
            return Ok(self.cwa_36h_json.clone());
        }
        if url.contains("open-meteo") {
            return Ok(self.open_meteo_json.clone());
        }
        Err(format!("Unexpected URL in mock fetcher: {url}"))
    }
}

#[test]
fn matches_all_shared_ts_rust_schedule_resolution_fixtures() {
    let fixture_path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../packages/core/tests/fixtures/schedule-resolution-cases.json");
    let raw = fs::read_to_string(&fixture_path)
        .unwrap_or_else(|err| panic!("Failed to read {}: {err}", fixture_path.display()));
    let fixture: ScheduleFixtureFile =
        serde_json::from_str(&raw).expect("deserialize schedule-resolution-cases.json");

    assert_eq!(fixture.schema_version, 1);
    assert!(fixture.cases.len() >= 6);

    for case in &fixture.cases {
        let start_ms = parse_rfc3339_ms(&case.window.start_time).expect("valid startTime");
        let end_ms = parse_rfc3339_ms(&case.window.end_time).expect("valid endTime");

        let snapshot = ScheduleSyncSnapshot {
            schema_version: SCHEDULE_SYNC_SCHEMA_VERSION,
            synced_at: "2026-12-15T06:00:00+08:00".to_string(),
            horizon_days: Some(14),
            override_location: case.override_location.clone(),
            events: case.events.clone(),
        };

        let result = resolve_schedule_segments_with_labels(
            &case.config_location,
            Some(&snapshot),
            start_ms,
            end_ms,
            Some(&case.window.start_time),
            Some(&case.window.end_time),
            MAX_UNIQUE_LOCATIONS_PER_CYCLE,
        );

        assert_eq!(
            result.resolved_by, case.expected.resolved_by,
            "resolvedBy mismatch in case {}",
            case.id
        );
        assert_eq!(
            result.segments.len(),
            case.expected.segments.len(),
            "segment count mismatch in case {}",
            case.id
        );

        for (i, (actual, expected)) in result
            .segments
            .iter()
            .zip(case.expected.segments.iter())
            .enumerate()
        {
            assert_eq!(actual.location.id, expected.location_id, "case {} seg {i}", case.id);
            assert_eq!(actual.location.name, expected.location_name, "case {} seg {i}", case.id);
            assert_eq!(actual.source_type, expected.source_type, "case {} seg {i}", case.id);
            assert_eq!(
                actual.matched_event_id, expected.matched_event_id,
                "case {} seg {i}",
                case.id
            );
            assert_eq!(
                actual.matched_event_title, expected.matched_event_title,
                "case {} seg {i}",
                case.id
            );
            assert_eq!(actual.start_time, expected.start_time, "case {} seg {i}", case.id);
            assert_eq!(actual.end_time, expected.end_time, "case {} seg {i}", case.id);
        }
    }
}

#[test]
fn enforces_max_four_unique_locations_battery_guardrail() {
    let default_loc = make_loc(
        "tw-taipei-daan",
        "臺北市大安區",
        "TW",
        "臺北市",
        Some("大安區"),
        25.0264,
        121.5435,
        Some("F-D0047-061"),
    );

    // 5 distinct schedule locations covering the entire 10h window (no default gap)
    let events: Vec<ScheduleEventSnapshot> = [
        ("evt-1", "地點1", "tw-loc-1", "桃園市", "08:00:00", "10:00:00"),
        ("evt-2", "地點2", "tw-loc-2", "新竹市", "10:00:00", "12:00:00"),
        ("evt-3", "地點3", "tw-loc-3", "苗栗縣", "12:00:00", "14:00:00"),
        ("evt-4", "地點4", "tw-loc-4", "臺中市", "14:00:00", "16:00:00"),
        ("evt-5", "地點5", "tw-loc-5", "高雄市", "16:00:00", "18:00:00"),
    ]
    .into_iter()
    .map(|(id, title, loc_id, name, s, e)| ScheduleEventSnapshot {
        id: id.to_string(),
        title: title.to_string(),
        start_time: format!("2026-12-15T{s}+08:00"),
        end_time: format!("2026-12-15T{e}+08:00"),
        updated_at: Some("2026-12-15T07:00:00+08:00".to_string()),
        location: make_loc(loc_id, name, "TW", name, None, 24.0, 121.0, None),
    })
    .collect();

    let snapshot = ScheduleSyncSnapshot {
        schema_version: SCHEDULE_SYNC_SCHEMA_VERSION,
        synced_at: "2026-12-15T07:00:00+08:00".to_string(),
        horizon_days: Some(14),
        override_location: None,
        events,
    };

    let start_ms = parse_rfc3339_ms("2026-12-15T08:00:00+08:00").unwrap();
    let end_ms = parse_rfc3339_ms("2026-12-15T18:00:00+08:00").unwrap();
    let out = resolve_schedule_segments(
        &default_loc,
        Some(&snapshot),
        start_ms,
        end_ms,
        MAX_UNIQUE_LOCATIONS_PER_CYCLE,
    );

    assert_eq!(out.unique_locations.len(), 4);
    assert_eq!(out.capped_event_count, 2);
    assert_eq!(out.resolved_by, "mixed");
    // Earliest 3 schedule locations preserved, last 2 downgraded & merged into 1 default segment
    assert_eq!(out.segments.len(), 4);
    assert_eq!(out.segments[0].location.id, "tw-loc-1");
    assert_eq!(out.segments[1].location.id, "tw-loc-2");
    assert_eq!(out.segments[2].location.id, "tw-loc-3");
    assert_eq!(out.segments[3].location.id, "tw-taipei-daan");
    assert_eq!(out.segments[3].source_type, SegmentSourceType::Default);
    assert_eq!(out.segments[3].start_time, "2026-12-15T14:00:00+08:00");
    assert_eq!(out.segments[3].end_time, "2026-12-15T18:00:00+08:00");
}

#[test]
fn caches_same_county_cwa_dataset_and_skips_cwa_for_overseas_locations() {
    let mut cfg = StandaloneConfig::parse_json(include_str!("../config.example.json"))
        .expect("example config");
    cfg.providers.cwa.enabled = true;
    cfg.providers.cwa.api_key = "CWA-TEST-CACHE-KEY".to_string();
    cfg.providers.open_meteo.enabled = true;

    let daan = make_loc(
        "tw-taipei-daan",
        "臺北市大安區",
        "TW",
        "臺北市",
        Some("大安區"),
        25.0264,
        121.5435,
        Some("F-D0047-061"),
    );
    let beitou = make_loc(
        "tw-taipei-beitou",
        "臺北市北投區",
        "TW",
        "臺北市",
        Some("北投區"),
        25.1321,
        121.5015,
        Some("F-D0047-061"),
    );
    let tokyo = make_loc(
        "jp-tokyo-shibuya",
        "東京澀谷",
        "JP",
        "Tokyo",
        None,
        35.6595,
        139.7004,
        None,
    );

    let fetcher = MockFetcher::from_repo_fixtures();
    let now = DateTime::parse_from_rfc3339("2026-12-11T08:00:00+08:00")
        .unwrap()
        .with_timezone(&Utc);

    // Include duplicate `daan` to verify location deduplication too
    let outcomes_map =
        fetch_providers_for_locations(&cfg, &[daan.clone(), beitou.clone(), daan, tokyo], &fetcher, now);

    assert_eq!(outcomes_map.len(), 3);

    // Both Taipei townships succeed with CWA + Open-Meteo
    let daan_outcomes = outcomes_map.get("tw-taipei-daan").expect("daan outcomes");
    assert!(daan_outcomes.iter().any(|o| o.provider_id == "cwa" && o.ok && !o.slots.is_empty()));
    assert!(daan_outcomes
        .iter()
        .any(|o| o.provider_id == "open-meteo" && o.ok && !o.slots.is_empty()));

    let beitou_outcomes = outcomes_map.get("tw-taipei-beitou").expect("beitou outcomes");
    assert!(beitou_outcomes.iter().any(|o| o.provider_id == "cwa" && o.ok && !o.slots.is_empty()));
    assert!(beitou_outcomes
        .iter()
        .any(|o| o.provider_id == "open-meteo" && o.ok && !o.slots.is_empty()));

    // Overseas location skips CWA completely and only runs Open-Meteo
    let tokyo_outcomes = outcomes_map.get("jp-tokyo-shibuya").expect("tokyo outcomes");
    assert_eq!(tokyo_outcomes.len(), 1);
    assert_eq!(tokyo_outcomes[0].provider_id, "open-meteo");
    assert!(tokyo_outcomes[0].ok);

    // Verify F-D0047-061 was requested ONLY ONCE across 大安區 & 北投區!
    let calls = fetcher.recorded_calls();
    let cwa_calls: Vec<&String> = calls.iter().filter(|u| u.contains("F-D0047-061")).collect();
    assert_eq!(
        cwa_calls.len(),
        1,
        "Expected exactly 1 CWA F-D0047-061 fetch for same-county cache, got: {cwa_calls:?}"
    );
    let om_calls: Vec<&String> = calls.iter().filter(|u| u.contains("open-meteo")).collect();
    assert_eq!(om_calls.len(), 3, "Expected 3 Open-Meteo fetches (deduped)");
}

#[test]
fn synthesizes_and_renders_cross_region_schedule_and_handles_corrupted_schedule_safely() {
    let dir = unique_tmp_dir("cross-region-render");
    let sched_path = dir.join("schedule.json");

    let mut cfg = StandaloneConfig::parse_json(include_str!("../config.example.json"))
        .expect("example config");
    cfg.providers.cwa.enabled = false;
    cfg.providers.open_meteo.enabled = true;
    cfg.providers.primary_provider_id = None;
    cfg.sync.schedule_file = Some(sched_path.display().to_string());

    // Open-Meteo fixture covers 2026-12-13T00:00..2026-12-13T23:00+08:00
    let now = DateTime::parse_from_rfc3339("2026-12-13T06:00:00+08:00")
        .unwrap()
        .with_timezone(&Utc);

    let snapshot = ScheduleSyncSnapshot {
        schema_version: SCHEDULE_SYNC_SCHEMA_VERSION,
        synced_at: "2026-12-13T05:30:00+08:00".to_string(),
        horizon_days: Some(14),
        override_location: Some(make_loc(
            "tw-taipei-daan",
            "臺北市大安區",
            "TW",
            "臺北市",
            Some("大安區"),
            25.0264,
            121.5435,
            Some("F-D0047-061"),
        )),
        events: vec![ScheduleEventSnapshot {
            id: "evt-hsinchu".to_string(),
            title: "新竹客戶季度技術評審會議超長標題測試".to_string(),
            start_time: "2026-12-13T12:00:00+08:00".to_string(),
            end_time: "2026-12-13T15:00:00+08:00".to_string(),
            updated_at: Some("2026-12-13T05:00:00+08:00".to_string()),
            location: make_loc(
                "tw-hsinchu-east",
                "新竹市東區",
                "TW",
                "新竹市",
                Some("東區"),
                24.8039,
                120.9968,
                Some("F-D0047-053"),
            ),
        }],
    };
    fs::write(
        &sched_path,
        serde_json::to_string_pretty(&snapshot).expect("serialize schedule"),
    )
    .expect("write schedule");

    let fetcher = MockFetcher::from_repo_fixtures();
    let (forecast, _) =
        fetch_and_synthesize_forecast_with_fetcher(&cfg, &fetcher, now, None)
            .expect("multi-target synthesis");

    assert_eq!(forecast.resolved_by, "mixed");
    assert_eq!(forecast.summary.location_label, "臺北市大安區 → 新竹市東區");
    assert!(
        forecast
            .segments
            .iter()
            .any(|s| s.source_type == SegmentSourceType::Schedule
                && s.matched_event_title.as_deref() == Some("新竹客戶季度技術評審會議超長標題測試"))
    );

    // Verify SVG renders mixed badge, cross-region title, and schedule event subtitle cleanly
    let svg_doc = render_weather_svg(&forecast, &WeatherRenderOptions::default());
    assert!(svg_doc.svg.contains("行程＋預設"));
    assert!(svg_doc.svg.contains("臺北市大安區 → 新竹市東區"));
    assert!(svg_doc.svg.contains("新竹客戶"));

    // Corrupt schedule.json -> must gracefully fall back to config.json static location without error
    fs::write(&sched_path, "{ not valid json !!!").expect("write corrupted schedule");
    let (fallback_forecast, _) =
        fetch_and_synthesize_forecast_with_fetcher(&cfg, &fetcher, now, None)
            .expect("corrupted schedule should fall back safely");
    assert_eq!(fallback_forecast.resolved_by, "default");
    assert_eq!(fallback_forecast.summary.location_label, "臺北市大安區");

    // Unsupported schemaVersion -> must also fall back safely
    fs::write(
        &sched_path,
        r#"{"schemaVersion":99,"syncedAt":"2026-12-11T05:30:00+08:00","events":[]}"#,
    )
    .expect("write future schema");
    let (fallback_v99, _) =
        fetch_and_synthesize_forecast_with_fetcher(&cfg, &fetcher, now, None)
            .expect("unsupported schemaVersion should fall back safely");
    assert_eq!(fallback_v99.resolved_by, "default");

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn hot_reload_logs_schedule_and_safe_restore_removes_schedule_file() {
    let dir = unique_tmp_dir("reload-and-restore");
    let cfg_path = dir.join("config.json");
    let sched_path = dir.join("schedule.json");
    let flag_path = dir.join("reink-restore");
    let log_path = dir.join("standalone.log");

    let mut cfg = StandaloneConfig::parse_json(include_str!("../config.example.json"))
        .expect("example config");
    cfg.device.platform = Some(DevicePlatform::Kindle);
    cfg.device.profile_id = "kindle-pw5".to_string();
    cfg.providers.cwa.api_key = "CWA-RESTORE-SCHED-KEY".to_string();
    cfg.boot_guard.restore_flag_path = flag_path.display().to_string();
    cfg.sync.schedule_file = Some(sched_path.display().to_string());

    fs::write(&cfg_path, serde_json::to_string_pretty(&cfg).unwrap()).expect("write cfg");
    fs::write(
        &sched_path,
        r#"{
            "schemaVersion": 1,
            "syncedAt": "2026-12-15T09:00:00+08:00",
            "horizonDays": 14,
            "overrideLocation": {
                "id": "tw-taichung-xitun",
                "name": "臺中市西屯區",
                "countryCode": "TW",
                "county": "臺中市",
                "township": "西屯區",
                "lat": 24.1632,
                "lon": 120.6406,
                "cwaDataset3Day": "F-D0047-073"
            },
            "events": []
        }"#,
    )
    .expect("write schedule");

    let logger = AgentLogger::new(
        Some(log_path.clone()),
        Some("CWA-RESTORE-SCHED-KEY".to_string()),
        480,
        false,
    );
    let mut spec = DisplaySpec::from_dimensions(
        cfg.device.width,
        cfg.device.height,
        &cfg.device.profile_id,
        None,
    );
    let mut orientation = Orientation::LandscapeRight;
    let mut watcher =
        ConfigReloadWatcher::new(cfg_path.clone(), Some(cfg.effective_schedule_file()), true);

    assert!(reload_config_in_place(
        &cfg_path,
        &mut cfg,
        &mut spec,
        &mut orientation,
        false,
        &mut watcher,
        "schedule_modified",
        &logger,
    ));

    let log_after_reload = fs::read_to_string(&log_path).expect("read log");
    assert!(log_after_reload.contains("SCHEDULE_RELOADED"));
    assert!(log_after_reload.contains("臺中市西屯區"));

    // Safe restore must remove schedule.json AND wipe CWA key
    let mut backend = create_platform_backend(DevicePlatform::Kindle, Some(&cfg));
    let report = perform_platform_safe_restore(
        &cfg_path,
        Some(&cfg),
        backend.as_mut(),
        "privacy_restore",
        false,
        true,
        &logger,
    );

    assert!(report.cwa_api_key_wiped);
    assert!(report.schedule_removed);
    assert!(!sched_path.exists(), "schedule.json must be deleted on restore");

    let _ = fs::remove_dir_all(&dir);
}
