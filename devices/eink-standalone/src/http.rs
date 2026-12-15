use std::sync::Arc;
use std::time::Duration;

use ureq::Agent;
use ureq::tls::{RootCerts, TlsConfig, TlsProvider};

pub const DEFAULT_HTTP_TIMEOUT_SECS: u64 = 15;

pub trait JsonFetcher {
    fn get_json(&self, url: &str, headers: &[(&str, &str)]) -> Result<serde_json::Value, String>;
}

pub struct HttpClient {
    agent: Agent,
}

impl HttpClient {
    pub fn new(timeout_secs: u64) -> Self {
        let crypto_provider = rustls_rustcrypto::provider();
        let tls = TlsConfig::builder()
            .provider(TlsProvider::Rustls)
            .root_certs(RootCerts::WebPki)
            .unversioned_rustls_crypto_provider(Arc::new(crypto_provider))
            .build();

        let config = Agent::config_builder()
            .tls_config(tls)
            .timeout_global(Some(Duration::from_secs(timeout_secs)))
            .http_status_as_error(false)
            .build();

        Self {
            agent: config.new_agent(),
        }
    }

    pub fn get_json(&self, url: &str, headers: &[(&str, &str)]) -> Result<serde_json::Value, String> {
        let mut req = self.agent.get(url).header("Accept", "application/json");
        for (name, value) in headers {
            req = req.header(*name, *value);
        }

        let mut response = req
            .call()
            .map_err(|err| format!("HTTP network error: {err}"))?;

        let status = response.status().as_u16();
        let body = response
            .body_mut()
            .read_to_string()
            .map_err(|err| format!("Failed to read HTTP response body: {err}"))?;

        if !(200..300).contains(&status) {
            return Err(format!("HTTP {status}"));
        }

        serde_json::from_str(&body).map_err(|err| format!("Invalid JSON response: {err}"))
    }
}

impl JsonFetcher for HttpClient {
    fn get_json(&self, url: &str, headers: &[(&str, &str)]) -> Result<serde_json::Value, String> {
        HttpClient::get_json(self, url, headers)
    }
}
