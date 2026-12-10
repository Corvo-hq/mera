import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { ArrowRight, Mic, Sun, Moon, Monitor, Check, Sparkles } from "lucide-react";
import type { AgentDTO, Locale, MeDTO, ThemePref } from "@ravenote/shared";
import { api, errMsg } from "../lib/api";
import { useAuth, useMe } from "../lib/auth";
import { startCapture, type CaptureHandle } from "../audio/capture";
import { Button, ErrorBox, LevelMeter } from "../components/ui";
import { RavenMark } from "../components/Logo";
import { VoiceprintEnroll } from "../components/VoiceprintEnroll";
import { cx } from "../lib/format";

const STEPS = ["welcome", "prefs", "mic", "voice", "agent", "done"] as const;
type Step = (typeof STEPS)[number];

export function OnboardingPage() {
  const { t } = useTranslation();
  const me = useMe();
  const { setMe } = useAuth();
  const nav = useNavigate();
  const [step, setStep] = useState<Step>("welcome");
  const [error, setError] = useState<string | null>(null);
  const [agents, setAgents] = useState<AgentDTO[]>([]);
  const [agentId, setAgentId] = useState<string | null>(me.user.defaultAgentId);
  const [micOk, setMicOk] = useState(false);
  const [level, setLevel] = useState(0);
  const capRef = useRef<CaptureHandle | null>(null);
  const [voiceDone, setVoiceDone] = useState(me.user.hasVoiceprint);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get<AgentDTO[]>("/api/agents").then((a) => {
      setAgents(a);
      setAgentId((cur) => cur ?? a[0]?.id ?? null);
    }).catch(() => {});
    return () => capRef.current?.stop();
  }, []);

  const go = (s: Step) => {
    if (s !== "mic") {
      capRef.current?.stop();
      capRef.current = null;
    }
    setError(null);
    setStep(s);
  };

  async function patchMe(p: Record<string, unknown>) {
    const m = await api.patch<MeDTO>("/api/me", p);
    setMe(m);
    return m;
  }

  async function testMic() {
    setError(null);
    try {
      capRef.current?.stop();
      capRef.current = await startCapture({ mode: "mic", onFrame: () => {}, onLevel: setLevel });
      setMicOk(true);
    } catch (e) {
      setError(t("onboarding.micDenied", { error: errMsg(e) }));
    }
  }

  async function finish() {
    setBusy(true);
    try {
      await patchMe({ onboarded: true, defaultAgentId: agentId });
      nav("/", { replace: true });
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  const idx = STEPS.indexOf(step);

  return (
    <div className="flex min-h-full flex-col items-center bg-paper p-4 dark:bg-ink">
      <div className="w-full max-w-2xl py-8">
        <div className="mb-8 flex items-center justify-between">
          <RavenMark className="size-9" />
          <div className="flex gap-1.5" aria-label={t("onboarding.stepOf", { n: idx + 1, total: STEPS.length })}>
            {STEPS.map((s, i) => (
              <div key={s} className={cx("h-1.5 w-8 rounded-full", i <= idx ? "bg-amber" : "bg-paper-3 dark:bg-ink-3")} />
            ))}
          </div>
        </div>

        {step === "welcome" && (
          <section className="space-y-5">
            <h1 className="text-3xl font-semibold tracking-tight">{t("onboarding.welcomeTitle", { name: me.user.name || me.user.username })}</h1>
            <p className="muted text-lg">{t("onboarding.welcomeBody")}</p>
            <ul className="space-y-2 text-sm">
              {(["b1", "b2", "b3"] as const).map((k) => (
                <li key={k} className="flex items-start gap-2">
                  <Check className="mt-0.5 size-4 text-amber" /> {t(`onboarding.welcome_${k}`)}
                </li>
              ))}
            </ul>
            <Button variant="primary" size="lg" onClick={() => go("prefs")}>
              {t("onboarding.start")} <ArrowRight className="size-4" />
            </Button>
          </section>
        )}

        {step === "prefs" && (
          <section className="space-y-6">
            <h1 className="text-2xl font-semibold">{t("onboarding.prefsTitle")}</h1>
            <div>
              <div className="label">{t("settings.language")}</div>
              <div className="grid grid-cols-2 gap-3">
                {(["zh-TW", "en"] as Locale[]).map((l) => (
                  <button key={l} onClick={() => patchMe({ locale: l })} className={cx("surface p-4 text-left", me.user.locale === l && "ring-2 ring-amber")}>
                    <div className="font-medium">{l === "en" ? "English" : "繁體中文"}</div>
                    <div className="muted text-xs">{l === "en" ? "Interface and reading passages in English" : "介面與朗讀文本使用繁體中文"}</div>
                  </button>
                ))}
              </div>
            </div>
            <div>
              <div className="label">{t("settings.theme")}</div>
              <div className="grid grid-cols-3 gap-3">
                {(["light", "system", "dark"] as ThemePref[]).map((th) => (
                  <button key={th} onClick={() => patchMe({ theme: th })} className={cx("surface flex items-center gap-2 p-3", me.user.theme === th && "ring-2 ring-amber")}>
                    {th === "light" ? <Sun className="size-4" /> : th === "dark" ? <Moon className="size-4" /> : <Monitor className="size-4" />}
                    {t(`theme.${th}`)}
                  </button>
                ))}
              </div>
            </div>
            <Nav onBack={() => go("welcome")} onNext={() => go("mic")} />
          </section>
        )}

        {step === "mic" && (
          <section className="space-y-5">
            <h1 className="text-2xl font-semibold">{t("onboarding.micTitle")}</h1>
            <p className="muted">{t("onboarding.micBody")}</p>
            <div className="surface flex items-center gap-4 p-4">
              <Button variant={micOk ? "secondary" : "accent"} onClick={testMic}>
                <Mic className="size-4" /> {micOk ? t("onboarding.micRetest") : t("onboarding.micAllow")}
              </Button>
              <LevelMeter level={level} />
              {micOk && <span className="text-sm text-emerald-600">{t("onboarding.micOk")}</span>}
            </div>
            {error && <ErrorBox message={error} />}
            <Nav onBack={() => go("prefs")} onNext={() => go("voice")} nextDisabled={!micOk} />
          </section>
        )}

        {step === "voice" && (
          <section className="space-y-5">
            <h1 className="text-2xl font-semibold">{t("onboarding.voiceTitle")}</h1>
            <p className="muted">{t("onboarding.voiceBody")}</p>
            {voiceDone ? (
              <div className="surface flex items-center gap-3 p-4 text-sm">
                <Check className="size-5 text-emerald-600" /> {t("onboarding.voiceDone")}
              </div>
            ) : (
              <VoiceprintEnroll
                locale={me.user.locale}
                onDone={() => {
                  setVoiceDone(true);
                  void api.get<MeDTO>("/api/me").then(setMe);
                }}
                onSkip={() => go("agent")}
              />
            )}
            <Nav onBack={() => go("mic")} onNext={() => go("agent")} nextDisabled={!voiceDone} />
          </section>
        )}

        {step === "agent" && (
          <section className="space-y-5">
            <h1 className="text-2xl font-semibold">{t("onboarding.agentTitle")}</h1>
            <p className="muted">{t("onboarding.agentBody")}</p>
            <div className="grid gap-3 sm:grid-cols-3">
              {agents.map((a) => (
                <button key={a.id} onClick={() => setAgentId(a.id)} className={cx("surface p-4 text-left", agentId === a.id && "ring-2 ring-amber")}>
                  <div className="mb-1 font-medium">{a.builtin ? t(`agents.builtin.${a.key}.name`, { defaultValue: a.name }) : a.name}</div>
                  <div className="muted text-xs">{a.builtin ? t(`agents.builtin.${a.key}.description`, { defaultValue: a.description }) : a.description}</div>
                </button>
              ))}
            </div>
            <Nav onBack={() => go("voice")} onNext={() => go("done")} nextDisabled={!agentId} />
          </section>
        )}

        {step === "done" && (
          <section className="space-y-5 text-center">
            <Sparkles className="mx-auto size-10 text-amber" />
            <h1 className="text-2xl font-semibold">{t("onboarding.doneTitle")}</h1>
            <p className="muted">{t("onboarding.doneBody")}</p>
            {error && <ErrorBox message={error} />}
            <Button variant="primary" size="lg" onClick={finish} loading={busy}>
              {t("onboarding.enter")}
            </Button>
          </section>
        )}
      </div>
    </div>
  );
}

function Nav({ onBack, onNext, nextDisabled }: { onBack: () => void; onNext: () => void; nextDisabled?: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="flex justify-between pt-4">
      <Button variant="ghost" onClick={onBack}>
        {t("common.back")}
      </Button>
      <Button variant="primary" onClick={onNext} disabled={nextDisabled}>
        {t("common.continue")} <ArrowRight className="size-4" />
      </Button>
    </div>
  );
}
