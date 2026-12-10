// Stream a 16 kHz mono WAV in real time through an ASR provider and report latency + transcript.
import { readFileSync } from "node:fs";
import { getAsr } from "../apps/server/src/asr";
const [, , file, provider = "local", cfgJson = "{}"] = process.argv;
const wav = readFileSync(file);
const pcm = wav.subarray(44);
const segs = new Map<string, { text: string; speaker: string | null; final: boolean }>();
let firstText = 0;
const t0 = Date.now();
const lat: number[] = [];
const s = await getAsr(provider)!.start({
  config: JSON.parse(cfgJson), language: "auto", vocabulary: [], translateTo: null,
  onSegment: (g) => {
    if (!firstText && g.text) firstText = Date.now() - t0;
    if (g.isFinal && !segs.get(g.segmentId)?.final && g.endMs) lat.push(Date.now() - t0 - g.endMs);
    segs.set(g.segmentId, { text: g.text, speaker: g.speakerLabel, final: g.isFinal });
  },
  onError: (e) => console.error("ERR", e.message),
});
const chunk = 3200; // 100 ms
for (let i = 0; i < pcm.length; i += chunk) {
  s.sendAudio(pcm.subarray(i, i + chunk));
  await new Promise((r) => setTimeout(r, 100));
}
const tEnd = Date.now();
await s.finish();
s.close();
console.log(JSON.stringify({ firstTextMs: firstText, finishAfterAudioMs: Date.now() - tEnd, medianFinalLagMs: lat.sort((a, b) => a - b)[Math.floor(lat.length / 2)] ?? null }));
for (const [id, g] of segs) console.log(`${id}\t[${g.speaker}]\t${g.final ? "F" : "i"}\t${g.text}`);
