import "./style.css";
import { GITHUB, MOON, OS_ICON, SUN } from "./icons";
import { type Key, type Lang, pickLang, t } from "./i18n";
import { DEFAULT_DOWNLOAD_BASE, type Os, detectOs, downloadUrl, orderFor } from "./platform";

// The code is private; the public repository holds the installers and their release notes.
const REPO = "https://github.com/Corvo-hq/mera-releases";
const BASE = (import.meta.env.VITE_DOWNLOAD_BASE as string | undefined) || DEFAULT_DOWNLOAD_BASE;
const OS_NAME: Record<Os, string> = { mac: "macOS", windows: "Windows", linux: "Linux" };

const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

const os = detectOs(navigator as Navigator & { userAgentData?: { platform?: string; mobile?: boolean } });
let lang: Lang = pickLang(store.get("lang"), navigator.languages ?? [navigator.language]);

const el = (html: string) => {
  const tpl = document.createElement("template");
  tpl.innerHTML = html.trim();
  return tpl.content.firstElementChild as HTMLElement;
};

function downloadBlock(): HTMLElement {
  const box = el(`<div class="download"></div>`);
  const github = `<a class="button secondary" href="${REPO}" rel="noopener">${GITHUB}<span>${t(lang, "download.github")}</span></a>`;
  if (os) {
    const [, a, b] = orderFor(os);
    box.append(
      el(`<div class="buttons">
        <a class="button primary" href="${downloadUrl(os, BASE)}" data-os="${os}">${OS_ICON[os]}<span>${t(lang, "download.for", { os: OS_NAME[os] })}</span></a>
        ${github}
      </div>`),
      el(`<p class="also"><span>${t(lang, `download.note.${os}` as Key)}</span><span>${t(lang, "download.also", {
        a: `<a href="${downloadUrl(a, BASE)}" data-os="${a}">${OS_NAME[a]}</a>`,
        b: `<a href="${downloadUrl(b, BASE)}" data-os="${b}">${OS_NAME[b]}</a>`,
      })}</span></p>`),
    );
  } else {
    // A phone, a tablet or an unknown system: all three, nothing preferred.
    box.append(
      el(`<p class="also">${t(lang, "download.pick")}</p>`),
      el(`<div class="buttons">${orderFor(null)
        .map((o) => `<a class="button primary" href="${downloadUrl(o, BASE)}" data-os="${o}">${OS_ICON[o]}<span>${OS_NAME[o]}</span></a>`)
        .join("")}${github}</div>`),
    );
  }
  return box;
}

function render() {
  document.documentElement.lang = lang;
  document.title = t(lang, "meta.title");
  document.querySelector('meta[name="description"]')?.setAttribute("content", t(lang, "meta.description"));
  for (const node of document.querySelectorAll<HTMLElement>("[data-i18n]")) node.textContent = t(lang, node.dataset.i18n as Key);
  for (const node of document.querySelectorAll<HTMLElement>("[data-i18n-aria]")) node.setAttribute("aria-label", t(lang, node.dataset.i18nAria as Key));
  for (const node of document.querySelectorAll<HTMLImageElement>("[data-i18n-alt]")) node.alt = t(lang, node.dataset.i18nAlt as Key);
  for (const slot of document.querySelectorAll("[data-download]")) slot.replaceChildren(downloadBlock());
  document.querySelector("[data-github]")!.innerHTML = GITHUB;
  paintThemeButton();
}

function theme(): "light" | "dark" {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}
function paintThemeButton() {
  document.querySelector("[data-theme-toggle]")!.innerHTML = theme() === "dark" ? SUN : MOON;
}

document.querySelector("[data-theme-toggle]")!.addEventListener("click", () => {
  const next = theme() === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  store.set("theme", next);
  paintThemeButton();
});
document.querySelector("[data-lang-toggle]")!.addEventListener("click", () => {
  lang = lang === "en" ? "zh-TW" : "en";
  store.set("lang", lang);
  render();
});
// Follow the system until the visitor picks a theme themselves.
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", (e) => {
  if (store.get("theme")) return;
  document.documentElement.dataset.theme = e.matches ? "dark" : "light";
  paintThemeButton();
});

render();
