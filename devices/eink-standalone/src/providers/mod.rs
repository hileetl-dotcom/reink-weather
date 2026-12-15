pub mod cwa;
pub mod open_meteo;

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Utc};

use crate::config::{StandaloneConfig, StandaloneLocationConfig};
use crate::http::JsonFetcher;
use crate::model::ProviderFetchOutcome;
use crate::time_utils::format_taipei_iso;

use self::cwa::{CwaDatasetCache, resolve_cwa_dataset_id};

fn is_cwa_eligible_location(loc: &StandaloneLocationConfig) -> bool {
    loc.country_code.trim().eq_ignore_ascii_case("TW") && !loc.county.trim().is_empty()
}

/// Fetch weather forecasts for multiple deduplicated locations in a single cycle (ADR-013 §4.2):
/// - Deduplicates by `location.id`
/// - Shares an in-memory `CwaDatasetCache` so multiple townships in the same Taiwan county
///   (or multiple counties under `F-C0032-001`) reuse one CWA HTTP request
/// - Automatically skips CWA for overseas locations (`countryCode != "TW"` or empty `county`)
pub fn fetch_providers_for_locations(
    config: &StandaloneConfig,
    locations: &[StandaloneLocationConfig],
    http: &dyn JsonFetcher,
    now: DateTime<Utc>,
) -> HashMap<String, Vec<ProviderFetchOutcome>> {
    let fetched_at = format_taipei_iso(now);
    let api_key = if config.providers.cwa.enabled {
        config.effective_cwa_api_key()
    } else {
        None
    };

    // Deduplicate locations while preserving order
    let mut seen_ids = HashSet::new();
    let mut deduped: Vec<&StandaloneLocationConfig> = Vec::new();
    for loc in locations {
        if seen_ids.insert(loc.id.as_str()) {
            deduped.push(loc);
        }
    }

    // Count how many distinct Taiwan locations share each CWA dataset ID in this cycle
    let mut dataset_usage_counts: HashMap<String, usize> = HashMap::new();
    if api_key.is_some() {
        for loc in &deduped {
            if is_cwa_eligible_location(loc) {
                let (dataset_id, _) = resolve_cwa_dataset_id(loc, &config.providers.cwa);
                *dataset_usage_counts
                    .entry(dataset_id.to_string())
                    .or_insert(0) += 1;
            }
        }
    }

    let mut cwa_cache = CwaDatasetCache::new();
    let mut results: HashMap<String, Vec<ProviderFetchOutcome>> = HashMap::new();

    for loc in deduped {
        let location_ref = loc.to_location_ref();
        let mut outcomes = Vec::new();

        // 1. Optional CWA (when enabled + apiKey present + Taiwan location)
        if let Some(ref key) = api_key {
            if is_cwa_eligible_location(loc) {
                let (dataset_id, _) = resolve_cwa_dataset_id(loc, &config.providers.cwa);
                let shared_dataset = dataset_usage_counts.get(dataset_id).copied().unwrap_or(0) > 1;
                match cwa::fetch_cwa_forecast_cached(
                    http,
                    loc,
                    &config.providers.cwa,
                    key,
                    &fetched_at,
                    &mut cwa_cache,
                    shared_dataset,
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

        // 2. Open-Meteo (zero-key, global lat/lon)
        if config.providers.open_meteo.enabled {
            match open_meteo::fetch_open_meteo_forecast(
                http,
                &location_ref,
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

        results.insert(loc.id.clone(), outcomes);
    }

    results
}

/// Thin single-location wrapper retained for backwards compatibility.
pub fn fetch_all_providers(
    config: &StandaloneConfig,
    http: &dyn JsonFetcher,
    now: DateTime<Utc>,
) -> Vec<ProviderFetchOutcome> {
    let mut map =
        fetch_providers_for_locations(config, std::slice::from_ref(&config.location), http, now);
    map.remove(&config.location.id).unwrap_or_default()
}
