import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Mic, Pause, Check, ShieldCheck, ArrowRight, RotateCcw, Fingerprint } from "lucide-react";
import { ENROLL_PASSAGES, AUDIO_SAMPLE_RATE, type Locale, type VoiceprintDTO } from "@ravenote/shared";
import { startCapture, getSpeechRecognition, type CaptureHandle, type SpeechRecognitionLike } from "../audio/capture";
import { api, errMsg } from "../lib/api";
import { bytesToBase64, cx } from "../lib/format";
import { Button, ErrorBox, Modal } from "./ui";
import { tokenize, advancePointer } from "./readAlong";

/** Minimum voiced seconds per passage before it counts. */
const MIN_SECONDS = 5;
/** Show the "keep going" hint after this much quiet while recording. */
const QUIET_MS = 3500;
const LEVEL_VOICED = 0.02;

export const LANGUAGE_NAMES: Record<Locale, { en: string; "zh-TW": string }> = {
  "zh-TW": { en: "Chinese (Taiwan)", "zh-TW": "中文（台灣）" },
  en: { en: "English", "zh-TW": "英文" },
};

export type FlowStep = "language" | "p0" | "p1" | "p2" | "build" | "done";
export const FLOW_STEPS: FlowStep[] = ["language", "p0", "p1", "p2", "build"];

interface Take {
  frames: Int16Array[];
  seconds: number;
}

/**
 * Voiceprint enrollment, used by onboarding and by the standalone /voiceprint page:
 * pick a language (with the recording consent) → read three passages with a live reading guide → build.
 * The reading guide lights each word as it is heard: the server streams the audio to the workspace's ASR
 * (or simulates recognition when only the mock provider is set up); Web Speech is used if the browser has it
 * and no server ASR is configured. Audio only leaves the browser for that guide and for the final, consented build.
 */
export function VoiceprintFlow({
  step,
  setStep,
  initialLanguage,
  replaceId,
  onBack,
  onSkip,
  onFinished,
}: {
  step: FlowStep;
  setStep: (s: FlowStep) => void;
  initialLanguage?: Locale | null;
  replaceId?: string | null;
  onBack?: () => void;
  onSkip?: () => void;
  onFinished: (vp: VoiceprintDTO) => void;
}) {
  const { t, i18n } = useTranslation();
  const ui = (i18n.language === "en" ? "en" : "zh-TW") as "en" | "zh-TW";
  const [language, setLanguage] = useState<Locale | null>(initialLanguage ?? null);
  const [beforeOpen, setBeforeOpen] = useState(false);
  const [takes, setTakes] = useState<(Take | null)[]>([null, null, null]);
  const [built, setBuilt] = useState<VoiceprintDTO | null>(null);
  const [building, setBuilding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function build() {
    if (!language) return;
    setBuilding(true);
    setError(null);
    try {
      const samples = takes.map((tk) => {
        const total = tk!.frames.reduce((n, f) => n + f.length, 0);
        const pcm = new Int16Array(total);
        let off = 0;
        for (const f of tk!.frames) (pcm.set(f, off), (off += f.length));
        return bytesToBase64(pcm.buffer as ArrayBuffer);
      });
      const res = await api.post<{ voiceprint: VoiceprintDTO }>("/api/voiceprints/enroll", {
        consent: true,
        sampleRate: AUDIO_SAMPLE_RATE,
        samples,
        language,
        replaceId: replaceId ?? undefined,
      });
      setTakes([null, null, null]); // release the local recordings
      setBuilt(res.voiceprint);
      setStep("done");
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBuilding(false);
    }
  }

  if (step === "language")
    return (
      <section className="mx-auto max-w-xl space-y-6">
        <div className="space-y-2 text-center">
          <h1 className="text-2xl font-semibold tracking-tight">{t("vpflow.languageTitle")}</h1>
          <p className="muted">{t("vpflow.languageBody")}</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2" role="radiogroup">
          {(["zh-TW", "en"] as Locale[]).map((l) => (
            <button
              key={l}
              role="radio"
              aria-checked={language === l}
              onClick={() => setLanguage(l)}
              className={cx("surface flex items-center gap-3 p-4 text-left", language === l && "ring-2 ring-amber")}
            >
              <span className={cx("flex size-5 items-center justify-center rounded-full border", language === l ? "border-amber bg-amber text-white" : "border-paper-3 dark:border-ink-3")}>
                {language === l && <Check className="size-3" />}
              </span>
              <span>
                <span className="block font-medium">{LANGUAGE_NAMES[l][ui]}</span>
                <span className="muted block text-xs">{t(`vpflow.languageHint_${l === "en" ? "en" : "zh"}`)}</span>
              </span>
            </button>
          ))}
        </div>
        <p className="muted flex items-start gap-2 text-sm">
          <ShieldCheck className="mt-0.5 size-4 shrink-0 text-slate-blue" />
          <span>
            {t("vpflow.consentLine")}{" "}
            <button className="font-medium text-ink underline dark:text-paper" onClick={() => setBeforeOpen(true)}>
              {t("vpflow.beforeLink")}
            </button>
          </span>
        </p>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            {onBack && (
              <Button variant="ghost" onClick={onBack}>
                {t("common.back")}
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            {onSkip && (
              <Button variant="ghost" onClick={onSkip}>
                {t("vpflow.skip")}
              </Button>
            )}
            <Button variant="primary" disabled={!language} onClick={() => setStep("p0")}>
              {t("vpflow.agree")} <ArrowRight className="size-4" />
            </Button>
          </div>
        </div>
        <Modal open={beforeOpen} onClose={() => setBeforeOpen(false)} title={t("vpflow.beforeTitle")}>
          <ul className="mb-5 space-y-3 text-sm">
            {(["1", "2", "3", "4"] as const).map((k) => (
              <li key={k} className="flex gap-2">
                <Check className="mt-0.5 size-4 shrink-0 text-amber" /> {t(`vpflow.before_${k}`)}
              </li>
            ))}
          </ul>
          <div className="flex justify-end">
            <Button variant="primary" onClick={() => setBeforeOpen(false)}>
              {t("vpflow.gotIt")}
            </Button>
          </div>
        </Modal>
      </section>
    );

  if (step === "p0" || step === "p1" || step === "p2") {
    const idx = Number(step[1]);
    return (
      <Passage
        key={`${language}-${idx}`}
        language={language!}
        index={idx}
        existing={takes[idx]}
        onBack={() => setStep(idx === 0 ? "language" : (`p${idx - 1}` as FlowStep))}
        onDone={(take) => {
          setTakes((cur) => cur.map((x, i) => (i === idx ? take : x)));
          setStep(idx < 2 ? (`p${idx + 1}` as FlowStep) : "build");
        }}
      />
    );
  }

  if (step === "build")
    return (
      <section className="mx-auto max-w-xl space-y-6 text-center">
        <Fingerprint className="mx-auto size-12 text-amber" />
        <h1 className="text-2xl font-semibold tracking-tight">{t("vpflow.buildTitle")}</h1>
        <p className="muted">{t("vpflow.buildBody")}</p>
        <div className="flex justify-center gap-3">
          {takes.map((tk, i) => (
            <span key={i} className={cx("inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs", tk ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" : "bg-paper-2 dark:bg-ink-3")}>
              {tk ? <Check className="size-3" /> : null} {t("vpflow.passageN", { n: i + 1 })} {tk ? `· ${tk.seconds.toFixed(0)}s` : ""}
            </span>
          ))}
        </div>
        {error && <ErrorBox message={error} />}
        <div className="flex justify-center gap-2">
          <Button variant="ghost" onClick={() => setStep("p2")} disabled={building}>
            {t("common.back")}
          </Button>
          <Button variant="primary" size="lg" onClick={build} loading={building} disabled={takes.some((x) => !x)}>
            {t("vpflow.build")}
          </Button>
        </div>
      </section>
    );

  // done
  return (
    <section className="mx-auto max-w-md space-y-5 text-center">
      <div className="mx-auto flex size-20 items-center justify-center rounded-full bg-emerald-500 text-white shadow-lg">
        <Check className="size-10" strokeWidth={3} />
      </div>
      <h1 className="text-2xl font-semibold tracking-tight">{t("vpflow.doneTitle")}</h1>
      <p className="muted">{t("vpflow.doneBody", { language: language ? LANGUAGE_NAMES[language][ui] : "" })}</p>
      <p className="muted text-xs">{t("vpflow.released")}</p>
      <Button variant="primary" size="lg" onClick={() => built && onFinished(built)}>
        {t("vpflow.finish")}
      </Button>
    </section>
  );
}

/** One passage: tap the mic, read aloud, watch the words light up; auto-advances when the paragraph is read. */
function Passage({ language, index, existing, onBack, onDone }: { language: Locale; index: number; existing: Take | null; onBack: () => void; onDone: (t: Take) => void }) {
  const { t } = useTranslation();
  const text = ENROLL_PASSAGES[language][index];
  const tokens = useMemo(() => tokenize(text, language), [text, language]);
  const lastMatch = useMemo(() => tokens.reduce((last, tk, i) => (tk.match ? i : last), 0), [tokens]);
  const [state, setState] = useState<"idle" | "recording" | "paused">("idle");
  const [pointer, setPointer] = useState(existing ? tokens.length : 0);
  const [quiet, setQuiet] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [levels, setLevels] = useState<number[]>(() => Array(48).fill(0));
  const [voicedSec, setVoicedSec] = useState(0);

  const capRef = useRef<CaptureHandle | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const srRef = useRef<SpeechRecognitionLike | null>(null);
  const framesRef = useRef<Int16Array[]>([]);
  const voicedRef = useRef(0);
  const lastVoiceRef = useRef(0);
  const modeRef = useRef<"asr" | "simulated" | null>(null);
  const srTextRef = useRef("");
  const finishedRef = useRef(false);

  const bump = (heard: string) => setPointer((p) => Math.max(p, advancePointer(tokens, heard, language)));

  // reading-guide socket for this passage
  useEffect(() => {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/ws/enroll?language=${language}`);
    ws.binaryType = "arraybuffer";
    ws.onopen = () => ws.send(JSON.stringify({ type: "passage", index }));
    ws.onmessage = (ev) => {
      try {
        const m = JSON.parse(String(ev.data));
        if (m.type === "ready") modeRef.current = m.mode;
        // both sources only ever move the highlight forward: real ASR on the server, or the voiced-time
        // simulation (no key), together with the browser's own speech recognition where it exists
        else if (m.type === "heard") bump(m.text);
      } catch {
        /* ignore */
      }
    };
    wsRef.current = ws;
    return () => {
      ws.close();
      wsRef.current = null;
      stopAll();
    };
  }, [language, index]); // eslint-disable-line react-hooks/exhaustive-deps

  function stopAll() {
    capRef.current?.stop();
    capRef.current = null;
    const sr = srRef.current;
    srRef.current = null;
    try {
      sr?.abort();
    } catch {
      /* ignore */
    }
  }

  async function record() {
    setError(null);
    if (state === "idle") {
      framesRef.current = [];
      voicedRef.current = 0;
      setVoicedSec(0);
      setPointer(0);
      srTextRef.current = "";
      wsRef.current?.readyState === WebSocket.OPEN && wsRef.current.send(JSON.stringify({ type: "passage", index }));
    }
    try {
      capRef.current = await startCapture({
        mode: "mic",
        onFrame: (buf) => {
          framesRef.current.push(new Int16Array(buf.slice(0)));
          if (wsRef.current?.readyState === WebSocket.OPEN) wsRef.current.send(buf);
        },
        onLevel: (lv) => {
          setLevels((cur) => [...cur.slice(1), lv]);
          if (lv > LEVEL_VOICED) {
            lastVoiceRef.current = performance.now();
            voicedRef.current += 0.1;
            setQuiet(false);
          }
        },
      });
    } catch (e) {
      setError(t("enroll.micError", { error: errMsg(e) }));
      return;
    }
    lastVoiceRef.current = performance.now();
    // Browser speech recognition is the guide only when the server has no real ASR for it
    const SR = getSpeechRecognition();
    if (SR && modeRef.current !== "asr") {
      const rec = new SR();
      rec.lang = language === "zh-TW" ? "zh-TW" : "en-US";
      rec.continuous = true;
      rec.interimResults = true;
      const base = srTextRef.current;
      rec.onresult = (ev) => {
        let all = "";
        for (let i = 0; i < ev.results.length; i++) all += ev.results[i][0].transcript + " ";
        srTextRef.current = base + " " + all;
        bump(srTextRef.current);
      };
      rec.onerror = () => {};
      rec.onend = () => {
        if (srRef.current === rec)
          try {
            rec.start();
          } catch {
            /* ignore */
          }
      };
      srRef.current = rec;
      try {
        rec.start();
      } catch {
        srRef.current = null;
      }
    }
    setState("recording");
  }

  function pause() {
    stopAll();
    setState("paused");
    setQuiet(false);
  }

  function finish() {
    if (finishedRef.current) return;
    if (voicedRef.current < MIN_SECONDS) {
      setError(t("vpflow.tooShort", { seconds: MIN_SECONDS }));
      return;
    }
    finishedRef.current = true;
    stopAll();
    const samples = framesRef.current.reduce((n, f) => n + f.length, 0);
    onDone({ frames: framesRef.current, seconds: samples / AUDIO_SAMPLE_RATE });
  }

  // quiet detection + voiced-seconds counter
  useEffect(() => {
    if (state !== "recording") return;
    const id = setInterval(() => {
      setVoicedSec(voicedRef.current);
      if (performance.now() - lastVoiceRef.current > QUIET_MS) setQuiet(true);
    }, 250);
    return () => clearInterval(id);
  }, [state]);

  // auto-advance once the whole paragraph has been read
  useEffect(() => {
    if (state === "recording" && pointer > lastMatch && voicedRef.current >= MIN_SECONDS) {
      const id = setTimeout(finish, 700);
      return () => clearTimeout(id);
    }
  }, [pointer, state, lastMatch]); // eslint-disable-line react-hooks/exhaustive-deps

  const progress = Math.min(1, pointer / Math.max(1, lastMatch + 1));
  const R = 38;
  const C = 2 * Math.PI * R;

  return (
    <section className="mx-auto max-w-2xl space-y-8">
      {quiet && state === "recording" && pointer <= lastMatch && (
        <div role="status" className="flex flex-wrap items-center gap-3 rounded-xl border border-amber/40 bg-amber/10 px-4 py-3 text-sm">
          <span className="flex-1">{t("vpflow.quietHint")}</span>
          <Button size="sm" variant="secondary" onClick={finish}>
            {t("vpflow.doneReading")}
          </Button>
        </div>
      )}
      <p className="muted text-center text-sm">{t("vpflow.passageHint", { n: index + 1 })}</p>
      <p className="text-2xl leading-relaxed sm:text-[1.6rem]" lang={language}>
        {tokens.map((tk, i) => (
          <span key={i} className={cx("transition-colors duration-200", i < pointer ? "text-ink dark:text-paper" : "text-ink/30 dark:text-paper/30")}>
            {tk.text}
          </span>
        ))}
      </p>

      {/* dotted level line */}
      <div className="flex h-10 items-center justify-center gap-[5px]" aria-hidden>
        {levels.map((lv, i) => {
          const h = Math.max(3, Math.min(36, lv * 220));
          return <span key={i} className={cx("w-[3px] rounded-full", state === "recording" ? "bg-amber" : "bg-paper-3 dark:bg-ink-3")} style={{ height: h }} />;
        })}
      </div>

      <div className="flex flex-col items-center gap-3">
        <button
          type="button"
          onClick={state === "recording" ? pause : record}
          aria-label={state === "recording" ? t("vpflow.pause") : t("vpflow.record")}
          className="relative flex size-24 items-center justify-center"
        >
          <svg viewBox="0 0 88 88" className="absolute inset-0 -rotate-90">
            <circle cx="44" cy="44" r={R} fill="none" strokeWidth="5" className="stroke-paper-3 dark:stroke-ink-3" />
            <circle cx="44" cy="44" r={R} fill="none" strokeWidth="5" strokeLinecap="round" className="stroke-amber transition-[stroke-dashoffset] duration-300" strokeDasharray={C} strokeDashoffset={C * (1 - progress)} />
          </svg>
          <span className={cx("flex size-16 items-center justify-center rounded-full text-white shadow-md transition", state === "recording" ? "bg-red-500" : "bg-ink dark:bg-paper dark:text-ink")}>
            {state === "recording" ? <Pause className="size-7" /> : <Mic className="size-7" />}
          </span>
        </button>
        <span className="muted text-xs tabular-nums">
          {state === "idle" ? (existing ? t("vpflow.recorded") : t("vpflow.tapToStart")) : state === "paused" ? t("vpflow.paused") : t("vpflow.listening", { seconds: voicedSec.toFixed(0) })}
        </span>
      </div>

      {error && <ErrorBox message={error} />}

      <div className="flex items-center justify-between">
        <Button variant="ghost" onClick={onBack} disabled={state === "recording"}>
          {t("common.back")}
        </Button>
        <div className="flex gap-2">
          {state === "paused" && (
            <Button
              variant="ghost"
              onClick={() => {
                finishedRef.current = false;
                setState("idle");
                setPointer(0);
              }}
            >
              <RotateCcw className="size-4" /> {t("vpflow.restart")}
            </Button>
          )}
          {existing && state === "idle" ? (
            <Button variant="primary" onClick={() => onDone(existing)}>
              {t("common.continue")} <ArrowRight className="size-4" />
            </Button>
          ) : (
            state !== "idle" && (
              <Button variant="secondary" onClick={finish}>
                {t("vpflow.doneReading")}
              </Button>
            )
          )}
        </div>
      </div>
    </section>
  );
}
