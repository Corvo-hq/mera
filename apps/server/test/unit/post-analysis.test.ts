import { describe, expect, it } from "vitest";
import {
  alignSegments,
  heuristicGuess,
  labelCarryOver,
  mergeAdjacent,
  pickClips,
  renameClusters,
  turnsFromSegments,
} from "../../src/voice/post-analysis";
import { decryptRecords, encryptChunk, retentionExpiry } from "../../src/voice/meeting-audio";

const T = (speaker: string, s: number, e: number) => ({ speaker, startMs: s, endMs: e });

describe("aligning transcript lines to offline speaker turns", () => {
  const turns = [T("u1", 0, 4000), T("u2", 4200, 9000), T("u1", 9100, 12000)];
  it("gives each line the speaker it overlaps most, even when the ASR split speakers wrongly", () => {
    const segs = [
      { id: "a", startMs: 100, endMs: 3900, label: "S1" },
      // the live ASR glued the end of u1's line to u2's
      { id: "b", startMs: 3500, endMs: 8800, label: "S1" },
      { id: "c", startMs: 9200, endMs: 11800, label: "S2" },
    ];
    expect([...alignSegments(segs, turns).entries()]).toEqual([
      ["a", "u1"],
      ["b", "u2"],
      ["c", "u1"],
    ]);
  });
  it("snaps a line the diarizer missed to the nearest turn, but not across a long gap", () => {
    const m = alignSegments(
      [
        { id: "near", startMs: 12500, endMs: 13000, label: null },
        { id: "far", startMs: 20000, endMs: 21000, label: null },
      ],
      turns,
    );
    expect(m.get("near")).toBe("u1");
    expect(m.get("far")).toBeNull();
  });
  it("numbers clusters by first appearance so 未知 1 is whoever spoke first", () => {
    const { turns: t, order } = renameClusters([T("speaker_2", 5000, 6000), T("speaker_0", 0, 1000), T("speaker_2", 7000, 8000)]);
    expect(order).toEqual(["u1", "u2"]);
    expect(t.map((x) => x.speaker)).toEqual(["u1", "u2", "u2"]);
  });
});

describe("keeping manual corrections across re-analysis", () => {
  it("moves an old label's correction to the new cluster holding most of its speech", () => {
    const segs = [
      { id: "1", startMs: 0, endMs: 5000, label: "A" },
      { id: "2", startMs: 5000, endMs: 6000, label: "A" },
      { id: "3", startMs: 6000, endMs: 9000, label: "B" },
    ];
    const nl = new Map<string, string | null>([
      ["1", "u2"],
      ["2", "u1"],
      ["3", "u1"],
    ]);
    expect(labelCarryOver(segs, nl)).toEqual(
      new Map([
        ["A", "u2"],
        ["B", "u1"],
      ]),
    );
  });
});

describe("turns and clips", () => {
  it("merges same-speaker turns separated by a short pause only", () => {
    expect(mergeAdjacent([T("a", 0, 1000), T("a", 1300, 2000), T("b", 2100, 3000), T("a", 5000, 6000)])).toEqual([
      T("a", 0, 2000),
      T("b", 2100, 3000),
      T("a", 5000, 6000),
    ]);
  });
  it("falls back to the ASR labels as clusters when no diarizer is available", () => {
    expect(turnsFromSegments([{ id: "x", startMs: 0, endMs: 1000, label: "1" }, { id: "y", startMs: 1200, endMs: 2000, label: "1" }, { id: "z", startMs: 2000, endMs: 2500, label: null }])).toEqual([T("1", 0, 2000)]);
  });
  it("picks the longest turns, trimmed, in time order, skipping too-short ones", () => {
    const clips = pickClips([T("a", 0, 900), T("a", 1000, 4000), T("a", 5000, 20000), T("b", 0, 30000), T("a", 21000, 23000)], "a", 2);
    expect(clips).toEqual([
      { startMs: 1000, endMs: 4000 },
      { startMs: 5000, endMs: 13000 },
    ]);
  });
});

describe("rule-based identity guess (no LLM)", () => {
  const lines = [
    { label: "u1", text: "大家好，我是王小明，負責這次的專案。", startMs: 0 },
    { label: "u2", text: "Hi everyone, I'm Dana from the legal team.", startMs: 5000 },
    { label: "u1", text: "志豪，你那邊的時程呢？", startMs: 9000 },
    { label: "u3", text: "我這邊下週可以交。", startMs: 12000 },
  ];
  it("takes a self-introduction as strong evidence, with the quote and time", () => {
    const g = heuristicGuess(lines, "u1", [], new Set());
    expect(g).toMatchObject({ name: "王小明", reason: "self-introduction" });
    expect(g.confidence).toBeGreaterThanOrEqual(0.8);
    expect(g.evidence[0]).toEqual({ quote: lines[0].text, atMs: 0 });
    expect(heuristicGuess(lines, "u2", [], new Set()).name).toBe("Dana");
  });
  it("uses 'addressed by name, then answered' only for known names, as a weak guess", () => {
    expect(heuristicGuess(lines, "u3", [], new Set()).name).toBeNull();
    const g = heuristicGuess(lines, "u3", ["志豪"], new Set());
    expect(g.name).toBe("志豪");
    expect(g.confidence).toBeLessThan(0.5);
  });
  it("never proposes a name that is already someone else's", () => {
    expect(heuristicGuess(lines, "u1", [], new Set(["王小明"])).name).toBeNull();
  });
});

describe("meeting recording at rest", () => {
  it("encrypts each appended chunk and decrypts the stream back in order", () => {
    const a = Buffer.from([1, 2, 3, 4]);
    const b = Buffer.from([5, 6]);
    const file = Buffer.concat([encryptChunk(a), encryptChunk(b)]);
    expect(file.includes(a)).toBe(false);
    expect(decryptRecords(file)).toEqual(Buffer.from([1, 2, 3, 4, 5, 6]));
  });
  it("drops a torn last record (crash mid-write) instead of failing the whole recording", () => {
    const file = Buffer.concat([encryptChunk(Buffer.from([9, 9])), encryptChunk(Buffer.from([7, 7, 7])).subarray(0, 10)]);
    expect(decryptRecords(file)).toEqual(Buffer.from([9, 9]));
  });
  it("refuses a tampered record", () => {
    const rec = encryptChunk(Buffer.from([1, 2, 3]));
    rec[rec.length - 1] ^= 1;
    expect(() => decryptRecords(rec)).toThrow();
  });
  it("retention: delete now, keep N days, or keep forever", () => {
    const now = new Date("2026-12-13T10:00:00Z");
    expect(retentionExpiry("delete", now)).toBe("now");
    expect(retentionExpiry("keep", now)).toBeNull();
    expect(retentionExpiry("7d", now)).toBe("2026-12-20 10:00:00");
    expect(retentionExpiry("30d", now)).toBe("2027-01-12 10:00:00");
  });
});

describe("preflight: post-meeting analysis", async () => {
  const { analysisCheck } = await import("../../src/preflight");
  const base = { postMeetingAnalysis: true, voiceprint: "builtin" as const, audioRetention: "7d" as const };
  it("is ok only when the voiceprint service can diarize offline", () => {
    expect(analysisCheck(base, true)).toMatchObject({ status: "ok", code: "anOk", detail: "7d" });
    // without NeMo the analysis still runs, on the live labels — worth a warning, not an error
    expect(analysisCheck(base, false)).toMatchObject({ status: "warn", code: "anLiveLabels" });
    expect(analysisCheck(base, null)).toMatchObject({ status: "warn", code: "anDown" });
  });
  it("explains why it will not run", () => {
    expect(analysisCheck({ ...base, postMeetingAnalysis: false }, true).code).toBe("anOff");
    expect(analysisCheck({ ...base, voiceprint: "none" }, null).code).toBe("anNoBuiltin");
    expect(analysisCheck({ ...base, voiceprint: "mock" }, null).code).toBe("anLiveLabels");
  });
});

describe("splitting a line the live ASR glued across two speakers", async () => {
  const { splitAtTurns } = await import("../../src/voice/post-analysis");
  // real case from a 3-voice run: A's closing words and B's self-introduction came back as one line
  const seg = { id: "s1", startMs: 600, endMs: 13000, label: "0", text: "大家早安，我們開始今天的週會。今天主要確認新版本的上線時程。大家好，我是陳志明，負責前端。" };
  const turns = [T("u1", 600, 7400), T("u2", 8100, 13000)];
  it("splits at the punctuation nearest the turn change and gives each part its speaker", () => {
    const parts = splitAtTurns(seg, turns);
    expect(parts.map((p) => [p.id, p.label, p.text])).toEqual([
      ["s1", "u1", "大家早安，我們開始今天的週會。今天主要確認新版本的上線時程。"],
      ["s1~1", "u2", "大家好，我是陳志明，負責前端。"],
    ]);
    expect(parts[0].endMs).toBe(parts[1].startMs);
  });
  it("leaves a line alone when the other speaker only brushes it (overlap, a cough)", () => {
    const parts = splitAtTurns(seg, [T("u1", 600, 12500), T("u2", 12500, 13000)]);
    expect(parts).toEqual([{ id: "s1", startMs: 600, endMs: 13000, text: seg.text, label: "u1" }]);
  });
  it("splits English on spaces when there is no punctuation", () => {
    const parts = splitAtTurns({ id: "e", startMs: 0, endMs: 6000, label: null, text: "sounds good to me what about the budget numbers" }, [T("a", 0, 2600), T("b", 2700, 6000)]);
    expect(parts.map((p) => p.label)).toEqual(["a", "b"]);
    expect(parts.map((p) => p.text).join(" ")).toBe("sounds good to me what about the budget numbers");
  });
});

describe("splitting with the turns Sortformer actually returned", async () => {
  const { splitAtTurns, mergeAdjacent } = await import("../../src/voice/post-analysis");
  it("moves a self-introduction glued to the previous speaker's line over to the new speaker", () => {
    // recorded run (real voices): the ASR line spans 0.9–12.1 s, B starts speaking at ~9.9 s
    const turns = mergeAdjacent([T("u1", 800, 3760), T("u1", 4480, 7600), T("u1", 9120, 9760), T("u2", 9920, 12080), T("u2", 12560, 17040)]);
    const parts = splitAtTurns({ id: "x", startMs: 900, endMs: 12100, label: "0", text: "大家早安我們開始今天的週會今天主要確認新版本的上線時程大家好！我是陳志明！負前端！" }, turns);
    expect(parts.map((p) => p.label)).toEqual(["u1", "u2"]);
    expect(parts[1].text).toContain("我是陳志明");
    expect(parts[0].text).toContain("上線時程");
  });
});
