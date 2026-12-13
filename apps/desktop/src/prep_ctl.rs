//! Controller actions for setting a meeting up before it starts, and for its live cards.
use super::Controller;
use crate::i18n::t;
use crate::prep::{Prep, Who, people};
use mera_client::ApiError;
use std::path::PathBuf;

impl Controller {
    /// The page, with your defaults; the agents, projects and people come from the server.
    pub(super) fn open_prepare(&mut self, project: Option<String>) {
        if self.prep.is_some() {
            return;
        }
        let a = self.settings.account.as_ref();
        let prefs = a.map(|a| a.user.prefs.clone()).unwrap_or_default();
        let agent = a.and_then(|a| a.user.default_agent_id.clone());
        self.prep = Some(Prep::new(project, agent, prefs.default_translate_to, prefs.default_capture == "mic"));
        if a.is_none() {
            // not signed in long enough to know your defaults yet
            self.fetch_or(
                |api| api.account(),
                |c, a| {
                    if let Some(p) = c.prep.as_mut() {
                        p.agent_id = a.user.default_agent_id.clone();
                        p.translate_to = a.user.prefs.default_translate_to.clone();
                        p.mic_only = a.user.prefs.default_capture == "mic";
                    }
                },
                |_, _| {},
            );
        }
        self.fetch(|api| api.agents(), |c, agents| {
            if let Some(p) = c.prep.as_mut() {
                p.agents = Some(agents);
            }
        });
        self.fetch_or(|api| api.projects(), |c, list| {
            if let Some(p) = c.prep.as_mut() {
                p.projects = list;
            }
        }, |_, _| {});
        self.fetch_or(
            |api| Ok((api.account()?.user.id, api.workspace_members().unwrap_or_default(), api.friends().unwrap_or_default())),
            move |c, (me, members, friends)| {
                if let Some(p) = c.prep.as_mut() {
                    p.people = people(&me, &members, &friends);
                }
            },
            |_: &mut Controller, _: ApiError| {},
        );
    }

    fn prep(&mut self) -> Option<&mut Prep> {
        self.prep.as_mut()
    }

    pub fn prep_agent(&mut self, id: &str) {
        if let Some(p) = self.prep() {
            p.agent_id = Some(id.to_owned());
        }
    }
    pub fn prep_project(&mut self, id: Option<&str>) {
        if let Some(p) = self.prep() {
            p.project_id = id.map(str::to_owned);
        }
    }
    pub fn prep_language(&mut self, lang: &str) {
        if let Some(p) = self.prep() {
            p.language = lang.to_owned();
        }
    }
    pub fn prep_translate(&mut self, lang: Option<&str>) {
        if let Some(p) = self.prep() {
            p.translate_to = lang.map(str::to_owned);
        }
    }
    pub fn prep_mic_only(&mut self, on: bool) {
        if let Some(p) = self.prep() {
            p.mic_only = on;
        }
    }
    pub fn prep_participant(&mut self, user_id: &str) {
        if let Some(p) = self.prep() {
            p.toggle_participant(user_id);
        }
    }
    pub fn prep_add_role(&mut self) {
        if let Some(p) = self.prep() {
            p.add_role();
        }
    }
    pub fn prep_role_who(&mut self, i: usize, who: Who) {
        if let Some(r) = self.prep().and_then(|p| p.roles.get_mut(i)) {
            *r = who;
        }
    }
    pub fn prep_remove_role(&mut self, i: usize, texts: &[String], names: &[String]) {
        if let Some(p) = self.prep() {
            p.remove_role(i, texts, names);
        }
    }

    /// Background files: read here (only their text goes to the server, once the meeting is made).
    pub fn prep_add_files(&mut self, paths: Vec<PathBuf>) {
        let Some(p) = self.prep() else { return };
        if paths.is_empty() {
            return;
        }
        p.reading = true;
        self.fetch_or(
            move |_| {
                let (mut ok, mut bad) = (vec![], vec![]);
                for path in paths {
                    match crate::files::read(&path) {
                        Ok(f) => ok.push(f),
                        Err(e) => bad.push(e),
                    }
                }
                Ok((ok, bad))
            },
            |c, (ok, bad)| {
                if let Some(p) = c.prep.as_mut() {
                    p.reading = false;
                    p.files.extend(ok);
                }
                if !bad.is_empty() {
                    c.notice = Some(bad.join("\n"));
                }
            },
            |c, e| c.failed(e),
        );
    }

    pub fn prep_remove_file(&mut self, i: usize) {
        if let Some(p) = self.prep() {
            if i < p.files.len() {
                p.files.remove(i);
            }
        }
    }

    /// Make the meeting, give it its files, and start recording it.
    pub fn start_prepared(&mut self, objective: &str, title: &str, role_texts: &[String], role_names: &[String]) {
        if self.recording.is_some() {
            self.notice = Some(t("alreadyRecording"));
            return;
        }
        let Some(p) = self.prep.as_mut() else { return };
        if p.starting {
            return;
        }
        let Some(new) = p.meeting(objective, title, role_texts, role_names) else { return };
        p.starting = true;
        let files = p.files.clone();
        self.fetch_or(
            move |api| {
                let m = api.create_meeting(&new)?;
                let mut failed = vec![];
                for f in &files {
                    if let Err(e) = api.add_meeting_file(&m.id, f) {
                        failed.push(format!("{}: {e}", f.name));
                    }
                }
                Ok((m, failed))
            },
            |c, (m, failed)| {
                c.prep = None;
                if !failed.is_empty() {
                    c.notice = Some(failed.join("\n"));
                }
                c.route = super::Route::Meetings;
                c.refresh();
                c.begin(m);
            },
            |c, e| {
                if let Some(p) = c.prep.as_mut() {
                    p.starting = false;
                }
                c.failed(e);
            },
        );
    }

    /// Put the newest card away on the caption window (it stays on the main window).
    pub fn dismiss_card(&mut self) {
        self.live.dismiss();
    }
}
