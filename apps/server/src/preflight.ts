import { execFile } from "node:child_process";
import type { PreflightCheckDTO, ProviderId } from "@mera/shared";
import { db } from "./db";
import { getSettings, isConfigured } from "./providers/registry";

type Tester = (workspaceId: string, id: ProviderId) => Promise<string>;

const withTimeout = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`timed out after ${ms / 1000}s`)), ms))]);

function gpuInfo(): Promise<string | null> {
  return new Promise((res) =>
    execFile("nvidia-smi", ["--query-gpu=name,memory.used,memory.total", "--format=csv,noheader,nounits"], { timeout: 3000 }, (err, out) => {
      if (err) return res(null);
      const [name, used, total] = out.trim().split("\n")[0].split(",").map((s) => s.trim());
      res(`${name} · ${(Number(used) / 1024).toFixed(1)} / ${(Number(total) / 1024).toFixed(1)} GB`);
    }),
  );
}

/** Server-side checks before a meeting: can we transcribe, recognise voices, and run the AI features? */
export async function runPreflight(workspaceId: string, userId: string, test: Tester, opts: { translateTo: string | null }): Promise<PreflightCheckDTO[]> {
  const s = getSettings(workspaceId);
  const out: PreflightCheckDTO[] = [];
  const providers = "/settings/providers";

  // speech recognition
  if (s.asr === "webspeech") out.push({ id: "asr", status: "warn", code: "asrWebspeech", provider: s.asr, fix: providers });
  else if (s.asr === "mock") out.push({ id: "asr", status: "error", code: "asrMock", provider: s.asr, fix: providers });
  else if (!isConfigured(workspaceId, s.asr)) out.push({ id: "asr", status: "error", code: "asrNoKey", provider: s.asr, fix: providers });
  else {
    try {
      out.push({ id: "asr", status: "ok", code: "asrOk", provider: s.asr, detail: await withTimeout(test(workspaceId, s.asr), 6000) });
    } catch (e) {
      out.push({ id: "asr", status: "error", code: s.asr === "local" ? "asrLocalDown" : "asrFailed", provider: s.asr, detail: (e as Error).message, fix: providers });
    }
  }

  // voiceprint service + the user's own voiceprint
  if (s.voiceprint === "none") out.push({ id: "voiceprint", status: "warn", code: "vpOff", provider: s.voiceprint, fix: providers });
  else if (s.voiceprint === "mock") out.push({ id: "voiceprint", status: "warn", code: "vpMock", provider: s.voiceprint, fix: providers });
  else if (!isConfigured(workspaceId, s.voiceprint)) out.push({ id: "voiceprint", status: "warn", code: "vpNoKey", provider: s.voiceprint, fix: providers });
  else {
    try {
      out.push({ id: "voiceprint", status: "ok", code: "vpOk", provider: s.voiceprint, detail: await withTimeout(test(workspaceId, s.voiceprint), 6000) });
    } catch (e) {
      out.push({ id: "voiceprint", status: "warn", code: "vpDown", provider: s.voiceprint, detail: (e as Error).message, fix: providers });
    }
  }
  if (s.voiceprint !== "none") {
    const vps = db().all<{ provider: string }>("SELECT provider FROM voiceprints WHERE user_id = ?", userId);
    if (!vps.length) out.push({ id: "enrolled", status: "warn", code: "enrollNone", fix: "/settings/recognition" });
    else if (!vps.some((v) => v.provider === s.voiceprint)) out.push({ id: "enrolled", status: "warn", code: "enrollStale", detail: vps.map((v) => v.provider).join(", "), fix: "/settings/recognition" });
    else out.push({ id: "enrolled", status: "ok", code: "enrollOk" });
  }

  // AI (cards, summary, translation)
  if (s.llm === "mock") out.push({ id: "llm", status: "warn", code: "llmMock", provider: s.llm, fix: providers });
  else if (!isConfigured(workspaceId, s.llm)) out.push({ id: "llm", status: "error", code: "llmNoKey", provider: s.llm, fix: providers });
  else out.push({ id: "llm", status: "ok", code: "llmOk", provider: s.llm });

  // translation (only matters when this meeting translates)
  if (opts.translateTo) {
    const viaAsr = s.translation === "asr" && s.asr === "soniox";
    if (s.translation === "none") out.push({ id: "translation", status: "warn", code: "trOff", fix: providers });
    else if (viaAsr) out.push({ id: "translation", status: "ok", code: "trAsr" });
    else if (s.translation === "deepl" && !isConfigured(workspaceId, "deepl")) out.push({ id: "translation", status: "error", code: "trNoDeepl", fix: providers });
    else if (s.translation !== "deepl" && s.llm === "mock") out.push({ id: "translation", status: "warn", code: "trNeedsLlm", fix: providers });
    else out.push({ id: "translation", status: "ok", code: "trOk", provider: s.translation === "deepl" ? "deepl" : s.llm });
  }

  // GPU for local speech
  if (s.asr === "local") {
    const g = await gpuInfo();
    out.push(g ? { id: "gpu", status: "ok", code: "gpuOk", detail: g } : { id: "gpu", status: "warn", code: "gpuNone" });
  }
  return out;
}
