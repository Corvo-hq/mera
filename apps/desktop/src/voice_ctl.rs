//! Controller actions for Recognition (your voiceprints, the library, analysis settings) and for
//! recording your voiceprint.
use super::{Controller, Route};
use crate::i18n::t;
use crate::voice::{Enroll, Mic, RecognitionDialog, Step};
use mera_client::enroll::{Guide, GuideEvent};
use std::time::Instant;

impl Controller {
    pub fn load_recognition(&mut self) {
        self.fetch(|api| Ok((api.voiceprints()?, api.voice_library()?)), |c, (v, l)| {
            c.recognition.voiceprints = Some(v);
            c.recognition.library = Some(l);
        });
        // only shown when it loads (a server without it, or no right to read it, leaves it out)
        self.fetch_or(|api| api.analysis_settings(), |c, s| c.recognition.analysis = Some(s), |_, _| {});
    }

    pub fn recognition_dialog(&mut self, d: Option<RecognitionDialog>) {
        self.recognition.open(d);
    }

    /// Do what the open dialog asks; `name` is the contact's new name when renaming.
    pub fn confirm_recognition(&mut self, name: &str) {
        let Some(d) = self.recognition.dialog.clone() else { return };
        let name = name.trim().to_owned();
        if matches!(d, RecognitionDialog::RenameContact(_)) && name.is_empty() {
            return;
        }
        self.recognition.busy = true;
        let notice = matches!(d, RecognitionDialog::DeleteVoiceprint(_)).then(|| t("voiceprint.deleted"));
        self.fetch_or(
            move |api| match d {
                RecognitionDialog::DeleteVoiceprint(id) => api.delete_voiceprint(&id),
                RecognitionDialog::RenameContact(id) => api.rename_contact(&id, &name),
                RecognitionDialog::DeleteContact(id) => api.delete_contact(&id),
                RecognitionDialog::DeleteSample(id) => api.delete_contact_sample(&id),
            },
            move |c, ()| {
                c.recognition.open(None);
                c.notice = notice;
                c.load_recognition();
            },
            |c, e| {
                c.recognition.busy = false;
                c.failed(e);
            },
        );
    }

    /// Change the analysis settings (admins); shown at once, put back if the server refuses.
    pub fn set_analysis(&mut self, on: Option<bool>, retention: Option<&str>) {
        let Some(before) = self.recognition.analysis.clone() else { return };
        let mut patch = serde_json::Map::new();
        let mut after = before.clone();
        if let Some(on) = on {
            after.post_meeting_analysis = on;
            patch.insert("postMeetingAnalysis".into(), on.into());
        }
        if let Some(r) = retention {
            after.audio_retention = r.to_owned();
            patch.insert("audioRetention".into(), r.into());
        }
        self.recognition.analysis = Some(after);
        self.fetch_or(
            move |api| api.patch_workspace(serde_json::Value::Object(patch)),
            |_, ()| {},
            move |c, e| {
                c.recognition.analysis = Some(before);
                c.failed(e);
            },
        );
    }

    // ---- recording your voiceprint -----------------------------------------------------------

    /// Open the recording flow; `language` and `replace` when re-recording one.
    pub fn start_enroll(&mut self, language: Option<String>, replace: Option<String>) {
        self.go(Route::Enroll);
        self.enroll = Some(Enroll::new(language, replace));
        self.fetch(|api| api.passages(), |c, p| {
            if let Some(e) = c.enroll.as_mut() {
                e.all_passages = Some(p);
            }
        });
    }

    pub fn enroll_language(&mut self, language: &str) {
        if let Some(e) = self.enroll.as_mut() {
            e.language = Some(language.to_owned());
        }
    }

    pub fn enroll_before(&mut self, open: bool) {
        if let Some(e) = self.enroll.as_mut() {
            e.before_open = open;
        }
    }

    /// Agree and go on to the first passage.
    pub fn enroll_agree(&mut self) {
        let Some(e) = self.enroll.as_mut() else { return };
        let (Some(lang), Some(all)) = (e.language.clone(), e.all_passages.as_ref()) else { return };
        let passages = all.of(&lang).to_vec();
        if e.passages != passages {
            // another language: what was read before does not count
            e.passages = passages;
            e.takes = [None, None, None];
        }
        e.show(Step::Passage(0));
        if self.guide.as_ref().is_none_or(|(l, _)| *l != lang) {
            self.guide = self.api.as_ref().map(|api| (lang.clone(), Guide::start(api, &lang)));
        }
    }

    pub fn enroll_back(&mut self) {
        self.enroll_mic = None;
        let Some(e) = self.enroll.as_mut() else { return };
        if let Some(step) = e.back() {
            e.show(step);
        }
    }

    /// The microphone button: start reading, pause, or carry on.
    pub fn enroll_mic(&mut self) {
        let Some(e) = self.enroll.as_mut() else { return };
        let Some(i) = e.index() else { return };
        if e.mic == Mic::Recording {
            self.enroll_mic = None;
            e.mic = Mic::Paused;
            return;
        }
        match (self.microphone)() {
            Ok(cap) => {
                if e.mic == Mic::Idle {
                    if let Some((_, g)) = &self.guide {
                        g.passage(i);
                    }
                }
                e.begin();
                self.enroll_mic = Some(cap);
            }
            Err(err) => e.error = Some(crate::i18n::tf("enroll.micError", &[("error", &err)])),
        }
    }

    /// Paused: read the passage again from the top.
    pub fn enroll_restart(&mut self) {
        if let Some(e) = self.enroll.as_mut() {
            e.mic = Mic::Idle;
            e.pointer = 0;
            e.current = Default::default();
        }
    }

    /// "Done reading" (or the passage was heard through).
    pub fn enroll_finish(&mut self) {
        let Some(e) = self.enroll.as_mut() else { return };
        if e.finish() {
            self.enroll_mic = None;
        }
    }

    /// A passage read before: keep it and go on.
    pub fn enroll_next(&mut self) {
        let Some(e) = self.enroll.as_mut() else { return };
        if let Some(i) = e.index().filter(|&i| e.takes[i].is_some()) {
            e.show(if i < 2 { Step::Passage(i + 1) } else { Step::Build });
        }
    }

    pub fn build_voiceprint(&mut self) {
        let Some(e) = self.enroll.as_mut() else { return };
        if !e.ready_to_build() || e.building {
            return;
        }
        e.building = true;
        e.error = None;
        let samples: Vec<Vec<i16>> = e.takes.iter().flatten().map(|t| t.samples.clone()).collect();
        let (lang, replace) = (e.language.clone().unwrap_or_else(|| "zh-TW".into()), e.replace.clone());
        self.fetch_or(
            move |api| api.enroll(&samples, &lang, replace.as_deref()),
            |c, _| {
                c.guide = None;
                if let Some(e) = c.enroll.as_mut() {
                    // the recordings are released here: only the server's numbers remain
                    e.takes = [None, None, None];
                    e.building = false;
                    e.step = Step::Done;
                }
            },
            |c, err| {
                if let Some(e) = c.enroll.as_mut() {
                    e.building = false;
                    e.error = Some(err.to_string());
                }
                if matches!(err, mera_client::ApiError::Unauthorized) {
                    c.failed(err);
                }
            },
        );
    }

    /// Leave the flow (for Recognition).
    pub fn leave_enroll(&mut self) {
        if self.onboarding.is_some() {
            // the first run: done once the voiceprint is made; else back to the profile
            if self.enroll.as_ref().is_some_and(|e| e.step == crate::voice::Step::Done) {
                return self.finish_onboarding();
            }
            return self.go(Route::Onboarding);
        }
        self.go(Route::Settings("recognition".into()));
    }

    pub(super) fn close_enroll(&mut self) {
        self.enroll = None;
        self.enroll_mic = None;
        self.guide = None;
    }

    /// Captured audio, what the guide heard, quiet and the passage's end. True if anything changed.
    pub(super) fn enroll_tick(&mut self) -> bool {
        let Some(e) = self.enroll.as_mut() else { return false };
        let now = Instant::now();
        let mut changed = e.mic == Mic::Recording;
        if let Some(cap) = &self.enroll_mic {
            for frame in cap.frames.try_iter() {
                if let Some((_, g)) = &self.guide {
                    g.audio(&frame);
                }
                e.frame(&frame, now);
            }
        }
        if let Some((_, g)) = &self.guide {
            for ev in g.events.try_iter() {
                changed = true;
                match ev {
                    GuideEvent::Ready { simulated } => e.simulated = simulated,
                    GuideEvent::Heard(text) => e.heard(&text, now),
                    // the guide only lights the words: reading still works without it
                    GuideEvent::Error(msg) => log::warn!("reading guide: {msg}"),
                }
            }
        }
        if e.should_finish(now) {
            self.enroll_finish();
        }
        changed
    }
}
