import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Fingerprint, Trash2, RotateCcw } from "lucide-react";
import type { MeDTO, VoiceprintDTO } from "@ravenote/shared";
import { api, errMsg } from "../../lib/api";
import { useAuth, useMe } from "../../lib/auth";
import { useAsync } from "../../lib/useAsync";
import { useToast } from "../../lib/toast";
import { Badge, Button, PageLoader } from "../../components/ui";
import { VoiceprintEnroll } from "../../components/VoiceprintEnroll";
import { fmtDate } from "../../lib/format";
import { Section } from "./Section";

export function VoiceprintSettings() {
  const { t, i18n } = useTranslation();
  const me = useMe();
  const { setMe } = useAuth();
  const toast = useToast();
  const vp = useAsync(() => api.get<{ voiceprint: VoiceprintDTO | null }>("/api/voiceprints"));
  const [enrolling, setEnrolling] = useState(false);

  async function refreshMe() {
    setMe(await api.get<MeDTO>("/api/me"));
  }

  async function remove() {
    if (!confirm(t("voiceprint.confirmDelete"))) return;
    try {
      await api.del("/api/voiceprints");
      await vp.reload();
      await refreshMe();
      toast(t("voiceprint.deleted"));
    } catch (e) {
      toast(errMsg(e), "error");
    }
  }

  return (
    <Section title={t("settings.tabs.voiceprint")} description={t("voiceprint.description")}>
      {vp.loading ? (
        <PageLoader />
      ) : enrolling ? (
        <VoiceprintEnroll
          locale={me.user.locale}
          onDone={async () => {
            setEnrolling(false);
            await vp.reload();
            await refreshMe();
            toast(t("voiceprint.saved"));
          }}
        />
      ) : vp.data?.voiceprint ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <Fingerprint className="size-6 text-emerald-600" />
            <div className="flex-1">
              <div className="font-medium">{t("voiceprint.enrolled")}</div>
              <div className="muted text-xs">
                {t("voiceprint.meta", { date: fmtDate(vp.data.voiceprint.createdAt, i18n.language), seconds: vp.data.voiceprint.sampleSeconds.toFixed(0), dims: vp.data.voiceprint.dims })}
              </div>
            </div>
            <Badge tone="blue">{vp.data.voiceprint.provider}</Badge>
            {vp.data.voiceprint.hasPyannote && <Badge tone="green">pyannoteAI</Badge>}
          </div>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => setEnrolling(true)}>
              <RotateCcw className="size-4" /> {t("voiceprint.reenroll")}
            </Button>
            <Button variant="ghost" className="text-red-600" onClick={remove}>
              <Trash2 className="size-4" /> {t("voiceprint.delete")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-sm">{t("voiceprint.none")}</p>
          <Button variant="accent" onClick={() => setEnrolling(true)}>
            <Fingerprint className="size-4" /> {t("voiceprint.enroll")}
          </Button>
        </div>
      )}
      <p className="muted mt-4 text-xs">{t("voiceprint.privacy")}</p>
    </Section>
  );
}
