import type { Locale } from "@ravenote/shared";

/** Split a passage into highlightable tokens. zh: per character; en: per word. */
export function tokenize(text: string, locale: Locale): { text: string; match: string }[] {
  if (locale === "zh-TW") {
    return Array.from(text).map((ch) => ({ text: ch, match: /[\p{L}\p{N}]/u.test(ch) ? ch : "" }));
  }
  return text.split(/(\s+)/).filter(Boolean).map((w) => ({ text: w, match: w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "") }));
}

/** Advance a read-along pointer: how many target tokens are covered by the recognized text. */
export function advancePointer(tokens: { match: string }[], recognized: string, locale: Locale): number {
  const heard =
    locale === "zh-TW"
      ? Array.from(recognized).filter((c) => /[\p{L}\p{N}]/u.test(c))
      : recognized.toLowerCase().split(/\s+/).map((w) => w.replace(/[^\p{L}\p{N}]/gu, "")).filter(Boolean);
  let ptr = 0;
  for (const h of heard) {
    // look a few tokens ahead so a skipped or misheard word does not stall progress
    for (let look = ptr, seen = 0; look < tokens.length && seen < 6; look++) {
      if (!tokens[look].match) continue;
      seen++;
      if (tokens[look].match === h) {
        ptr = look + 1;
        break;
      }
    }
  }
  return ptr;
}

