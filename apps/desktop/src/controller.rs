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
use mera_protocol::{LivePhase, ServerMessage};
use std::path::PathBuf;
use std::sync::mpsc::{Receiver, Sender, channel};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq)]
pub enum Screen {
    /// enter the server address and sign in
    Connect,
    /// waiting for the browser to approve
    Pairing { user_code: String, verify_url: String },
    Meetings,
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

/// Results of background work.
pub enum Update {
    Paired(Result<Pairing, ApiError>),
    Polled(Result<PollResult, ApiError>),
    Meetings(Result<Vec<MeetingSummary>, ApiError>),
    Created(Result<MeetingSummary, ApiError>),
}

pub struct Recording {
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
            captions: Captions::default(),
            api,
            cfg,
            cfg_path,
            pairing: None,
            next_poll: None,
            tx,
            rx,
            capture: Capture::start,
        };
        if c.api.is_some() {
            c.refresh();
        }
        c
    }

    fn background(&self, job: impl FnOnce() -> Update + Send + 'static) {
        let tx = self.tx.clone();
        std::thread::spawn(move || {
            let _ = tx.send(job());
        });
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
    pub fn record_new(&mut self, title: &str) {
        let Some(api) = self.api.clone() else { return };
        if self.recording.is_some() {
            return;
        }
        let title = if title.trim().is_empty() { t("untitled") } else { title.trim().to_owned() };
        self.busy = true;
        self.background(move || Update::Created(api.create_meeting(&title)));
    }

    /// Continue an existing (not ended) meeting.
    pub fn record_into(&mut self, meeting: &MeetingSummary) {
        if self.recording.is_none() && meeting.status != "ended" {
            self.start_recording(meeting.id.clone(), meeting.title.clone());
        }
    }

    fn start_recording(&mut self, meeting_id: String, title: String) {
        let Some(api) = self.api.clone() else { return };
        let (capture, frames) = match (self.capture)() {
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
        self.elapsed_ms = 0.0;
        self.phase = RecPhase::Connecting;
        let live = LiveSession::start(api, &meeting_id, frames, Options::default());
        self.recording = Some(Recording { title, _capture: capture, live });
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
        while let Ok(u) = self.rx.try_recv() {
            self.apply(u);
            changed = true;
        }
        let events: Vec<Event> = self.recording.as_ref().map(|r| r.live.events.try_iter().collect()).unwrap_or_default();
        for e in events {
            self.on_event(e);
            changed = true;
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
                self.cfg = Config { server: Some(self.server.clone()), token: Some(token.clone()), user_name: Some(user.name.clone()) };
                if let Err(e) = self.cfg.save(&self.cfg_path) {
                    self.notice = Some(tf("error", &[("msg", &e.to_string())]));
                }
                self.user_name = Some(user.name);
                self.api = Api::new(&self.server, Some(token)).ok();
                self.screen = Screen::Meetings;
                self.refresh();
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
                self.meetings.insert(0, m.clone());
                self.start_recording(m.id, m.title);
            }
            Update::Paired(Err(e)) | Update::Polled(Err(e)) | Update::Meetings(Err(e)) | Update::Created(Err(e)) => {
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
                ServerMessage::Card { .. } | ServerMessage::Ended { .. } | ServerMessage::Pong => {}
            },
            Event::Closed { error } => {
                self.recording = None;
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

/// What the recording is hearing.
pub fn sources_label(s: Sources) -> String {
    match (s.system, s.mic) {
        (true, true) => t("sources"),
        (true, false) => t("systemOnly"),
        _ => t("micOnly"),
    }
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
        c.start_recording("m1".into(), "x".into());
        assert!(c.recording.is_none());
        assert!(c.notice.as_deref().unwrap().contains("no microphone"));
        assert_eq!(c.phase, RecPhase::Idle);
    }
}
