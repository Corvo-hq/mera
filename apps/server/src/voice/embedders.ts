import { pcmToWav, SAMPLE_RATE, voicedOnly } from "./audio";
import { l2normalize } from "./matching";

export interface VoiceEmbedder {
  id: string;
  /** Embedding comparable by cosine similarity across calls of the same embedder. */
  embed(pcm: Int16Array): Promise<number[]>;
  test(): Promise<string>;
}

/**
 * Self-hosted Ravenote Voiceprint Service (services/voiceprint): SpeechBrain ECAPA-TDNN, 192-d.
 * POST {url}/embed with a WAV body -> { embedding: number[], dims: number }.
 */
export function corvoEmbedder(cfg: Record<string, string>): VoiceEmbedder {
  const base = (cfg.url || "http://localhost:8790").replace(/\/$/, "");
  const headers: Record<string, string> = { "content-type": "audio/wav" };
  if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`;
  return {
    id: "corvo",
    async embed(pcm) {
      const r = await fetch(`${base}/embed`, { method: "POST", headers, body: new Uint8Array(pcmToWav(pcm)) });
      if (!r.ok) throw new Error(`Voiceprint service HTTP ${r.status}: ${await r.text()}`);
      const body = (await r.json()) as { embedding: number[] };
      return body.embedding;
    },
    async test() {
      const r = await fetch(`${base}/health`, { headers: cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {} });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const body = (await r.json()) as { model?: string; dims?: number };
      return `OK · ${body.model ?? "model"} (${body.dims ?? "?"}-d)`;
    },
  };
}

/**
 * Dependency-free "mock" embedder for development: a long-term spectral-shape + pitch descriptor.
 * It separates clearly different voices in quiet conditions but is NOT a real speaker model —
 * use the Ravenote Voiceprint Service (ECAPA) or pyannoteAI for real meetings.
 */
export function mockEmbedder(): VoiceEmbedder {
  return {
    id: "mock",
    async embed(pcm) {
      return spectralVoiceDescriptor(pcm);
    },
    async test() {
      return "OK · built-in spectral descriptor (development only)";
    },
  };
}

const BANDS = 24;
const FRAME = 512;
let bandEdges: number[] | null = null;
function edges() {
  if (bandEdges) return bandEdges;
  // mel-spaced edges between 80 Hz and 7600 Hz over FFT bins of a 512-point frame
  const mel = (f: number) => 2595 * Math.log10(1 + f / 700);
  const inv = (m: number) => 700 * (10 ** (m / 2595) - 1);
  const lo = mel(80);
  const hi = mel(7600);
  bandEdges = Array.from({ length: BANDS + 1 }, (_, i) => Math.round((inv(lo + ((hi - lo) * i) / BANDS) / SAMPLE_RATE) * FRAME));
  return bandEdges;
}

/** naive DFT magnitude for bins [0, FRAME/2) — fine for a few hundred frames */
function power(frame: Float32Array): Float32Array {
  const n = frame.length;
  const out = new Float32Array(n / 2);
  for (let k = 1; k < n / 2; k++) {
    let re = 0;
    let im = 0;
    const w = (-2 * Math.PI * k) / n;
    for (let t = 0; t < n; t += 2) {
      // decimated inner loop keeps cost low; adequate for a coarse spectral envelope
      re += frame[t] * Math.cos(w * t);
      im += frame[t] * Math.sin(w * t);
    }
    out[k] = re * re + im * im;
  }
  return out;
}

function pitchHz(frame: Float32Array): number {
  let best = 0;
  let bestLag = 0;
  for (let lag = Math.floor(SAMPLE_RATE / 400); lag <= Math.floor(SAMPLE_RATE / 70); lag++) {
    let s = 0;
    for (let i = 0; i + lag < frame.length; i++) s += frame[i] * frame[i + lag];
    if (s > best) (best = s), (bestLag = lag);
  }
  return bestLag ? SAMPLE_RATE / bestLag : 0;
}

export function spectralVoiceDescriptor(pcmIn: Int16Array): number[] {
  const pcm = voicedOnly(pcmIn);
  const e = edges();
  const sum = new Float64Array(BANDS);
  const sq = new Float64Array(BANDS);
  const pitches: number[] = [];
  let frames = 0;
  const win = new Float32Array(FRAME);
  const hop = FRAME * 2; // sparse sampling of frames keeps it fast
  for (let i = 0; i + FRAME <= pcm.length && frames < 400; i += hop) {
    for (let t = 0; t < FRAME; t++) win[t] = (pcm[i + t] / 32768) * (0.5 - 0.5 * Math.cos((2 * Math.PI * t) / (FRAME - 1)));
    const p = power(win);
    const logs: number[] = [];
    for (let b = 0; b < BANDS; b++) {
      let s = 1e-9;
      for (let k = e[b]; k < Math.max(e[b] + 1, e[b + 1]); k++) s += p[k] ?? 0;
      logs.push(Math.log(s));
    }
    const mean = logs.reduce((a, x) => a + x, 0) / BANDS;
    for (let b = 0; b < BANDS; b++) {
      const v = logs[b] - mean; // spectral shape, loudness-independent
      sum[b] += v;
      sq[b] += v * v;
    }
    if (frames % 3 === 0) {
      const f0 = pitchHz(win);
      if (f0 > 70 && f0 < 400) pitches.push(f0);
    }
    frames++;
  }
  if (!frames) return new Array(BANDS * 2 + 2).fill(0);
  const vec: number[] = [];
  for (let b = 0; b < BANDS; b++) vec.push(sum[b] / frames);
  for (let b = 0; b < BANDS; b++) vec.push(Math.sqrt(Math.max(0, sq[b] / frames - (sum[b] / frames) ** 2)) - 1);
  pitches.sort((a, b) => a - b);
  const med = pitches.length ? pitches[Math.floor(pitches.length / 2)] : 150;
  vec.push(((Math.log(med) - Math.log(150)) / 0.3) * 2, 0);
  return l2normalize(vec);
}
