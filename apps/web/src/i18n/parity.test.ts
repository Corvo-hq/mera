import { describe, expect, it } from "vitest";
import en from "./en.json";
import zhTW from "./zh-TW.json";

type Tree = { [k: string]: string | Tree };

function leaves(node: Tree, prefix = ""): Map<string, string> {
  const out = new Map<string, string>();
  for (const [k, v] of Object.entries(node)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "string") out.set(key, v);
    else for (const [kk, vv] of leaves(v, key)) out.set(kk, vv);
  }
  return out;
}

const placeholders = (s: string) => [...s.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort();

describe("i18n parity (zh-TW ⇄ en)", () => {
  const a = leaves(en as Tree);
  const b = leaves(zhTW as Tree);

  it("has identical key sets", () => {
    expect([...b.keys()].sort()).toEqual([...a.keys()].sort());
  });

  it("has no empty values", () => {
    for (const [k, v] of [...a, ...b]) expect(v.trim(), k).not.toBe("");
  });

  it("uses the same interpolation placeholders", () => {
    for (const [k, v] of a) expect(placeholders(b.get(k) ?? ""), k).toEqual(placeholders(v));
  });
});
