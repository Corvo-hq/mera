import type {
  ProviderFieldDTO,
  ProviderId,
  ProviderStatusDTO,
  WorkspaceSettingsDTO,
} from "@mera/shared";
import { db, j } from "../db";
import { decrypt, encrypt, mask } from "../crypto";

interface ProviderDef {
  id: ProviderId;
  kind: ProviderStatusDTO["kind"];
  fields: ProviderFieldDTO[];
  docsUrl: string;
  /** provider works without any key */
  keyless?: boolean;
}

const f = (key: string, label: string, secret = false, placeholder?: string, required = false): ProviderFieldDTO => ({
  key,
  label,
  secret,
  placeholder,
  required,
});

/** Vercel AI Gateway (Anthropic-compatible Messages API). Model ids are "provider/model". */
export const AI_GATEWAY_BASE_URL = "https://ai-gateway.vercel.sh";
export const AI_GATEWAY_MODEL = "anthropic/claude-opus-5.5";
export const AI_GATEWAY_FAST_MODEL = "anthropic/claude-haiku-5.5";

export const PROVIDERS: ProviderDef[] = [
  {
    id: "local",
    kind: "asr",
    docsUrl: "https://github.com/Corvo-hq/mera/tree/main/services/speech-local",
    fields: [f("url", "Server URL", false, "ws://127.0.0.1:8000"), f("language", "Language (auto, zh, en)", false, "auto")],
    keyless: true,
  },
  {
    id: "deepgram",
    kind: "asr",
    docsUrl: "https://developers.deepgram.com/docs/live-streaming-audio",
    fields: [f("apiKey", "API key", true, "dg_…", true), f("model", "Model", false, "nova-3"), f("language", "Language", false, "multi")],
  },
  {
    id: "soniox",
    kind: "asr",
    docsUrl: "https://soniox.com/docs/stt/rt/real-time-transcription",
    fields: [f("apiKey", "API key", true, "", true), f("model", "Model", false, "stt-rt-v6")],
  },
  {
    id: "speechmatics",
    kind: "asr",
    docsUrl: "https://docs.speechmatics.com/rt-api-ref",
    fields: [f("apiKey", "API key", true, "", true), f("region", "Region host", false, "global.rt.speechmatics.com"), f("language", "Language", false, "cmn_en")],
  },
  { id: "webspeech", kind: "asr", docsUrl: "https://developer.mozilla.org/docs/Web/API/SpeechRecognition", fields: [], keyless: true },
  { id: "mock", kind: "asr", docsUrl: "", fields: [], keyless: true },
  {
    id: "builtin",
    kind: "voiceprint",
    docsUrl: "https://github.com/Corvo-hq/mera/tree/main/services/voiceprint",
    fields: [f("url", "Service URL", false, "http://localhost:8790", true), f("apiKey", "Service token (optional)", true)],
  },
  {
    id: "pyannote",
    kind: "voiceprint",
    docsUrl: "https://docs.pyannote.ai",
    fields: [f("apiKey", "API key", true, "", true), f("threshold", "Identify threshold (0-100)", false, "50")],
  },
  {
    id: "aigateway",
    kind: "llm",
    docsUrl: "https://vercel.com/docs/ai-gateway/sdks-and-apis/anthropic-messages-api",
    fields: [
      f("apiKey", "API key", true, "AI_GATEWAY_API_KEY", true),
      f("model", "Model (reports)", false, AI_GATEWAY_MODEL),
      f("fastModel", "Live model (cards / translation)", false, AI_GATEWAY_FAST_MODEL),
    ],
  },
  {
    id: "anthropic",
    kind: "llm",
    docsUrl: "https://platform.claude.com/docs",
    fields: [
      f("apiKey", "API key", true, "sk-ant-…", true),
      f("model", "Model", false, "claude-opus-5-5"),
      f("fastModel", "Live model (cards / translation)", false, "claude-opus-5-5"),
      f("baseUrl", "Base URL (optional)", false, "https://api.anthropic.com"),
    ],
  },
  {
    id: "openai",
    kind: "llm",
    docsUrl: "https://platform.openai.com/docs/api-reference/chat",
    fields: [
      f("apiKey", "API key", true, "sk-…", true),
      f("baseUrl", "Base URL (OpenAI-compatible)", false, "https://api.openai.com/v1"),
      f("model", "Model", false, "gpt-5"),
      f("fastModel", "Live model", false, ""),
    ],
  },
  {
    id: "claudecode",
    kind: "llm",
    docsUrl: "https://code.claude.com/docs/en/cli-reference",
    fields: [
      f("model", "Model (reports)", false, "opus"),
      f("fastModel", "Live model (cards / translation)", false, "haiku"),
      f("command", "Command", false, "claude"),
      f("timeout", "Time limit (seconds)", false, "600"),
    ],
    keyless: true,
  },
  {
    id: "codex",
    kind: "llm",
    docsUrl: "https://developers.openai.com/codex/cli",
    fields: [
      f("model", "Model (reports)", false, "default"),
      f("fastModel", "Live model (cards / translation)", false, "default"),
      f("command", "Command", false, "codex"),
      f("timeout", "Time limit (seconds)", false, "600"),
    ],
    keyless: true,
  },
  {
    id: "deepl",
    kind: "translation",
    docsUrl: "https://developers.deepl.com/docs/api-reference/translate",
    fields: [f("apiKey", "API key", true, "…:fx", true)],
  },
  {
    id: "google",
    kind: "integration",
    docsUrl: "https://console.cloud.google.com/apis/credentials",
    fields: [f("clientId", "OAuth client ID", false, "….apps.googleusercontent.com", true), f("clientSecret", "OAuth client secret", true, "", true)],
  },
];

export const DEFAULT_SETTINGS: WorkspaceSettingsDTO = {
  asr: "mock",
  voiceprint: "mock",
  // a server-wide AI Gateway key makes real AI the default for new workspaces
  llm: process.env.AI_GATEWAY_API_KEY ? "aigateway" : "mock",
  translation: "llm",
  speakerThreshold: 0.5,
  speakerMinSeconds: 4,
  liveCards: true,
  postMeetingIdentify: false,
  postMeetingAnalysis: true,
  audioRetention: "7d",
  allowedEmailDomains: "",
};

export function getSettings(workspaceId: string): WorkspaceSettingsDTO {
  const row = db().get("SELECT settings_json FROM workspaces WHERE id = ?", workspaceId);
  return { ...DEFAULT_SETTINGS, ...j.parse<Partial<WorkspaceSettingsDTO>>(row?.settings_json, {}) };
}

export function updateSettings(workspaceId: string, patch: Partial<WorkspaceSettingsDTO>): WorkspaceSettingsDTO {
  const next = { ...getSettings(workspaceId), ...patch };
  db().run("UPDATE workspaces SET settings_json = ? WHERE id = ?", j.str(next), workspaceId);
  return next;
}

export type ProviderValues = Record<string, string>;

/** Full (decrypted) config for server-side use only. Never send to the browser. */
export function getProviderConfig(workspaceId: string, provider: ProviderId): ProviderValues | null {
  const row = db().get("SELECT config_json, secrets_enc FROM provider_credentials WHERE workspace_id = ? AND provider = ?", workspaceId, provider);
  if (!row) return null;
  const secrets = row.secrets_enc ? j.parse<ProviderValues>(decrypt(row.secrets_enc), {}) : {};
  return { ...j.parse<ProviderValues>(row.config_json, {}), ...secrets };
}

export function saveProviderConfig(workspaceId: string, provider: ProviderId, values: ProviderValues) {
  const def = PROVIDERS.find((p) => p.id === provider);
  if (!def) throw new Error(`Unknown provider ${provider}`);
  const current = getProviderConfig(workspaceId, provider) ?? {};
  const plain: ProviderValues = {};
  const secrets: ProviderValues = {};
  for (const field of def.fields) {
    const incoming = values[field.key];
    let v: string | undefined;
    if (incoming === "__clear__") v = undefined;
    else if (incoming === undefined || (field.secret && incoming === "")) v = current[field.key];
    else v = incoming.trim();
    if (v === undefined || v === "") continue;
    (field.secret ? secrets : plain)[field.key] = v;
  }
  db().run(
    `INSERT INTO provider_credentials (workspace_id, provider, config_json, secrets_enc, updated_at)
     VALUES (?, ?, ?, ?, datetime('now'))
     ON CONFLICT(workspace_id, provider) DO UPDATE SET config_json = excluded.config_json, secrets_enc = excluded.secrets_enc, updated_at = excluded.updated_at`,
    workspaceId,
    provider,
    j.str(plain),
    Object.keys(secrets).length ? encrypt(j.str(secrets)) : null,
  );
}

export function isConfigured(workspaceId: string, provider: ProviderId): boolean {
  const def = PROVIDERS.find((p) => p.id === provider);
  if (!def) return false;
  if (def.keyless) return true;
  if (provider === "aigateway" && process.env.AI_GATEWAY_API_KEY) return true;
  const cfg = getProviderConfig(workspaceId, provider);
  if (!cfg) return false;
  return def.fields.filter((x) => x.required).every((x) => !!cfg[x.key]);
}

export function providerStatuses(workspaceId: string): ProviderStatusDTO[] {
  return PROVIDERS.filter((p) => p.id !== "webspeech" || true).map((def) => {
    const cfg = getProviderConfig(workspaceId, def.id) ?? {};
    const values: Record<string, string> = {};
    for (const field of def.fields) values[field.key] = field.secret ? mask(cfg[field.key]) : (cfg[field.key] ?? "");
    return { id: def.id, kind: def.kind, fields: def.fields, values, configured: isConfigured(workspaceId, def.id), docsUrl: def.docsUrl };
  });
}
