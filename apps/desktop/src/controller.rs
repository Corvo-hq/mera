//! Everything the desktop app does, without any UI: sign-in by pairing, the meeting list, and a
//! recording (capture → live session → captions). Network calls run on worker threads and come back
//! as `Update`s; `tick()` applies them and the live session's events. Views only read this state
//! and call its methods, so the screens can be redesigned without touching this file.
use crate::i18n::{t, tf};
use mera_capture::{Capture, Sources};
use mera_client::captions::{CaptionLine, Captions};
use mera_client::config::Config;
use mera_client::session::Options;
use mera_client::{Api, ApiError, Event, LiveSession, MeetingSummary, Pairing, PollResult, SessionCommand};
use mera_protocol::{LivePhase, ServerMessage, SpeakerAssignment};
use crate::report::{Dialog, ReportPage, Tab};
use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::mpsc::{Receiver, Sender, channel};
use std::time::{Duration, Instant};

#[path = "voice_ctl.rs"]
mod voice_ctl;
#[path = "settings_ctl.rs"]
mod settings_ctl;
#[path = "prep_ctl.rs"]
mod prep_ctl;
#[path = "friends_ctl.rs"]
pub mod friends_ctl;

#[derive(Debug, Clone, PartialEq)]
pub enum Screen {
    /// enter the server address and sign in
    Connect,
    /// waiting for the browser to approve
    Pairing { user_code: String, verify_url: String },
    Meetings,
}

/// Where the signed-in app is.
#[derive(Debug, Clone, PartialEq)]
pub enum Route {
    Meetings,
    /// a meeting's report
    Meeting(String),
    Projects,
    Project(String),
    /// settings, by tab ("recognition", …)
    Settings(String),
    /// recording your voiceprint
    Enroll,
    /// a meeting set up before it starts (in a project, or none)
    Prepare(Option<String>),
    Friends,
    /// the first run: a few words about you (then your voiceprint)
    Onboarding,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum RecPhase {
    Idle,
    Connecting,
    Calibrating,
    Live,
    Paused,
    Reconnecting(u32),
}

/// Light or dark, or whatever the system uses.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Theme {
    System,
    Light,
    Dark,
}

impl Theme {
    fn from_config(s: Option<&str>) -> Self {
        match s {
            Some("light") => Theme::Light,
            Some("dark") => Theme::Dark,
            _ => Theme::System,
        }
    }
    pub fn to_config(self) -> Option<String> {
        match self {
            Theme::System => None,
            Theme::Light => Some("light".into()),
            Theme::Dark => Some("dark".into()),
        }
    }
    /// whether to draw dark, given whether the system is dark
    pub fn is_dark(self, system_dark: bool) -> bool {
        match self {
            Theme::System => system_dark,
            Theme::Light => false,
            Theme::Dark => true,
        }
    }
}

/// How many recent input levels the meter shows.
pub const LEVEL_BARS: usize = 32;

/// Results of background work.
pub enum Update {
    Paired(Result<Pairing, ApiError>),
    Polled(Result<PollResult, ApiError>),
    Meetings(Result<Vec<MeetingSummary>, ApiError>),
    Created(Result<mera_client::dto::Meeting, ApiError>),
    Named(Result<Vec<SpeakerAssignment>, ApiError>),
    /// a page's result, applied on the UI thread
    Do(Box<dyn FnOnce(&mut Controller) + Send>),
}

pub struct Recording {
    pub meeting_id: String,
    pub title: String,
    // the capture stops when this is dropped
    _capture: Option<Capture>,
    live: LiveSession,
}

pub struct Controller {
    pub screen: Screen,
    pub server: String,
    pub user_name: Option<String>,
    pub meetings: Vec<MeetingSummary>,
    /// a message for the user (error or notice)
    pub notice: Option<String>,
    pub busy: bool,
    pub phase: RecPhase,
    pub elapsed_ms: f64,
    pub sources: Option<Sources>,
    pub recording: Option<Recording>,
    pub theme: Theme,
    /// recent input levels (0..1), newest last, while recording
    pub levels: VecDeque<f32>,
    /// the voice being named (its label), while the name field is open
    pub naming: Option<String>,
    /// the main window should come to the front (set by actions started in the caption window)
    pub want_focus: bool,
    /// the caption window was closed for this recording
    pub overlay_hidden: bool,
    /// the main window was closed: stop and quit
    pub quit_requested: bool,
    pub route: Route,
    /// the open meeting's report page
    pub report: Option<ReportPage>,
    /// text to put on the clipboard (taken by the UI loop)
    pub clipboard: Option<String>,
    /// a speaker's clip playing
    player: Option<mera_capture::Player>,
    /// the signed-in user's id, once asked (to tell "me" from teammates)
    me: Option<String>,
    /// your role in the workspace, once asked
    pub role: Option<String>,
    pub projects: crate::projects::Projects,
    pub project: Option<crate::projects::ProjectPage>,
    pub recognition: crate::voice::Recognition,
    pub settings: crate::settings::Settings,
    /// the meeting being set up (Route::Prepare)
    pub prep: Option<crate::prep::Prep>,
    /// the meeting being recorded: its goal and the AI's cards
    pub live: crate::prep::Live,
    pub friends: crate::friends::Friends,
    /// the first run, while it lasts
    pub onboarding: Option<friends_ctl::Onboarding>,
    pub enroll: Option<crate::voice::Enroll>,
    /// the microphone while reading a passage, and the reading guide
    enroll_mic: Option<Capture>,
    guide: Option<(String, mera_client::enroll::Guide)>,
    captions: Captions,
    api: Option<Api>,
    cfg: Config,
    cfg_path: PathBuf,
    pairing: Option<(Pairing, Instant)>,
    next_poll: Option<Instant>,
    tx: Sender<Update>,
    rx: Receiver<Update>,
    /// how audio is captured; replaced in tests
    pub capture: fn() -> Result<Capture, String>,
    /// the microphone alone (recording your voiceprint); replaced in tests
    pub microphone: fn() -> Result<Capture, String>,
}

impl Controller {
    pub fn new(cfg_path: PathBuf) -> Self {
        let cfg = Config::load(&cfg_path);
        let (tx, rx) = channel();
        let server = cfg.server.clone().unwrap_or_else(|| "http://localhost:8787".into());
        let api = cfg.token.as_ref().and_then(|tok| Api::new(&server, Some(tok.clone())).ok());
        let mut c = Self {
            screen: if api.is_some() { Screen::Meetings } else { Screen::Connect },
            server,
            user_name: cfg.user_name.clone(),
            meetings: vec![],
            notice: None,
            busy: false,
            phase: RecPhase::Idle,
            elapsed_ms: 0.0,
            sources: None,
            recording: None,
            theme: Theme::from_config(cfg.theme.as_deref()),
            levels: VecDeque::new(),
            naming: None,
            want_focus: false,
            overlay_hidden: false,
            quit_requested: false,
            route: Route::Meetings,
            report: None,
            clipboard: None,
            player: None,
            me: None,
            role: None,
            projects: Default::default(),
            project: None,
            recognition: Default::default(),
            settings: Default::default(),
            prep: None,
            live: Default::default(),
            friends: Default::default(),
            onboarding: None,
            enroll: None,
            enroll_mic: None,
            guide: None,
            captions: Captions::default(),
            api,
            cfg,
            cfg_path,
            pairing: None,
            next_poll: None,
            tx,
            rx,
            capture: Capture::start,
            microphone: Capture::microphone,
        };
        if c.api.is_some() {
            c.refresh();
            // who you are (a new account starts with the first run)
            c.load_account();
        }
        c
    }

    fn background(&self, job: impl FnOnce() -> Update + Send + 'static) {
        let tx = self.tx.clone();
        std::thread::spawn(move || {
            let _ = tx.send(job());
        });
    }

    /// Run `job` against the server in the background; `done` gets its answer on the UI thread.
    /// Errors go to `failed` (a sign-out when the session is gone, else the notice).
    pub fn fetch<T: Send + 'static>(&self, job: impl FnOnce(&Api) -> Result<T, ApiError> + Send + 'static, done: impl FnOnce(&mut Controller, T) + Send + 'static) {
        self.fetch_or(job, done, |c, e| c.failed(e));
    }
    pub fn fetch_or<T: Send + 'static>(
        &self,
        job: impl FnOnce(&Api) -> Result<T, ApiError> + Send + 'static,
        done: impl FnOnce(&mut Controller, T) + Send + 'static,
        on_error: impl FnOnce(&mut Controller, ApiError) + Send + 'static,
    ) {
        let Some(api) = self.api.clone() else { return };
        self.background(move || match job(&api) {
            Ok(v) => Update::Do(Box::new(move |c| done(c, v))),
            Err(e) => Update::Do(Box::new(move |c| on_error(c, e))),
        });
    }

    fn failed(&mut self, e: ApiError) {
        self.busy = false;
        if let Some(p) = &mut self.report {
            p.busy = None;
        }
        if matches!(e, ApiError::Unauthorized) {
            self.lost_session();
        } else {
            self.notice = Some(tf("error", &[("msg", &e.to_string())]));
        }
    }

    // ---- pages ------------------------------------------------------------------------------

    pub fn go(&mut self, route: Route) {
        self.notice = None;
        if let Route::Meeting(id) = &route {
            if self.report.as_ref().is_none_or(|p| &p.id != id) {
                self.report = Some(ReportPage::new(id));
            }
            self.load_report();
        } else {
            self.report = None;
        }
        self.player = None;
        match &route {
            Route::Projects => self.load_projects(),
            Route::Project(id) => {
                if self.project.as_ref().is_none_or(|p| &p.id != id) {
                    self.project = Some(crate::projects::ProjectPage::new(id));
                }
                self.load_project();
            }
            _ => {}
        }
        if !matches!(route, Route::Project(_)) {
            self.project = None;
        }
        match &route {
            Route::Prepare(project) => self.open_prepare(project.clone()),
            _ => self.prep = None,
        }
        match &route {
            Route::Friends => self.load_friends(),
            Route::Onboarding => self.open_onboarding(),
            _ => {}
        }
        let route = match route {
            Route::Settings(t) => Route::Settings(crate::settings::tab(&t).to_owned()),
            r => r,
        };
        if let Route::Settings(t) = &route {
            self.load_settings(t);
        }
        if route != Route::Enroll {
            self.close_enroll();
        }
        if self.settings.account.is_none() {
            self.load_account();
        }
        if route == Route::Meetings {
            self.refresh();
        }
        self.route = route;
    }

    pub fn load_report(&mut self) {
        let Some(id) = self.report.as_ref().map(|p| p.id.clone()) else { return };
        self.fetch(
            move |api| Ok((api.meeting(&id)?, api.transcript(&id)?, api.report(&id)?)),
            |c, (m, t, r)| {
                if let Some(p) = c.report.as_mut().filter(|p| p.id == m.id) {
                    p.set_loaded(m, t, r);
                }
            },
        );
        self.load_analysis();
    }

    // ---- projects -------------------------------------------------------------------------

    pub fn load_projects(&mut self) {
        self.fetch(|api| api.projects(), |c, l| c.projects.list = Some(l));
    }

    pub fn load_project(&self) {
        let Some(id) = self.project.as_ref().map(|p| p.id.clone()) else { return };
        self.fetch(
            move |api| api.project(&id),
            |c, d| {
                if let Some(p) = c.project.as_mut().filter(|p| p.id == d.project.id) {
                    p.detail = Some(d);
                }
            },
        );
    }

    /// The list's dialog (a new project) or the open project's (edit, move meetings here, delete).
    pub fn project_dialog(&mut self, d: Option<crate::projects::ProjectDialog>) {
        use crate::projects::ProjectDialog;
        match &mut self.project {
            Some(p) => {
                p.open(d);
                if d == Some(ProjectDialog::Move) {
                    self.fetch(|api| api.all_meetings(), |c, all| {
                        if let Some(p) = c.project.as_mut() {
                            p.set_movable(all);
                        }
                    });
                }
            }
            None => {
                self.projects.dialog = d;
                self.projects.busy = false;
                self.projects.fill = (d == Some(ProjectDialog::New)).then(Default::default);
            }
        }
    }

    pub fn create_project(&mut self, name: &str, objective: &str) {
        let Some((name, objective)) = crate::projects::form(name, objective) else { return };
        self.projects.busy = true;
        self.fetch_or(
            move |api| api.create_project(&name, &objective),
            |c, p| {
                c.projects.dialog = None;
                c.projects.busy = false;
                c.go(Route::Project(p.id));
            },
            |c, e| {
                c.projects.busy = false;
                c.failed(e);
            },
        );
    }

    pub fn update_project(&mut self, name: &str, objective: &str) {
        let Some((name, objective)) = crate::projects::form(name, objective) else { return };
        let Some(p) = self.project.as_mut() else { return };
        p.busy = true;
        let id = p.id.clone();
        self.fetch_or(
            move |api| api.update_project(&id, &name, &objective),
            |c, pr| {
                if let Some(d) = c.project.as_mut().and_then(|p| {
                    p.dialog = None;
                    p.busy = false;
                    p.detail.as_mut()
                }) {
                    d.project = pr;
                }
            },
            |c, e| {
                if let Some(p) = c.project.as_mut() {
                    p.busy = false;
                }
                c.failed(e);
            },
        );
    }

    pub fn delete_project(&mut self) {
        let Some(id) = self.project.as_ref().map(|p| p.id.clone()) else { return };
        self.fetch(move |api| api.delete_project(&id), |c, _| c.go(Route::Projects));
    }

    /// Roll the project's meetings up (the AI writes it; this waits for it).
    pub fn summarize_project(&mut self) {
        let Some(p) = self.project.as_mut() else { return };
        if p.summarizing {
            return;
        }
        p.summarizing = true;
        let id = p.id.clone();
        self.fetch_or(
            move |api| api.summarize_project(&id),
            |c, pr| {
                if let Some(p) = c.project.as_mut().filter(|p| p.id == pr.id) {
                    p.summarizing = false;
                    if let Some(d) = p.detail.as_mut() {
                        d.project = pr;
                    }
                }
            },
            |c, e| {
                if let Some(p) = c.project.as_mut() {
                    p.summarizing = false;
                }
                c.failed(e);
            },
        );
    }

    /// Read these files here and add their text to the project; says which could not be added.
    pub fn add_files(&mut self, paths: Vec<PathBuf>) {
        let Some(p) = self.project.as_mut() else { return };
        if paths.is_empty() {
            return;
        }
        p.uploading = true;
        let id = p.id.clone();
        self.fetch_or(
            move |api| {
                let mut errors = vec![];
                for path in paths {
                    match crate::files::read(&path) {
                        Ok(f) => {
                            if let Err(e) = api.add_project_file(&id, &f) {
                                if matches!(e, ApiError::Unauthorized) {
                                    return Err(e);
                                }
                                errors.push(format!("{}: {e}", f.name));
                            }
                        }
                        Err(e) => errors.push(e),
                    }
                }
                Ok(errors)
            },
            |c, errors| {
                if let Some(p) = c.project.as_mut() {
                    p.uploading = false;
                }
                if !errors.is_empty() {
                    c.notice = Some(errors.join("\n"));
                }
                c.load_project();
            },
            |c, e| {
                if let Some(p) = c.project.as_mut() {
                    p.uploading = false;
                }
                c.failed(e);
            },
        );
    }

    pub fn remove_file(&mut self, file_id: &str) {
        let f = file_id.to_owned();
        self.fetch(move |api| api.delete_file(&f), |c, _| c.load_project());
    }

    pub fn toggle_move_pick(&mut self, meeting_id: &str) {
        if let Some(p) = self.project.as_mut() {
            p.toggle_pick(meeting_id);
        }
    }

    pub fn move_here(&mut self) {
        let Some(p) = self.project.as_mut() else { return };
        if p.picked.is_empty() {
            return;
        }
        p.busy = true;
        let (id, picked) = (p.id.clone(), p.picked.clone());
        let n = picked.len();
        self.fetch_or(
            move |api| picked.iter().try_for_each(|m| api.move_meeting(m, Some(&id))),
            move |c, _| {
                if let Some(p) = c.project.as_mut() {
                    p.open(None);
                }
                c.notice = Some(tf("projects.moved", &[("n", &n.to_string())]));
                c.load_project();
            },
            |c, e| {
                if let Some(p) = c.project.as_mut() {
                    p.busy = false;
                }
                c.failed(e);
                c.load_project();
            },
        );
    }

    /// Start recording a new meeting in the open project.
    pub fn record_in_project(&mut self) {
        let Some(id) = self.project.as_ref().map(|p| p.id.clone()) else { return };
        self.go(Route::Meetings);
        self.record_new_in("", Some(id));
    }

    // ---- who spoke ------------------------------------------------------------------------

    fn load_analysis(&self) {
        let Some(id) = self.page_id() else { return };
        let id2 = id.clone();
        self.fetch_or(
            move |api| api.speaker_analysis(&id),
            move |c, a| {
                let Some(p) = c.report.as_mut().filter(|p| p.id == id2) else { return };
                if p.speakers.set_analysis(a) {
                    // the run named the voices again
                    c.reload_transcript();
                }
            },
            // an older server, or none to show: an empty list, not an error
            |c, e| match e {
                ApiError::Unauthorized => c.failed(e),
                _ => {
                    if let Some(p) = c.page() {
                        p.speakers.set_analysis(Default::default());
                    }
                }
            },
        );
    }

    fn reload_transcript(&self) {
        let Some(id) = self.page_id() else { return };
        let id2 = id.clone();
        self.fetch(
            move |api| Ok((api.transcript(&id)?, api.report(&id)?)),
            move |c, (t, r)| {
                if let Some(p) = c.report.as_mut().filter(|p| p.id == id2) {
                    p.transcript = t;
                    p.set_report(r);
                }
            },
        );
    }

    /// After a correction: the names, the stats and the analysis again, and say it worked.
    fn speakers_changed(&mut self, notice: Option<&str>) {
        if let Some(p) = self.page() {
            p.speakers.close();
        }
        if let Some(n) = notice {
            self.notice = Some(t(n));
        }
        self.reload_transcript();
        self.load_analysis();
    }

    /// Run a correction on the server, then reload; an error keeps the dialog open with the message.
    fn speaker_action(&mut self, job: impl FnOnce(&Api, &str) -> Result<(), ApiError> + Send + 'static, notice: Option<&'static str>) {
        let Some(id) = self.page_id() else { return };
        if let Some(p) = self.page() {
            p.speakers.busy = true;
        }
        self.fetch_or(
            move |api| job(api, &id),
            move |c, _| c.speakers_changed(notice),
            |c, e| {
                if let Some(p) = c.page() {
                    p.speakers.busy = false;
                }
                c.failed(e);
            },
        );
    }

    pub fn speaker_dialog(&mut self, d: Option<crate::speakers::SpeakerDialog>) {
        use crate::speakers::SpeakerDialog;
        let Some(p) = self.report.as_mut() else { return };
        let Some(d) = d else {
            p.speakers.close();
            return;
        };
        p.speakers.open(d.clone(), &p.transcript);
        match d {
            SpeakerDialog::Rename(_) => self.load_people(true),
            SpeakerDialog::SaveVoice(_) => self.load_people(false),
            _ => {}
        }
    }

    /// Teammates, friends and the library's contacts, for "who is this?".
    fn load_people(&self, people: bool) {
        self.fetch(
            move |api| {
                let me = api.me()?.id;
                let mut list: Vec<(String, String)> = vec![];
                if people {
                    let name = |n: &str, u: &str| if n.is_empty() { u.to_owned() } else { n.to_owned() };
                    for m in api.members().unwrap_or_default() {
                        list.push((m.user_id.clone(), name(&m.name, &m.username)));
                    }
                    for f in api.friends().unwrap_or_default().into_iter().filter(|f| f.status == "accepted") {
                        if !list.iter().any(|(id, _)| *id == f.user_id) {
                            list.push((f.user_id.clone(), name(&f.name, &f.username)));
                        }
                    }
                    list.retain(|(id, _)| *id != me);
                }
                let contacts = api.voice_library().unwrap_or_default().into_iter().filter(|e| e.kind == "contact").map(|e| (e.id, e.name)).collect();
                Ok((me, list, contacts))
            },
            |c, (me, people, contacts)| {
                c.me = Some(me);
                if let Some(p) = c.page() {
                    p.speakers.people = people;
                    p.speakers.contacts = contacts;
                }
            },
        );
    }

    pub fn speaker_pick(&mut self, pick: crate::speakers::Pick) {
        if let Some(p) = self.page() {
            p.speakers.pick = Some(pick);
        }
    }
    pub fn voice_target(&mut self, target: crate::speakers::Target) {
        if let Some(p) = self.page() {
            p.speakers.target = Some(target);
        }
    }
    pub fn merge_into(&mut self, label: &str) {
        if let Some(p) = self.page() {
            p.speakers.merge_into = Some(label.to_owned());
        }
    }
    pub fn toggle_consent(&mut self) {
        if let Some(p) = self.page() {
            p.speakers.consent = !p.speakers.consent;
        }
    }

    /// Save the rename dialog: `name` and `role` as typed.
    pub fn rename_speaker(&mut self, name: &str, role: &str) {
        use crate::speakers::{SpeakerDialog, identity};
        let Some(p) = self.report.as_ref() else { return };
        let (Some(SpeakerDialog::Rename(label)), Some(pick)) = (p.speakers.dialog.clone(), p.speakers.pick.clone()) else { return };
        let Some(who) = identity(&pick, name, self.me.as_deref()) else { return };
        let role = Some(role.trim().to_owned()).filter(|r| !r.is_empty());
        self.speaker_action(move |api, id| api.relabel(id, &label, &who, role.as_deref()), None);
    }

    pub fn save_voice(&mut self, name: &str) {
        use crate::speakers::{SpeakerDialog, voice_target};
        let Some(p) = self.report.as_ref() else { return };
        let (Some(SpeakerDialog::SaveVoice(label)), Some(target)) = (p.speakers.dialog.clone(), p.speakers.target.clone()) else { return };
        let consent = p.speakers.consent;
        let Some(target) = voice_target(&target, name, consent) else { return };
        self.speaker_action(move |api, id| api.save_voiceprint(id, &label, &target, consent), Some("speakerPanel.saved"));
    }

    pub fn merge_speakers(&mut self) {
        use crate::speakers::SpeakerDialog;
        let Some(p) = self.report.as_ref() else { return };
        let (Some(SpeakerDialog::Merge(from)), Some(into)) = (p.speakers.dialog.clone(), p.speakers.merge_into.clone()) else { return };
        self.speaker_action(move |api, id| api.merge_speakers(id, &from, &into), Some("speakerPanel.merged"));
    }

    pub fn confirm_guess(&mut self, label: &str) {
        let label = label.to_owned();
        self.speaker_action(move |api, id| api.confirm_guess(id, &label), Some("speakerPanel.confirmed"));
    }

    pub fn reanalyze(&mut self) {
        let Some(id) = self.page_id() else { return };
        self.fetch(
            move |api| api.analyze_speakers(&id),
            |c, _| {
                if let Some(a) = c.page().and_then(|p| p.speakers.analysis.as_mut()) {
                    a.running = true;
                }
                if let Some(p) = c.page() {
                    p.speakers.next_poll = Some(Instant::now() + crate::report::POLL);
                }
            },
        );
    }

    pub fn delete_audio(&mut self) {
        self.player = None;
        let Some(id) = self.page_id() else { return };
        let id2 = id.clone();
        self.fetch(
            move |api| api.delete_audio(&id),
            move |c, _| {
                c.notice = Some(t("speakerPanel.audioDeleted"));
                if let Some(p) = c.page() {
                    p.speakers.close();
                    p.speakers.playing = None;
                }
                // the meeting now says the recording is gone
                c.fetch(move |api| api.meeting(&id2), |c, m| {
                    if let Some(p) = c.report.as_mut().filter(|p| p.id == m.id) {
                        p.meeting = Some(m);
                    }
                });
            },
        );
    }

    /// Listen to one of a speaker's clips; the same one again stops it.
    pub fn play_clip(&mut self, label: &str, i: usize) {
        let Some(p) = self.report.as_mut() else { return };
        let key = (label.to_owned(), i);
        let again = p.speakers.playing.as_ref() == Some(&key);
        self.player = None;
        p.speakers.playing = None;
        if again {
            return;
        }
        let Some(clip) = p.speakers.speaker(label).and_then(|s| s.clips.get(i)).cloned() else { return };
        p.speakers.playing = Some(key.clone());
        let id = p.id.clone();
        self.fetch_or(
            move |api| api.clip(&id, clip.start_ms, clip.end_ms),
            move |c, wav| {
                if c.page().is_none_or(|p| p.speakers.playing.as_ref() != Some(&key)) {
                    return; // stopped or another one started meanwhile
                }
                match mera_capture::Player::play(&wav) {
                    Ok(pl) => c.player = Some(pl),
                    Err(e) => {
                        c.page().unwrap().speakers.playing = None;
                        c.notice = Some(e);
                    }
                }
            },
            |c, e| {
                if let Some(p) = c.page() {
                    p.speakers.playing = None;
                }
                c.notice = Some(match e {
                    ApiError::Http { status: 404, .. } => t("speakerPanel.clipGone"),
                    e => e.to_string(),
                });
            },
        );
    }

    fn page(&mut self) -> Option<&mut ReportPage> {
        self.report.as_mut()
    }
    fn page_id(&self) -> Option<String> {
        self.report.as_ref().map(|p| p.id.clone())
    }

    pub fn report_tab(&mut self, tab: Tab) {
        if let Some(p) = self.page() {
            p.tab = tab;
            p.highlight.clear();
        }
    }
    pub fn show_source(&mut self, ids: &[String]) {
        if let Some(p) = self.page() {
            p.show_source(ids);
        }
    }
    pub fn show_time(&mut self, ms: f64) {
        if let Some(p) = self.page() {
            p.show_time(ms);
        }
    }
    pub fn dialog(&mut self, d: Option<Dialog>) {
        let open_share = d == Some(Dialog::Share);
        if let Some(p) = self.page() {
            p.dialog = d;
        }
        if open_share {
            self.load_shares();
        }
    }

    /// Write the report (again), with an optional focus.
    pub fn generate(&mut self, focus: &str) {
        let Some(id) = self.page_id() else { return };
        let focus = focus.trim().to_owned();
        if let Some(p) = self.page() {
            p.busy = Some("generate");
        }
        self.fetch(
            move |api| api.generate_report(&id, (!focus.is_empty()).then_some(focus.as_str())),
            |c, r| {
                if let Some(p) = c.page() {
                    p.busy = None;
                    p.dialog = None;
                    p.set_report(r);
                }
            },
        );
    }

    /// "meeting:<id>[:<tab>]", "projects" or "project:<id>": go straight to a page.
    pub fn open(&mut self, what: &str) {
        let mut parts = what.split(':');
        let kind = parts.next();
        if kind == Some("settings") {
            return self.go(Route::Settings(parts.next().unwrap_or("recognition").to_owned()));
        }
        if kind == Some("enroll") {
            return self.start_enroll(parts.next().map(str::to_owned), None);
        }
        if kind == Some("friends") {
            return self.go(Route::Friends);
        }
        if kind == Some("onboarding") {
            return self.go(Route::Onboarding);
        }
        if kind == Some("prepare") {
            return self.go(Route::Prepare(parts.next().map(str::to_owned)));
        }
        if kind == Some("projects") {
            return self.go(Route::Projects);
        }
        if let (Some("project"), Some(id)) = (kind, parts.clone().next()) {
            return self.go(Route::Project(id.to_owned()));
        }
        if let (Some("meeting"), Some(id)) = (kind, parts.next()) {
            self.go(Route::Meeting(id.to_owned()));
            if let (Some(tab), Some(p)) = (parts.next(), self.report.as_mut()) {
                if let Some(t) = crate::report::TABS.iter().find(|t| t.key() == tab) {
                    p.tab = *t;
                }
            }
        }
    }

    pub fn restore_version(&mut self, version_id: &str) {
        let (Some(id), v) = (self.page_id(), version_id.to_owned()) else { return };
        self.fetch(
            move |api| api.restore_report(&id, &v),
            |c, r| {
                if let Some(p) = c.page() {
                    p.dialog = None;
                    p.set_report(r);
                }
            },
        );
    }

    /// Tick a follow-up at once; if the server refuses, it goes back.
    pub fn toggle_followup(&mut self, followup_id: &str) {
        let Some(done) = self.page().and_then(|p| p.toggle_followup(followup_id)) else { return };
        let (f1, f2) = (followup_id.to_owned(), followup_id.to_owned());
        self.fetch_or(
            move |api| api.set_followup(&f1, done),
            |_, _| {},
            move |c, e| {
                if let Some(p) = c.page() {
                    p.toggle_followup(&f2);
                }
                c.failed(e);
            },
        );
    }

    pub fn toggle_export_section(&mut self, s: &'static str) {
        if let Some(p) = self.page() {
            ReportPage::toggle(&mut p.export_sections, s);
        }
    }

    /// Save the meeting as Word or Markdown in the Downloads folder.
    pub fn export(&mut self, ext: &'static str) {
        let Some(p) = self.report.as_ref() else { return };
        if p.export_sections.is_empty() {
            return;
        }
        let (id, sections, name) = (p.id.clone(), p.export_sections.clone(), crate::report::file_name(&p.title(), ext));
        if let Some(p) = self.page() {
            p.busy = Some("export");
        }
        self.fetch(
            move |api| {
                let bytes = api.export(&id, ext, &sections)?;
                let path = crate::report::free_path(&crate::report::downloads_dir(), &name);
                std::fs::write(&path, bytes).map_err(|e| ApiError::Invalid(e.to_string()))?;
                Ok(path)
            },
            |c, path| {
                if let Some(p) = c.page() {
                    p.busy = None;
                    p.dialog = None;
                }
                c.notice = Some(tf("savedTo", &[("path", &path.display().to_string())]));
                reveal(&path);
            },
        );
    }

    /// The summary as Markdown on the clipboard.
    pub fn copy_summary(&mut self) {
        let Some(id) = self.page_id() else { return };
        self.fetch(
            move |api| api.export(&id, "md", &["summary"]),
            |c, bytes| {
                c.clipboard = Some(String::from_utf8_lossy(&bytes).into_owned());
                c.notice = Some(t("common.copied"));
            },
        );
    }

    pub fn load_shares(&mut self) {
        let Some(id) = self.page_id() else { return };
        self.fetch(
            move |api| api.shares(&id),
            |c, s| {
                if let Some(p) = c.page() {
                    p.shares = Some(s);
                }
            },
        );
    }
    pub fn toggle_share_section(&mut self, s: &'static str) {
        if let Some(p) = self.page() {
            ReportPage::toggle(&mut p.share_sections, s);
        }
    }
    pub fn share_days(&mut self, d: Option<u32>) {
        if let Some(p) = self.page() {
            p.share_days = d;
        }
    }
    /// A new read-only link, copied to the clipboard.
    pub fn create_share(&mut self) {
        let Some(p) = self.report.as_ref() else { return };
        if p.share_sections.is_empty() {
            return;
        }
        let (id, sections, days) = (p.id.clone(), p.share_sections.clone(), p.share_days);
        if let Some(p) = self.page() {
            p.busy = Some("share");
        }
        let base = self.server.clone();
        self.fetch(
            move |api| api.create_share(&id, &sections, days),
            move |c, l| {
                c.clipboard = Some(share_url(&base, &l));
                c.notice = Some(t("share.created"));
                if let Some(p) = c.page() {
                    p.busy = None;
                    p.shares.get_or_insert_with(Vec::new).insert(0, l);
                }
            },
        );
    }
    pub fn copy_share(&mut self, share_id: &str) {
        let url = self.report.as_ref().and_then(|p| p.shares.as_ref()?.iter().find(|l| l.id == share_id).map(|l| share_url(&self.server, l)));
        if let Some(u) = url {
            self.clipboard = Some(u);
            self.notice = Some(t("common.copied"));
        }
    }
    pub fn revoke_share(&mut self, share_id: &str) {
        let (sid, sid2) = (share_id.to_owned(), share_id.to_owned());
        self.fetch(
            move |api| api.revoke_share(&sid),
            move |c, _| {
                if let Some(l) = c.page().and_then(|p| p.shares.as_mut()?.iter_mut().find(|l| l.id == sid2)) {
                    l.revoked_at = Some(chrono::Utc::now().to_rfc3339());
                }
            },
        );
    }

    pub fn delete_meeting(&mut self) {
        let Some(id) = self.page_id() else { return };
        self.fetch(
            move |api| api.delete_meeting(&id),
            |c, _| {
                c.report = None;
                c.go(Route::Meetings);
            },
        );
    }

    // ---- sign-in -------------------------------------------------------------------------

    /// Start pairing with `server`: the caller opens the returned page in the browser.
    pub fn sign_in(&mut self, server: &str) {
        self.notice = None;
        let api = match Api::new(server, None) {
            Ok(a) => a,
            Err(e) => {
                self.notice = Some(e.to_string());
                return;
            }
        };
        self.server = api.base().as_str().trim_end_matches('/').to_owned();
        self.busy = true;
        let name = device_name();
        self.background(move || {
            Update::Paired(api.health().and_then(|_| api.pair_start(&name)))
        });
    }

    /// Whole minutes the pairing code still works for (rounded up).
    pub fn pairing_minutes_left(&self) -> Option<u64> {
        self.pairing.as_ref().map(|(_, until)| until.saturating_duration_since(Instant::now()).as_secs().div_ceil(60))
    }

    pub fn cancel_sign_in(&mut self) {
        self.pairing = None;
        self.next_poll = None;
        self.screen = Screen::Connect;
    }

    pub fn sign_out(&mut self) {
        if let Some(api) = self.api.take() {
            std::thread::spawn(move || {
                let _ = api.sign_out();
            });
        }
        self.stop_recording();
        self.cfg.token = None;
        self.cfg.user_name = None;
        let _ = self.cfg.save(&self.cfg_path);
        self.user_name = None;
        self.meetings.clear();
        self.report = None;
        self.player = None;
        self.me = None;
        self.role = None;
        self.projects = Default::default();
        self.project = None;
        self.recognition = Default::default();
        self.settings = Default::default();
        self.friends = Default::default();
        self.onboarding = None;
        self.prep = None;
        self.close_enroll();
        self.route = Route::Meetings;
        self.screen = Screen::Connect;
    }

    /// signed out from elsewhere (session revoked in the browser)
    fn lost_session(&mut self) {
        self.sign_out();
        self.notice = Some(t("signedOut"));
    }

    // ---- meetings ------------------------------------------------------------------------

    pub fn refresh(&mut self) {
        let Some(api) = self.api.clone() else { return };
        self.background(move || Update::Meetings(api.meetings()));
    }

    /// Start recording into a new meeting.
    /// New meetings record the microphone alone (set in Settings → Meetings).
    pub fn mic_only(&self) -> bool {
        self.settings.account.as_ref().is_some_and(|a| a.user.prefs.default_capture == "mic")
    }

    pub fn record_new(&mut self, title: &str) {
        self.record_new_in(title, None);
    }

    /// A new meeting in `project` (or none), recording at once.
    pub fn record_new_in(&mut self, title: &str, project: Option<String>) {
        let Some(api) = self.api.clone() else { return };
        if self.recording.is_some() {
            return;
        }
        let title = if title.trim().is_empty() { t("untitled") } else { title.trim().to_owned() };
        self.busy = true;
        // your defaults (Settings): the default agent is the server's to pick
        let prefs = self.settings.account.as_ref().map(|a| a.user.prefs.clone()).unwrap_or_default();
        let new = mera_client::dto::NewMeeting {
            title: Some(title.clone()),
            objective: title,
            project_id: project,
            language: "auto".into(),
            translate_to: prefs.default_translate_to,
            capture_source: if self.mic_only() { "mic" } else { "tab+mic" }.into(),
            ..Default::default()
        };
        self.background(move || Update::Created(api.create_meeting(&new)));
    }

    /// Continue an existing (not ended) meeting, recording what it was set up to record.
    pub fn record_into(&mut self, meeting: &MeetingSummary) {
        if self.recording.is_none() && meeting.status != "ended" && !self.busy {
            let id = meeting.id.clone();
            self.busy = true;
            self.fetch_or(
                move |api| api.meeting(&id),
                |c, m| {
                    c.busy = false;
                    c.begin(m);
                },
                |c, e| {
                    c.busy = false;
                    c.failed(e);
                },
            );
        }
    }

    /// Record `m` as it was set up: its capture, its goal and agent, the cards it has.
    pub(super) fn begin(&mut self, m: mera_client::dto::Meeting) {
        self.start_recording(m.id.clone(), m.title.clone(), m.capture_source == "mic");
        if self.recording.is_none() {
            return;
        }
        self.live = crate::prep::Live { objective: m.objective.clone(), translate_to: m.translate_to.clone(), ..Default::default() };
        let (id, agent) = (m.id.clone(), m.agent_id.clone());
        self.fetch_or(
            move |api| Ok((api.agents()?, api.transcript(&id)?.cards)),
            move |c, (agents, cards)| {
                if c.recording.as_ref().is_some_and(|r| r.meeting_id == m.id) {
                    c.live.agent = agents.iter().find(|a| Some(&a.id) == agent.as_ref()).map(crate::views::settings::agent_name);
                    c.live.set_cards(cards);
                }
            },
            |_, _| {},
        );
    }

    fn start_recording(&mut self, meeting_id: String, title: String, mic_only: bool) {
        let Some(api) = self.api.clone() else { return };
        // an in-person meeting: the microphone alone
        let open = if mic_only { self.microphone } else { self.capture };
        let (capture, frames) = match open() {
            Ok(mut c) => {
                // the session reads the frames; the capture stays here so stopping it is ours
                let frames = std::mem::replace(&mut c.frames, channel().1);
                self.sources = Some(c.sources);
                (Some(c), frames)
            }
            Err(e) => {
                self.notice = Some(tf("error", &[("msg", &e)]));
                return;
            }
        };
        self.captions.clear();
        self.live = Default::default();
        self.levels.clear();
        self.naming = None;
        self.overlay_hidden = false;
        self.elapsed_ms = 0.0;
        self.phase = RecPhase::Connecting;
        let live = LiveSession::start(api, &meeting_id, frames, Options::default());
        self.recording = Some(Recording { meeting_id, title, _capture: capture, live });
    }

    pub fn pause(&mut self) {
        if let Some(r) = &self.recording {
            r.live.send(SessionCommand::Pause);
            self.phase = RecPhase::Paused;
        }
    }
    pub fn resume(&mut self) {
        if let Some(r) = &self.recording {
            r.live.send(SessionCommand::Resume);
        }
    }
    /// Ask the server to end the meeting; the recording goes away when it confirms.
    pub fn stop_recording(&mut self) {
        if let Some(r) = &mut self.recording {
            r.live.send(SessionCommand::Stop);
            r._capture = None;
        }
    }

    /// Closing the main window ends the app; a recording is stopped first.
    pub fn quit(&mut self) {
        self.stop_recording();
        self.quit_requested = true;
    }
    pub fn hide_overlay(&mut self) {
        self.overlay_hidden = true;
    }
    pub fn show_overlay(&mut self) {
        self.overlay_hidden = false;
    }
    /// Whether the caption window should be open.
    pub fn overlay_wanted(&self) -> bool {
        self.recording.is_some() && !self.overlay_hidden
    }

    /// Light → dark → follow the system → light…; remembered.
    pub fn cycle_theme(&mut self) {
        self.theme = match self.theme {
            Theme::System => Theme::Light,
            Theme::Light => Theme::Dark,
            Theme::Dark => Theme::System,
        };
        self.cfg.theme = self.theme.to_config();
        if let Err(e) = self.cfg.save(&self.cfg_path) {
            self.notice = Some(tf("error", &[("msg", &e.to_string())]));
        }
    }

    /// Open the name field for a voice nobody has named yet (from either window).
    pub fn start_naming(&mut self, label: &str) {
        if self.recording.is_some() {
            self.naming = Some(label.to_owned());
            self.want_focus = true;
        }
    }
    pub fn cancel_naming(&mut self) {
        self.naming = None;
    }
    /// Save the name for the voice being named. The other unknown voices keep their numbers.
    pub fn name_speaker(&mut self, name: &str) {
        let name = name.trim();
        let (Some(api), Some(r), Some(label)) = (self.api.clone(), self.recording.as_ref(), self.naming.clone()) else { return };
        if name.is_empty() {
            return;
        }
        let (id, name) = (r.meeting_id.clone(), name.to_owned());
        self.busy = true;
        self.background(move || Update::Named(api.name_speaker(&id, &label, &name)));
    }
    /// Voices in this recording nobody has named yet: (label, "Unknown N"), by first speech.
    pub fn unknown_voices(&self) -> Vec<(String, String)> {
        let mut out: Vec<(String, String)> = vec![];
        for l in self.captions(usize::MAX) {
            if l.unknown && !out.iter().any(|(label, _)| *label == l.label) {
                out.push((l.label, l.name));
            }
        }
        out
    }

    fn sample_level(&mut self, level: f32) {
        if self.levels.len() == LEVEL_BARS {
            self.levels.pop_front();
        }
        self.levels.push_back(if self.phase == RecPhase::Paused { 0.0 } else { meter(level) });
    }

    pub fn captions(&self, max: usize) -> Vec<CaptionLine> {
        self.captions.view(max, |n| tf("unknown", &[("n", &n.to_string())]))
    }
    pub fn level(&self) -> f32 {
        self.recording.as_ref().and_then(|r| r._capture.as_ref()).map_or(0.0, Capture::level)
    }

    // ---- applying results ------------------------------------------------------------------

    /// Apply finished background work and session events; poll the pairing. Returns whether
    /// anything changed (the UI redraws then).
    pub fn tick(&mut self) -> bool {
        let mut changed = false;
        if self.recording.is_some() {
            self.sample_level(self.level());
            changed = true;
        }
        while let Ok(u) = self.rx.try_recv() {
            self.apply(u);
            changed = true;
        }
        let events: Vec<Event> = self.recording.as_ref().map(|r| r.live.events.try_iter().collect()).unwrap_or_default();
        for e in events {
            self.on_event(e);
            changed = true;
        }
        if self.enroll_tick() {
            changed = true;
        }
        if self.player.as_mut().is_some_and(|p| p.finished()) {
            self.player = None;
            if let Some(p) = self.page() {
                p.speakers.playing = None;
            }
            changed = true;
        }
        if self.report.as_mut().is_some_and(|p| p.speakers.poll_due(Instant::now())) {
            self.load_analysis();
        }
        let poll = self.report.as_mut().is_some_and(|p| p.poll_due(Instant::now()));
        if poll {
            let id = self.page_id().unwrap();
            self.fetch_or(
                move |api| api.report(&id),
                |c, r| {
                    if let Some(p) = c.page() {
                        p.set_report(r);
                    }
                },
                // keep looking after a failed look
                |c, _| {
                    if let Some(p) = c.page() {
                        p.next_poll = Some(Instant::now() + crate::report::POLL);
                    }
                },
            );
        }
        if let (Some((p, expires)), Some(at)) = (&self.pairing, self.next_poll) {
            if Instant::now() >= *expires {
                self.pairing = None;
                self.next_poll = None;
                self.screen = Screen::Connect;
                self.notice = Some(t("pairExpired"));
                changed = true;
            } else if Instant::now() >= at {
                self.next_poll = None; // until this poll answers
                let (api, code) = (Api::new(&self.server, None), p.device_code.clone());
                if let Ok(api) = api {
                    self.background(move || Update::Polled(api.pair_poll(&code)));
                }
            }
        }
        changed
    }

    pub fn apply(&mut self, u: Update) {
        match u {
            Update::Paired(Ok(p)) => {
                self.busy = false;
                self.screen = Screen::Pairing { user_code: p.user_code.clone(), verify_url: p.verify_url.clone() };
                self.next_poll = Some(Instant::now() + Duration::from_secs(p.interval));
                self.pairing = Some((p.clone(), Instant::now() + Duration::from_secs(p.expires_in)));
                open_in_browser(&p.verify_url);
            }
            Update::Polled(Ok(PollResult::Pending)) => {
                let every = self.pairing.as_ref().map_or(2, |(p, _)| p.interval);
                self.next_poll = Some(Instant::now() + Duration::from_secs(every));
            }
            Update::Polled(Ok(PollResult::Approved { token, user })) => {
                self.pairing = None;
                self.next_poll = None;
                self.cfg = Config { server: Some(self.server.clone()), token: Some(token.clone()), user_name: Some(user.name.clone()), theme: self.theme.to_config(), locale: self.cfg.locale.clone() };
                if let Err(e) = self.cfg.save(&self.cfg_path) {
                    self.notice = Some(tf("error", &[("msg", &e.to_string())]));
                }
                self.user_name = Some(user.name);
                self.api = Api::new(&self.server, Some(token)).ok();
                self.screen = Screen::Meetings;
                self.refresh();
                self.load_account();
            }
            Update::Polled(Ok(PollResult::Denied)) => {
                self.cancel_sign_in();
                self.notice = Some(t("pairDenied"));
            }
            Update::Polled(Ok(PollResult::Expired)) => {
                self.cancel_sign_in();
                self.notice = Some(t("pairExpired"));
            }
            Update::Meetings(Ok(m)) => {
                self.meetings = m;
                self.notice = None;
            }
            Update::Created(Ok(m)) => {
                self.busy = false;
                self.meetings.insert(0, MeetingSummary { id: m.id.clone(), title: m.title.clone(), status: m.status.clone(), started_at: m.started_at.clone(), duration_ms: m.duration_ms, created_at: m.created_at.clone(), project_id: m.project_id.clone(), project_name: m.project_name.clone() });
                self.begin(m);
            }
            Update::Named(Ok(speakers)) => {
                self.busy = false;
                self.naming = None;
                self.captions.set_speakers(speakers);
            }
            Update::Do(f) => f(self),
            Update::Paired(Err(e)) | Update::Polled(Err(e)) | Update::Meetings(Err(e)) | Update::Created(Err(e)) | Update::Named(Err(e)) => {
                self.busy = false;
                if matches!(e, ApiError::Unauthorized) {
                    self.lost_session();
                } else {
                    self.notice = Some(tf("error", &[("msg", &e.to_string())]));
                    // a failed poll is retried
                    if self.pairing.is_some() && self.next_poll.is_none() {
                        self.next_poll = Some(Instant::now() + Duration::from_secs(3));
                    }
                }
            }
        }
    }

    pub fn on_event(&mut self, e: Event) {
        match e {
            Event::Connected => {}
            Event::Reconnecting { attempt, .. } => self.phase = RecPhase::Reconnecting(attempt),
            Event::Message(m) => match m {
                ServerMessage::Ready { .. } => {
                    if matches!(self.phase, RecPhase::Reconnecting(_) | RecPhase::Connecting) {
                        self.phase = RecPhase::Live;
                    }
                }
                ServerMessage::Phase { phase } => {
                    self.phase = match phase {
                        LivePhase::Connecting => RecPhase::Connecting,
                        LivePhase::Calibrating => RecPhase::Calibrating,
                        LivePhase::Live => RecPhase::Live,
                        LivePhase::Paused => RecPhase::Paused,
                        LivePhase::Ended => RecPhase::Idle,
                    }
                }
                ServerMessage::Segment { segment } => self.captions.upsert(segment),
                ServerMessage::Translation { segment_id, translation } => self.captions.set_translation(&segment_id, translation),
                ServerMessage::Speakers { speakers } => self.captions.set_speakers(speakers),
                ServerMessage::Elapsed { ms } => self.elapsed_ms = ms,
                ServerMessage::Error { message, .. } => self.notice = Some(tf("error", &[("msg", &message)])),
                ServerMessage::Card { card } => self.live.add(card),
                ServerMessage::Ended { .. } | ServerMessage::Pong => {}
            },
            Event::Closed { error } => {
                self.recording = None;
                self.naming = None;
                self.levels.clear();
                self.sources = None;
                self.phase = RecPhase::Idle;
                if let Some(e) = error {
                    if e == "not signed in" || e == "Not signed in" {
                        self.lost_session();
                        return;
                    }
                    self.notice = Some(tf("error", &[("msg", &e)]));
                }
                self.refresh();
            }
        }
    }
}

/// How tall a level-meter bar is (0..1) for an input RMS (0..1): -50 dB and below is flat, -10 dB
/// and above is full, so ordinary speech moves the bars and only loud speech fills them.
pub fn meter(rms: f32) -> f32 {
    if rms <= 0.0 {
        return 0.0;
    }
    ((20.0 * rms.log10() + 50.0) / 40.0).clamp(0.0, 1.0)
}

/// What the recording is hearing.
pub fn sources_label(s: Sources) -> String {
    match (s.system, s.mic) {
        (true, true) => t("sources"),
        (true, false) => t("systemOnly"),
        _ => t("micOnly"),
    }
}

/// The web address of a share link (the server's own when it gave one).
pub fn share_url(server: &str, l: &mera_client::dto::ShareLink) -> String {
    if l.url.is_empty() { format!("{}/share/{}", server.trim_end_matches('/'), l.token) } else { l.url.clone() }
}

/// Show a saved file in the file manager.
pub fn reveal(path: &std::path::Path) {
    if std::env::var_os("MERA_NO_BROWSER").is_some() {
        return;
    }
    #[cfg(target_os = "linux")]
    let _ = std::process::Command::new("xdg-open").arg(path.parent().unwrap_or(path)).spawn();
    #[cfg(target_os = "macos")]
    let _ = std::process::Command::new("open").arg("-R").arg(path).spawn();
    #[cfg(target_os = "windows")]
    let _ = std::process::Command::new("explorer").arg(format!("/select,{}", path.display())).spawn();
}

pub fn device_name() -> String {
    let host = std::fs::read_to_string("/etc/hostname").ok().map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
    let host = host.or_else(|| std::env::var("COMPUTERNAME").ok()).or_else(|| std::env::var("HOSTNAME").ok());
    host.unwrap_or_else(|| std::env::consts::OS.to_owned())
}

pub fn open_in_browser(url: &str) {
    #[cfg(target_os = "linux")]
    let cmd = ("xdg-open", vec![url]);
    #[cfg(target_os = "macos")]
    let cmd = ("open", vec![url]);
    #[cfg(target_os = "windows")]
    let cmd = ("cmd", vec!["/C", "start", "", url]);
    if std::env::var_os("MERA_NO_BROWSER").is_none() {
        let _ = std::process::Command::new(cmd.0).args(cmd.1).spawn();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use mera_client::Me;
    use mera_protocol::Segment;

    fn controller() -> (Controller, tempfile::TempDir) {
        unsafe { std::env::set_var("MERA_NO_BROWSER", "1") };
        let dir = tempfile::tempdir().unwrap();
        (Controller::new(dir.path().join("desktop.json")), dir)
    }
    fn pairing() -> Pairing {
        Pairing { device_code: "dc".repeat(20), user_code: "ABCD-EFGH".into(), verify_url: "http://x/pair?code=ABCD-EFGH".into(), expires_in: 600, interval: 2 }
    }

    #[test]
    fn approved_pairing_saves_the_session_and_shows_meetings() {
        let (mut c, dir) = controller();
        assert_eq!(c.screen, Screen::Connect);
        c.server = "http://127.0.0.1:9".into();
        c.apply(Update::Paired(Ok(pairing())));
        assert_eq!(c.screen, Screen::Pairing { user_code: "ABCD-EFGH".into(), verify_url: "http://x/pair?code=ABCD-EFGH".into() });
        c.apply(Update::Polled(Ok(PollResult::Approved { token: "tok".into(), user: Me { id: "u".into(), name: "Yuan".into(), email: "y@x".into() } })));
        assert_eq!(c.screen, Screen::Meetings);
        let saved = Config::load(&dir.path().join("desktop.json"));
        assert_eq!((saved.token.as_deref(), saved.user_name.as_deref(), saved.server.as_deref()), (Some("tok"), Some("Yuan"), Some("http://127.0.0.1:9")));
        // next start: straight to the meetings
        assert_eq!(Controller::new(dir.path().join("desktop.json")).screen, Screen::Meetings);
    }

    #[test]
    fn denied_pairing_goes_back_with_a_message() {
        let (mut c, _d) = controller();
        c.apply(Update::Paired(Ok(pairing())));
        c.apply(Update::Polled(Ok(PollResult::Denied)));
        assert_eq!(c.screen, Screen::Connect);
        assert_eq!(c.notice.as_deref(), Some(t("pairDenied").as_str()));
    }

    #[test]
    fn a_revoked_session_signs_out_and_forgets_the_token() {
        let (mut c, dir) = controller();
        c.apply(Update::Paired(Ok(pairing())));
        c.apply(Update::Polled(Ok(PollResult::Approved { token: "tok".into(), user: Me { id: "u".into(), name: "Y".into(), email: "e".into() } })));
        c.apply(Update::Meetings(Err(ApiError::Unauthorized)));
        assert_eq!(c.screen, Screen::Connect);
        assert_eq!(Config::load(&dir.path().join("desktop.json")).token, None);
    }

    #[test]
    fn a_bad_server_address_is_reported_without_a_request() {
        let (mut c, _d) = controller();
        c.sign_in("localhost:8787");
        assert!(c.notice.is_some());
        assert!(!c.busy);
    }

    #[test]
    fn session_events_drive_phase_timer_and_captions() {
        let (mut c, _d) = controller();
        c.phase = RecPhase::Connecting;
        c.on_event(Event::Reconnecting { attempt: 2, reason: "x".into() });
        assert_eq!(c.phase, RecPhase::Reconnecting(2));
        c.on_event(Event::Message(ServerMessage::Ready { asr: "mock".into(), voiceprint: "none".into(), live_voice_matching: false, resumed_from_ms: 0.0 }));
        assert_eq!(c.phase, RecPhase::Live);
        c.on_event(Event::Message(ServerMessage::Elapsed { ms: 4000.0 }));
        c.on_event(Event::Message(ServerMessage::Segment {
            segment: Segment { id: "s".into(), seq: 1, speaker_label: Some("1".into()), speaker_key: "spk:1".into(), speaker_name: "講者 1".into(), is_self: false, text: "大家好".into(), lang: None, translation: None, start_ms: 0.0, end_ms: 900.0, is_final: true },
        }));
        assert_eq!(c.elapsed_ms, 4000.0);
        let lines = c.captions(5);
        assert_eq!(lines.len(), 1);
        assert_eq!(lines[0].name, tf("unknown", &[("n", "1")]));
        c.on_event(Event::Closed { error: None });
        assert_eq!(c.phase, RecPhase::Idle);
        assert!(c.recording.is_none());
    }

    #[test]
    fn says_which_sources_are_running() {
        assert_eq!(sources_label(Sources { system: true, mic: true }), t("sources"));
        assert_eq!(sources_label(Sources { system: true, mic: false }), t("systemOnly"));
        assert_eq!(sources_label(Sources { system: false, mic: true }), t("micOnly"));
    }

    #[test]
    fn no_capture_device_shows_an_error_instead_of_recording() {
        let (mut c, _d) = controller();
        c.api = Api::new("http://127.0.0.1:9", Some("t".into())).ok();
        c.capture = || Err("no microphone".into());
        c.start_recording("m1".into(), "x".into(), false);
        assert!(c.recording.is_none());
        assert!(c.notice.as_deref().unwrap().contains("no microphone"));
        assert_eq!(c.phase, RecPhase::Idle);
    }

    fn seg(id: &str, label: &str, start: f64) -> Segment {
        Segment { id: id.into(), seq: start as i64, speaker_label: Some(label.into()), speaker_key: format!("spk:{label}"), speaker_name: format!("講者 {label}"), is_self: false, text: "嗯".into(), lang: None, translation: None, start_ms: start, end_ms: start + 900.0, is_final: true }
    }

    #[test]
    fn naming_a_voice_shows_the_name_and_keeps_the_other_numbers() {
        let (mut c, _d) = controller();
        for s in [seg("a", "3", 0.0), seg("b", "5", 1000.0), seg("c", "7", 2000.0)] {
            c.on_event(Event::Message(ServerMessage::Segment { segment: s }));
        }
        let unk = |n: &str| tf("unknown", &[("n", n)]);
        assert_eq!(c.unknown_voices(), vec![("3".into(), unk("1")), ("5".into(), unk("2")), ("7".into(), unk("3"))]);
        // the server answers the naming with the meeting's speakers
        c.naming = Some("5".into());
        c.apply(Update::Named(Ok(vec![SpeakerAssignment { speaker_label: "5".into(), speaker_key: "contact:c1".into(), display_name: "林思妤".into(), user_id: None, contact_id: None, is_self: false, role: None, source: mera_protocol::SpeakerSource::Manual, score: None }])));
        assert_eq!(c.naming, None);
        let names: Vec<String> = c.captions(10).into_iter().map(|l| l.name).collect();
        assert_eq!(names, [unk("1"), "林思妤".into(), unk("3")]);
        assert_eq!(c.unknown_voices().len(), 2);
    }

    #[test]
    fn a_failed_naming_keeps_the_field_open_with_the_error() {
        let (mut c, _d) = controller();
        c.naming = Some("2".into());
        c.apply(Update::Named(Err(ApiError::Http { status: 404, message: "Speaker not found".into() })));
        assert_eq!(c.naming.as_deref(), Some("2"));
        assert!(c.notice.as_deref().unwrap().contains("Speaker not found"));
    }

    #[test]
    fn naming_needs_a_recording_and_brings_the_main_window_forward() {
        let (mut c, _d) = controller();
        c.start_naming("2");
        assert_eq!((c.naming.as_deref(), c.want_focus), (None, false));
    }

    #[test]
    fn the_theme_cycles_and_is_remembered() {
        let (mut c, dir) = controller();
        assert_eq!(c.theme, Theme::System);
        assert!(c.theme.is_dark(true) && !c.theme.is_dark(false));
        c.cycle_theme();
        assert_eq!(c.theme, Theme::Light);
        assert!(!c.theme.is_dark(true));
        c.cycle_theme();
        assert_eq!(Controller::new(dir.path().join("desktop.json")).theme, Theme::Dark);
        c.cycle_theme();
        assert_eq!(Controller::new(dir.path().join("desktop.json")).theme, Theme::System);
        // signing in keeps it
        c.cycle_theme();
        c.apply(Update::Paired(Ok(pairing())));
        c.apply(Update::Polled(Ok(PollResult::Approved { token: "tok".into(), user: Me { id: "u".into(), name: "Y".into(), email: "e".into() } })));
        assert_eq!(Controller::new(dir.path().join("desktop.json")).theme, Theme::Light);
    }

    #[test]
    fn the_level_meter_keeps_the_last_bars_and_goes_flat_when_paused() {
        let (mut c, _d) = controller();
        c.phase = RecPhase::Live;
        for i in 0..40 {
            c.sample_level(i as f32 / 100.0);
        }
        assert_eq!(c.levels.len(), LEVEL_BARS);
        assert_eq!(c.levels.back().copied(), Some(meter(0.39)));
        c.phase = RecPhase::Paused;
        c.sample_level(0.5);
        assert_eq!(c.levels.back().copied(), Some(0.0));
    }

    #[test]
    fn the_meter_moves_with_speech_and_fills_only_when_loud() {
        assert_eq!(meter(0.0), 0.0);
        assert_eq!(meter(0.001), 0.0); // -60 dB: room noise
        let speech = meter(0.03); // about -30 dB
        assert!(speech > 0.4 && speech < 0.6, "{speech}");
        assert_eq!(meter(0.5), 1.0);
    }

    #[test]
    fn the_pairing_code_says_how_long_it_lasts() {
        let (mut c, _d) = controller();
        assert_eq!(c.pairing_minutes_left(), None);
        c.apply(Update::Paired(Ok(pairing())));
        assert_eq!(c.pairing_minutes_left(), Some(10));
    }

    #[test]
    fn closing_the_main_window_quits_and_the_caption_window_can_be_hidden() {
        let (mut c, _d) = controller();
        assert!(!c.overlay_wanted(), "no caption window without a recording");
        c.hide_overlay();
        assert!(c.overlay_hidden);
        c.show_overlay();
        assert!(!c.overlay_hidden);
        c.quit();
        assert!(c.quit_requested);
    }

    #[test]
    fn a_followup_the_server_refuses_goes_back_with_the_error() {
        let (mut c, _d) = controller();
        c.api = Api::new("http://127.0.0.1:9", Some("t".into())).ok();
        let mut p = ReportPage::new("m");
        p.report = Some(mera_client::dto::Report { followups: vec![mera_client::dto::Followup { id: "f1".into(), ..Default::default() }], ..Default::default() });
        c.report = Some(p);
        c.toggle_followup("f1");
        assert!(c.report.as_ref().unwrap().report.as_ref().unwrap().followups[0].done, "ticked at once");
        // nothing listens on port 9: the request fails and the tick goes back
        let deadline = Instant::now() + Duration::from_secs(10);
        while c.notice.is_none() {
            assert!(Instant::now() < deadline);
            c.tick();
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(!c.report.as_ref().unwrap().report.as_ref().unwrap().followups[0].done);
    }

    #[test]
    fn leaving_a_report_forgets_it_and_the_list_reloads() {
        let (mut c, _d) = controller();
        c.go(Route::Meeting("m1".into()));
        assert_eq!(c.report.as_ref().map(|p| p.id.as_str()), Some("m1"));
        c.report.as_mut().unwrap().tab = Tab::Cards;
        // the same meeting again keeps the page (and its tab)
        c.go(Route::Meeting("m1".into()));
        assert_eq!(c.report.as_ref().unwrap().tab, Tab::Cards);
        c.go(Route::Meetings);
        assert!(c.report.is_none());
    }

    #[test]
    fn share_links_use_the_servers_address_when_it_gives_none() {
        let l = mera_client::dto::ShareLink { token: "abc".into(), ..Default::default() };
        assert_eq!(share_url("http://h:8787/", &l), "http://h:8787/share/abc");
        let l2 = mera_client::dto::ShareLink { token: "abc".into(), url: "https://m.example/share/abc".into(), ..Default::default() };
        assert_eq!(share_url("http://h", &l2), "https://m.example/share/abc");
    }
}
