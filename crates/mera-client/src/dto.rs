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

// ---- who spoke: the post-meeting speaker analysis -------------------------------------------

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Clip {
    pub start_ms: f64,
    pub end_ms: f64,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Evidence {
    pub quote: String,
    pub at_ms: f64,
}

/// The AI's guess for a speaker no voiceprint matched.
#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Guess {
    pub name: Option<String>,
    pub confidence: f64,
    pub evidence: Vec<Evidence>,
    pub reason: String,
}

/// One speaker the analysis found.
#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MeetingSpeaker {
    pub speaker_label: String,
    pub talk_ms: f64,
    pub turns: u32,
    pub clips: Vec<Clip>,
    pub guess: Option<Guess>,
    /// a voiceprint can be saved from this speaker
    pub has_embedding: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SpeakerAnalysis {
    pub speakers: Vec<MeetingSpeaker>,
    pub running: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LibraryVoiceprint {
    pub id: String,
    pub source: String,
    pub provider: String,
    pub created_at: String,
    pub sample_seconds: f64,
    pub meeting_id: Option<String>,
    pub meeting_title: Option<String>,
}

/// A person in the voiceprint library: you, or a contact saved from a meeting.
#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LibraryEntry {
    pub kind: String,
    pub id: String,
    pub name: String,
    pub is_self: bool,
    pub voiceprints: Vec<LibraryVoiceprint>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Member {
    pub user_id: String,
    pub name: String,
    pub username: String,
    pub role: String,
    pub has_voiceprint: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Friend {
    pub user_id: String,
    pub name: String,
    pub username: String,
    pub has_voiceprint: bool,
    pub status: String,
}

/// Who a speaker is, as the rename dialog sets it.
#[derive(Debug, Clone, PartialEq)]
pub enum Identity {
    Name(String),
    User(String),
    Contact(String),
}

/// Where a speaker's voice goes in the library.
#[derive(Debug, Clone, PartialEq)]
pub enum VoiceTarget {
    NewContact(String),
    Contact(String),
    Me,
}

// ---- projects ---------------------------------------------------------------------------------

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Project {
    pub id: String,
    pub name: String,
    pub objective: String,
    pub meeting_count: u32,
    pub file_count: u32,
    pub created_at: String,
    /// the roll-up of its meetings, once written
    pub summary: Option<String>,
}

/// A reference file: only its text is on the server.
#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct KnowledgeFile {
    pub id: String,
    pub name: String,
    pub mime: String,
    pub tokens: u64,
    pub created_at: String,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProjectDetail {
    pub project: Project,
    pub meetings: Vec<crate::api::MeetingSummary>,
    pub files: Vec<KnowledgeFile>,
}

/// A file's text, read on this computer, to add to a project or a meeting.
#[derive(Debug, Clone, PartialEq)]
pub struct NewFile {
    pub name: String,
    pub mime: String,
    pub text: String,
}

/// One of your own voiceprints (one per language).
#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Voiceprint {
    pub id: String,
    pub language: String,
    pub provider: String,
    pub dims: u32,
    pub sample_seconds: f64,
    pub created_at: String,
    pub has_pyannote: bool,
}

/// Your voiceprints and how many you may keep.
#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Voiceprints {
    pub voiceprints: Vec<Voiceprint>,
    pub max: u32,
}

/// The passages read aloud when recording a voiceprint, by language.
#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(default)]
pub struct Passages {
    #[serde(rename = "zh-TW")]
    pub zh: Vec<String>,
    pub en: Vec<String>,
}

impl Passages {
    pub fn of(&self, language: &str) -> &[String] {
        if language == "en" { &self.en } else { &self.zh }
    }
}

/// The workspace's post-meeting analysis settings (part of the providers settings).
#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AnalysisSettings {
    pub post_meeting_analysis: bool,
    pub audio_retention: String,
    pub voiceprint: String,
}
