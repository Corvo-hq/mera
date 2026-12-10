import type { FastifyInstance } from "fastify";
import type { CalendarEventDTO } from "@ravenote/shared";
import { auth, authFromToken, ensureUser, HttpError, requireAuth, SESSION_COOKIE, startSession } from "../auth";
import { config } from "../config";
import { db, j, type Row } from "../db";
import { decrypt, encrypt, newToken } from "../crypto";
import { getProviderConfig, isConfigured } from "../providers/registry";

const SIGNIN_SCOPES = ["openid", "email", "profile"];
const CONNECT_SCOPES = [...SIGNIN_SCOPES, "https://www.googleapis.com/auth/calendar.readonly", "https://www.googleapis.com/auth/meetings.space.readonly"];
const redirectUri = () => `${config.publicUrl}/api/auth/google/callback`;

function googleClient(workspaceId: string) {
  if (!isConfigured(workspaceId, "google")) throw new HttpError(400, "Google OAuth client is not configured (Settings → Providers → Google)", "google_not_configured");
  const c = getProviderConfig(workspaceId, "google")!;
  return { clientId: c.clientId, clientSecret: c.clientSecret };
}

function authUrl(workspaceId: string, purpose: "signin" | "connect", userId: string | null) {
  const { clientId } = googleClient(workspaceId);
  const state = newToken(18);
  db().run("INSERT INTO oauth_states (state, purpose, user_id, workspace_id, created_at) VALUES (?, ?, ?, ?, ?)", state, purpose, userId, workspaceId, Date.now());
  const p = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri(),
    response_type: "code",
    scope: (purpose === "connect" ? CONNECT_SCOPES : SIGNIN_SCOPES).join(" "),
    state,
    include_granted_scopes: "true",
    ...(purpose === "connect" ? { access_type: "offline", prompt: "consent" } : { prompt: "select_account" }),
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
}

interface GoogleTokens {
  access_token: string;
  refresh_token?: string;
  expires_at: number;
  id_token?: string;
}

async function exchange(workspaceId: string, code: string): Promise<GoogleTokens & { scope?: string }> {
  const { clientId, clientSecret } = googleClient(workspaceId);
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri(), grant_type: "authorization_code" }),
  });
  if (!r.ok) throw new HttpError(400, `Google token exchange failed: ${await r.text()}`);
  const t = (await r.json()) as { access_token: string; refresh_token?: string; expires_in: number; id_token?: string; scope?: string };
  return { access_token: t.access_token, refresh_token: t.refresh_token, expires_at: Date.now() + t.expires_in * 1000, id_token: t.id_token, scope: t.scope };
}

async function userinfo(accessToken: string) {
  const r = await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { authorization: `Bearer ${accessToken}` } });
  if (!r.ok) throw new HttpError(400, "Could not read Google profile");
  return (await r.json()) as { email: string; email_verified?: boolean; name?: string; picture?: string; locale?: string };
}

export async function googleAccessToken(userId: string, workspaceId: string): Promise<string> {
  const row = db().get("SELECT * FROM google_tokens WHERE user_id = ?", userId);
  if (!row) throw new HttpError(400, "Google account not connected", "google_not_connected");
  const t = j.parse<GoogleTokens>(decrypt(row.tokens_enc), { access_token: "", expires_at: 0 });
  if (t.expires_at - 60_000 > Date.now()) return t.access_token;
  if (!t.refresh_token) throw new HttpError(400, "Google session expired, reconnect", "google_reconnect");
  const { clientId, clientSecret } = googleClient(workspaceId);
  const r = await fetch("https://oauth2.googleapis.com/token", {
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
    `https://meet.googleapis.com/v2/conferenceRecords?filter=${encodeURIComponent(`space.meeting_code = "${code}"`)}`,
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
      `https://meet.googleapis.com/v2/${rec.name}/participants?pageSize=250${pageToken ? `&pageToken=${pageToken}` : ""}`,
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
  app.get("/api/auth/google/start", async (_req, reply) => {
    const w = db().get("SELECT id FROM workspaces ORDER BY created_at LIMIT 1");
    if (!w) throw new HttpError(400, "Sign in with email first to set up the workspace");
    return reply.redirect(authUrl(w.id, "signin", null));
  });

  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>("/api/auth/google/callback", async (req, reply) => {
    const { code, state, error } = req.query;
    const st = state ? db().get("SELECT * FROM oauth_states WHERE state = ?", state) : null;
    if (state) db().run("DELETE FROM oauth_states WHERE state = ?", state);
    if (error || !code || !st || Date.now() - st.created_at > 10 * 60_000) return reply.redirect(`${config.publicUrl}/sign-in?error=google`);
    const t = await exchange(st.workspace_id, code);
    const info = await userinfo(t.access_token);
    if (st.purpose === "signin") {
      if (!info.email || info.email_verified === false) return reply.redirect(`${config.publicUrl}/sign-in?error=google_email`);
      const user = ensureUser(info.email, { name: info.name, avatarUrl: info.picture, locale: info.locale });
      startSession(reply, user.id, req);
      return reply.redirect(`${config.publicUrl}/`);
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
      info.email,
      encrypt(j.str(tokens)),
      t.scope ?? "",
    );
    return reply.redirect(`${config.publicUrl}/settings/integrations?google=connected`);
  });

  app.register(async (r) => {
    r.addHook("preHandler", requireAuth);
    r.get("/api/google/status", async (req) => {
      const a = auth(req);
      const row = db().get("SELECT email FROM google_tokens WHERE user_id = ?", a.user.id);
      return { configured: isConfigured(a.workspaceId, "google"), connected: !!row, email: row?.email ?? null };
    });
    r.get("/api/google/connect", async (req, reply) => {
      const a = auth(req);
      return reply.redirect(authUrl(a.workspaceId, "connect", a.user.id));
    });
    r.delete("/api/google", async (req) => {
      const a = auth(req);
      const row = db().get("SELECT tokens_enc FROM google_tokens WHERE user_id = ?", a.user.id);
      if (row) {
        const t = j.parse<GoogleTokens>(decrypt(row.tokens_enc), { access_token: "", expires_at: 0 });
        await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(t.refresh_token ?? t.access_token)}`, { method: "POST" }).catch(() => {});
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
      const res = await gget<{ items?: any[] }>(token, `https://www.googleapis.com/calendar/v3/calendars/primary/events?${p}`);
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
