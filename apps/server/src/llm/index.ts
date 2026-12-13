import { AI_GATEWAY_BASE_URL, AI_GATEWAY_FAST_MODEL, AI_GATEWAY_MODEL, getProviderConfig, getSettings } from "../providers/registry";
import { anthropicLlm } from "./anthropic";
import { cliLlm } from "./cli";
import { openaiCompatibleLlm } from "./openai-compatible";
import type { Llm } from "./types";

export const mockLlm: Llm = {
  id: "mock",
  model: "mock",
  async json() {
    throw new Error("mock LLM: use task-level heuristics");
  },
  async text() {
    return "";
  },
  async test() {
    return "OK · mock (heuristic outputs, no API calls)";
  },
};

export function llmFromConfig(provider: string, cfg: Record<string, string> | null): Llm {
  if (provider === "aigateway") {
    const apiKey = cfg?.apiKey || process.env.AI_GATEWAY_API_KEY;
    if (!apiKey) return mockLlm;
    return anthropicLlm(
      { apiKey, baseUrl: AI_GATEWAY_BASE_URL, model: cfg?.model || AI_GATEWAY_MODEL, fastModel: cfg?.fastModel || AI_GATEWAY_FAST_MODEL },
      "aigateway",
    );
  }
  if (provider === "claudecode" || provider === "codex") return cliLlm(provider, cfg);
  if (provider === "anthropic" && cfg?.apiKey) return anthropicLlm(cfg);
  if (provider === "openai" && cfg?.apiKey) return openaiCompatibleLlm(cfg);
  if (provider === "anthropic" && process.env.ANTHROPIC_API_KEY) return anthropicLlm({ apiKey: process.env.ANTHROPIC_API_KEY, ...(cfg ?? {}) });
  return mockLlm;
}

export function getLlm(workspaceId: string): Llm {
  const s = getSettings(workspaceId);
  return llmFromConfig(s.llm, s.llm === "mock" ? null : getProviderConfig(workspaceId, s.llm));
}
