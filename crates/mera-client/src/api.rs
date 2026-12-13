//! HTTP calls to the Mera server.
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::time::Duration;
use url::Url;

pub const SESSION_COOKIE: &str = "mera_session";

#[derive(Debug)]
pub enum ApiError {
    /// the server could not be reached
    Network(String),
    /// signed out (or the session was revoked in the browser)
    Unauthorized,
    Http { status: u16, message: String },
    Invalid(String),
}
impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ApiError::Network(m) => write!(f, "cannot reach the server: {m}"),
            ApiError::Unauthorized => write!(f, "not signed in"),
            ApiError::Http { status, message } => write!(f, "{message} ({status})"),
            ApiError::Invalid(m) => write!(f, "unexpected answer from the server: {m}"),
        }
    }
}
impl std::error::Error for ApiError {}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Pairing {
    pub device_code: String,
    pub user_code: String,
    pub verify_url: String,
    pub expires_in: u64,
    pub interval: u64,
}

#[derive(Debug, Clone, PartialEq)]
pub enum PollResult {
    Pending,
    Approved { token: String, user: Me },
    Denied,
    Expired,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct Me {
    pub id: String,
    pub name: String,
    pub email: String,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MeetingSummary {
    pub id: String,
    pub title: String,
    pub status: String,
    pub started_at: Option<String>,
    pub duration_ms: f64,
    pub created_at: String,
}

/// One TLS crypto provider for both HTTP and the WebSocket.
pub fn install_crypto() {
    // ring builds with only a C compiler (aws-lc needs cmake); post-quantum key exchange is not needed here
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
}

#[derive(Clone)]
pub struct Api {
    base: Url,
    token: Option<String>,
    agent: ureq::Agent,
}

#[derive(Deserialize)]
struct ErrorBody {
    error: Option<String>,
}

impl Api {
    /// `server`: the address the web app is opened at, e.g. `http://localhost:8787`.
    pub fn new(server: &str, token: Option<String>) -> Result<Self, ApiError> {
        let mut base = Url::parse(server.trim()).map_err(|e| ApiError::Invalid(format!("{server}: {e}")))?;
        if !matches!(base.scheme(), "http" | "https") {
            return Err(ApiError::Invalid(format!("{server}: use http:// or https://")));
        }
        base.set_path("/");
        base.set_query(None);
        install_crypto();
        let agent = ureq::Agent::config_builder()
            .timeout_global(Some(Duration::from_secs(15)))
            .http_status_as_error(false)
            .tls_config(ureq::tls::TlsConfig::builder().root_certs(ureq::tls::RootCerts::WebPki).build())
            .build()
            .into();
        Ok(Self { base, token, agent })
    }

    pub fn base(&self) -> &Url {
        &self.base
    }
    pub fn token(&self) -> Option<&str> {
        self.token.as_deref()
    }
    pub fn with_token(&self, token: String) -> Self {
        Self { token: Some(token), ..self.clone() }
    }

    /// WebSocket URL for a meeting's live session.
    pub fn live_url(&self, meeting_id: &str) -> Url {
        let mut u = self.base.join(&format!("ws/meetings/{meeting_id}")).expect("valid path");
        let scheme = if self.base.scheme() == "https" { "wss" } else { "ws" };
        u.set_scheme(scheme).expect("ws scheme");
        u
    }

    pub fn cookie(&self) -> Option<String> {
        self.token.as_ref().map(|t| format!("{SESSION_COOKIE}={t}"))
    }

    fn call<T: DeserializeOwned>(&self, method: &str, path: &str, body: Option<serde_json::Value>) -> Result<(u16, T), ApiError> {
        let url = self.base.join(path).map_err(|e| ApiError::Invalid(e.to_string()))?;
        let mut req = ureq::http::Request::builder().method(method).uri(url.as_str()).header("accept", "application/json").header("user-agent", "Mera Desktop");
        if let Some(c) = self.cookie() {
            req = req.header("cookie", c);
        }
        let res = match body {
            Some(b) => self.agent.run(req.header("content-type", "application/json").body(b.to_string()).unwrap()),
            None => self.agent.run(req.body(()).unwrap()),
        };
        let mut res = res.map_err(|e| ApiError::Network(e.to_string()))?;
        let status = res.status().as_u16();
        let text = res.body_mut().read_to_string().map_err(|e| ApiError::Network(e.to_string()))?;
        if status == 401 {
            return Err(ApiError::Unauthorized);
        }
        if status >= 400 && status != 410 {
            let message = serde_json::from_str::<ErrorBody>(&text).ok().and_then(|b| b.error).unwrap_or_else(|| text.chars().take(200).collect());
            return Err(ApiError::Http { status, message });
        }
        let v = serde_json::from_str(&text).map_err(|e| ApiError::Invalid(format!("{e}: {}", text.chars().take(200).collect::<String>())))?;
        Ok((status, v))
    }

    pub fn health(&self) -> Result<(), ApiError> {
        let (_, v): (u16, serde_json::Value) = self.call("GET", "api/health", None)?;
        if v["name"] == "mera" { Ok(()) } else { Err(ApiError::Invalid("this address is not a Mera server".into())) }
    }

    pub fn pair_start(&self, device_name: &str) -> Result<Pairing, ApiError> {
        Ok(self.call("POST", "api/devices/pair/start", Some(serde_json::json!({ "name": device_name })))?.1)
    }

    pub fn pair_poll(&self, device_code: &str) -> Result<PollResult, ApiError> {
        let (status, v): (u16, serde_json::Value) = self.call("POST", "api/devices/pair/poll", Some(serde_json::json!({ "deviceCode": device_code })))?;
        Ok(match (status, v["status"].as_str()) {
            (200, Some("approved")) => PollResult::Approved {
                token: v["token"].as_str().ok_or_else(|| ApiError::Invalid("no token".into()))?.to_owned(),
                user: serde_json::from_value(v["user"].clone()).map_err(|e| ApiError::Invalid(e.to_string()))?,
            },
            (_, Some("pending")) => PollResult::Pending,
            (_, Some("denied")) => PollResult::Denied,
            _ => PollResult::Expired,
        })
    }

    pub fn me(&self) -> Result<Me, ApiError> {
        let (_, v): (u16, serde_json::Value) = self.call("GET", "api/me", None)?;
        serde_json::from_value(v["user"].clone()).map_err(|e| ApiError::Invalid(e.to_string()))
    }

    pub fn meetings(&self) -> Result<Vec<MeetingSummary>, ApiError> {
        Ok(self.call("GET", "api/meetings?limit=50", None)?.1)
    }

    /// A new meeting that records from this computer (system audio + mic).
    pub fn create_meeting(&self, title: &str) -> Result<MeetingSummary, ApiError> {
        Ok(self.call("POST", "api/meetings", Some(serde_json::json!({ "title": title, "objective": title, "captureSource": "tab+mic" })))?.1)
    }

    /// Name a voice in a meeting (`label` as the live session numbers it); the meeting's speakers after.
    pub fn name_speaker(&self, meeting_id: &str, label: &str, name: &str) -> Result<Vec<mera_protocol::SpeakerAssignment>, ApiError> {
        Ok(self.call("POST", &format!("api/meetings/{meeting_id}/speakers"), Some(serde_json::json!({ "speakerLabel": label, "name": name })))?.1)
    }

    pub fn sign_out(&self) -> Result<(), ApiError> {
        let _: (u16, serde_json::Value) = self.call("POST", "api/auth/logout", Some(serde_json::json!({})))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn live_url_follows_the_server_scheme_and_ignores_paths() {
        assert_eq!(Api::new("http://localhost:8787", None).unwrap().live_url("m_1").as_str(), "ws://localhost:8787/ws/meetings/m_1");
        assert_eq!(Api::new("https://mera.example.com/meetings?x=1", None).unwrap().live_url("m_1").as_str(), "wss://mera.example.com/ws/meetings/m_1");
    }

    #[test]
    fn rejects_addresses_that_are_not_http() {
        assert!(Api::new("localhost:8787", None).is_err());
        assert!(Api::new("ftp://x", None).is_err());
    }
}
