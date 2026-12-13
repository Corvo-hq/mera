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

#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MeetingSummary {
    pub id: String,
    pub title: String,
    pub status: String,
    pub started_at: Option<String>,
    pub duration_ms: f64,
    pub created_at: String,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub project_name: Option<String>,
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
        // an empty answer (204) reads as null
        let text = if text.trim().is_empty() { "null".to_owned() } else { text };
        let v = serde_json::from_str(&text).map_err(|e| ApiError::Invalid(format!("{e}: {}", text.chars().take(200).collect::<String>())))?;
        Ok((status, v))
    }

    /// GET/POST/PATCH/PUT/DELETE `path` (relative, e.g. "api/projects") with an optional JSON body.
    pub fn json<T: DeserializeOwned>(&self, method: &str, path: &str, body: Option<serde_json::Value>) -> Result<T, ApiError> {
        Ok(self.call(method, path, body)?.1)
    }

    /// The raw bytes at `path` (an export file).
    pub fn bytes(&self, path: &str) -> Result<Vec<u8>, ApiError> {
        let url = self.base.join(path).map_err(|e| ApiError::Invalid(e.to_string()))?;
        let mut req = ureq::http::Request::builder().method("GET").uri(url.as_str()).header("user-agent", "Mera Desktop");
        if let Some(c) = self.cookie() {
            req = req.header("cookie", c);
        }
        let mut res = self.agent.run(req.body(()).unwrap()).map_err(|e| ApiError::Network(e.to_string()))?;
        let status = res.status().as_u16();
        if status == 401 {
            return Err(ApiError::Unauthorized);
        }
        let bytes = res.body_mut().with_config().limit(64 * 1024 * 1024).read_to_vec().map_err(|e| ApiError::Network(e.to_string()))?;
        if status >= 400 {
            let message = serde_json::from_slice::<ErrorBody>(&bytes).ok().and_then(|b| b.error).unwrap_or_else(|| String::from_utf8_lossy(&bytes).chars().take(200).collect());
            return Err(ApiError::Http { status, message });
        }
        Ok(bytes)
    }

    // ---- a meeting's report -------------------------------------------------------------

    pub fn meeting(&self, id: &str) -> Result<crate::dto::Meeting, ApiError> {
        self.json("GET", &format!("api/meetings/{id}"), None)
    }
    pub fn transcript(&self, id: &str) -> Result<crate::dto::Transcript, ApiError> {
        self.json("GET", &format!("api/meetings/{id}/transcript"), None)
    }
    pub fn report(&self, id: &str) -> Result<crate::dto::Report, ApiError> {
        self.json("GET", &format!("api/meetings/{id}/report"), None)
    }
    /// Write the report (again); `focus` asks for a different angle. Answers at once with status "generating".
    pub fn generate_report(&self, id: &str, focus: Option<&str>) -> Result<crate::dto::Report, ApiError> {
        let body = match focus {
            Some(f) => serde_json::json!({ "focus": f }),
            None => serde_json::json!({}),
        };
        self.json("POST", &format!("api/meetings/{id}/report"), Some(body))
    }
    pub fn restore_report(&self, id: &str, version_id: &str) -> Result<crate::dto::Report, ApiError> {
        self.json("POST", &format!("api/meetings/{id}/report/restore"), Some(serde_json::json!({ "versionId": version_id })))
    }
    pub fn set_followup(&self, followup_id: &str, done: bool) -> Result<(), ApiError> {
        let _: serde_json::Value = self.json("PATCH", &format!("api/followups/{followup_id}"), Some(serde_json::json!({ "done": done })))?;
        Ok(())
    }
    /// The meeting as a file: `ext` "md" or "docx", with these `sections` (dto::EXPORT_SECTIONS).
    pub fn export(&self, id: &str, ext: &str, sections: &[&str]) -> Result<Vec<u8>, ApiError> {
        self.bytes(&format!("api/meetings/{id}/export.{ext}?sections={}", sections.join(",")))
    }
    pub fn shares(&self, id: &str) -> Result<Vec<crate::dto::ShareLink>, ApiError> {
        self.json("GET", &format!("api/meetings/{id}/shares"), None)
    }
    /// A read-only link with these `sections`; `expires_days` 7, 30, 90 or None (never).
    pub fn create_share(&self, id: &str, sections: &[&str], expires_days: Option<u32>) -> Result<crate::dto::ShareLink, ApiError> {
        self.json("POST", &format!("api/meetings/{id}/shares"), Some(serde_json::json!({ "sections": sections, "expiresDays": expires_days })))
    }
    pub fn revoke_share(&self, share_id: &str) -> Result<(), ApiError> {
        let _: serde_json::Value = self.json("DELETE", &format!("api/shares/{share_id}"), None)?;
        Ok(())
    }
    pub fn delete_meeting(&self, id: &str) -> Result<(), ApiError> {
        let _: serde_json::Value = self.json("DELETE", &format!("api/meetings/{id}"), None)?;
        Ok(())
    }

    // ---- who spoke ----------------------------------------------------------------------

    pub fn speaker_analysis(&self, id: &str) -> Result<crate::dto::SpeakerAnalysis, ApiError> {
        self.json("GET", &format!("api/meetings/{id}/speakers/analysis"), None)
    }
    /// Run the analysis again (the recording must still be kept).
    pub fn analyze_speakers(&self, id: &str) -> Result<(), ApiError> {
        let _: serde_json::Value = self.json("POST", &format!("api/meetings/{id}/speakers/analyze"), Some(serde_json::json!({})))?;
        Ok(())
    }
    /// A WAV clip of the meeting (at most 15 s).
    pub fn clip(&self, id: &str, start_ms: f64, end_ms: f64) -> Result<Vec<u8>, ApiError> {
        self.bytes(&format!("api/meetings/{id}/audio/clip?start={}&end={}", start_ms.round() as u64, end_ms.round() as u64))
    }
    pub fn delete_audio(&self, id: &str) -> Result<(), ApiError> {
        let _: serde_json::Value = self.json("DELETE", &format!("api/meetings/{id}/audio"), None)?;
        Ok(())
    }
    /// `from` becomes `into` everywhere in the meeting.
    pub fn merge_speakers(&self, id: &str, from: &str, into: &str) -> Result<(), ApiError> {
        let _: serde_json::Value = self.json("POST", &format!("api/meetings/{id}/speakers/merge"), Some(serde_json::json!({ "from": from, "into": into })))?;
        Ok(())
    }
    /// Keep the AI's guess as the speaker's name.
    pub fn confirm_guess(&self, id: &str, label: &str) -> Result<(), ApiError> {
        let _: serde_json::Value = self.json("POST", &format!("api/meetings/{id}/speakers/{label}/confirm"), Some(serde_json::json!({})))?;
        Ok(())
    }
    /// Who a speaker is, with an optional role.
    pub fn relabel(&self, id: &str, label: &str, who: &crate::dto::Identity, role: Option<&str>) -> Result<(), ApiError> {
        use crate::dto::Identity;
        let (user, contact, name) = match who {
            Identity::Name(n) => (None, None, Some(n.as_str())),
            Identity::User(u) => (Some(u.as_str()), None, None),
            Identity::Contact(c) => (None, Some(c.as_str()), None),
        };
        let body = serde_json::json!({ "speakerLabel": label, "userId": user, "contactId": contact, "name": name, "role": role });
        let _: serde_json::Value = self.json("POST", &format!("api/meetings/{id}/speakers"), Some(body))?;
        Ok(())
    }
    /// Save a speaker's voice to the library. Someone else's needs `consent`.
    pub fn save_voiceprint(&self, id: &str, label: &str, target: &crate::dto::VoiceTarget, consent: bool) -> Result<(), ApiError> {
        use crate::dto::VoiceTarget;
        let body = match target {
            VoiceTarget::Me => serde_json::json!({ "target": "self", "consent": true }),
            VoiceTarget::Contact(c) => serde_json::json!({ "target": "contact", "contactId": c, "consent": consent }),
            VoiceTarget::NewContact(n) => serde_json::json!({ "target": "contact", "name": n, "consent": consent }),
        };
        let _: serde_json::Value = self.json("POST", &format!("api/meetings/{id}/speakers/{label}/voiceprint"), Some(body))?;
        Ok(())
    }
    pub fn voice_library(&self) -> Result<Vec<crate::dto::LibraryEntry>, ApiError> {
        self.json("GET", "api/voice-library", None)
    }
    pub fn members(&self) -> Result<Vec<crate::dto::Member>, ApiError> {
        self.json("GET", "api/workspace/members", None)
    }
    pub fn voiceprints(&self) -> Result<crate::dto::Voiceprints, ApiError> {
        self.json("GET", "api/voiceprints", None)
    }
    pub fn passages(&self) -> Result<crate::dto::Passages, ApiError> {
        self.json("GET", "api/voiceprints/passages", None)
    }
    /// Build your voiceprint from the passages you read (16 kHz PCM16 each). Recording a language
    /// again replaces that language's voiceprint; `replace` names one to replace explicitly.
    pub fn enroll(&self, samples: &[Vec<i16>], language: &str, replace: Option<&str>) -> Result<crate::dto::Voiceprint, ApiError> {
        let samples: Vec<String> = samples.iter().map(|s| crate::enroll::base64(&crate::enroll::pcm_bytes(s))).collect();
        let mut body = serde_json::json!({ "consent": true, "sampleRate": 16000, "samples": samples, "language": language });
        if let Some(r) = replace {
            body["replaceId"] = r.into();
        }
        let v: serde_json::Value = self.json("POST", "api/voiceprints/enroll", Some(body))?;
        serde_json::from_value(v["voiceprint"].clone()).map_err(|e| ApiError::Invalid(e.to_string()))
    }
    pub fn delete_voiceprint(&self, id: &str) -> Result<(), ApiError> {
        let _: serde_json::Value = self.json("DELETE", &format!("api/voiceprints/{id}"), None)?;
        Ok(())
    }
    pub fn rename_contact(&self, id: &str, name: &str) -> Result<(), ApiError> {
        let _: serde_json::Value = self.json("PATCH", &format!("api/voice-library/contacts/{id}"), Some(serde_json::json!({ "name": name })))?;
        Ok(())
    }
    pub fn delete_contact(&self, id: &str) -> Result<(), ApiError> {
        let _: serde_json::Value = self.json("DELETE", &format!("api/voice-library/contacts/{id}"), None)?;
        Ok(())
    }
    pub fn delete_contact_sample(&self, id: &str) -> Result<(), ApiError> {
        let _: serde_json::Value = self.json("DELETE", &format!("api/voice-library/contact-voiceprints/{id}"), None)?;
        Ok(())
    }
    pub fn analysis_settings(&self) -> Result<crate::dto::AnalysisSettings, ApiError> {
        let v: serde_json::Value = self.json("GET", "api/settings/providers", None)?;
        serde_json::from_value(v["settings"].clone()).map_err(|e| ApiError::Invalid(e.to_string()))
    }
    /// Change workspace settings (admins): only the fields given.
    pub fn patch_workspace(&self, patch: serde_json::Value) -> Result<(), ApiError> {
        let _: serde_json::Value = self.json("PATCH", "api/settings/workspace", Some(patch))?;
        Ok(())
    }

    /// WebSocket URL of the voiceprint reading guide.
    pub fn enroll_url(&self, language: &str) -> Url {
        let mut u = self.base.join("ws/enroll").expect("valid path");
        u.set_query(Some(&format!("language={}", if language == "en" { "en" } else { "zh-TW" })));
        let scheme = if self.base.scheme() == "https" { "wss" } else { "ws" };
        u.set_scheme(scheme).expect("ws scheme");
        u
    }

    // ---- settings ----------------------------------------------------------------------------
    pub fn account(&self) -> Result<crate::dto::Account, ApiError> {
        self.json("GET", "api/me", None)
    }
    /// Change your profile or preferences (only the fields given; `prefs` is merged).
    pub fn patch_me(&self, patch: serde_json::Value) -> Result<crate::dto::Account, ApiError> {
        self.json("PATCH", "api/me", Some(patch))
    }
    pub fn workspace_members(&self) -> Result<Vec<crate::dto::WorkspaceMember>, ApiError> {
        self.json("GET", "api/workspace/members", None)
    }
    pub fn set_member_role(&self, user_id: &str, role: &str) -> Result<(), ApiError> {
        self.ok("PATCH", &format!("api/workspace/members/{user_id}"), Some(serde_json::json!({ "role": role })))
    }
    pub fn remove_member(&self, user_id: &str) -> Result<(), ApiError> {
        self.ok("DELETE", &format!("api/workspace/members/{user_id}"), None)
    }
    pub fn invites(&self) -> Result<Vec<crate::dto::Invite>, ApiError> {
        self.json("GET", "api/workspace/invites", None)
    }
    pub fn invite(&self, email: &str, role: &str) -> Result<(), ApiError> {
        self.ok("POST", "api/workspace/invites", Some(serde_json::json!({ "email": email, "role": role })))
    }
    pub fn delete_invite(&self, id: &str) -> Result<(), ApiError> {
        self.ok("DELETE", &format!("api/workspace/invites/{id}"), None)
    }
    pub fn rename_workspace(&self, name: &str) -> Result<(), ApiError> {
        self.ok("PATCH", "api/workspace", Some(serde_json::json!({ "name": name })))
    }
    pub fn agents(&self) -> Result<Vec<crate::dto::Agent>, ApiError> {
        self.json("GET", "api/agents", None)
    }
    /// Make an agent (`id` None) or change one.
    pub fn save_agent(&self, id: Option<&str>, name: &str, description: &str, system_prompt: &str, card_types: &[String]) -> Result<(), ApiError> {
        let body = serde_json::json!({ "name": name, "description": description, "systemPrompt": system_prompt, "cardTypes": card_types });
        match id {
            Some(id) => self.ok("PATCH", &format!("api/agents/{id}"), Some(body)),
            None => self.ok("POST", "api/agents", Some(body)),
        }
    }
    pub fn delete_agent(&self, id: &str) -> Result<(), ApiError> {
        self.ok("DELETE", &format!("api/agents/{id}"), None)
    }
    pub fn providers(&self) -> Result<crate::dto::Providers, ApiError> {
        self.json("GET", "api/settings/providers", None)
    }
    /// Store a provider's fields. Keys go up and are never read back whole; an empty secret keeps
    /// the stored one.
    pub fn set_provider(&self, id: &str, values: &std::collections::BTreeMap<String, String>) -> Result<(), ApiError> {
        self.ok("PUT", &format!("api/settings/providers/{id}"), Some(serde_json::json!({ "values": values })))
    }
    pub fn test_provider(&self, id: &str) -> Result<crate::dto::TestResult, ApiError> {
        self.json("POST", &format!("api/settings/providers/{id}/test"), Some(serde_json::json!({})))
    }
    pub fn usage(&self) -> Result<crate::dto::Usage, ApiError> {
        self.json("GET", "api/usage", None)
    }
    pub fn sessions(&self) -> Result<Vec<crate::dto::SignInSession>, ApiError> {
        self.json("GET", "api/sessions", None)
    }
    pub fn revoke_session(&self, id: &str) -> Result<(), ApiError> {
        self.ok("DELETE", &format!("api/sessions/{id}"), None)
    }
    pub fn revoke_other_sessions(&self) -> Result<(), ApiError> {
        self.ok("POST", "api/sessions/revoke-others", Some(serde_json::json!({})))
    }
    pub fn sign_in_methods(&self) -> Result<crate::dto::SignInMethods, ApiError> {
        self.json("GET", "api/auth/methods", None)
    }
    /// Delete your account for good.
    pub fn delete_account(&self) -> Result<(), ApiError> {
        self.ok("DELETE", "api/me", None)
    }
    pub fn google_status(&self) -> Result<crate::dto::GoogleStatus, ApiError> {
        self.json("GET", "api/google/status", None)
    }
    pub fn disconnect_google(&self) -> Result<(), ApiError> {
        self.ok("DELETE", "api/google", None)
    }
    pub fn mcp_tokens(&self) -> Result<Vec<crate::dto::McpToken>, ApiError> {
        self.json("GET", "api/mcp/tokens", None)
    }
    pub fn create_mcp_token(&self, name: &str) -> Result<crate::dto::McpToken, ApiError> {
        self.json("POST", "api/mcp/tokens", Some(serde_json::json!({ "name": name })))
    }
    pub fn revoke_mcp_token(&self, id: &str) -> Result<(), ApiError> {
        self.ok("DELETE", &format!("api/mcp/tokens/{id}"), None)
    }
    pub fn vocabulary(&self) -> Result<Vec<crate::dto::VocabularyTerm>, ApiError> {
        self.json("GET", "api/vocabulary", None)
    }
    pub fn add_term(&self, term: &str) -> Result<(), ApiError> {
        self.ok("POST", "api/vocabulary", Some(serde_json::json!({ "term": term })))
    }
    pub fn delete_term(&self, id: &str) -> Result<(), ApiError> {
        self.ok("DELETE", &format!("api/vocabulary/{id}"), None)
    }
    fn ok(&self, method: &str, path: &str, body: Option<serde_json::Value>) -> Result<(), ApiError> {
        let _: serde_json::Value = self.json(method, path, body)?;
        Ok(())
    }

    pub fn friends(&self) -> Result<Vec<crate::dto::Friend>, ApiError> {
        self.json("GET", "api/friends", None)
    }
    /// Ask someone to be friends (by username); if they asked you first, you are friends at once.
    /// Answers "outgoing" or "accepted".
    pub fn add_friend(&self, username: &str) -> Result<String, ApiError> {
        let v: serde_json::Value = self.json("POST", "api/friends", Some(serde_json::json!({ "username": username })))?;
        Ok(v["status"].as_str().unwrap_or_default().to_owned())
    }
    pub fn accept_friend(&self, user_id: &str) -> Result<(), ApiError> {
        self.ok("POST", &format!("api/friends/{user_id}/accept"), Some(serde_json::json!({})))
    }
    /// Unfriend, decline or take back a request.
    pub fn remove_friend(&self, user_id: &str) -> Result<(), ApiError> {
        self.ok("DELETE", &format!("api/friends/{user_id}"), None)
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

    /// A new meeting that records from this computer: its goal, agent, project, languages, what
    /// records ("tab+mic": what plays + the microphone, or "mic"), who is in it and their roles.
    pub fn create_meeting(&self, m: &crate::dto::NewMeeting) -> Result<crate::dto::Meeting, ApiError> {
        self.json("POST", "api/meetings", Some(serde_json::to_value(m).expect("a new meeting is JSON")))
    }
    /// Background for one meeting (its text only), for the AI during it and in the report.
    pub fn add_meeting_file(&self, id: &str, f: &crate::dto::NewFile) -> Result<crate::dto::KnowledgeFile, ApiError> {
        self.json("POST", &format!("api/meetings/{id}/files"), Some(serde_json::json!({ "name": f.name, "mime": f.mime, "text": f.text })))
    }

    /// Your role in the workspace ("owner", "admin", "member", "viewer").
    pub fn role(&self) -> Result<String, ApiError> {
        let (_, v): (u16, serde_json::Value) = self.call("GET", "api/me", None)?;
        Ok(v["workspace"]["role"].as_str().unwrap_or("member").to_owned())
    }

    // ---- projects ---------------------------------------------------------------------------

    pub fn projects(&self) -> Result<Vec<crate::dto::Project>, ApiError> {
        self.json("GET", "api/projects", None)
    }
    pub fn project(&self, id: &str) -> Result<crate::dto::ProjectDetail, ApiError> {
        self.json("GET", &format!("api/projects/{id}"), None)
    }
    pub fn create_project(&self, name: &str, objective: &str) -> Result<crate::dto::Project, ApiError> {
        self.json("POST", "api/projects", Some(serde_json::json!({ "name": name, "objective": objective })))
    }
    pub fn update_project(&self, id: &str, name: &str, objective: &str) -> Result<crate::dto::Project, ApiError> {
        self.json("PATCH", &format!("api/projects/{id}"), Some(serde_json::json!({ "name": name, "objective": objective })))
    }
    /// The meetings stay; they are no longer in the project.
    pub fn delete_project(&self, id: &str) -> Result<(), ApiError> {
        let _: serde_json::Value = self.json("DELETE", &format!("api/projects/{id}"), None)?;
        Ok(())
    }
    /// Roll every meeting's report up into one overview (written by the AI; answers when done).
    pub fn summarize_project(&self, id: &str) -> Result<crate::dto::Project, ApiError> {
        self.json("POST", &format!("api/projects/{id}/summary"), Some(serde_json::json!({})))
    }
    /// A reference file's text, for the AI in every meeting of the project.
    pub fn add_project_file(&self, id: &str, f: &crate::dto::NewFile) -> Result<crate::dto::KnowledgeFile, ApiError> {
        self.json("POST", &format!("api/projects/{id}/files"), Some(serde_json::json!({ "name": f.name, "mime": f.mime, "text": f.text })))
    }
    pub fn delete_file(&self, file_id: &str) -> Result<(), ApiError> {
        let _: serde_json::Value = self.json("DELETE", &format!("api/files/{file_id}"), None)?;
        Ok(())
    }
    /// Put a meeting in a project (None: in none).
    pub fn move_meeting(&self, meeting_id: &str, project_id: Option<&str>) -> Result<(), ApiError> {
        let _: serde_json::Value = self.json("PATCH", &format!("api/meetings/{meeting_id}"), Some(serde_json::json!({ "projectId": project_id })))?;
        Ok(())
    }
    /// Every meeting you can see (not only the last 50).
    pub fn all_meetings(&self) -> Result<Vec<MeetingSummary>, ApiError> {
        self.json("GET", "api/meetings", None)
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
