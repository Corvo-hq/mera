import type { Locale } from "@ravenote/shared";
import { getLlm } from "./llm";
import { translateLine } from "./llm/tasks";
import { getProviderConfig, getSettings } from "./providers/registry";

export async function deeplTranslate(apiKey: string, text: string, target: Locale): Promise<string> {
  const host = apiKey.endsWith(":fx") ? "https://api-free.deepl.com" : "https://api.deepl.com";
  const r = await fetch(`${host}/v2/translate`, {
    method: "POST",
    headers: { authorization: `DeepL-Auth-Key ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ text: [text], target_lang: target === "zh-TW" ? "ZH-HANT" : "EN-US", model_type: "latency_optimized" }),
  });
  if (!r.ok) throw new Error(`DeepL HTTP ${r.status}`);
  const body = (await r.json()) as { translations: { text: string }[] };
  return body.translations[0]?.text ?? "";
}

export async function deeplTest(apiKey: string) {
  const host = apiKey.endsWith(":fx") ? "https://api-free.deepl.com" : "https://api.deepl.com";
  const r = await fetch(`${host}/v2/usage`, { headers: { authorization: `DeepL-Auth-Key ${apiKey}` } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const b = (await r.json()) as { character_count: number; character_limit: number };
  return `OK · ${b.character_count}/${b.character_limit} chars used`;
}

/** Translate one transcript line using the workspace's translation setting ("asr" is handled upstream). */
export async function translate(workspaceId: string, text: string, target: Locale, context: string[]): Promise<string | null> {
  const s = getSettings(workspaceId);
  if (s.translation === "none" || s.translation === "asr") return null;
  if (s.translation === "deepl") {
    const cfg = getProviderConfig(workspaceId, "deepl");
    if (!cfg?.apiKey) return null;
    return deeplTranslate(cfg.apiKey, text, target);
  }
  return translateLine(getLlm(workspaceId), text, target, context);
}
