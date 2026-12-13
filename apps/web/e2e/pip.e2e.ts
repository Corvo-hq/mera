/**
 * End-to-end: the floating live captions (Document Picture-in-Picture) in Chrome.
 * Scenario: during a live meeting I open the floating panel; it shows the lines as they are heard,
 * names me (voiceprint on file) and shows the voices nobody has been matched to as "未知 N",
 * follows a rename made in the main window, and pausing from the panel pauses the meeting.
 * Chrome's fake microphone feeds the audio; the scripted ASR releases lines as audio time passes.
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

const { startServer, waitFor } = await import("../../server/test/support/harness");

const srv = await startServer("e2e-pip");
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome",
  headless: true,
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"],
});
let failed = false;
try {
  const me = await srv.login("pip@example.com");
  await me.patch("/api/me", { onboarded: true, name: "Yuan" });
  await me.patch("/api/settings/workspace", { asr: "mock", voiceprint: "none", llm: "mock", liveCards: false, postMeetingAnalysis: false });
  const m = (await me.post("/api/meetings", { title: "PiP sync", objective: "PiP sync", captureSource: "mic" })).body.id;

  const ctx = await browser.newContext({ locale: "zh-TW", permissions: ["microphone"] });
  await ctx.addCookies([{ name: "mera_session", value: me.cookie.split("=")[1], url: srv.base }]);
  const p = await ctx.newPage();
  const errors: string[] = [];
  p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${srv.base}/meetings/${m}/live`);

  const pipBtn = p.getByRole("button", { name: "浮動字幕" });
  await pipBtn.waitFor();
  assert.ok(await p.evaluate(() => "documentPictureInPicture" in window), "this Chrome supports Document PiP");
  const [pipPage] = await Promise.all([ctx.waitForEvent("page"), pipBtn.click()]);
  const panel = pipPage.getByTestId("pip-panel");
  await panel.waitFor();
  assert.match(await panel.innerText(), /開始錄音後/, "before recording the panel says where captions will appear");
  assert.ok(await pipPage.evaluate(() => getComputedStyle(document.querySelector('[data-testid="pip-panel"]')!).display === "flex"), "the app's styles are carried into the floating window");

  await p.getByRole("button", { name: "開始收音" }).click();
  const anyway = p.getByRole("button", { name: "仍要開始" });
  if (await anyway.isVisible().catch(() => false)) await anyway.click();
  await p.getByRole("button", { name: "暫停" }).waitFor({ timeout: 15_000 });
  // the scripted ASR releases line 1 (speaker 1) after ~5.5 s of audio, line 2 (speaker 2) after ~10 s
  await pipPage.waitForFunction(() => document.querySelectorAll('[data-testid="pip-line"]').length >= 2, null, { timeout: 30_000 });
  let lines = await pipPage.getByTestId("pip-line").allInnerTexts();
  assert.match(lines[0], /^未知 1\s*大家好/, `first voice is unknown: ${lines[0]}`);
  assert.ok(lines.some((l) => /^未知 2/.test(l)), `second voice is a different unknown: ${lines}`);
  assert.match(await pipPage.getByTestId("pip-speaking").innerText(), /正在說話/, "the header says who is talking");

  // name speaker 1 in the main window → the panel follows
  await p.getByRole("button", { name: "改指派說話者" }).first().click();
  await p.getByRole("dialog").getByRole("textbox").first().fill("陳志明");
  await p.getByRole("dialog").getByRole("button", { name: "儲存" }).click();
  await pipPage.waitForFunction(() => [...document.querySelectorAll('[data-testid="pip-line"]')].some((e) => e.textContent!.startsWith("陳志明")), null, { timeout: 10_000 });
  lines = await pipPage.getByTestId("pip-line").allInnerTexts();
  assert.ok(lines.some((l) => /^未知 2/.test(l)), "the other unknown keeps its number after the rename");

  if (process.env.SHOT_DIR) await pipPage.setViewportSize({ width: 380, height: 260 }), await pipPage.screenshot({ path: join(process.env.SHOT_DIR, "live-pip.png") });
  // pause from the floating panel
  await pipPage.getByRole("button", { name: "暫停" }).click();
  await p.getByRole("button", { name: "繼續" }).waitFor({ timeout: 5_000 });

  // leaving the live page closes the floating window
  await p.goto(`${srv.base}/meetings`);
  await waitFor(async () => (pipPage.isClosed() ? true : null), 5_000, 100);
  assert.deepEqual(errors, []);
  console.log("e2e pip: ok");
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  await browser.close();
  await srv.close();
  rmSync(dist, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
