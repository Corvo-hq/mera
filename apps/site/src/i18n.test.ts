import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { STRINGS, pickLang, t } from "./i18n";

describe("site strings", () => {
  it("has every key in both languages, none empty", () => {
    const zh = Object.keys(STRINGS["zh-TW"]).sort();
    const en = Object.keys(STRINGS.en).sort();
    expect(en).toEqual(zh);
    for (const lang of ["zh-TW", "en"] as const)
      for (const [k, v] of Object.entries(STRINGS[lang])) expect(v.trim(), `${lang} ${k}`).not.toBe("");
  });

  it("has a string for every data-i18n key the page uses", () => {
    const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
    const used = [...html.matchAll(/data-i18n(?:-[a-z]+)?="([^"]+)"/g)].map((m) => m[1]);
    expect(used.length).toBeGreaterThan(10);
    for (const k of used) expect(STRINGS.en, k).toHaveProperty([k]);
  });

  it("fills in the system name", () => {
    expect(t("zh-TW", "download.for", { os: "macOS" })).toBe("下載 macOS 版");
    expect(t("en", "download.also", { a: "Windows", b: "Linux" })).toBe("Also for Windows and Linux");
  });
});

describe("pickLang", () => {
  it("keeps what the visitor chose", () => {
    expect(pickLang("en", ["zh-TW"])).toBe("en");
    expect(pickLang("zh-TW", ["en-US"])).toBe("zh-TW");
  });

  it("follows the browser's first Chinese or English language", () => {
    expect(pickLang(null, ["zh-TW", "en"])).toBe("zh-TW");
    expect(pickLang(null, ["zh-Hant-HK"])).toBe("zh-TW");
    expect(pickLang(null, ["ja", "en-GB", "zh-TW"])).toBe("en");
    expect(pickLang(null, ["fr"])).toBe("en");
    expect(pickLang("garbage", [])).toBe("en");
  });
});
