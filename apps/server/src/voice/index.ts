import { getProviderConfig, getSettings, isConfigured } from "../providers/registry";
import { builtinEmbedder, mockEmbedder, type VoiceEmbedder } from "./embedders";
import { PyannoteClient } from "./pyannote";

/**
 * The embedder used for live matching (and stored at enrollment). pyannoteAI has no live
 * identification, so with pyannote selected we still embed live with the Mera service if configured.
 */
export function liveEmbedder(workspaceId: string): VoiceEmbedder | null {
  const s = getSettings(workspaceId);
  if (s.voiceprint === "none") return null;
  if (s.voiceprint === "mock") return mockEmbedder();
  if (isConfigured(workspaceId, "builtin")) return builtinEmbedder(getProviderConfig(workspaceId, "builtin")!);
  return null;
}

export function pyannoteClient(workspaceId: string): PyannoteClient | null {
  const s = getSettings(workspaceId);
  if (s.voiceprint !== "pyannote" || !isConfigured(workspaceId, "pyannote")) return null;
  return new PyannoteClient(getProviderConfig(workspaceId, "pyannote")!.apiKey);
}
