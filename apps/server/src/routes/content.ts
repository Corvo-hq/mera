import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Locale, MeetingSummaryDTO, ShareLinkDTO, ShareSection } from "@ravenote/shared";
import { CARD_TYPES, SHARE_SECTIONS } from "@ravenote/shared";
import { auth, HttpError, requireAuth, requireRole } from "../auth";
import { db, j } from "../db";
import { newId, newToken } from "../crypto";
import { config } from "../config";
import {
  agentDTO,
  cardDTO,
  estimateTokens,
  fileDTO,
  loadMeeting,
  meetingDTO,
  meetingSummaryDTO,
  projectDTO,
  speakerMap,
} from "../dto";
import { computeStats, generateReport, meetingSegments, reportDTO } from "../reports";
import { relabelSpeaker, isLive } from "../realtime/session";
import { getLlm } from "../llm";
import { projectRollup } from "../llm/tasks";
import { toDocx, toMarkdown } from "../export";
import { importMeetParticipants } from "./google";
import { body, type Params } from "./util";

const SpeakerRole = z.object({ role: z.string().max(40), userId: z.string().nullable().optional(), name: z.string().max(80).nullable().optional() });
const MeetingInput = z.object({
  title: z.string().max(200).optional(),
  objective: z.string().max(4000).default(""),
  agentId: z.string().nullable().optional(),
  projectId: z.string().nullable().optional(),
  language: z.enum(["auto", "zh-TW", "en"]).optional(),
  translateTo: z.enum(["zh-TW", "en"]).nullable().optional(),
  captureSource: z.enum(["tab", "mic", "tab+mic"]).optional(),
  participantIds: z.array(z.string()).max(20).optional(),
  speakerRoles: z.array(SpeakerRole).max(20).optional(),
  meetUrl: z.string().url().nullable().optional(),
  googleEventId: z.string().nullable().optional(),
  attendees: z.array(z.string()).max(100).optional(),
});
const FileInput = z.object({ name: z.string().min(1).max(200), mime: z.string().max(100).default("text/plain"), text: z.string().min(1).max(2_000_000) });

/** People whose voiceprints may be used in my meeting: workspace teammates + accepted friends. */
function allowedParticipants(workspaceId: string, userId: string): Set<string> {
  const ids = db().all("SELECT user_id FROM workspace_members WHERE workspace_id = ?", workspaceId).map((r) => r.user_id as string);
  const friends = db()
    .all("SELECT user_id, friend_id FROM friends WHERE status = 'accepted' AND (user_id = ? OR friend_id = ?)", userId, userId)
    .map((r) => (r.user_id === userId ? r.friend_id : r.user_id) as string);
  return new Set([...ids, ...friends].filter((x) => x !== userId));
}

function locale(req: { auth?: { user: Record<string, any> } }): Locale {
  return (req.auth?.user.locale as Locale) === "en" ? "en" : "zh-TW";
}

export async function contentRoutes(app: FastifyInstance) {
  // public share pages (no auth)
  app.get<Params<"token">>("/api/public/shares/:token", async (req) => {
    const s = db().get("SELECT * FROM share_links WHERE token = ? AND revoked_at IS NULL", req.params.token);
    if (!s) throw new HttpError(404, "This link was revoked or does not exist");
    const m = db().get("SELECT * FROM meetings WHERE id = ?", s.meeting_id)!;
    const owner = db().get("SELECT locale FROM users WHERE id = ?", m.owner_id);
    const sections = j.parse<ShareSection[]>(s.sections_json, []);
    const rep = reportDTO(m, owner?.locale ?? "zh-TW");
    return {
      title: rep.summary?.title || m.title,
      startedAt: m.started_at,
      durationMs: m.duration_ms,
      sections,
      summary: sections.includes("summary") ? rep.summary : undefined,
      review: sections.includes("review") ? rep.review : undefined,
      followups: sections.includes("followups") ? rep.followups : undefined,
      stats: sections.includes("stats") ? rep.stats : undefined,
      segments: sections.includes("transcript") ? meetingSegments(m, owner?.locale ?? "zh-TW") : undefined,
    };
  });

  app.register(async (r) => {
    r.addHook("preHandler", requireAuth);

    // ---------------- agents ----------------
    r.get("/api/agents", async (req) => {
      const a = auth(req);
      return db().all("SELECT * FROM agents WHERE workspace_id IS NULL OR workspace_id = ? ORDER BY builtin DESC, created_at", a.workspaceId).map(agentDTO);
    });
    const AgentInput = z.object({
      name: z.string().min(1).max(60),
      description: z.string().max(300).default(""),
      systemPrompt: z.string().min(1).max(8000),
      cardTypes: z.array(z.enum(CARD_TYPES as [string, ...string[]])).min(1),
    });
    r.post("/api/agents", async (req) => {
      const a = requireRole(req, "member");
      const p = body(AgentInput, req.body);
      const id = newId("agent_");
      db().run(
        "INSERT INTO agents (id, workspace_id, key, name, description, system_prompt, card_types_json, builtin) VALUES (?, ?, ?, ?, ?, ?, ?, 0)",
        id,
        a.workspaceId,
        p.name.toLowerCase().replace(/\s+/g, "-").slice(0, 30),
        p.name,
        p.description,
        p.systemPrompt,
        j.str(p.cardTypes),
      );
      return agentDTO(db().get("SELECT * FROM agents WHERE id = ?", id)!);
    });
    r.patch<Params>("/api/agents/:id", async (req) => {
      const a = requireRole(req, "member");
      const p = body(AgentInput.partial(), req.body);
      const row = db().get("SELECT * FROM agents WHERE id = ? AND workspace_id = ?", req.params.id, a.workspaceId);
      if (!row) throw new HttpError(404, "Agent not found (built-in agents are read-only)");
      db().run(
        "UPDATE agents SET name = ?, description = ?, system_prompt = ?, card_types_json = ? WHERE id = ?",
        p.name ?? row.name,
        p.description ?? row.description,
        p.systemPrompt ?? row.system_prompt,
        p.cardTypes ? j.str(p.cardTypes) : row.card_types_json,
        row.id,
      );
      return agentDTO(db().get("SELECT * FROM agents WHERE id = ?", row.id)!);
    });
    r.delete<Params>("/api/agents/:id", async (req) => {
      const a = requireRole(req, "member");
      db().run("DELETE FROM agents WHERE id = ? AND workspace_id = ? AND builtin = 0", req.params.id, a.workspaceId);
      return { ok: true };
    });

    // ---------------- projects ----------------
    const project = (id: string, wsId: string) => {
      const p = db().get("SELECT * FROM projects WHERE id = ? AND workspace_id = ?", id, wsId);
      if (!p) throw new HttpError(404, "Project not found");
      return p;
    };
    r.get("/api/projects", async (req) => db().all("SELECT * FROM projects WHERE workspace_id = ? ORDER BY created_at DESC", auth(req).workspaceId).map(projectDTO));
    r.post("/api/projects", async (req) => {
      const a = requireRole(req, "member");
      const p = body(z.object({ name: z.string().min(1).max(100), objective: z.string().max(2000).default("") }), req.body);
      const id = newId("p_");
      db().run("INSERT INTO projects (id, workspace_id, name, objective, created_by) VALUES (?, ?, ?, ?, ?)", id, a.workspaceId, p.name, p.objective, a.user.id);
      return projectDTO(project(id, a.workspaceId));
    });
    r.get<Params>("/api/projects/:id", async (req) => {
      const a = auth(req);
      const p = project(req.params.id, a.workspaceId);
      return {
        project: projectDTO(p),
        meetings: db().all("SELECT * FROM meetings WHERE project_id = ? ORDER BY created_at DESC", p.id).map(meetingSummaryDTO),
        files: db().all("SELECT * FROM knowledge_files WHERE project_id = ? ORDER BY created_at DESC", p.id).map(fileDTO),
      };
    });
    r.patch<Params>("/api/projects/:id", async (req) => {
      const a = requireRole(req, "member");
      const p = project(req.params.id, a.workspaceId);
      const x = body(z.object({ name: z.string().min(1).max(100).optional(), objective: z.string().max(2000).optional() }), req.body);
      db().run("UPDATE projects SET name = ?, objective = ? WHERE id = ?", x.name ?? p.name, x.objective ?? p.objective, p.id);
      return projectDTO(project(p.id, a.workspaceId));
    });
    r.delete<Params>("/api/projects/:id", async (req) => {
      const a = requireRole(req, "admin");
      project(req.params.id, a.workspaceId);
      db().run("DELETE FROM projects WHERE id = ?", req.params.id);
      return { ok: true };
    });
    r.post<Params>("/api/projects/:id/files", { bodyLimit: 4 * 1024 * 1024 }, async (req) => {
      const a = requireRole(req, "member");
      const p = project(req.params.id, a.workspaceId);
      const f = body(FileInput, req.body);
      const id = newId("f_");
      db().run("INSERT INTO knowledge_files (id, workspace_id, project_id, name, mime, text, tokens) VALUES (?, ?, ?, ?, ?, ?, ?)", id, a.workspaceId, p.id, f.name, f.mime, f.text, estimateTokens(f.text));
      return fileDTO(db().get("SELECT * FROM knowledge_files WHERE id = ?", id)!);
    });
    r.post<Params>("/api/projects/:id/summary", async (req) => {
      const a = requireRole(req, "member");
      const p = project(req.params.id, a.workspaceId);
      const summaries = db()
        .all(
          `SELECT m.title, rv.summary_json FROM meetings m JOIN report_versions rv ON rv.meeting_id = m.id AND rv.is_current = 1
           WHERE m.project_id = ? ORDER BY m.created_at`,
          p.id,
        )
        .map((x) => ({ title: x.title, overview: j.parse<{ overview: string }>(x.summary_json, { overview: "" }).overview }));
      if (!summaries.length) throw new HttpError(400, locale(req) === "zh-TW" ? "此專案還沒有已產生報告的會議" : "No meetings with reports in this project yet");
      const text = await projectRollup(getLlm(a.workspaceId), p.name, p.objective, summaries, locale(req));
      db().run("UPDATE projects SET summary = ? WHERE id = ?", text, p.id);
      return projectDTO(project(p.id, a.workspaceId));
    });
    r.delete<Params>("/api/files/:id", async (req) => {
      const a = requireRole(req, "member");
      db().run("DELETE FROM knowledge_files WHERE id = ? AND workspace_id = ?", req.params.id, a.workspaceId);
      return { ok: true };
    });

    // ---------------- meetings ----------------
    r.get<{ Querystring: { projectId?: string; q?: string; limit?: string } }>("/api/meetings", async (req): Promise<MeetingSummaryDTO[]> => {
      const a = auth(req);
      const where = ["workspace_id = ?"];
      const params: any[] = [a.workspaceId];
      if (req.query.projectId) where.push("project_id = ?"), params.push(req.query.projectId);
      if (req.query.q) {
        where.push("(title LIKE ? OR objective LIKE ? OR id IN (SELECT meeting_id FROM segments WHERE text LIKE ?))");
        const q = `%${req.query.q}%`;
        params.push(q, q, q);
      }
      // members & viewers see their own meetings plus meetings in projects; admins see all
      if (a.role !== "owner" && a.role !== "admin") where.push("(owner_id = ? OR project_id IS NOT NULL)"), params.push(a.user.id);
      const limit = Math.min(200, Number(req.query.limit ?? 50) || 50);
      return db()
        .all(`SELECT * FROM meetings WHERE ${where.join(" AND ")} ORDER BY created_at DESC LIMIT ${limit}`, ...params)
        .map(meetingSummaryDTO);
    });

    r.post("/api/meetings", async (req) => {
      const a = requireRole(req, "member");
      const p = body(MeetingInput, req.body);
      if (p.projectId) project(p.projectId, a.workspaceId);
      const allowed = allowedParticipants(a.workspaceId, a.user.id);
      const participants = (p.participantIds ?? []).filter((id) => allowed.has(id));
      const id = newId("m_");
      db().run(
        `INSERT INTO meetings (id, workspace_id, project_id, owner_id, title, objective, agent_id, language, translate_to, capture_source,
           meet_url, google_event_id, attendees_json, speaker_roles_json, participants_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        a.workspaceId,
        p.projectId ?? null,
        a.user.id,
        p.title ?? "",
        p.objective,
        p.agentId ?? a.user.default_agent_id ?? "agent_general",
        p.language ?? "auto",
        p.translateTo ?? null,
        p.captureSource ?? "tab+mic",
        p.meetUrl ?? null,
        p.googleEventId ?? null,
        j.str(p.attendees ?? []),
        j.str(p.speakerRoles ?? []),
        j.str(participants),
      );
      return meetingDTO(db().get("SELECT * FROM meetings WHERE id = ?", id)!, a);
    });

    r.get<Params>("/api/meetings/:id", async (req) => {
      const a = auth(req);
      return meetingDTO(loadMeeting(req.params.id, a), a);
    });

    r.patch<Params>("/api/meetings/:id", async (req) => {
      const a = auth(req);
      const m = loadMeeting(req.params.id, a, "edit");
      const p = body(MeetingInput.partial(), req.body);
      if (p.projectId) project(p.projectId, a.workspaceId);
      const allowed = allowedParticipants(a.workspaceId, m.owner_id);
      const cols: Record<string, unknown> = {
        title: p.title,
        objective: p.objective,
        agent_id: p.agentId,
        project_id: p.projectId,
        language: p.language,
        translate_to: p.translateTo,
        capture_source: p.captureSource,
        meet_url: p.meetUrl,
        attendees_json: p.attendees && j.str(p.attendees),
        speaker_roles_json: p.speakerRoles && j.str(p.speakerRoles),
        participants_json: p.participantIds && j.str(p.participantIds.filter((x) => allowed.has(x))),
      };
      for (const [col, v] of Object.entries(cols)) if (v !== undefined) db().run(`UPDATE meetings SET ${col} = ? WHERE id = ?`, v as any, m.id);
      return meetingDTO(db().get("SELECT * FROM meetings WHERE id = ?", m.id)!, a);
    });

    r.delete<Params>("/api/meetings/:id", async (req) => {
      const a = auth(req);
      const m = loadMeeting(req.params.id, a, "edit");
      if (isLive(m.id)) throw new HttpError(409, "Stop the meeting first");
      db().run("DELETE FROM meetings WHERE id = ?", m.id);
      return { ok: true };
    });

    r.get<Params>("/api/meetings/:id/transcript", async (req) => {
      const a = auth(req);
      const m = loadMeeting(req.params.id, a);
      return {
        segments: meetingSegments(m, locale(req)),
        speakers: [...speakerMap(m.id, m.owner_id).values()],
        cards: db().all("SELECT * FROM cards WHERE meeting_id = ? ORDER BY created_at", m.id).map(cardDTO),
      };
    });

    r.post<Params>("/api/meetings/:id/files", { bodyLimit: 4 * 1024 * 1024 }, async (req) => {
      const a = auth(req);
      const m = loadMeeting(req.params.id, a, "edit");
      const f = body(FileInput, req.body);
      const id = newId("f_");
      db().run("INSERT INTO knowledge_files (id, workspace_id, meeting_id, name, mime, text, tokens) VALUES (?, ?, ?, ?, ?, ?, ?)", id, a.workspaceId, m.id, f.name, f.mime, f.text, estimateTokens(f.text));
      return fileDTO(db().get("SELECT * FROM knowledge_files WHERE id = ?", id)!);
    });

    r.post<Params>("/api/meetings/:id/speakers", async (req) => {
      const a = auth(req);
      const m = loadMeeting(req.params.id, a, "edit");
      const p = body(z.object({ speakerLabel: z.string().min(1), userId: z.string().nullable().optional(), name: z.string().max(80).nullable().optional(), role: z.string().max(40).nullable().optional() }), req.body);
      if (p.userId && p.userId !== m.owner_id && !allowedParticipants(a.workspaceId, m.owner_id).has(p.userId)) throw new HttpError(403, "That person is not a teammate or friend");
      relabelSpeaker(m, p.speakerLabel, p.userId ?? null, p.name ?? null, p.role ?? null);
      return [...speakerMap(m.id, m.owner_id).values()];
    });

    // ---------------- reports ----------------
    r.get<Params>("/api/meetings/:id/report", async (req) => reportDTO(loadMeeting(req.params.id, auth(req)), locale(req)));

    r.post<Params>("/api/meetings/:id/report", async (req) => {
      const a = auth(req);
      const m = loadMeeting(req.params.id, a, "edit");
      const { focus } = body(z.object({ focus: z.string().max(1000).nullable().optional() }), req.body);
      void generateReport(m.id, locale(req), focus?.trim() || null, a.user.id);
      await new Promise((res) => setTimeout(res, 50));
      return reportDTO(m, locale(req));
    });

    r.post<Params>("/api/meetings/:id/report/restore", async (req) => {
      const a = auth(req);
      const m = loadMeeting(req.params.id, a, "edit");
      const { versionId } = body(z.object({ versionId: z.string() }), req.body);
      if (!db().get("SELECT 1 FROM report_versions WHERE id = ? AND meeting_id = ?", versionId, m.id)) throw new HttpError(404, "Version not found");
      db().tx(() => {
        db().run("UPDATE report_versions SET is_current = 0 WHERE meeting_id = ?", m.id);
        db().run("UPDATE report_versions SET is_current = 1 WHERE id = ?", versionId);
      });
      return reportDTO(m, locale(req));
    });

    r.patch<Params>("/api/followups/:id", async (req) => {
      const a = auth(req);
      const f = db().get("SELECT * FROM followups WHERE id = ?", req.params.id);
      if (!f) throw new HttpError(404, "Not found");
      loadMeeting(f.meeting_id, a, "edit");
      const { done } = body(z.object({ done: z.boolean() }), req.body);
      db().run("UPDATE followups SET done = ? WHERE id = ?", done ? 1 : 0, f.id);
      return { ok: true };
    });

    const exportInput = (req: any) => {
      const a = auth(req);
      const m = loadMeeting(req.params.id, a);
      return { title: m.title || "Ravenote meeting", objective: m.objective, startedAt: m.started_at, durationMs: m.duration_ms, locale: locale(req), report: reportDTO(m, locale(req)) };
    };
    const fname = (t: string, ext: string) => `attachment; filename="corvo-meeting.${ext}"; filename*=UTF-8''${encodeURIComponent(`${t || "corvo-meeting"}.${ext}`)}`;
    r.get<Params>("/api/meetings/:id/export.md", async (req, reply) => {
      const x = exportInput(req);
      reply.header("content-type", "text/markdown; charset=utf-8").header("content-disposition", fname(x.report.summary?.title || x.title, "md"));
      return toMarkdown(x);
    });
    r.get<Params>("/api/meetings/:id/export.docx", async (req, reply) => {
      const x = exportInput(req);
      reply
        .header("content-type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document")
        .header("content-disposition", fname(x.report.summary?.title || x.title, "docx"));
      return toDocx(x);
    });

    // ---------------- share links ----------------
    const shareDTO = (s: any): ShareLinkDTO => ({
      id: s.id,
      token: s.token,
      url: `${config.publicUrl}/share/${s.token}`,
      sections: j.parse(s.sections_json, []),
      createdAt: s.created_at,
      revokedAt: s.revoked_at,
    });
    r.get<Params>("/api/meetings/:id/shares", async (req) => {
      const m = loadMeeting(req.params.id, auth(req), "edit");
      return db().all("SELECT * FROM share_links WHERE meeting_id = ? ORDER BY created_at DESC", m.id).map(shareDTO);
    });
    r.post<Params>("/api/meetings/:id/shares", async (req) => {
      const a = auth(req);
      const m = loadMeeting(req.params.id, a, "edit");
      const { sections } = body(z.object({ sections: z.array(z.enum(SHARE_SECTIONS as [string, ...string[]])).min(1) }), req.body);
      const id = newId("sh_");
      db().run("INSERT INTO share_links (id, token, meeting_id, sections_json, created_by) VALUES (?, ?, ?, ?, ?)", id, newToken(18), m.id, j.str(sections), a.user.id);
      return shareDTO(db().get("SELECT * FROM share_links WHERE id = ?", id));
    });
    r.delete<Params>("/api/shares/:id", async (req) => {
      const a = auth(req);
      const s = db().get("SELECT * FROM share_links WHERE id = ?", req.params.id);
      if (!s) throw new HttpError(404, "Not found");
      loadMeeting(s.meeting_id, a, "edit");
      db().run("UPDATE share_links SET revoked_at = datetime('now') WHERE id = ?", s.id);
      return { ok: true };
    });

    r.post<Params>("/api/meetings/:id/google/participants", async (req) => {
      const a = auth(req);
      const m = loadMeeting(req.params.id, a, "edit");
      const names = await importMeetParticipants(a.user.id, a.workspaceId, m);
      db().run("UPDATE meetings SET attendees_json = ? WHERE id = ?", j.str(names), m.id);
      return { attendees: names };
    });

    // stats only (cheap; used by live view)
    r.get<Params>("/api/meetings/:id/stats", async (req) => computeStats(meetingSegments(loadMeeting(req.params.id, auth(req)), locale(req))));
  });
}
