//! The live session against a scripted WebSocket server: reconnects without losing audio, stops on
//! final closes, honours pause.
use mera_client::session::Options;
use mera_client::{Api, Event, LiveSession, SessionCommand};
use mera_protocol::ServerMessage;
use std::net::TcpListener;
use std::sync::mpsc::{Receiver, channel};
use std::thread;
use std::time::Duration;
use tungstenite::protocol::CloseFrame;
use tungstenite::protocol::frame::coding::CloseCode;
use tungstenite::{Message, accept};

const READY_0: &str = r#"{"type":"ready","asr":"mock","voiceprint":"none","liveVoiceMatching":false,"resumedFromMs":0}"#;

fn fast() -> Options {
    Options { base_delay: Duration::from_millis(20), max_delay: Duration::from_millis(100), max_attempts: 5 }
}
fn frame(marker: i16) -> Vec<i16> {
    vec![marker; 1600]
}
fn marker(bytes: &[u8]) -> i16 {
    i16::from_le_bytes([bytes[0], bytes[1]])
}
/// what one server-side connection saw
#[derive(Debug, Default)]
struct Seen {
    texts: Vec<String>,
    markers: Vec<i16>,
}
fn next_event(rx: &Receiver<Event>) -> Event {
    rx.recv_timeout(Duration::from_secs(5)).expect("event in time")
}

#[test]
fn reconnects_after_a_dropped_connection_and_sends_the_audio_captured_meanwhile() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let (seen_tx, seen_rx) = channel::<Seen>();
    let server = thread::spawn(move || {
        // connection 1: take start + 5 frames, send a line, then drop the socket without a close
        let mut ws = accept(listener.accept().unwrap().0).unwrap();
        ws.send(Message::text(READY_0)).unwrap();
        let mut s = Seen::default();
        while s.markers.len() < 5 {
            match ws.read().unwrap() {
                Message::Text(t) => s.texts.push(t.to_string()),
                Message::Binary(b) => s.markers.push(marker(&b)),
                _ => {}
            }
        }
        ws.send(Message::text(r#"{"type":"phase","phase":"live"}"#)).unwrap();
        ws.flush().unwrap();
        seen_tx.send(s).unwrap();
        drop(ws);
        // connection 2: the server says it has 500 ms (5 frames); anything written after that into
        // the dead socket must come again
        let mut ws = accept(listener.accept().unwrap().0).unwrap();
        ws.send(Message::text(r#"{"type":"ready","asr":"mock","voiceprint":"none","liveVoiceMatching":false,"resumedFromMs":500}"#)).unwrap();
        let mut s = Seen::default();
        loop {
            match ws.read() {
                Ok(Message::Text(t)) => {
                    let stop = t.contains(r#""stop""#);
                    s.texts.push(t.to_string());
                    if stop {
                        ws.send(Message::text(r#"{"type":"ended","meetingId":"m1"}"#)).unwrap();
                        ws.flush().unwrap();
                        break;
                    }
                }
                Ok(Message::Binary(b)) => s.markers.push(marker(&b)),
                Ok(_) => {}
                Err(_) => break,
            }
        }
        seen_tx.send(s).unwrap();
    });

    let api = Api::new(&format!("http://127.0.0.1:{port}"), Some("tok".into())).unwrap();
    let (ftx, frx) = channel();
    let live = LiveSession::start(api, "m1", frx, fast());
    assert_eq!(next_event(&live.events), Event::Connected);
    for i in 0..5 {
        ftx.send(frame(i)).unwrap();
    }
    let first = seen_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    assert_eq!(first.texts[0], r#"{"type":"start","sampleRate":16000}"#);
    // audio keeps coming while the connection is down
    for i in 5..12 {
        ftx.send(frame(i)).unwrap();
    }
    let mut saw_reconnect = false;
    loop {
        match next_event(&live.events) {
            Event::Reconnecting { .. } => saw_reconnect = true,
            Event::Connected => break,
            Event::Message(_) => {}
            e => panic!("{e:?}"),
        }
    }
    assert!(saw_reconnect);
    thread::sleep(Duration::from_millis(100));
    live.send(SessionCommand::Stop);
    loop {
        match next_event(&live.events) {
            Event::Closed { error } => {
                assert_eq!(error, None);
                break;
            }
            _ => {}
        }
    }
    let second = seen_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    server.join().unwrap();
    assert_eq!(second.texts.first().map(String::as_str), Some(r#"{"type":"start","sampleRate":16000}"#), "start is sent again");
    let all: Vec<i16> = first.markers.iter().chain(&second.markers).copied().collect();
    assert_eq!(all, (0..12).collect::<Vec<_>>(), "no frame lost or reordered across the reconnect");
}

#[test]
fn does_not_retry_when_the_server_says_signed_out() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = thread::spawn(move || {
        let mut ws = accept(listener.accept().unwrap().0).unwrap();
        ws.send(Message::text(r#"{"type":"error","message":"Not signed in","fatal":true}"#)).unwrap();
        ws.close(Some(CloseFrame { code: CloseCode::from(4401), reason: "unauthenticated".into() })).unwrap();
        let _ = ws.flush();
        listener.set_nonblocking(true).unwrap();
        thread::sleep(Duration::from_millis(300));
        // nobody should have come back
        listener.accept().is_err()
    });
    let (_ftx, frx) = channel();
    let live = LiveSession::start(Api::new(&format!("http://127.0.0.1:{port}"), None).unwrap(), "m1", frx, fast());
    assert_eq!(next_event(&live.events), Event::Connected);
    assert!(matches!(next_event(&live.events), Event::Message(ServerMessage::Error { fatal: true, .. })));
    assert_eq!(next_event(&live.events), Event::Closed { error: Some("Not signed in".into()) });
    assert!(server.join().unwrap(), "no reconnect after a final error");
}

#[test]
fn pause_sends_pause_and_drops_audio_until_resume() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = thread::spawn(move || {
        let mut ws = accept(listener.accept().unwrap().0).unwrap();
        ws.send(Message::text(READY_0)).unwrap();
        let mut s = Seen::default();
        loop {
            match ws.read() {
                Ok(Message::Text(t)) => {
                    let stop = t.contains(r#""stop""#);
                    s.texts.push(t.to_string());
                    if stop {
                        ws.send(Message::text(r#"{"type":"ended","meetingId":"m1"}"#)).unwrap();
                        let _ = ws.flush();
                        break;
                    }
                }
                Ok(Message::Binary(b)) => s.markers.push(marker(&b)),
                Ok(_) => {}
                Err(_) => break,
            }
        }
        s
    });
    let (ftx, frx) = channel();
    let live = LiveSession::start(Api::new(&format!("http://127.0.0.1:{port}"), None).unwrap(), "m1", frx, fast());
    assert_eq!(next_event(&live.events), Event::Connected);
    assert!(matches!(next_event(&live.events), Event::Message(ServerMessage::Ready { .. })));
    ftx.send(frame(1)).unwrap();
    thread::sleep(Duration::from_millis(100));
    live.send(SessionCommand::Pause);
    thread::sleep(Duration::from_millis(100));
    ftx.send(frame(2)).unwrap(); // while paused: not sent
    thread::sleep(Duration::from_millis(100));
    live.send(SessionCommand::Resume);
    thread::sleep(Duration::from_millis(100));
    ftx.send(frame(3)).unwrap();
    thread::sleep(Duration::from_millis(100));
    live.stop_and_wait(Duration::from_secs(5));
    let s = server.join().unwrap();
    assert_eq!(s.markers, vec![1, 3]);
    let kinds: Vec<&str> = s.texts.iter().map(|t| t.split('"').nth(3).unwrap()).collect();
    assert_eq!(kinds, ["start", "pause", "resume", "stop"]);
}
