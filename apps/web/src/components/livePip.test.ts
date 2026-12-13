import { describe, expect, it } from "vitest";
import type { SegmentDTO, SpeakerAssignment } from "@mera/shared";
import { pipView } from "./livePip";

const seg = (id: string, label: string | null, text: string, startMs: number, extra: Partial<SegmentDTO> = {}): SegmentDTO => ({
  id,
  seq: startMs,
  speakerLabel: label,
  speakerKey: `spk:${label}`,
  speakerName: `講者 ${label}`,
  isSelf: false,
  text,
  lang: null,
  translation: null,
  startMs,
  endMs: startMs + 1000,
  isFinal: true,
  ...extra,
});
const me: SpeakerAssignment = { speakerLabel: "2", speakerKey: "user:me", displayName: "Yuan", userId: "me", isSelf: true, role: null, source: "voiceprint", score: 0.8 };
const unk = (n: number) => `未知 ${n}`;

describe("floating live panel", () => {
  it("names matched voices and shows the rest as Unknown, numbered by who spoke first", () => {
    const v = pipView([seg("a", "3", "大家好", 0), seg("b", "2", "早安", 1000), seg("c", "1", "開始吧", 2000), seg("d", "3", "我先報告", 3000)], [me], unk);
    expect(v.lines.map((l) => [l.name, l.unknown])).toEqual([
      ["未知 1", true],
      ["Yuan", false],
      ["未知 2", true],
      ["未知 1", true],
    ]);
    // I don't take a number: the first other voice is still "Unknown 1"
    expect(pipView([seg("a", "2", "早安", 0), seg("b", "1", "嗨", 1000)], [me], unk).lines[1].name).toBe("未知 1");
    expect(v.speaking?.name).toBe("未知 1");
  });

  it("keeps an Unknown number stable after earlier lines scroll out of the panel", () => {
    const segs = [seg("a", "3", "one", 0), seg("b", "1", "two", 1000), ...Array.from({ length: 8 }, (_, i) => seg(`x${i}`, "2", `me ${i}`, 2000 + i * 1000)), seg("z", "1", "three", 20000)];
    const v = pipView(segs, [me], unk, 3);
    expect(v.lines.map((l) => l.name)).toEqual(["Yuan", "Yuan", "未知 2"]);
  });

  it("uses a manual name as soon as a voice is renamed mid-meeting, without renumbering the other unknowns", () => {
    const segs = [seg("a", "1", "hi", 0), seg("b", "3", "hello", 1000)];
    expect(pipView(segs, [], unk).lines.map((l) => l.name)).toEqual(["未知 1", "未知 2"]);
    const named: SpeakerAssignment = { speakerLabel: "1", speakerKey: "spk:1", displayName: "陳志明", userId: null, isSelf: false, role: null, source: "manual", score: null };
    expect(pipView(segs, [named], unk).lines.map((l) => [l.name, l.unknown])).toEqual([
      ["陳志明", false],
      ["未知 2", true],
    ]);
  });

  it("shows the line still being heard and skips empty ones", () => {
    const v = pipView([seg("a", "2", "done", 0), seg("b", "2", "  ", 500), seg("c", "2", "still talk", 1000, { isFinal: false })], [me], unk);
    expect(v.lines.map((l) => [l.text, l.final])).toEqual([
      ["done", true],
      ["still talk", false],
    ]);
  });

  it("orders by time even when a late final arrives after a newer line", () => {
    const v = pipView([seg("late", "2", "second", 2000), seg("early", "2", "first", 1000)], [me], unk);
    expect(v.lines.map((l) => l.text)).toEqual(["first", "second"]);
  });
});
