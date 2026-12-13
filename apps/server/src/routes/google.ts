import type { FastifyInstance } from "fastify";
import type { CalendarEventDTO } from "@mera/shared";
import { auth, authFromToken, ensureUser, HttpError, requireAuth, SESSION_COOKIE, startSession } from "../auth";
import { createHash } from "node:crypto";
import { config } from "../config";
import { db, j, type Row } from "../db";
import { decrypt, encrypt, newToken } from "../crypto";
import { googleAvailable, googleClientConfig, googleEndpoints, googleManaged } from "../providers/google";

const SIGNIN_SCOPES = ["openid", "email", "profile"];
const CONNECT_SCOPES = [...SIGNIN_SCOPES, "https://www.googleapis.com/auth/calendar.readonly", "https://www.googleapis.com/auth/meetings.space.readonly"];
const redirectUri = () => `${config.publicUrl}/api/auth/google/callback`;

function googleClient(workspaceId: string | null) {
  const c = googleClientConfig(workspaceId);
  if (!c) throw new HttpError(400, "Google OAuth client is not configured (Settings → Providers → Google)", "google_not_configured");
  return c;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("base64url");

/** Only a path on this site to go back to (no other host). */
export function safeNext(next: unknown): string | null {
  return typeof next === "string" && /^\/(?![\/\\])/.test(next) && next.length <= 500 ? next : null;
}

function authUrl(workspaceId: string | null, purpose: "signin" | "connect", userId: string | null, opts: { next?: string | null; loginHint?: string } = {}) {
  const { clientId } = googleClient(workspaceId);
  const state = newToken(18);
  const verifier = newToken(48);
  const nonce = newToken(18);
  db().run(
    "INSERT INTO oauth_states (state, purpose, user_id, workspace_id, created_at, code_verifier, nonce, next) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    state,
    purpose,
    userId,
    workspaceId,
    Date.now(),
    verifier,
    nonce,
    opts.next ?? null,
  );
  const p = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri(),
    response_type: "code",
    scope: (purpose === "connect" ? CONNECT_SCOPES : SIGNIN_SCOPES).join(" "),
    state,
    nonce,
    code_challenge: sha256(verifier),
    code_challenge_method: "S256",
    include_granted_scopes: "true",
    ...(opts.loginHint ? { login_hint: opts.loginHint } : {}),
    ...(purpose === "connect" ? { access_type: "offline", prompt: "consent" } : { prompt: "select_account" }),
  });
  return `${googleEndpoints().auth}?${p}`;
}

interface GoogleTokens {
  access_token: string;
  refresh_token?: string;
  expires_at: number;
  id_token?: string;
}

async function exchange(workspaceId: string | null, code: string, verifier: string | null): Promise<GoogleTokens & { scope?: string }> {
  const { clientId, clientSecret } = googleClient(workspaceId);
  const r = await fetch(googleEndpoints().token, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri(), grant_type: "authorization_code", ...(verifier ? { code_verifier: verifier } : {}) }),
  });
  if (!r.ok) throw new HttpError(400, `Google token exchange failed: ${(await r.text()).slice(0, 300)}`);
  const t = (await r.json()) as { access_token: string; refresh_token?: string; expires_in: number; id_token?: string; scope?: string };
  return { access_token: t.access_token, refresh_token: t.refresh_token, expires_at: Date.now() + t.expires_in * 1000, id_token: t.id_token, scope: t.scope };
}

export interface IdClaims {
  iss: string;
  aud: string | string[];
  exp: number;
  nonce?: string;
  email?: string;
  email_verified?: boolean | string;
  name?: string;
  picture?: string;
  locale?: string;
}

/**
 * Who signed in, from the id_token the token endpoint gave us directly (over TLS, so its
 * signature need not be checked again: OpenID Connect Core 3.1.3.7): issued by Google, for this
 * client, not expired, and answering this sign-in's nonce.
 */
export function verifyIdToken(idToken: string | undefined, expect: { clientId: string; nonce: string | null; issuers: string[]; now?: number }): IdClaims {
  const part = idToken?.split(".")[1];
  if (!part) throw new HttpError(400, "Google sent no id_token", "google_id_token");
  let c: IdClaims;
  try {
    c = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  } catch {
    throw new HttpError(400, "Google's id_token is not readable", "google_id_token");
  }
  const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
  const now = (expect.now ?? Date.now()) / 1000;
  if (!expect.issuers.includes(c.iss)) throw new HttpError(400, "id_token from another issuer", "google_id_token");
  if (!aud.includes(expect.clientId)) throw new HttpError(400, "id_token for another client", "google_id_token");
  if (!(c.exp > now - 60)) throw new HttpError(400, "id_token expired", "google_id_token");
  if (expect.nonce && c.nonce !== expect.nonce) throw new HttpError(400, "id_token nonce does not match", "google_id_token");
  return c;
}

export async function googleAccessToken(userId: string, workspaceId: string): Promise<string> {
  const row = db().get("SELECT * FROM google_tokens WHERE user_id = ?", userId);
  if (!row) throw new HttpError(400, "Google account not connected", "google_not_connected");
  const t = j.parse<GoogleTokens>(decrypt(row.tokens_enc), { access_token: "", expires_at: 0 });
  if (t.expires_at - 60_000 > Date.now()) return t.access_token;
  if (!t.refresh_token) throw new HttpError(400, "Google session expired, reconnect", "google_reconnect");
  const { clientId, clientSecret } = googleClient(workspaceId);
  const r = await fetch(googleEndpoints().token, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: t.refresh_token, grant_type: "refresh_token" }),
  });
  if (!r.ok) throw new HttpError(400, "Google token refresh failed, reconnect", "google_reconnect");
  const n = (await r.json()) as { access_token: string; expires_in: number };
  const next = { ...t, access_token: n.access_token, expires_at: Date.now() + n.expires_in * 1000 };
  db().run("UPDATE google_tokens SET tokens_enc = ?, updated_at = datetime('now') WHERE user_id = ?", encrypt(j.str(next)), userId);
  return next.access_token;
}

async function gget<T>(token: string, url: string): Promise<T> {
  const r = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  if (!r.ok) throw new HttpError(r.status === 403 ? 403 : 502, `Google API ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return (await r.json()) as T;
}

export function meetingCodeFromUrl(url: string | null | undefined): string | null {
  const m = url?.match(/meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})/i);
  return m ? m[1].toLowerCase() : null;
}

/** After a call: names of participants from the Meet REST API (organizer's conference records only). */
export async function importMeetParticipants(userId: string, workspaceId: string, meeting: Row): Promise<string[]> {
  const code = meetingCodeFromUrl(meeting.meet_url);
  if (!code) throw new HttpError(400, "This meeting has no Google Meet link");
  const token = await googleAccessToken(userId, workspaceId);
  const recs = await gget<{ conferenceRecords?: { name: string; startTime: string; endTime?: string }[] }>(
    token,
    `${googleEndpoints().meet}/conferenceRecords?filter=${encodeURIComponent(`space.meeting_code = "${code}"`)}`,
  );
  const list = recs.conferenceRecords ?? [];
  if (!list.length) throw new HttpError(404, "No conference record found (only the organizer can list them, and they expire after 30 days)");
  const started = meeting.started_at ? Date.parse(meeting.started_at + "Z") : Date.now();
  const rec = list.sort((a, b) => Math.abs(Date.parse(a.startTime) - started) - Math.abs(Date.parse(b.startTime) - started))[0];
  const names = new Set<string>();
  let pageToken = "";
  do {
    const page = await gget<{ participants?: any[]; nextPageToken?: string }>(
      token,
      `${googleEndpoints().meet}/${rec.name}/participants?pageSize=250${pageToken ? `&pageToken=${pageToken}` : ""}`,
    );
    for (const p of page.participants ?? []) {
      const n = p.signedinUser?.displayName ?? p.anonymousUser?.displayName ?? p.phoneUser?.displayName;
      if (n) names.add(n);
    }
    pageToken = page.nextPageToken ?? "";
  } while (pageToken);
  return [...names];
}

export async function googleRoutes(app: FastifyInstance) {
  // sign in (or up) with Google; ?next= is a page here to come back to, like a desktop's /pair
  app.get<{ Querystring: { next?: string } }>("/api/auth/google/start", async (req, reply) => {
    const w = googleManaged() ? null : db().get("SELECT id FROM workspaces ORDER BY created_at LIMIT 1");
    if (!googleManaged() && !w) throw new HttpError(400, "Sign in with email first to set up the workspace");
    return reply.redirect(authUrl(w?.id ?? null, "signin", null, { next: safeNext(req.query.next) }));
  });

  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>("/api/auth/google/callback", async (req, reply) => {
    const { code, state, error } = req.query;
    const st = state ? db().get("SELECT * FROM oauth_states WHERE state = ?", state) : null;
    if (state) db().run("DELETE FROM oauth_states WHERE state = ?", state);
    const failed = (why: string) => reply.redirect(`${config.publicUrl}/sign-in?error=${why}${st?.next ? `&next=${encodeURIComponent(st.next)}` : ""}`);
    if (error || !code || !st || Date.now() - st.created_at > 10 * 60_000) return failed("google");
    let t: GoogleTokens & { scope?: string };
    let info: IdClaims;
    try {
      t = await exchange(st.workspace_id, code, st.code_verifier);
      info = verifyIdToken(t.id_token, { clientId: googleClient(st.workspace_id).clientId, nonce: st.nonce, issuers: googleEndpoints().issuers });
    } catch (e) {
      req.log.warn({ err: e }, "google sign-in failed");
      return failed("google");
    }
    if (st.purpose === "signin") {
      if (!info.email || info.email_verified === false || info.email_verified === "false") return failed("google_email");
      // the same account as signing in by email (and the workspace's allowed domains decide where it joins)
      const user = ensureUser(info.email, { name: info.name, avatarUrl: info.picture, locale: info.locale });
      startSession(reply, user.id, req);
      return reply.redirect(`${config.publicUrl}${st.next ?? "/"}`);
    }
    // connect (Calendar + Meet) for the signed-in user who started the flow
    const current = authFromToken(req.cookies?.[SESSION_COOKIE]);
    if (!current || current.user.id !== st.user_id) return reply.redirect(`${config.publicUrl}/sign-in`);
    const prev = db().get("SELECT tokens_enc FROM google_tokens WHERE user_id = ?", st.user_id);
    const prevRefresh = prev ? j.parse<GoogleTokens>(decrypt(prev.tokens_enc), { access_token: "", expires_at: 0 }).refresh_token : undefined;
    const tokens: GoogleTokens = { access_token: t.access_token, refresh_token: t.refresh_token ?? prevRefresh, expires_at: t.expires_at };
    db().run(
      `INSERT INTO google_tokens (user_id, email, tokens_enc, scope) VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET email = excluded.email, tokens_enc = excluded.tokens_enc, scope = excluded.scope, updated_at = datetime('now')`,
      st.user_id,
      info.email ?? current.user.email,
      encrypt(j.str(tokens)),
      t.scope ?? "",
    );
    return reply.redirect(`${config.publicUrl}${st.next ?? "/settings/integrations?google=connected"}`);
  });

  app.register(async (r) => {
    r.addHook("preHandler", requireAuth);
    r.get("/api/google/status", async (req) => {
      const a = auth(req);
      const row = db().get("SELECT email FROM google_tokens WHERE user_id = ?", a.user.id);
      return { configured: googleAvailable(a.workspaceId), managed: googleManaged(), connected: !!row, email: row?.email ?? null };
    });
    // add Calendar (and Meet) to the Google sign-in: one consent, the same account offered first
    r.get<{ Querystring: { next?: string } }>("/api/google/connect", async (req, reply) => {
      const a = auth(req);
      return reply.redirect(authUrl(a.workspaceId, "connect", a.user.id, { next: safeNext(req.query.next), loginHint: a.user.email }));
    });
    r.delete("/api/google", async (req) => {
      const a = auth(req);
      const row = db().get("SELECT tokens_enc FROM google_tokens WHERE user_id = ?", a.user.id);
      if (row) {
        const t = j.parse<GoogleTokens>(decrypt(row.tokens_enc), { access_token: "", expires_at: 0 });
        await fetch(`${googleEndpoints().revoke}?token=${encodeURIComponent(t.refresh_token ?? t.access_token)}`, { method: "POST" }).catch(() => {});
      }
      db().run("DELETE FROM google_tokens WHERE user_id = ?", a.user.id);
      return { ok: true };
    });
    r.get("/api/google/events", async (req): Promise<CalendarEventDTO[]> => {
      const a = auth(req);
      if (!db().get("SELECT 1 FROM google_tokens WHERE user_id = ?", a.user.id)) return [];
      const token = await googleAccessToken(a.user.id, a.workspaceId);
      const now = new Date();
      const p = new URLSearchParams({
        timeMin: new Date(now.getTime() - 60 * 60_000).toISOString(),
        timeMax: new Date(now.getTime() + 7 * 86400_000).toISOString(),
        singleEvents: "true",
        orderBy: "startTime",
        maxResults: "50",
      });
      const res = await gget<{ items?: any[] }>(token, `${googleEndpoints().calendar}/calendars/primary/events?${p}`);
      return (res.items ?? [])
        .filter((e) => e.status !== "cancelled")
        .map((e) => {
          const video = e.conferenceData?.entryPoints?.find((x: any) => x.entryPointType === "video")?.uri;
          return {
            id: e.id,
            title: e.summary ?? "(no title)",
            start: e.start?.dateTime ?? e.start?.date,
            end: e.end?.dateTime ?? e.end?.date,
            meetUrl: e.hangoutLink ?? (video && /meet\.google\.com/.test(video) ? video : null),
            attendees: (e.attendees ?? []).filter((x: any) => !x.resource).map((x: any) => x.displayName || x.email),
            description: (e.description ?? "").slice(0, 2000),
          };
        });
    });
  });
}
