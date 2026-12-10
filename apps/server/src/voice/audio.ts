export const SAMPLE_RATE = 16000;

export function bufferToInt16(buf: Buffer): Int16Array {
  // copy to guarantee 2-byte alignment
  const copy = Buffer.alloc(buf.length - (buf.length % 2));
  buf.copy(copy, 0, 0, copy.length);
  return new Int16Array(copy.buffer, copy.byteOffset, copy.length / 2);
}

export function pcmToWav(pcm: Int16Array, sampleRate = SAMPLE_RATE): Buffer {
  const data = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write("WAVE", 8);
  h.write("fmt ", 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(1, 22); // mono
  h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

export function concatInt16(parts: Int16Array[]): Int16Array {
  const out = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export function rms(pcm: Int16Array): number {
  if (!pcm.length) return 0;
  let s = 0;
  for (let i = 0; i < pcm.length; i++) s += pcm[i] * pcm[i];
  return Math.sqrt(s / pcm.length) / 32768;
}

/** Keep only frames with speech-like energy (simple energy VAD). */
export function voicedOnly(pcm: Int16Array, frame = 480, minRms = 0.01): Int16Array {
  const parts: Int16Array[] = [];
  for (let i = 0; i + frame <= pcm.length; i += frame) {
    const f = pcm.subarray(i, i + frame);
    if (rms(f) >= minRms) parts.push(f);
  }
  return concatInt16(parts);
}

/**
 * Rolling store of the meeting's audio, addressable by stream time (ms).
 * Used to cut per-speaker audio for voiceprint matching without keeping the whole meeting.
 */
export class AudioRing {
  private chunks: { startSample: number; pcm: Int16Array }[] = [];
  private total = 0;
  constructor(private readonly maxSeconds = 180) {}
  get durationMs() {
    return (this.total / SAMPLE_RATE) * 1000;
  }
  push(pcm: Int16Array) {
    this.chunks.push({ startSample: this.total, pcm });
    this.total += pcm.length;
    const minSample = this.total - this.maxSeconds * SAMPLE_RATE;
    while (this.chunks.length && this.chunks[0].startSample + this.chunks[0].pcm.length < minSample) this.chunks.shift();
  }
  slice(startMs: number, endMs: number): Int16Array {
    const a = Math.max(0, Math.floor((startMs / 1000) * SAMPLE_RATE));
    const b = Math.min(this.total, Math.ceil((endMs / 1000) * SAMPLE_RATE));
    const parts: Int16Array[] = [];
    for (const c of this.chunks) {
      const cs = c.startSample;
      const ce = cs + c.pcm.length;
      if (ce <= a || cs >= b) continue;
      parts.push(c.pcm.subarray(Math.max(0, a - cs), Math.min(c.pcm.length, b - cs)));
    }
    return concatInt16(parts);
  }
}
