pub mod cwa;
pub mod open_meteo;

use chrono::{DateTime, Utc};

use crate::config::StandaloneConfig;
use crate::http::HttpClient;
use crate::model::ProviderFetchOutcome;
use crate::time_utils::format_taipei_iso;

pub fn fetch_all_providers(
    config: &StandaloneConfig,
    http: &HttpClient,
    now: DateTime<Utc>,
) -> Vec<ProviderFetchOutcome> {
    let fetched_at = format_taipei_iso(now);
    let location = config.location.to_location_ref();
    let mut outcomes = Vec::new();

    // 1. Optional CWA (when enabled + apiKey present + Taiwan location)
    if config.providers.cwa.enabled {
        if let Some(api_key) = config.effective_cwa_api_key() {
            if config.location.country_code.trim().eq_ignore_ascii_case("TW")
                && !config.location.county.trim().is_empty()
            {
                match cwa::fetch_cwa_forecast(
                    http,
                    &config.location,
                    &config.providers.cwa,
                    &api_key,
                    &fetched_at,
                ) {
                    Ok(slots) => outcomes.push(ProviderFetchOutcome {
                        provider_id: cwa::CWA_PROVIDER_ID.to_string(),
                        ok: true,
                        slots,
                        error: None,
                    }),
                    Err(err) => outcomes.push(ProviderFetchOutcome {
                        provider_id: cwa::CWA_PROVIDER_ID.to_string(),
                        ok: false,
                        slots: Vec::new(),
                        error: Some(err),
                    }),
                }
            }
        }
    }

    // 2. Open-Meteo (zero-key, global lat/lon)
    if config.providers.open_meteo.enabled {
        match open_meteo::fetch_open_meteo_forecast(
            http,
            &location,
            &config.providers.open_meteo,
            &fetched_at,
        ) {
            Ok(slots) => outcomes.push(ProviderFetchOutcome {
                provider_id: open_meteo::OPEN_METEO_PROVIDER_ID.to_string(),
                ok: true,
                slots,
                error: None,
            }),
            Err(err) => outcomes.push(ProviderFetchOutcome {
                provider_id: open_meteo::OPEN_METEO_PROVIDER_ID.to_string(),
                ok: false,
                slots: Vec::new(),
                error: Some(err),
            }),
        }
    }

    outcomes
}
