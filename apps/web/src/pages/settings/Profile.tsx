import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Upload, Trash2 } from "lucide-react";
import type { MeDTO } from "@ravenote/shared";
import { api, errMsg } from "../../lib/api";
import { useAuth, useMe } from "../../lib/auth";
import { useToast } from "../../lib/toast";
import { Button, Field } from "../../components/ui";
import { Avatar, imageToAvatarDataUrl } from "../../components/Avatar";
import { Section } from "./Section";

const MAX_BYTES = 4 * 1024 * 1024;

export function ProfileSettings() {
  const { t } = useTranslation();
  const me = useMe();
  const { setMe } = useAuth();
  const toast = useToast();
  const [name, setName] = useState(me.user.name);
  const [username, setUsername] = useState(me.user.username);
  const [jobTitle, setJobTitle] = useState(me.user.jobTitle ?? "");
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  async function patch(p: Record<string, unknown>) {
    try {
      setMe(await api.patch<MeDTO>("/api/me", p));
      return true;
    } catch (e) {
      toast(errMsg(e), "error");
      return false;
    }
  }

  async function onFile(f: File | undefined) {
    if (fileRef.current) fileRef.current.value = "";
    if (!f) return;
    if (!/^image\/(png|jpeg|webp)$/.test(f.type)) return toast(t("profile.avatarType"), "error");
    if (f.size > MAX_BYTES) return toast(t("profile.avatarSize"), "error");
    try {
      if (await patch({ avatarUrl: await imageToAvatarDataUrl(f) })) toast(t("common.saved"));
    } catch (e) {
      toast(errMsg(e), "error");
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    if (await patch({ name, username, jobTitle: jobTitle.trim() || null })) toast(t("common.saved"));
    setBusy(false);
  }

  return (
    <Section title={t("settings.tabs.profile")} description={t("profile.description")}>
      <div className="mb-5 flex flex-wrap items-center gap-4">
        <Avatar name={me.user.name || me.user.username} src={me.user.avatarUrl} className="size-16 text-xl" />
        <div className="space-y-1.5">
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" onClick={() => fileRef.current?.click()}>
              <Upload className="size-3.5" /> {t("profile.upload")}
            </Button>
            {me.user.avatarUrl && (
              <Button size="sm" variant="ghost" onClick={() => patch({ avatarUrl: null })}>
                <Trash2 className="size-3.5" /> {t("common.remove")}
              </Button>
            )}
          </div>
          <p className="muted text-xs">{t("profile.avatarHint")}</p>
        </div>
        <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="hidden" onChange={(e) => onFile(e.target.files?.[0])} />
      </div>
      <form onSubmit={save} className="grid gap-4 sm:grid-cols-2">
        <Field label={t("settings.name")}>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t("settings.username")} hint={t("settings.usernameHint")}>
          <input className="input" value={username} onChange={(e) => setUsername(e.target.value)} pattern="[a-zA-Z0-9_.\-]{3,32}" />
        </Field>
        <Field label={t("onboarding.jobTitle")}>
          <input className="input" value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} placeholder={t("onboarding.jobTitlePlaceholder")} />
        </Field>
        <Field label={t("settings.email")}>
          <input className="input" value={me.user.email} disabled />
        </Field>
        <div className="sm:col-span-2">
          <Button type="submit" variant="primary" loading={busy}>
            {t("common.save")}
          </Button>
        </div>
      </form>
    </Section>
  );
}
