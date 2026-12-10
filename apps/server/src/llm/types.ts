import type { z } from "zod";

export interface JsonRequest<T> {
  system: string;
  prompt: string;
  schema: z.ZodType<T>;
  /** live path (cards, translation): lower effort / fast model */
  fast?: boolean;
  maxTokens?: number;
}

export interface Llm {
  id: string;
  model: string;
  json<T>(req: JsonRequest<T>): Promise<T>;
  text(req: { system: string; prompt: string; fast?: boolean; maxTokens?: number }): Promise<string>;
  test(): Promise<string>;
}
