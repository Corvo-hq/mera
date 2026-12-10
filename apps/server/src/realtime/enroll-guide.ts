import type { WebSocket } from "ws";
import { ENROLL_PASSAGES, type Locale } from "@ravenote/shared";
import type { AuthCtx } from "../auth";
import { getAsr } from "../asr";
import type { AsrSession } from "../asr/types";
import { getProviderConfig, getSettings } from "../providers/registry";
import { bufferToInt16, rms } from "../voice/audio";

/**
 * Reading guide for voiceprint enrollment (/ws/enroll?language=zh-TW).
 * The browser streams PCM16 16 kHz while the person reads a passage; we stream it to the workspace's ASR
 * and send back what has been heard so far, which the browser aligns against the passage to light up words.
 * Audio is only forwarded, never stored here (the enrollment upload is a separate, consented request).
 *
 * Client → server: binary PCM frames; {"type":"passage","index":n} to start a passage (resets the heard text).
 * Server → client: {"type":"ready","mode":"asr"|"simulated"}, {"type":"heard","text":"…"}, {"type":"error","message":"…"}.
 *
 * With the mock provider (or browser-only Web Speech), the guide is simulated: voiced audio advances through
 * the passage at a natural reading pace, so the whole flow can be tried without any API key.
 */
export class EnrollGuide {
  private asr: AsrSession | null = null;
  private finals = new Map<string, string>();
  private interim = new Map<string, string>();
  private resetSeen = new Set<string>();
  private passage = "";
  private voicedMs = 0;
  private mode: "asr" | "simulated" = "simulated";

  constructor(
    private readonly ws: WebSocket,
    private readonly a: AuthCtx,
    private readonly language: Locale,
    private readonly log: { warn: (m: string) => void },
  ) {
    ws.on("message", (data, isBinary) => {
      if (isBinary) this.onAudio(data as Buffer);
      else this.onText(String(data));
    });
    ws.on("close", () => this.asr?.close());
    void this.start();
  }

  private send(m: unknown) {
    if (this.ws.readyState === this.ws.OPEN) this.ws.send(JSON.stringify(m));
  }

  private async start() {
    const id = getSettings(this.a.workspaceId).asr;
    const cfg = id === "mock" || id === "webspeech" ? null : getProviderConfig(this.a.workspaceId, id as any);
    const provider = id === "mock" || id === "webspeech" ? null : getAsr(id);
    if (provider && cfg?.apiKey) {
      try {
        this.asr = await provider.start({
          config: cfg,
          language: this.language,
          vocabulary: [],
          translateTo: null,
          onSegment: (s) => {
            if (this.resetSeen.has(s.segmentId)) return;
            (s.isFinal ? this.finals : this.interim).set(s.segmentId, s.text);
            if (s.isFinal) this.interim.delete(s.segmentId);
            this.send({ type: "heard", text: this.heardText() });
          },
          onError: (e) => {
            this.log.warn(`[enroll-guide:${id}] ${e.message}`);
            this.send({ type: "error", message: e.message });
          },
        });
        this.mode = "asr";
      } catch (e) {
        this.log.warn(`[enroll-guide:${id}] ${(e as Error).message}; falling back to the simulated guide`);
      }
    }
    this.send({ type: "ready", mode: this.mode });
  }

  private heardText() {
    return [...this.finals.values(), ...this.interim.values()].join(" ");
  }

  private onText(raw: string) {
    let msg: { type?: string; index?: number };
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg.type === "passage") {
      const list = ENROLL_PASSAGES[this.language];
      this.passage = list[Math.max(0, Math.min(list.length - 1, msg.index ?? 0))];
      // ignore anything already in flight from the previous passage
      for (const k of [...this.finals.keys(), ...this.interim.keys()]) this.resetSeen.add(k);
      this.finals.clear();
      this.interim.clear();
      this.voicedMs = 0;
      this.send({ type: "heard", text: "" });
    }
  }

  private onAudio(buf: Buffer) {
    if (this.asr) {
      this.asr.sendAudio(buf);
      return;
    }
    if (!this.passage) return;
    const pcm = bufferToInt16(buf);
    if (rms(pcm) >= 0.01) this.voicedMs += (pcm.length / 16000) * 1000;
    this.send({ type: "heard", text: simulatedHeard(this.passage, this.language, this.voicedMs) });
  }
}

/** Simulated recognition: the first N units of the passage, N from voiced time at a natural reading pace. */
export function simulatedHeard(passage: string, language: Locale, voicedMs: number): string {
  if (language === "zh-TW") {
    const chars = Array.from(passage);
    let n = Math.floor((voicedMs / 1000) * 4.2); // ~4 characters per second
    let out = "";
    for (const ch of chars) {
      if (/[\p{L}\p{N}]/u.test(ch)) {
        if (n <= 0) break;
        n--;
      }
      out += ch;
    }
    return out;
  }
  const words = passage.split(/\s+/).filter(Boolean);
  return words.slice(0, Math.floor((voicedMs / 1000) * 2.6)).join(" "); // ~155 words per minute
}
