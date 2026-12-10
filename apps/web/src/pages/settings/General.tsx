import { useTranslation } from "react-i18next";
import type { AiLanguagePref, Locale, MeDTO, ThemePref, UserPrefs } from "@ravenote/shared";
import { api, errMsg } from "../../lib/api";
import { useAuth, useMe } from "../../lib/auth";
import { useToast } from "../../lib/toast";
import { Field } from "../../components/ui";
import { Section } from "./Section";

const TIMEZONES = ["Asia/Taipei", "Asia/Tokyo", "Asia/Singapore", "Asia/Hong_Kong", "UTC", "Europe/London", "Europe/Berlin", "America/New_York", "America/Los_Angeles"];
export const browserTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

export function usePatchMe() {
  const { setMe } = useAuth();
  const toast = useToast();
  const { t } = useTranslation();
  return async (p: Record<string, unknown>, quiet = false) => {
    try {
      setMe(await api.patch<MeDTO>("/api/me", p));
      if (!quiet) toast(t("common.saved"));
      return true;
    } catch (e) {
      toast(errMsg(e), "error");
      return false;
    }
  };
}

export function GeneralSettings() {
  const { t } = useTranslation();
  const me = useMe();
  const patch = usePatchMe();
  const prefs = me.user.prefs;
  const setPref = (p: Partial<UserPrefs>) => patch({ prefs: p });
  const auto = browserTimezone();
  const tz = me.user.timezone;
  const isAuto = tz === "auto";
  const tzs = Array.from(new Set([...(isAuto ? [] : [tz]), auto, ...TIMEZONES]));

  return (
    <Section title={t("settings.tabs.general")} description={t("general.description")}>
      <div className="grid gap-5 sm:grid-cols-2">
        <Field label={t("settings.theme")}>
          <select className="input" value={me.user.theme} onChange={(e) => patch({ theme: e.target.value as ThemePref }, true)}>
            {(["light", "system", "dark"] as ThemePref[]).map((th) => (
              <option key={th} value={th}>
                {t(`theme.${th}`)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t("settings.language")}>
          <select className="input" value={me.user.locale} onChange={(e) => patch({ locale: e.target.value as Locale }, true)}>
            <option value="zh-TW">繁體中文</option>
            <option value="en">English</option>
          </select>
        </Field>
        <Field label={t("general.aiLanguage")} hint={t("general.aiLanguageHint")}>
          <select className="input" value={prefs.aiLanguage} onChange={(e) => setPref({ aiLanguage: e.target.value as AiLanguagePref })}>
            <option value="auto">{t("general.aiAuto")}</option>
            <option value="zh-TW">繁體中文</option>
            <option value="en">English</option>
          </select>
        </Field>
        <Field label={t("general.translateDefault")} hint={t("general.translateDefaultHint")}>
          <select className="input" value={prefs.defaultTranslateTo ?? ""} onChange={(e) => setPref({ defaultTranslateTo: (e.target.value || null) as Locale | null })}>
            <option value="">{t("newMeeting.translateOff")}</option>
            <option value="zh-TW">繁體中文</option>
            <option value="en">English</option>
          </select>
        </Field>
        <Field label={t("settings.timezone")}>
          <select className="input" value={isAuto ? "auto" : tz} onChange={(e) => patch({ timezone: e.target.value })}>
            <option value="auto">{t("general.tzAuto", { zone: auto })}</option>
            {tzs.map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>
        </Field>
      </div>
    </Section>
  );
}
