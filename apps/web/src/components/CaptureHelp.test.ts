import { describe, expect, it } from "vitest";
import { captureProblem } from "./CaptureHelp";

describe("captureProblem", () => {
  it("maps capture errors to fixable problems", () => {
    expect(captureProblem("NO_TAB_AUDIO")).toBe("noTabAudio");
    expect(captureProblem("TAB_CANCELLED")).toBe("tabCancelled");
    expect(captureProblem("MIC_BLOCKED")).toBe("micBlocked");
    expect(captureProblem("something else")).toBeNull();
  });
});
