//! End to end, without the window: the app's Controller signs in by pairing with a Mera server
//! spawned for this test (own port, temp data dir), records the fixture through the real capture
//! path (MERA_CAPTURE_FILE's file source → mixer → LiveSession), shows captions, and stops; the
//! server then has the meeting ended. Mock ASR (no GPU). Naming a voice goes through the server too. Skipped without `node_modules/.bin/tsx`.
use crate::controller::{Controller, RecPhase, Screen};
use mera_capture::Capture;
use std::io::{BufRead, BufReader};
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..").canonicalize().unwrap()
}

struct Server(Child, String, tempfile::TempDir);
impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn spawn_server() -> Option<Server> {
    let tsx = repo().join("node_modules/.bin/tsx");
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
        .current_dir(repo())
        .env("PORT", port.to_string())
        .env("HOST", "127.0.0.1")
        .env("NODE_ENV", "test")
        .env("MERA_DATA_DIR", dir.path())
        .env("MERA_SECRET", "desktop-e2e-secret-desktop-e2e-secret")
        .env("MERA_PUBLIC_URL", &base)
        .env("MERA_DEV_LOGIN", "1")
        .env("LOG_LEVEL", "warn")
        .env("AI_GATEWAY_API_KEY", "")
        .env("ANTHROPIC_API_KEY", "")
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let err = child.stderr.take().unwrap();
    std::thread::spawn(move || BufReader::new(err).lines().map_while(Result::ok).for_each(|l| eprintln!("[server] {l}")));
    let api = mera_client::Api::new(&base, None).unwrap();
    let deadline = Instant::now() + Duration::from_secs(60);
    while api.health().is_err() {
        assert!(Instant::now() < deadline, "server did not come up");
        std::thread::sleep(Duration::from_millis(200));
    }
    Some(Server(child, base, dir))
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder().http_status_as_error(false).build().into()
}
/// A signed-in browser (dev email sign-in): its cookie.
fn browser_login(base: &str) -> String {
    let start: serde_json::Value = agent().post(format!("{base}/api/auth/email/start")).send_json(serde_json::json!({ "email": "e2e@example.com" })).unwrap().body_mut().read_json().unwrap();
    let res = agent().post(format!("{base}/api/auth/email/verify")).send_json(serde_json::json!({ "email": "e2e@example.com", "code": start["devCode"] })).unwrap();
    res.headers().get("set-cookie").unwrap().to_str().unwrap().split(';').next().unwrap().to_owned()
}
fn browser(base: &str, cookie: &str, method: &str, path: &str, body: serde_json::Value) -> u16 {
    let req = ureq::http::Request::builder().method(method).uri(format!("{base}{path}")).header("cookie", cookie).header("content-type", "application/json").body(body.to_string()).unwrap();
    agent().run(req).unwrap().status().as_u16()
}

fn fixture() -> Result<Capture, String> {
    Capture::from_file(concat!(env!("CARGO_MANIFEST_DIR"), "/../../packages/shared/fixtures/audio/intro-zh.wav"))
}

/// Tick the controller (as the UI loop does) until `done`.
fn until(c: &mut Controller, secs: u64, what: &str, done: impl Fn(&Controller) -> bool) {
    let deadline = Instant::now() + Duration::from_secs(secs);
    while !done(c) {
        assert!(Instant::now() < deadline, "timed out waiting for {what} (notice: {:?})", c.notice);
        c.tick();
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn signs_in_records_and_stops_against_a_real_server() {
    mera_client::api::install_crypto();
    unsafe { std::env::set_var("MERA_NO_BROWSER", "1") };
    let Some(srv) = spawn_server() else { return };
    let base = srv.1.clone();
    let cfg_dir = tempfile::tempdir().unwrap();
    let mut c = Controller::new(cfg_dir.path().join("desktop.json"));
    c.capture = fixture;

    // sign in: the app shows a code, the signed-in browser approves it
    c.sign_in(&base);
    until(&mut c, 20, "the pairing code", |c| matches!(c.screen, Screen::Pairing { .. }));
    let Screen::Pairing { user_code, verify_url } = c.screen.clone() else { unreachable!() };
    assert_eq!(verify_url, format!("{base}/pair?code={user_code}"));
    let cookie = browser_login(&base);
    assert_eq!(browser(&base, &cookie, "PATCH", "/api/settings/workspace", serde_json::json!({ "asr": "mock", "voiceprint": "none", "llm": "mock", "liveCards": false, "postMeetingAnalysis": false })), 200);
    assert_eq!(browser(&base, &cookie, "POST", "/api/devices/pair/approve", serde_json::json!({ "code": user_code, "approve": true })), 200);
    until(&mut c, 20, "sign-in", |c| c.screen == Screen::Meetings);
    assert_eq!(c.user_name.as_deref(), Some("e2e"));

    // record into a new meeting from the fixture; captions come back
    c.record_new("E2E");
    until(&mut c, 20, "the recording to start", |c| c.recording.is_some());
    assert_eq!(c.meetings.first().map(|m| m.title.as_str()), Some("E2E"));
    until(&mut c, 40, "live captions", |c| c.phase == RecPhase::Live && c.captions(5).iter().any(|l| l.is_final));
    assert!(c.elapsed_ms > 0.0);

    // the caption window is open while recording; closing it hides it until shown again
    assert!(c.overlay_wanted());
    c.hide_overlay();
    assert!(!c.overlay_wanted());
    c.show_overlay();
    assert!(c.overlay_wanted());

    // name a voice nobody has named: its lines show the name, the other voices keep their numbers
    until(&mut c, 40, "an unnamed voice", |c| !c.unknown_voices().is_empty());
    let before = c.unknown_voices();
    let (label, _) = before[0].clone();
    c.start_naming(&label);
    assert!(c.want_focus, "naming from the caption window brings the main window forward");
    c.name_speaker("林思妤");
    until(&mut c, 20, "the name", |c| c.naming.is_none() && c.captions(50).iter().any(|l| l.label == label && l.name == "林思妤" && !l.unknown));
    let after = c.unknown_voices();
    assert!(after.iter().all(|(l, _)| *l != label));
    for (l, n) in &after {
        assert_eq!(before.iter().find(|(b, _)| b == l).map(|(_, n)| n), Some(n), "{l} kept its number");
    }

    // pause, resume, stop
    c.pause();
    until(&mut c, 10, "paused", |c| c.phase == RecPhase::Paused);
    c.resume();
    until(&mut c, 10, "live again", |c| c.phase == RecPhase::Live);
    let id = c.meetings[0].id.clone();
    c.stop_recording();
    until(&mut c, 40, "the end of the recording", |c| c.recording.is_none());
    assert_eq!(c.phase, RecPhase::Idle);
    assert!(!c.overlay_wanted(), "the caption window closes with the recording");
    assert_eq!(c.notice, None);
    until(&mut c, 10, "the refreshed list", |c| c.meetings.iter().any(|m| m.id == id && m.status == "ended"));
}
