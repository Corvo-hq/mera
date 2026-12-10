import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { config as appConfig } from "../config";
import type { Llm } from "./types";

/**
 * Claude via the official SDK. Structured output through `output_config.format` (JSON schema from zod);
 * depth via `output_config.effort` (live path uses "low", reports use "high"). No temperature: current models reject it.
 */
export function anthropicLlm(cfg: Record<string, string>, id = "anthropic"): Llm {
  const client = new Anthropic({ apiKey: cfg.apiKey, baseURL: cfg.baseUrl || undefined, maxRetries: 2 });
  const model = cfg.model || appConfig.defaultModel;
  const fastModel = cfg.fastModel || model;

  const check = (msg: { stop_reason: string | null }) => {
    if (msg.stop_reason === "refusal") throw new Error("The model declined this request (refusal).");
    if (msg.stop_reason === "max_tokens") throw new Error("The model ran out of output tokens.");
  };

  return {
    id,
    model,
    async json(req) {
      const res = await client.messages.parse({
        model: req.fast ? fastModel : model,
        max_tokens: req.maxTokens ?? (req.fast ? 4000 : 16000),
        system: req.system,
        messages: [{ role: "user", content: req.prompt }],
        output_config: { effort: req.fast ? "low" : "high", format: zodOutputFormat(req.schema) },
      });
      check(res);
      if (res.parsed_output == null) throw new Error("Model output did not match the expected schema.");
      return res.parsed_output as any;
    },
    async text(req) {
      const res = await client.messages.create({
        model: req.fast ? fastModel : model,
        max_tokens: req.maxTokens ?? 4000,
        system: req.system,
        messages: [{ role: "user", content: req.prompt }],
        output_config: { effort: req.fast ? "low" : "medium" },
      });
      check(res);
      return res.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim();
    },
    async test() {
      if (id === "aigateway") {
        // the gateway has no Anthropic-style model lookup; a one-token round trip checks key, credit and model
        const res = await client.messages.create({ model: fastModel, max_tokens: 16, messages: [{ role: "user", content: "Reply with OK." }] });
        return `OK · ${res.model} via Vercel AI Gateway`;
      }
      const m = await client.models.retrieve(model);
      return `OK · ${m.display_name ?? m.id}`;
    },
  };
}
