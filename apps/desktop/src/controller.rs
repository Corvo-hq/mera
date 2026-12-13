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
use std::collections::VecDeque;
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
    fn to_config(self) -> Option<String> {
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
    Created(Result<MeetingSummary, ApiError>),
    Named(Result<Vec<SpeakerAssignment>, ApiError>),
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
            theme: Theme::from_config(cfg.theme.as_deref()),
            levels: VecDeque::new(),
            naming: None,
            want_focus: false,
            overlay_hidden: false,
            quit_requested: false,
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
                self.cfg = Config { server: Some(self.server.clone()), token: Some(token.clone()), user_name: Some(user.name.clone()), theme: self.theme.to_config() };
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
            Update::Named(Ok(speakers)) => {
                self.busy = false;
                self.naming = None;
                self.captions.set_speakers(speakers);
            }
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
                ServerMessage::Card { .. } | ServerMessage::Ended { .. } | ServerMessage::Pong => {}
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
}
