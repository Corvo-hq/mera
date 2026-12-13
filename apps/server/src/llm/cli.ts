import { spawn } from "node:child_process";
import { accessSync, constants, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { JsonRequest, Llm } from "./types";

/**
 * Claude Code and Codex as the AI, through the CLIs on the machine the server runs on, so the usage
 * counts against the owner's own subscription instead of an API key. The server never reads their
 * login; it only runs the CLI, which uses its own. The CLIs run with no tools, no project files
 * (an empty temporary folder), no saved session, and the prompt on stdin.
 */

export type CliKind = "claudecode" | "codex";

export interface CliResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export class CliError extends Error {}

/**
 * Where a bare command name lives: on PATH, or in the folders the CLIs install themselves into. A
 * systemd user service starts with a short PATH (no ~/.local/bin), where both CLIs are usually found.
 */
export function resolveCommand(cmd: string): string {
  if (cmd.includes("/")) return cmd;
  const home = homedir();
  const dirs = [...(process.env.PATH ?? "").split(":"), join(home, ".local/bin"), join(home, ".npm-global/bin"), join(home, ".bun/bin"), join(home, ".claude/local"), "/usr/local/bin", "/opt/homebrew/bin"];
  for (const d of dirs) {
    if (!d) continue;
    try {
      accessSync(join(d, cmd), constants.X_OK);
      return join(d, cmd);
    } catch {}
  }
  return cmd;
}

/** Run `cmd` with `input` on stdin; kill it after `timeoutMs`. Never rejects for a non-zero exit. */
export function runCli(cmd: string, args: string[], input: string, timeoutMs: number, cwd?: string): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(resolveCommand(cmd), args, { cwd, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, NO_COLOR: "1" } });
    let stdout = "";
    let stderr = "";
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      child.kill("SIGKILL");
      reject(new CliError(`${cmd} took longer than ${Math.round(timeoutMs / 1000)} s and was stopped`));
    }, timeoutMs);
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (e: NodeJS.ErrnoException) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reject(new CliError(e.code === "ENOENT" ? `${cmd} is not installed on the server (not found on PATH)` : `${cmd} could not start: ${e.message}`));
    });
    child.on("close", (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

/** At most `n` CLI runs at a time per provider (live cards and translation can arrive in bursts). */
export function limiter(n: number) {
  let active = 0;
  const queue: (() => void)[] = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active >= n) await new Promise<void>((r) => queue.push(r));
    active++;
    try {
      return await fn();
    } finally {
      active--;
      queue.shift()?.();
    }
  };
}

/** The JSON object in a model's reply: the whole reply, a ```json block, or the outermost braces. */
export function extractJson(text: string): unknown {
  const t = text.trim();
  const tries = [t, /```(?:json)?\s*([\s\S]*?)```/.exec(t)?.[1], t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1)];
  for (const s of tries) {
    if (!s) continue;
    try {
      return JSON.parse(s);
    } catch {}
  }
  throw new CliError("The reply was not JSON");
}

function lastLine(s: string) {
  return s.trim().split("\n").filter(Boolean).slice(-3).join(" ").slice(0, 300);
}

const jsonInstructions = (schema: z.ZodType<unknown>) =>
  `\n\nReply with only one JSON object, no prose and no code fence, matching this JSON Schema:\n${JSON.stringify(z.toJSONSchema(schema))}`;

export interface CliConfig {
  command?: string;
  model?: string;
  fastModel?: string;
  /** seconds */
  timeout?: string;
}

const run = { claudecode: limiter(2), codex: limiter(2) };

export function cliLlm(kind: CliKind, cfg: CliConfig | null): Llm {
  const command = cfg?.command?.trim() || (kind === "claudecode" ? "claude" : "codex");
  // empty or "default": the CLI's own choice
  const pick = (v?: string) => (v?.trim() && v.trim() !== "default" ? v.trim() : "");
  const model = pick(cfg?.model);
  const fastModel = pick(cfg?.fastModel) || model;
  const timeoutMs = (Number(cfg?.timeout) || 0) * 1000;

  /** One round trip: system + prompt in, the reply text out. */
  async function ask(system: string, prompt: string, fast: boolean): Promise<string> {
    const m = fast ? fastModel : model;
    const limit = timeoutMs || (fast ? 90_000 : 600_000);
    const dir = mkdtempSync(join(tmpdir(), "mera-cli-"));
    try {
      return await run[kind](async () => {
        if (kind === "claudecode") {
          const args = ["-p", "--output-format", "json", "--tools", "", "--no-session-persistence", "--setting-sources", "", "--strict-mcp-config", "--disable-slash-commands", "--system-prompt", system];
          if (m) args.push("--model", m);
          const r = await runCli(command, args, prompt, limit, dir);
          let out: { is_error?: boolean; result?: string; subtype?: string } | null = null;
          try {
            out = JSON.parse(r.stdout);
          } catch {}
          if (r.code !== 0 || !out || out.is_error) {
            const why = out?.result || lastLine(r.stderr) || lastLine(r.stdout) || `exit ${r.code}`;
            throw new CliError(`Claude Code failed: ${why}`);
          }
          return out.result ?? "";
        }
        const outFile = join(dir, "reply.txt");
        // the user's config.toml is left out: its hooks, MCP servers and default model are for their
        // own coding sessions (its model may not even be offered with a ChatGPT sign-in); the login is kept
        const args = ["exec", "--ignore-user-config", "--ignore-rules", "--sandbox", "read-only", "--skip-git-repo-check", "--ephemeral", "--color", "never", "-C", dir, "-o", outFile];
        if (fast) args.push("-c", 'model_reasoning_effort="low"');
        if (m) args.push("-m", m);
        args.push("-");
        const r = await runCli(command, args, `${system}\n\n${prompt}`, limit, dir);
        if (r.code !== 0) throw new CliError(`Codex failed: ${lastLine(r.stderr) || lastLine(r.stdout) || `exit ${r.code}`}`);
        let reply = "";
        try {
          reply = readFileSync(outFile, "utf8");
        } catch {
          reply = r.stdout;
        }
        return reply;
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  return {
    id: kind,
    model: model || "default",
    async json<T>(req: JsonRequest<T>): Promise<T> {
      const system = req.system + jsonInstructions(req.schema as z.ZodType<unknown>);
      let prompt = req.prompt;
      // one retry with the problem stated: models occasionally wrap or trim the JSON
      for (let attempt = 0; ; attempt++) {
        const reply = await ask(system, prompt, !!req.fast);
        try {
          return req.schema.parse(extractJson(reply));
        } catch (e) {
          if (attempt >= 1) throw new CliError(`The ${kind === "codex" ? "Codex" : "Claude Code"} reply did not match the expected format`);
          prompt = `${req.prompt}\n\nYour previous reply could not be used (${e instanceof z.ZodError ? "it did not match the schema" : "it was not JSON"}). Reply again with only the JSON object.`;
        }
      }
    },
    async text(req) {
      return (await ask(req.system, req.prompt, !!req.fast)).trim();
    },
    async test() {
      return cliStatus(kind, command);
    },
  };
}

/** Whether the CLI is installed and signed in, without reading its login. */
export async function cliStatus(kind: CliKind, command = kind === "claudecode" ? "claude" : "codex"): Promise<string> {
  const ver = await runCli(command, ["--version"], "", 15_000);
  if (ver.code !== 0) throw new CliError(`${command} --version failed: ${lastLine(ver.stderr) || `exit ${ver.code}`}`);
  const version = ver.stdout.trim().split("\n")[0];
  if (kind === "claudecode") {
    const r = await runCli(command, ["auth", "status", "--json"], "", 15_000);
    let loggedIn = false;
    try {
      loggedIn = JSON.parse(r.stdout).loggedIn === true;
    } catch {}
    if (!loggedIn) throw new CliError(`${version} is installed but not signed in: run \`claude\` and /login on the server machine`);
    return `OK · ${version}, signed in`;
  }
  const r = await runCli(command, ["login", "status"], "", 15_000);
  if (r.code !== 0) throw new CliError(`${version} is installed but not signed in: run \`codex login\` on the server machine`);
  return `OK · ${version}, signed in`;
}
