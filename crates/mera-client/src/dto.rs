//! What the server sends for the pages beyond recording (packages/shared/src/*.ts, the same names).
//! Every field has a default, so an older or newer server still reads.
use mera_protocol::{Card, Segment, SpeakerAssignment};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Meeting {
    pub id: String,
    pub title: String,
    pub objective: String,
    pub status: String,
    pub project_id: Option<String>,
    pub project_name: Option<String>,
    pub started_at: Option<String>,
    pub ended_at: Option<String>,
    pub duration_ms: f64,
    pub created_at: String,
    pub has_report: bool,
    pub meet_url: Option<String>,
    pub attendees: Vec<String>,
    pub can_edit: bool,
    pub is_owner: bool,
    pub analysis: Analysis,
    pub audio: AudioState,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(default)]
pub struct Analysis {
    pub status: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AudioState {
    pub state: String,
    pub expires_at: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(default)]
pub struct Transcript {
    pub segments: Vec<Segment>,
    pub speakers: Vec<SpeakerAssignment>,
    pub cards: Vec<Card>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Cited {
    pub text: String,
    pub segment_ids: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(default)]
pub struct SummarySection {
    pub heading: String,
    pub points: Vec<Cited>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ActionItem {
    pub text: String,
    pub owner: Option<String>,
    pub due: Option<String>,
    pub segment_ids: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Summary {
    pub title: String,
    pub overview: String,
    pub sections: Vec<SummarySection>,
    pub decisions: Vec<Cited>,
    pub action_items: Vec<ActionItem>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Goal {
    pub goal: String,
    /// achieved | partial | missed
    pub status: String,
    pub evidence: String,
    pub segment_ids: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct KeyMoment {
    pub at_ms: f64,
    pub label: String,
    /// turn | missed | win | risk
    pub kind: String,
    pub description: String,
    pub you_could_say: Option<String>,
    pub segment_ids: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NextTime {
    pub text: String,
    pub you_could_say: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct EmotionPoint {
    pub at_ms: f64,
    /// -2 .. +2
    pub score: f64,
    pub note: String,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(default)]
pub struct Emotion {
    pub you: Vec<EmotionPoint>,
    pub room: Vec<EmotionPoint>,
    pub narrative: String,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Review {
    pub headline: String,
    pub goals: Vec<Goal>,
    pub key_moments: Vec<KeyMoment>,
    pub for_next_time: Vec<NextTime>,
    pub emotion: Emotion,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SpeakerStat {
    pub speaker_key: String,
    pub name: String,
    pub is_self: bool,
    pub talk_ms: f64,
    pub share: f64,
    pub turns: u32,
    pub questions: u32,
    pub words: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Followup {
    pub id: String,
    pub text: String,
    pub owner: Option<String>,
    pub due: Option<String>,
    pub done: bool,
    pub segment_ids: Vec<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ReportVersion {
    pub id: String,
    pub version: u32,
    pub focus: Option<String>,
    pub created_at: String,
    pub model: String,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Report {
    pub meeting_id: String,
    pub version: Option<ReportVersion>,
    pub versions: Vec<ReportVersion>,
    pub summary: Option<Summary>,
    pub review: Option<Review>,
    pub stats: Vec<SpeakerStat>,
    pub followups: Vec<Followup>,
    /// none | generating | ready | failed
    pub status: String,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ShareLink {
    pub id: String,
    pub token: String,
    pub url: String,
    pub sections: Vec<String>,
    pub created_at: String,
    pub revoked_at: Option<String>,
    pub expires_at: Option<String>,
}

/// The parts a share link can carry (SHARE_SECTIONS).
pub const SHARE_SECTIONS: [&str; 6] = ["summary", "review", "followups", "stats", "transcript", "cards"];
/// The parts an export can carry.
pub const EXPORT_SECTIONS: [&str; 3] = ["summary", "review", "transcript"];
