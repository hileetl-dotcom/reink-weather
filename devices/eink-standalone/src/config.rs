use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::model::{LocationRef, SummaryMode};
use crate::time_utils::parse_rfc3339_ms;

pub const CONFIG_SCHEMA_VERSION: u32 = 1;
pub const SCHEDULE_SYNC_SCHEMA_VERSION: u32 = 1;

/// Hardware platform backend selector for the unified ARMv7 standalone binary.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum DevicePlatform {
    #[default]
    Kobo,
    Kindle,
}

impl DevicePlatform {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Kobo => "kobo",
            Self::Kindle => "kindle",
        }
    }

    pub fn display_name(&self) -> &'static str {
        match self {
            Self::Kobo => "Kobo",
            Self::Kindle => "Kindle",
        }
    }

    /// Only Kobo supports non-invasive `udev` cold-boot autostart.
    /// Kindle uses safe resident mode (zero rootfs edits; reboot restores stock UI).
    pub fn supports_autostart(&self) -> bool {
        matches!(self, Self::Kobo)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StandaloneConfig {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub device: DeviceConfig,
    pub location: StandaloneLocationConfig,
    #[serde(default)]
    pub providers: ProvidersConfig,
    #[serde(default)]
    pub display: DisplayConfig,
    #[serde(default)]
    pub schedule: ScheduleConfig,
    #[serde(default)]
    pub boot_guard: BootGuardConfig,
    /// Optional hot-reload & future USB-awake schedule sync configuration.
    #[serde(default)]
    pub sync: SyncConfig,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceConfig {
    /// Explicit hardware platform (`"kobo"` | `"kindle"`).
    /// When omitted, inferred from `profileId` (`kindle-*` => Kindle, otherwise Kobo).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform: Option<DevicePlatform>,
    #[serde(default = "default_profile_id")]
    pub profile_id: String,
    #[serde(default = "default_width")]
    pub width: u32,
    #[serde(default = "default_height")]
    pub height: u32,
    #[serde(default = "default_orientation")]
    pub orientation: String,
    #[serde(default = "default_fbink_bin")]
    pub fbink_bin: String,
    #[serde(default = "default_ntx_io_bin")]
    pub ntx_io_bin: String,
    #[serde(default = "default_font_paths")]
    pub font_paths: Vec<String>,
    #[serde(default)]
    pub frontlight_level: Option<u8>,
    #[serde(default)]
    pub warmth_level: Option<u8>,
}

impl DeviceConfig {
    /// Resolve effective platform: explicit `device.platform` takes precedence,
    /// otherwise infer from `profileId` for ergonomic backwards compatibility.
    pub fn effective_platform(&self) -> DevicePlatform {
        if let Some(p) = self.platform {
            return p;
        }
        if self
            .profile_id
            .trim()
            .to_ascii_lowercase()
            .starts_with("kindle")
        {
            DevicePlatform::Kindle
        } else {
            DevicePlatform::Kobo
        }
    }
}

impl Default for DeviceConfig {
    fn default() -> Self {
        Self {
            platform: None,
            profile_id: default_profile_id(),
            width: default_width(),
            height: default_height(),
            orientation: default_orientation(),
            fbink_bin: default_fbink_bin(),
            ntx_io_bin: default_ntx_io_bin(),
            font_paths: default_font_paths(),
            frontlight_level: None,
            warmth_level: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StandaloneLocationConfig {
    pub id: String,
    pub name: String,
    #[serde(default = "default_country_code")]
    pub country_code: String,
    #[serde(default)]
    pub county: String,
    #[serde(default)]
    pub township: Option<String>,
    pub lat: f64,
    pub lon: f64,
    /// Pre-resolved CWA 3-day township dataset ID (e.g. "F-D0047-061" for Taipei City).
    /// Provided at deploy time so the Rust binary doesn't duplicate the 368-township table (ADR-012).
    #[serde(default)]
    pub cwa_dataset_3_day: Option<String>,
}

impl StandaloneLocationConfig {
    pub fn is_valid(&self) -> bool {
        !self.id.trim().is_empty()
            && !self.name.trim().is_empty()
            && self.lat.is_finite()
            && (-90.0..=90.0).contains(&self.lat)
            && self.lon.is_finite()
            && (-180.0..=180.0).contains(&self.lon)
    }

    pub fn to_location_ref(&self) -> LocationRef {
        LocationRef {
            id: self.id.clone(),
            name: self.name.clone(),
            country_code: self.country_code.clone(),
            county: self.county.clone(),
            township: self.township.clone(),
            lat: Some(self.lat),
            lon: Some(self.lon),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProvidersConfig {
    #[serde(default = "default_primary_provider_id")]
    pub primary_provider_id: Option<String>,
    #[serde(default)]
    pub open_meteo: OpenMeteoConfig,
    #[serde(default)]
    pub cwa: CwaConfig,
}

impl Default for ProvidersConfig {
    fn default() -> Self {
        Self {
            primary_provider_id: default_primary_provider_id(),
            open_meteo: OpenMeteoConfig::default(),
            cwa: CwaConfig::default(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenMeteoConfig {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_open_meteo_base_url")]
    pub base_url: String,
    #[serde(default = "default_open_meteo_model")]
    pub model: String,
    #[serde(default = "default_drizzle_max_mm")]
    pub drizzle_max_mm: f64,
    #[serde(default = "default_forecast_days")]
    pub forecast_days: u8,
    #[serde(default = "default_timezone")]
    pub timezone: String,
}

impl Default for OpenMeteoConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            base_url: default_open_meteo_base_url(),
            model: default_open_meteo_model(),
            drizzle_max_mm: default_drizzle_max_mm(),
            forecast_days: default_forecast_days(),
            timezone: default_timezone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CwaConfig {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default = "default_cwa_base_url")]
    pub base_url: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default = "default_cwa_36h_dataset")]
    pub fallback_dataset_36h: String,
}

impl Default for CwaConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            base_url: default_cwa_base_url(),
            api_key: String::new(),
            fallback_dataset_36h: default_cwa_36h_dataset(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayConfig {
    #[serde(default = "default_forecast_hours")]
    pub forecast_hours: u16,
    #[serde(default = "default_summary_mode")]
    pub summary_mode: SummaryMode,
    #[serde(default = "default_switch_to_tomorrow_hour")]
    pub switch_to_tomorrow_hour: u8,
    #[serde(default = "default_overnight_end_hour")]
    pub overnight_end_hour: u8,
}

impl Default for DisplayConfig {
    fn default() -> Self {
        Self {
            forecast_hours: default_forecast_hours(),
            summary_mode: default_summary_mode(),
            switch_to_tomorrow_hour: default_switch_to_tomorrow_hour(),
            overnight_end_hour: default_overnight_end_hour(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduleConfig {
    #[serde(default = "default_refresh_interval_seconds")]
    pub refresh_interval_seconds: u32,
    #[serde(default = "default_true")]
    pub night_sleep_enabled: bool,
    #[serde(default = "default_night_start_hour")]
    pub night_start_hour: u8,
    #[serde(default = "default_night_end_hour")]
    pub night_end_hour: u8,
    #[serde(default = "default_timezone_offset_minutes")]
    pub timezone_offset_minutes: i32,
}

impl Default for ScheduleConfig {
    fn default() -> Self {
        Self {
            refresh_interval_seconds: default_refresh_interval_seconds(),
            night_sleep_enabled: true,
            night_start_hour: default_night_start_hour(),
            night_end_hour: default_night_end_hour(),
            timezone_offset_minutes: default_timezone_offset_minutes(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BootGuardConfig {
    #[serde(default = "default_countdown_seconds")]
    pub countdown_seconds: u32,
    #[serde(default = "default_countdown_step_seconds")]
    pub countdown_step_seconds: u32,
    #[serde(default = "default_restore_hold_seconds")]
    pub restore_hold_seconds: u32,
    #[serde(default = "default_enter_now_min_press_ms")]
    pub enter_now_min_press_ms: u32,
    #[serde(default = "default_restore_flag_path")]
    pub restore_flag_path: String,
    #[serde(default = "default_touch_device")]
    pub touch_device: String,
    #[serde(default)]
    pub touch_swap_axes: Option<bool>,
    #[serde(default)]
    pub touch_mirror_x: Option<bool>,
    #[serde(default)]
    pub touch_mirror_y: Option<bool>,
    #[serde(default)]
    pub touch_max_x: Option<i32>,
    #[serde(default)]
    pub touch_max_y: Option<i32>,
    #[serde(default = "default_udev_rule_path")]
    pub udev_rule_path: String,
    #[serde(default = "default_boot_script_path")]
    pub boot_script_path: String,
}

impl Default for BootGuardConfig {
    fn default() -> Self {
        Self {
            countdown_seconds: default_countdown_seconds(),
            countdown_step_seconds: default_countdown_step_seconds(),
            restore_hold_seconds: default_restore_hold_seconds(),
            enter_now_min_press_ms: default_enter_now_min_press_ms(),
            restore_flag_path: default_restore_flag_path(),
            touch_device: default_touch_device(),
            touch_swap_axes: None,
            touch_mirror_x: None,
            touch_mirror_y: None,
            touch_max_x: None,
            touch_max_y: None,
            udev_rule_path: default_udev_rule_path(),
            boot_script_path: default_boot_script_path(),
        }
    }
}

/// Extensible config section for USB-awake hot-reload & future offline schedule sync.
/// Keeping `scheduleFile` separate from `config.json` allows syncing updated default
/// location + calendar events while USB-awake without touching `CWA_API_KEY`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncConfig {
    /// Optional path to a separate synced schedule snapshot (e.g. `schedule.json`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schedule_file: Option<String>,
    /// Watch `config.json` (and `scheduleFile` if configured) mtime during USB-awake wait
    /// and reload automatically when updated over SSH (in addition to `SIGHUP`).
    #[serde(default = "default_true")]
    pub reload_on_config_change: bool,
}

impl Default for SyncConfig {
    fn default() -> Self {
        Self {
            schedule_file: None,
            reload_on_config_change: true,
        }
    }
}

/// Synced offline schedule & override default location snapshot (`schedule.json`, ADR-013).
/// Allows server/CLI to push an updated default location (`overrideLocation`) + upcoming
/// events atomically without rewriting `config.json` (preserving `CWA_API_KEY` isolation).
///
/// Effective location precedence:
/// 1. Active matching event in `events`
/// 2. `overrideLocation` in `schedule.json` (when present and valid)
/// 3. Fallback `location` in `config.json`
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduleSyncSnapshot {
    #[serde(default = "default_schedule_sync_schema_version")]
    pub schema_version: u32,
    pub synced_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub horizon_days: Option<u32>,
    #[serde(
        default,
        alias = "defaultLocation",
        skip_serializing_if = "Option::is_none"
    )]
    pub override_location: Option<StandaloneLocationConfig>,
    #[serde(default)]
    pub events: Vec<ScheduleEventSnapshot>,
}

/// Individual pre-resolved event entry inside `ScheduleSyncSnapshot`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduleEventSnapshot {
    pub id: String,
    pub title: String,
    pub start_time: String,
    pub end_time: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
    pub location: StandaloneLocationConfig,
}

impl ScheduleSyncSnapshot {
    /// Load and validate `schedule.json`.
    /// - Returns `Ok(None)` when the file does not exist or is empty (silent fallback).
    /// - Returns `Err(...)` when JSON is corrupted or `schemaVersion` is unsupported.
    pub fn load_from_path(path: &Path) -> Result<Option<Self>, String> {
        if !path.exists() {
            return Ok(None);
        }
        let content = fs::read_to_string(path)
            .map_err(|err| format!("Failed to read schedule file \"{}\": {err}", path.display()))?;
        if content.trim().is_empty() {
            return Ok(None);
        }
        Self::parse_json(&content).map(Some)
    }

    pub fn parse_json(raw: &str) -> Result<Self, String> {
        let snapshot: Self =
            serde_json::from_str(raw).map_err(|err| format!("Invalid schedule JSON: {err}"))?;
        if snapshot.schema_version != SCHEDULE_SYNC_SCHEMA_VERSION {
            return Err(format!(
                "Unsupported schedule schemaVersion: {} (expected {})",
                snapshot.schema_version, SCHEDULE_SYNC_SCHEMA_VERSION
            ));
        }
        Ok(snapshot)
    }

    /// Count valid events that have not yet ended as of `now_ms`.
    pub fn count_upcoming(&self, now_ms: i64) -> usize {
        self.events
            .iter()
            .filter(|evt| {
                if !evt.location.is_valid() {
                    return false;
                }
                match (
                    parse_rfc3339_ms(&evt.start_time),
                    parse_rfc3339_ms(&evt.end_time),
                ) {
                    (Ok(start), Ok(end)) => start < end && end > now_ms,
                    _ => false,
                }
            })
            .count()
    }
}

impl StandaloneConfig {
    pub fn load_from_path(path: &Path) -> Result<Self, String> {
        let content = fs::read_to_string(path)
            .map_err(|err| format!("Failed to read config file \"{}\": {err}", path.display()))?;
        Self::parse_json(&content)
    }

    pub fn parse_json(raw: &str) -> Result<Self, String> {
        let config: Self =
            serde_json::from_str(raw).map_err(|err| format!("Invalid config JSON: {err}"))?;
        config.validate()?;
        Ok(config)
    }

    pub fn effective_cwa_api_key(&self) -> Option<String> {
        let from_config = self.providers.cwa.api_key.trim();
        if !from_config.is_empty() {
            return Some(from_config.to_string());
        }
        if let Ok(env_key) = std::env::var("CWA_API_KEY") {
            let trimmed = env_key.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
        None
    }

    /// Resolve effective `schedule.json` path: explicit `sync.scheduleFile` takes precedence,
    /// otherwise falls back to the platform default path for zero-migration backwards compatibility.
    pub fn effective_schedule_file(&self) -> PathBuf {
        if let Some(ref raw) = self.sync.schedule_file {
            let trimmed = raw.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed);
            }
        }
        let defaults = crate::platform::default_paths_for_platform(self.device.effective_platform());
        PathBuf::from(defaults.schedule_file)
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.schema_version != CONFIG_SCHEMA_VERSION {
            return Err(format!(
                "Unsupported config schemaVersion: {} (expected {})",
                self.schema_version, CONFIG_SCHEMA_VERSION
            ));
        }
        if self.location.id.trim().is_empty() {
            return Err("location.id must not be empty".to_string());
        }
        if self.location.name.trim().is_empty() {
            return Err("location.name must not be empty".to_string());
        }
        if !self.location.lat.is_finite() || !(-90.0..=90.0).contains(&self.location.lat) {
            return Err(format!(
                "location.lat ({}) must be between -90 and 90",
                self.location.lat
            ));
        }
        if !self.location.lon.is_finite() || !(-180.0..=180.0).contains(&self.location.lon) {
            return Err(format!(
                "location.lon ({}) must be between -180 and 180",
                self.location.lon
            ));
        }
        if !(400..=3000).contains(&self.device.width) || !(400..=3000).contains(&self.device.height)
        {
            return Err(format!(
                "device dimensions ({}x{}) must be within 400..=3000",
                self.device.width, self.device.height
            ));
        }
        if !matches!(
            self.device.orientation.as_str(),
            "landscape-right" | "landscape-left" | "portrait"
        ) {
            return Err(format!(
                "Unsupported device.orientation: \"{}\" (expected landscape-right, landscape-left, or portrait)",
                self.device.orientation
            ));
        }
        if self.schedule.night_start_hour > 23 || self.schedule.night_end_hour > 23 {
            return Err("schedule nightStartHour and nightEndHour must be in 0..=23".to_string());
        }
        if !(-720..=840).contains(&self.schedule.timezone_offset_minutes) {
            return Err(
                "schedule.timezoneOffsetMinutes must be within -720..=840".to_string(),
            );
        }
        if self.display.switch_to_tomorrow_hour > 23 || self.display.overnight_end_hour > 12 {
            return Err(
                "display.switchToTomorrowHour (0..=23) or overnightEndHour (0..=12) out of range"
                    .to_string(),
            );
        }
        if !self.providers.open_meteo.enabled && !self.providers.cwa.enabled {
            return Err("At least one weather provider must be enabled".to_string());
        }
        Ok(())
    }
}

pub fn redact_secret(text: &str, secret: &str) -> String {
    let trimmed = secret.trim();
    if trimmed.is_empty() {
        return text.to_string();
    }
    let mut sanitized = text.replace(trimmed, "[REDACTED]");
    let encoded = urlencoding::encode(trimmed);
    if encoded.as_ref() != trimmed {
        sanitized = sanitized.replace(encoded.as_ref(), "[REDACTED]");
    }
    sanitized
}

fn default_schema_version() -> u32 {
    CONFIG_SCHEMA_VERSION
}
fn default_schedule_sync_schema_version() -> u32 {
    SCHEDULE_SYNC_SCHEMA_VERSION
}
fn default_profile_id() -> String {
    "kobo-clara-2e".to_string()
}
fn default_width() -> u32 {
    1072
}
fn default_height() -> u32 {
    1448
}
fn default_orientation() -> String {
    "landscape-right".to_string()
}
fn default_fbink_bin() -> String {
    "/usr/bin/fbink".to_string()
}
fn default_ntx_io_bin() -> String {
    "/usr/local/reink-weather/bin/ntx-io".to_string()
}
fn default_font_paths() -> Vec<String> {
    vec![
        "/usr/local/reink-weather/fonts/NotoSansCJKtc-Subset-Medium.otf".to_string(),
        "/usr/local/reink-weather/fonts/NotoSansCJKtc-Subset-Bold.otf".to_string(),
    ]
}
fn default_country_code() -> String {
    "TW".to_string()
}
fn default_primary_provider_id() -> Option<String> {
    Some("cwa".to_string())
}
fn default_true() -> bool {
    true
}
fn default_open_meteo_base_url() -> String {
    "https://api.open-meteo.com/v1/forecast".to_string()
}
fn default_open_meteo_model() -> String {
    "best_match".to_string()
}
fn default_drizzle_max_mm() -> f64 {
    0.3
}
fn default_forecast_days() -> u8 {
    4
}
fn default_timezone() -> String {
    "Asia/Taipei".to_string()
}
fn default_cwa_base_url() -> String {
    "https://opendata.cwa.gov.tw/api/v1/rest/datastore".to_string()
}
fn default_cwa_36h_dataset() -> String {
    "F-C0032-001".to_string()
}
fn default_forecast_hours() -> u16 {
    24
}
fn default_summary_mode() -> SummaryMode {
    SummaryMode::SmartDay
}
fn default_switch_to_tomorrow_hour() -> u8 {
    21
}
fn default_overnight_end_hour() -> u8 {
    6
}
fn default_refresh_interval_seconds() -> u32 {
    1800
}
fn default_night_start_hour() -> u8 {
    23
}
fn default_night_end_hour() -> u8 {
    7
}
fn default_timezone_offset_minutes() -> i32 {
    480
}
fn default_countdown_seconds() -> u32 {
    30
}
fn default_countdown_step_seconds() -> u32 {
    5
}
fn default_restore_hold_seconds() -> u32 {
    3
}
fn default_enter_now_min_press_ms() -> u32 {
    150
}
fn default_restore_flag_path() -> String {
    "/mnt/onboard/.kobo/reink-restore".to_string()
}
fn default_touch_device() -> String {
    "/dev/input/event1".to_string()
}
fn default_udev_rule_path() -> String {
    "/etc/udev/rules.d/99-reink-standalone.rules".to_string()
}
fn default_boot_script_path() -> String {
    "/usr/local/reink-weather/bin/reink-standalone-boot.sh".to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_example_config() {
        let raw = include_str!("../config.example.json");
        let cfg = StandaloneConfig::parse_json(raw).expect("example config should be valid");
        assert_eq!(cfg.location.id, "tw-taipei-daan");
        assert_eq!(cfg.device.width, 1072);
        assert_eq!(cfg.device.height, 1448);
        assert_eq!(cfg.boot_guard.countdown_seconds, 30);
        assert_eq!(cfg.boot_guard.restore_hold_seconds, 3);
    }

    #[test]
    fn redacts_raw_and_encoded_secrets() {
        let secret = "CWA-abc/123+xyz";
        let input = "err CWA-abc/123+xyz and CWA-abc%2F123%2Bxyz";
        let out = redact_secret(input, secret);
        assert!(!out.contains(secret));
        assert!(!out.contains("%2F"));
        assert_eq!(out, "err [REDACTED] and [REDACTED]");
    }

    #[test]
    fn resolves_platform_explicitly_and_by_profile_inference() {
        let kobo_cfg = StandaloneConfig::parse_json(include_str!("../config.example.json"))
            .expect("kobo config");
        assert_eq!(kobo_cfg.device.effective_platform(), DevicePlatform::Kobo);
        assert!(kobo_cfg.device.effective_platform().supports_autostart());
        assert!(kobo_cfg.sync.reload_on_config_change);
        assert!(kobo_cfg.sync.schedule_file.is_none());

        let mut inferred_kindle = kobo_cfg.clone();
        inferred_kindle.device.platform = None;
        inferred_kindle.device.profile_id = "kindle-pw5".to_string();
        assert_eq!(
            inferred_kindle.device.effective_platform(),
            DevicePlatform::Kindle
        );
        assert!(!inferred_kindle.device.effective_platform().supports_autostart());

        let mut explicit_override = inferred_kindle.clone();
        explicit_override.device.platform = Some(DevicePlatform::Kobo);
        assert_eq!(
            explicit_override.device.effective_platform(),
            DevicePlatform::Kobo
        );
    }

    #[test]
    fn parses_reserved_schedule_sync_snapshot() {
        let raw = r#"{
            "schemaVersion": 1,
            "syncedAt": "2026-12-15T08:30:00+08:00",
            "overrideLocation": {
                "id": "tw-taipei-daan",
                "name": "臺北市大安區",
                "countryCode": "TW",
                "county": "臺北市",
                "township": "大安區",
                "lat": 25.0264,
                "lon": 121.5435,
                "cwaDataset3Day": "F-D0047-061"
            },
            "events": [
                {
                    "id": "evt-1",
                    "title": "新竹出差",
                    "startTime": "2026-12-15T13:00:00+08:00",
                    "endTime": "2026-12-15T18:00:00+08:00",
                    "location": {
                        "id": "tw-hsinchu-east",
                        "name": "新竹市東區",
                        "countryCode": "TW",
                        "county": "新竹市",
                        "township": "東區",
                        "lat": 24.8039,
                        "lon": 120.9968,
                        "cwaDataset3Day": "F-D0047-053"
                    }
                }
            ]
        }"#;
        let snapshot: ScheduleSyncSnapshot =
            serde_json::from_str(raw).expect("parse schedule sync snapshot");
        assert_eq!(snapshot.schema_version, SCHEDULE_SYNC_SCHEMA_VERSION);
        assert_eq!(
            snapshot.override_location.as_ref().map(|l| l.id.as_str()),
            Some("tw-taipei-daan")
        );
        assert_eq!(snapshot.events.len(), 1);
        assert_eq!(snapshot.events[0].location.id, "tw-hsinchu-east");
    }
}
