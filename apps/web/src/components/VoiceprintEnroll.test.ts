import { describe, expect, it } from "vitest";
import { tokenize, advancePointer } from "./readAlong";

describe("read-along pointer", () => {
  it("advances through English words and tolerates a misheard word", () => {
    const toks = tokenize("Good morning, it is a bright day. I am recording.", "en");
    expect(advancePointer(toks, "good morning it", "en")).toBeGreaterThan(0);
    const p = advancePointer(toks, "good morning it is a bite day i", "en");
    expect(toks.slice(0, p).map((x) => x.text).join("")).toContain("I");
  });

  it("advances through Chinese characters", () => {
    const toks = tokenize("早安，今天天氣不錯", "zh-TW");
    expect(advancePointer(toks, "早安今天", "zh-TW")).toBe(5);
  });
});
