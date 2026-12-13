import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { startServer, type Client } from "../support/harness";
import { silence, speak, concat, VOICES } from "../support/voices";

/**
 * Regression for the bug fixed in e49ac24: the session refused to start any provider without an
 * API key, so the keyless self-hosted ("local") speech service never received audio and every
 * meeting ended with an empty transcript. A fake WhisperLiveKit server stands in for the GPU one.
 */
let srv: Awaited<ReturnType<typeof startServer>>;
let me: Client;
let wlk: WebSocketServer;
let received = 0;

beforeAll(async () => {
  wlk = new WebSocketServer({ port: 0, path: "/asr" });
  wlk.on("connection", (ws, req) => {
    ws.on("message", (d: Buffer) => {
        if (d.length === 0) {
        ws.send(JSON.stringify({ lines: [{ speaker: 1, text: "我们开始吧", start: "0:00:00", end: "0:00:02" }, { speaker: 2, text: "好的", start: "0:00:02", end: "0:00:03" }] }));
        ws.send(JSON.stringify({ type: "ready_to_stop" }));
        return;
      }
      received += d.length;
      if (received > 32000 && received - d.length <= 32000)
        ws.send(JSON.stringify({ lines: [{ speaker: 1, text: "我们开始吧", start: "0:00:00", end: "0:00:02" }], buffer_transcription: "" }));
    });
  });
  await new Promise((r) => wlk.once("listening", r));
  srv = await startServer("local-asr");
  me = await srv.login("owner@example.com");
  const port = (wlk.address() as { port: number }).port;
  expect((await me.put("/api/settings/providers/local", { values: { url: `http://127.0.0.1:${port}` } })).status).toBe(200);
  expect((await me.patch("/api/settings/workspace", { asr: "local", voiceprint: "none", llm: "mock" })).status).toBe(200);
}, 30_000);
afterAll(async () => {
  await srv?.close();
  wlk?.close();
});

describe("live meeting with the keyless local speech service", () => {
  it("starts without an API key, streams audio, and saves Traditional Chinese lines", async () => {
    const m = (await me.post("/api/meetings", { title: "Local", objective: "Local" })).body.id;
    const run = await me.runMeeting(m, concat([speak(VOICES.A, 3000), silence(500)]));
    expect(run.fatal).toBeNull();
    expect(run.msgs.find((x: any) => x.type === "error")).toBeUndefined();
    expect(received).toBeGreaterThan(90_000);
    const tr = (await me.get(`/api/meetings/${m}/transcript`)).body;
    expect(tr.segments.map((s: any) => s.text)).toEqual(["我們開始吧", "好的"]);
    expect((await me.get(`/api/meetings/${m}`)).body.status).toBe("ended");
  }, 30_000);
});
