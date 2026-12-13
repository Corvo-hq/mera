//! Integration: the desktop client against a real Mera server spawned for this test (its own port and
//! temp data dir; never the running one). Pairs like the app does (approve from a signed-in
//! "browser"), creates a meeting, streams a real recording (packages/shared/fixtures/audio) in
//! 100 ms frames through LiveSession, and checks the transcript events and the saved meeting.
//!
//! ASR is the deterministic mock by default (no GPU). `MERA_IT_ASR=local` uses the local speech
//! service at http://127.0.0.1:8000 instead and checks the words that were spoken (GPU; not during
//! a meeting). Skipped when `node_modules/.bin/tsx` is missing.
use mera_client::session::Options;
use mera_client::{Api, Event, LiveSession, PollResult};
use mera_protocol::ServerMessage;
use std::io::{BufRead, BufReader};
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::channel;
use std::time::{Duration, Instant};

const SPOKEN: &str = "大家好，我是陳志明，負責前端。前端的部分預計星期三可以完成，然後交給 QA 測試。";

struct Server {
    child: Child,
    base: String,
    _dir: tempfile::TempDir,
}
impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..").canonicalize().unwrap()
}

fn spawn_server() -> Option<Server> {
    let root = repo();
    let tsx = root.join("node_modules/.bin/tsx");
    if !tsx.exists() {
        eprintln!("skipping: {} not found (npm install)", tsx.display());
        return None;
    }
    let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let dir = tempfile::tempdir().unwrap();
    let base = format!("http://127.0.0.1:{port}");
    let mut child = // node itself runs the server (tsx's CLI would run it in a child of its own, left behind when
    // the test kills the CLI)
    Command::new("node")
        .arg("--import")
        .arg(format!("file://{}", tsx.parent().unwrap().join("../tsx/dist/loader.mjs").display()))
        .arg("apps/server/src/index.ts")
        .current_dir(&root)
        .env("PORT", port.to_string())
        .env("HOST", "127.0.0.1")
        .env("NODE_ENV", "test")
        .env("MERA_DATA_DIR", dir.path())
        .env("MERA_SECRET", "integration-test-secret-integration-test")
        .env("MERA_PUBLIC_URL", &base)
        .env("MERA_DEV_LOGIN", "1")
        .env("LOG_LEVEL", "warn")
        .env("AI_GATEWAY_API_KEY", "")
        .env("ANTHROPIC_API_KEY", "")
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .expect("start server");
    let err = child.stderr.take().unwrap();
    std::thread::spawn(move || BufReader::new(err).lines().map_while(Result::ok).for_each(|l| eprintln!("[server] {l}")));
    let api = Api::new(&base, None).unwrap();
    let deadline = Instant::now() + Duration::from_secs(60);
    while api.health().is_err() {
        assert!(Instant::now() < deadline, "server did not come up");
        std::thread::sleep(Duration::from_millis(200));
    }
    Some(Server { child, base, _dir: dir })
}

/// A signed-in browser: dev email sign-in, returns its cookie.
fn browser_login(base: &str, email: &str) -> String {
    let agent: ureq::Agent = ureq::Agent::config_builder().http_status_as_error(false).build().into();
    let start: serde_json::Value = agent.post(format!("{base}/api/auth/email/start")).send_json(serde_json::json!({ "email": email })).unwrap().body_mut().read_json().unwrap();
    let res = agent.post(format!("{base}/api/auth/email/verify")).send_json(serde_json::json!({ "email": email, "code": start["devCode"] })).unwrap();
    res.headers().get("set-cookie").unwrap().to_str().unwrap().split(';').next().unwrap().to_owned()
}
fn browser(base: &str, cookie: &str, method: &str, path: &str, body: serde_json::Value) -> u16 {
    let agent: ureq::Agent = ureq::Agent::config_builder().http_status_as_error(false).build().into();
    let req = ureq::http::Request::builder().method(method).uri(format!("{base}{path}")).header("cookie", cookie).header("content-type", "application/json").body(body.to_string()).unwrap();
    agent.run(req).unwrap().status().as_u16()
}

fn read_wav(path: &std::path::Path) -> Vec<i16> {
    let b = std::fs::read(path).unwrap();
    let data = b.windows(4).position(|w| w == b"data").unwrap() + 8;
    b[data..].chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]])).collect()
}

#[test]
fn pairs_streams_a_recording_and_gets_the_transcript() {
    mera_client::api::install_crypto();
    let Some(srv) = spawn_server() else { return };
    let local_asr = std::env::var("MERA_IT_ASR").as_deref() == Ok("local");

    // pairing, as the app does it
    let app = Api::new(&srv.base, None).unwrap();
    let pairing = app.pair_start("Integration test").unwrap();
    assert!(pairing.verify_url.ends_with(&format!("/pair?code={}", pairing.user_code)));
    assert_eq!(app.pair_poll(&pairing.device_code).unwrap(), PollResult::Pending);
    let cookie = browser_login(&srv.base, "it@example.com");
    assert_eq!(browser(&srv.base, &cookie, "POST", "/api/devices/pair/approve", serde_json::json!({ "code": pairing.user_code, "approve": true })), 200);
    let PollResult::Approved { token, user } = app.pair_poll(&pairing.device_code).unwrap() else { panic!("not approved") };
    assert_eq!(user.email, "it@example.com");
    let api = app.with_token(token);
    assert_eq!(api.me().unwrap().email, "it@example.com");

    let mut settings = serde_json::json!({ "asr": "mock", "voiceprint": "none", "llm": "mock", "liveCards": false, "postMeetingAnalysis": false });
    if local_asr {
        assert_eq!(browser(&srv.base, &cookie, "PUT", "/api/settings/providers/local", serde_json::json!({ "values": { "url": "http://127.0.0.1:8000" } })), 200);
        settings["asr"] = "local".into();
    }
    assert_eq!(browser(&srv.base, &cookie, "PATCH", "/api/settings/workspace", settings), 200);

    // a meeting, streamed from the recording in real time
    let new = mera_client::dto::NewMeeting { title: Some("Desktop integration".into()), objective: "Desktop integration".into(), language: "auto".into(), translate_to: Some("en".into()), capture_source: "mic".into(), ..Default::default() };
    let meeting = api.create_meeting(&new).unwrap();
    // what the meeting was set up with comes back
    assert_eq!((meeting.translate_to.as_deref(), meeting.capture_source.as_str()), (Some("en"), "mic"));
    assert!(meeting.agent_id.is_some(), "the default agent");
    let pcm = read_wav(&repo().join("packages/shared/fixtures/audio/intro-zh.wav"));
    let (ftx, frx) = channel();
    let live = LiveSession::start(api.clone(), &meeting.id, frx, Options::default());
    let mut ready = false;
    let mut finals: Vec<(f64, String)> = Vec::new();
    let mut pump = |live: &LiveSession, until: Instant| {
        while let Ok(e) = live.events.recv_timeout(until.saturating_duration_since(Instant::now()).max(Duration::from_millis(1))) {
            match e {
                Event::Message(ServerMessage::Ready { .. }) => ready = true,
                Event::Message(ServerMessage::Segment { segment }) if segment.is_final => finals.push((segment.start_ms, segment.text)),
                Event::Closed { error } => {
                    assert_eq!(error, None, "session ended with an error");
                    return true;
                }
                _ => {}
            }
            if Instant::now() >= until {
                break;
            }
        }
        false
    };
    for chunk in pcm.chunks(1600).chain(std::iter::repeat_n(&[0i16; 1600][..], 15)) {
        ftx.send(chunk.to_vec()).unwrap();
        pump(&live, Instant::now() + Duration::from_millis(100));
    }
    live.send(mera_client::SessionCommand::Stop);
    let deadline = Instant::now() + Duration::from_secs(60);
    while !pump(&live, deadline) {
        assert!(Instant::now() < deadline, "no end from the server");
    }

    assert!(ready);
    assert!(!finals.is_empty(), "transcript lines came back");
    assert!(finals.windows(2).all(|w| w[0].0 <= w[1].0), "lines in time order");
    if local_asr {
        let text: String = finals.iter().map(|(_, t)| t.as_str()).collect();
        for word in ["陳志明", "前端", "星期三"] {
            assert!(text.contains(word), "heard {word:?} in {text:?} (spoken: {SPOKEN})");
        }
    }
    let saved = api.meetings().unwrap().into_iter().find(|m| m.id == meeting.id).unwrap();
    assert_eq!(saved.status, "ended");
    assert!((saved.duration_ms - 10_300.0).abs() < 300.0, "the whole recording arrived: {} ms", saved.duration_ms);
}
