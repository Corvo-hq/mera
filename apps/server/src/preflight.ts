import { execFile } from "node:child_process";
import type { PreflightCheckDTO, ProviderId } from "@mera/shared";
import { db } from "./db";
import { getProviderConfig, getSettings, isConfigured } from "./providers/registry";
import type { WorkspaceSettingsDTO } from "@mera/shared";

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

/**
 * Post-meeting speaker analysis: will the recording be kept and separated again after the meeting?
 * `diarize` is whether the voiceprint service can run offline diarization (null = could not ask).
 */
export function analysisCheck(s: Pick<WorkspaceSettingsDTO, "postMeetingAnalysis" | "voiceprint" | "audioRetention">, diarize: boolean | null): PreflightCheckDTO {
  const fix = "/settings/recognition#analysis";
  const detail = s.audioRetention;
  if (!s.postMeetingAnalysis) return { id: "analysis", status: "warn", code: "anOff", fix };
  if (s.voiceprint === "none" || s.voiceprint === "pyannote") return { id: "analysis", status: "warn", code: "anNoBuiltin", fix: "/settings/providers" };
  if (s.voiceprint === "mock") return { id: "analysis", status: "warn", code: "anLiveLabels", detail, fix: "/settings/providers" };
  if (diarize === null) return { id: "analysis", status: "warn", code: "anDown", detail, fix: "/settings/providers" };
  if (!diarize) return { id: "analysis", status: "warn", code: "anLiveLabels", detail, fix: "/settings/providers" };
  return { id: "analysis", status: "ok", code: "anOk", detail };
}

async function diarizeAvailable(workspaceId: string): Promise<boolean | null> {
  if (!isConfigured(workspaceId, "builtin")) return null;
  const cfg = getProviderConfig(workspaceId, "builtin")!;
  try {
    const r = await fetch(`${(cfg.url || "http://localhost:8790").replace(/\/$/, "")}/health`, {
      headers: cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {},
      signal: AbortSignal.timeout(3000),
    });
    if (!r.ok) return null;
    return !!((await r.json()) as { diarize?: boolean }).diarize;
  } catch {
    return null;
  }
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

  out.push(analysisCheck(s, s.voiceprint === "builtin" && s.postMeetingAnalysis ? await diarizeAvailable(workspaceId) : null));

  // GPU for local speech
  if (s.asr === "local") {
    const g = await gpuInfo();
    out.push(g ? { id: "gpu", status: "ok", code: "gpuOk", detail: g } : { id: "gpu", status: "warn", code: "gpuNone" });
  }
  return out;
}
