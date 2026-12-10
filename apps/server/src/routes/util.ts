import type { z } from "zod";
import { HttpError } from "../auth";

export function body<T>(schema: z.ZodType<T>, data: unknown): T {
  const r = schema.safeParse(data ?? {});
  if (!r.success) throw new HttpError(400, r.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "), "invalid_body");
  return r.data;
}

export type Params<K extends string = "id"> = { Params: Record<K, string> };
