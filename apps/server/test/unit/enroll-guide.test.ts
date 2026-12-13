import { describe, expect, it } from "vitest";
import { simulatedHeard } from "../../src/realtime/enroll-guide";

describe("simulated reading guide", () => {
  it("advances through an English passage with voiced time", () => {
    const p = "one two three four five six seven eight nine ten";
    expect(simulatedHeard(p, "en", 0)).toBe("");
    expect(simulatedHeard(p, "en", 1000).split(" ").length).toBe(2);
    expect(simulatedHeard(p, "en", 60_000)).toBe(p);
  });
  it("counts Chinese characters, not punctuation", () => {
    const p = "早安，天氣好。";
    expect(simulatedHeard(p, "zh-TW", 500)).toBe("早安，");
    expect(simulatedHeard(p, "zh-TW", 10_000)).toBe(p);
  });
});
