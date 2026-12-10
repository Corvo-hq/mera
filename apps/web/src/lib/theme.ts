import type { ThemePref } from "@ravenote/shared";

const KEY = "corvo.theme";
let mql: MediaQueryList | null = null;

export function getStoredTheme(): ThemePref {
  const v = localStorage.getItem(KEY);
  return v === "light" || v === "dark" || v === "system" ? v : "system";
}

export function applyTheme(pref: ThemePref) {
  localStorage.setItem(KEY, pref);
  const apply = () => {
    const dark = pref === "dark" || (pref === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.classList.toggle("dark", dark);
  };
  apply();
  if (!mql) {
    mql = window.matchMedia("(prefers-color-scheme: dark)");
    mql.addEventListener("change", () => {
      if (getStoredTheme() === "system") applyTheme("system");
    });
  }
}
