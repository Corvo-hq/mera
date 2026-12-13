/**
 * Pure logic for the post-meeting speaker analysis: aligning transcript lines to the speaker turns
 * found by offline diarization, carrying manual corrections across, picking listening clips, and a
 * rule-based identity guess used when no LLM is configured. No I/O here, so it is unit-tested directly.
 */

export interface Turn {
  startMs: number;
  endMs: number;
  /** diarizer's cluster id, e.g. "speaker_0" */
  speaker: string;
}

export interface AlignSeg {
  id: string;
  startMs: number;
  endMs: number;
  label: string | null;
  text?: string;
}

/** Stable post-analysis labels "u1", "u2"… in order of first appearance. */
export function renameClusters(turns: Turn[]): { turns: Turn[]; order: string[] } {
  const map = new Map<string, string>();
  const sorted = [...turns].sort((a, b) => a.startMs - b.startMs);
  for (const t of sorted) if (!map.has(t.speaker)) map.set(t.speaker, `u${map.size + 1}`);
  return { turns: sorted.map((t) => ({ ...t, speaker: map.get(t.speaker)! })), order: [...map.values()] };
}

/**
 * The cluster each transcript line belongs to: the one with the most time overlap. A line that
 * overlaps no turn (diarizer missed it) takes the nearest turn within `snapMs`, else keeps no label.
 */
export function alignSegments(segs: AlignSeg[], turns: Turn[], snapMs = 1500): Map<string, string | null> {
  const out = new Map<string, string | null>();
  for (const s of segs) {
    const ov = new Map<string, number>();
    for (const t of turns) {
      const o = Math.min(s.endMs, t.endMs) - Math.max(s.startMs, t.startMs);
      if (o > 0) ov.set(t.speaker, (ov.get(t.speaker) ?? 0) + o);
    }
    if (ov.size) {
      out.set(s.id, [...ov.entries()].sort((a, b) => b[1] - a[1])[0][0]);
      continue;
    }
    let best: { spk: string; d: number } | null = null;
    for (const t of turns) {
      const d = s.endMs < t.startMs ? t.startMs - s.endMs : s.startMs - t.endMs;
      if (d <= snapMs && (!best || d < best.d)) best = { spk: t.speaker, d };
    }
    out.set(s.id, best?.spk ?? null);
  }
  return out;
}

/**
 * Old label → new label, by how much of each old label's speech landed in each new cluster.
 * Used to move a person's manual correction onto the cluster that now holds most of their lines.
 */
export function labelCarryOver(segs: AlignSeg[], newLabels: Map<string, string | null>): Map<string, string> {
  const votes = new Map<string, Map<string, number>>();
  for (const s of segs) {
    const nl = newLabels.get(s.id);
    if (!s.label || !nl) continue;
    const m = votes.get(s.label) ?? new Map<string, number>();
    m.set(nl, (m.get(nl) ?? 0) + Math.max(1, s.endMs - s.startMs));
    votes.set(s.label, m);
  }
  const out = new Map<string, string>();
  for (const [old, m] of votes) out.set(old, [...m.entries()].sort((a, b) => b[1] - a[1])[0][0]);
  return out;
}

/** Talk time and turn count per cluster. */
export function talkStats(turns: Turn[]): Map<string, { talkMs: number; turns: number }> {
  const out = new Map<string, { talkMs: number; turns: number }>();
  for (const t of turns) {
    const s = out.get(t.speaker) ?? { talkMs: 0, turns: 0 };
    s.talkMs += t.endMs - t.startMs;
    s.turns++;
    out.set(t.speaker, s);
  }
  return out;
}

/** Up to `n` of a cluster's longest turns, trimmed to `maxMs`, in time order — for "listen to this speaker". */
export function pickClips(turns: Turn[], speaker: string, n = 3, minMs = 1200, maxMs = 8000) {
  return turns
    .filter((t) => t.speaker === speaker && t.endMs - t.startMs >= minMs)
    .sort((a, b) => b.endMs - b.startMs - (a.endMs - a.startMs))
    .slice(0, n)
    .map((t) => ({ startMs: t.startMs, endMs: Math.min(t.endMs, t.startMs + maxMs) }))
    .sort((a, b) => a.startMs - b.startMs);
}

/** Merge consecutive turns of the same speaker separated by less than `gapMs`. */
export function mergeAdjacent(turns: Turn[], gapMs = 600): Turn[] {
  const out: Turn[] = [];
  for (const t of [...turns].sort((a, b) => a.startMs - b.startMs)) {
    const last = out[out.length - 1];
    if (last && last.speaker === t.speaker && t.startMs - last.endMs <= gapMs) last.endMs = Math.max(last.endMs, t.endMs);
    else out.push({ ...t });
  }
  return out;
}

/** When no offline diarizer is available, the live ASR's own labels become the clusters. */
export function turnsFromSegments(segs: AlignSeg[]): Turn[] {
  return mergeAdjacent(segs.filter((s) => s.label).map((s) => ({ startMs: s.startMs, endMs: s.endMs, speaker: s.label! })));
}

export interface Guess {
  name: string | null;
  confidence: number;
  evidence: { quote: string; atMs: number }[];
  reason: string;
}

const SELF_INTRO = [
  /(?:^|[，,。.!！\s])(?:大家好[，,]?\s*)?(?:我是|我叫|我的名字是)\s*([一-鿿]{2,4}?|[A-Z][a-z]{1,15})(?=[，,。.!！\s]|$|，|來自|負責|的)/u,
  /\b(?:I'm|I am|my name is|this is)\s+([A-Z][a-z]{1,15})\b/,
];

/**
 * Rule-based guess, used without an LLM (and as a cross-check): a self-introduction ("我是小明",
 * "I'm Dana") is strong evidence; being addressed by name right before speaking is weaker.
 * Only names in `known` count for "addressed by" (to avoid treating any word as a name).
 */
export function heuristicGuess(
  lines: { label: string | null; text: string; startMs: number }[],
  label: string,
  known: string[],
  taken: Set<string>,
): Guess {
  const evidence: Guess["evidence"] = [];
  const votes = new Map<string, number>();
  const vote = (name: string, w: number, quote: string, atMs: number) => {
    if (taken.has(name)) return;
    votes.set(name, (votes.get(name) ?? 0) + w);
    if (evidence.length < 3) evidence.push({ quote: quote.slice(0, 120), atMs });
  };
  lines.forEach((l, i) => {
    if (l.label === label) {
      for (const re of SELF_INTRO) {
        const m = l.text.match(re);
        if (m) vote(m[1], 0.8, l.text, l.startMs);
      }
      return;
    }
    // someone else says a known name, and the next different speaker is this label
    const next = lines.slice(i + 1).find((n) => n.label !== l.label);
    if (next?.label !== label) return;
    for (const name of known) {
      if (name && new RegExp(`(?:^|[\\s，,、])${escapeRe(name)}(?:[，,?？\\s]|你|妳|您|$)`, "u").test(l.text)) vote(name, 0.35, l.text, l.startMs);
    }
  });
  const best = [...votes.entries()].sort((a, b) => b[1] - a[1])[0];
  if (!best) return { name: null, confidence: 0, evidence: [], reason: "no self-introduction or name mention" };
  return { name: best[0], confidence: Math.min(0.9, best[1]), evidence, reason: best[1] >= 0.8 ? "self-introduction" : "addressed by name" };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export interface SplitPiece {
  /** the original line's id for the first piece; `${id}~n` for the pieces split off it */
  id: string;
  startMs: number;
  endMs: number;
  text: string;
  label: string;
}

const BREAK = /[，。！？；,.!?;、]\s*|\s+/gu;

/**
 * Live ASR sometimes glues the end of one person's turn to the next person's words ("…上線時程大家好，
 * 我是陳志明"). Without word timings we split such a line where the speaker turns change, at the
 * punctuation or space nearest to the time-proportional character position. Only splits when the
 * other speaker holds a real share of the line (≥ minMs and ≥ minShare of it).
 */
export function splitAtTurns(seg: AlignSeg & { text: string }, turns: Turn[], minMs = 1000, minShare = 0.15): SplitPiece[] {
  const dur = seg.endMs - seg.startMs;
  // consecutive runs of speakers over the line's span
  const runs: { speaker: string; startMs: number; endMs: number }[] = [];
  for (const t of [...turns].sort((a, b) => a.startMs - b.startMs)) {
    const s = Math.max(seg.startMs, t.startMs);
    const e = Math.min(seg.endMs, t.endMs);
    if (e <= s) continue;
    const last = runs[runs.length - 1];
    if (last && last.speaker === t.speaker) last.endMs = e;
    else runs.push({ speaker: t.speaker, startMs: s, endMs: e });
  }
  const big = runs.filter((r) => r.endMs - r.startMs >= minMs && (r.endMs - r.startMs) / dur >= minShare);
  if (big.length < 2 || dur <= 0) return [{ id: seg.id, startMs: seg.startMs, endMs: seg.endMs, text: seg.text, label: big[0]?.speaker ?? runs[0]?.speaker ?? seg.label ?? "" }];
  const chars = [...seg.text];
  const breaks = [...seg.text.matchAll(BREAK)].map((m) => [...seg.text.slice(0, m.index! + m[0].length)].length);
  const out: SplitPiece[] = [];
  let from = 0;
  big.forEach((r, i) => {
    let to = chars.length;
    let endMs = seg.endMs;
    if (i < big.length - 1) {
      const boundaryMs = (r.endMs + big[i + 1].startMs) / 2;
      const target = Math.round(((boundaryMs - seg.startMs) / dur) * chars.length);
      const window = Math.max(3, Math.round(chars.length * 0.25));
      const near = breaks.filter((b) => b > from && b < chars.length && Math.abs(b - target) <= window).sort((a, b) => Math.abs(a - target) - Math.abs(b - target))[0];
      to = near ?? Math.min(Math.max(target, from + 1), chars.length - 1);
      endMs = Math.round(boundaryMs);
    }
    const text = chars.slice(from, to).join("").trim();
    if (text) out.push({ id: out.length ? `${seg.id}~${out.length}` : seg.id, startMs: out.length ? out[out.length - 1].endMs : seg.startMs, endMs, text, label: r.speaker });
    from = to;
  });
  return out.length ? out : [{ id: seg.id, startMs: seg.startMs, endMs: seg.endMs, text: seg.text, label: big[0].speaker }];
}
