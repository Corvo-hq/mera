//! Settings: the tabs and what each shows. The state lives here; the actions are on `Controller`
//! (`settings_ctl.rs`). Recognition has its own module (`voice.rs`).
use mera_client::dto::{Account, Agent, GoogleStatus, Invite, McpToken, Providers, SignInMethods, SignInSession, TestResult, Usage, VocabularyTerm, WorkspaceMember};
use std::collections::BTreeMap;

/// The tabs, in order: (id, string key).
pub const TABS: [(&str, &str); 10] = [
    ("profile", "settings.tabs.profile"),
    ("general", "settings.tabs.general"),
    ("meetings", "settings.tabs.meetings"),
    ("recognition", "settings.tabs.recognition"),
    ("team", "settings.tabs.team"),
    ("agents", "settings.tabs.agents"),
    ("providers", "settings.tabs.providers"),
    ("integrations", "settings.tabs.integrations"),
    ("usage", "settings.tabs.usage"),
    ("account", "settings.tabs.account"),
];

/// A tab by id; old names and unknown ones land somewhere sensible.
pub fn tab(id: &str) -> &'static str {
    match id {
        "voiceprint" | "vocabulary" => "recognition",
        _ => TABS.iter().find(|(t, _)| *t == id).map_or("profile", |(t, _)| t),
    }
}

pub const ROLES: [&str; 4] = ["owner", "admin", "member", "viewer"];
pub const CARD_TYPES: [&str; 7] = ["question", "context", "knowledge", "response", "steer", "decision", "risk"];
pub const PROVIDER_KINDS: [&str; 4] = ["asr", "voiceprint", "llm", "translation"];
pub const TIMEZONES: [&str; 9] = ["Asia/Taipei", "Asia/Tokyo", "Asia/Singapore", "Asia/Hong_Kong", "UTC", "Europe/London", "Europe/Berlin", "America/New_York", "America/Los_Angeles"];
/// Provider fields a dialog can show at once.
pub const MAX_FIELDS: usize = 6;

/// The choices for a kind of provider, in the order the web shows them.
pub fn provider_options(kind: &str) -> &'static [&'static str] {
    match kind {
        "asr" => &["local", "deepgram", "soniox", "speechmatics", "webspeech", "mock"],
        "voiceprint" => &["builtin", "pyannote", "mock", "none"],
        "llm" => &["aigateway", "anthropic", "openai", "claudecode", "codex", "mock"],
        "translation" => &["llm", "asr", "deepl", "none"],
        _ => &[],
    }
}

pub fn is_admin(role: Option<&str>) -> bool {
    matches!(role, Some("owner" | "admin"))
}

/// The roles you may give `member` (none: you can't change them).
pub fn assignable_roles(my_role: Option<&str>, me: &str, member: &WorkspaceMember) -> Vec<&'static str> {
    let owner = my_role == Some("owner");
    if !is_admin(my_role) || member.user_id == me || (member.role == "owner" && !owner) {
        return vec![];
    }
    ROLES.iter().copied().filter(|r| owner || *r != "owner").collect()
}

/// Admins remove members, but not themselves and not an owner.
pub fn can_remove(my_role: Option<&str>, me: &str, member: &WorkspaceMember) -> bool {
    is_admin(my_role) && member.user_id != me && member.role != "owner"
}

/// Several terms at once: commas (either width) or new lines between them.
pub fn split_terms(text: &str) -> Vec<String> {
    text.split([',', '，', '\n']).map(str::trim).filter(|t| !t.is_empty()).map(str::to_owned).collect()
}

/// "Chrome (macOS)" from a user agent.
pub fn device_name(ua: &str) -> String {
    if ua.is_empty() {
        return "—".into();
    }
    let has = |s: &str| ua.contains(s);
    let browser = if has("Mera Desktop") {
        "Mera Desktop"
    } else if has("Edg/") {
        "Edge"
    } else if has("OPR/") {
        "Opera"
    } else if has("Firefox/") {
        "Firefox"
    } else if has("Chrome/") {
        "Chrome"
    } else if has("Safari/") {
        "Safari"
    } else if ["curl", "node", "undici"].iter().any(|k| ua.to_lowercase().contains(k)) {
        "API client"
    } else {
        "Browser"
    };
    let os = if has("Windows") {
        "Windows"
    } else if has("iPhone") || has("iPad") {
        "iOS"
    } else if has("Mac OS X") {
        "macOS"
    } else if has("Android") {
        "Android"
    } else if has("Linux") {
        "Linux"
    } else {
        ""
    };
    if os.is_empty() { browser.into() } else { format!("{browser} ({os})") }
}

/// The time zones to choose from: yours first if it is not in the list.
pub fn timezones(current: &str) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    if current != "auto" && !current.is_empty() {
        out.push(current.to_owned());
    }
    for z in TIMEZONES {
        if !out.iter().any(|o| o == z) {
            out.push(z.to_owned());
        }
    }
    out
}

/// A usernames the server takes: 3–32 of a–z, 0–9, `_ . -`.
pub fn valid_username(u: &str) -> bool {
    (3..=32).contains(&u.len()) && u.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "_.-".contains(c))
}

/// One step of the voice match threshold, kept within what the server takes.
pub fn step_threshold(v: f64, up: bool) -> f64 {
    ((v + if up { 0.05 } else { -0.05 }).clamp(0.2, 0.9) * 100.0).round() / 100.0
}
pub fn step_min_seconds(v: f64, up: bool) -> f64 {
    (v + if up { 0.5 } else { -0.5 }).clamp(1.0, 20.0)
}

/// An agent being written.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct AgentDraft {
    pub id: Option<String>,
    pub prompt: String,
    pub cards: Vec<String>,
}

impl AgentDraft {
    pub fn toggle(&mut self, card: &str) {
        match self.cards.iter().position(|c| c == card) {
            Some(i) => {
                self.cards.remove(i);
            }
            None => self.cards.push(card.to_owned()),
        }
    }
    /// Saving needs a name, instructions and at least one kind of card.
    pub fn ready(&self, name: &str) -> bool {
        !name.trim().is_empty() && !self.prompt.trim().is_empty() && !self.cards.is_empty()
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum SettingsDialog {
    /// change a member's role, or remove them
    Member(String),
    Agent,
    ViewPrompt(String),
    DeleteAgent(String),
    /// a provider's fields
    Provider(String),
    DeleteAccount,
}

#[derive(Default)]
pub struct Settings {
    pub account: Option<Account>,
    pub members: Option<Vec<WorkspaceMember>>,
    pub invites: Option<Vec<Invite>>,
    pub invite_role: String,
    pub agents: Option<Vec<Agent>>,
    pub draft: AgentDraft,
    pub providers: Option<Providers>,
    pub tests: BTreeMap<String, TestResult>,
    pub testing: Option<String>,
    pub usage: Option<Usage>,
    pub sessions: Option<Vec<SignInSession>>,
    pub methods: Option<SignInMethods>,
    pub google: Option<GoogleStatus>,
    pub tokens: Option<Vec<McpToken>>,
    /// a token just made: shown once
    pub fresh_token: Option<McpToken>,
    pub vocabulary: Option<Vec<VocabularyTerm>>,
    pub dialog: Option<SettingsDialog>,
    /// text for named fields, taken by the view
    pub fill: Vec<(&'static str, String)>,
    /// which provider fields are secrets (shown as dots)
    pub secret_fields: [bool; MAX_FIELDS],
    pub busy: bool,
}

impl Settings {
    pub fn user_id(&self) -> &str {
        self.account.as_ref().map_or("", |a| a.user.id.as_str())
    }
    pub fn provider(&self, id: &str) -> Option<&mera_client::dto::ProviderStatus> {
        self.providers.as_ref()?.providers.iter().find(|p| p.id == id)
    }
    /// The profile fields as they are on the server.
    pub fn fill_profile(&mut self) {
        if let Some(a) = &self.account {
            self.fill = vec![("profile_name", a.user.name.clone()), ("profile_username", a.user.username.clone()), ("profile_job", a.user.job_title.clone()), ("ws_name", a.workspace.name.clone())];
        }
    }
    pub fn fill_domains(&mut self) {
        if let Some(p) = &self.providers {
            self.fill.push(("domains", p.settings.allowed_email_domains.clone()));
        }
    }

    pub fn open(&mut self, d: Option<SettingsDialog>) {
        self.busy = false;
        match &d {
            Some(SettingsDialog::Provider(id)) => {
                // secrets start empty (their masked value is the hint); the rest start as stored
                let fields = self.provider(id).map(|p| p.fields.iter().map(|f| (f.secret, if f.secret { String::new() } else { p.values.get(&f.key).cloned().unwrap_or_default() })).collect::<Vec<_>>()).unwrap_or_default();
                self.secret_fields = [false; MAX_FIELDS];
                for (i, (secret, value)) in fields.into_iter().take(MAX_FIELDS).enumerate() {
                    self.secret_fields[i] = secret;
                    self.fill.push((FIELD_NAMES[i], value));
                }
            }
            Some(SettingsDialog::DeleteAccount) => self.fill.push(("delete_email", String::new())),
            _ => {}
        }
        self.dialog = d;
    }

    /// Open the agent form: a new one, or one of yours to change.
    pub fn edit_agent(&mut self, id: Option<&str>) {
        let agent = id.and_then(|id| self.agents.iter().flatten().find(|a| a.id == id)).cloned();
        self.draft = match &agent {
            Some(a) => AgentDraft { id: Some(a.id.clone()), prompt: a.system_prompt.clone(), cards: a.card_types.clone() },
            None => AgentDraft { id: None, prompt: String::new(), cards: vec!["question".into(), "response".into(), "steer".into()] },
        };
        self.fill.push(("agent_name", agent.as_ref().map(|a| a.name.clone()).unwrap_or_default()));
        self.fill.push(("agent_desc", agent.map(|a| a.description).unwrap_or_default()));
        self.open(Some(SettingsDialog::Agent));
    }
}

/// The provider dialog's fields, by position.
pub const FIELD_NAMES: [&str; MAX_FIELDS] = ["pf0", "pf1", "pf2", "pf3", "pf4", "pf5"];

/// What a provider form sends: every field as typed. An empty secret keeps the stored one.
pub fn provider_values(p: &mera_client::dto::ProviderStatus, typed: &[String]) -> BTreeMap<String, String> {
    p.fields.iter().zip(typed).map(|(f, v)| (f.key.clone(), v.trim().to_owned())).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use mera_client::dto::{ProviderField, ProviderStatus};

    fn member(id: &str, role: &str) -> WorkspaceMember {
        WorkspaceMember { user_id: id.into(), role: role.into(), ..Default::default() }
    }

    #[test]
    fn only_admins_change_roles_and_only_owners_touch_owners() {
        let bob = member("bob", "member");
        assert!(assignable_roles(Some("member"), "me", &bob).is_empty());
        assert_eq!(assignable_roles(Some("admin"), "me", &bob), ["admin", "member", "viewer"], "an admin can't make owners");
        assert_eq!(assignable_roles(Some("owner"), "me", &bob), ROLES);
        assert!(assignable_roles(Some("admin"), "me", &member("o", "owner")).is_empty());
        assert!(!assignable_roles(Some("owner"), "me", &member("o", "owner")).is_empty());
        assert!(assignable_roles(Some("owner"), "me", &member("me", "owner")).is_empty(), "not yourself");
        assert!(can_remove(Some("admin"), "me", &bob));
        assert!(!can_remove(Some("owner"), "me", &member("o", "owner")));
        assert!(!can_remove(Some("admin"), "me", &member("me", "admin")));
        assert!(!can_remove(Some("member"), "me", &bob));
    }

    #[test]
    fn terms_split_on_either_comma_and_new_lines() {
        assert_eq!(split_terms("Mera, pyannote，ECAPA\n 林思妤 ,,"), ["Mera", "pyannote", "ECAPA", "林思妤"]);
        assert!(split_terms(" , ").is_empty());
    }

    #[test]
    fn devices_are_named_from_their_user_agent() {
        assert_eq!(device_name("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120 Safari/537.36"), "Chrome (macOS)");
        assert_eq!(device_name("Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537.36 Edg/120"), "Edge (Windows)");
        assert_eq!(device_name("Mera Desktop"), "Mera Desktop");
        assert_eq!(device_name("curl/8.4"), "API client");
        assert_eq!(device_name(""), "—");
    }

    #[test]
    fn your_time_zone_is_offered_even_if_unlisted() {
        assert_eq!(timezones("Pacific/Auckland")[0], "Pacific/Auckland");
        assert_eq!(timezones("Asia/Taipei").iter().filter(|z| *z == "Asia/Taipei").count(), 1);
        assert_eq!(timezones("auto").len(), TIMEZONES.len());
    }

    #[test]
    fn usernames_and_steps_stay_within_what_the_server_takes() {
        assert!(valid_username("yuan.kai_01"));
        assert!(!valid_username("YK"));
        assert!(!valid_username("Yuankai"), "lower case only");
        assert_eq!(step_threshold(0.88, true), 0.9);
        assert_eq!(step_threshold(0.5, false), 0.45);
        assert_eq!(step_min_seconds(1.0, false), 1.0);
    }

    #[test]
    fn a_provider_form_starts_with_its_settings_but_never_its_keys() {
        let p = ProviderStatus {
            id: "deepgram".into(),
            fields: vec![ProviderField { key: "apiKey".into(), secret: true, ..Default::default() }, ProviderField { key: "model".into(), ..Default::default() }],
            values: [("apiKey".to_owned(), "••••abcd".to_owned()), ("model".to_owned(), "nova-3".to_owned())].into(),
            ..Default::default()
        };
        let mut s = Settings { providers: Some(Providers { providers: vec![p.clone()], ..Default::default() }), ..Default::default() };
        s.open(Some(SettingsDialog::Provider("deepgram".into())));
        assert_eq!(s.fill, [("pf0", String::new()), ("pf1", "nova-3".to_owned())]);
        assert_eq!(s.secret_fields[..2], [true, false]);
        let sent = provider_values(&p, &["".into(), " nova-2 ".into()]);
        assert_eq!(sent.get("apiKey").map(String::as_str), Some(""), "empty: the stored key stays");
        assert_eq!(sent.get("model").map(String::as_str), Some("nova-2"));
    }

    #[test]
    fn an_agent_needs_a_name_instructions_and_a_card() {
        let mut d = AgentDraft { prompt: "Ask about budget".into(), cards: vec!["question".into()], ..Default::default() };
        assert!(d.ready("Sales"));
        assert!(!d.ready("  "));
        d.toggle("question");
        assert!(!d.ready("Sales"));
        d.toggle("risk");
        assert_eq!(d.cards, ["risk"]);
    }

    #[test]
    fn old_tab_names_still_open() {
        assert_eq!(tab("vocabulary"), "recognition");
        assert_eq!(tab("providers"), "providers");
        assert_eq!(tab("nonsense"), "profile");
    }
}
