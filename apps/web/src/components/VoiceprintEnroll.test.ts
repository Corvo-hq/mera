import { describe, expect, it } from "vitest";
import { tokenize, advancePointer } from "./readAlong";

describe("read-along pointer", () => {
  it("advances through English words and tolerates a misheard word", () => {
    const toks = tokenize("Ravens are clever birds. They remember faces.", "en");
    expect(advancePointer(toks, "ravens are clever", "en")).toBeGreaterThan(0);
    const p = advancePointer(toks, "ravens are cleaver birds they", "en");
    expect(toks.slice(0, p).map((x) => x.text).join("")).toContain("They");
  });

  it("advances through Chinese characters", () => {
    const toks = tokenize("烏鴉是很聰明的鳥", "zh-TW");
    expect(advancePointer(toks, "烏鴉是很", "zh-TW")).toBe(4);
  });
});
