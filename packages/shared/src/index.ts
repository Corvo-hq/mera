// Shared contract between the Mera server and web app.
// Everything the browser and server exchange (REST DTOs + realtime WS messages) is typed here.

export * from "./realtime";
export * from "./reports";

export type Locale = "zh-TW" | "en";
export const LOCALES: Locale[] = ["zh-TW", "en"];
export type ThemePref = "light" | "system" | "dark";

/** Workspace RBAC role. Owner > Admin > Member > Viewer. */
export type WorkspaceRole = "owner" | "admin" | "member" | "viewer";
export const ROLE_RANK: Record<WorkspaceRole, number> = { viewer: 0, member: 1, admin: 2, owner: 3 };
export function roleAtLeast(role: WorkspaceRole | undefined | null, min: WorkspaceRole): boolean {
  if (!role) return false;
  return ROLE_RANK[role] >= ROLE_RANK[min];
}

export interface UserDTO {
  id: string;
  email: string;
  name: string;
  username: string;
  avatarUrl: string | null;
  locale: Locale;
  theme: ThemePref;
  timezone: string;
  onboarded: boolean;
  defaultAgentId: string | null;
  hasVoiceprint: boolean;
  jobTitle: string;
  prefs: UserPrefs;
}

/** Which language AI-written content (cards, summaries, reviews) uses. "auto" = the live-translation target when on, else the interface language. */
export type AiLanguagePref = "auto" | Locale;
export type SuggestionFrequency = "restrained" | "moderate" | "proactive";

export interface UserPrefs {
  aiLanguage: AiLanguagePref;
  /** live translation target pre-selected for new meetings (null = off) */
  defaultTranslateTo: Locale | null;
  /** live suggestion cards; applies immediately to meetings in progress */
  suggestions: boolean;
  suggestionFrequency: SuggestionFrequency;
  autoSummary: boolean;
  autoReview: boolean;
  /** audio source pre-selected for new meetings */
  defaultCapture: "tab+mic" | "mic";
}

export const DEFAULT_USER_PREFS: UserPrefs = {
  aiLanguage: "auto",
  defaultTranslateTo: null,
  suggestions: true,
  suggestionFrequency: "moderate",
  autoSummary: true,
  autoReview: true,
  defaultCapture: "tab+mic",
};

export const REFERRAL_SOURCES = ["search", "social", "colleague", "community", "media", "event", "other"] as const;
export type ReferralSource = (typeof REFERRAL_SOURCES)[number];

export interface SessionDTO {
  id: string;
  userAgent: string;
  ip: string;
  createdAt: string;
  lastSeenAt: string | null;
  current: boolean;
}

export interface SignInMethodsDTO {
  email: string;
  google: { available: boolean; connectedEmail: string | null };
}

export interface SearchResultsDTO {
  meetings: { id: string; title: string; status: string; createdAt: string; snippet: string | null }[];
  projects: { id: string; name: string }[];
}

export interface WorkspaceDTO {
  id: string;
  name: string;
  role: WorkspaceRole;
}

export interface MeDTO {
  user: UserDTO;
  workspace: WorkspaceDTO;
  /** Which providers the workspace has configured & active (no secrets). */
  capabilities: CapabilitiesDTO;
}

export interface CapabilitiesDTO {
  asr: AsrProviderId;
  voiceprint: VoiceprintProviderId;
  llm: LlmProviderId;
  translation: TranslationProviderId;
  google: boolean;
  liveVoiceMatching: boolean;
}

export interface MemberDTO {
  userId: string;
  name: string;
  email: string;
  username: string;
  role: WorkspaceRole;
  hasVoiceprint: boolean;
  joinedAt: string;
}

export interface InviteDTO {
  id: string;
  email: string;
  role: WorkspaceRole;
  createdAt: string;
}

export interface FriendDTO {
  userId: string;
  name: string;
  username: string;
  hasVoiceprint: boolean;
  status: "accepted" | "incoming" | "outgoing";
}

// ---------- Agents (AI roles) ----------
export type CardType =
  | "question" // a question worth asking now
  | "context" // background/context note
  | "knowledge" // answer grounded in attached docs
  | "response" // response cue: what you could say
  | "steer" // topic steer back to objective
  | "decision" // decision captured
  | "risk"; // risk / objection flagged
export const CARD_TYPES: CardType[] = ["question", "context", "knowledge", "response", "steer", "decision", "risk"];

export interface AgentDTO {
  id: string;
  key: string;
  name: string;
  description: string;
  systemPrompt: string;
  cardTypes: CardType[];
  builtin: boolean;
}

// ---------- Projects & knowledge ----------
export interface ProjectDTO {
  id: string;
  name: string;
  objective: string;
  meetingCount: number;
  fileCount: number;
  createdAt: string;
  summary: string | null;
}

export interface KnowledgeFileDTO {
  id: string;
  name: string;
  mime: string;
  tokens: number;
  createdAt: string;
}

// ---------- Meetings ----------
export type MeetingStatus = "draft" | "live" | "paused" | "ended";
export type CaptureSource = "tab" | "mic" | "tab+mic";

export interface SpeakerRoleDTO {
  /** e.g. "host", "client", "candidate", "interviewer", free text allowed */
  role: string;
  /** who: a user id (teammate/friend) or a free-text name */
  userId?: string | null;
  name?: string | null;
}

export interface MeetingSummaryDTO {
  id: string;
  title: string;
  objective: string;
  status: MeetingStatus;
  projectId: string | null;
  projectName: string | null;
  agentId: string | null;
  startedAt: string | null;
  endedAt: string | null;
  durationMs: number;
  createdAt: string;
  hasReport: boolean;
}

export interface MeetingDTO extends MeetingSummaryDTO {
  language: "auto" | Locale;
  translateTo: Locale | null;
  captureSource: CaptureSource;
  meetUrl: string | null;
  googleEventId: string | null;
  attendees: string[];
  participants: { userId: string; name: string; hasVoiceprint: boolean }[];
  speakerRoles: SpeakerRoleDTO[];
  knowledgeFiles: KnowledgeFileDTO[];
  canEdit: boolean;
  /** only the owner may take voiceprints from a meeting */
  isOwner: boolean;
  /** post-meeting speaker analysis */
  analysis: { status: "none" | "running" | "done" | "failed"; error: string | null };
  /** meeting recording kept for analysis and speaker clips */
  audio: { state: "none" | "recording" | "kept" | "deleted"; expiresAt: string | null };
}

/** One speaker found by the post-meeting analysis, with how they were identified. */
export interface MeetingSpeakerDTO {
  speakerLabel: string;
  talkMs: number;
  turns: number;
  /** a few representative stretches (ms on the meeting timeline) for listening */
  clips: { startMs: number; endMs: number }[];
  /** the AI's guess for speakers no voiceprint matched */
  guess: SpeakerGuessDTO | null;
  /** a voiceprint can be saved from this speaker */
  hasEmbedding: boolean;
}
export interface SpeakerGuessDTO {
  name: string | null;
  confidence: number;
  evidence: { quote: string; atMs: number }[];
  reason: string;
}

/** A person in the workspace voiceprint library (you, a teammate, or a contact saved from a meeting). */
export interface VoiceLibraryEntryDTO {
  kind: "user" | "contact";
  id: string;
  name: string;
  isSelf: boolean;
  voiceprints: { id: string; source: "enroll" | "meeting"; provider: string; createdAt: string; sampleSeconds: number; meetingId: string | null; meetingTitle: string | null }[];
}

export interface CreateMeetingInput {
  title?: string;
  objective: string;
  agentId?: string | null;
  projectId?: string | null;
  language?: "auto" | Locale;
  translateTo?: Locale | null;
  captureSource?: CaptureSource;
  participantIds?: string[];
  speakerRoles?: SpeakerRoleDTO[];
  meetUrl?: string | null;
  googleEventId?: string | null;
  attendees?: string[];
}

// ---------- BYOK providers ----------
export type AsrProviderId = "local" | "deepgram" | "soniox" | "speechmatics" | "webspeech" | "mock";
export type VoiceprintProviderId = "builtin" | "pyannote" | "mock" | "none";
export type LlmProviderId = "aigateway" | "anthropic" | "openai" | "claudecode" | "codex" | "mock";
export type TranslationProviderId = "llm" | "asr" | "deepl" | "none";
export type ProviderId = AsrProviderId | VoiceprintProviderId | LlmProviderId | "deepl" | "google";

export interface ProviderFieldDTO {
  key: string;
  label: string;
  secret: boolean;
  placeholder?: string;
  required?: boolean;
}

export interface ProviderStatusDTO {
  id: ProviderId;
  kind: "asr" | "voiceprint" | "llm" | "translation" | "integration";
  fields: ProviderFieldDTO[];
  /** Non-secret config values + masked secrets ("••••abcd") */
  values: Record<string, string>;
  configured: boolean;
  docsUrl: string;
}

export interface WorkspaceSettingsDTO {
  asr: AsrProviderId;
  voiceprint: VoiceprintProviderId;
  llm: LlmProviderId;
  translation: TranslationProviderId;
  /** cosine similarity threshold for voiceprint match */
  speakerThreshold: number;
  /** seconds of clean speech needed before identifying a diarized speaker */
  speakerMinSeconds: number;
  liveCards: boolean;
  postMeetingIdentify: boolean;
  /** separate speakers again from the full recording after the meeting (local GPU), match the library, guess the rest */
  postMeetingAnalysis: boolean;
  /** what happens to the meeting recording after analysis */
  audioRetention: "delete" | "7d" | "30d" | "keep";
  allowedEmailDomains: string;
}

export interface ProvidersResponse {
  settings: WorkspaceSettingsDTO;
  providers: ProviderStatusDTO[];
}

export interface TestResultDTO {
  ok: boolean;
  message: string;
  latencyMs?: number;
}

// ---------- Voiceprints ----------
export interface VoiceprintDTO {
  id: string;
  /** passage language used when recording (several voiceprints per person are allowed, e.g. one per language) */
  language: Locale;
  provider: string;
  dims: number;
  sampleSeconds: number;
  createdAt: string;
  hasPyannote: boolean;
}

export const ENROLL_PASSAGES: Record<Locale, string[]> = {
  "zh-TW": [
    "早安，今天天氣不錯。我正在錄一段自己的聲音，好讓 Mera 在開會時認得我，知道哪些話是我說的。",
    "開會的時候，我希望每一句話都被準確記錄。誰說了什麼、決定了什麼、下一步要做什麼，都能清楚追蹤。",
    "最後一段：一二三四五，六七八九十。週一早上九點，我們在台北辦公室討論新專案的時程與預算。",
  ],
  en: [
    "Good morning, it is a bright day. I am recording my own voice so Mera can recognize me in meetings and know which words are mine.",
    "In a meeting, I want every sentence captured accurately: who said what, what we decided, and what happens next.",
    "One last passage: one, two, three, four, five. On Monday at nine, we will review the project timeline and the budget together.",
  ],
};

// ---------- Integrations ----------
export interface CalendarEventDTO {
  id: string;
  title: string;
  start: string;
  end: string;
  meetUrl: string | null;
  attendees: string[];
  description: string;
}

export interface McpTokenDTO {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
  /** only present right after creation */
  token?: string;
}

export interface UsageDTO {
  month: string;
  meetingMinutes: number;
  summaries: number;
  reviews: number;
  meetings: number;
}

export interface VocabularyTermDTO {
  id: string;
  term: string;
}

export interface ApiError {
  error: string;
  code?: string;
}

/** One line of the pre-meeting environment check. `code` picks the localized explanation; `detail` is raw provider text. */
export interface PreflightCheckDTO {
  id: "asr" | "voiceprint" | "enrolled" | "llm" | "translation" | "gpu" | "analysis";
  status: "ok" | "warn" | "error";
  code: string;
  provider?: string;
  detail?: string;
  /** in-app path that fixes it */
  fix?: string;
}
