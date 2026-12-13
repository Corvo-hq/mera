import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startServer } from "../support/harness";
import { startFakeGoogle } from "../support/fake-google";

/**
 * Google sign-in and Calendar with the deployment's own OAuth client (MERA_GOOGLE_CLIENT_ID /
 * _SECRET on the server, nobody else sets anything), against a stand-in Google.
 */
const CLIENT = { id: "mera-test.apps.googleusercontent.com", secret: "test-secret" };
let srv: Awaited<ReturnType<typeof startServer>>;
let google: Awaited<ReturnType<typeof startFakeGoogle>>;

beforeAll(async () => {
  google = await startFakeGoogle(CLIENT);
  process.env.MERA_GOOGLE_CLIENT_ID = CLIENT.id;
  process.env.MERA_GOOGLE_CLIENT_SECRET = CLIENT.secret;
  process.env.MERA_GOOGLE_BASE_URL = google.base;
  srv = await startServer("google");
});
afterAll(async () => {
  await srv?.close();
  await google?.close();
  delete process.env.MERA_GOOGLE_CLIENT_ID;
  delete process.env.MERA_GOOGLE_CLIENT_SECRET;
  delete process.env.MERA_GOOGLE_BASE_URL;
});

/** Through Google's consent (the stand-in approves at once) and back to our callback. */
async function throughGoogle(startUrl: string, cookie = "") {
  const start = await fetch(startUrl, { redirect: "manual", headers: cookie ? { cookie } : {} });
  expect(start.status).toBe(302);
  const authUrl = new URL(start.headers.get("location")!);
  const consent = await fetch(authUrl, { redirect: "manual" });
  const back = new URL(consent.headers.get("location")!);
  const cb = await fetch(`${srv.base}${back.pathname}${back.search}`, { redirect: "manual", headers: cookie ? { cookie } : {} });
  const to = new URL(cb.headers.get("location")!);
  const session = (cb.headers.get("set-cookie") ?? "").split(";")[0];
  return { authUrl, to: `${to.pathname}${to.search}`, session, callback: `${srv.base}${back.pathname}${back.search}` };
}
const me = async (cookie: string) => (await fetch(`${srv.base}/api/me`, { headers: { cookie } })).json();

describe("Google sign-in with the server's own client", () => {
  it("is offered before anyone has signed up, and nobody is asked for a client ID", async () => {
    expect(await (await fetch(`${srv.base}/api/auth/providers`)).json()).toEqual({ email: true, google: true });
  });

  it("signs a new person up in one go: PKCE, nonce and state, then back to where they came from", async () => {
    google.user = { email: "Pat@Example.com", name: "Pat" };
    const r = await throughGoogle(`${srv.base}/api/auth/google/start?next=${encodeURIComponent("/pair?code=ABCD-EFGH")}`);
    const p = r.authUrl.searchParams;
    expect(p.get("client_id")).toBe(CLIENT.id);
    expect(p.get("scope")).toBe("openid email profile");
    expect(p.get("code_challenge_method")).toBe("S256");
    expect(p.get("nonce")).toBeTruthy();
    expect(p.get("state")).toBeTruthy();
    // the desktop's /pair page, so the app gets its sign-in
    expect(r.to).toBe("/pair?code=ABCD-EFGH");
    const m = await me(r.session);
    expect(m.user.email).toBe("pat@example.com");
    expect(m.user.name).toBe("Pat");
    // a state is good once
    const again = await fetch(r.callback, { redirect: "manual" });
    expect(new URL(again.headers.get("location")!).pathname).toBe("/sign-in");
  });

  it("is the same account as the email sign-in, and joins the workspace its domain is allowed into", async () => {
    const owner = await srv.login("owner@corvo.test");
    expect((await owner.patch("/api/settings/workspace", { allowedEmailDomains: "corvo.test" })).status).toBe(200);
    google.user = { email: "owner@corvo.test", name: "Owner" };
    const same = await throughGoogle(`${srv.base}/api/auth/google/start`);
    expect((await me(same.session)).user.id).toBe(owner.me.user.id);
    google.user = { email: "teammate@corvo.test", name: "Teammate" };
    const mate = await me((await throughGoogle(`${srv.base}/api/auth/google/start`)).session);
    expect(mate.workspace.id).toBe(owner.me.workspace.id);
    expect(mate.workspace.role).toBe("member");
  });

  it("refuses an id_token that is not this sign-in's, or an email Google has not verified", async () => {
    for (const tamper of [(c: any) => (c.nonce = "someone-elses"), (c: any) => (c.aud = "another-app"), (c: any) => (c.iss = "https://evil.example"), (c: any) => (c.exp = 1)]) {
      google.tamper = tamper;
      google.user = { email: "mallory@example.com" };
      const r = await throughGoogle(`${srv.base}/api/auth/google/start`);
      expect(r.to).toBe("/sign-in?error=google");
      expect(r.session).toBe("");
    }
    google.tamper = null;
    google.user = { email: "unverified@example.com", emailVerified: false };
    expect((await throughGoogle(`${srv.base}/api/auth/google/start`)).to).toBe("/sign-in?error=google_email");
  });

  it("goes back only to a page on this site", async () => {
    google.user = { email: "pat@example.com" };
    for (const next of ["https://evil.example/x", "//evil.example/x", "/\\evil.example"]) {
      expect((await throughGoogle(`${srv.base}/api/auth/google/start?next=${encodeURIComponent(next)}`)).to).toBe("/");
    }
  });
});

describe("Google Calendar for a signed-in person", () => {
  it("adds Calendar with one consent, keeps the refresh token encrypted, lists events and refreshes on its own", async () => {
    const pat = await srv.login("pat@example.com");
    const before = await pat.get("/api/google/status");
    expect(before.body).toMatchObject({ configured: true, managed: true, connected: false });

    google.user = { email: "pat@example.com" };
    google.accessTtl = 1; // already stale: the first events call must refresh
    const r = await throughGoogle(`${srv.base}/api/google/connect?next=/`, pat.cookie);
    const p = r.authUrl.searchParams;
    expect(p.get("scope")).toContain("https://www.googleapis.com/auth/calendar.readonly");
    expect(p.get("access_type")).toBe("offline");
    expect(p.get("include_granted_scopes")).toBe("true");
    expect(p.get("login_hint")).toBe("pat@example.com");
    expect(r.to).toBe("/");

    expect((await pat.get("/api/google/status")).body).toMatchObject({ connected: true, email: "pat@example.com" });
    const row = srv.db().get("SELECT tokens_enc FROM google_tokens WHERE user_id = ?", pat.me.user.id)!;
    expect(row.tokens_enc).not.toContain("refresh");

    const events = await pat.get("/api/google/events");
    expect(events.status).toBe(200);
    expect(events.body).toEqual([expect.objectContaining({ id: "ev1", title: "Weekly sync", meetUrl: "https://meet.google.com/abc-defg-hij", attendees: ["Ann"] })]);
    expect(google.refreshed).toBe(1);

    expect((await pat.del("/api/google")).status).toBe(200);
    expect(google.revoked.length).toBe(1);
    expect((await pat.get("/api/google/status")).body.connected).toBe(false);
  });

  it("does not show the client ID fields to a workspace when the server has its own", async () => {
    const pat = await srv.login("pat@example.com");
    const providers = (await pat.get("/api/settings/providers")).body.providers.map((p: { id: string }) => p.id);
    expect(providers).not.toContain("google");
    expect(providers).toContain("deepgram");
  });
});
