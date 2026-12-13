//! Controller actions for Settings (every tab but Recognition's voiceprints, in `voice_ctl.rs`).
use super::{Controller, Route};
use crate::i18n::t;
use crate::settings::{SettingsDialog, is_admin, provider_values, split_terms, step_min_seconds, step_threshold};
use mera_client::ApiError;
use mera_client::dto::Account;
use serde_json::json;

impl Controller {
    pub(super) fn load_account(&mut self) {
        self.fetch_or(|api| api.account(), |c, a| c.set_account(a), |_, _| {});
        // requests waiting for you show on the side bar
        self.fetch_or(|api| api.friends(), |c, list| c.friends.list = Some(list), |_, _| {});
    }

    fn set_account(&mut self, a: Account) {
        self.role = Some(a.workspace.role.clone());
        self.me = Some(a.user.id.clone());
        let first_run = !a.user.onboarded && self.onboarding.is_none();
        self.settings.account = Some(a);
        // a new account: the first run, once
        if first_run && self.route == Route::Meetings && self.recording.is_none() {
            self.onboarding = Some(Default::default());
            self.go(Route::Onboarding);
        }
    }

    /// What a tab shows, fetched fresh.
    pub fn load_settings(&mut self, tab: &str) {
        self.settings.dialog = None;
        self.settings.fresh_token = None;
        self.fetch(|api| api.account(), |c, a| {
            c.set_account(a);
            c.settings.fill_profile();
        });
        match tab {
            "recognition" => {
                self.load_recognition();
                self.fetch(|api| api.vocabulary(), |c, v| c.settings.vocabulary = Some(v));
            }
            "team" => self.load_team(),
            "agents" => self.fetch(|api| api.agents(), |c, a| c.settings.agents = Some(a)),
            "providers" => self.load_providers(true),
            "integrations" => {
                self.fetch_or(|api| api.google_status(), |c, g| c.settings.google = Some(g), |_, _| {});
                self.fetch(|api| api.mcp_tokens(), |c, t| c.settings.tokens = Some(t));
            }
            "usage" => self.fetch(|api| api.usage(), |c, u| c.settings.usage = Some(u)),
            "account" => {
                self.fetch(|api| api.sign_in_methods(), |c, m| c.settings.methods = Some(m));
                self.fetch(|api| api.sessions(), |c, s| c.settings.sessions = Some(s));
            }
            _ => {}
        }
    }

    fn load_team(&mut self) {
        self.fetch(|api| api.workspace_members(), |c, m| c.settings.members = Some(m));
        // invites are for admins; anyone else is refused, which is not an error here
        self.fetch_or(|api| api.invites(), |c, i| c.settings.invites = Some(i), |c, _| c.settings.invites = None);
    }

    fn load_providers(&mut self, fill: bool) {
        self.fetch(|api| api.providers(), move |c, p| {
            c.settings.providers = Some(p);
            if fill {
                c.settings.fill_domains();
            }
        });
    }

    /// Run `job`, then `after` (a reload); errors become the notice.
    fn settle(&mut self, job: impl FnOnce(&mera_client::Api) -> Result<(), ApiError> + Send + 'static, after: impl FnOnce(&mut Controller) + Send + 'static) {
        self.settings.busy = true;
        self.fetch_or(
            job,
            |c, ()| {
                c.settings.busy = false;
                after(c);
            },
            |c, e| {
                c.settings.busy = false;
                c.failed(e);
            },
        );
    }

    pub fn settings_dialog(&mut self, d: Option<SettingsDialog>) {
        self.settings.open(d);
    }

    // ---- profile, general, meetings ----------------------------------------------------------

    /// Change your profile or preferences; `quiet`: no "Saved".
    pub fn patch_me(&mut self, patch: serde_json::Value, quiet: bool) {
        let locale = patch["locale"].as_str().map(str::to_owned);
        self.fetch(move |api| api.patch_me(patch), move |c, a| {
            c.user_name = Some(a.user.name.clone());
            c.set_account(a);
            if let Some(l) = locale {
                // the app speaks it from now on, and next time
                crate::i18n::init(&l);
                c.cfg.locale = Some(l);
                let _ = c.cfg.save(&c.cfg_path);
            }
            if !quiet {
                c.notice = Some(t("common.saved"));
            }
        });
    }

    pub fn set_pref(&mut self, key: &str, value: serde_json::Value) {
        self.patch_me(json!({ "prefs": { key: value } }), true);
    }

    pub fn save_profile(&mut self, name: &str, username: &str, job: &str) {
        let username = username.trim().to_lowercase();
        if name.trim().is_empty() {
            return;
        }
        if !crate::settings::valid_username(&username) {
            self.notice = Some(t("settings.usernameHint"));
            return;
        }
        self.patch_me(json!({ "name": name.trim(), "username": username, "jobTitle": job.trim() }), false);
    }

    /// Light, dark or the system's: here and on the server.
    pub fn set_theme(&mut self, theme: &str) {
        self.theme = super::Theme::from_config(match theme {
            "light" | "dark" => Some(theme),
            _ => None,
        });
        self.cfg.theme = self.theme.to_config();
        let _ = self.cfg.save(&self.cfg_path);
        // signed in: the account keeps it too
        if self.api.is_some() && self.cfg.token.is_some() {
            self.patch_me(json!({ "theme": theme }), true);
        }
    }

    /// A picture for your profile: cut square, 256 px, sent as a PNG.
    pub fn set_avatar(&mut self, path: std::path::PathBuf) {
        self.settings.busy = true;
        self.fetch_or(
            move |api| {
                let url = crate::avatar::data_url(&path).map_err(ApiError::Invalid)?;
                api.patch_me(json!({ "avatarUrl": url }))
            },
            |c, a| {
                c.settings.busy = false;
                c.set_account(a);
                c.notice = Some(t("common.saved"));
            },
            |c, e| {
                c.settings.busy = false;
                c.notice = Some(match e {
                    ApiError::Invalid(m) => m,
                    e => e.to_string(),
                });
            },
        );
    }

    pub fn remove_avatar(&mut self) {
        self.patch_me(json!({ "avatarUrl": null }), true);
    }

    // ---- team --------------------------------------------------------------------------------

    pub fn rename_workspace(&mut self, name: &str) {
        let name = name.trim().to_owned();
        if name.is_empty() {
            return;
        }
        self.settle(move |api| api.rename_workspace(&name), |c| {
            c.notice = Some(t("common.saved"));
            c.load_account();
        });
    }

    pub fn set_member_role(&mut self, user_id: &str, role: &str) {
        let (id, role) = (user_id.to_owned(), role.to_owned());
        self.settle(move |api| api.set_member_role(&id, &role), |c| {
            c.settings.open(None);
            c.load_team();
        });
    }

    pub fn remove_member(&mut self, user_id: &str) {
        let id = user_id.to_owned();
        self.settle(move |api| api.remove_member(&id), |c| {
            c.settings.open(None);
            c.load_team();
        });
    }

    pub fn set_invite_role(&mut self, role: &str) {
        self.settings.invite_role = role.to_owned();
    }

    pub fn invite(&mut self, email: &str) {
        let email = email.trim().to_owned();
        if !email.contains('@') {
            return;
        }
        let role = if self.settings.invite_role.is_empty() { "member".to_owned() } else { self.settings.invite_role.clone() };
        self.settle(move |api| api.invite(&email, &role), |c| {
            c.notice = Some(t("team.invited"));
            c.settings.fill.push(("invite_email", String::new()));
            c.load_team();
        });
    }

    pub fn delete_invite(&mut self, id: &str) {
        let id = id.to_owned();
        self.settle(move |api| api.delete_invite(&id), |c| c.load_team());
    }

    // ---- agents ------------------------------------------------------------------------------

    pub fn edit_agent(&mut self, id: Option<&str>) {
        self.settings.edit_agent(id);
    }

    pub fn toggle_agent_card(&mut self, card: &str) {
        self.settings.draft.toggle(card);
    }

    /// The instructions, from the clipboard or a file (they run to many lines).
    pub fn set_agent_prompt(&mut self, text: String) {
        self.settings.draft.prompt = text.trim().to_owned();
    }

    pub fn save_agent(&mut self, name: &str, description: &str) {
        let d = self.settings.draft.clone();
        if !d.ready(name) {
            return;
        }
        let (name, description) = (name.trim().to_owned(), description.trim().to_owned());
        self.settle(move |api| api.save_agent(d.id.as_deref(), &name, &description, &d.prompt, &d.cards), |c| {
            c.settings.open(None);
            c.fetch(|api| api.agents(), |c, a| c.settings.agents = Some(a));
        });
    }

    pub fn delete_agent(&mut self, id: &str) {
        let id = id.to_owned();
        self.settle(move |api| api.delete_agent(&id), |c| {
            c.settings.open(None);
            c.fetch(|api| api.agents(), |c, a| c.settings.agents = Some(a));
        });
    }

    /// The agent your new meetings start with.
    pub fn make_default_agent(&mut self, id: &str) {
        self.patch_me(json!({ "defaultAgentId": id }), true);
    }

    // ---- providers ---------------------------------------------------------------------------

    /// Change workspace settings (admins); shown at once, put back if the server refuses.
    fn patch_workspace(&mut self, patch: serde_json::Value, apply: impl FnOnce(&mut mera_client::dto::WorkspaceSettings)) {
        if !is_admin(self.role.as_deref()) {
            return;
        }
        let Some(p) = self.settings.providers.as_mut() else { return };
        let before = p.settings.clone();
        apply(&mut p.settings);
        self.fetch_or(
            move |api| api.patch_workspace(patch),
            |_, ()| {},
            move |c, e| {
                if let Some(p) = c.settings.providers.as_mut() {
                    p.settings = before;
                }
                c.failed(e);
            },
        );
    }

    pub fn choose_provider(&mut self, kind: &str, id: &str) {
        let (k, v) = (kind.to_owned(), id.to_owned());
        self.patch_workspace(json!({ kind: id }), move |s| match k.as_str() {
            "asr" => s.asr = v,
            "voiceprint" => s.voiceprint = v,
            "llm" => s.llm = v,
            _ => s.translation = v,
        });
    }

    pub fn step_threshold(&mut self, up: bool) {
        let Some(v) = self.settings.providers.as_ref().map(|p| step_threshold(p.settings.speaker_threshold, up)) else { return };
        self.patch_workspace(json!({ "speakerThreshold": v }), move |s| s.speaker_threshold = v);
    }

    pub fn step_min_seconds(&mut self, up: bool) {
        let Some(v) = self.settings.providers.as_ref().map(|p| step_min_seconds(p.settings.speaker_min_seconds, up)) else { return };
        self.patch_workspace(json!({ "speakerMinSeconds": v }), move |s| s.speaker_min_seconds = v);
    }

    pub fn toggle_live_cards(&mut self) {
        let Some(v) = self.settings.providers.as_ref().map(|p| !p.settings.live_cards) else { return };
        self.patch_workspace(json!({ "liveCards": v }), move |s| s.live_cards = v);
    }

    pub fn toggle_post_identify(&mut self) {
        let Some(v) = self.settings.providers.as_ref().map(|p| !p.settings.post_meeting_identify) else { return };
        self.patch_workspace(json!({ "postMeetingIdentify": v }), move |s| s.post_meeting_identify = v);
    }

    pub fn save_domains(&mut self, domains: &str) {
        let v = domains.trim().to_owned();
        let v2 = v.clone();
        self.patch_workspace(json!({ "allowedEmailDomains": v }), move |s| s.allowed_email_domains = v2);
        self.notice = Some(t("common.saved"));
    }

    /// Store the open provider dialog's fields (`typed` in field order). The keys go to the server
    /// and are never shown again.
    pub fn save_provider(&mut self, typed: Vec<String>) {
        let Some(SettingsDialog::Provider(id)) = self.settings.dialog.clone() else { return };
        let Some(p) = self.settings.provider(&id) else { return };
        let values = provider_values(p, &typed);
        self.settle(move |api| api.set_provider(&id, &values), |c| {
            c.settings.open(None);
            c.notice = Some(t("common.saved"));
            c.load_providers(false);
        });
    }

    pub fn test_provider(&mut self, id: &str) {
        let id = id.to_owned();
        self.settings.testing = Some(id.clone());
        self.settings.tests.remove(&id);
        let id2 = id.clone();
        self.fetch_or(
            move |api| api.test_provider(&id),
            move |c, r| {
                c.settings.testing = None;
                c.settings.tests.insert(id2, r);
            },
            |c, e| {
                c.settings.testing = None;
                c.failed(e);
            },
        );
    }

    // ---- integrations ------------------------------------------------------------------------

    /// A page of the web app in the browser (what needs the browser's own sign-in, like Google).
    pub fn open_web(&mut self, path: &str) {
        let url = format!("{}/{}", self.server.trim_end_matches('/'), path.trim_start_matches('/'));
        super::open_in_browser(&url);
    }

    pub fn disconnect_google(&mut self) {
        self.settle(|api| api.disconnect_google(), |c| c.fetch(|api| api.google_status(), |c, g| c.settings.google = Some(g)));
    }

    pub fn mcp_url(&self) -> String {
        format!("{}/mcp", self.server.trim_end_matches('/'))
    }

    pub fn copy(&mut self, text: &str) {
        self.clipboard = Some(text.to_owned());
        self.notice = Some(t("common.copied"));
    }

    pub fn create_token(&mut self, name: &str) {
        let name = if name.trim().is_empty() { "Claude".to_owned() } else { name.trim().to_owned() };
        self.settings.busy = true;
        self.fetch(move |api| api.create_mcp_token(&name), |c, tok| {
            c.settings.busy = false;
            c.settings.fresh_token = Some(tok);
            c.fetch(|api| api.mcp_tokens(), |c, t| c.settings.tokens = Some(t));
        });
    }

    pub fn revoke_token(&mut self, id: &str) {
        let id = id.to_owned();
        self.settle(move |api| api.revoke_mcp_token(&id), |c| c.fetch(|api| api.mcp_tokens(), |c, t| c.settings.tokens = Some(t)));
    }

    // ---- account -----------------------------------------------------------------------------

    pub fn revoke_session(&mut self, id: &str) {
        let id = id.to_owned();
        self.settle(move |api| api.revoke_session(&id), |c| {
            c.notice = Some(t("security.signedOut"));
            c.fetch(|api| api.sessions(), |c, s| c.settings.sessions = Some(s));
        });
    }

    pub fn revoke_other_sessions(&mut self) {
        self.settle(|api| api.revoke_other_sessions(), |c| {
            c.notice = Some(t("security.signedOutOthers"));
            c.fetch(|api| api.sessions(), |c, s| c.settings.sessions = Some(s));
        });
    }

    /// Delete your account: only once your email is typed exactly. Then this app is signed out.
    pub fn delete_account(&mut self, typed: &str) {
        let Some(email) = self.settings.account.as_ref().map(|a| a.user.email.clone()) else { return };
        if typed.trim() != email {
            return;
        }
        self.settle(|api| api.delete_account(), |c| c.sign_out());
    }

    // ---- vocabulary --------------------------------------------------------------------------

    pub fn add_terms(&mut self, text: &str) {
        let terms = split_terms(text);
        if terms.is_empty() {
            return;
        }
        self.settle(
            move |api| {
                for t in &terms {
                    api.add_term(t)?;
                }
                Ok(())
            },
            |c| {
                c.settings.fill.push(("term", String::new()));
                c.fetch(|api| api.vocabulary(), |c, v| c.settings.vocabulary = Some(v));
            },
        );
    }

    pub fn delete_term(&mut self, id: &str) {
        let id = id.to_owned();
        self.settle(move |api| api.delete_term(&id), |c| c.fetch(|api| api.vocabulary(), |c, v| c.settings.vocabulary = Some(v)));
    }

    /// Settings → a tab.
    pub fn settings_tab(&mut self, tab: &str) {
        self.go(Route::Settings(tab.to_owned()));
    }
}
