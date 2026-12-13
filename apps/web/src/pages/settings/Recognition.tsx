import { useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { Fingerprint, Mic, Trash2, Plus } from "lucide-react";
import type { MeDTO, VoiceprintDTO } from "@mera/shared";
import { api, errMsg } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { useAsync } from "../../lib/useAsync";
import { useToast } from "../../lib/toast";
import { Badge, Button, PageLoader } from "../../components/ui";
import { LANGUAGE_NAMES } from "../../components/VoiceprintFlow";
import { fmtDate } from "../../lib/format";
import { Section } from "./Section";
import { VocabularySettings } from "./Vocabulary";
import { AnalysisSettings, VoiceLibrary } from "./VoiceLibrary";

export function RecognitionSettings() {
  const { t, i18n } = useTranslation();
  const ui = i18n.language === "en" ? "en" : "zh-TW";
  const nav = useNavigate();
  const { setMe } = useAuth();
  const toast = useToast();
  const vp = useAsync(() => api.get<{ voiceprints: VoiceprintDTO[]; max: number }>("/api/voiceprints"));
  const list = vp.data?.voiceprints ?? [];
  const back = encodeURIComponent("/settings/recognition");

  async function remove(v: VoiceprintDTO) {
    if (!confirm(t("voiceprint.confirmDelete"))) return;
    try {
      await api.del(`/api/voiceprints/${v.id}`);
      await vp.reload();
      setMe(await api.get<MeDTO>("/api/me"));
      toast(t("voiceprint.deleted"));
    } catch (e) {
      toast(errMsg(e), "error");
    }
  }

  return (
    <>
      <Section
        title={t("recognition.voiceprints")}
        description={t("voiceprint.description")}
        actions={
          <div className="flex items-center gap-2">
            <Badge tone={list.length ? "green" : "neutral"}>{t("recognition.enrolledCount", { n: list.length })}</Badge>
            <Button size="sm" variant="secondary" disabled={list.length >= (vp.data?.max ?? 5)} onClick={() => nav(`/voiceprint?returnTo=${back}`)} aria-label={t("recognition.add")}>
              <Plus className="size-3.5" /> {t("recognition.add")}
            </Button>
          </div>
        }
      >
        {vp.loading ? (
          <PageLoader />
        ) : !list.length ? (
          <div className="space-y-3">
            <p className="text-sm">{t("voiceprint.none")}</p>
            <Button variant="accent" onClick={() => nav(`/voiceprint?returnTo=${back}`)}>
              <Fingerprint className="size-4" /> {t("voiceprint.enroll")}
            </Button>
          </div>
        ) : (
          <ul className="divide-y divide-paper-3 dark:divide-ink-3">
            {list.map((v) => (
              <li key={v.id} className="flex flex-wrap items-center gap-3 py-2.5 text-sm">
                <Fingerprint className="size-5 text-emerald-600" />
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{LANGUAGE_NAMES[v.language]?.[ui] ?? v.language}</div>
                  <div className="muted text-xs">{t("recognition.enrolledOn", { date: fmtDate(v.createdAt, i18n.language), seconds: v.sampleSeconds.toFixed(0) })}</div>
                </div>
                {v.hasPyannote && <Badge tone="green">pyannoteAI</Badge>}
                <button className="rounded p-1.5 opacity-70 hover:bg-paper-2 hover:opacity-100 dark:hover:bg-ink-3" title={t("voiceprint.reenroll")} aria-label={t("voiceprint.reenroll")} onClick={() => nav(`/voiceprint?returnTo=${back}&language=${v.language}&replace=${v.id}`)}>
                  <Mic className="size-4" />
                </button>
                <button className="rounded p-1.5 text-red-600 opacity-70 hover:bg-paper-2 hover:opacity-100 dark:hover:bg-ink-3" title={t("voiceprint.delete")} aria-label={t("voiceprint.delete")} onClick={() => remove(v)}>
                  <Trash2 className="size-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="muted mt-4 text-xs">{t("voiceprint.privacy")}</p>
      </Section>
      <VoiceLibrary />
      <AnalysisSettings />
      <VocabularySettings />
    </>
  );
}
