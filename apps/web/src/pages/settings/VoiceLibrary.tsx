import { useState } from "react";
import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { Check, Fingerprint, Pencil, Trash2, UserRound, X } from "lucide-react";
import { roleAtLeast, type ProvidersResponse, type VoiceLibraryEntryDTO, type WorkspaceSettingsDTO } from "@mera/shared";
import { api, errMsg } from "../../lib/api";
import { useMe } from "../../lib/auth";
import { useAsync } from "../../lib/useAsync";
import { useToast } from "../../lib/toast";
import { fmtDate } from "../../lib/format";
import { Badge, PageLoader, Toggle, Field } from "../../components/ui";
import { Section } from "./Section";

/** Workspace setting: separate speakers again after each meeting, and how long the recording is kept. */
export function AnalysisSettings() {
  const { t } = useTranslation();
  const me = useMe();
  const toast = useToast();
  const isAdmin = roleAtLeast(me.workspace.role, "admin");
  const data = useAsync(() => api.get<ProvidersResponse>("/api/settings/providers"));
  const [s, setS] = useState<WorkspaceSettingsDTO | null>(null);
  const settings = s ?? data.data?.settings ?? null;

  async function patch(p: Partial<WorkspaceSettingsDTO>) {
    if (!settings) return;
    const prev = settings;
    setS({ ...settings, ...p });
    try {
      await api.patch("/api/settings/workspace", p);
    } catch (e) {
      setS(prev);
      toast(errMsg(e), "error");
    }
  }

  return (
    <Section id="analysis" title={t("analysis.title")} description={t("analysis.description")}>
      {!settings ? (
        <PageLoader />
      ) : (
        <div className="space-y-4">
          <Toggle checked={settings.postMeetingAnalysis} disabled={!isAdmin} onChange={(v) => patch({ postMeetingAnalysis: v })} label={t("analysis.toggle")} />
          <Field label={t("analysis.retention")} hint={t("analysis.retentionHint")}>
            <select className="input max-w-xs" disabled={!isAdmin} value={settings.audioRetention} onChange={(e) => patch({ audioRetention: e.target.value as WorkspaceSettingsDTO["audioRetention"] })}>
              {(["delete", "7d", "30d", "keep"] as const).map((k) => (
                <option key={k} value={k}>
                  {t(`analysis.keep.${k}`)}
                </option>
              ))}
            </select>
          </Field>
          {settings.voiceprint !== "builtin" && (
            <p className="text-xs text-amber-dark">
              {t("analysis.needsBuiltin")} <Link className="underline" to="/settings/providers">{t("preflight.fix")}</Link>
            </p>
          )}
          {!isAdmin && <p className="muted text-xs">{t("analysis.adminOnly")}</p>}
        </div>
      )}
    </Section>
  );
}

/** Everyone Mera can recognise by voice: you, and contacts saved from meetings. */
export function VoiceLibrary() {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const lib = useAsync(() => api.get<VoiceLibraryEntryDTO[]>("/api/voice-library"));
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState("");
  const contacts = (lib.data ?? []).filter((e) => e.kind === "contact");

  async function run(fn: () => Promise<unknown>) {
    try {
      await fn();
      await lib.reload();
    } catch (e) {
      toast(errMsg(e), "error");
    }
  }

  return (
    <Section id="library" title={t("library.title")} description={t("library.description")} actions={<Badge>{t("library.count", { n: contacts.length })}</Badge>}>
      {lib.loading ? (
        <PageLoader />
      ) : !contacts.length ? (
        <p className="muted text-sm">{t("library.empty")}</p>
      ) : (
        <ul className="divide-y divide-paper-3 dark:divide-ink-3">
          {contacts.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-3 py-2.5 text-sm" data-testid="library-contact">
              <UserRound className="size-5 opacity-60" />
              <div className="min-w-0 flex-1">
                {editing === c.id ? (
                  <form
                    className="flex items-center gap-1.5"
                    onSubmit={(e) => {
                      e.preventDefault();
                      void run(() => api.patch(`/api/voice-library/contacts/${c.id}`, { name })).then(() => setEditing(null));
                    }}
                  >
                    <input className="input py-1" value={name} onChange={(e) => setName(e.target.value)} autoFocus aria-label={t("speakers.name")} />
                    <button type="submit" className="rounded p-1.5 hover:bg-paper-2 dark:hover:bg-ink-3" aria-label={t("common.save")}>
                      <Check className="size-4" />
                    </button>
                    <button type="button" className="rounded p-1.5 hover:bg-paper-2 dark:hover:bg-ink-3" aria-label={t("common.cancel")} onClick={() => setEditing(null)}>
                      <X className="size-4" />
                    </button>
                  </form>
                ) : (
                  <div className="font-medium">{c.name}</div>
                )}
                <ul className="muted mt-0.5 space-y-0.5 text-xs">
                  {c.voiceprints.map((v) => (
                    <li key={v.id} className="flex items-center gap-1.5">
                      <Fingerprint className="size-3" />
                      {v.meetingId ? (
                        <Link className="hover:underline" to={`/meetings/${v.meetingId}`}>
                          {t("library.fromMeeting", { title: v.meetingTitle || t("meeting.untitled"), date: fmtDate(v.createdAt, i18n.language) })}
                        </Link>
                      ) : (
                        <span>{fmtDate(v.createdAt, i18n.language)}</span>
                      )}
                      <span>· {t("library.seconds", { n: Math.round(v.sampleSeconds) })}</span>
                      {c.voiceprints.length > 1 && (
                        <button
                          className="rounded p-0.5 text-red-600 opacity-60 hover:opacity-100"
                          aria-label={t("library.deleteSample")}
                          title={t("library.deleteSample")}
                          onClick={() => confirm(t("library.deleteSampleConfirm")) && void run(() => api.del(`/api/voice-library/contact-voiceprints/${v.id}`))}
                        >
                          <Trash2 className="size-3" />
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
              <button
                className="rounded p-1.5 opacity-70 hover:bg-paper-2 hover:opacity-100 dark:hover:bg-ink-3"
                title={t("library.rename")}
                aria-label={t("library.rename")}
                onClick={() => {
                  setEditing(c.id);
                  setName(c.name);
                }}
              >
                <Pencil className="size-4" />
              </button>
              <button
                className="rounded p-1.5 text-red-600 opacity-70 hover:bg-paper-2 hover:opacity-100 dark:hover:bg-ink-3"
                title={t("library.delete")}
                aria-label={t("library.delete")}
                onClick={() => confirm(t("library.deleteConfirm", { name: c.name })) && void run(() => api.del(`/api/voice-library/contacts/${c.id}`))}
              >
                <Trash2 className="size-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="muted mt-4 text-xs">{t("library.privacy")}</p>
    </Section>
  );
}
