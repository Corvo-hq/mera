import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import type { Locale, MeDTO } from "@ravenote/shared";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { FlowShell } from "../components/FlowShell";
import { FLOW_STEPS, VoiceprintFlow, type FlowStep } from "../components/VoiceprintFlow";

/** Standalone voiceprint recording: /voiceprint?returnTo=/settings/recognition[&language=en][&replace=vp_…] */
export function VoiceprintPage() {
  const { t } = useTranslation();
  const nav = useNavigate();
  const { setMe } = useAuth();
  const [params] = useSearchParams();
  const raw = params.get("returnTo") ?? "/settings/recognition";
  const returnTo = raw.startsWith("/") && !raw.startsWith("//") ? raw : "/settings/recognition";
  const lang = params.get("language");
  const [step, setStep] = useState<FlowStep>("language");
  const labels = [t("vpflow.stepLanguage"), t("vpflow.passageN", { n: 1 }), t("vpflow.passageN", { n: 2 }), t("vpflow.passageN", { n: 3 }), t("vpflow.stepBuild")];
  const current = step === "done" ? labels.length : FLOW_STEPS.indexOf(step);
  return (
    <FlowShell labels={labels} current={current} onExit={() => nav(returnTo)}>
      <VoiceprintFlow
        step={step}
        setStep={setStep}
        initialLanguage={lang === "en" || lang === "zh-TW" ? (lang as Locale) : null}
        replaceId={params.get("replace")}
        onBack={() => nav(returnTo)}
        onFinished={async () => {
          setMe(await api.get<MeDTO>("/api/me"));
          nav(returnTo);
        }}
      />
    </FlowShell>
  );
}
