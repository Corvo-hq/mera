import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { McpTokenDTO, ProviderId, ProvidersResponse, TestResultDTO } from "@mera/shared";
import { auth, HttpError, requireAuth, requireRole } from "../auth";
import { db } from "../db";
import { newId, newToken, sha256 } from "../crypto";
import { getSettings, getProviderConfig, PROVIDERS, providerStatuses as allStatuses, saveProviderConfig, updateSettings } from "../providers/registry";
import { googleManaged } from "../providers/google";

/** What a workspace can set up: Google only when the server has not set it up itself. */
const providerStatuses = (workspaceId: string) => allStatuses(workspaceId).filter((p) => p.id !== "google" || !googleManaged());
import { getAsr } from "../asr";
import { llmFromConfig } from "../llm";
import { builtinEmbedder } from "../voice/embedders";
import { PyannoteClient } from "../voice/pyannote";
import { deeplTest } from "../translation";
import { usageFor } from "../usage";
import { body, type Params } from "./util";
import { runPreflight } from "../preflight";

export async function testProvider(workspaceId: string, id: ProviderId): Promise<string> {
  const cfg = getProviderConfig(workspaceId, id) ?? {};
  switch (id) {
    case "local":
      return getAsr(id)!.test(cfg);
    case "deepgram":
    case "soniox":
    case "speechmatics":
    case "mock":
      if (id !== "mock" && !cfg.apiKey) throw new Error("No API key saved");
      return getAsr(id)!.test(cfg);
    case "webspeech":
      return "OK: runs in the browser (Chrome/Edge), no key, no diarization";
    case "builtin":
      return builtinEmbedder(cfg).test();
    case "pyannote": {
      if (!cfg.apiKey) throw new Error("No API key saved");
      const r = await new PyannoteClient(cfg.apiKey).test();
      return `OK: ${r.message || r.status}`;
    }
    case "aigateway":
      if (!cfg.apiKey && !process.env.AI_GATEWAY_API_KEY) throw new Error("No API key saved (or set AI_GATEWAY_API_KEY)");
      return llmFromConfig(id, cfg).test();
    case "anthropic":
    case "openai":
      if (!cfg.apiKey) throw new Error("No API key saved");
      return llmFromConfig(id, cfg).test();
    case "claudecode":
    case "codex":
      return llmFromConfig(id, cfg).test();
    case "deepl":
      if (!cfg.apiKey) throw new Error("No API key saved");
      return deeplTest(cfg.apiKey);
    case "google":
      if (!cfg.clientId || !cfg.clientSecret) throw new Error("Client ID and secret are required");
      return "Saved. Use Settings → Integrations → Connect Google to finish (OAuth).";
    default:
      throw new Error("Unknown provider");
  }
}

export async function settingsRoutes(app: FastifyInstance) {
  app.register(async (r) => {
    r.addHook("preHandler", requireAuth);

    r.get<{ Querystring: { translateTo?: string } }>("/api/preflight", async (req) => {
      const a = auth(req);
      return { checks: await runPreflight(a.workspaceId, a.user.id, testProvider, { translateTo: req.query.translateTo || null }) };
    });

    r.get("/api/settings/providers", async (req): Promise<ProvidersResponse> => {
      const a = auth(req);
      return { settings: getSettings(a.workspaceId), providers: providerStatuses(a.workspaceId) };
    });

    r.put<Params>("/api/settings/providers/:id", async (req) => {
      const a = requireRole(req, "admin");
      const id = req.params.id as ProviderId;
      if (!PROVIDERS.some((p) => p.id === id)) throw new HttpError(404, "Unknown provider");
      const { values } = body(z.object({ values: z.record(z.string(), z.string().max(4000)) }), req.body);
      saveProviderConfig(a.workspaceId, id, values);
      return { settings: getSettings(a.workspaceId), providers: providerStatuses(a.workspaceId) };
    });

    r.post<Params>("/api/settings/providers/:id/test", async (req): Promise<TestResultDTO> => {
      const a = requireRole(req, "admin");
      const t0 = Date.now();
      try {
        const message = await testProvider(a.workspaceId, req.params.id as ProviderId);
        return { ok: true, message, latencyMs: Date.now() - t0 };
      } catch (e) {
        return { ok: false, message: (e as Error).message, latencyMs: Date.now() - t0 };
      }
    });

    r.patch("/api/settings/workspace", async (req) => {
      const a = requireRole(req, "admin");
      const p = body(
        z.object({
          asr: z.enum(["local", "deepgram", "soniox", "speechmatics", "webspeech", "mock"]).optional(),
          voiceprint: z.enum(["builtin", "pyannote", "mock", "none"]).optional(),
          llm: z.enum(["aigateway", "anthropic", "openai", "claudecode", "codex", "mock"]).optional(),
          translation: z.enum(["llm", "asr", "deepl", "none"]).optional(),
          speakerThreshold: z.number().min(0).max(1).optional(),
          speakerMinSeconds: z.number().min(1).max(30).optional(),
          liveCards: z.boolean().optional(),
          postMeetingIdentify: z.boolean().optional(),
          postMeetingAnalysis: z.boolean().optional(),
          audioRetention: z.enum(["delete", "7d", "30d", "keep"]).optional(),
          allowedEmailDomains: z.string().max(500).optional(),
        }),
        req.body,
      );
      return { settings: updateSettings(a.workspaceId, p), providers: providerStatuses(a.workspaceId) };
    });

    // ---------------- vocabulary ----------------
    r.get("/api/vocabulary", async (req) => db().all("SELECT id, term FROM vocabulary WHERE workspace_id = ? ORDER BY term", auth(req).workspaceId));
    r.post("/api/vocabulary", async (req) => {
      const a = requireRole(req, "member");
      const { term } = body(z.object({ term: z.string().trim().min(1).max(80) }), req.body);
      if (db().get("SELECT COUNT(*) n FROM vocabulary WHERE workspace_id = ?", a.workspaceId)!.n >= 500) throw new HttpError(400, "Vocabulary limit (500) reached");
      const id = newId("v_");
      db().run("INSERT INTO vocabulary (id, workspace_id, term) VALUES (?, ?, ?)", id, a.workspaceId, term);
      return { id, term };
    });
    r.delete<Params>("/api/vocabulary/:id", async (req) => {
      const a = requireRole(req, "member");
      db().run("DELETE FROM vocabulary WHERE id = ? AND workspace_id = ?", req.params.id, a.workspaceId);
      return { ok: true };
    });

    // ---------------- MCP tokens ----------------
    r.get("/api/mcp/tokens", async (req): Promise<McpTokenDTO[]> =>
      db()
        .all("SELECT * FROM mcp_tokens WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC", auth(req).user.id)
        .map((t) => ({ id: t.id, name: t.name, createdAt: t.created_at, lastUsedAt: t.last_used_at })),
    );
    r.post("/api/mcp/tokens", async (req): Promise<McpTokenDTO> => {
      const a = auth(req);
      const { name } = body(z.object({ name: z.string().min(1).max(60) }), req.body);
      const token = `mera_${newToken(24)}`;
      const id = newId("mt_");
      db().run("INSERT INTO mcp_tokens (id, user_id, name, token_hash) VALUES (?, ?, ?, ?)", id, a.user.id, name, sha256(token));
      return { id, name, createdAt: new Date().toISOString(), lastUsedAt: null, token };
    });
    r.delete<Params>("/api/mcp/tokens/:id", async (req) => {
      db().run("UPDATE mcp_tokens SET revoked_at = datetime('now') WHERE id = ? AND user_id = ?", req.params.id, auth(req).user.id);
      return { ok: true };
    });

    r.get("/api/usage", async (req) => usageFor(auth(req).user.id));
  });
}
