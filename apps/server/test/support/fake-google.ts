import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";

/**
 * A stand-in for Google's OAuth / OpenID Connect and Calendar endpoints (never the real Google).
 * Its consent screen "approves" at once as `fake.user`, and it checks what Google checks:
 * the client, the redirect URI, PKCE (S256) and the refresh token.
 */
export interface FakeUser {
  email: string;
  name?: string;
  emailVerified?: boolean;
}

interface Grant {
  user: FakeUser;
  clientId: string;
  redirectUri: string;
  challenge: string;
  nonce: string;
  scope: string;
  offline: boolean;
}

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

export async function startFakeGoogle(client: { id: string; secret: string }) {
  const codes = new Map<string, Grant>();
  const access = new Map<string, { user: FakeUser; expires: number; scope: string }>();
  const refresh = new Map<string, Grant>();
  const fake = {
    base: "",
    user: { email: "someone@example.com", name: "Some One" } as FakeUser,
    /** tweak the next id_token (to prove the server checks it) */
    tamper: null as null | ((claims: Record<string, unknown>) => void),
    /** tokens from the sign-in itself live this long (ms); refreshed ones an hour */
    accessTtl: 3600_000,
    lastAuth: null as URLSearchParams | null,
    revoked: [] as string[],
    refreshed: 0,
    events: [
      { id: "ev1", summary: "Weekly sync", status: "confirmed", start: { dateTime: "2026-12-15T02:00:00Z" }, end: { dateTime: "2026-12-15T02:30:00Z" }, hangoutLink: "https://meet.google.com/abc-defg-hij", attendees: [{ email: "ann@example.com", displayName: "Ann" }, { email: "room@resource", resource: true }] },
      { id: "ev2", summary: "Cancelled", status: "cancelled", start: { dateTime: "2026-12-15T05:00:00Z" }, end: { dateTime: "2026-12-15T05:30:00Z" } },
    ],
  };

  function idToken(g: Grant) {
    const claims: Record<string, unknown> = {
      iss: fake.base,
      aud: g.clientId,
      sub: `sub-${g.user.email}`,
      exp: Math.floor(Date.now() / 1000) + 3600,
      iat: Math.floor(Date.now() / 1000),
      nonce: g.nonce,
      email: g.user.email,
      email_verified: g.user.emailVerified ?? true,
      name: g.user.name,
    };
    fake.tamper?.(claims);
    return `${b64({ alg: "RS256", typ: "JWT" })}.${b64(claims)}.sig`;
  }

  /** an access token that lives as long as the expires_in sent with it */
  function issue(g: Grant, ttl: number) {
    const token = randomBytes(12).toString("hex");
    access.set(token, { user: g.user, expires: Date.now() + ttl, scope: g.scope });
    return token;
  }

  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", fake.base);
    const body = await new Promise<URLSearchParams>((ok) => {
      let s = "";
      req.on("data", (d) => (s += d));
      req.on("end", () => ok(new URLSearchParams(s)));
    });
    const json = (status: number, o: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(o));
    };

    if (url.pathname === "/o/oauth2/v2/auth") {
      const p = url.searchParams;
      fake.lastAuth = p;
      if (p.get("client_id") !== client.id) return json(400, { error: "invalid_client" });
      if (p.get("code_challenge_method") !== "S256" || !p.get("code_challenge")) return json(400, { error: "pkce_required" });
      const code = randomBytes(8).toString("hex");
      codes.set(code, { user: fake.user, clientId: client.id, redirectUri: p.get("redirect_uri")!, challenge: p.get("code_challenge")!, nonce: p.get("nonce") ?? "", scope: p.get("scope") ?? "", offline: p.get("access_type") === "offline" });
      res.writeHead(302, { location: `${p.get("redirect_uri")}?code=${code}&state=${p.get("state")}` });
      return res.end();
    }
    if (url.pathname === "/token" && req.method === "POST") {
      if (body.get("client_id") !== client.id || body.get("client_secret") !== client.secret) return json(401, { error: "invalid_client" });
      if (body.get("grant_type") === "refresh_token") {
        const g = refresh.get(body.get("refresh_token") ?? "");
        if (!g) return json(400, { error: "invalid_grant" });
        fake.refreshed++;
        return json(200, { access_token: issue(g, 3600_000), expires_in: 3600, scope: g.scope, token_type: "Bearer" });
      }
      const g = codes.get(body.get("code") ?? "");
      codes.delete(body.get("code") ?? "");
      if (!g) return json(400, { error: "invalid_grant" });
      if (body.get("redirect_uri") !== g.redirectUri) return json(400, { error: "redirect_uri_mismatch" });
      const verifier = body.get("code_verifier") ?? "";
      if (createHash("sha256").update(verifier).digest("base64url") !== g.challenge) return json(400, { error: "invalid_grant", error_description: "PKCE" });
      const rt = g.offline ? randomBytes(12).toString("hex") : undefined;
      if (rt) refresh.set(rt, g);
      return json(200, { access_token: issue(g, fake.accessTtl), refresh_token: rt, expires_in: Math.round(fake.accessTtl / 1000), scope: g.scope, id_token: idToken(g), token_type: "Bearer" });
    }
    if (url.pathname === "/revoke") {
      fake.revoked.push(url.searchParams.get("token") ?? "");
      return json(200, {});
    }
    if (url.pathname === "/calendar/v3/calendars/primary/events") {
      const a = access.get((req.headers.authorization ?? "").replace(/^Bearer /, ""));
      if (!a || a.expires < Date.now()) return json(401, { error: "unauthenticated" });
      if (!a.scope.includes("calendar.readonly")) return json(403, { error: "insufficient_scope" });
      return json(200, { items: fake.events });
    }
    json(404, { error: "not_found" });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  fake.base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return Object.assign(fake, { close: () => new Promise<void>((ok) => server.close(() => ok())) });
}
