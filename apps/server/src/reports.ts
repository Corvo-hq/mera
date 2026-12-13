import type { FollowupDTO, Locale, ReportDTO, ReviewDoc, SegmentDTO, SpeakerStatDTO, SummaryDoc } from "@mera/shared";
import { db, j, type Row } from "./db";
import { newId } from "./crypto";
import { agentDTO, segmentDTO, speakerMap } from "./dto";
import { getLlm } from "./llm";
import { review, summarize, type MeetingContext, type TranscriptLine } from "./llm/tasks";
import { recordUsage } from "./usage";
import { postMeetingIdentify } from "./realtime/post-identify";

export function meetingSegments(meeting: Row, locale: string): SegmentDTO[] {
  const speakers = speakerMap(meeting.id, meeting.owner_id);
  return db()
    .all("SELECT * FROM segments WHERE meeting_id = ? ORDER BY seq", meeting.id)
    .map((r) => segmentDTO(r, speakers, locale));
}

export function buildContext(meeting: Row, locale: Locale, focus: string | null = null): MeetingContext {
  const agentRow = meeting.agent_id ? db().get("SELECT * FROM agents WHERE id = ?", meeting.agent_id) : null;
  const project = meeting.project_id ? db().get("SELECT * FROM projects WHERE id = ?", meeting.project_id) : null;
  const roles = j.parse<{ role: string; userId?: string | null; name?: string | null }[]>(meeting.speaker_roles_json, []);
  const speakers = speakerMap(meeting.id, meeting.owner_id);
  const roleFor = (seg: SegmentDTO) => {
    const sp = seg.speakerLabel ? speakers.get(seg.speakerLabel) : undefined;
    if (sp?.role) return sp.role;
    const r = roles.find((x) => (x.userId && sp?.userId === x.userId) || (x.name && x.name === seg.speakerName));
    return r?.role ?? null;
  };
  const lines: TranscriptLine[] = meetingSegments(meeting, locale).map((s) => ({
    id: s.id,
    atMs: s.startMs,
    speaker: s.speakerName,
    isSelf: s.isSelf,
    role: roleFor(s),
    text: s.text,
  }));
  const knowledge = db()
    .all(
      "SELECT name, text FROM knowledge_files WHERE meeting_id = ? OR (project_id IS NOT NULL AND project_id = ?) ORDER BY created_at",
      meeting.id,
      meeting.project_id ?? "",
    )
    .map((k) => ({ name: k.name, text: k.text }));
  return {
    title: meeting.title,
    objective: meeting.objective,
    agent: agentRow ? agentDTO(agentRow) : null,
    outputLocale: locale,
    projectName: project?.name,
    projectObjective: project?.objective,
    knowledge,
    lines,
    focus,
  };
}

const QUESTION = /[?？]|嗎|呢$/;

export function computeStats(segments: SegmentDTO[]): SpeakerStatDTO[] {
  const by = new Map<string, SpeakerStatDTO>();
  let total = 0;
  for (const s of segments) {
    const st = by.get(s.speakerKey) ?? { speakerKey: s.speakerKey, name: s.speakerName, isSelf: s.isSelf, talkMs: 0, share: 0, turns: 0, questions: 0, words: 0 };
    const dur = Math.max(0, s.endMs - s.startMs);
    st.talkMs += dur;
    total += dur;
    st.questions += s.text.split(/(?<=[?？。.!！])/).filter((x) => QUESTION.test(x.trim())).length;
    const cjk = (s.text.match(/[㐀-鿿]/g) ?? []).length;
    st.words += cjk + s.text.replace(/[㐀-鿿]/g, " ").split(/\s+/).filter((w) => /\w/.test(w)).length;
    by.set(s.speakerKey, st);
  }
  // turns: consecutive segments by the same speaker count once
  let prev: string | null = null;
  for (const s of segments) {
    if (s.speakerKey !== prev) by.get(s.speakerKey)!.turns++;
    prev = s.speakerKey;
  }
  const out = [...by.values()];
  for (const st of out) st.share = total ? st.talkMs / total : 0;
  return out.sort((a, b) => b.talkMs - a.talkMs);
}

export function reportDTO(meeting: Row, locale: string): ReportDTO {
  const versions = db().all("SELECT * FROM report_versions WHERE meeting_id = ? ORDER BY version DESC", meeting.id);
  const cur = versions.find((v) => v.is_current) ?? versions[0] ?? null;
  const followups: FollowupDTO[] = cur
    ? db()
        .all("SELECT * FROM followups WHERE report_version_id = ? ORDER BY rowid", cur.id)
        .map((f) => ({ id: f.id, text: f.text, owner: f.owner, due: f.due, done: !!f.done, segmentIds: j.parse(f.segment_ids_json, []) }))
    : [];
  const fresh = db().get("SELECT report_status, report_error FROM meetings WHERE id = ?", meeting.id)!;
  return {
    meetingId: meeting.id,
    version: cur ? { id: cur.id, version: cur.version, focus: cur.focus, createdAt: cur.created_at, model: cur.model } : null,
    versions: versions.map((v) => ({ id: v.id, version: v.version, focus: v.focus, createdAt: v.created_at, model: v.model })),
    summary: cur ? j.parse<SummaryDoc | null>(cur.summary_json, null) : null,
    review: cur ? j.parse<ReviewDoc | null>(cur.review_json, null) : null,
    stats: computeStats(meetingSegments(meeting, locale)),
    followups,
    status: fresh.report_status,
    error: fresh.report_error,
  };
}

const running = new Set<string>();

/** Generate summary + review (a new version; old ones stay in history). */
export async function generateReport(
  meetingId: string,
  locale: Locale,
  focus: string | null,
  userId: string,
  parts: { summary: boolean; review: boolean } = { summary: true, review: true },
): Promise<void> {
  if (running.has(meetingId)) return;
  running.add(meetingId);
  db().run("UPDATE meetings SET report_status = 'generating', report_error = NULL WHERE id = ?", meetingId);
  try {
    const meeting = db().get("SELECT * FROM meetings WHERE id = ?", meetingId)!;
    await postMeetingIdentify(meeting).catch((e) => console.warn(`[report] post-meeting identify skipped: ${e.message}`));
    const ctx = buildContext(meeting, locale, focus);
    // Coded reasons; the web app turns them into a specific message with a link to the fix.
    if (!ctx.lines.length) throw new Error(meeting.started_at ? "NO_TRANSCRIPT_SILENT" : "NO_TRANSCRIPT_NOT_STARTED");
    const llm = getLlm(meeting.workspace_id);
    const cards = db().all("SELECT type, title FROM cards WHERE meeting_id = ?", meetingId).map((c) => `[${c.type}] ${c.title}`);
    // the summary also titles the meeting and feeds follow-ups, so it always runs; the review is optional
    const [summary, rev] = await Promise.all([summarize(llm, ctx), parts.review ? review(llm, ctx, cards) : Promise.resolve(null)]).catch((e: Error) => {
      throw new Error(`LLM_ERROR:${e.message}`);
    });
    const validIds = new Set(ctx.lines.map((l) => l.id));
    const clean = <T extends { segmentIds: string[] }>(x: T): T => ({ ...x, segmentIds: x.segmentIds.filter((id) => validIds.has(id)) });
    summary.sections = summary.sections.map((s) => ({ ...s, points: s.points.map(clean) }));
    summary.decisions = summary.decisions.map(clean);
    summary.actionItems = summary.actionItems.map(clean);
    if (rev) {
      rev.goals = rev.goals.map(clean);
      rev.keyMoments = rev.keyMoments.map(clean);
    }

    db().tx(() => {
      const v = (db().get("SELECT MAX(version) v FROM report_versions WHERE meeting_id = ?", meetingId)?.v ?? 0) + 1;
      const id = newId("rv_");
      db().run("UPDATE report_versions SET is_current = 0 WHERE meeting_id = ?", meetingId);
      db().run(
        "INSERT INTO report_versions (id, meeting_id, version, focus, model, summary_json, review_json, is_current) VALUES (?, ?, ?, ?, ?, ?, ?, 1)",
        id,
        meetingId,
        v,
        focus,
        llm.model,
        j.str(summary),
        j.str(rev),
      );
      for (const a of summary.actionItems)
        db().run(
          "INSERT INTO followups (id, meeting_id, report_version_id, text, owner, due, segment_ids_json) VALUES (?, ?, ?, ?, ?, ?, ?)",
          newId("fu_"),
          meetingId,
          id,
          a.text,
          a.owner,
          a.due,
          j.str(a.segmentIds),
        );
      if (!meeting.title?.trim()) db().run("UPDATE meetings SET title = ? WHERE id = ?", summary.title, meetingId);
      db().run("UPDATE meetings SET report_status = 'ready' WHERE id = ?", meetingId);
    });
    recordUsage(meeting.workspace_id, userId, meetingId, "summary", 1);
    if (rev) recordUsage(meeting.workspace_id, userId, meetingId, "review", 1);
  } catch (e) {
    db().run("UPDATE meetings SET report_status = 'failed', report_error = ? WHERE id = ?", (e as Error).message, meetingId);
  } finally {
    running.delete(meetingId);
  }
}
