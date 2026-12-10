import { describe, expect, it } from "vitest";
import { assignSpeakers, averageEmbeddings, cosine, matchVoice } from "../src/voice/matching";
import { spectralVoiceDescriptor } from "../src/voice/embedders";
import { AudioRing, pcmToWav } from "../src/voice/audio";

const v = (...x: number[]) => x;
describe("cosine matching", () => {
  it("cosine basics", () => {
    expect(cosine(v(1, 0), v(1, 0))).toBeCloseTo(1);
    expect(cosine(v(1, 0), v(0, 1))).toBeCloseTo(0);
    expect(cosine(v(1, 0), v(-1, 0))).toBeCloseTo(-1);
    expect(cosine(v(1, 0), v(1, 0, 0))).toBe(0);
  });
  const enrolled = [
    { userId: "me", name: "Me", embedding: v(1, 0, 0) },
    { userId: "amy", name: "Amy", embedding: v(0, 1, 0) },
  ];
  it("matches above threshold only", () => {
    expect(matchVoice(v(0.9, 0.1, 0), enrolled, 0.5)?.userId).toBe("me");
    expect(matchVoice(v(0, 0, 1), enrolled, 0.5)).toBeNull();
  });
  it("refuses ambiguous matches (margin)", () => {
    expect(matchVoice(v(1, 1, 0), enrolled, 0.5)).toBeNull();
  });
  it("assigns exclusively: one person never gets two labels", () => {
    const m = assignSpeakers(
      [
        { label: "S1", embedding: v(0.95, 0.05, 0) },
        { label: "S2", embedding: v(0.8, 0.2, 0) },
        { label: "S3", embedding: v(0.1, 0.9, 0) },
      ],
      enrolled,
      0.5,
    );
    expect(m.get("S1")?.userId).toBe("me");
    expect(m.has("S2")).toBe(false);
    expect(m.get("S3")?.userId).toBe("amy");
  });
  it("averages enrollment embeddings to a unit vector", () => {
    const a = averageEmbeddings([v(2, 0), v(0, 2)]);
    expect(Math.hypot(...a)).toBeCloseTo(1);
    expect(a[0]).toBeCloseTo(a[1]);
  });
});

function tone(f0: number, formants: number[], seconds = 3, seed = 0) {
  const sr = 16000;
  const out = new Int16Array(sr * seconds);
  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    let s = 0;
    for (let k = 1; k * f0 < 7000; k++) s += formants.reduce((a, F) => a + Math.exp(-((k * f0 - F) ** 2) / 64800), 0.02) * Math.sin(2 * Math.PI * k * f0 * t + seed);
    out[i] = Math.max(-32767, Math.min(32767, s * 3000 * (0.6 + 0.4 * Math.sin(2 * Math.PI * 3 * t))));
  }
  return out;
}
describe("mock spectral embedder", () => {
  it("same voice is closer to itself than to a different voice", () => {
    const a1 = spectralVoiceDescriptor(tone(120, [700, 1200, 2600], 3, 0));
    const a2 = spectralVoiceDescriptor(tone(122, [700, 1200, 2600], 3, 1));
    const b = spectralVoiceDescriptor(tone(220, [350, 2200, 3000], 3, 0));
    expect(cosine(a1, a2)).toBeGreaterThan(cosine(a1, b));
    expect(cosine(a1, a2)).toBeGreaterThan(0.8);
  });
});

describe("audio utils", () => {
  it("ring buffer slices by stream time", () => {
    const r = new AudioRing(60);
    r.push(new Int16Array(16000).fill(1));
    r.push(new Int16Array(16000).fill(2));
    const s = r.slice(500, 1500);
    expect(s.length).toBe(16000);
    expect(s[0]).toBe(1);
    expect(s[s.length - 1]).toBe(2);
  });
  it("writes a valid WAV header", () => {
    const w = pcmToWav(new Int16Array(160));
    expect(w.subarray(0, 4).toString()).toBe("RIFF");
    expect(w.readUInt32LE(24)).toBe(16000);
    expect(w.length).toBe(44 + 320);
  });
});
