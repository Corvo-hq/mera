import WebSocket from "ws";
import type { AsrProvider, AsrSession, AsrStartOptions, AsrToken } from "./types";
import { TokenAccumulator } from "./accumulator";

export interface SonioxToken {
  text: string;
  start_ms?: number;
  end_ms?: number;
  is_final: boolean;
  speaker?: string;
  language?: string;
  translation_status?: "none" | "original" | "translation";
}
export interface SonioxMessage {
  tokens: SonioxToken[];
  finished?: boolean;
  error_code?: number;
  error_type?: string;
  error_message?: string;
}

const toToken = (t: SonioxToken): AsrToken => ({
  text: t.text,
  startMs: t.start_ms ?? 0,
  endMs: t.end_ms ?? t.start_ms ?? 0,
  speaker: t.speaker ?? null,
  lang: t.language ?? null,
});

/**
 * Feed one Soniox response into the accumulator. Final original tokens are delivered exactly once;
 * non-final tokens are the current provisional tail. Translation tokens ride along with their utterance.
 * Returns translation updates for already-finalized segments.
 */
export function handleSonioxMessage(msg: SonioxMessage, acc: TokenAccumulator) {
  const updates: { segmentId: string; translation: string }[] = [];
  const finals: AsrToken[] = [];
  const interim: AsrToken[] = [];
  for (const t of msg.tokens ?? []) {
    if (t.translation_status === "translation") {
      if (!t.is_final) continue;
      // flush originals collected so far, so translation attaches to the right utterance
      if (finals.length) acc.push(finals.splice(0), []);
      const u = acc.pushTranslation(t.text);
      if (u) updates.push(u);
      continue;
    }
    (t.is_final ? finals : interim).push(toToken(t));
  }
  acc.push(finals, interim);
  if (msg.finished) acc.flush();
  return updates;
}

export function sonioxStartMessage(opts: Pick<AsrStartOptions, "config" | "language" | "vocabulary" | "translateTo">) {
  const hints = opts.language === "en" ? ["en", "zh"] : ["zh", "en"];
  const msg: Record<string, unknown> = {
    model: opts.config.model || "stt-rt-v6",
    audio_format: "pcm_s16le",
    sample_rate: 16000,
    num_channels: 1,
    language_hints: hints,
    enable_speaker_diarization: true,
    enable_language_identification: true,
    enable_endpoint_detection: true,
  };
  if (opts.vocabulary.length) msg.context = { terms: opts.vocabulary.slice(0, 500) };
  if (opts.translateTo) msg.translation = { type: "two_way", language_a: "zh", language_b: "en" };
  return msg;
}

export const soniox: AsrProvider = {
  id: "soniox",
  async start(opts) {
    const ws = new WebSocket("wss://stt-rt.soniox.com/transcribe-websocket", { headers: { Authorization: `Bearer ${opts.config.apiKey}` } });
    await new Promise<void>((res, rej) => {
      ws.once("open", () => res());
      ws.once("unexpected-response", (_q, r) => rej(new Error(`Soniox handshake failed: HTTP ${r.statusCode}`)));
      ws.once("error", rej);
    });
    ws.send(JSON.stringify(sonioxStartMessage(opts)));
    const acc = new TokenAccumulator("sx", opts.onSegment);
    let done: () => void = () => {};
    const finished = new Promise<void>((r) => (done = r));
    let lastSend = Date.now();
    const keepAlive = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN && Date.now() - lastSend > 8000) ws.send(JSON.stringify({ type: "keepalive" }));
    }, 4000);
    ws.on("message", (data) => {
      try {
        const msg = JSON.parse(data.toString()) as SonioxMessage;
        if (msg.error_code) {
          opts.onError(new Error(`Soniox ${msg.error_type ?? msg.error_code}: ${msg.error_message ?? ""}`));
          return;
        }
        for (const u of handleSonioxMessage(msg, acc)) opts.onTranslation?.(u);
        if (msg.finished) done();
      } catch (e) {
        opts.onError(e as Error);
      }
    });
    ws.on("close", () => {
      clearInterval(keepAlive);
      acc.flush();
      done();
      opts.onClose?.();
    });
    ws.on("error", (e) => opts.onError(e));
    const session: AsrSession = {
      provider: "soniox",
      sendAudio(chunk) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(chunk);
          lastSend = Date.now();
        }
      },
      async finish() {
        // An empty *text* frame ends the stream; wait for {finished:true}.
        if (ws.readyState === WebSocket.OPEN) ws.send("");
        await Promise.race([finished, new Promise((r) => setTimeout(r, 6000))]);
        ws.close();
      },
      close() {
        clearInterval(keepAlive);
        ws.close();
      },
    };
    return session;
  },
  async test(config) {
    const r = await fetch("https://api.soniox.com/v1/models", { headers: { Authorization: `Bearer ${config.apiKey}` } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const body = (await r.json()) as { models?: { id: string; transcription_mode?: string }[] };
    const rt = (body.models ?? []).filter((m) => m.transcription_mode === "real_time").map((m) => m.id);
    return `OK · real-time models: ${rt.join(", ") || "?"}`;
  },
};
