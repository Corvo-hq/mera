export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length || !a.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (!na || !nb) return 0;
  return dot / Math.sqrt(na * nb);
}

export function l2normalize(v: number[]): number[] {
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / n);
}

/** Average several embeddings (e.g. one per enrollment passage) into one voiceprint. */
export function averageEmbeddings(vs: number[][]): number[] {
  if (!vs.length) return [];
  const out = new Array(vs[0].length).fill(0);
  for (const v of vs.map(l2normalize)) for (let i = 0; i < out.length; i++) out[i] += v[i];
  return l2normalize(out);
}

export interface EnrolledVoice {
  userId: string;
  name: string;
  embedding: number[];
}

export interface MatchResult {
  userId: string;
  name: string;
  score: number;
}

/**
 * Best enrolled voice for an embedding, if above threshold and clearly ahead of the runner-up.
 * `margin` guards against two similar voices both scoring just over the threshold.
 */
export function matchVoice(embedding: number[], enrolled: EnrolledVoice[], threshold: number, margin = 0.05): MatchResult | null {
  // best score per person (someone may have several voiceprints), so the margin compares different people
  const perUser = new Map<string, MatchResult>();
  for (const e of enrolled) {
    const score = cosine(embedding, e.embedding);
    const cur = perUser.get(e.userId);
    if (!cur || score > cur.score) perUser.set(e.userId, { userId: e.userId, name: e.name, score });
  }
  const scored = [...perUser.values()].sort((x, y) => y.score - x.score);
  const best = scored[0];
  if (!best || best.score < threshold) return null;
  const second = scored[1];
  if (second && best.score - second.score < margin) return null;
  return best;
}

/**
 * Assign several diarized speakers at once (exclusive): highest-scoring pairs win, so one enrolled
 * person is never given to two speakers in the same pass. Returns label -> match.
 */
export function assignSpeakers(
  speakers: { label: string; embedding: number[] }[],
  enrolled: EnrolledVoice[],
  threshold: number,
): Map<string, MatchResult> {
  const pairs: { label: string; m: MatchResult }[] = [];
  for (const s of speakers)
    for (const e of enrolled) {
      const score = cosine(s.embedding, e.embedding);
      if (score >= threshold) pairs.push({ label: s.label, m: { userId: e.userId, name: e.name, score } });
    }
  pairs.sort((a, b) => b.m.score - a.m.score);
  const out = new Map<string, MatchResult>();
  const usedUsers = new Set<string>();
  for (const p of pairs) {
    if (out.has(p.label) || usedUsers.has(p.m.userId)) continue;
    out.set(p.label, p.m);
    usedUsers.add(p.m.userId);
  }
  return out;
}
