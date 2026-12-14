// Which desktop build to offer first. Only the three we ship count; phones, tablets and ChromeOS get
// no guess (the page then shows all three side by side).

export type Os = "mac" | "windows" | "linux";

export const OSES: readonly Os[] = ["mac", "windows", "linux"];

/** The parts of `navigator` we read; a plain object in tests. */
export interface NavigatorLike {
  userAgentData?: { platform?: string; mobile?: boolean } | null;
  userAgent?: string;
  maxTouchPoints?: number;
}

export function detectOs(nav: NavigatorLike): Os | null {
  const hints = nav.userAgentData;
  if (hints && hints.platform) {
    if (hints.mobile) return null;
    switch (hints.platform) {
      case "macOS": return "mac";
      case "Windows": return "windows";
      case "Linux": return "linux";
      default: return null; // "Android", "Chrome OS", "iOS", "Unknown"
    }
  }
  const ua = nav.userAgent ?? "";
  // Android and ChromeOS say "Linux" too, so they go first.
  if (/Android|iPhone|iPad|iPod|CrOS|Mobile/i.test(ua)) return null;
  if (/Windows NT|Win64|Win32/.test(ua)) return "windows";
  // iPadOS asks for desktop sites as "Macintosh"; only a touch screen gives it away.
  if (/Macintosh|Mac OS X/.test(ua)) return (nav.maxTouchPoints ?? 0) > 1 ? null : "mac";
  if (/Linux|X11/.test(ua)) return "linux";
  return null;
}

/** File names the release workflow uploads (.github/workflows/desktop-release.yml). Keep them in step. */
export const ASSETS: Record<Os, string> = {
  mac: "mera-desktop-macos-universal.zip",
  windows: "mera-desktop-windows-x86_64.zip",
  linux: "mera-desktop-linux-x86_64.tar.gz",
};

export const DEFAULT_DOWNLOAD_BASE = "https://github.com/Corvo-hq/mera-releases/releases/latest/download";

export function downloadUrl(os: Os, base: string = DEFAULT_DOWNLOAD_BASE): string {
  return `${base.replace(/\/+$/, "")}/${ASSETS[os]}`;
}

/** The detected one first, then the rest in the usual order. */
export function orderFor(os: Os | null): Os[] {
  return os ? [os, ...OSES.filter((o) => o !== os)] : [...OSES];
}
