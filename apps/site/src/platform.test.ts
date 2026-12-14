import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { ASSETS, detectOs, downloadUrl, orderFor } from "./platform";

// Real user-agent strings, as browsers sent them in 2026.
const UA = {
  chromeWin: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
  firefoxWin: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:146.0) Gecko/20100101 Firefox/146.0",
  safariMac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Safari/605.1.15",
  firefoxMac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 15.7; rv:146.0) Gecko/20100101 Firefox/146.0",
  firefoxLinux: "Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0",
  firefoxUbuntu: "Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0",
  chromeAndroid: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36",
  androidTablet: "Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Mobile/15E148 Safari/604.1",
  chromebook: "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
};

describe("detectOs from the user agent (Firefox, Safari)", () => {
  it("picks the desktop it runs on", () => {
    expect(detectOs({ userAgent: UA.chromeWin })).toBe("windows");
    expect(detectOs({ userAgent: UA.firefoxWin })).toBe("windows");
    expect(detectOs({ userAgent: UA.safariMac, maxTouchPoints: 0 })).toBe("mac");
    expect(detectOs({ userAgent: UA.firefoxMac })).toBe("mac");
    expect(detectOs({ userAgent: UA.firefoxLinux })).toBe("linux");
    expect(detectOs({ userAgent: UA.firefoxUbuntu })).toBe("linux");
  });

  it("does not offer a Linux build to Android, though its user agent says Linux", () => {
    expect(detectOs({ userAgent: UA.chromeAndroid })).toBeNull();
    expect(detectOs({ userAgent: UA.androidTablet })).toBeNull();
  });

  it("does not offer the Mac build to an iPad asking for the desktop site", () => {
    expect(detectOs({ userAgent: UA.safariMac, maxTouchPoints: 5 })).toBeNull();
    expect(detectOs({ userAgent: UA.iphone, maxTouchPoints: 5 })).toBeNull();
  });

  it("does not offer a Linux build to a Chromebook", () => {
    expect(detectOs({ userAgent: UA.chromebook })).toBeNull();
  });

  it("makes no guess from nothing", () => {
    expect(detectOs({})).toBeNull();
    expect(detectOs({ userAgent: "curl/8.11.0" })).toBeNull();
  });
});

describe("detectOs from client hints (Chrome, Edge)", () => {
  it("trusts the hint over the user agent, which Chrome freezes", () => {
    // Chrome on macOS 26 still sends the frozen "Mac OS X 10_15_7"; on Windows 11 "Windows NT 10.0".
    expect(detectOs({ userAgentData: { platform: "Windows", mobile: false }, userAgent: UA.safariMac })).toBe("windows");
    expect(detectOs({ userAgentData: { platform: "macOS", mobile: false }, userAgent: UA.chromeWin })).toBe("mac");
    expect(detectOs({ userAgentData: { platform: "Linux", mobile: false }, userAgent: UA.chromeWin })).toBe("linux");
  });

  it("offers nothing to phones, Android and ChromeOS", () => {
    expect(detectOs({ userAgentData: { platform: "Android", mobile: true }, userAgent: UA.chromeAndroid })).toBeNull();
    expect(detectOs({ userAgentData: { platform: "Android", mobile: false }, userAgent: UA.androidTablet })).toBeNull();
    expect(detectOs({ userAgentData: { platform: "Chrome OS", mobile: false }, userAgent: UA.chromebook })).toBeNull();
  });

  it("falls back to the user agent when the hint is empty", () => {
    expect(detectOs({ userAgentData: { platform: "", mobile: false }, userAgent: UA.firefoxLinux })).toBe("linux");
  });
});

describe("download links", () => {
  it("point at the latest release's file for each system", () => {
    expect(downloadUrl("linux")).toBe("https://github.com/Corvo-hq/mera-releases/releases/latest/download/mera-desktop-linux-x86_64.tar.gz");
    expect(downloadUrl("mac", "https://dl.example.com/mera/")).toBe("https://dl.example.com/mera/mera-desktop-macos-universal.zip");
  });

  it("use the same file names the release workflow uploads", () => {
    const workflow = readFileSync(new URL("../../../.github/workflows/desktop-release.yml", import.meta.url), "utf8");
    for (const name of Object.values(ASSETS)) expect(workflow).toContain(name);
  });

  it("put the detected system first and keep the others", () => {
    expect(orderFor("linux")).toEqual(["linux", "mac", "windows"]);
    expect(orderFor(null)).toEqual(["mac", "windows", "linux"]);
  });
});
