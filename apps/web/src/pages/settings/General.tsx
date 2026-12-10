import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Locale, MeDTO, ThemePref } from "@ravenote/shared";
import { api, errMsg } from "../../lib/api";
import { useAuth, useMe } from "../../lib/auth";
import { useToast } from "../../lib/toast";
import { Button, Field } from "../../components/ui";
import { Section } from "./Section";

const TIMEZONES = ["Asia/Taipei", "Asia/Tokyo", "Asia/Singapore", "Asia/Hong_Kong", "UTC", "Europe/London", "Europe/Berlin", "America/New_York", "America/Los_Angeles"];

export function GeneralSettings() {
  const { t } = useTranslation();
  const me = useMe();
  const { setMe } = useAuth();
  const toast = useToast();
  const [name, setName] = useState(me.user.name);
  const [username, setUsername] = useState(me.user.username);
  const [timezone, setTimezone] = useState(me.user.timezone);
  const [busy, setBusy] = useState(false);
  const tzs = TIMEZONES.includes(timezone) ? TIMEZONES : [timezone, ...TIMEZONES];

  async function patch(p: Partial<{ name: string; username: string; locale: Locale; theme: ThemePref; timezone: string }>) {
    try {
      setMe(await api.patch<MeDTO>("/api/me", p));
      return true;
    } catch (e) {
      toast(errMsg(e), "error");
      return false;
    }
  }

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    if (await patch({ name, username, timezone })) toast(t("common.saved"));
    setBusy(false);
  }

  return (
    <>
      <Section title={t("settings.profile")}>
        <form onSubmit={saveProfile} className="grid gap-4 sm:grid-cols-2">
          <Field label={t("settings.name")}>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label={t("settings.username")} hint={t("settings.usernameHint")}>
            <input className="input" value={username} onChange={(e) => setUsername(e.target.value)} pattern="[a-zA-Z0-9_.\-]{3,32}" />
          </Field>
          <Field label={t("settings.email")}>
            <input className="input" value={me.user.email} disabled />
          </Field>
          <Field label={t("settings.timezone")}>
            <select className="input" value={timezone} onChange={(e) => setTimezone(e.target.value)}>
              {tzs.map((z) => (
                <option key={z}>{z}</option>
              ))}
            </select>
          </Field>
          <div className="sm:col-span-2">
            <Button type="submit" variant="primary" loading={busy}>
              {t("common.save")}
            </Button>
          </div>
        </form>
      </Section>
      <Section title={t("settings.appearance")}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("settings.language")}>
            <select className="input" value={me.user.locale} onChange={(e) => patch({ locale: e.target.value as Locale })}>
              <option value="zh-TW">繁體中文</option>
              <option value="en">English</option>
            </select>
          </Field>
          <Field label={t("settings.theme")}>
            <select className="input" value={me.user.theme} onChange={(e) => patch({ theme: e.target.value as ThemePref })}>
              {(["light", "system", "dark"] as ThemePref[]).map((th) => (
                <option key={th} value={th}>
                  {t(`theme.${th}`)}
                </option>
              ))}
            </select>
          </Field>
        </div>
      </Section>
    </>
  );
}
