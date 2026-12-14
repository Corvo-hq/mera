import { rmSync } from "node:fs";
import { resolve } from "node:path";
import WebSocket from "ws";
import type { ServerMessage } from "@mera/shared";

/**
 * Boots the real server (Fastify + SQLite + WS) on a random port with its own data dir.
 * Each integration test file gets a fresh database; the LLM is forced to the mock so tests
 * never spend tokens even when the developer has keys in .env.local.
 */
export async function startServer(name: string) {
  const dir = resolve(import.meta.dirname, `../../../../data/test-int-${name}-${process.pid}`);
  rmSync(dir, { recursive: true, force: true });
  process.env.MERA_DATA_DIR = dir;
  process.env.MERA_DEV_LOGIN = "1";
  process.env.AI_GATEWAY_API_KEY = "";
  process.env.ANTHROPIC_API_KEY = "";
  process.env.LOG_LEVEL = "warn";
  // src/config reads the environment once, when first imported. A test file that imports anything
  // from src at the top loads it before the lines above, and then runs on the shared data/test
  // database with dev sign-in off (unless the developer's .env happens to turn it on).
  const { config } = await import("../../src/config");
  if (config.dataDir !== dir || !config.devLogin)
    throw new Error("src/config was loaded before startServer(): import src modules after it (or in a unit test), not at the top of an integration test");
  const { buildApp } = await import("../../src/app");
  const { db } = await import("../../src/db");
  const app = await buildApp();
  await app.listen({ port: 0, host: "127.0.0.1" });
  const addr = app.server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;
  return {
    app,
    db,
    base,
    async close() {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    },
    /** Sign in with the dev email code; returns a client bound to that session. */
    async login(email: string) {
      const start = await (await fetch(`${base}/api/auth/email/start`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) })).json();
      const res = await fetch(`${base}/api/auth/email/verify`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, code: start.devCode }),
      });
      const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
      const me = await res.json();
      return client(base, cookie, me);
    },
  };
}

export type Client = ReturnType<typeof client>;

function client(base: string, cookie: string, me: any) {
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`${base}${path}`, {
      method,
      headers: { cookie, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const ct = r.headers.get("content-type") ?? "";
    return { status: r.status, body: ct.includes("json") ? await r.json() : Buffer.from(await r.arrayBuffer()), headers: r.headers };
  };
  return {
    me,
    cookie,
    get: (p: string) => call("GET", p),
    post: (p: string, b: unknown = {}) => call("POST", p, b),
    patch: (p: string, b: unknown) => call("PATCH", p, b),
    put: (p: string, b: unknown) => call("PUT", p, b),
    del: (p: string) => call("DELETE", p),
    /** Run a whole meeting over the live WebSocket: start, stream PCM in 100 ms chunks, stop. */
    async runMeeting(meetingId: string, pcm: Int16Array, opts: { realtime?: boolean } = {}) {
      const ws = new WebSocket(`${base.replace("http", "ws")}/ws/meetings/${meetingId}`, { headers: { cookie } });
      const msgs: ServerMessage[] = [];
      ws.on("message", (d, bin) => {
        if (!bin) msgs.push(JSON.parse(String(d)));
      });
      await new Promise((res, rej) => {
        ws.once("open", res);
        ws.once("error", rej);
      });
      const until = (pred: (m: ServerMessage) => boolean, ms = 20_000) =>
        new Promise<ServerMessage>((res, rej) => {
          const t = setTimeout(() => rej(new Error(`timeout; got ${msgs.map((m) => m.type).join(",")}`)), ms);
          const check = () => {
            const m = msgs.find(pred);
            if (m) {
              clearTimeout(t);
              ws.off("message", check);
              res(m);
            }
          };
          ws.on("message", check);
          check();
        });
      ws.send(JSON.stringify({ type: "start", sampleRate: 16000 }));
      await until((m) => m.type === "ready" || (m.type === "error" && !!m.fatal));
      const fatal = msgs.find((m) => m.type === "error" && m.fatal);
      if (fatal) {
        ws.close();
        return { msgs, fatal };
      }
      const step = 1600;
      for (let i = 0; i < pcm.length; i += step) {
        const c = pcm.subarray(i, i + step);
        ws.send(Buffer.from(c.buffer, c.byteOffset, c.byteLength));
        if (opts.realtime) await new Promise((r) => setTimeout(r, 100));
        else if (i % (step * 20) === 0) await new Promise((r) => setImmediate(r));
      }
      ws.send(JSON.stringify({ type: "stop" }));
      await until((m) => m.type === "ended", 60_000);
      return { msgs, fatal: null };
    },
  };
}

export async function waitFor<T>(fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, ms = 20_000, every = 100): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as T;
    if (Date.now() > end) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, every));
  }
}
