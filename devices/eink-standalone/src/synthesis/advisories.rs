use crate::model::WeatherCondition;
use crate::time_utils::round_1;

#[derive(Debug, Clone, Copy)]
pub struct AdvisoryThresholds {
    pub umbrella_probability_threshold: i32,
    pub high_rain_probability_threshold: i32,
    pub corroborator_umbrella_probability_threshold: i32,
    pub effective_rain_min_mm: f64,
    pub large_temp_swing_threshold_c: f64,
    pub cold_threshold_c: f64,
    pub cool_threshold_c: f64,
    pub warm_threshold_c: f64,
    pub hot_threshold_c: f64,
}

impl Default for AdvisoryThresholds {
    fn default() -> Self {
        Self {
            umbrella_probability_threshold: 40,
            high_rain_probability_threshold: 70,
            corroborator_umbrella_probability_threshold: 50,
            effective_rain_min_mm: 0.3,
            large_temp_swing_threshold_c: 8.0,
            cold_threshold_c: 15.0,
            cool_threshold_c: 20.0,
            warm_threshold_c: 28.0,
            hot_threshold_c: 32.0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CorroboratorRainDivergence {
    pub comparison_text: String,
    pub max_corroborator_probability: i32,
}

pub struct LifestyleAdvisoryInput<'a> {
    pub temp_min_c: f64,
    pub temp_max_c: f64,
    pub max_rain_probability: i32,
    pub primary_condition: WeatherCondition,
    pub conditions: &'a [WeatherCondition],
    pub corroborator_divergence: Option<&'a CorroboratorRainDivergence>,
}

pub struct LifestyleAdvisoryResult {
    pub umbrella_recommended: bool,
    pub advisories: Vec<String>,
}

pub fn format_provider_short_name(provider_id: &str) -> String {
    match provider_id.trim().to_ascii_lowercase().as_str() {
        "cwa" => "CWA".to_string(),
        "open-meteo" => "Open-Meteo".to_string(),
        _ => provider_id.to_string(),
    }
}

pub fn format_temperature_value(value_c: f64) -> String {
    let rounded = round_1(value_c);
    if (rounded.fract()).abs() < 1e-9 {
        format!("{}", rounded as i64)
    } else {
        format!("{rounded:.1}")
    }
}

pub fn evaluate_lifestyle_advisories(
    input: &LifestyleAdvisoryInput<'_>,
    thresholds: &AdvisoryThresholds,
) -> LifestyleAdvisoryResult {
    let has_thunderstorm = input.primary_condition == WeatherCondition::Thunderstorm
        || input.conditions.contains(&WeatherCondition::Thunderstorm);
    let has_heavy_rain = input.primary_condition == WeatherCondition::HeavyRain
        || input.conditions.contains(&WeatherCondition::HeavyRain);
    let has_fog = input.primary_condition == WeatherCondition::Fog
        || input.conditions.contains(&WeatherCondition::Fog);

    let primary_umbrella_recommended = input.max_rain_probability
        >= thresholds.umbrella_probability_threshold
        || has_heavy_rain
        || has_thunderstorm;

    let corroborator_triggered =
        !primary_umbrella_recommended && input.corroborator_divergence.is_some();

    let umbrella_recommended = primary_umbrella_recommended || corroborator_triggered;

    let mut advisories = Vec::new();

    if has_thunderstorm {
        advisories.push("有雷雨風險，請攜帶雨具並留意雷擊與瞬間陣風".to_string());
    } else if has_heavy_rain {
        advisories.push("有大雨或豪雨風險，外出請攜帶雨具並注意路面積水".to_string());
    } else if input.max_rain_probability >= thresholds.high_rain_probability_threshold {
        advisories.push("降雨機率偏高，外出務必攜帶雨具".to_string());
    } else if primary_umbrella_recommended {
        advisories.push("有降雨機率，建議攜帶折疊傘".to_string());
    } else if let Some(div) = input.corroborator_divergence.filter(|_| corroborator_triggered) {
        advisories.push(format!(
            "氣象來源對降雨看法分歧（{}），天氣變數較大，建議備用雨具",
            div.comparison_text
        ));
    }

    let temp_swing = round_1(input.temp_max_c - input.temp_min_c);
    let has_large_swing = temp_swing >= thresholds.large_temp_swing_threshold_c;
    if has_large_swing {
        advisories.push(format!(
            "日夜溫差達 {}°C，建議採洋蔥式穿搭",
            format_temperature_value(temp_swing)
        ));
    }

    if input.temp_min_c <= thresholds.cold_threshold_c {
        advisories.push("低溫偏冷，請加強保暖並穿著厚外套".to_string());
    } else if input.temp_min_c <= thresholds.cool_threshold_c && !has_large_swing {
        advisories.push("早晚稍有涼意，建議備件薄外套".to_string());
    }

    if input.temp_max_c >= thresholds.hot_threshold_c {
        advisories.push("高溫炎熱，建議穿著透氣衣物並注意防曬補水".to_string());
    } else if input.temp_max_c >= thresholds.warm_threshold_c && !has_large_swing {
        advisories.push("白天偏暖，建議穿著輕便透氣衣物".to_string());
    }

    if has_fog {
        advisories.push("局部有霧，外出或行車請留意能見度".to_string());
    }

    if advisories.is_empty() {
        advisories.push("氣溫舒適且降雨機率低，穿著輕便衣物即可".to_string());
    }

    LifestyleAdvisoryResult {
        umbrella_recommended,
        advisories,
    }
}

pub fn build_forecast_headline(
    location_label: &str,
    temp_min_c: f64,
    temp_max_c: f64,
    max_rain_probability: i32,
    primary_condition: WeatherCondition,
    umbrella_recommended: bool,
    corroborator_umbrella_triggered: bool,
) -> String {
    let min_text = format_temperature_value(temp_min_c);
    let max_text = format_temperature_value(temp_max_c);
    let temp_range = if min_text == max_text {
        format!("{min_text}°C")
    } else {
        format!("{min_text}–{max_text}°C")
    };
    let prob_text = format!("{max_rain_probability}%");

    let status_text = if primary_condition == WeatherCondition::Thunderstorm {
        format!("雷雨風險（降雨機率 {prob_text}），建議攜帶雨具")
    } else if primary_condition == WeatherCondition::HeavyRain {
        format!("大雨風險（降雨機率 {prob_text}），建議攜帶雨具")
    } else if umbrella_recommended && corroborator_umbrella_triggered {
        format!("降雨機率 {prob_text}（來源分歧），建議備用雨具")
    } else if umbrella_recommended {
        format!("降雨機率 {prob_text}，建議攜帶雨具")
    } else {
        format!("{}，降雨機率 {prob_text}", primary_condition.label_zh())
    };

    format!("{location_label}｜{temp_range}｜{status_text}")
}
