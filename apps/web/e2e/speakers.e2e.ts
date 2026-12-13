/**
 * End-to-end: the real server (own temp DB) serving a fresh web build, driven in Chrome.
 * Scenario: I (voiceprint on file) meet B and C (no voiceprints). After the meeting the report's
 * "Who spoke" panel lists me plus two unknown speakers with clips; I save one of them to the
 * library with consent; the library page then lists them. Mock ASR/embedder, so no GPU is used.
 *
 *   npm run test:e2e -w @mera/web          (CHROME_PATH overrides /usr/bin/google-chrome)
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const web = resolve(import.meta.dirname, "..");
const dist = mkdtempSync(join(tmpdir(), "mera-e2e-dist-"));
execFileSync("npx", ["vite", "build", "--outDir", dist, "--emptyOutDir", "--logLevel", "error"], { cwd: web, stdio: "inherit" });
process.env.MERA_WEB_DIST = dist;

const { startServer } = await import("../../server/test/support/harness");
const { b64, concat, silence, speak, VOICES } = await import("../../server/test/support/voices");
const { MOCK_SCRIPT } = await import("../../server/src/asr/mock");

const srv = await startServer("e2e");
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", headless: true });
let failed = false;
try {
  const me = await srv.login("e2e@example.com");
  await me.patch("/api/me", { onboarded: true, name: "Yuan" });
  await me.patch("/api/settings/workspace", { asr: "mock", voiceprint: "mock", llm: "mock", postMeetingAnalysis: true, audioRetention: "7d", speakerThreshold: 0.9 });
  await me.post("/api/voiceprints/enroll", { consent: true, samples: [b64(speak(VOICES.A, 4000, 1)), b64(speak(VOICES.A, 4000, 2))] });
  const m = (await me.post("/api/meetings", { title: "E2E sync", objective: "E2E sync" })).body.id;
  const voiceOf: Record<string, keyof typeof VOICES> = { "1": "A", "2": "B", "3": "C" };
  const parts = [silence(300)];
  MOCK_SCRIPT.forEach((l, i) => parts.push(speak(VOICES[voiceOf[l.speaker]], l.ms, i + 7), silence(400)));
  const run = await me.runMeeting(m, concat([...parts, silence(1500)]));
  assert.equal(run.fatal, null);

  const ctx = await browser.newContext({ locale: "zh-TW" });
  await ctx.addCookies([{ name: "mera_session", value: me.cookie.split("=")[1], url: srv.base }]);
  const p = await ctx.newPage();
  const errors: string[] = [];
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${srv.base}/meetings/${m}`);
  // the report's tab bar never scrolls vertically (a stray up/down scrollbar); narrow screens scroll it sideways
  const tabsScroll = () => p.getByRole("tablist").first().evaluate((el) => ({ v: el.scrollHeight - el.clientHeight, h: el.scrollWidth - el.clientWidth, bar: el.offsetHeight - el.clientHeight }));
  await p.getByRole("tablist").first().waitFor();
  const wide = await tabsScroll();
  if (process.env.E2E_SHOTS) await p.getByRole("tablist").first().screenshot({ path: join(process.env.E2E_SHOTS, "report-tabs.png") });
  assert.equal(wide.v, 0, `tab bar scrolls vertically by ${wide.v}px`);
  assert.equal(wide.bar, 0, "tab bar shows no scrollbar");
  await p.setViewportSize({ width: 360, height: 800 });
  const narrow = await tabsScroll();
  assert.equal(narrow.v, 0, `narrow tab bar scrolls vertically by ${narrow.v}px`);
  assert.ok(narrow.h > 0, "narrow tab bar scrolls sideways");
  assert.equal(narrow.bar, 0, "narrow tab bar hides its scrollbar");
  if (process.env.E2E_SHOTS) await p.screenshot({ path: join(process.env.E2E_SHOTS, "report-tabs-narrow.png") });
  await p.setViewportSize({ width: 1280, height: 720 });
  await p.getByText("發言分析", { exact: true }).first().click();
  const cards = p.getByTestId("speaker-card");
  await cards.first().waitFor({ timeout: 20_000 });
  await p.waitForFunction(() => document.querySelectorAll('[data-testid="speaker-card"]').length === 3, null, { timeout: 20_000 });
  const texts = await cards.allInnerTexts();
  assert.ok(texts.some((t) => t.includes("Yuan") && t.includes("我")), "I am named by my voiceprint");
  assert.equal(texts.filter((t) => t.includes("未知")).length, 2, "B and C are listed as unknown");
  assert.ok((await cards.first().getByRole("button", { name: /試聽片段/ }).count()) > 0, "clips to listen to");

  const unknown = cards.filter({ hasText: "未知 2" });
  await unknown.getByRole("button", { name: "存入聲紋庫" }).click();
  await p.getByRole("textbox").last().fill("Bob");
  const saveBtn = p.getByRole("dialog").getByRole("button", { name: "儲存" });
  assert.ok(await saveBtn.isDisabled(), "saving someone else's voice needs consent");
  await p.getByRole("checkbox").check();
  await saveBtn.click();
  await cards.filter({ hasText: "Bob" }).waitFor();

  await p.goto(`${srv.base}/settings/recognition#library`);
  await p.getByTestId("library-contact").filter({ hasText: "Bob" }).waitFor();
  assert.deepEqual(errors, []);
  console.log("e2e speakers: ok");
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await browser.close();
  await srv.close();
  rmSync(dist, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
