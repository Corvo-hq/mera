import WebSocket from "ws";
import * as OpenCC from "opencc-js";
import type { NormalizedSegment } from "@mera/shared";
import type { AsrProvider, AsrSession, AsrStartOptions } from "./types";

/**
 * "Local (this computer)": a WhisperLiveKit server running on the user's own machine
 * (services/speech-local). We speak its native /asr WebSocket with raw PCM input:
 * client sends PCM16LE 16 kHz mono frames and an empty frame to finish; the server
 * answers with the full list of committed `lines` (with speaker ids) plus an
 * uncommitted `buffer_transcription` tail.
 */

export const LOCAL_ASR_DEFAULT_URL = "ws://127.0.0.1:8000";

export interface WlkLine {
  speaker: number;
  text: string;
  start: string;
  end: string;
  detected_language?: string;
}
export interface WlkUpdate {
  type?: string;
  status?: string;
  lines?: WlkLine[];
  buffer_transcription?: string;
  buffer_diarization?: string;
}

const toTraditional = OpenCC.Converter({ from: "cn", to: "twp" });

/** "0:01:02.5" → 62500 */
export function hmsToMs(s: string | number | undefined): number {
  if (typeof s === "number") return Math.round(s * 1000);
  if (!s) return 0;
  const parts = s.split(":").map(Number);
  let sec = 0;
  for (const p of parts) sec = sec * 60 + (Number.isFinite(p) ? p : 0);
  return Math.round(sec * 1000);
}

export function localUrl(config: Record<string, string>, language: AsrStartOptions["language"], vocabulary: string[]): string {
  const base = (config.url || LOCAL_ASR_DEFAULT_URL).replace(/\/+$/, "").replace(/^http/, "ws");
  const p = new URLSearchParams({ language: language === "en" ? "en" : language === "zh-TW" ? "zh" : config.language || "auto" });
  if (vocabulary.length) p.set("context", vocabulary.join(", ").slice(0, 1000));
  return `${base}/asr?${p.toString()}`;
}

/**
 * Turns WhisperLiveKit's "full state" updates into segment upserts. Every committed line but the
 * last is final; the last line (still growing) plus the uncommitted buffer is interim. Lines with
 * speaker -2 are silence. Only changed segments are emitted.
 */
const CJK = "\\u3400-\\u9fff\\uf900-\\ufaff";
const FULLWIDTH: Record<string, string> = { "!": "！", "?": "？", ",": "，", ";": "；", ":": "：", ".": "。" };

/** Drop emoji/markup the models sometimes emit, and use full-width punctuation next to Chinese. */
export function cleanText(t: string): string {
  return t
    .replace(/<\|[^|]*\|>/g, "")
    .replace(/[\p{Extended_Pictographic}\u{FE0F}]/gu, "")
    .replace(new RegExp(`(?<=[${CJK}])\\s*([!?,;:.])|([!?,;:.])\\s*(?=[${CJK}])`, "g"), (_m, a, b) => FULLWIDTH[a ?? b])
    .replace(/。{2,}/g, "。")
    .replace(/([，。！？])[，。]+/g, "$1")
    .replace(/(^|[^.])\.{2,3}(?!\.)/g, "$1.")
    .replace(/\s+/g, " ")
    .trim();
}

export class WlkNormalizer {
  private sent = new Map<number, string>();
  private finalized = new Set<number>();
  constructor(private traditional: boolean) {}

  private fix(t: string) {
    return cleanText(this.traditional ? toTraditional(t) : t);
  }

  update(msg: WlkUpdate, flush = false): NormalizedSegment[] {
    const out: NormalizedSegment[] = [];
    const lines = (msg.lines ?? []).map((l, i) => ({ l, i })).filter(({ l }) => l.speaker !== -2 && l.text?.trim());
    const buffer = (msg.buffer_transcription ?? "").trim();
    lines.forEach(({ l, i }, k) => {
      const isLast = k === lines.length - 1;
      const isFinal = flush || !isLast;
      if (this.finalized.has(i)) return;
      const text = this.fix(isLast && buffer ? `${l.text} ${buffer}` : l.text);
      const key = `${isFinal}|${l.speaker}|${text}`;
      if (this.sent.get(i) === key) return;
      this.sent.set(i, key);
      if (isFinal) this.finalized.add(i);
      out.push({
        segmentId: `local-${i}`,
        text,
        isFinal,
        speakerLabel: l.speaker > 0 ? String(l.speaker) : null,
        startMs: hmsToMs(l.start),
        endMs: hmsToMs(l.end),
        lang: l.detected_language ?? null,
      });
    });
    // Nothing committed yet: show the buffer as a live interim line.
    if (!lines.length && buffer && !flush) {
      const text = this.fix(buffer);
      if (this.sent.get(-1) !== text) {
        this.sent.set(-1, text);
        out.push({ segmentId: "local-0", text, isFinal: false, speakerLabel: null, startMs: 0, endMs: 0, lang: null });
      }
    }
    return out;
  }
}

export const localAsr: AsrProvider = {
  id: "local",
  async start(opts) {
    const ws = new WebSocket(localUrl(opts.config, opts.language, opts.vocabulary));
    await new Promise<void>((res, rej) => {
      ws.once("open", () => res());
      ws.once("unexpected-response", (_req, r) => rej(new Error(`Local speech server handshake failed: HTTP ${r.statusCode}`)));
      ws.once("error", (e) => rej(new Error(`Local speech server not reachable (${(e as Error).message}). Is services/speech-local running?`)));
    });
    const norm = new WlkNormalizer(opts.language !== "en");
    let last: WlkUpdate = {};
    let done: () => void = () => {};
    const doneP = new Promise<void>((r) => (done = r));
    ws.on("message", (data, isBinary) => {
      if (isBinary) return;
      try {
        const msg = JSON.parse(data.toString()) as WlkUpdate & { error?: string };
        if (msg.type === "config") return;
        if (msg.type === "ready_to_stop") {
          for (const s of norm.update(last, true)) opts.onSegment(s);
          done();
          return;
        }
        if (msg.error) return opts.onError(new Error(msg.error));
        if (msg.lines || msg.buffer_transcription != null) {
          last = msg;
          for (const s of norm.update(msg)) opts.onSegment(s);
        }
      } catch (e) {
        opts.onError(e as Error);
      }
    });
    ws.on("close", (code, reason) => {
      if (code !== 1000 && code !== 1005) opts.onError(new Error(`Local speech server closed ${code} ${reason.toString()}`));
      for (const s of norm.update(last, true)) opts.onSegment(s);
      done();
      opts.onClose?.();
    });
    ws.on("error", (e) => opts.onError(e));
    const session: AsrSession = {
      provider: "local",
      sendAudio(chunk) {
        if (ws.readyState === WebSocket.OPEN) ws.send(chunk);
      },
      async finish() {
        if (ws.readyState === WebSocket.OPEN) {
          // A little trailing silence lets the streaming policy commit the last words before we end.
          ws.send(Buffer.alloc(16000 * 2 * 1.5));
          ws.send(Buffer.alloc(0));
        }
        await Promise.race([doneP, new Promise((r) => setTimeout(r, 8000))]);
      },
      close() {
        ws.close();
      },
    };
    return session;
  },
  async test(config) {
    const base = (config.url || LOCAL_ASR_DEFAULT_URL).replace(/\/+$/, "").replace(/^ws/, "http");
    const r = await fetch(`${base}/health`, { signal: AbortSignal.timeout(3000) }).catch((e) => {
      throw new Error(`Not reachable at ${base} (${(e as Error).message})`);
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return `OK · local speech server at ${base}`;
  },
};
