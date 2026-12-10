import WebSocket from "ws";
import type { AsrProvider, AsrSession, AsrStartOptions, AsrToken } from "./types";
import { joinWords, TokenAccumulator } from "./accumulator";

interface SmResult {
  type: "word" | "punctuation" | "entity";
  start_time: number;
  end_time: number;
  attaches_to?: string;
  is_eos?: boolean;
  alternatives?: { content: string; language?: string; speaker?: string }[];
}
export interface SmMessage {
  message: string;
  results?: SmResult[];
  reason?: string;
  type?: string;
}

export function smTokens(results: SmResult[] = []): AsrToken[] {
  return results
    .filter((r) => r.alternatives?.length)
    .map((r) => {
      const a = r.alternatives![0];
      return {
        text: a.content,
        startMs: Math.round(r.start_time * 1000),
        endMs: Math.round(r.end_time * 1000),
        speaker: a.speaker && a.speaker !== "UU" ? a.speaker : null,
        lang: a.language ?? null,
        punct: r.type === "punctuation" || r.attaches_to === "previous",
      };
    });
}

/** Feed one Speechmatics message into the accumulator. */
export function handleSpeechmaticsMessage(msg: SmMessage, acc: TokenAccumulator, partial: { tokens: AsrToken[] }) {
  switch (msg.message) {
    case "AddPartialTranscript":
      partial.tokens = smTokens(msg.results);
      acc.push([], partial.tokens);
      break;
    case "AddTranscript": {
      partial.tokens = [];
      acc.push(smTokens(msg.results), []);
      if (msg.results?.some((r) => r.is_eos)) acc.endUtterance();
      break;
    }
    case "EndOfUtterance":
      acc.endUtterance();
      break;
    case "EndOfTranscript":
      acc.flush();
      break;
  }
}

export function speechmaticsStart(opts: Pick<AsrStartOptions, "config" | "language" | "vocabulary">) {
  const language = opts.language === "en" ? "en" : opts.language === "zh-TW" ? "cmn" : opts.config.language || "cmn_en";
  return {
    message: "StartRecognition",
    audio_format: { type: "raw", encoding: "pcm_s16le", sample_rate: 16000 },
    transcription_config: {
      language,
      ...(language.startsWith("cmn") ? { output_locale: "cmn-Hant" } : {}),
      diarization: "speaker",
      enable_partials: true,
      max_delay: 2,
      additional_vocab: opts.vocabulary.slice(0, 1000),
      conversation_config: { end_of_utterance_silence_trigger: 0.6 },
    },
  };
}

export const speechmatics: AsrProvider = {
  id: "speechmatics",
  async start(opts) {
    const host = opts.config.region || "global.rt.speechmatics.com";
    const ws = new WebSocket(`wss://${host}/v2`, { headers: { Authorization: `Bearer ${opts.config.apiKey}` } });
    await new Promise<void>((res, rej) => {
      ws.once("open", () => res());
      ws.once("unexpected-response", (_q, r) => rej(new Error(`Speechmatics handshake failed: HTTP ${r.statusCode}`)));
      ws.once("error", rej);
    });
    ws.send(JSON.stringify(speechmaticsStart(opts)));
    const acc = new TokenAccumulator("sm", opts.onSegment, joinWords);
    const partial = { tokens: [] as AsrToken[] };
    let seq = 0;
    let done: () => void = () => {};
    const ended = new Promise<void>((r) => (done = r));
    ws.on("message", (data) => {
      try {
        const msg = JSON.parse(data.toString()) as SmMessage;
        if (msg.message === "Error") opts.onError(new Error(`Speechmatics ${msg.type}: ${msg.reason}`));
        handleSpeechmaticsMessage(msg, acc, partial);
        if (msg.message === "EndOfTranscript") done();
      } catch (e) {
        opts.onError(e as Error);
      }
    });
    ws.on("close", () => {
      acc.flush();
      done();
      opts.onClose?.();
    });
    ws.on("error", (e) => opts.onError(e));
    const session: AsrSession = {
      provider: "speechmatics",
      sendAudio(chunk) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(chunk);
          seq++;
        }
      },
      async finish() {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ message: "EndOfStream", last_seq_no: seq }));
        await Promise.race([ended, new Promise((r) => setTimeout(r, 6000))]);
        ws.close();
      },
      close() {
        ws.close();
      },
    };
    return session;
  },
  async test(config) {
    const r = await fetch("https://eu1.asr.api.speechmatics.com/v2/jobs/?limit=1", { headers: { Authorization: `Bearer ${config.apiKey}` } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return "OK";
  },
};
