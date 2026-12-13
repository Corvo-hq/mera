import { afterAll, beforeAll, expect, it } from "vitest";
import WebSocket from "ws";
import type { ServerMessage } from "@mera/shared";
import { silence } from "../support/voices";
import { startServer, waitFor, type Client } from "../support/harness";

/**
 * A client that lost its connection reconnects before the server has noticed the old socket is
 * dead (common after Wi-Fi drops: no FIN arrives). The new session must continue from exactly the
 * audio the server received, so the desktop app knows what to resend and the timestamps don't jump
 * back; and the old socket closing later must not mark the live meeting as paused.
 */
let srv: Awaited<ReturnType<typeof startServer>>;
let me: Client;
beforeAll(async () => {
  srv = await startServer("reconnect");
  me = await srv.login("owner@example.com");
  await me.patch("/api/settings/workspace", { asr: "mock", voiceprint: "none", llm: "mock", liveCards: false, postMeetingAnalysis: false });
});
afterAll(async () => srv?.close());

function open(meetingId: string) {
  const ws = new WebSocket(`${srv.base.replace("http", "ws")}/ws/meetings/${meetingId}`, { headers: { cookie: me.cookie } });
  const msgs: ServerMessage[] = [];
  let closeCode: number | null = null;
  ws.on("message", (d, bin) => !bin && msgs.push(JSON.parse(String(d))));
  ws.on("close", (code) => (closeCode = code));
  return { ws, msgs, closed: () => closeCode, opened: new Promise((r) => ws.once("open", r)) };
}
const sendAudio = async (ws: WebSocket, ms: number) => {
  const pcm = silence(ms);
  for (let i = 0; i < pcm.length; i += 1600) ws.send(Buffer.from(pcm.buffer, pcm.byteOffset + i * 2, Math.min(1600, pcm.length - i) * 2));
};

it("a reconnect that replaces a live session resumes from the audio the server actually got", async () => {
  const m = (await me.post("/api/meetings", { title: "Reconnect", objective: "Reconnect" })).body.id;
  const a = open(m);
  await a.opened;
  a.ws.send(JSON.stringify({ type: "start", sampleRate: 16000 }));
  await sendAudio(a.ws, 3000);
  await waitFor(() => a.msgs.find((x) => x.type === "elapsed" && x.ms >= 3000));

  // the app reconnects while the server still holds the first socket
  const b = open(m);
  await b.opened;
  const ready = await waitFor(() => b.msgs.find((x) => x.type === "ready") as Extract<ServerMessage, { type: "ready" }> | undefined);
  expect(ready.resumedFromMs).toBe(3000);
  await waitFor(() => (a.closed() === 4000 ? true : null));

  b.ws.send(JSON.stringify({ type: "start", sampleRate: 16000 }));
  await sendAudio(b.ws, 1000);
  await waitFor(() => b.msgs.find((x) => x.type === "elapsed" && x.ms >= 4000));
  // the replaced socket's late close did not pause the meeting under the live one
  expect((await me.get(`/api/meetings/${m}`)).body.status).not.toBe("paused");

  b.ws.send(JSON.stringify({ type: "stop" }));
  await waitFor(() => b.msgs.find((x) => x.type === "ended"), 20_000);
  expect((await me.get(`/api/meetings/${m}`)).body.durationMs).toBe(4000);
}, 30_000);
