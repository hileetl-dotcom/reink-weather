use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WeatherCondition {
    Clear,
    PartlyCloudy,
    Cloudy,
    Rain,
    HeavyRain,
    Thunderstorm,
    Fog,
    Unknown,
}

impl WeatherCondition {
    pub fn severity(self) -> i32 {
        match self {
            WeatherCondition::Thunderstorm => 6,
            WeatherCondition::HeavyRain => 5,
            WeatherCondition::Rain => 4,
            WeatherCondition::Fog => 3,
            WeatherCondition::Cloudy => 2,
            WeatherCondition::PartlyCloudy => 1,
            WeatherCondition::Clear => 0,
            WeatherCondition::Unknown => -1,
        }
    }

    pub fn is_wet(self) -> bool {
        matches!(
            self,
            WeatherCondition::Rain | WeatherCondition::HeavyRain | WeatherCondition::Thunderstorm
        )
    }

    pub fn is_severe_wet(self) -> bool {
        matches!(
            self,
            WeatherCondition::HeavyRain | WeatherCondition::Thunderstorm
        )
    }

    pub fn is_clear_like(self) -> bool {
        matches!(
            self,
            WeatherCondition::Clear | WeatherCondition::PartlyCloudy
        )
    }

    pub fn label_zh(self) -> &'static str {
        match self {
            WeatherCondition::Clear => "晴朗",
            WeatherCondition::PartlyCloudy => "晴時多雲",
            WeatherCondition::Cloudy => "多雲陰天",
            WeatherCondition::Rain => "有雨",
            WeatherCondition::HeavyRain => "大雨",
            WeatherCondition::Thunderstorm => "雷雨",
            WeatherCondition::Fog => "有霧",
            WeatherCondition::Unknown => "天氣變化",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConfidenceLevel {
    Low,
    Medium,
    High,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SummaryMode {
    SmartDay,
    FullRange,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SummaryFocusDay {
    Today,
    Tomorrow,
    Custom,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SegmentSourceType {
    Schedule,
    Default,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocationRef {
    pub id: String,
    pub name: String,
    #[serde(default = "default_country_code")]
    pub country_code: String,
    #[serde(default)]
    pub county: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub township: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lat: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lon: Option<f64>,
}

fn default_country_code() -> String {
    "TW".to_string()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemperatureRange {
    pub min_c: f64,
    pub max_c: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub apparent_c: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrecipitationInfo {
    pub probability: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub amount_mm: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub probability_available: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForecastExtras {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub humidity: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wind_speed_ms: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uv_index: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NormalizedForecastSlot {
    pub provider: String,
    pub location_id: String,
    pub start_time: String,
    pub end_time: String,
    pub temperature: TemperatureRange,
    pub precipitation: PrecipitationInfo,
    pub weather_code: WeatherCondition,
    pub weather_text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extras: Option<ForecastExtras>,
    pub fetched_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SynthesizedForecastSourceDetail {
    pub provider: String,
    pub temperature: TemperatureRange,
    pub precipitation: PrecipitationInfo,
    pub condition: WeatherCondition,
    pub weather_text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SynthesizedTemperature {
    pub min_c: f64,
    pub max_c: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub apparent_c: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spread_min_max_c: Option<[f64; 2]>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SynthesizedPrecipitation {
    pub probability: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub probability_spread: Option<[i32; 2]>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SynthesizedForecastSegment {
    pub location: LocationRef,
    pub source_type: SegmentSourceType,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub matched_event_title: Option<String>,
    pub start_time: String,
    pub end_time: String,
    pub sources: Vec<String>,
    pub source_details: Vec<SynthesizedForecastSourceDetail>,
    pub temperature: SynthesizedTemperature,
    pub precipitation: SynthesizedPrecipitation,
    pub condition: WeatherCondition,
    pub weather_text: String,
    pub confidence: ConfidenceLevel,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SynthesizedForecastSummaryFocus {
    pub mode: SummaryMode,
    pub target_day: SummaryFocusDay,
    pub label: String,
    pub start_time: String,
    pub end_time: String,
    pub excluded_overnight: bool,
    pub segment_count: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SynthesizedForecastSummary {
    pub headline: String,
    pub location_label: String,
    pub temp_min_c: f64,
    pub temp_max_c: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub apparent_temp_min_c: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub apparent_temp_max_c: Option<f64>,
    pub max_rain_probability: i32,
    pub primary_condition: WeatherCondition,
    pub umbrella_recommended: bool,
    pub advisories: Vec<String>,
    pub confidence: ConfidenceLevel,
    pub has_divergence: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub focus: Option<SynthesizedForecastSummaryFocus>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DateRange {
    pub start: String,
    pub end: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SynthesizedForecastResponse {
    pub generated_at: String,
    pub date_range: DateRange,
    pub resolved_by: String,
    pub summary: SynthesizedForecastSummary,
    pub segments: Vec<SynthesizedForecastSegment>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ProviderFetchOutcome {
    pub provider_id: String,
    pub ok: bool,
    pub slots: Vec<NormalizedForecastSlot>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ProviderWeightConfig {
    pub provider_id: String,
    pub enabled: bool,
    pub weight: f64,
}
