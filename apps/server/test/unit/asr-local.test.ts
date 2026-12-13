import { describe, expect, it } from "vitest";
import { WlkNormalizer, hmsToMs, localUrl } from "../../src/asr/local";

describe("local (WhisperLiveKit) ASR", () => {
  it("parses h:mm:ss timestamps", () => {
    expect(hmsToMs("0:01:02.5")).toBe(62500);
    expect(hmsToMs("0:00:03")).toBe(3000);
  });

  it("builds the /asr url from http or ws base", () => {
    expect(localUrl({ url: "http://127.0.0.1:8000/" }, "zh-TW", ["Mera"])).toBe("ws://127.0.0.1:8000/asr?language=zh&context=Mera");
    expect(localUrl({}, "auto", [])).toBe("ws://127.0.0.1:8000/asr?language=auto");
  });

  it("finalizes all but the last line, converts to Traditional, skips silence", () => {
    const n = new WlkNormalizer(true);
    const a = n.update({ lines: [{ speaker: 1, text: "我们开始吧", start: "0:00:00", end: "0:00:02" }], buffer_transcription: "软件" });
    expect(a).toEqual([expect.objectContaining({ segmentId: "local-0", isFinal: false, text: "我們開始吧 軟體", speakerLabel: "1" })]);
    const b = n.update({
      lines: [
        { speaker: 1, text: "我们开始吧", start: "0:00:00", end: "0:00:02" },
        { speaker: -2, text: "", start: "0:00:02", end: "0:00:03" },
        { speaker: 2, text: "OK let's go", start: "0:00:03", end: "0:00:04" },
      ],
    });
    expect(b.map((s) => [s.segmentId, s.isFinal, s.text])).toEqual([
      ["local-0", true, "我們開始吧"],
      ["local-2", false, "OK let's go"],
    ]);
    expect(n.update({ lines: [{ speaker: 1, text: "我们开始吧", start: "0", end: "0" }] })).toEqual([]);
    const c = n.update({ lines: [{ speaker: 1, text: "x", start: "0", end: "0" }, { speaker: -2, text: "", start: "0", end: "0" }, { speaker: 2, text: "OK let's go", start: "0:00:03", end: "0:00:04" }] }, true);
    expect(c.map((s) => [s.segmentId, s.isFinal])).toEqual([["local-2", true]]);
  });
});

describe("cleanText", () => {
  it("uses full-width punctuation around Chinese and strips emoji", async () => {
    const { cleanText } = await import("../../src/asr/local");
    expect(cleanText("大家早安,我們開始!Thanks!")).toBe("大家早安，我們開始！Thanks!");
    expect(cleanText("期三。😊可以。。完成")).toBe("期三。可以。完成");
    expect(cleanText("The API is ready, but not yet.")).toBe("The API is ready, but not yet.");
  });
});
