//! End to end, without the window: the app's Controller signs in by pairing with a Mera server
//! spawned for this test (own port, temp data dir), records the fixture through the real capture
//! path (MERA_CAPTURE_FILE's file source → mixer → LiveSession), shows captions, and stops; the
//! server then has the meeting ended. Mock ASR (no GPU). Naming a voice goes through the server too. Skipped without `node_modules/.bin/tsx`.
use crate::controller::{Controller, RecPhase, Route, Screen};
use crate::report::{Dialog, Tab};
use mera_capture::Capture;
use std::io::{BufRead, BufReader};
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

fn repo() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..").canonicalize().unwrap()
}

// the data dir is held only to be removed when the server goes
struct Server(Child, String, #[allow(dead_code)] tempfile::TempDir);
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
    login_as(base, "e2e@example.com")
}
fn login_as(base: &str, email: &str) -> String {
    let start: serde_json::Value = agent().post(format!("{base}/api/auth/email/start")).send_json(serde_json::json!({ "email": email })).unwrap().body_mut().read_json().unwrap();
    let res = agent().post(format!("{base}/api/auth/email/verify")).send_json(serde_json::json!({ "email": email, "code": start["devCode"] })).unwrap();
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

/// Signed in to `base` by pairing, with mock AI and speech; the browser's cookie.
fn signed_in(c: &mut Controller, base: &str) -> String {
    c.sign_in(base);
    until(c, 20, "the pairing code", |c| matches!(c.screen, Screen::Pairing { .. }));
    let Screen::Pairing { user_code, .. } = c.screen.clone() else { unreachable!() };
    let cookie = browser_login(base);
    assert_eq!(browser(base, &cookie, "PATCH", "/api/settings/workspace", serde_json::json!({ "asr": "mock", "voiceprint": "none", "llm": "mock", "liveCards": false, "postMeetingAnalysis": false })), 200);
    assert_eq!(browser(base, &cookie, "POST", "/api/devices/pair/approve", serde_json::json!({ "code": user_code, "approve": true })), 200);
    until(c, 20, "sign-in", |c| c.screen == Screen::Meetings);
    cookie
}

fn get_json(base: &str, cookie: &str, path: &str) -> serde_json::Value {
    let req = ureq::http::Request::builder().uri(format!("{base}{path}")).header("cookie", cookie).body(()).unwrap();
    agent().run(req).unwrap().body_mut().read_json().unwrap()
}

#[test]
fn opens_a_meetings_report_writes_it_exports_and_shares_it() {
    mera_client::api::install_crypto();
    unsafe { std::env::set_var("MERA_NO_BROWSER", "1") };
    let Some(srv) = spawn_server() else { return };
    let base = srv.1.clone();
    let cfg_dir = tempfile::tempdir().unwrap();
    let downloads = tempfile::tempdir().unwrap();
    unsafe { std::env::set_var("MERA_DOWNLOAD_DIR", downloads.path()) };
    let mut c = Controller::new(cfg_dir.path().join("desktop.json"));
    c.capture = fixture;
    let cookie = signed_in(&mut c, &base);

    // a short meeting with a transcript
    c.record_new("週會");
    until(&mut c, 20, "the recording", |c| c.recording.is_some());
    until(&mut c, 40, "a final line", |c| c.captions(5).iter().any(|l| l.is_final));
    let id = c.meetings[0].id.clone();
    c.stop_recording();
    until(&mut c, 40, "the end", |c| c.recording.is_none());

    // open it: no summary yet, so the transcript shows
    c.go(Route::Meeting(id.clone()));
    until(&mut c, 20, "the report page", |c| c.report.as_ref().is_some_and(|p| p.report.is_some()));
    {
        let p = c.report.as_ref().unwrap();
        assert!(!p.transcript.segments.is_empty());
        assert!(p.can_edit());
        if p.report.as_ref().unwrap().summary.is_none() {
            assert_eq!(p.tab, Tab::Transcript);
        }
    }

    // write the report; the page looks again until it is ready, then shows the summary
    c.generate("");
    until(&mut c, 60, "the written report", |c| c.report.as_ref().is_some_and(|p| p.report.as_ref().is_some_and(|r| r.status == "ready" && r.summary.is_some())));
    assert_eq!(c.report.as_ref().unwrap().tab, Tab::Summary);

    // a receipt opens the transcript at the cited line
    let cited = {
        let s = c.report.as_ref().unwrap().report.as_ref().unwrap().summary.clone().unwrap();
        s.sections.iter().flat_map(|x| x.points.iter()).map(|p| p.segment_ids.clone()).chain(s.decisions.iter().map(|d| d.segment_ids.clone())).find(|ids| !ids.is_empty())
    };
    let ids = cited.expect("the mock report cites lines");
    {
        c.show_source(&ids);
        let p = c.report.as_ref().unwrap();
        assert_eq!(p.tab, Tab::Transcript);
        assert!(p.scroll_to.is_some());
        assert_eq!(p.highlight, ids);
    }

    // a follow-up ticked here is ticked on the server
    let followup = c.report.as_ref().unwrap().report.as_ref().unwrap().followups.first().map(|f| f.id.clone());
    // (the mock AI only lists follow-ups for lines that commit to something; this short fixture may have none)
    if let Some(f) = followup {
        c.toggle_followup(&f);
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            c.tick();
            let r = get_json(&base, &cookie, &format!("/api/meetings/{id}/report"));
            if r["followups"].as_array().unwrap().iter().any(|x| x["id"] == f.as_str() && x["done"] == true) {
                break;
            }
            assert!(Instant::now() < deadline, "the follow-up was not saved");
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    // the summary on the clipboard, and a Markdown file in Downloads
    c.copy_summary();
    until(&mut c, 10, "the clipboard", |c| c.clipboard.is_some());
    let title = c.report.as_ref().unwrap().title();
    assert!(c.clipboard.take().unwrap().contains(&title), "the copied summary has the title");
    c.dialog(Some(Dialog::Download));
    c.toggle_export_section("transcript");
    c.export("md");
    until(&mut c, 10, "the saved file", |c| c.notice.as_deref().is_some_and(|n| n.contains(".md")));
    let files: Vec<_> = std::fs::read_dir(downloads.path()).unwrap().map(|e| e.unwrap().path()).collect();
    assert_eq!(files.len(), 1);
    let md = std::fs::read_to_string(&files[0]).unwrap();
    assert!(md.contains(&title));
    assert!(c.report.as_ref().unwrap().dialog.is_none(), "the dialog closes once saved");

    // share: a working link on the clipboard, which stops working once revoked
    c.dialog(Some(Dialog::Share));
    until(&mut c, 10, "the share list", |c| c.report.as_ref().unwrap().shares.is_some());
    c.create_share();
    until(&mut c, 10, "the link", |c| c.clipboard.is_some());
    let url = c.clipboard.take().unwrap();
    let token = url.rsplit('/').next().unwrap().to_owned();
    let open = |t: &str| agent().get(format!("{base}/api/public/shares/{t}")).call().unwrap().status().as_u16();
    assert_eq!(open(&token), 200);
    let share_id = c.report.as_ref().unwrap().shares.as_ref().unwrap()[0].id.clone();
    c.revoke_share(&share_id);
    until(&mut c, 10, "the revoke", |c| c.report.as_ref().unwrap().shares.as_ref().unwrap()[0].revoked_at.is_some());
    assert_ne!(open(&token), 200);

    // write it again with a focus: a second version to go back to
    c.generate("價格");
    until(&mut c, 60, "version 2", |c| c.report.as_ref().is_some_and(|p| p.report.as_ref().is_some_and(|r| r.status == "ready" && r.versions.len() == 2)));
    let first = c.report.as_ref().unwrap().report.as_ref().unwrap().versions.iter().find(|v| v.version == 1).unwrap().id.clone();
    c.restore_version(&first);
    until(&mut c, 10, "version 1 again", |c| c.report.as_ref().unwrap().report.as_ref().unwrap().version.as_ref().is_some_and(|v| v.id == first));

    // delete: gone from the server and the list
    c.delete_meeting();
    until(&mut c, 10, "the list without it", |c| c.route == Route::Meetings && c.report.is_none() && !c.meetings.iter().any(|m| m.id == id));
    let req = ureq::http::Request::builder().uri(format!("{base}/api/meetings/{id}")).header("cookie", &cookie).body(()).unwrap();
    assert_eq!(agent().run(req).unwrap().status().as_u16(), 404);
}

/// The demo server (apps/desktop/scripts/demo-server.ts): finished meetings with three voices (mine
/// enrolled, two unknown), the post-meeting analysis done, and a desktop signed in to it.
struct Demo {
    child: Child,
    info: serde_json::Value,
    cfg: PathBuf,
    _dir: tempfile::TempDir,
}
impl Drop for Demo {
    fn drop(&mut self) {
        // SIGTERM: the script removes its data
        let _ = Command::new("kill").arg("-TERM").arg(self.child.id().to_string()).status();
        let _ = self.child.wait();
    }
}

fn spawn_demo() -> Option<Demo> {
    let tsx = repo().join("node_modules/.bin/tsx");
    if !tsx.exists() {
        eprintln!("skipping: {} not found (npm install)", tsx.display());
        return None;
    }
    let dir = tempfile::tempdir().unwrap();
    let cfg = dir.path().join("desktop.json");
    let mut child = Command::new("node")
        .arg("--import")
        .arg(format!("file://{}", tsx.parent().unwrap().join("../tsx/dist/loader.mjs").display()))
        .arg("apps/desktop/scripts/demo-server.ts")
        .arg(&cfg)
        .current_dir(repo())
        .env("LOG_LEVEL", "warn")
        .env("AI_GATEWAY_API_KEY", "")
        .env("ANTHROPIC_API_KEY", "")
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let err = child.stderr.take().unwrap();
    std::thread::spawn(move || BufReader::new(err).lines().map_while(Result::ok).for_each(|l| eprintln!("[demo] {l}")));
    let mut out = BufReader::new(child.stdout.take().unwrap());
    let mut line = String::new();
    out.read_line(&mut line).unwrap();
    let info: serde_json::Value = serde_json::from_str(line.trim()).unwrap_or_else(|e| panic!("demo server said {line:?}: {e}"));
    Some(Demo { child, info, cfg, _dir: dir })
}

#[test]
fn cleans_up_speakers_after_a_meeting() {
    use crate::speakers::{SpeakerDialog, Target, info};
    mera_client::api::install_crypto();
    let Some(demo) = spawn_demo() else { return };
    // a "player" that finishes at once, so the clip path runs without a sound card
    unsafe { std::env::set_var("MERA_PLAYER", "/bin/true") };
    let id = demo.info["meetings"]["client"].as_str().unwrap().to_owned();
    let mut c = Controller::new(demo.cfg.clone());
    assert_eq!(c.screen, Screen::Meetings, "signed in from the saved config");
    c.go(Route::Meeting(id.clone()));
    let speakers = |c: &Controller| c.report.as_ref().unwrap().speakers.analysis.as_ref().map(|a| a.speakers.len()).unwrap_or(0);
    until(&mut c, 20, "the analysis", |c| speakers(c) == 3 && !c.report.as_ref().unwrap().transcript.segments.is_empty());
    fn page(c: &Controller) -> &crate::report::ReportPage {
        c.report.as_ref().unwrap()
    }
    let labels: Vec<String> = page(&c).speakers.analysis.as_ref().unwrap().speakers.iter().map(|s| s.speaker_label.clone()).collect();
    let me = labels.iter().find(|l| info(l, &page(&c).transcript).is_self).expect("my voice is recognised").clone();
    let unknown: Vec<String> = labels.iter().filter(|l| **l != me).cloned().collect();
    assert_eq!(unknown.len(), 2);
    assert!(unknown.iter().all(|l| info(l, &page(&c).transcript).name.starts_with("未知")), "the others are unknown");
    let (b, cc) = (unknown[0].clone(), unknown[1].clone());

    // a clip plays (fetched from the server, handed to the player) and stops by itself
    assert!(!page(&c).speakers.speaker(&b).unwrap().clips.is_empty());
    c.play_clip(&b, 0);
    assert!(page(&c).speakers.playing.is_some());
    until(&mut c, 10, "the clip to finish", |c| c.report.as_ref().unwrap().speakers.playing.is_none());
    assert_eq!(c.notice, None, "the clip played without an error");

    // saving someone's voice: nothing without their consent
    c.speaker_dialog(Some(SpeakerDialog::SaveVoice(b.clone())));
    assert_eq!(page(&c).speakers.target, Some(Target::New));
    c.save_voice("Bob");
    assert!(!page(&c).speakers.busy && page(&c).speakers.dialog.is_some(), "not sent without consent");
    c.toggle_consent();
    c.save_voice("Bob");
    until(&mut c, 15, "Bob", |c| c.report.as_ref().unwrap().speakers.dialog.is_none() && info(&b, &c.report.as_ref().unwrap().transcript).name == "Bob");
    assert_eq!(c.notice.as_deref(), Some(crate::i18n::t("speakerPanel.saved").as_str()));
    let api = mera_client::Api::new(demo.info["base"].as_str().unwrap(), mera_client::config::Config::load(&demo.cfg).token).unwrap();
    let lib = api.voice_library().unwrap();
    let bob = lib.iter().find(|e| e.kind == "contact" && e.name == "Bob").expect("Bob is in the library");
    assert_eq!(bob.voiceprints.len(), 1);
    assert_eq!(bob.voiceprints[0].meeting_id.as_deref(), Some(id.as_str()));

    // the other one, by name, with a role; the dialog offers the library's contacts
    c.speaker_dialog(Some(SpeakerDialog::Rename(cc.clone())));
    until(&mut c, 10, "the people", |c| !c.report.as_ref().unwrap().speakers.contacts.is_empty());
    assert!(page(&c).speakers.contacts.iter().any(|(_, n)| n == "Bob"));
    c.rename_speaker("Carol", "客戶");
    until(&mut c, 15, "Carol", |c| info(&cc, &c.report.as_ref().unwrap().transcript).name == "Carol");
    assert_eq!(info(&cc, &page(&c).transcript).role.as_deref(), Some("客戶"));

    // Carol was Bob all along: two speakers left, all of Carol's lines are Bob's
    c.speaker_dialog(Some(SpeakerDialog::Merge(cc.clone())));
    c.merge_into(&b);
    c.merge_speakers();
    until(&mut c, 15, "the merge", |c| speakers(c) == 2 && c.report.as_ref().unwrap().transcript.segments.iter().all(|s| s.speaker_label.as_deref() != Some(cc.as_str())));
    let t = &page(&c).transcript;
    assert!(t.segments.iter().filter(|s| s.speaker_label.as_deref() == Some(b.as_str())).count() >= 2);

    // delete the recording: the meeting says so, and clips are gone
    c.speaker_dialog(Some(SpeakerDialog::DeleteAudio));
    c.delete_audio();
    until(&mut c, 10, "the recording gone", |c| c.report.as_ref().unwrap().meeting.as_ref().is_some_and(|m| m.audio.state == "deleted"));
    assert!(matches!(api.clip(&id, 0.0, 1000.0), Err(mera_client::ApiError::Http { status: 404, .. })));
}

#[test]
fn projects_group_meetings_files_and_a_roll_up() {
    use crate::projects::ProjectDialog;
    mera_client::api::install_crypto();
    let Some(demo) = spawn_demo() else { return };
    let base = demo.info["base"].as_str().unwrap().to_owned();
    let api = mera_client::Api::new(&base, mera_client::config::Config::load(&demo.cfg).token).unwrap();
    let client = demo.info["meetings"]["client"].as_str().unwrap().to_owned();
    let mut c = Controller::new(demo.cfg.clone());

    // the list has the demo's project; a new one opens once made
    c.go(Route::Projects);
    until(&mut c, 10, "the projects", |c| c.projects.list.as_ref().is_some_and(|l| l.len() == 1) && c.role.is_some());
    assert_eq!(c.role.as_deref(), Some("owner"));
    c.project_dialog(Some(ProjectDialog::New));
    assert_eq!(c.projects.fill, Some(Default::default()), "the form starts empty");
    c.create_project("  ", "");
    assert!(!c.projects.busy, "not without a name");
    c.create_project("客戶 A", "拿下年約");
    until(&mut c, 10, "the new project", |c| matches!(&c.route, Route::Project(_)) && c.project.as_ref().is_some_and(|p| p.detail.is_some()));
    let pid = c.project.as_ref().unwrap().id.clone();
    assert_eq!(c.project.as_ref().unwrap().project().unwrap().name, "客戶 A");

    // reference files: Markdown and PDF are read here, their text goes up; others are refused by name
    let dir = tempfile::tempdir().unwrap();
    let md = dir.path().join("報價.md");
    std::fs::write(&md, "# 報價\n每席 NT$300").unwrap();
    let pptx = dir.path().join("deck.pptx");
    std::fs::write(&pptx, b"x").unwrap();
    c.add_files(vec![md, pptx]);
    until(&mut c, 10, "the file", |c| c.project.as_ref().unwrap().detail.as_ref().unwrap().files.len() == 1);
    assert!(c.notice.as_deref().is_some_and(|n| n.contains("deck.pptx")), "says which file was not added: {:?}", c.notice);
    let f = &c.project.as_ref().unwrap().detail.as_ref().unwrap().files[0];
    assert_eq!((f.name.as_str(), f.mime.as_str()), ("報價.md", "text/markdown"));
    let fid = f.id.clone();
    c.remove_file(&fid);
    until(&mut c, 10, "no file", |c| c.project.as_ref().unwrap().detail.as_ref().unwrap().files.is_empty());

    // move the client meeting here: only meetings elsewhere are offered
    c.project_dialog(Some(ProjectDialog::Move));
    until(&mut c, 10, "the meetings to move", |c| c.project.as_ref().unwrap().movable.is_some());
    assert!(c.project.as_ref().unwrap().movable.as_ref().unwrap().iter().any(|m| m.id == client));
    c.toggle_move_pick(&client);
    c.move_here();
    until(&mut c, 10, "the move", |c| c.project.as_ref().unwrap().detail.as_ref().unwrap().meetings.iter().any(|m| m.id == client));
    assert!(c.project.as_ref().unwrap().dialog.is_none());
    assert_eq!(api.meeting(&client).unwrap().project_id.as_deref(), Some(pid.as_str()));

    // the roll-up of its meetings
    c.summarize_project();
    until(&mut c, 30, "the summary", |c| c.project.as_ref().unwrap().project().unwrap().summary.is_some());
    assert!(!c.project.as_ref().unwrap().summarizing);

    // edit, then delete: the meeting stays, in no project
    c.project_dialog(Some(ProjectDialog::Edit));
    assert_eq!(c.project.as_ref().unwrap().fill, Some(("客戶 A".into(), "拿下年約".into())));
    c.update_project("客戶 A（續約）", "續約");
    until(&mut c, 10, "the rename", |c| c.project.as_ref().unwrap().project().unwrap().name == "客戶 A（續約）");
    c.project_dialog(Some(ProjectDialog::Delete));
    c.delete_project();
    until(&mut c, 10, "back on the list", |c| c.route == Route::Projects && c.projects.list.as_ref().is_some_and(|l| l.iter().all(|p| p.id != pid)));
    assert_eq!(api.meeting(&client).unwrap().project_id, None, "the meeting stays, in no project");
}

/// 20 s of something loud enough to count as speech, as a microphone that then goes quiet.
fn reading_aloud() -> Result<mera_capture::Capture, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    for f in 0..200 {
        let frame: Vec<i16> = (0..1600).map(|i| (((f * 1600 + i) as f32 * 0.07).sin() * 6000.) as i16).collect();
        tx.send(frame).unwrap();
    }
    Ok(mera_capture::Capture::from_frames(rx))
}

#[test]
fn records_a_voiceprint_and_looks_after_the_library() {
    use crate::voice::{Mic, RecognitionDialog, Step};
    mera_client::api::install_crypto();
    let Some(demo) = spawn_demo() else { return };
    let api = mera_client::Api::new(demo.info["base"].as_str().unwrap(), mera_client::config::Config::load(&demo.cfg).token).unwrap();
    // someone saved to the library from the client meeting
    let client = demo.info["meetings"]["client"].as_str().unwrap().to_owned();
    let deadline = Instant::now() + Duration::from_secs(20);
    let analysis = loop {
        let a = api.speaker_analysis(&client).unwrap();
        if a.speakers.len() == 3 {
            break a;
        }
        assert!(Instant::now() < deadline, "the demo's speaker analysis");
        std::thread::sleep(Duration::from_millis(200));
    };
    let transcript = api.transcript(&client).unwrap();
    let other = analysis.speakers.iter().map(|s| s.speaker_label.clone()).find(|l| !crate::speakers::info(l, &transcript).is_self).unwrap();
    api.save_voiceprint(&client, &other, &mera_client::dto::VoiceTarget::NewContact("Bob".into()), true).unwrap();

    let mut c = Controller::new(demo.cfg.clone());
    c.microphone = reading_aloud;

    // the demo has your Chinese voiceprint and one contact, saved from a meeting
    c.go(Route::Settings("recognition".into()));
    until(&mut c, 10, "recognition", |c| c.recognition.voiceprints.is_some() && c.recognition.library.is_some() && c.recognition.analysis.is_some());
    assert_eq!(c.recognition.voiceprints.as_ref().unwrap().voiceprints.iter().map(|v| v.language.as_str()).collect::<Vec<_>>(), ["zh-TW"]);
    assert!(c.recognition.can_add());

    // add an English one: no passage before a language is picked
    c.start_enroll(None, None);
    until(&mut c, 10, "the passages", |c| c.enroll.as_ref().unwrap().all_passages.is_some());
    c.enroll_agree();
    assert_eq!(c.enroll.as_ref().unwrap().step, Step::Language);
    c.enroll_language("en");
    c.enroll_agree();
    for i in 0..3 {
        assert_eq!(c.enroll.as_ref().unwrap().step, Step::Passage(i));
        assert!(c.enroll.as_ref().unwrap().passages[i].is_ascii(), "the English passages");
        c.enroll_mic();
        assert_eq!(c.enroll.as_ref().unwrap().mic, Mic::Recording);
        // the server's guide lights the passage as it hears it; once through, it moves on by itself
        until(&mut c, 20, "the passage read through", |c| c.enroll.as_ref().unwrap().step != Step::Passage(i));
    }
    let e = c.enroll.as_ref().unwrap();
    assert_eq!(e.step, Step::Build);
    assert!(e.takes.iter().flatten().all(|t| t.voiced() >= crate::voice::MIN_SECONDS));
    c.build_voiceprint();
    until(&mut c, 20, "the voiceprint", |c| c.enroll.as_ref().unwrap().step == Step::Done);
    assert!(c.enroll.as_ref().unwrap().takes.iter().all(|t| t.is_none()), "the recordings are let go");
    c.leave_enroll();
    assert!(c.enroll.is_none());
    until(&mut c, 10, "two voiceprints", |c| c.recognition.voiceprints.as_ref().is_some_and(|v| v.voiceprints.len() == 2));
    let en = c.recognition.voiceprints.as_ref().unwrap().voiceprints.iter().find(|v| v.language == "en").unwrap().clone();
    assert!(en.sample_seconds >= 6.0);

    // delete it again
    c.recognition_dialog(Some(RecognitionDialog::DeleteVoiceprint(en.id.clone())));
    c.confirm_recognition("");
    until(&mut c, 10, "one voiceprint", |c| c.recognition.voiceprints.as_ref().is_some_and(|v| v.voiceprints.len() == 1));
    assert_eq!(api.voiceprints().unwrap().voiceprints.len(), 1);

    // the library: rename the contact (not to nothing), then delete them
    let bob = c.recognition.contacts()[0].id.clone();
    c.recognition_dialog(Some(RecognitionDialog::RenameContact(bob.clone())));
    assert_eq!(c.recognition.fill.as_deref(), Some("Bob"));
    c.confirm_recognition("  ");
    assert!(!c.recognition.busy, "not to an empty name");
    c.confirm_recognition("Bobby Chen");
    until(&mut c, 10, "the new name", |c| c.recognition.contacts().first().is_some_and(|b| b.name == "Bobby Chen"));
    c.recognition_dialog(Some(RecognitionDialog::DeleteContact(bob)));
    c.confirm_recognition("");
    until(&mut c, 10, "no contacts", |c| c.recognition.dialog.is_none() && c.recognition.contacts().is_empty());
    assert!(api.voice_library().unwrap().iter().all(|e| e.kind != "contact"));

    // the analysis settings go to the workspace
    let on = c.recognition.analysis.as_ref().unwrap().post_meeting_analysis;
    c.set_analysis(Some(!on), Some("7d"));
    until(&mut c, 10, "the settings saved", |_| api.analysis_settings().is_ok_and(|s| s.post_meeting_analysis != on && s.audio_retention == "7d"));
}

/// Settings against the demo server: profile, meetings, vocabulary, team, agents, providers (a key
/// stored and never shown back), MCP tokens, sessions and, last, deleting the account.
#[test]
fn settings_change_what_the_server_keeps() {
    use crate::settings::SettingsDialog;
    mera_client::api::install_crypto();
    let Some(demo) = spawn_demo() else { return };
    let api = mera_client::Api::new(demo.info["base"].as_str().unwrap(), mera_client::config::Config::load(&demo.cfg).token).unwrap();
    let mut c = Controller::new(demo.cfg.clone());

    // profile: a bad username is refused here; a good one is kept
    c.go(Route::Settings("profile".into()));
    until(&mut c, 10, "the account", |c| c.settings.account.is_some());
    assert!(c.settings.fill.iter().any(|(f, _)| *f == "profile_name"), "the form is filled from the account");
    let before = api.account().unwrap().user;
    c.save_profile("Yuan Kai", "No Spaces!", "PM");
    assert_eq!(api.account().unwrap().user.username, before.username);
    c.save_profile("Yuan Kai", "Yuankai_2", "PM");
    until(&mut c, 10, "the profile", |c| c.settings.account.as_ref().is_some_and(|a| a.user.name == "Yuan Kai"));
    let me = api.account().unwrap().user;
    assert_eq!((me.username.as_str(), me.job_title.as_str()), ("yuankai_2", "PM"));
    assert_eq!(c.user_name.as_deref(), Some("Yuan Kai"), "the sidebar follows");

    // a profile picture: made small and square before it is sent
    let pics = tempfile::tempdir().unwrap();
    let pic = pics.path().join("me.png");
    image::RgbImage::from_pixel(600, 300, image::Rgb([200, 40, 40])).save(&pic).unwrap();
    c.set_avatar(pic);
    until(&mut c, 10, "the picture", |c| c.settings.account.as_ref().is_some_and(|a| a.user.avatar_url.is_some()));
    let (_, bytes) = crate::avatar::decode(api.account().unwrap().user.avatar_url.as_deref().unwrap()).unwrap();
    let back = image::load_from_memory(&bytes).unwrap();
    assert_eq!((back.width(), back.height()), (256, 256));

    // meetings: record the microphone alone from now on
    assert!(!c.mic_only());
    c.go(Route::Settings("meetings".into()));
    c.set_pref("defaultCapture", "mic".into());
    until(&mut c, 10, "microphone only", |c| c.mic_only());
    assert_eq!(api.account().unwrap().user.prefs.default_capture, "mic");

    // vocabulary: several terms at once, then one taken away
    c.go(Route::Settings("recognition".into()));
    until(&mut c, 10, "the vocabulary", |c| c.settings.vocabulary.is_some());
    let had = c.settings.vocabulary.as_ref().unwrap().len();
    c.add_terms("Mera, GPUI\nBYOK、Mera");
    until(&mut c, 10, "three terms", |c| c.settings.vocabulary.as_ref().is_some_and(|v| v.len() == had + 3));
    let gpui = c.settings.vocabulary.as_ref().unwrap().iter().find(|v| v.term == "GPUI").unwrap().id.clone();
    c.delete_term(&gpui);
    until(&mut c, 10, "two terms", |c| c.settings.vocabulary.as_ref().is_some_and(|v| v.len() == had + 2));
    assert!(api.vocabulary().unwrap().iter().all(|v| v.term != "GPUI"));

    // team: invite a viewer, then take it back
    c.go(Route::Settings("team".into()));
    until(&mut c, 10, "the team", |c| c.settings.members.is_some() && c.settings.invites.is_some());
    c.set_invite_role("viewer");
    c.invite("not-an-email");
    c.invite("bob@example.com");
    until(&mut c, 10, "the invite", |c| c.settings.invites.as_ref().is_some_and(|i| i.len() == 1));
    let inv = c.settings.invites.as_ref().unwrap()[0].clone();
    assert_eq!((inv.email.as_str(), inv.role.as_str()), ("bob@example.com", "viewer"));
    c.delete_invite(&inv.id);
    until(&mut c, 10, "no invites", |c| c.settings.invites.as_ref().is_some_and(|i| i.is_empty()));

    // agents: one of your own, made the default, then deleted
    c.go(Route::Settings("agents".into()));
    until(&mut c, 10, "the agents", |c| c.settings.agents.is_some());
    let builtin = c.settings.agents.as_ref().unwrap().len();
    c.edit_agent(None);
    assert_eq!(c.settings.dialog, Some(SettingsDialog::Agent));
    c.save_agent("Coach", "");
    assert_eq!(c.settings.dialog, Some(SettingsDialog::Agent), "not without instructions and cards");
    c.set_agent_prompt("  Keep the sales call on track.\nAsk about budget.  ".into());
    c.toggle_agent_card("risk");
    c.save_agent("Coach", "For sales calls");
    until(&mut c, 10, "the agent", |c| c.settings.agents.as_ref().is_some_and(|a| a.len() == builtin + 1));
    assert!(c.settings.dialog.is_none());
    let coach = c.settings.agents.as_ref().unwrap().iter().find(|a| a.name == "Coach").unwrap().clone();
    assert_eq!(coach.system_prompt, "Keep the sales call on track.\nAsk about budget.");
    assert!(coach.card_types.iter().any(|k| k == "risk"));
    c.make_default_agent(&coach.id);
    until(&mut c, 10, "the default", |c| c.settings.account.as_ref().is_some_and(|a| a.user.default_agent_id.as_deref() == Some(coach.id.as_str())));
    c.settings_dialog(Some(SettingsDialog::DeleteAgent(coach.id.clone())));
    c.delete_agent(&coach.id);
    until(&mut c, 10, "the agent gone", |c| c.settings.agents.as_ref().is_some_and(|a| a.len() == builtin));

    // providers: a key goes in and comes back only masked; the choice and the threshold are kept
    c.go(Route::Settings("providers".into()));
    until(&mut c, 10, "the providers", |c| c.settings.providers.is_some());
    let deepgram = c.settings.provider("deepgram").unwrap().clone();
    let key_at = deepgram.fields.iter().position(|f| f.secret).unwrap();
    c.settings_dialog(Some(SettingsDialog::Provider("deepgram".into())));
    assert!(c.settings.secret_fields[key_at], "the key field hides what is typed");
    let mut typed = vec![String::new(); deepgram.fields.len()];
    typed[key_at] = "dg-0123456789-secret-abcd".into();
    c.save_provider(typed);
    until(&mut c, 10, "deepgram set up", |c| c.settings.provider("deepgram").is_some_and(|p| p.configured));
    let shown = serde_json::to_string(&api.providers().unwrap()).unwrap();
    assert!(!shown.contains("0123456789"), "the key never comes back");
    c.choose_provider("asr", "mock");
    c.step_threshold(true);
    until(&mut c, 10, "the workspace settings", |_| api.providers().is_ok_and(|p| p.settings.asr == "mock"));
    let threshold = c.settings.providers.as_ref().unwrap().settings.speaker_threshold;
    until(&mut c, 10, "the threshold", |_| api.providers().is_ok_and(|p| (p.settings.speaker_threshold - threshold).abs() < 1e-6));
    c.test_provider("mock");
    until(&mut c, 10, "the test", |c| c.settings.tests.contains_key("mock"));
    assert!(c.settings.tests["mock"].ok);

    // MCP: a token is shown once, then only its name
    c.go(Route::Settings("integrations".into()));
    until(&mut c, 10, "the tokens", |c| c.settings.tokens.is_some());
    c.create_token("CI");
    until(&mut c, 10, "the token", |c| c.settings.fresh_token.is_some() && c.settings.tokens.as_ref().is_some_and(|t| t.len() == 1));
    assert!(c.settings.fresh_token.as_ref().unwrap().token.as_ref().is_some_and(|t| t.len() > 20));
    assert!(c.settings.tokens.as_ref().unwrap()[0].token.is_none());
    c.copy(&c.mcp_url());
    assert!(c.clipboard.as_deref().unwrap().ends_with("/mcp"));
    let id = c.settings.tokens.as_ref().unwrap()[0].id.clone();
    c.revoke_token(&id);
    until(&mut c, 10, "no tokens", |c| c.settings.tokens.as_ref().is_some_and(|t| t.is_empty()));
    c.go(Route::Settings("profile".into()));
    assert!(c.settings.fresh_token.is_none(), "not shown again");

    // account: the other sign-in goes; this app stays
    let base = demo.info["base"].as_str().unwrap().to_owned();
    let start: serde_json::Value = agent().post(format!("{base}/api/auth/email/start")).send_json(serde_json::json!({ "email": me.email })).unwrap().body_mut().read_json().unwrap();
    let res = agent().post(format!("{base}/api/auth/email/verify")).send_json(serde_json::json!({ "email": me.email, "code": start["devCode"] })).unwrap();
    let other = res.headers().get("set-cookie").unwrap().to_str().unwrap().split(';').next().unwrap().to_owned();
    assert_eq!(agent().get(format!("{base}/api/me")).header("cookie", &other).call().unwrap().status(), 200);
    c.go(Route::Settings("account".into()));
    until(&mut c, 10, "the sessions", |c| c.settings.sessions.as_ref().is_some_and(|s| s.len() >= 2));
    c.revoke_other_sessions();
    until(&mut c, 10, "one session", |c| c.settings.sessions.as_ref().is_some_and(|s| s.len() == 1 && s[0].current));
    assert_eq!(agent().get(format!("{base}/api/me")).header("cookie", &other).call().unwrap().status(), 401, "the other sign-in is gone");

    // and the account itself: only with the email typed
    c.settings_dialog(Some(SettingsDialog::DeleteAccount));
    c.delete_account("someone@else.com");
    std::thread::sleep(Duration::from_millis(300));
    c.tick();
    assert!(api.account().is_ok());
    c.delete_account(&me.email);
    until(&mut c, 10, "signed out", |c| c.user_name.is_none());
    assert!(mera_client::config::Config::load(&demo.cfg).token.is_none(), "no token kept");
    assert!(api.account().is_err(), "the account is gone");
}

fn no_system_audio() -> Result<Capture, String> {
    Err("this meeting should record the microphone alone".into())
}
fn mic_fixture() -> Result<Capture, String> {
    fixture()
}

/// A meeting set up first: its goal, agent, translation, microphone only, a role and a background
/// file reach the server; it records at once, and the AI's cards arrive while it does.
#[test]
fn a_meeting_set_up_first_records_with_its_goal_and_shows_live_cards() {
    use crate::prep::Who;
    mera_client::api::install_crypto();
    let Some(demo) = spawn_demo() else { return };
    let api = mera_client::Api::new(demo.info["base"].as_str().unwrap(), mera_client::config::Config::load(&demo.cfg).token).unwrap();
    let mut c = Controller::new(demo.cfg.clone());
    c.capture = no_system_audio;
    c.microphone = mic_fixture;

    c.go(Route::Prepare(None));
    until(&mut c, 10, "the agents", |c| c.prep.as_ref().is_some_and(|p| p.agents.is_some()));
    let sales = c.prep.as_ref().unwrap().agents.as_ref().unwrap().iter().find(|a| a.key == "sales").unwrap().clone();
    // nothing happens without a goal
    c.start_prepared("  ", "", &[], &[]);
    assert!(!c.prep.as_ref().unwrap().starting);

    c.prep_agent(&sales.id);
    // the demo's speech is English: translated into Chinese as it goes
    c.prep_translate(Some("zh-TW"));
    c.prep_mic_only(true);
    c.prep_add_role();
    c.prep_role_who(0, Who::Name);
    let dir = tempfile::tempdir().unwrap();
    let notes = dir.path().join("pricing.md");
    std::fs::write(&notes, "# Pricing\nTrial: two weeks, then 30 seats.").unwrap();
    c.prep_add_files(vec![notes, dir.path().join("photo.gif")]);
    until(&mut c, 10, "the file read", |c| c.prep.as_ref().is_some_and(|p| !p.reading && p.files.len() == 1));
    assert!(c.notice.as_deref().is_some_and(|n| n.contains("photo.gif")), "a file it cannot read is said, not sent");

    c.start_prepared("Agree the two-week trial", "Acme trial", &["Customer".into()], &["Mr Lin".into()]);
    until(&mut c, 15, "recording", |c| c.recording.is_some());
    assert!(c.prep.is_none());
    assert_eq!(c.route, Route::Meetings);
    let id = c.recording.as_ref().unwrap().meeting_id.clone();
    let m: serde_json::Value = api.json("GET", &format!("api/meetings/{id}"), None).unwrap();
    assert_eq!(m["title"], "Acme trial");
    assert_eq!(m["objective"], "Agree the two-week trial");
    assert_eq!(m["agentId"], sales.id.as_str());
    assert_eq!(m["translateTo"], "zh-TW");
    assert_eq!(m["captureSource"], "mic");
    assert_eq!(m["speakerRoles"], serde_json::json!([{ "role": "Customer", "userId": null, "name": "Mr Lin" }]));
    assert_eq!(m["knowledgeFiles"][0]["name"], "pricing.md");

    // while it records: what it was set up with, and the agent's cards as they come
    until(&mut c, 10, "the agent's name", |c| c.live.agent.is_some());
    assert_eq!(c.live.translate_to.as_deref(), Some("zh-TW"));
    until(&mut c, 30, "a translated line", |c| c.captions(50).iter().any(|l| l.translation.is_some()));
    assert_eq!(c.live.objective, "Agree the two-week trial");
    until(&mut c, 40, "a live card", |c| !c.live.cards.is_empty());
    assert!(c.live.latest().is_some());
    c.dismiss_card();
    assert!(c.live.latest().is_none(), "put away on the caption window");
    assert!(!c.live.cards.is_empty(), "still on the main window");
    let stored = api.transcript(&id).unwrap().cards;
    assert!(stored.iter().any(|s| s.id == c.live.cards[0].id), "the server keeps the cards it sent");
    c.stop_recording();
    until(&mut c, 20, "stopped", |c| c.recording.is_none());
}

/// Friends with the demo's people (Ann a friend, Bob asking, Carol asked, Dan not yet), the
/// language switch kept on the account, and a new account's first run.
#[test]
fn friends_the_language_and_the_first_run() {
    mera_client::api::install_crypto();
    let Some(demo) = spawn_demo() else { return };
    let base = demo.info["base"].as_str().unwrap().to_owned();
    let api = mera_client::Api::new(&base, mera_client::config::Config::load(&demo.cfg).token).unwrap();
    let mut c = Controller::new(demo.cfg.clone());
    let status = |c: &Controller, u: &str| c.friends.list.as_ref().and_then(|l| l.iter().find(|f| f.username == u).map(|f| f.status.clone()));

    c.go(Route::Friends);
    until(&mut c, 10, "the friends", |c| c.friends.list.as_ref().is_some_and(|l| l.len() == 3));
    assert_eq!(c.friends.incoming(), 1, "Bob is asking");
    assert_eq!(c.friends.sorted()[0].username, "bob", "requests to me come first");
    let me = api.account().unwrap().user.username;
    assert_eq!(c.my_link().unwrap(), format!("{base}/add/{me}"));

    // add Dan from his link, pasted; Dan sees the request and accepts it
    c.add_friend(&format!("{base}/add/Dan"));
    until(&mut c, 10, "Dan asked", |c| status(c, "dan").as_deref() == Some("outgoing"));
    let dan = login_as(&base, "dan@example.com");
    let theirs = get_json(&base, &dan, "/api/friends");
    let mine = theirs.as_array().unwrap().iter().find(|f| f["username"] == me.as_str()).unwrap();
    assert_eq!(mine["status"], "incoming");
    assert_eq!(browser(&base, &dan, "POST", &format!("/api/friends/{}/accept", mine["userId"].as_str().unwrap()), serde_json::json!({})), 200);
    c.go(Route::Friends);
    until(&mut c, 10, "Dan a friend", |c| status(c, "dan").as_deref() == Some("accepted"));

    // accept Bob; decline nobody by accident: unfriending Ann is asked first
    let bob = c.friends.list.as_ref().unwrap().iter().find(|f| f.username == "bob").unwrap().user_id.clone();
    c.accept_friend(&bob);
    until(&mut c, 10, "Bob a friend", |c| status(c, "bob").as_deref() == Some("accepted"));
    let ann = c.friends.list.as_ref().unwrap().iter().find(|f| f.username == "ann").unwrap().user_id.clone();
    c.remove_friend(&ann, false);
    assert_eq!(c.friends.confirm_remove.as_deref(), Some(ann.as_str()), "asked first");
    assert!(api.friends().unwrap().iter().any(|f| f.username == "ann"), "nothing removed yet");
    c.remove_friend(&ann, true);
    until(&mut c, 10, "Ann gone", |c| status(c, "ann").is_none() && c.friends.list.is_some());
    // a username nobody has: told, nothing added
    let before = api.friends().unwrap().len();
    c.add_friend("nobody_here");
    until(&mut c, 10, "the refusal", |c| !c.friends.busy);
    assert!(c.notice.is_some());
    assert_eq!(api.friends().unwrap().len(), before);

    // the language: kept on the account (and in this app), then back
    c.switch_locale("en");
    until(&mut c, 10, "English kept", |_| api.account().unwrap().user.locale == "en");
    assert_eq!(mera_client::config::Config::load(&demo.cfg).locale.as_deref(), Some("en"));
    c.switch_locale("zh-TW");
    until(&mut c, 10, "Chinese kept", |_| api.account().unwrap().user.locale == "zh-TW");

    // a new account: the first run opens by itself, keeps the profile, and the voiceprint can wait
    let _ = api.patch_me(serde_json::json!({ "onboarded": false, "jobTitle": "" })).unwrap();
    let mut c = Controller::new(demo.cfg.clone());
    until(&mut c, 10, "the first run", |c| c.route == Route::Onboarding);
    c.onboarding_profile("   ", "");
    assert!(!c.onboarding.as_ref().unwrap().busy, "a name is needed");
    c.onboarding_referral("colleague");
    c.onboarding_profile("Yuan Kai", "");
    until(&mut c, 10, "the voiceprint step", |c| c.route == Route::Enroll);
    let u = api.account().unwrap().user;
    assert_eq!((u.name.as_str(), u.job_title.as_str(), u.onboarded), ("Yuan Kai", "", false));
    // leaving before the voiceprint is made goes back to the profile, not to settings
    c.leave_enroll();
    assert_eq!(c.route, Route::Onboarding);
    c.onboarding_profile("Yuan Kai", "PM");
    until(&mut c, 10, "the voiceprint step again", |c| c.route == Route::Enroll);
    c.finish_onboarding();
    until(&mut c, 10, "the meetings", |c| c.route == Route::Meetings && c.onboarding.is_none());
    assert!(api.account().unwrap().user.onboarded);
    // asked once: a restart goes straight to the meetings
    let mut c = Controller::new(demo.cfg.clone());
    until(&mut c, 10, "the account", |c| c.settings.account.is_some());
    assert_eq!(c.route, Route::Meetings);
}
