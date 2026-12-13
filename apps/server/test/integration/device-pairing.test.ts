import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startServer, type Client } from "../support/harness";
import { normalizeUserCode } from "../../src/routes/devices";

/**
 * Desktop sign-in: the app gets a short code, a signed-in browser approves it, the app's poll
 * receives its own session token exactly once. Real server + DB.
 */
let srv: Awaited<ReturnType<typeof startServer>>;
let me: Client;
beforeAll(async () => {
  srv = await startServer("pairing");
  me = await srv.login("owner@example.com");
});
afterAll(async () => srv?.close());

const anon = async (path: string, body?: unknown, token?: string) => {
  const r = await fetch(`${srv.base}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(token ? { cookie: `mera_session=${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};

describe("desktop pairing", () => {
  it("approve in the browser → the app gets a working session once, listed under active sessions", async () => {
    const start = await anon("/api/devices/pair/start", { name: "Yuan's laptop" });
    expect(start.status).toBe(200);
    expect(start.body.userCode).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    expect(start.body.verifyUrl).toContain(`/pair?code=${start.body.userCode}`);
    const { deviceCode, userCode } = start.body;

    expect((await anon("/api/devices/pair/poll", { deviceCode })).status).toBe(202);
    // the browser page looks the code up as typed (lower case, no dash)
    const look = await me.get(`/api/devices/pair?code=${userCode.replace("-", "").toLowerCase()}`);
    expect(look.body).toEqual({ userCode, deviceName: "Yuan's laptop" });
    expect((await me.post("/api/devices/pair/approve", { code: userCode, approve: true })).status).toBe(200);

    const got = await anon("/api/devices/pair/poll", { deviceCode });
    expect(got.status).toBe(200);
    expect(got.body.user.email).toBe("owner@example.com");
    const token = got.body.token as string;
    expect((await anon("/api/me", undefined, token)).body.user.email).toBe("owner@example.com");
    const sessions = (await me.get("/api/sessions")).body as { userAgent?: string; device?: string }[];
    expect(JSON.stringify(sessions)).toContain("Mera Desktop (Yuan's laptop)");
    // a second poll (e.g. a replayed request) must not mint another session
    expect((await anon("/api/devices/pair/poll", { deviceCode })).status).toBe(410);
    // and the code can't be approved again
    expect((await me.post("/api/devices/pair/approve", { code: userCode, approve: true })).status).toBe(404);
  });

  it("deny → the app is told and gets nothing", async () => {
    const { deviceCode, userCode } = (await anon("/api/devices/pair/start", { name: "Unknown PC" })).body;
    await me.post("/api/devices/pair/approve", { code: userCode, approve: false });
    const r = await anon("/api/devices/pair/poll", { deviceCode });
    expect(r).toEqual({ status: 410, body: { status: "denied" } });
  });

  it("approving needs a signed-in browser; a made-up device code is rejected", async () => {
    const { userCode } = (await anon("/api/devices/pair/start", { name: "x" })).body;
    expect((await anon("/api/devices/pair/approve", { code: userCode, approve: true })).status).toBe(401);
    expect((await anon("/api/devices/pair/poll", { deviceCode: "a".repeat(43) })).status).toBe(404);
  });

  it("accepts the code however it is typed", () => {
    expect(normalizeUserCode(" abcd efgh ")).toBe("ABCD-EFGH");
    expect(normalizeUserCode("ABCD-EFGH")).toBe("ABCD-EFGH");
  });
});
