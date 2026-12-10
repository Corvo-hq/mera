import type { FastifyInstance, FastifyReply } from "fastify";
import { db, j } from "./db";
import { sha256 } from "./crypto";
import { meetingSummaryDTO, projectDTO } from "./dto";
import { meetingSegments, reportDTO } from "./reports";

/**
 * Read-only MCP server (Streamable HTTP transport, JSON responses) so Claude / ChatGPT / other
 * assistants can read the user's meetings, transcripts, reports and projects. Bearer token per user,
 * revocable in Settings → Integrations. Nothing here can modify data.
 */
const TOOLS = [
  {
    name: "list_meetings",
    description: "List the user's recent Ravenote meetings (id, title, objective, date, duration, project).",
    inputSchema: { type: "object", properties: { query: { type: "string", description: "optional text filter" }, limit: { type: "number" } } },
  },
  { name: "get_meeting", description: "Meeting details and the current report (summary, review, follow-ups, speaker stats).", inputSchema: { type: "object", properties: { meeting_id: { type: "string" } }, required: ["meeting_id"] } },
  { name: "get_transcript", description: "Full transcript of a meeting with speaker names and timestamps.", inputSchema: { type: "object", properties: { meeting_id: { type: "string" } }, required: ["meeting_id"] } },
  { name: "list_projects", description: "List projects with objectives and roll-up summaries.", inputSchema: { type: "object", properties: {} } },
  { name: "search_transcripts", description: "Search transcript lines across the user's meetings.", inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } },
] as const;

function userForToken(header: string | undefined) {
  const tok = header?.replace(/^Bearer\s+/i, "").trim();
  if (!tok) return null;
  const t = db().get("SELECT * FROM mcp_tokens WHERE token_hash = ? AND revoked_at IS NULL", sha256(tok));
  if (!t) return null;
  db().run("UPDATE mcp_tokens SET last_used_at = datetime('now') WHERE id = ?", t.id);
  const user = db().get("SELECT * FROM users WHERE id = ?", t.user_id);
  const m = user && db().get("SELECT workspace_id FROM workspace_members WHERE user_id = ? ORDER BY created_at LIMIT 1", user.id);
  return user && m ? { user, workspaceId: m.workspace_id as string } : null;
}

const fmt = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

function callTool(name: string, args: Record<string, any>, ctx: { user: any; workspaceId: string }): string {
  const own = (id: string) => {
    const m = db().get("SELECT * FROM meetings WHERE id = ? AND owner_id = ?", id, ctx.user.id);
    if (!m) throw new Error("Meeting not found");
    return m;
  };
  switch (name) {
    case "list_meetings": {
      const q = args.query ? `%${args.query}%` : "%";
      const rows = db().all(
        "SELECT * FROM meetings WHERE owner_id = ? AND (title LIKE ? OR objective LIKE ?) ORDER BY created_at DESC LIMIT ?",
        ctx.user.id,
        q,
        q,
        Math.min(100, Number(args.limit) || 20),
      );
      return JSON.stringify(rows.map(meetingSummaryDTO), null, 1);
    }
    case "get_meeting": {
      const m = own(String(args.meeting_id));
      const rep = reportDTO(m, ctx.user.locale);
      return JSON.stringify({ meeting: meetingSummaryDTO(m), summary: rep.summary, review: rep.review, followups: rep.followups, stats: rep.stats }, null, 1);
    }
    case "get_transcript": {
      const m = own(String(args.meeting_id));
      return meetingSegments(m, ctx.user.locale)
        .map((s) => `[${fmt(s.startMs)}] ${s.speakerName}: ${s.text}${s.translation ? `\n    ↳ ${s.translation}` : ""}`)
        .join("\n");
    }
    case "list_projects":
      return JSON.stringify(db().all("SELECT * FROM projects WHERE workspace_id = ?", ctx.workspaceId).map(projectDTO), null, 1);
    case "search_transcripts": {
      const rows = db().all(
        `SELECT s.meeting_id, s.start_ms, s.text, m.title FROM segments s JOIN meetings m ON m.id = s.meeting_id
         WHERE m.owner_id = ? AND s.text LIKE ? ORDER BY m.created_at DESC LIMIT 50`,
        ctx.user.id,
        `%${String(args.query)}%`,
      );
      return rows.map((r) => `${r.title} (${r.meeting_id}) [${fmt(r.start_ms)}] ${r.text}`).join("\n") || "No matches.";
    }
    default:
      throw new Error(`Unknown tool ${name}`);
  }
}

export async function mcpRoutes(app: FastifyInstance) {
  const unauthorized = (reply: FastifyReply) =>
    reply.code(401).header("www-authenticate", 'Bearer realm="ravenote"').send({ error: "Missing or revoked Ravenote MCP token" });

  app.get("/mcp", async (_req, reply) => reply.code(405).header("allow", "POST").send({ error: "Use POST (JSON-RPC)" }));

  app.post("/mcp", async (req, reply) => {
    const ctx = userForToken(req.headers.authorization);
    if (!ctx) return unauthorized(reply);
    const handle = (msg: any) => {
      const { id, method, params } = msg ?? {};
      const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });
      const err = (code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });
      if (id === undefined || id === null) return null; // notification (e.g. notifications/initialized)
      try {
        switch (method) {
          case "initialize":
            return ok({
              protocolVersion: params?.protocolVersion ?? "2025-06-18",
              capabilities: { tools: { listChanged: false } },
              serverInfo: { name: "ravenote", version: "0.1.0" },
              instructions: "Read-only access to the user's Ravenote meetings, transcripts, reports and projects.",
            });
          case "ping":
            return ok({});
          case "tools/list":
            return ok({ tools: TOOLS.map((t) => ({ ...t, annotations: { readOnlyHint: true } })) });
          case "tools/call": {
            const text = callTool(params?.name, params?.arguments ?? {}, ctx);
            return ok({ content: [{ type: "text", text }], isError: false });
          }
          default:
            return err(-32601, `Method not found: ${method}`);
        }
      } catch (e) {
        if (method === "tools/call") return ok({ content: [{ type: "text", text: (e as Error).message }], isError: true });
        return err(-32603, (e as Error).message);
      }
    };
    const payload = req.body as any;
    if (Array.isArray(payload)) {
      const out = payload.map(handle).filter(Boolean);
      return out.length ? reply.send(out) : reply.code(202).send();
    }
    const out = handle(payload);
    return out ? reply.send(out) : reply.code(202).send();
  });
}

export const _test = { callTool, TOOLS, j };
