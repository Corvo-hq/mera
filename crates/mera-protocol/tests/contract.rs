//! Contract with the TypeScript server: every message recorded from a real meeting run must parse,
//! and what we send must be what the server's zod/TS types expect.
use mera_protocol::*;

const FIXTURE: &str = include_str!("../../../packages/shared/fixtures/realtime-server.jsonl");

#[test]
fn parses_every_message_the_server_sent_in_a_recorded_meeting() {
    let mut types = std::collections::BTreeSet::new();
    for (i, line) in FIXTURE.lines().filter(|l| !l.trim().is_empty()).enumerate() {
        ServerMessage::parse(line).unwrap_or_else(|e| panic!("line {}: {e}\n{line}", i + 1));
        let v: serde_json::Value = serde_json::from_str(line).unwrap();
        types.insert(v["type"].as_str().unwrap().to_owned());
    }
    // the recording covers what a live caption window depends on
    for t in ["ready", "phase", "elapsed", "segment", "speakers", "ended"] {
        assert!(types.contains(t), "fixture has no {t} message");
    }
}

#[test]
fn a_final_segment_carries_who_said_it() {
    let seg = FIXTURE
        .lines()
        .filter_map(|l| ServerMessage::parse(l).ok())
        .find_map(|m| match m {
            ServerMessage::Segment { segment } if segment.is_final => Some(segment),
            _ => None,
        })
        .expect("a final segment in the fixture");
    assert!(!seg.text.is_empty());
    assert!(!seg.speaker_name.is_empty());
}

#[test]
fn client_messages_use_the_wire_names_the_server_expects() {
    assert_eq!(ClientMessage::Start { sample_rate: Some(16000) }.to_json(), r#"{"type":"start","sampleRate":16000}"#);
    assert_eq!(ClientMessage::Pause.to_json(), r#"{"type":"pause"}"#);
    let relabel = ClientMessage::Relabel { speaker_label: "2".into(), user_id: None, name: Some("陳志明".into()), role: None };
    assert_eq!(relabel.to_json(), r#"{"type":"relabel","speakerLabel":"2","name":"陳志明"}"#);
}

#[test]
fn an_error_without_fatal_is_not_fatal() {
    match ServerMessage::parse(r#"{"type":"error","message":"x"}"#).unwrap() {
        ServerMessage::Error { fatal, .. } => assert!(!fatal),
        m => panic!("{m:?}"),
    }
}

#[test]
fn audio_frames_are_little_endian_pcm16() {
    assert_eq!(pcm_frame(&[1, -2, 0x0102]), vec![1, 0, 0xfe, 0xff, 2, 1]);
}
