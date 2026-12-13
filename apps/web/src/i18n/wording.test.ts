import { describe, expect, it } from "vitest";
import en from "./en.json";
import zhTW from "./zh-TW.json";

type Tree = { [k: string]: string | Tree };
const leaves = (node: Tree, prefix = ""): [string, string][] =>
  Object.entries(node).flatMap(([k, v]) => (typeof v === "string" ? [[`${prefix}${k}`, v] as [string, string]] : leaves(v, `${prefix}${k}.`)));

/**
 * The people you add to your meetings are your "team" (團隊), not "friends" (the owner's call,
 * 2026-12-14). The workspace's own members and roles are "Workspace & roles", so the two never share a name.
 */
describe("the Team wording", () => {
  it("says team, never friend, on the screen", () => {
    // the one exception: how someone heard of Mera ("A friend or colleague")
    const said = [...leaves(en as Tree), ...leaves(zhTW as Tree)].filter(([k]) => k !== "onboarding.referral_colleague");
    expect(said.filter(([, v]) => /好友|\bfriends?\b|unfriend/i.test(v))).toEqual([]);
    expect((zhTW as any).nav.friends).toBe("團隊");
    expect((en as any).nav.friends).toBe("Team");
  });

  it("does not call the workspace settings tab the same as the Team page", () => {
    expect((zhTW as any).settings.tabs.team).toBe("工作區與權限");
    expect((zhTW as any).settings.tabs.team).not.toBe((zhTW as any).nav.friends);
    expect((en as any).settings.tabs.team).not.toBe((en as any).nav.friends);
  });
});
