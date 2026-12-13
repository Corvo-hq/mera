//! Controller actions for friends, switching the app's language, and the first run (onboarding).
use super::{Controller, Route};
use crate::i18n::t;
use serde_json::json;

/// Where people heard of Mera (as the server takes it).
pub const REFERRAL_SOURCES: [&str; 7] = ["search", "social", "colleague", "community", "media", "event", "other"];

#[derive(Default, Debug, Clone, PartialEq)]
pub struct Onboarding {
    pub referral: Option<String>,
    pub busy: bool,
}

impl Controller {
    pub(super) fn load_friends(&mut self) {
        self.fetch(|api| api.friends(), |c, list| c.friends.list = Some(list));
    }

    pub fn add_friend(&mut self, typed: &str) {
        let Some(username) = crate::friends::username(typed) else { return };
        self.friends.busy = true;
        self.fetch_or(
            move |api| api.add_friend(&username),
            |c, _| {
                c.friends.busy = false;
                c.notice = Some(t("friends.sent"));
                c.friends.fill = Some(String::new());
                c.load_friends();
            },
            |c, e| {
                c.friends.busy = false;
                c.failed(e);
            },
        );
    }

    pub fn accept_friend(&mut self, user_id: &str) {
        let id = user_id.to_owned();
        self.fetch(move |api| api.accept_friend(&id), |c, ()| c.load_friends());
    }

    /// Decline a request at once; unfriending or taking a request back is asked first.
    pub fn remove_friend(&mut self, user_id: &str, confirmed: bool) {
        let incoming = self.friends.list.iter().flatten().any(|f| f.user_id == user_id && f.status == "incoming");
        if !confirmed && !incoming {
            self.friends.confirm_remove = Some(user_id.to_owned());
            return;
        }
        self.friends.confirm_remove = None;
        let id = user_id.to_owned();
        self.fetch(move |api| api.remove_friend(&id), |c, ()| c.load_friends());
    }

    /// The fields were made again (the language changed): put back what they showed.
    pub fn refill(&mut self) {
        self.settings.fill_profile();
        self.settings.fill_domains();
        if self.onboarding.is_some() {
            self.open_onboarding();
        }
    }

    pub fn friend_dialog(&mut self, confirm: Option<String>, qr: bool) {
        self.friends.confirm_remove = confirm;
        self.friends.qr_open = qr;
    }

    pub fn my_link(&self) -> Option<String> {
        let u = &self.settings.account.as_ref()?.user.username;
        Some(crate::friends::share_link(&self.server, u))
    }

    /// The app speaks `locale` from now on; signed in, your account remembers it too.
    pub fn switch_locale(&mut self, locale: &str) {
        let locale = if locale == "en" { "en" } else { "zh-TW" };
        crate::i18n::init(locale);
        self.cfg.locale = Some(locale.to_owned());
        let _ = self.cfg.save(&self.cfg_path);
        if self.api.is_some() && self.cfg.token.is_some() {
            self.patch_me(json!({ "locale": locale }), true);
        }
    }

    /// First run: a few words about you, then your voiceprint (which can wait).
    pub(super) fn open_onboarding(&mut self) {
        if self.onboarding.is_none() {
            self.onboarding = Some(Onboarding::default());
        }
        match &self.settings.account {
            Some(a) => {
                self.settings.fill.push(("onboard_name", a.user.name.clone()));
                self.settings.fill.push(("onboard_job", a.user.job_title.clone()));
            }
            None => self.fetch_or(
                |api| api.account(),
                |c, a| {
                    c.settings.account = Some(a);
                    c.open_onboarding();
                },
                |_, _| {},
            ),
        }
    }

    pub fn onboarding_referral(&mut self, r: &str) {
        if let Some(o) = self.onboarding.as_mut() {
            o.referral = if o.referral.as_deref() == Some(r) { None } else { Some(r.to_owned()) };
        }
    }

    /// Keep the profile and go on to the voiceprint, in the language you speak.
    pub fn onboarding_profile(&mut self, name: &str, job: &str) {
        let Some(o) = self.onboarding.as_mut() else { return };
        if name.trim().is_empty() || o.busy {
            return;
        }
        o.busy = true;
        let patch = json!({ "name": name.trim(), "jobTitle": if job.trim().is_empty() { serde_json::Value::Null } else { job.trim().into() }, "referralSource": o.referral });
        self.fetch_or(
            move |api| api.patch_me(patch),
            |c, a| {
                if let Some(o) = c.onboarding.as_mut() {
                    o.busy = false;
                }
                c.user_name = Some(a.user.name.clone());
                let lang = a.user.locale.clone();
                c.settings.account = Some(a);
                c.start_enroll(Some(lang), None);
            },
            |c, e| {
                if let Some(o) = c.onboarding.as_mut() {
                    o.busy = false;
                }
                c.failed(e);
            },
        );
    }

    /// Done (or the voiceprint skipped): not asked again.
    pub fn finish_onboarding(&mut self) {
        self.fetch(|api| api.patch_me(json!({ "onboarded": true })), |c, a| {
            c.onboarding = None;
            c.settings.account = Some(a);
            c.go(Route::Meetings);
        });
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_referral_sources_are_the_servers() {
        let shared = include_str!("../../../packages/shared/src/index.ts");
        let line = shared.lines().find(|l| l.contains("export const REFERRAL_SOURCES")).unwrap();
        let theirs: Vec<&str> = line.split('"').skip(1).step_by(2).collect();
        assert_eq!(theirs, super::REFERRAL_SOURCES);
    }
}
