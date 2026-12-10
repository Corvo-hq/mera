import { describe, expect, it } from "vitest";
import type { NormalizedSegment } from "@ravenote/shared";
import { normalizeDeepgram, deepgramUrl } from "../src/asr/deepgram";
import { handleSonioxMessage, sonioxStartMessage } from "../src/asr/soniox";
import { handleSpeechmaticsMessage, speechmaticsStart } from "../src/asr/speechmatics";
import { joinWords, TokenAccumulator } from "../src/asr/accumulator";
import { mockAsr, MOCK_SCRIPT } from "../src/asr/mock";

describe("Deepgram normalization", () => {
  const words = [
    { word: "hello", punctuated_word: "Hello,", start: 1.0, end: 1.3, speaker: 0 },
    { word: "there", punctuated_word: "there.", start: 1.3, end: 1.6, speaker: 0 },
    { word: "hi", punctuated_word: "Hi!", start: 1.8, end: 2.0, speaker: 1 },
  ];
  it("interim → one segment keyed by window start", () => {
    const out = normalizeDeepgram({ type: "Results", start: 1, duration: 1.2, is_final: false, channel: { alternatives: [{ transcript: "hello there hi", words }] } });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ segmentId: "dg-1000", isFinal: false, speakerLabel: "0", text: "Hello, there. Hi!" });
  });
  it("final → split into speaker runs, first run keeps the interim id", () => {
    const out = normalizeDeepgram({ type: "Results", start: 1, duration: 1.2, is_final: true, channel: { alternatives: [{ transcript: "x", words }] } });
    expect(out.map((s) => [s.segmentId, s.speakerLabel, s.text, s.startMs, s.endMs])).toEqual([
      ["dg-1000", "0", "Hello, there.", 1000, 1600],
      ["dg-1000-1", "1", "Hi!", 1800, 2000],
    ]);
  });
  it("ignores empty transcripts", () => {
    expect(normalizeDeepgram({ type: "Results", start: 0, duration: 1, is_final: true, channel: { alternatives: [{ transcript: " ", words: [] }] } })).toEqual([]);
  });
  it("builds a nova-3 multilingual diarized URL with key terms", () => {
    const u = new URL(deepgramUrl({ config: {}, language: "auto", vocabulary: ["Ravenote", "pyannote"] }));
    expect(u.searchParams.get("model")).toBe("nova-3");
    expect(u.searchParams.get("language")).toBe("multi");
    expect(u.searchParams.get("diarize_model")).toBe("latest");
    expect(u.searchParams.getAll("keyterm")).toEqual(["Ravenote", "pyannote"]);
    expect(new URL(deepgramUrl({ config: {}, language: "zh-TW", vocabulary: [] })).searchParams.get("language")).toBe("zh-TW");
  });
});

describe("Soniox normalization", () => {
  const tok = (text: string, is_final: boolean, speaker = "1", start = 0, language = "zh") => ({ text, is_final, speaker, start_ms: start, end_ms: start + 100, language, translation_status: "original" as const });
  it("streams interim, finalizes on <end>, splits on speaker change", () => {
    const segs: NormalizedSegment[] = [];
    const acc = new TokenAccumulator("sx", (s) => segs.push(s));
    handleSonioxMessage({ tokens: [tok("你好", true, "1", 0), tok("，今天", false, "1", 100)] }, acc);
    expect(segs.at(-1)).toMatchObject({ segmentId: "sx-1", text: "你好，今天", isFinal: false, speakerLabel: "1" });
    handleSonioxMessage({ tokens: [tok("，今天", true, "1", 100), tok("<end>", true, "1", 200)] }, acc);
    expect(segs.at(-1)).toMatchObject({ segmentId: "sx-1", text: "你好，今天", isFinal: true });
    handleSonioxMessage({ tokens: [tok("Hi", true, "2", 300, "en"), tok(" there", true, "2", 400, "en"), tok("嗯", true, "1", 500)] }, acc);
    const finals = segs.filter((s) => s.isFinal);
    expect(finals.map((s) => [s.segmentId, s.speakerLabel, s.text, s.lang])).toEqual([
      ["sx-1", "1", "你好，今天", "zh"],
      ["sx-2", "2", "Hi there", "en"],
    ]);
    expect(segs.at(-1)).toMatchObject({ segmentId: "sx-3", text: "嗯", isFinal: false });
  });
  it("attaches native translation tokens to the utterance", () => {
    const segs: NormalizedSegment[] = [];
    const acc = new TokenAccumulator("sx", (s) => segs.push(s));
    handleSonioxMessage({ tokens: [tok("謝謝", true), { text: "Thanks", is_final: true, translation_status: "translation" }, tok("<end>", true)] }, acc);
    expect(segs.at(-1)).toMatchObject({ isFinal: true, text: "謝謝", translation: "Thanks" });
    const updates = handleSonioxMessage({ tokens: [{ text: " a lot", is_final: true, translation_status: "translation" }] }, acc);
    expect(updates).toEqual([{ segmentId: "sx-1", translation: "Thanks a lot" }]);
  });
  it("start message uses stt-rt-v6, diarization, language id and terms", () => {
    const m = sonioxStartMessage({ config: {}, language: "auto", vocabulary: ["Ravenote"], translateTo: "en" }) as any;
    expect(m).toMatchObject({ model: "stt-rt-v6", audio_format: "pcm_s16le", sample_rate: 16000, num_channels: 1, enable_speaker_diarization: true, enable_language_identification: true, context: { terms: ["Ravenote"] } });
    expect(m.translation.type).toBe("two_way");
  });
});

describe("Speechmatics normalization", () => {
  const word = (content: string, s: number, speaker = "S1", type: "word" | "punctuation" = "word") => ({ type, start_time: s, end_time: s + 0.3, attaches_to: type === "punctuation" ? "previous" : undefined, alternatives: [{ content, speaker, language: "en" }] });
  it("joins words, attaches punctuation, ends on EndOfUtterance", () => {
    const segs: NormalizedSegment[] = [];
    const acc = new TokenAccumulator("sm", (s) => segs.push(s), joinWords);
    const partial = { tokens: [] as any[] };
    handleSpeechmaticsMessage({ message: "AddPartialTranscript", results: [word("good", 0)] }, acc, partial);
    expect(segs.at(-1)).toMatchObject({ text: "good", isFinal: false });
    handleSpeechmaticsMessage({ message: "AddTranscript", results: [word("Good", 0), word("morning", 0.3), word(".", 0.6, "S1", "punctuation")] }, acc, partial);
    handleSpeechmaticsMessage({ message: "EndOfUtterance" }, acc, partial);
    expect(segs.at(-1)).toMatchObject({ segmentId: "sm-1", text: "Good morning.", isFinal: true, speakerLabel: "S1", startMs: 0, endMs: 900 });
  });
  it("treats UU as unknown speaker and requests Traditional Chinese output", () => {
    const segs: NormalizedSegment[] = [];
    const acc = new TokenAccumulator("sm", (s) => segs.push(s), joinWords);
    handleSpeechmaticsMessage({ message: "AddTranscript", results: [word("好", 0, "UU"), word("的", 0.3, "UU")] }, acc, { tokens: [] });
    acc.flush();
    expect(segs.at(-1)).toMatchObject({ text: "好的", speakerLabel: null });
    const start = speechmaticsStart({ config: {}, language: "auto", vocabulary: ["Ravenote"] }) as any;
    expect(start.transcription_config).toMatchObject({ language: "cmn_en", output_locale: "cmn-Hant", diarization: "speaker", enable_partials: true, additional_vocab: ["Ravenote"] });
  });
});

describe("mock ASR", () => {
  it("releases scripted lines as audio time advances", async () => {
    const segs: NormalizedSegment[] = [];
    const s = await mockAsr.start({ config: {}, language: "auto", vocabulary: [], translateTo: null, onSegment: (x) => segs.push(x), onError: () => {} });
    const total = MOCK_SCRIPT.reduce((n, l) => n + l.ms + 400, 300);
    s.sendAudio(Buffer.alloc((total / 1000) * 16000 * 2));
    expect(segs.filter((x) => x.isFinal)).toHaveLength(MOCK_SCRIPT.length);
  });
});
