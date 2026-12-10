import { useState } from "react";
import { useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { ArrowRight, Languages, Sun, Moon, Monitor } from "lucide-react";
import { REFERRAL_SOURCES, type Locale, type MeDTO, type ReferralSource, type ThemePref } from "@ravenote/shared";
import { api, errMsg } from "../lib/api";
import { useAuth, useMe } from "../lib/auth";
import { Button, ErrorBox, Field } from "../components/ui";
import { FlowShell } from "../components/FlowShell";
import { FLOW_STEPS, VoiceprintFlow, type FlowStep } from "../components/VoiceprintFlow";
import { cx } from "../lib/format";

type Step = "profile" | FlowStep;

/** First run: profile → voiceprint language & consent → three passages → build. Everything can be changed later in Settings. */
export function OnboardingPage() {
  const { t } = useTranslation();
  const me = useMe();
  const { setMe } = useAuth();
  const nav = useNavigate();
  const [step, setStep] = useState<Step>("profile");
  const [name, setName] = useState(me.user.name);
  const [jobTitle, setJobTitle] = useState(me.user.jobTitle ?? "");
  const [referral, setReferral] = useState<ReferralSource | "">("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function patchMe(p: Record<string, unknown>) {
    const m = await api.patch<MeDTO>("/api/me", p);
    setMe(m);
    return m;
  }

  async function saveProfile() {
    setBusy(true);
    setError(null);
    try {
      await patchMe({ name: name.trim(), jobTitle: jobTitle.trim() || null, referralSource: referral || null });
      setStep("language");
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    try {
      await patchMe({ onboarded: true });
      nav("/", { replace: true });
    } catch (e) {
      setError(errMsg(e));
    }
  }

  const labels = [t("onboarding.stepProfile"), t("vpflow.stepLanguage"), t("vpflow.passageN", { n: 1 }), t("vpflow.passageN", { n: 2 }), t("vpflow.passageN", { n: 3 }), t("vpflow.stepBuild")];
  const current = step === "profile" ? 0 : step === "done" ? labels.length : FLOW_STEPS.indexOf(step) + 1;

  const right = (
    <div className="flex items-center gap-1">
      {(["light", "system", "dark"] as ThemePref[]).map((th) => (
        <button key={th} title={t(`theme.${th}`)} aria-label={t(`theme.${th}`)} onClick={() => patchMe({ theme: th })} className={cx("rounded-md p-1.5", me.user.theme === th ? "bg-paper-3 dark:bg-ink-3" : "opacity-50 hover:opacity-100")}>
          {th === "light" ? <Sun className="size-4" /> : th === "dark" ? <Moon className="size-4" /> : <Monitor className="size-4" />}
        </button>
      ))}
      <button className="ml-1 flex items-center gap-1 rounded-md px-2 py-1 text-xs opacity-70 hover:opacity-100" onClick={() => patchMe({ locale: (me.user.locale === "en" ? "zh-TW" : "en") as Locale })}>
        <Languages className="size-4" /> {me.user.locale === "en" ? "繁體中文" : "English"}
      </button>
    </div>
  );

  return (
    <FlowShell labels={labels} current={current} right={right}>
      {step === "profile" ? (
        <section className="mx-auto w-full max-w-md space-y-5">
          <div className="space-y-1 text-center">
            <h1 className="text-2xl font-semibold tracking-tight">{t("onboarding.profileTitle")}</h1>
            <p className="muted text-sm">{t("onboarding.changeLater")}</p>
          </div>
          <Field label={t("onboarding.fullName")}>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          </Field>
          <Field label={t("onboarding.jobTitle")}>
            <input className="input" value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} placeholder={t("onboarding.jobTitlePlaceholder")} />
          </Field>
          <Field label={t("onboarding.referral")}>
            <select className="input" value={referral} onChange={(e) => setReferral(e.target.value as ReferralSource | "")}>
              <option value="">{t("onboarding.referralPick")}</option>
              {REFERRAL_SOURCES.map((r) => (
                <option key={r} value={r}>
                  {t(`onboarding.referral_${r}`)}
                </option>
              ))}
            </select>
          </Field>
          {error && <ErrorBox message={error} />}
          <div className="flex justify-end">
            <Button variant="primary" onClick={saveProfile} loading={busy} disabled={!name.trim()}>
              {t("common.continue")} <ArrowRight className="size-4" />
            </Button>
          </div>
        </section>
      ) : (
        <>
          <VoiceprintFlow step={step} setStep={setStep} initialLanguage={me.user.locale} onBack={() => setStep("profile")} onSkip={finish} onFinished={finish} />
          {error && (
            <div className="mx-auto mt-4 max-w-xl">
              <ErrorBox message={error} />
            </div>
          )}
        </>
      )}
    </FlowShell>
  );
}
