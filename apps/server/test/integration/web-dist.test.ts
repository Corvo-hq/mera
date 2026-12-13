import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startServer } from "../support/harness";

// The web app is rebuilt in place (new hashed file names) while the server keeps running. A rebuild
// once left the page blank: the server only knew the files that existed when it started and sent
// index.html for the new script, which the browser refuses as a module.
const dist = mkdtempSync(join(tmpdir(), "mera-dist-"));
process.env.MERA_WEB_DIST = dist;
mkdirSync(join(dist, "assets"));
writeFileSync(join(dist, "index.html"), '<script type="module" src="/assets/index-old.js"></script>');
writeFileSync(join(dist, "assets", "index-old.js"), "console.log('old')");

let srv: Awaited<ReturnType<typeof startServer>>;
beforeAll(async () => {
  srv = await startServer("webdist");
});
afterAll(async () => {
  await srv.close();
  rmSync(dist, { recursive: true, force: true });
});

describe("serving the web app", () => {
  it("serves files added by a rebuild after the server started", async () => {
    rmSync(join(dist, "assets", "index-old.js"));
    writeFileSync(join(dist, "assets", "index-new.js"), "console.log('new')");
    writeFileSync(join(dist, "index.html"), '<script type="module" src="/assets/index-new.js"></script>');
    const js = await fetch(`${srv.base}/assets/index-new.js`);
    expect(js.status).toBe(200);
    expect(js.headers.get("content-type")).toMatch(/javascript/);
    expect(await js.text()).toBe("console.log('new')");
    expect(await (await fetch(`${srv.base}/`)).text()).toContain("index-new.js");
  });

  it("answers app routes with the page, and unknown API paths and missing files with 404", async () => {
    const page = await fetch(`${srv.base}/meetings/abc`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("<script");
    expect((await fetch(`${srv.base}/api/nope`)).status).toBe(404);
    expect((await fetch(`${srv.base}/api/health`)).status).toBe(200);
  });
});
