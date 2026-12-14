import { describe, expect, it } from "vitest";
import { normalizeUserCode } from "../../src/routes/devices";

describe("desktop pairing code", () => {
  it("accepts the code however it is typed", () => {
    expect(normalizeUserCode(" abcd efgh ")).toBe("ABCD-EFGH");
    expect(normalizeUserCode("ABCD-EFGH")).toBe("ABCD-EFGH");
  });
});
