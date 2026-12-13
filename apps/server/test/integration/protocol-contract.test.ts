import { afterAll, expect, it } from "vitest";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { MOCK_SCRIPT } from "../../src/asr/mock";
import { b64, concat, silence, speak, VOICES } from "../support/voices";
import { startServer } from "../support/harness";

/**
 * Contract between the server and the Rust desktop client (crates/mera-protocol): a real meeting's
 * WebSocket messages are compared with packages/shared/fixtures/realtime-server.jsonl, which the
 * Rust tests parse line by line. If the server starts sending a message shape the fixture lacks,
 * this fails until the fixture is re-recorded (UPDATE_FIXTURES=1 npm test) and the Rust tests pass.
 */
const FIXTURE = resolve(import.meta.dirname, "../../../../packages/shared/fixtures/realtime-server.jsonl");

/** "type" plus every key path, so a renamed or added field counts as a new shape */
function shape(v: unknown, path = ""): string[] {
  if (Array.isArray(v)) return v.length ? shape(v[0], `${path}[]`) : [`${path}[]`];
  if (v && typeof v === "object") return Object.entries(v).flatMap(([k, x]) => [`${path}.${k}`, ...shape(x, `${path}.${k}`)]);
  return [];
}
// interim and final lines are kept apart: a caption window has to handle both
const sig = (m: { type: string; segment?: { isFinal: boolean } }) => `${m.type}${m.segment ? (m.segment.isFinal ? ":final" : ":interim") : ""} ${[...new Set(shape(m))].sort().join(" ")}`;

let srv: Awaited<ReturnType<typeof startServer>>;
afterAll(async () => srv?.close());

it("the server sends only message shapes the desktop client's fixture covers", async () => {
  srv = await startServer("contract");
  const me = await srv.login("contract@example.com");
  await me.patch("/api/settings/workspace", { asr: "mock", voiceprint: "mock", llm: "mock", liveCards: true, speakerThreshold: 0.9 });
  await me.post("/api/voiceprints/enroll", { consent: true, samples: [b64(speak(VOICES.A, 4000, 1)), b64(speak(VOICES.A, 4000, 2))] });
  const m = (await me.post("/api/meetings", { title: "Contract", objective: "Contract" })).body.id;
  const voiceOf: Record<string, keyof typeof VOICES> = { "1": "A", "2": "B", "3": "C" };
  const parts = [silence(300)];
  MOCK_SCRIPT.forEach((l, i) => parts.push(speak(VOICES[voiceOf[l.speaker]], l.ms, i + 7), silence(400)));
  const run = await me.runMeeting(m, concat([...parts, silence(1500)]));
  expect(run.fatal).toBeNull();

  const live = new Map<string, object>();
  for (const msg of run.msgs) if (!live.has(sig(msg))) live.set(sig(msg), msg);
  if (process.env.UPDATE_FIXTURES) {
    writeFileSync(FIXTURE, [...live.values()].map((x) => JSON.stringify(x)).join("\n") + "\n");
    return;
  }
  const recorded = new Set(readFileSync(FIXTURE, "utf8").trim().split("\n").map((l) => sig(JSON.parse(l))));
  const missing = [...live.keys()].filter((k) => !recorded.has(k));
  expect(missing, "re-record with UPDATE_FIXTURES=1 npm test, then run cargo test").toEqual([]);
  for (const t of ["ready", "phase", "segment", "speakers", "ended"]) expect([...live.keys()].some((k) => k.split(/[ :]/)[0] === t), `no ${t} message`).toBe(true);
}, 60_000);
