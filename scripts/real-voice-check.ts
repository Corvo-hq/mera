/**
 * Manual check of the post-meeting speaker analysis with REAL models on the GPU (not part of npm test).
 * Needs mera-speech (WhisperLiveKit, :8000) and mera-voiceprint (:8790) running. Do not run it while
 * someone is in a meeting: it shares the GPU.
 *
 *   npx tsx scripts/real-voice-check.ts <dir>
 *
 * <dir> holds lines.tsv ("<speaker>\t<voice>\t<text>" per line), m1.wav… (one per line, 16 kHz mono)
 * and e1.wav… (enrollment clips of speaker A). Speaker A is "me"; B and C have no voiceprint.
 * Prints, per spoken line, who said it and who Mera says said it, plus the AI guesses.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) throw new Error("usage: real-voice-check.ts <dir>");
const wav = (f: string) => {
  const b = readFileSync(join(dir, f));
  const i = b.indexOf("data") + 8;
  return new Int16Array(b.buffer.slice(b.byteOffset + i, b.byteOffset + b.length - ((b.length - i) % 2)));
};
const lines = readFileSync(join(dir, "lines.tsv"), "utf8").trim().split("\n").map((l) => l.split("\t"));

const { startServer, waitFor } = await import("../apps/server/test/support/harness");
const { b64, concat, silence } = await import("../apps/server/test/support/voices");
const srv = await startServer("real-voice");
try {
  const me = await srv.login("me@example.com");
  await me.patch("/api/me", { onboarded: true, name: "Me" });
  await me.put("/api/settings/providers/local", { values: { url: "http://127.0.0.1:8000" } });
  await me.put("/api/settings/providers/builtin", { values: { url: "http://127.0.0.1:8790" } });
  await me.patch("/api/settings/workspace", { asr: "local", voiceprint: "builtin", llm: "mock", postMeetingAnalysis: true, audioRetention: "7d" });
  const en = await me.post("/api/voiceprints/enroll", { consent: true, samples: [1, 2, 3].map((i) => b64(wav(`e${i}.wav`))), language: "zh-TW" });
  if (en.status !== 200) throw new Error(`enroll: ${JSON.stringify(en.body)}`);

  const parts: Int16Array[] = [silence(600)];
  const truth: { who: string; startMs: number; endMs: number; text: string }[] = [];
  let t = 600;
  lines.forEach(([who, , text], i) => {
    const pcm = wav(`m${i + 1}.wav`);
    truth.push({ who, startMs: t, endMs: t + (pcm.length / 16), text });
    parts.push(pcm, silence(700));
    t += pcm.length / 16 + 700;
  });
  parts.push(silence(2000));
  const audio = concat(parts);
  const m = (await me.post("/api/meetings", { title: "Real voices", objective: "Weekly sync", language: "auto" })).body.id;
  const t0 = Date.now();
  const run = await me.runMeeting(m, audio, { realtime: true });
  if (run.fatal) throw new Error(JSON.stringify(run.fatal));
  const live = run.msgs.filter((x: any) => x.type === "segment" && x.segment.isFinal).length;
  const tEnd = Date.now();
  const meeting = await waitFor(async () => {
    const r = await me.get(`/api/meetings/${m}`);
    return ["done", "failed"].includes(r.body.analysis.status) ? r.body : null;
  }, 300_000, 500);
  console.log(`audio ${(audio.length / 16000).toFixed(1)} s · live final lines ${live} · analysis ${meeting.analysis.status} ${meeting.analysis.error ?? ""} in ${((Date.now() - tEnd) / 1000).toFixed(1)} s (meeting ${((tEnd - t0) / 1000).toFixed(0)} s)`);
  console.log("truth:", truth.map((x) => `${x.who} ${(x.startMs / 1000).toFixed(1)}-${(x.endMs / 1000).toFixed(1)}`).join(" | "));
  const tr = (await me.get(`/api/meetings/${m}/transcript`)).body;
  const an = (await me.get(`/api/meetings/${m}/speakers/analysis`)).body.speakers;
  // each transcript line → the truth speaker with most overlap
  const conf = new Map<string, Map<string, number>>();
  for (const s of tr.segments) {
    let best = "?";
    let bo = 0;
    for (const x of truth) {
      const o = Math.min(s.endMs, x.endMs) - Math.max(s.startMs, x.startMs);
      if (o > bo) [best, bo] = [x.who, o];
    }
    const row = conf.get(best) ?? new Map();
    row.set(s.speakerName, (row.get(s.speakerName) ?? 0) + 1);
    conf.set(best, row);
    console.log(`  [${best}] ${(s.startMs / 1000).toFixed(1)}-${(s.endMs / 1000).toFixed(1)} ${s.speakerName.padEnd(8)} ${s.text.slice(0, 60)}`);
  }
  console.log("truth → shown as:", JSON.stringify(Object.fromEntries([...conf].map(([k, v]) => [k, Object.fromEntries(v)]))));
  for (const sp of an) console.log(`  ${sp.speakerLabel}: talk ${(sp.talkMs / 1000).toFixed(1)} s, turns ${sp.turns}, voiceprint ${sp.hasEmbedding}, guess ${JSON.stringify(sp.guess && { name: sp.guess.name, c: sp.guess.confidence, why: sp.guess.reason })}`);
} finally {
  await srv.close();
}
process.exit(0);
