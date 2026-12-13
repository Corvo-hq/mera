import type {
  AgentDTO,
  CapabilitiesDTO,
  CardDTO,
  KnowledgeFileDTO,
  MeDTO,
  MeetingDTO,
  MeetingSummaryDTO,
  ProjectDTO,
  SegmentDTO,
  SpeakerAssignment,
  UserDTO,
  UserPrefs,
  Locale,
} from "@mera/shared";
import { DEFAULT_USER_PREFS, roleAtLeast } from "@mera/shared";
import { db, j, type Row } from "./db";
import type { AuthCtx } from "./auth";
import { getSettings, isConfigured } from "./providers/registry";
import { googleAvailable } from "./providers/google";
import { HttpError } from "./auth";

export function userDTO(u: Row): UserDTO {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    username: u.username,
    avatarUrl: u.avatar_url,
    locale: u.locale,
    theme: u.theme,
    timezone: u.timezone,
    onboarded: !!u.onboarded_at,
    defaultAgentId: u.default_agent_id,
    hasVoiceprint: !!db().get("SELECT 1 FROM voiceprints WHERE user_id = ?", u.id),
    jobTitle: u.job_title ?? "",
    prefs: userPrefs(u),
  };
}

export function userPrefs(u: Row | undefined): UserPrefs {
  return { ...DEFAULT_USER_PREFS, ...j.parse<Partial<UserPrefs>>(u?.prefs_json, {}) };
}

/** Language for AI-written content in a meeting (cards, summary, review). */
export function aiLocale(user: Row, meeting: Row): Locale {
  const p = userPrefs(user);
  if (p.aiLanguage !== "auto") return p.aiLanguage;
  return (meeting.translate_to as Locale | null) ?? ((user.locale as Locale) || "zh-TW");
}

export function capabilities(workspaceId: string): CapabilitiesDTO {
  const s = getSettings(workspaceId);
  return {
    asr: s.asr,
    voiceprint: s.voiceprint,
    llm: s.llm,
    translation: s.translation,
    google: googleAvailable(workspaceId),
    liveVoiceMatching: s.voiceprint === "mock" || (s.voiceprint === "builtin" && isConfigured(workspaceId, "builtin")) || (s.voiceprint === "pyannote" && isConfigured(workspaceId, "builtin")),
  };
}

export function meDTO(a: AuthCtx): MeDTO {
  const user = db().get("SELECT * FROM users WHERE id = ?", a.user.id)!;
  const ws = db().get("SELECT * FROM workspaces WHERE id = ?", a.workspaceId)!;
  return { user: userDTO(user), workspace: { id: ws.id, name: ws.name, role: a.role }, capabilities: capabilities(a.workspaceId) };
}

export function agentDTO(r: Row): AgentDTO {
  return {
    id: r.id,
    key: r.key,
    name: r.name,
    description: r.description,
    systemPrompt: r.system_prompt,
    cardTypes: j.parse(r.card_types_json, []),
    builtin: !!r.builtin,
  };
}

export function fileDTO(r: Row): KnowledgeFileDTO {
  return { id: r.id, name: r.name, mime: r.mime, tokens: r.tokens, createdAt: r.created_at };
}

export function projectDTO(r: Row): ProjectDTO {
  const mc = db().get("SELECT COUNT(*) n FROM meetings WHERE project_id = ?", r.id)!.n;
  const fc = db().get("SELECT COUNT(*) n FROM knowledge_files WHERE project_id = ?", r.id)!.n;
  return { id: r.id, name: r.name, objective: r.objective, meetingCount: mc, fileCount: fc, createdAt: r.created_at, summary: r.summary };
}

export function meetingSummaryDTO(r: Row): MeetingSummaryDTO {
  const project = r.project_id ? db().get("SELECT name FROM projects WHERE id = ?", r.project_id) : null;
  return {
    id: r.id,
    title: r.title,
    objective: r.objective,
    status: r.status,
    projectId: r.project_id,
    projectName: project?.name ?? null,
    agentId: r.agent_id,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    durationMs: r.duration_ms,
    createdAt: r.created_at,
    hasReport: !!db().get("SELECT 1 FROM report_versions WHERE meeting_id = ?", r.id),
  };
}

export function meetingDTO(r: Row, a: AuthCtx): MeetingDTO {
  const participantIds = j.parse<string[]>(r.participants_json, []);
  const participants = participantIds
    .map((id) => db().get("SELECT id, name FROM users WHERE id = ?", id))
    .filter(Boolean)
    .map((u) => ({ userId: u!.id, name: u!.name, hasVoiceprint: !!db().get("SELECT 1 FROM voiceprints WHERE user_id = ?", u!.id) }));
  return {
    ...meetingSummaryDTO(r),
    language: r.language,
    translateTo: r.translate_to,
    captureSource: r.capture_source,
    meetUrl: r.meet_url,
    googleEventId: r.google_event_id,
    attendees: j.parse(r.attendees_json, []),
    participants,
    speakerRoles: j.parse(r.speaker_roles_json, []),
    knowledgeFiles: db().all("SELECT * FROM knowledge_files WHERE meeting_id = ? ORDER BY created_at", r.id).map(fileDTO),
    canEdit: canEditMeeting(r, a),
    isOwner: r.owner_id === a.user.id,
    analysis: { status: r.analysis_status ?? "none", error: r.analysis_error ?? null },
    audio: { state: r.audio_state ?? "none", expiresAt: r.audio_expires_at ?? null },
  };
}

export function canEditMeeting(r: Row, a: AuthCtx) {
  return r.owner_id === a.user.id || roleAtLeast(a.role, "admin");
}

/** Load a meeting visible to the caller (same workspace). Viewers can read; edits need owner or admin. */
export function loadMeeting(id: string, a: AuthCtx, mode: "read" | "edit" = "read"): Row {
  const m = db().get("SELECT * FROM meetings WHERE id = ? AND workspace_id = ?", id, a.workspaceId);
  if (!m) throw new HttpError(404, "Meeting not found");
  if (mode === "edit" && !canEditMeeting(m, a)) throw new HttpError(403, "Only the meeting owner or an admin can change this meeting", "forbidden");
  return m;
}

// ---------- speakers & segments ----------
export function speakerMap(meetingId: string, ownerId: string): Map<string, SpeakerAssignment> {
  const out = new Map<string, SpeakerAssignment>();
  for (const r of db().all("SELECT * FROM speaker_map WHERE meeting_id = ?", meetingId)) {
    out.set(r.speaker_label, {
      speakerLabel: r.speaker_label,
      speakerKey: r.user_id ? `user:${r.user_id}` : r.contact_id ? `contact:${r.contact_id}` : `spk:${r.speaker_label}`,
      displayName: r.display_name,
      userId: r.user_id,
      contactId: r.contact_id ?? null,
      isSelf: r.user_id === ownerId,
      role: r.role,
      source: r.source,
      score: r.score,
    });
  }
  return out;
}

export function fallbackSpeaker(label: string | null, locale: string): SpeakerAssignment {
  const n = label ?? "?";
  // speakers found by the post-meeting analysis ("u1", "u2"…) and not yet named
  const unknown = /^u(\d+)$/.exec(n);
  return {
    speakerLabel: n,
    speakerKey: `spk:${n}`,
    displayName: unknown ? (locale === "en" ? `Unknown ${unknown[1]}` : `未知 ${unknown[1]}`) : locale === "en" ? `Speaker ${n}` : `講者 ${n}`,
    userId: null,
    isSelf: false,
    role: null,
    source: "none",
    score: null,
  };
}

export function segmentDTO(r: Row, speakers: Map<string, SpeakerAssignment>, locale: string): SegmentDTO {
  const sp = (r.speaker_label && speakers.get(r.speaker_label)) || fallbackSpeaker(r.speaker_label, locale);
  return {
    id: r.id,
    seq: r.seq,
    speakerLabel: r.speaker_label,
    speakerKey: sp.speakerKey,
    speakerName: sp.displayName,
    isSelf: sp.isSelf,
    text: r.text,
    lang: r.lang,
    translation: r.translation,
    startMs: r.start_ms,
    endMs: r.end_ms,
    isFinal: true,
  };
}

export function cardDTO(r: Row): CardDTO {
  return { id: r.id, type: r.type, title: r.title, body: r.body, triggerSegmentId: r.trigger_segment_id, createdAt: r.created_at };
}

export function estimateTokens(text: string) {
  const cjk = (text.match(/[㐀-鿿]/g) ?? []).length;
  return Math.ceil(cjk + (text.length - cjk) / 4);
}
