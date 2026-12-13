import { describe, expect, it } from "vitest";
import type { ReportDTO, SegmentDTO } from "@mera/shared";
import { toDocx, toMarkdown } from "../../src/export";
import { computeStats } from "../../src/reports";
import { decrypt, encrypt, mask } from "../../src/crypto";
import { needsTranslation } from "../../src/llm/tasks";

const report: ReportDTO = {
  meetingId: "m1",
  version: { id: "v1", version: 1, focus: null, createdAt: "", model: "mock" },
  versions: [],
  status: "ready",
  error: null,
  summary: {
    title: "試點討論",
    overview: "確認兩週試點。",
    sections: [{ heading: "背景", points: [{ text: "團隊八人", segmentIds: ["s1"] }] }],
    decisions: [{ text: "先做兩週試點", segmentIds: ["s9"] }],
    actionItems: [{ text: "寄出時程", owner: "我", due: "下週一", segmentIds: ["s9"] }],
  },
  review: {
    headline: "1 of 2 goals achieved",
    goals: [{ goal: "Pilot", status: "achieved", evidence: "agreed", segmentIds: [] }],
    keyMoments: [{ atMs: 65000, label: "Objection", kind: "risk", description: "bot concern", youCouldSay: "Nothing joins the call.", segmentIds: [] }],
    forNextTime: [{ text: "Get a baseline", youCouldSay: "How many hours today?" }],
    emotion: { you: [], room: [], narrative: "warmed up" },
  },
  stats: [{ speakerKey: "user:me", name: "Me", isSelf: true, talkMs: 60000, share: 0.6, turns: 3, questions: 1, words: 80 }],
  followups: [{ id: "f1", text: "寄出時程", owner: "我", due: "下週一", done: true, segmentIds: [] }],
};

describe("report export", () => {
  const input = { title: "Pilot", objective: "Land a pilot", startedAt: "2026-12-10 10:00", durationMs: 600000, locale: "zh-TW" as const, report };
  it("markdown has summary, checklist, review and stats (zh-TW labels)", () => {
    const md = toMarkdown(input);
    expect(md).toContain("# 試點討論");
    expect(md).toContain("## 摘要");
    expect(md).toContain("- [x] 寄出時程 — 負責人: 我 · 期限: 下週一");
    expect(md).toContain("`1:05` **Objection**");
    expect(md).toContain("**已達成** — Pilot");
    expect(md).toContain("| Me | 1:00 | 60% | 1 |");
  });
  it("english labels", () => {
    expect(toMarkdown({ ...input, locale: "en" })).toContain("## Action items");
  });
  it("docx is a zip container", async () => {
    const buf = await toDocx(input);
    expect(buf.subarray(0, 2).toString()).toBe("PK");
    expect(buf.length).toBeGreaterThan(3000);
  });
});

describe("speaker analytics", () => {
  const seg = (id: string, key: string, text: string, s: number, e: number): SegmentDTO => ({ id, seq: 0, speakerLabel: key, speakerKey: key, speakerName: key, isSelf: key === "me", text, lang: null, translation: null, startMs: s, endMs: e, isFinal: true });
  it("talk time, share, turns and questions", () => {
    const st = computeStats([seg("1", "me", "How many calls a week?", 0, 3000), seg("2", "me", "And who joins?", 3000, 4000), seg("3", "c", "About thirty. 一半是舊客戶嗎？", 4000, 8000)]);
    const me = st.find((x) => x.speakerKey === "me")!;
    const c = st.find((x) => x.speakerKey === "c")!;
    expect(me.talkMs).toBe(4000);
    expect(me.turns).toBe(1);
    expect(me.questions).toBe(2);
    expect(c.questions).toBe(1);
    expect(me.share + c.share).toBeCloseTo(1);
  });
});

describe("secrets & helpers", () => {
  it("AES-GCM round trip and masking", () => {
    const enc = encrypt("sk-test-123456");
    expect(enc).not.toContain("sk-test");
    expect(decrypt(enc)).toBe("sk-test-123456");
    expect(mask("sk-test-123456")).toBe("••••3456");
  });
  it("translation direction", () => {
    expect(needsTranslation("zh", "你好", "en")).toBe(true);
    expect(needsTranslation("en", "hello", "en")).toBe(false);
    expect(needsTranslation(null, "你好", "zh-TW")).toBe(false);
    expect(needsTranslation(null, "hello", "zh-TW")).toBe(true);
  });
});
