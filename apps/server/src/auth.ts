import type { FastifyReply, FastifyRequest } from "fastify";
import nodemailer from "nodemailer";
import type { WorkspaceRole } from "@mera/shared";
import { roleAtLeast } from "@mera/shared";
import { config } from "./config";
import { db, type Row } from "./db";
import { newId, newToken, sha256 } from "./crypto";
import { getSettings } from "./providers/registry";

export const SESSION_COOKIE = "mera_session";
const SESSION_DAYS = 30;

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message);
  }
}

export interface AuthCtx {
  user: Row;
  workspaceId: string;
  role: WorkspaceRole;
  /** sha256 of the session cookie (the sessions row id) */
  sessionId?: string;
}

declare module "fastify" {
  interface FastifyRequest {
    auth?: AuthCtx;
  }
}

export function authFromToken(token: string | undefined): AuthCtx | null {
  if (!token) return null;
  const sid = sha256(token);
  const s = db().get("SELECT user_id, last_seen_at FROM sessions WHERE id = ? AND expires_at > datetime('now')", sid);
  if (!s) return null;
  if (!s.last_seen_at || Date.parse(s.last_seen_at + "Z") < Date.now() - 5 * 60_000) db().run("UPDATE sessions SET last_seen_at = datetime('now') WHERE id = ?", sid);
  const user = db().get("SELECT * FROM users WHERE id = ?", s.user_id);
  if (!user) return null;
  const m = db().get("SELECT workspace_id, role FROM workspace_members WHERE user_id = ? ORDER BY created_at LIMIT 1", user.id);
  if (!m) return null;
  return { user, workspaceId: m.workspace_id, role: m.role, sessionId: sid };
}

export async function requireAuth(req: FastifyRequest) {
  const a = authFromToken(req.cookies?.[SESSION_COOKIE]);
  if (!a) throw new HttpError(401, "Not signed in", "unauthenticated");
  req.auth = a;
}

export function auth(req: FastifyRequest): AuthCtx {
  if (!req.auth) throw new HttpError(401, "Not signed in", "unauthenticated");
  return req.auth;
}

export function requireRole(req: FastifyRequest, min: WorkspaceRole) {
  const a = auth(req);
  if (!roleAtLeast(a.role, min)) throw new HttpError(403, `Requires ${min} role`, "forbidden");
  return a;
}

/** Create a signed-in session row and return its secret token (the cookie value). */
export function issueSession(userId: string, userAgent: string, ip: string): string {
  const token = newToken(32);
  db().run(
    "INSERT INTO sessions (id, user_id, expires_at, user_agent, ip, last_seen_at) VALUES (?, ?, datetime('now', ?), ?, ?, datetime('now'))",
    sha256(token),
    userId,
    `+${SESSION_DAYS} days`,
    userAgent.slice(0, 300),
    ip,
  );
  return token;
}

export function startSession(reply: FastifyReply, userId: string, req?: FastifyRequest) {
  const token = issueSession(userId, String(req?.headers["user-agent"] ?? ""), req?.ip ?? "");
  reply.setCookie(SESSION_COOKIE, token, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: config.publicUrl.startsWith("https://"),
    maxAge: SESSION_DAYS * 86400,
  });
}

export function endSession(req: FastifyRequest, reply: FastifyReply) {
  const t = req.cookies?.[SESSION_COOKIE];
  if (t) db().run("DELETE FROM sessions WHERE id = ?", sha256(t));
  reply.clearCookie(SESSION_COOKIE, { path: "/" });
}

function uniqueUsername(email: string): string {
  const base = email.split("@")[0].toLowerCase().replace(/[^a-z0-9_.-]/g, "").slice(0, 24) || "user";
  let name = base;
  for (let i = 2; db().get("SELECT 1 FROM users WHERE username = ?", name); i++) name = `${base}${i}`;
  return name;
}

/**
 * Find or create the user for a verified email, and make sure they belong to a workspace:
 * pending invite → that workspace/role; first user ever → owner of a new workspace named after them;
 * email domain allowed by an existing workspace → member; otherwise → owner of a personal workspace.
 */
export function ensureUser(emailRaw: string, profile: { name?: string; avatarUrl?: string | null; locale?: string } = {}): Row {
  const email = emailRaw.trim().toLowerCase();
  let user = db().get("SELECT * FROM users WHERE email = ?", email);
  if (!user) {
    const id = newId("u_");
    const locale = profile.locale?.startsWith("zh") ? "zh-TW" : profile.locale?.startsWith("en") ? "en" : "zh-TW";
    db().run(
      "INSERT INTO users (id, email, name, username, avatar_url, locale) VALUES (?, ?, ?, ?, ?, ?)",
      id,
      email,
      profile.name ?? email.split("@")[0],
      uniqueUsername(email),
      profile.avatarUrl ?? null,
      locale,
    );
    user = db().get("SELECT * FROM users WHERE id = ?", id)!;
  }
  const member = db().get("SELECT 1 FROM workspace_members WHERE user_id = ?", user.id);
  if (!member) {
    const invite = db().get("SELECT * FROM invites WHERE email = ? ORDER BY created_at DESC LIMIT 1", email);
    if (invite) {
      db().run("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, ?)", invite.workspace_id, user.id, invite.role);
      db().run("DELETE FROM invites WHERE email = ?", email);
    } else {
      const domain = email.split("@")[1];
      const ws = db()
        .all("SELECT id FROM workspaces ORDER BY created_at")
        .find((w) =>
          getSettings(w.id)
            .allowedEmailDomains.split(",")
            .map((d) => d.trim().toLowerCase())
            .filter(Boolean)
            .includes(domain),
        );
      if (ws) db().run("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, 'member')", ws.id, user.id);
      else {
        const first = !db().get("SELECT 1 FROM workspaces");
        const wsId = newId("w_");
        db().run("INSERT INTO workspaces (id, name) VALUES (?, ?)", wsId, `${user.name}'s workspace`);
        db().run("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, 'owner')", wsId, user.id);
      }
    }
  }
  return user;
}

// ---------- email codes ----------
const CODE_TTL_MS = 10 * 60 * 1000;

let transport: nodemailer.Transporter | null = null;
async function sendMail(to: string, subject: string, text: string) {
  if (!config.smtp.url) return false;
  transport ??= nodemailer.createTransport(config.smtp.url);
  await transport.sendMail({ from: config.smtp.from, to, subject, text });
  return true;
}

export async function startEmailLogin(emailRaw: string, log: (m: string) => void): Promise<{ devCode?: string }> {
  const email = emailRaw.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, "Invalid email");
  const code = String(Math.floor(100000 + Math.random() * 900000));
  db().run(
    `INSERT INTO email_codes (email, code_hash, expires_at, attempts) VALUES (?, ?, ?, 0)
     ON CONFLICT(email) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0`,
    email,
    sha256(`${email}:${code}`),
    Date.now() + CODE_TTL_MS,
  );
  const sent = await sendMail(email, `Mera sign-in code: ${code}`, `Your Mera sign-in code is ${code}. It expires in 10 minutes.`).catch((e) => {
    log(`[auth] SMTP failed: ${e.message}`);
    return false;
  });
  if (!sent) log(`[auth] sign-in code for ${email}: ${code}  (no SMTP configured — set SMTP_URL to email it)`);
  return config.devLogin ? { devCode: code } : {};
}

export function verifyEmailCode(emailRaw: string, code: string): Row {
  const email = emailRaw.trim().toLowerCase();
  const row = db().get("SELECT * FROM email_codes WHERE email = ?", email);
  if (!row || row.expires_at < Date.now()) throw new HttpError(400, "Code expired, request a new one", "code_expired");
  if (row.attempts >= 5) throw new HttpError(429, "Too many attempts, request a new code", "too_many_attempts");
  if (row.code_hash !== sha256(`${email}:${code.trim()}`)) {
    db().run("UPDATE email_codes SET attempts = attempts + 1 WHERE email = ?", email);
    throw new HttpError(400, "Wrong code", "wrong_code");
  }
  db().run("DELETE FROM email_codes WHERE email = ?", email);
  return ensureUser(email);
}
