import OpenAI from "openai";
import { z } from "zod";
import type { Llm } from "./types";

/** Any OpenAI-compatible chat-completions endpoint (OpenAI, Azure OpenAI, vLLM, Ollama, OpenRouter…). */
export function openaiCompatibleLlm(cfg: Record<string, string>): Llm {
  const client = new OpenAI({ apiKey: cfg.apiKey, baseURL: cfg.baseUrl || undefined });
  const model = cfg.model || "gpt-5";
  const fastModel = cfg.fastModel || model;
  return {
    id: "openai",
    model,
    async json(req) {
      const schema = z.toJSONSchema(req.schema) as Record<string, unknown>;
      delete schema.$schema;
      const res = await client.chat.completions.create({
        model: req.fast ? fastModel : model,
        messages: [
          { role: "system", content: req.system },
          { role: "user", content: req.prompt },
        ],
        response_format: { type: "json_schema", json_schema: { name: "corvo_output", schema, strict: false } },
      });
      const raw = res.choices[0]?.message?.content ?? "";
      return req.schema.parse(JSON.parse(raw));
    },
    async text(req) {
      const res = await client.chat.completions.create({
        model: req.fast ? fastModel : model,
        messages: [
          { role: "system", content: req.system },
          { role: "user", content: req.prompt },
        ],
      });
      return (res.choices[0]?.message?.content ?? "").trim();
    },
    async test() {
      const m = await client.models.retrieve(model);
      return `OK · ${m.id}`;
    },
  };
}
