import type { NormalizedSegment } from "@ravenote/shared";
import type { AsrToken } from "./types";

const CJK = /[　-〿㐀-鿿豈-﫿＀-￯]/;

/** Join word tokens: spaces between latin words, none around CJK or before punctuation. */
export function joinWords(tokens: AsrToken[]): string {
  let out = "";
  for (const t of tokens) {
    const s = t.text;
    if (!s) continue;
    if (!out) {
      out = s;
      continue;
    }
    const prev = out[out.length - 1];
    const needsSpace = !t.punct && !CJK.test(prev) && !CJK.test(s[0]) && !/^[,.!?;:%)\]}]/.test(s);
    out += (needsSpace ? " " : "") + s;
  }
  return out;
}

export function joinRaw(tokens: AsrToken[]): string {
  return tokens.map((t) => t.text).join("");
}

function majorityLang(tokens: AsrToken[]): string | null {
  const counts = new Map<string, number>();
  for (const t of tokens) if (t.lang) counts.set(t.lang, (counts.get(t.lang) ?? 0) + t.text.length);
  let best: string | null = null;
  let n = -1;
  for (const [k, v] of counts) if (v > n) (best = k), (n = v);
  return best;
}

/**
 * Turns a stream of final + non-final tokens (Soniox, Speechmatics) into segments.
 * A segment ends on speaker change, on an explicit end-of-utterance, or when it gets too long.
 */
export class TokenAccumulator {
  private seq = 0;
  private current: AsrToken[] = [];
  private currentId: string;
  private translation = "";
  private lastFinalId: string | null = null;
  private lastFinalTranslation = "";

  constructor(
    private readonly prefix: string,
    private readonly emit: (s: NormalizedSegment) => void,
    private readonly join: (t: AsrToken[]) => string = joinRaw,
    private readonly maxChars = 220,
  ) {
    this.currentId = this.nextId();
  }

  private nextId() {
    return `${this.prefix}-${++this.seq}`;
  }

  private speaker(): string | null {
    return this.current.find((t) => t.speaker)?.speaker ?? null;
  }

  private build(tokens: AsrToken[], isFinal: boolean, id: string): NormalizedSegment | null {
    const text = this.join(tokens).trim();
    if (!text) return null;
    return {
      segmentId: id,
      text,
      isFinal,
      speakerLabel: tokens.find((t) => t.speaker)?.speaker ?? null,
      startMs: tokens[0].startMs,
      endMs: tokens[tokens.length - 1].endMs,
      lang: majorityLang(tokens),
      translation: isFinal && this.translation ? this.translation.trim() : null,
    };
  }

  /** Finalize the current segment (end of utterance). */
  endUtterance() {
    const seg = this.build(this.current, true, this.currentId);
    if (seg) {
      this.emit(seg);
      this.lastFinalId = seg.segmentId;
      this.lastFinalTranslation = this.translation;
    }
    this.current = [];
    this.translation = "";
    this.currentId = this.nextId();
  }

  /**
   * @param finals tokens that became final in this message (each delivered once)
   * @param interim current non-final tokens (replace previous interim)
   */
  push(finals: AsrToken[], interim: AsrToken[]) {
    for (const t of finals) {
      if (t.text === "<end>" || t.text === "<fin>") {
        this.endUtterance();
        continue;
      }
      const spk = this.speaker();
      if (this.current.length && t.speaker && spk && t.speaker !== spk && t.text.trim()) this.endUtterance();
      if (!this.current.length && !t.text.trim()) continue;
      this.current.push(t);
      if (this.join(this.current).length > this.maxChars && /[。！？.!?]\s*$/.test(t.text)) this.endUtterance();
    }
    const tail = interim.filter((t) => t.text !== "<end>");
    if (this.current.length || tail.length) {
      const seg = this.build([...this.current, ...tail], false, this.currentId);
      if (seg) this.emit(seg);
    }
  }

  /** ASR-native translation text belonging to the current (or just-finalized) utterance. */
  pushTranslation(text: string): { segmentId: string; translation: string } | null {
    if (!text) return null;
    if (this.current.length) {
      this.translation += text;
      return null; // will ride along with the final segment
    }
    if (this.lastFinalId) {
      this.lastFinalTranslation += text;
      return { segmentId: this.lastFinalId, translation: this.lastFinalTranslation.trim() };
    }
    return null;
  }

  flush() {
    if (this.current.length) this.endUtterance();
  }
}
