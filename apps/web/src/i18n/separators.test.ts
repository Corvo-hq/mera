import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import en from "./en.json";
import zhTW from "./zh-TW.json";

/**
 * No dot separators ("a · b") or decorative glyphs in what people read: a list of facts is
 * written as a phrase or laid out with space, not strung together with middle dots. A run of
 * bullets that masks a secret ("••••abcd", a password field) is the one use left.
 */
const SEPARATORS = /[·‧∙｜✦❝]/;
const LONE_BULLET = /•/;
const MASK = /••••|const DOT: &str = "•"/;
/** list bullets, and small round dots in front of things; only the pulsing "recording" dot stays */
const BULLET_LIST = /\blist-disc\b/;
const LITTLE_DOT = /\bsize-(?:1|1\.5|2|2\.5)\b[^"]*\brounded-full\b|\brounded-full\b[^"]*\bsize-(?:1|1\.5|2|2\.5)\b/;
const RECORDING = /animate-pulse/;

const repo = join(__dirname, "../../../..");
const SOURCES = ["apps/web/src", "apps/web/scripts", "apps/desktop/src", "apps/server/src", "packages/shared/src"];
const EXT = /\.(tsx?|py|rs)$/;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : EXT.test(name) && !name.endsWith(".test.ts") ? [p] : [];
  });
}

function offending(text: string): boolean {
  return SEPARATORS.test(text) || (LONE_BULLET.test(text) && !MASK.test(text)) || BULLET_LIST.test(text) || (LITTLE_DOT.test(text) && !RECORDING.test(text));
}

function strings(node: unknown, out: string[] = []): string[] {
  if (typeof node === "string") out.push(node);
  else if (node && typeof node === "object") for (const v of Object.values(node)) strings(v, out);
  return out;
}

describe("no dot separators or decorative glyphs", () => {
  it("in either language's strings", () => {
    expect(strings(en).filter(offending)).toEqual([]);
    expect(strings(zhTW).filter(offending)).toEqual([]);
  });

  it("in the web, desktop and server source", () => {
    const hits = SOURCES.flatMap((d) => files(join(repo, d))).flatMap((f) =>
      readFileSync(f, "utf8")
        .split("\n")
        .map((line, i) => [line, i] as const)
        .filter(([line]) => offending(line))
        .map(([line, i]) => `${relative(repo, f)}:${i + 1}: ${line.trim().slice(0, 100)}`),
    );
    expect(hits).toEqual([]);
  });

  it("would catch one", () => {
    expect(offending("{{date}} · {{duration}}")).toBe(true);
    expect(offending("• item")).toBe(true);
    expect(offending("✦ Suggested")).toBe(true);
    expect(offending('<ul className="list-disc pl-5">')).toBe(true);
    expect(offending('<span className="size-2 rounded-full bg-slate-blue" />')).toBe(true);
    expect(offending('<span className="size-2 animate-pulse rounded-full bg-amber" />')).toBe(false);
    expect(offending("••••abcd")).toBe(false);
    expect(offending("第 1 版，12 月 3 日")).toBe(false);
  });
});
