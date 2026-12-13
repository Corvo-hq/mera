//! The realtime meeting protocol, mirrored from `packages/shared/src/realtime.ts`.
//!
//! Client → server: binary frames of PCM16 little-endian, 16 kHz mono, plus JSON [`ClientMessage`]s.
//! Server → client: JSON [`ServerMessage`]s.
//!
//! `packages/shared/fixtures/realtime-server.jsonl` holds messages recorded from the real server; the
//! server's tests fail when it emits a shape the fixture lacks, and this crate's tests parse every line,
//! so the two languages can't drift apart silently.

use serde::{Deserialize, Serialize};

pub const AUDIO_SAMPLE_RATE: u32 = 16_000;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NormalizedSegment {
    pub segment_id: String,
    pub text: String,
    pub is_final: bool,
    pub speaker_label: Option<String>,
    pub start_ms: f64,
    pub end_ms: f64,
    pub lang: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub translation: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SpeakerSource {
    Voiceprint,
    Manual,
    Pyannote,
    SelfDefault,
    AiGuess,
    None,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeakerAssignment {
    pub speaker_label: String,
    pub speaker_key: String,
    pub display_name: String,
    pub user_id: Option<String>,
    #[serde(default)]
    pub contact_id: Option<String>,
    pub is_self: bool,
    pub role: Option<String>,
    pub source: SpeakerSource,
    pub score: Option<f64>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Segment {
    pub id: String,
    pub seq: i64,
    pub speaker_label: Option<String>,
    pub speaker_key: String,
    pub speaker_name: String,
    pub is_self: bool,
    pub text: String,
    pub lang: Option<String>,
    pub translation: Option<String>,
    pub start_ms: f64,
    pub end_ms: f64,
    pub is_final: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub title: String,
    pub body: String,
    pub trigger_segment_id: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LivePhase {
    Connecting,
    Calibrating,
    Live,
    Paused,
    Ended,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ClientMessage {
    Start {
        #[serde(skip_serializing_if = "Option::is_none")]
        sample_rate: Option<u32>,
    },
    Pause,
    Resume,
    Stop,
    Relabel {
        speaker_label: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        user_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        name: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        role: Option<String>,
    },
    Text {
        segment: NormalizedSegment,
    },
    Ping,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ServerMessage {
    Ready { asr: String, voiceprint: String, live_voice_matching: bool, resumed_from_ms: f64 },
    Phase { phase: LivePhase },
    Segment { segment: Segment },
    Translation { segment_id: String, translation: String },
    Speakers { speakers: Vec<SpeakerAssignment> },
    Card { card: Card },
    Elapsed { ms: f64 },
    Error {
        message: String,
        #[serde(default)]
        fatal: bool,
    },
    Ended { meeting_id: String },
    Pong,
}

impl ServerMessage {
    pub fn parse(text: &str) -> serde_json::Result<Self> {
        serde_json::from_str(text)
    }
}

impl ClientMessage {
    pub fn to_json(&self) -> String {
        serde_json::to_string(self).expect("client messages always serialize")
    }
}

/// PCM16 little-endian bytes for one binary WebSocket frame.
pub fn pcm_frame(samples: &[i16]) -> Vec<u8> {
    samples.iter().flat_map(|s| s.to_le_bytes()).collect()
}
