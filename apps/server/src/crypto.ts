import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { config } from "./config";

const key = createHash("sha256").update(config.secret).digest(); // 32 bytes for AES-256-GCM

/** AES-256-GCM. Output: base64(iv[12] | tag[16] | ciphertext). */
export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
}

export function decrypt(blob: string): string {
  const buf = Buffer.from(blob, "base64");
  const d = createDecipheriv("aes-256-gcm", key, buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString("utf8");
}

export function sha256(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

export function mask(secret: string | undefined | null): string {
  if (!secret) return "";
  return `••••${secret.slice(-4)}`;
}

export const newId = (prefix = "") => `${prefix}${randomUUID().replace(/-/g, "").slice(0, 20)}`;
export const newToken = (bytes = 24) => randomBytes(bytes).toString("base64url");
