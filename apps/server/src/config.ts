import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(here, "../../..");

function loadDotEnv() {
  for (const name of [".env", ".env.local"]) {
    const p = resolve(REPO_ROOT, name);
    if (!existsSync(p)) continue;
    for (const line of readFileSync(p, "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (!m || process.env[m[1]] !== undefined) continue;
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
}
loadDotEnv();

/** Read MERA_<name>, falling back to the pre-rename CORVO_<name> so older .env files keep working. */
export function env(name: string): string | undefined {
  return process.env[`MERA_${name}`] ?? process.env[`CORVO_${name}`];
}

const dataDir = resolve(REPO_ROOT, env("DATA_DIR") ?? "data");
mkdirSync(dataDir, { recursive: true });

/** MERA_SECRET encrypts BYOK keys at rest. If unset we generate one into data/.secret (dev convenience). */
function loadSecret(): string {
  const fromEnv = env("SECRET");
  if (fromEnv) return fromEnv;
  const p = resolve(dataDir, ".secret");
  if (existsSync(p)) return readFileSync(p, "utf8").trim();
  const s = randomBytes(32).toString("base64");
  writeFileSync(p, s, { mode: 0o600 });
  console.warn(`[mera] MERA_SECRET not set; generated one at ${p}. Set MERA_SECRET in production.`);
  return s;
}

export const config = {
  port: Number(process.env.PORT ?? 8787),
  host: process.env.HOST ?? "0.0.0.0",
  publicUrl: (env("PUBLIC_URL") ?? "http://localhost:5173").replace(/\/$/, ""),
  dataDir,
  dbPath: resolve(dataDir, env("DB_FILE") ?? (existsSync(resolve(dataDir, "corvo.sqlite")) && !existsSync(resolve(dataDir, "mera.sqlite")) ? "corvo.sqlite" : "mera.sqlite")),
  secret: loadSecret(),
  isProd: process.env.NODE_ENV === "production",
  /** Return email sign-in codes in the API response (local dev / smoke tests only). */
  devLogin: env("DEV_LOGIN") === "1",
  smtp: {
    url: process.env.SMTP_URL ?? "",
    from: process.env.SMTP_FROM ?? "Mera <no-reply@localhost>",
  },
  webDist: resolve(REPO_ROOT, env("WEB_DIST") ?? "apps/web/dist"),
  defaultModel: env("DEFAULT_MODEL") ?? "claude-opus-5-5",
};
