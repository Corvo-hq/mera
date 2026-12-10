import WebSocket from "ws";
import type { NormalizedSegment } from "@ravenote/shared";
import type { AsrProvider, AsrSession, AsrStartOptions } from "./types";
import { joinWords } from "./accumulator";

interface DgWord {
  word: string;
  punctuated_word?: string;
  start: number;
  end: number;
  speaker?: number;
  language?: string;
}
export interface DgResults {
  type: "Results";
  start: number;
  duration: number;
  is_final: boolean;
  speech_final?: boolean;
  channel: { alternatives: { transcript: string; words: DgWord[]; languages?: string[] }[] };
}

/**
 * Normalize a Deepgram `Results` message. Interim results become a single segment keyed by the
 * window start; final results are split into speaker runs (first run reuses the interim id).
 */
export function normalizeDeepgram(msg: DgResults): NormalizedSegment[] {
  const alt = msg.channel?.alternatives?.[0];
  if (!alt || !alt.transcript?.trim()) return [];
  const startMs = Math.round(msg.start * 1000);
  const baseId = `dg-${startMs}`;
  const words = alt.words ?? [];
  const lang = alt.languages?.[0] ?? null;
  const toTokens = (ws: DgWord[]) =>
    ws.map((w) => ({ text: w.punctuated_word ?? w.word, startMs: Math.round(w.start * 1000), endMs: Math.round(w.end * 1000), speaker: w.speaker == null ? null : String(w.speaker), lang: w.language ?? lang }));
  if (!msg.is_final || !words.length) {
    return [
      {
        segmentId: baseId,
        text: words.length ? joinWords(toTokens(words)) : alt.transcript,
        isFinal: msg.is_final,
        speakerLabel: words[0]?.speaker == null ? null : String(words[0].speaker),
        startMs,
        endMs: Math.round((msg.start + msg.duration) * 1000),
        lang,
      },
    ];
  }
  const runs: DgWord[][] = [];
  for (const w of words) {
    const last = runs[runs.length - 1];
    if (last && last[0].speaker === w.speaker) last.push(w);
    else runs.push([w]);
  }
  return runs.map((run, i) => {
    const tokens = toTokens(run);
    return {
      segmentId: i === 0 ? baseId : `${baseId}-${i}`,
      text: joinWords(tokens),
      isFinal: true,
      speakerLabel: tokens[0].speaker,
      startMs: tokens[0].startMs,
      endMs: tokens[tokens.length - 1].endMs,
      lang: run.find((w) => w.language)?.language ?? lang,
    };
  });
}

export function deepgramUrl(opts: Pick<AsrStartOptions, "config" | "language" | "vocabulary">): string {
  const p = new URLSearchParams({
    model: opts.config.model || "nova-3",
    encoding: "linear16",
    sample_rate: "16000",
    channels: "1",
    interim_results: "true",
    smart_format: "true",
    punctuate: "true",
    diarize_model: "latest",
    endpointing: "300",
    utterance_end_ms: "1000",
  });
  // language=multi gives zh/en code-switching (Mandarin output is Simplified); zh-TW is monolingual Traditional.
  const lang = opts.language === "auto" ? opts.config.language || "multi" : opts.language;
  p.set("language", lang);
  if (lang === "multi") {
    p.append("language_hint", "zh");
    p.append("language_hint", "en");
  }
  for (const term of opts.vocabulary.slice(0, 100)) p.append("keyterm", term);
  return `wss://api.deepgram.com/v1/listen?${p.toString()}`;
}

export const deepgram: AsrProvider = {
  id: "deepgram",
  async start(opts) {
    const ws = new WebSocket(deepgramUrl(opts), { headers: { Authorization: `Token ${opts.config.apiKey}` } });
    await new Promise<void>((res, rej) => {
      ws.once("open", () => res());
      ws.once("unexpected-response", (_req, r) => rej(new Error(`Deepgram handshake failed: HTTP ${r.statusCode}`)));
      ws.once("error", rej);
    });
    let lastSend = Date.now();
    const keepAlive = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN && Date.now() - lastSend > 4000) ws.send(JSON.stringify({ type: "KeepAlive" }));
    }, 2000);
    let closed: () => void = () => {};
    const closedP = new Promise<void>((r) => (closed = r));
    ws.on("message", (data, isBinary) => {
      if (isBinary) return;
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === "Results") for (const s of normalizeDeepgram(msg)) opts.onSegment(s);
        else if (msg.type === "Error") opts.onError(new Error(msg.description || msg.message || "Deepgram error"));
      } catch (e) {
        opts.onError(e as Error);
      }
    });
    ws.on("close", (code, reason) => {
      clearInterval(keepAlive);
      if (code !== 1000 && code !== 1005) opts.onError(new Error(`Deepgram closed ${code} ${reason.toString()}`));
      closed();
      opts.onClose?.();
    });
    ws.on("error", (e) => opts.onError(e));
    const session: AsrSession = {
      provider: "deepgram",
      sendAudio(chunk) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(chunk);
          lastSend = Date.now();
        }
      },
      async finish() {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "CloseStream" }));
        await Promise.race([closedP, new Promise((r) => setTimeout(r, 5000))]);
      },
      close() {
        clearInterval(keepAlive);
        ws.close();
      },
    };
    return session;
  },
  async test(config) {
    const r = await fetch("https://api.deepgram.com/v1/projects", { headers: { Authorization: `Token ${config.apiKey}` } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const body = (await r.json()) as { projects?: { name: string }[] };
    return `OK · ${body.projects?.length ?? 0} project(s)`;
  },
};
