import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { FriendDTO, InviteDTO, MemberDTO, SessionDTO, SignInMethodsDTO, VoiceprintDTO } from "@mera/shared";
import { ENROLL_PASSAGES, REFERRAL_SOURCES } from "@mera/shared";
import { auth, endSession, HttpError, requireAuth, requireRole, startEmailLogin, startSession, verifyEmailCode } from "../auth";
import { db, j } from "../db";
import { encrypt, newId } from "../crypto";
import { meDTO, userPrefs } from "../dto";
import { isConfigured } from "../providers/registry";
import { googleAvailable } from "../providers/google";
import { liveEmbedder, pyannoteClient } from "../voice";
import { bufferToInt16, concatInt16, rms, voicedOnly, SAMPLE_RATE } from "../voice/audio";
import { averageEmbeddings } from "../voice/matching";
import { body, type Params } from "./util";

const MAX_VOICEPRINTS = 5;

function voiceprintRowDTO(r: Record<string, any>): VoiceprintDTO {
  return { id: r.id, language: r.language ?? "zh-TW", provider: r.provider, dims: r.dims, sampleSeconds: r.sample_seconds, createdAt: r.created_at, hasPyannote: !!r.pyannote_enc };
}

function voiceprintsOf(userId: string): VoiceprintDTO[] {
  return db().all("SELECT * FROM voiceprints WHERE user_id = ? ORDER BY created_at DESC", userId).map(voiceprintRowDTO);
}

const PrefsInput = z
  .object({
    aiLanguage: z.enum(["auto", "zh-TW", "en"]),
    defaultTranslateTo: z.enum(["zh-TW", "en"]).nullable(),
    suggestions: z.boolean(),
    suggestionFrequency: z.enum(["restrained", "moderate", "proactive"]),
    autoSummary: z.boolean(),
    autoReview: z.boolean(),
    defaultCapture: z.enum(["tab+mic", "mic"]),
  })
  .partial();

export async function accountRoutes(app: FastifyInstance) {
  // ---------------- auth ----------------
  app.get("/api/auth/providers", async () => {
    const w = db().get("SELECT id FROM workspaces ORDER BY created_at LIMIT 1");
    return { email: true, google: googleAvailable(w?.id ?? null) };
  });

  app.post("/api/auth/email/start", async (req) => {
    const { email } = body(z.object({ email: z.string().email() }), req.body);
    const r = await startEmailLogin(email, (m) => req.log.info(m));
    return { ok: true, ...r };
  });

  app.post("/api/auth/email/verify", async (req, reply) => {
    const { email, code } = body(z.object({ email: z.string().email(), code: z.string().min(4) }), req.body);
    const user = verifyEmailCode(email, code);
    startSession(reply, user.id, req);
    const m = db().get("SELECT workspace_id, role FROM workspace_members WHERE user_id = ? ORDER BY created_at LIMIT 1", user.id)!;
    return meDTO({ user, workspaceId: m.workspace_id, role: m.role });
  });

  app.post("/api/auth/logout", async (req, reply) => {
    endSession(req, reply);
    return { ok: true };
  });

  // ---------------- me ----------------
  app.register(async (r) => {
    r.addHook("preHandler", requireAuth);

    r.get("/api/me", async (req) => meDTO(auth(req)));

    r.patch("/api/me", async (req) => {
      const a = auth(req);
      const p = body(
        z.object({
          name: z.string().min(1).max(80).optional(),
          username: z.string().regex(/^[a-z0-9_.-]{3,32}$/).optional(),
          locale: z.enum(["zh-TW", "en"]).optional(),
          theme: z.enum(["light", "system", "dark"]).optional(),
          timezone: z.string().max(64).optional(),
          defaultAgentId: z.string().nullable().optional(),
          onboarded: z.boolean().optional(),
          // null (left empty) clears it: the column holds "" for none
          jobTitle: z.string().max(80).nullable().optional().transform((v) => (v === null ? "" : v)),
          referralSource: z.enum(REFERRAL_SOURCES).nullable().optional(),
          // small, client-resized image as a data URL (the browser downsizes uploads to 256 px)
          avatarUrl: z
            .string()
            .max(700_000)
            .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/)
            .nullable()
            .optional(),
          prefs: PrefsInput.optional(),
        }),
        req.body,
      );
      if (p.username && db().get("SELECT 1 FROM users WHERE username = ? AND id != ?", p.username, a.user.id)) throw new HttpError(409, "Username is taken", "username_taken");
      const sets: string[] = [];
      const vals: any[] = [];
      const map: Record<string, string> = {
        name: "name",
        username: "username",
        locale: "locale",
        theme: "theme",
        timezone: "timezone",
        defaultAgentId: "default_agent_id",
        jobTitle: "job_title",
        referralSource: "referral_source",
        avatarUrl: "avatar_url",
      };
      for (const [k, col] of Object.entries(map))
        if ((p as any)[k] !== undefined) {
          sets.push(`${col} = ?`);
          vals.push((p as any)[k]);
        }
      if (p.prefs) {
        sets.push("prefs_json = ?");
        vals.push(JSON.stringify({ ...userPrefs(a.user), ...p.prefs }));
      }
      if (p.onboarded !== undefined) sets.push(p.onboarded ? "onboarded_at = COALESCE(onboarded_at, datetime('now'))" : "onboarded_at = NULL");
      if (sets.length) db().run(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`, ...vals, a.user.id);
      a.user = db().get("SELECT * FROM users WHERE id = ?", a.user.id)!;
      return meDTO(a);
    });

    r.delete("/api/me", async (req, reply) => {
      const a = auth(req);
      const owned = db().all("SELECT workspace_id FROM workspace_members WHERE user_id = ? AND role = 'owner'", a.user.id);
      for (const w of owned) {
        const others = db().get("SELECT COUNT(*) n FROM workspace_members WHERE workspace_id = ? AND user_id != ?", w.workspace_id, a.user.id)!.n;
        if (others > 0 && !db().get("SELECT 1 FROM workspace_members WHERE workspace_id = ? AND role = 'owner' AND user_id != ?", w.workspace_id, a.user.id))
          throw new HttpError(409, "Transfer ownership of your workspace before deleting your account", "owner_required");
        if (others === 0) db().run("DELETE FROM workspaces WHERE id = ?", w.workspace_id);
      }
      endSession(req, reply);
      db().run("DELETE FROM users WHERE id = ?", a.user.id);
      return { ok: true };
    });

    // ---------------- voiceprint ----------------
    r.get("/api/voiceprints", async (req) => {
      const list = voiceprintsOf(auth(req).user.id);
      return { voiceprints: list, voiceprint: list[0] ?? null, max: MAX_VOICEPRINTS };
    });
    r.get("/api/voiceprints/passages", async () => ENROLL_PASSAGES);

    r.post("/api/voiceprints/enroll", { bodyLimit: 20 * 1024 * 1024 }, async (req) => {
      const a = auth(req);
      const p = body(
        z.object({
          consent: z.literal(true),
          sampleRate: z.literal(16000).default(16000),
          samples: z.array(z.string()).min(1).max(5),
          language: z.enum(["zh-TW", "en"]).optional(),
          /** replace this voiceprint instead of adding another */
          replaceId: z.string().optional(),
        }),
        req.body,
      );
      const language = p.language ?? a.user.locale ?? "zh-TW";
      // one voiceprint per language: recording a language again replaces that one
      if (!p.replaceId) p.replaceId = db().get("SELECT id FROM voiceprints WHERE user_id = ? AND language = ?", a.user.id, language)?.id;
      const count = db().get("SELECT COUNT(*) n FROM voiceprints WHERE user_id = ?", a.user.id)!.n;
      if (!p.replaceId && count >= MAX_VOICEPRINTS) throw new HttpError(400, `You can keep up to ${MAX_VOICEPRINTS} voiceprints. Delete one first.`, "too_many");
      const clips = p.samples.map((b64) => bufferToInt16(Buffer.from(b64, "base64")));
      const voiced = clips.map((c) => voicedOnly(c));
      const seconds = voiced.reduce((n, c) => n + c.length, 0) / SAMPLE_RATE;
      if (seconds < 6) throw new HttpError(400, "Not enough clear speech was captured. Please read the passages again closer to the microphone.", "too_short");
      if (clips.every((c) => rms(c) < 0.005)) throw new HttpError(400, "The recording is silent. Check your microphone.", "silent");

      const embedder = liveEmbedder(a.workspaceId);
      const py = pyannoteClient(a.workspaceId);
      if (!embedder && !py) throw new HttpError(400, "No voiceprint provider is configured (Settings → Providers → Voiceprint).", "no_provider");
      let embedding: number[] = [];
      if (embedder) embedding = averageEmbeddings(await Promise.all(voiced.filter((c) => c.length > SAMPLE_RATE).map((c) => embedder.embed(c))));
      let pyannote: string | null = null;
      if (py) pyannote = await py.voiceprint(concatInt16(voiced));
      // The voice sample itself is discarded here: only the vector (and the pyannote voiceprint string) is stored.
      if (p.replaceId) db().run("DELETE FROM voiceprints WHERE id = ? AND user_id = ?", p.replaceId, a.user.id);
      const vpId = newId("vp_");
      db().run(
        `INSERT INTO voiceprints (id, user_id, language, provider, embedding_enc, dims, pyannote_enc, sample_seconds, consent_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
        vpId,
        a.user.id,
        language,
        embedder?.id ?? "pyannote",
        embedding.length ? encrypt(j.str(embedding)) : null,
        embedding.length,
        pyannote ? encrypt(pyannote) : null,
        Math.round(seconds * 10) / 10,
      );
      return { voiceprint: voiceprintRowDTO(db().get("SELECT * FROM voiceprints WHERE id = ?", vpId)!) };
    });

    r.delete("/api/voiceprints", async (req) => {
      db().run("DELETE FROM voiceprints WHERE user_id = ?", auth(req).user.id);
      return { ok: true };
    });

    r.delete<Params>("/api/voiceprints/:id", async (req) => {
      const res = db().run("DELETE FROM voiceprints WHERE id = ? AND user_id = ?", req.params.id, auth(req).user.id);
      if (!res.changes) throw new HttpError(404, "Voiceprint not found");
      return { ok: true };
    });

    // ---------------- account & security ----------------
    r.get("/api/auth/methods", async (req): Promise<SignInMethodsDTO> => {
      const a = auth(req);
      const g = db().get("SELECT email FROM google_tokens WHERE user_id = ?", a.user.id);
      return { email: a.user.email, google: { available: googleAvailable(a.workspaceId), connectedEmail: g ? (g.email ?? a.user.email) : null } };
    });

    r.get("/api/sessions", async (req): Promise<SessionDTO[]> => {
      const a = auth(req);
      return db()
        .all("SELECT * FROM sessions WHERE user_id = ? AND expires_at > datetime('now') ORDER BY COALESCE(last_seen_at, created_at) DESC", a.user.id)
        .map((s) => ({ id: s.id, userAgent: s.user_agent ?? "", ip: s.ip ?? "", createdAt: s.created_at, lastSeenAt: s.last_seen_at, current: s.id === a.sessionId }));
    });

    r.delete<Params>("/api/sessions/:id", async (req) => {
      const a = auth(req);
      if (req.params.id === a.sessionId) throw new HttpError(400, "Use sign out to end the current session");
      db().run("DELETE FROM sessions WHERE id = ? AND user_id = ?", req.params.id, a.user.id);
      return { ok: true };
    });

    r.post("/api/sessions/revoke-others", async (req) => {
      const a = auth(req);
      const res = db().run("DELETE FROM sessions WHERE user_id = ? AND id != ?", a.user.id, a.sessionId ?? "");
      return { ok: true, revoked: Number(res.changes) };
    });

    // ---------------- workspace & RBAC ----------------
    r.get("/api/workspace/members", async (req): Promise<MemberDTO[]> => {
      const a = auth(req);
      return db()
        .all(
          `SELECT u.id, u.name, u.email, u.username, m.role, m.created_at, (SELECT 1 FROM voiceprints v WHERE v.user_id = u.id) hv
           FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? ORDER BY m.created_at`,
          a.workspaceId,
        )
        .map((x) => ({ userId: x.id, name: x.name, email: x.email, username: x.username, role: x.role, hasVoiceprint: !!x.hv, joinedAt: x.created_at }));
    });

    r.patch<Params<"userId">>("/api/workspace/members/:userId", async (req) => {
      const a = requireRole(req, "admin");
      const { role } = body(z.object({ role: z.enum(["owner", "admin", "member", "viewer"]) }), req.body);
      const target = db().get("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?", a.workspaceId, req.params.userId);
      if (!target) throw new HttpError(404, "Member not found");
      if ((role === "owner" || target.role === "owner") && a.role !== "owner") throw new HttpError(403, "Only an owner can grant or remove the owner role");
      if (target.role === "owner" && role !== "owner") {
        const owners = db().get("SELECT COUNT(*) n FROM workspace_members WHERE workspace_id = ? AND role = 'owner'", a.workspaceId)!.n;
        if (owners <= 1) throw new HttpError(409, "A workspace needs at least one owner");
      }
      db().run("UPDATE workspace_members SET role = ? WHERE workspace_id = ? AND user_id = ?", role, a.workspaceId, req.params.userId);
      return { ok: true };
    });

    r.delete<Params<"userId">>("/api/workspace/members/:userId", async (req) => {
      const a = requireRole(req, "admin");
      const target = db().get("SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?", a.workspaceId, req.params.userId);
      if (!target) throw new HttpError(404, "Member not found");
      if (target.role === "owner") throw new HttpError(403, "Owners cannot be removed; change their role first");
      db().run("DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?", a.workspaceId, req.params.userId);
      return { ok: true };
    });

    r.get("/api/workspace/invites", async (req): Promise<InviteDTO[]> => {
      const a = requireRole(req, "admin");
      return db().all("SELECT * FROM invites WHERE workspace_id = ? ORDER BY created_at DESC", a.workspaceId).map((i) => ({ id: i.id, email: i.email, role: i.role, createdAt: i.created_at }));
    });

    r.post("/api/workspace/invites", async (req): Promise<InviteDTO> => {
      const a = requireRole(req, "admin");
      const p = body(z.object({ email: z.string().email(), role: z.enum(["admin", "member", "viewer"]) }), req.body);
      const email = p.email.toLowerCase();
      const existingUser = db().get("SELECT id FROM users WHERE email = ?", email);
      if (existingUser && db().get("SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ?", a.workspaceId, existingUser.id))
        throw new HttpError(409, "Already a member");
      const id = newId("inv_");
      db().run("INSERT INTO invites (id, workspace_id, email, role) VALUES (?, ?, ?, ?)", id, a.workspaceId, email, p.role);
      req.log.info(`[invite] ${email} invited as ${p.role}; they join on first sign-in`);
      return { id, email, role: p.role, createdAt: new Date().toISOString() };
    });

    r.delete<Params>("/api/workspace/invites/:id", async (req) => {
      const a = requireRole(req, "admin");
      db().run("DELETE FROM invites WHERE id = ? AND workspace_id = ?", req.params.id, a.workspaceId);
      return { ok: true };
    });

    r.patch("/api/workspace", async (req) => {
      const a = requireRole(req, "owner");
      const { name } = body(z.object({ name: z.string().min(1).max(80) }), req.body);
      db().run("UPDATE workspaces SET name = ? WHERE id = ?", name, a.workspaceId);
      return meDTO(a);
    });

    // ---------------- friends ----------------
    r.get("/api/friends", async (req): Promise<FriendDTO[]> => {
      const me = auth(req).user.id;
      const rows = db().all(
        `SELECT f.user_id, f.friend_id, f.status, u.id uid, u.name, u.username, (SELECT 1 FROM voiceprints v WHERE v.user_id = u.id) hv
         FROM friends f JOIN users u ON u.id = CASE WHEN f.user_id = ? THEN f.friend_id ELSE f.user_id END
         WHERE f.user_id = ? OR f.friend_id = ?`,
        me,
        me,
        me,
      );
      return rows.map((x) => ({
        userId: x.uid,
        name: x.name,
        username: x.username,
        hasVoiceprint: x.status === "accepted" && !!x.hv,
        status: x.status === "accepted" ? "accepted" : x.user_id === me ? "outgoing" : "incoming",
      }));
    });

    r.post("/api/friends", async (req) => {
      const me = auth(req).user.id;
      const { username } = body(z.object({ username: z.string().min(1) }), req.body);
      const u = db().get("SELECT id FROM users WHERE username = ?", username.replace(/^@/, "").toLowerCase());
      if (!u) throw new HttpError(404, "No user with that username");
      if (u.id === me) throw new HttpError(400, "You can't add yourself");
      const reverse = db().get("SELECT status FROM friends WHERE user_id = ? AND friend_id = ?", u.id, me);
      if (reverse) {
        db().run("UPDATE friends SET status = 'accepted' WHERE user_id = ? AND friend_id = ?", u.id, me);
        return { ok: true, status: "accepted" };
      }
      db().run("INSERT OR IGNORE INTO friends (user_id, friend_id, status) VALUES (?, ?, 'pending')", me, u.id);
      return { ok: true, status: "outgoing" };
    });

    r.post<Params<"userId">>("/api/friends/:userId/accept", async (req) => {
      const me = auth(req).user.id;
      const res = db().run("UPDATE friends SET status = 'accepted' WHERE user_id = ? AND friend_id = ?", req.params.userId, me);
      if (!res.changes) throw new HttpError(404, "No pending request");
      return { ok: true };
    });

    r.delete<Params<"userId">>("/api/friends/:userId", async (req) => {
      const me = auth(req).user.id;
      db().run("DELETE FROM friends WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)", me, req.params.userId, req.params.userId, me);
      return { ok: true };
    });
  });
}

export { startSession };
