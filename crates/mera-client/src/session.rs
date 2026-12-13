//! One meeting's live connection: streams the captured audio frames to the server and turns the
//! server's messages into events for the UI. A dropped connection (Wi-Fi blip, server restart) is
//! retried with backoff; audio captured meanwhile is kept (up to a limit) and sent after the
//! reconnect, so the transcript has no hole. Some closes are final and are not retried: signed out,
//! meeting ended, or the meeting was opened somewhere else.
use crate::api::Api;
use crate::backoff::Backoff;
use mera_protocol::{ClientMessage, ServerMessage, pcm_frame};
use std::collections::VecDeque;
use std::net::TcpStream;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, TryRecvError, channel};
use std::thread;
use std::time::{Duration, Instant};
use tungstenite::client::IntoClientRequest;
use tungstenite::stream::MaybeTlsStream;
use tungstenite::{Message, WebSocket};

#[derive(Debug, Clone, PartialEq)]
pub enum Event {
    Connected,
    Message(ServerMessage),
    /// connection lost; retrying (attempt n)
    Reconnecting { attempt: u32, reason: String },
    /// the session is over; `error` says why if it did not end normally
    Closed { error: Option<String> },
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum SessionCommand {
    Pause,
    Resume,
    Stop,
}

/// Audio kept while disconnected: 60 s. Older audio is dropped first.
const MAX_BUFFERED_FRAMES: usize = 600;
/// Frames already written to a socket that may have died before delivering them: 5 s. After a
/// reconnect the server's `ready.resumedFromMs` says how much it got; the rest is sent again.
const REPLAY_FRAMES: usize = 50;
const FRAME_MS: f64 = 100.0;

/// Audio bookkeeping that survives reconnects.
#[derive(Default)]
struct Stream {
    /// not yet written to any socket
    buffered: VecDeque<Vec<i16>>,
    /// the last frames written, newest last
    replay: VecDeque<Vec<i16>>,
    /// meeting time up to which audio has been written (server timeline)
    sent_ms: f64,
    paused: bool,
    stopping: bool,
    connected_before: bool,
}

impl Stream {
    fn written(&mut self, f: Vec<i16>) {
        self.sent_ms += f.len() as f64 / 16.0;
        if self.replay.len() == REPLAY_FRAMES {
            self.replay.pop_front();
        }
        self.replay.push_back(f);
    }
    /// After `ready`: queue again whatever the server did not receive.
    fn resume_from(&mut self, server_ms: f64) {
        if self.connected_before {
            let lost = ((self.sent_ms - server_ms) / FRAME_MS).round().max(0.0) as usize;
            let n = lost.min(self.replay.len());
            let again: Vec<_> = self.replay.drain(self.replay.len() - n..).collect();
            for f in again.into_iter().rev() {
                self.buffered.push_front(f);
            }
        }
        self.replay.clear();
        self.sent_ms = server_ms;
        self.connected_before = true;
    }
}

pub struct Options {
    pub base_delay: Duration,
    pub max_delay: Duration,
    /// give up after this many failed reconnects in a row
    pub max_attempts: u32,
}
impl Default for Options {
    fn default() -> Self {
        Self { base_delay: Duration::from_millis(500), max_delay: Duration::from_secs(15), max_attempts: 40 }
    }
}

pub struct LiveSession {
    commands: Sender<SessionCommand>,
    pub events: Receiver<Event>,
    thread: Option<thread::JoinHandle<()>>,
}

impl LiveSession {
    pub fn start(api: Api, meeting_id: &str, frames: Receiver<Vec<i16>>, opts: Options) -> Self {
        let (ctx, crx) = channel();
        let (etx, erx) = channel();
        let url = api.live_url(meeting_id);
        let cookie = api.cookie();
        let thread = thread::Builder::new()
            .name("mera-live".into())
            .spawn(move || run(url, cookie, frames, crx, etx, opts))
            .expect("spawn live session");
        Self { commands: ctx, events: erx, thread: Some(thread) }
    }
    pub fn send(&self, c: SessionCommand) {
        let _ = self.commands.send(c);
    }
    /// Stop and wait for the server to confirm (it then writes the report).
    pub fn stop_and_wait(mut self, timeout: Duration) {
        self.send(SessionCommand::Stop);
        let deadline = Instant::now() + timeout;
        if let Some(t) = self.thread.take() {
            while !t.is_finished() && Instant::now() < deadline {
                thread::sleep(Duration::from_millis(20));
            }
        }
    }
}

pub(crate) type Ws = WebSocket<MaybeTlsStream<TcpStream>>;

pub(crate) fn connect(url: &url::Url, cookie: &Option<String>) -> Result<Ws, String> {
    let mut req = url.as_str().into_client_request().map_err(|e| e.to_string())?;
    if let Some(c) = cookie {
        req.headers_mut().insert("cookie", c.parse().map_err(|_| "bad cookie".to_string())?);
    }
    let (ws, _) = tungstenite::connect(req).map_err(|e| e.to_string())?;
    let tcp = match ws.get_ref() {
        MaybeTlsStream::Plain(s) => s,
        MaybeTlsStream::Rustls(s) => s.get_ref(),
        _ => return Err("unsupported stream".into()),
    };
    // short reads so one thread can both send audio and receive messages
    tcp.set_read_timeout(Some(Duration::from_millis(20))).map_err(|e| e.to_string())?;
    tcp.set_nodelay(true).ok();
    Ok(ws)
}

enum Outcome {
    /// server closed for good, or we stopped
    Done(Option<String>),
    /// connection lost; try again
    Lost(String),
}

/// close codes the server uses for "don't come back"
fn final_close(code: u16) -> Option<&'static str> {
    match code {
        4401 => Some("not signed in"),
        4409 => Some("this meeting has ended"),
        4000 => Some("the meeting was opened somewhere else"),
        4400 => Some("the server refused the meeting"),
        _ => None,
    }
}

fn run(url: url::Url, cookie: Option<String>, frames: Receiver<Vec<i16>>, commands: Receiver<SessionCommand>, events: Sender<Event>, opts: Options) {
    let mut backoff = Backoff::new(opts.base_delay, opts.max_delay);
    let mut st = Stream::default();
    loop {
        let outcome = match connect(&url, &cookie) {
            Ok(mut ws) => {
                backoff.reset();
                let _ = events.send(Event::Connected);
                session(&mut ws, &frames, &commands, &events, &mut st)
            }
            Err(e) => Outcome::Lost(e),
        };
        match outcome {
            Outcome::Done(error) => {
                let _ = events.send(Event::Closed { error });
                return;
            }
            Outcome::Lost(reason) => {
                if st.stopping || backoff.attempt() >= opts.max_attempts {
                    let _ = events.send(Event::Closed { error: Some(reason) });
                    return;
                }
                let delay = backoff.next_delay();
                let _ = events.send(Event::Reconnecting { attempt: backoff.attempt(), reason });
                // keep capturing while we wait; also honour stop/pause
                let until = Instant::now() + delay;
                while Instant::now() < until {
                    match commands.recv_timeout(Duration::from_millis(20)) {
                        Ok(SessionCommand::Stop) => {
                            let _ = events.send(Event::Closed { error: Some("stopped while disconnected".into()) });
                            return;
                        }
                        Ok(SessionCommand::Pause) => st.paused = true,
                        Ok(SessionCommand::Resume) => st.paused = false,
                        Err(RecvTimeoutError::Timeout) => {}
                        Err(RecvTimeoutError::Disconnected) => return,
                    }
                    drain_frames(&frames, &mut st.buffered, st.paused);
                }
            }
        }
    }
}

fn drain_frames(frames: &Receiver<Vec<i16>>, buffered: &mut VecDeque<Vec<i16>>, paused: bool) {
    while let Ok(f) = frames.try_recv() {
        if paused {
            continue;
        }
        if buffered.len() == MAX_BUFFERED_FRAMES {
            buffered.pop_front();
        }
        buffered.push_back(f);
    }
}

fn session(ws: &mut Ws, frames: &Receiver<Vec<i16>>, commands: &Receiver<SessionCommand>, events: &Sender<Event>, st: &mut Stream) -> Outcome {
    let send = |ws: &mut Ws, m: ClientMessage| ws.send(Message::text(m.to_json()));
    // the server says where its timeline stands before any audio goes out
    let ready_by = Instant::now() + Duration::from_secs(10);
    loop {
        if Instant::now() > ready_by {
            return Outcome::Lost("no ready from the server".into());
        }
        drain_frames(frames, &mut st.buffered, st.paused);
        match read(ws, events, st.stopping) {
            Read::Msg(ServerMessage::Ready { asr, voiceprint, live_voice_matching, resumed_from_ms }) => {
                st.resume_from(resumed_from_ms);
                let _ = events.send(Event::Message(ServerMessage::Ready { asr, voiceprint, live_voice_matching, resumed_from_ms }));
                break;
            }
            Read::Msg(m) => {
                let _ = events.send(Event::Message(m));
            }
            Read::Nothing => {}
            Read::End(o) => return o,
        }
    }
    if let Err(e) = send(ws, ClientMessage::Start { sample_rate: Some(16_000) }) {
        return Outcome::Lost(e.to_string());
    }
    if st.paused {
        let _ = send(ws, ClientMessage::Pause);
    }
    let mut ping_at = Instant::now() + Duration::from_secs(15);
    loop {
        // commands
        loop {
            match commands.try_recv() {
                Ok(SessionCommand::Pause) => {
                    st.paused = true;
                    if let Err(e) = send(ws, ClientMessage::Pause) {
                        return Outcome::Lost(e.to_string());
                    }
                }
                Ok(SessionCommand::Resume) => {
                    st.paused = false;
                    if let Err(e) = send(ws, ClientMessage::Resume) {
                        return Outcome::Lost(e.to_string());
                    }
                }
                Ok(SessionCommand::Stop) | Err(TryRecvError::Disconnected) => {
                    if !st.stopping {
                        st.stopping = true;
                        // what was captured up to now still goes out before the stop
                        drain_frames(frames, &mut st.buffered, st.paused);
                        if let Err(e) = flush(ws, st) {
                            return Outcome::Done(Some(e));
                        }
                        if let Err(e) = send(ws, ClientMessage::Stop) {
                            return Outcome::Done(Some(e.to_string()));
                        }
                    }
                    break;
                }
                Err(TryRecvError::Empty) => break,
            }
        }
        if !st.stopping {
            drain_frames(frames, &mut st.buffered, st.paused);
            if let Err(e) = flush(ws, st) {
                return Outcome::Lost(e);
            }
        }
        if Instant::now() > ping_at {
            ping_at = Instant::now() + Duration::from_secs(15);
            if let Err(e) = send(ws, ClientMessage::Ping) {
                return Outcome::Lost(e.to_string());
            }
        }
        match read(ws, events, st.stopping) {
            Read::Msg(m) => {
                let _ = events.send(Event::Message(m));
            }
            Read::Nothing => {}
            Read::End(o) => return o,
        }
    }
}

/// Write buffered audio, oldest first; a frame that fails stays buffered.
fn flush(ws: &mut Ws, st: &mut Stream) -> Result<(), String> {
    while let Some(f) = st.buffered.pop_front() {
        if let Err(e) = ws.send(Message::binary(pcm_frame(&f))) {
            st.buffered.push_front(f);
            return Err(e.to_string());
        }
        st.written(f);
    }
    Ok(())
}

enum Read {
    Msg(ServerMessage),
    Nothing,
    End(Outcome),
}

fn read(ws: &mut Ws, events: &Sender<Event>, stopping: bool) -> Read {
    match ws.read() {
        Ok(Message::Text(t)) => match ServerMessage::parse(&t) {
            Ok(ServerMessage::Ended { meeting_id }) => {
                let _ = events.send(Event::Message(ServerMessage::Ended { meeting_id }));
                let _ = ws.close(None);
                Read::End(Outcome::Done(None))
            }
            Ok(ServerMessage::Error { message, fatal: true }) => {
                let _ = events.send(Event::Message(ServerMessage::Error { message: message.clone(), fatal: true }));
                Read::End(Outcome::Done(Some(message)))
            }
            Ok(m) => Read::Msg(m),
            Err(_) => Read::Nothing, // a message type this build doesn't know
        },
        Ok(Message::Close(frame)) => {
            let code = frame.as_ref().map(|f| u16::from(f.code)).unwrap_or(1005);
            if let Some(why) = final_close(code) {
                return Read::End(Outcome::Done(Some(why.into())));
            }
            if stopping {
                return Read::End(Outcome::Done(None));
            }
            Read::End(Outcome::Lost(format!("closed ({code})")))
        }
        Ok(_) => Read::Nothing,
        Err(tungstenite::Error::Io(e)) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => Read::Nothing,
        Err(e) if stopping => Read::End(Outcome::Done(Some(e.to_string()))),
        Err(e) => Read::End(Outcome::Lost(e.to_string())),
    }
}
