import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { cliStatus, extractJson, limiter, resolveCommand } from "../../src/llm/cli";
import { llmFromConfig } from "../../src/llm";
import { translateLine } from "../../src/llm/tasks";

// Fake `claude` and `codex` commands: they record how they were run and answer as FAKE_MODE says.
// The real CLIs (and the owner's subscription) are never touched.
let dir: string;
let claude: string;
let codex: string;
const log = () => readFileSync(join(dir, "calls.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

const FAKE = (kind: "claude" | "codex") => `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const dir = ${JSON.stringify("__DIR__")};
const args = process.argv.slice(2);
const mode = process.env.FAKE_MODE || "ok";
let input = "";
process.stdin.on("data", (d) => (input += d));
process.stdin.on("end", () => {
  fs.appendFileSync(path.join(dir, "calls.jsonl"), JSON.stringify({ args, input, cwd: process.cwd() }) + "\\n");
  const n = fs.readFileSync(path.join(dir, "calls.jsonl"), "utf8").trim().split("\\n").length;
  if (args[0] === "--version") return console.log("${kind === "claude" ? "2.1.0 (Claude Code)" : "codex-cli 0.1.0"}");
  if (args[0] === "auth") return console.log(JSON.stringify({ loggedIn: mode !== "signed-out", email: "someone@example.com" }));
  if (args[0] === "login") { if (mode === "signed-out") { console.error("Not logged in"); process.exit(1); } return console.log("Logged in using ChatGPT"); }
  if (mode === "hang") return setTimeout(() => {}, 60000);
  let reply = '{"translation":"hello"}';
  if (mode === "fenced") reply = 'Sure:\\n\`\`\`json\\n{"translation":"hello"}\\n\`\`\`';
  if (mode === "bad-then-good") reply = n % 2 === 1 ? "I cannot format that" : '{"translation":"hello"}';
  if (mode === "bad") reply = '{"wrong":1}';
  if (mode === "fail") { ${
    kind === "claude"
      ? `console.log(JSON.stringify({ type: "result", is_error: true, result: "Usage limit reached" })); process.exit(1);`
      : `console.error("ERROR: usage limit reached"); process.exit(1);`
  } }
  ${
    kind === "claude"
      ? `console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: reply }));`
      : `const o = args[args.indexOf("-o") + 1]; fs.writeFileSync(o, reply); console.log("progress noise");`
  }
});
`;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "mera-fake-cli-"));
  claude = join(dir, "claude");
  codex = join(dir, "codex");
  writeFileSync(claude, FAKE("claude").replace("__DIR__", dir));
  writeFileSync(codex, FAKE("codex").replace("__DIR__", dir));
  chmodSync(claude, 0o755);
  chmodSync(codex, 0o755);
});
afterAll(() => {
  delete process.env.FAKE_MODE;
});
function fresh(mode = "ok") {
  process.env.FAKE_MODE = mode;
  writeFileSync(join(dir, "calls.jsonl"), "");
}
const Schema = z.object({ translation: z.string() });

describe("Claude Code through the CLI", () => {
  it("sends the prompt on stdin with no tools, in an empty folder it removes, and returns the parsed JSON", async () => {
    fresh();
    const llm = llmFromConfig("claudecode", { command: claude, model: "opus", fastModel: "haiku" });
    expect(await llm.json({ system: "Translate.", prompt: "LAST: 你好", schema: Schema, fast: true })).toEqual({ translation: "hello" });
    const [call] = log();
    expect(call.input).toBe("LAST: 你好");
    const at = (flag: string) => call.args[call.args.indexOf(flag) + 1];
    expect(at("--tools")).toBe("");
    expect(at("--output-format")).toBe("json");
    expect(at("--model")).toBe("haiku");
    expect(call.args).toContain("--no-session-persistence");
    expect(at("--system-prompt")).toMatch(/^Translate\.[\s\S]*"translation"/);
    expect(call.cwd).toContain("mera-cli-");
    expect(existsSync(call.cwd)).toBe(false);
  });

  it("uses the report model when not on the live path", async () => {
    fresh();
    await llmFromConfig("claudecode", { command: claude, model: "opus", fastModel: "haiku" }).text({ system: "s", prompt: "p" });
    const [call] = log();
    expect(call.args[call.args.indexOf("--model") + 1]).toBe("opus");
  });

  it("reads JSON out of a fenced reply", async () => {
    fresh("fenced");
    expect(await llmFromConfig("claudecode", { command: claude }).json({ system: "s", prompt: "p", schema: Schema })).toEqual({ translation: "hello" });
  });

  it("asks once more when the reply is unusable, then gives up with a clear error", async () => {
    fresh("bad-then-good");
    const llm = llmFromConfig("claudecode", { command: claude });
    expect(await llm.json({ system: "s", prompt: "p", schema: Schema })).toEqual({ translation: "hello" });
    expect(log()[1].input).toMatch(/previous reply could not be used/);
    fresh("bad");
    await expect(llm.json({ system: "s", prompt: "p", schema: Schema })).rejects.toThrow(/did not match the expected format/);
    expect(log()).toHaveLength(2);
  });

  it("passes the CLI's own error on (e.g. a usage limit)", async () => {
    fresh("fail");
    await expect(llmFromConfig("claudecode", { command: claude }).text({ system: "s", prompt: "p" })).rejects.toThrow(/Claude Code failed: Usage limit reached/);
  });

  it("stops a run that takes too long", async () => {
    fresh("hang");
    const t0 = Date.now();
    await expect(llmFromConfig("claudecode", { command: claude, timeout: "1" }).text({ system: "s", prompt: "p" })).rejects.toThrow(/longer than 1 s/);
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  it("says when the CLI is not installed", async () => {
    await expect(llmFromConfig("claudecode", { command: join(dir, "nope") }).text({ system: "s", prompt: "p" })).rejects.toThrow(/not installed on the server/);
  });

  it("drives live translation like any other model", async () => {
    fresh();
    expect(await translateLine(llmFromConfig("claudecode", { command: claude }), "你好", "en")).toBe("hello");
  });
});

describe("Codex through the CLI", () => {
  it("runs read-only in an empty folder with the instructions and prompt on stdin, and reads the last message file", async () => {
    fresh();
    const llm = llmFromConfig("codex", { command: codex, model: "gpt-5" });
    expect(await llm.json({ system: "Translate.", prompt: "LAST: 你好", schema: Schema })).toEqual({ translation: "hello" });
    const [call] = log();
    const at = (flag: string) => call.args[call.args.indexOf(flag) + 1];
    expect(call.args[0]).toBe("exec");
    expect(at("--sandbox")).toBe("read-only");
    // the user's own Codex config (hooks, MCP servers, a default model a ChatGPT sign-in may not offer) is left out
    expect(call.args).toContain("--ignore-user-config");
    expect(at("-C")).toBe(call.cwd);
    expect(at("-m")).toBe("gpt-5");
    expect(call.args.at(-1)).toBe("-");
    expect(call.input).toMatch(/^Translate\.[\s\S]*LAST: 你好$/);
    expect(existsSync(call.cwd)).toBe(false);
  });

  it("passes the CLI's error on", async () => {
    fresh("fail");
    await expect(llmFromConfig("codex", { command: codex }).text({ system: "s", prompt: "p" })).rejects.toThrow(/Codex failed: ERROR: usage limit reached/);
  });
});

describe("checking a CLI is ready", () => {
  it("reports installed and signed in, without the account's details", async () => {
    fresh();
    const c = await cliStatus("claudecode", claude);
    expect(c).toBe("OK · 2.1.0 (Claude Code), signed in");
    expect(c).not.toContain("@");
    expect(await cliStatus("codex", codex)).toBe("OK · codex-cli 0.1.0, signed in");
  });

  it("says how to sign in when it is not", async () => {
    fresh("signed-out");
    await expect(cliStatus("claudecode", claude)).rejects.toThrow(/not signed in: run `claude`/);
    await expect(cliStatus("codex", codex)).rejects.toThrow(/not signed in: run `codex login`/);
  });
});

describe("finding the CLI", () => {
  it("finds it in ~/.local/bin when the service's PATH leaves that out", async () => {
    const home = mkdtempSync(join(tmpdir(), "mera-home-"));
    mkdirSync(join(home, ".local/bin"), { recursive: true });
    copyFileSync(claude, join(home, ".local/bin/claude"));
    chmodSync(join(home, ".local/bin/claude"), 0o755);
    const saved = { HOME: process.env.HOME, PATH: process.env.PATH };
    process.env.HOME = home;
    process.env.PATH = dirname(process.execPath) + ":/usr/bin:/bin";
    try {
      expect(resolveCommand("claude")).toBe(join(home, ".local/bin/claude"));
      fresh();
      expect(await cliStatus("claudecode")).toMatch(/signed in/);
    } finally {
      Object.assign(process.env, saved);
    }
    expect(resolveCommand("/some/where/claude")).toBe("/some/where/claude");
  });
});

describe("helpers", () => {
  it("finds the JSON object in a reply with prose around it", () => {
    expect(extractJson('Here you go: {"a":{"b":1}} done')).toEqual({ a: { b: 1 } });
    expect(() => extractJson("no json here")).toThrow(/not JSON/);
  });

  it("runs at most n jobs at once", async () => {
    const limit = limiter(2);
    let active = 0;
    let peak = 0;
    const job = () =>
      limit(async () => {
        peak = Math.max(peak, ++active);
        await new Promise((r) => setTimeout(r, 20));
        active--;
      });
    await Promise.all([job(), job(), job(), job(), job()]);
    expect(peak).toBe(2);
  });
});
