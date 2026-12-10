import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import type { Locale } from "@ravenote/shared";
import en from "./en.json";
import zhTW from "./zh-TW.json";

const KEY = "corvo.locale";

export function detectLocale(): Locale {
  const stored = localStorage.getItem(KEY);
  if (stored === "en" || stored === "zh-TW") return stored;
  return navigator.language.toLowerCase().startsWith("zh") ? "zh-TW" : "en";
}

export function setLocale(l: Locale) {
  localStorage.setItem(KEY, l);
  void i18n.changeLanguage(l);
  document.documentElement.lang = l;
}

void i18n.use(initReactI18next).init({
  resources: { en: { translation: en }, "zh-TW": { translation: zhTW } },
  lng: detectLocale(),
  fallbackLng: "en",
  interpolation: { escapeValue: false },
});
document.documentElement.lang = i18n.language;

export default i18n;
