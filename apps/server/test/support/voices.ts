/**
 * Synthetic "voices" for tests that must not depend on GPU models: a glottal-pulse source at a
 * fixed pitch shaped by a voice's formants, with syllable-rate amplitude modulation so it passes
 * the voiced-speech filter. Different pitches/formants give clearly different spectral voiceprints
 * with the built-in mock embedder; the same voice always gives the same one.
 */
export interface Voice {
  f0: number;
  formants: [number, number, number];
}
export const VOICES: Record<"A" | "B" | "C", Voice> = {
  A: { f0: 115, formants: [600, 1150, 2500] },
  B: { f0: 215, formants: [400, 2000, 2900] },
  C: { f0: 165, formants: [750, 1300, 3300] },
};

const SR = 16000;

export function speak(v: Voice, ms: number, seed = 1): Int16Array {
  const n = Math.floor((ms / 1000) * SR);
  const out = new Int16Array(n);
  let phase = 0;
  let rnd = seed;
  const rand = () => ((rnd = (rnd * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) - 0.5;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const f = v.f0 * (1 + 0.03 * Math.sin(2 * Math.PI * 5 * t));
    phase += f / SR;
    let s = 0;
    for (let h = 1; h * v.f0 < 4000; h++) {
      const fh = h * v.f0;
      let g = 1 / h;
      for (const fm of v.formants) g += 2.5 / (1 + ((fh - fm) / 120) ** 2);
      s += g * Math.sin(2 * Math.PI * h * phase);
    }
    const env = 0.55 + 0.45 * Math.sin(2 * Math.PI * 4 * t);
    out[i] = Math.max(-32767, Math.min(32767, Math.round((s * 0.06 * env + rand() * 0.002) * 32767)));
  }
  return out;
}

export function silence(ms: number): Int16Array {
  return new Int16Array(Math.floor((ms / 1000) * SR));
}

export function concat(parts: Int16Array[]): Int16Array {
  const out = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export const b64 = (pcm: Int16Array) => Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength).toString("base64");
