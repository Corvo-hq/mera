import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startServer } from "../support/harness";

let srv: Awaited<ReturnType<typeof startServer>>;

beforeAll(async () => {
  srv = await startServer("onboarding");
});
afterAll(async () => {
  await srv.close();
});

describe("first run", () => {
  // the web's onboarding (and the desktop's) send an empty job title as null
  it("saves the profile when the job title is left empty, and clears one that was set", async () => {
    const me = await srv.login("new@example.com");
    const first = await me.patch("/api/me", { name: "New Person", jobTitle: null, referralSource: null });
    expect(first.status).toBe(200);
    expect(first.body.user.name).toBe("New Person");
    expect(first.body.user.jobTitle).toBe("");

    await me.patch("/api/me", { jobTitle: "PM" });
    const cleared = await me.patch("/api/me", { jobTitle: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.user.jobTitle).toBe("");

    const done = await me.patch("/api/me", { onboarded: true });
    expect(done.body.user.onboarded).toBe(true);
  });
});
