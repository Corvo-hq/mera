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
    pub agent_id: Option<String>,
    pub language: String,
    /// "zh-TW" | "en": captions translated into it as the meeting goes
    pub translate_to: Option<String>,
    /// "tab+mic" | "mic" | "tab"
    pub capture_source: String,
    pub knowledge_files: Vec<KnowledgeFile>,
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

/// A meeting about to start, with what the AI should know before it does (as the web's "New meeting").
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NewMeeting {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// the goal: what the meeting should reach (the AI's live suggestions and report aim at it)
    pub objective: String,
    pub agent_id: Option<String>,
    pub project_id: Option<String>,
    /// "auto" | "zh-TW" | "en"
    pub language: String,
    pub translate_to: Option<String>,
    pub capture_source: String,
    pub participant_ids: Vec<String>,
    pub speaker_roles: Vec<SpeakerRole>,
}

/// "The customer is Bob": a role, and who has it if known (someone here, or just a name).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SpeakerRole {
    pub role: String,
    pub user_id: Option<String>,
    pub name: Option<String>,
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

// ---- settings ----------------------------------------------------------------------------------

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Prefs {
    pub ai_language: String,
    pub default_translate_to: Option<String>,
    pub suggestions: bool,
    pub suggestion_frequency: String,
    pub auto_summary: bool,
    pub auto_review: bool,
    pub default_capture: String,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct User {
    pub id: String,
    pub email: String,
    pub name: String,
    pub username: String,
    pub avatar_url: Option<String>,
    pub locale: String,
    pub theme: String,
    pub timezone: String,
    pub onboarded: bool,
    pub default_agent_id: Option<String>,
    pub has_voiceprint: bool,
    pub job_title: String,
    pub prefs: Prefs,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Workspace {
    pub id: String,
    pub name: String,
    pub role: String,
}

/// `/api/me`: you and your workspace.
#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Account {
    pub user: User,
    pub workspace: Workspace,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WorkspaceMember {
    pub user_id: String,
    pub name: String,
    pub email: String,
    pub username: String,
    pub role: String,
    pub has_voiceprint: bool,
    pub joined_at: String,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Invite {
    pub id: String,
    pub email: String,
    pub role: String,
    pub created_at: String,
}

/// An AI role for live cards.
#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Agent {
    pub id: String,
    pub key: String,
    pub name: String,
    pub description: String,
    pub system_prompt: String,
    pub card_types: Vec<String>,
    pub builtin: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProviderField {
    pub key: String,
    pub label: String,
    pub secret: bool,
    pub placeholder: Option<String>,
    pub required: bool,
}

/// A provider and whether it is set up. Secrets come back masked ("••••abcd"), never whole.
#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProviderStatus {
    pub id: String,
    pub kind: String,
    pub fields: Vec<ProviderField>,
    pub values: std::collections::BTreeMap<String, String>,
    pub configured: bool,
    pub docs_url: String,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WorkspaceSettings {
    pub asr: String,
    pub voiceprint: String,
    pub llm: String,
    pub translation: String,
    pub speaker_threshold: f64,
    pub speaker_min_seconds: f64,
    pub live_cards: bool,
    pub post_meeting_identify: bool,
    pub post_meeting_analysis: bool,
    pub audio_retention: String,
    pub allowed_email_domains: String,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Providers {
    pub settings: WorkspaceSettings,
    pub providers: Vec<ProviderStatus>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TestResult {
    pub ok: bool,
    pub message: String,
    pub latency_ms: Option<u64>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Usage {
    pub month: String,
    pub meeting_minutes: f64,
    pub summaries: u64,
    pub reviews: u64,
    pub meetings: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SignInSession {
    pub id: String,
    pub user_agent: String,
    pub ip: String,
    pub created_at: String,
    pub last_seen_at: Option<String>,
    pub current: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GoogleSignIn {
    pub available: bool,
    pub connected_email: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SignInMethods {
    pub email: String,
    pub google: GoogleSignIn,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GoogleStatus {
    pub configured: bool,
    pub connected: bool,
    pub email: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct McpToken {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub last_used_at: Option<String>,
    /// only right after it is made
    pub token: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub struct VocabularyTerm {
    pub id: String,
    pub term: String,
}
