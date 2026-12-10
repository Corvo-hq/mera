import { newId } from "../crypto";
import { pcmToWav } from "./audio";

/** pyannoteAI REST client (https://docs.pyannote.ai). pyannote keeps no voiceprint DB: we store the returned string. */
export class PyannoteClient {
  private base = "https://api.pyannote.ai";
  constructor(private readonly apiKey: string) {}

  private async req<T>(path: string, init: RequestInit = {}): Promise<T> {
    const r = await fetch(`${this.base}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${this.apiKey}`, "content-type": "application/json", ...(init.headers ?? {}) },
    });
    if (!r.ok) throw new Error(`pyannote ${path} HTTP ${r.status}: ${await r.text()}`);
    return (await r.json()) as T;
  }

  test() {
    return this.req<{ status: string; message: string }>("/v1/test");
  }

  /** Upload a WAV to pyannote temporary storage and return its media:// URL. */
  async upload(pcm: Int16Array): Promise<string> {
    const key = `corvo/${newId()}.wav`;
    const media = `media://${key}`;
    const { url } = await this.req<{ url: string }>("/v1/media/input", { method: "POST", body: JSON.stringify({ url: media }) });
    const put = await fetch(url, { method: "PUT", headers: { "content-type": "application/octet-stream" }, body: new Uint8Array(pcmToWav(pcm)) });
    if (!put.ok) throw new Error(`pyannote upload HTTP ${put.status}`);
    return media;
  }

  async waitJob<T>(jobId: string, timeoutMs = 120_000): Promise<T> {
    const t0 = Date.now();
    for (;;) {
      const job = await this.req<{ status: string; output?: T & { error?: string } }>(`/v1/jobs/${jobId}`);
      if (job.status === "succeeded") return job.output as T;
      if (job.status === "failed" || job.status === "canceled") throw new Error(`pyannote job ${job.status}: ${job.output?.error ?? ""}`);
      if (Date.now() - t0 > timeoutMs) throw new Error("pyannote job timed out");
      await new Promise((r) => setTimeout(r, 2000));
    }
  }

  /** Create a voiceprint from ≤30 s of single-speaker audio. */
  async voiceprint(pcm: Int16Array): Promise<string> {
    const maxSamples = 16000 * 29;
    const url = await this.upload(pcm.length > maxSamples ? pcm.subarray(0, maxSamples) : pcm);
    const { jobId } = await this.req<{ jobId: string }>("/v1/voiceprint", { method: "POST", body: JSON.stringify({ url, model: "precision-2" }) });
    const out = await this.waitJob<{ voiceprint: string }>(jobId);
    return out.voiceprint;
  }

  /** Identify enrolled speakers in a recording. Returns diarized-speaker -> label matches with confidence. */
  async identify(pcm: Int16Array, voiceprints: { label: string; voiceprint: string }[], threshold: number) {
    const url = await this.upload(pcm);
    const { jobId } = await this.req<{ jobId: string }>("/v1/identify", {
      method: "POST",
      body: JSON.stringify({ url, voiceprints: voiceprints.slice(0, 50), matching: { threshold, exclusive: true }, model: "precision-2" }),
    });
    return this.waitJob<{
      diarization: { speaker: string; start: number; end: number }[];
      identification: { speaker: string; start: number; end: number; diarizationSpeaker: string; match: string | null }[];
      voiceprints?: { speaker: string; match: string | null; confidence: Record<string, number> }[];
    }>(jobId, 600_000);
  }
}
