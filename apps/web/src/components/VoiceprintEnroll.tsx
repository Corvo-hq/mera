import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Mic, RotateCcw, Square, Check, ShieldCheck } from "lucide-react";
import { ENROLL_PASSAGES, AUDIO_SAMPLE_RATE, type Locale, type VoiceprintDTO } from "@ravenote/shared";
import { startCapture, getSpeechRecognition, type CaptureHandle, type SpeechRecognitionLike } from "../audio/capture";
import { api, errMsg } from "../lib/api";
import { bytesToBase64, cx } from "../lib/format";
import { Button, LevelMeter, ErrorBox } from "./ui";
import { tokenize, advancePointer } from "./readAlong";

const MIN_SECONDS = 8;

interface Take {
  pcm: Int16Array;
  seconds: number;
}

export function VoiceprintEnroll({ locale, onDone, onSkip }: { locale: Locale; onDone: (vp: VoiceprintDTO) => void; onSkip?: () => void }) {
  const { t } = useTranslation();
  const passages = ENROLL_PASSAGES[locale];
  const [idx, setIdx] = useState(0);
  const [takes, setTakes] = useState<(Take | null)[]>(() => passages.map(() => null));
  const [recording, setRecording] = useState(false);
  const [level, setLevel] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [pointer, setPointer] = useState(0);
  const [consent, setConsent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const capRef = useRef<CaptureHandle | null>(null);
  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const framesRef = useRef<Int16Array[]>([]);
  const startRef = useRef(0);
  const heardRef = useRef("");
  const hasSR = useMemo(() => getSpeechRecognition() !== null, []);

  const tokens = useMemo(() => tokenize(passages[idx], locale), [passages, idx, locale]);
  const matchable = tokens.filter((x) => x.match).length;
  const expectedSeconds = Math.max(MIN_SECONDS, locale === "zh-TW" ? matchable * 0.28 : matchable * 0.42);

  useEffect(() => {
    if (!recording) return;
    const id = setInterval(() => {
      const s = (performance.now() - startRef.current) / 1000;
      setElapsed(s);
      if (!hasSR) {
        // time-based read-along when the browser has no speech recognition
        setPointer(Math.min(tokens.length, Math.floor((s / expectedSeconds) * tokens.length)));
      }
    }, 120);
    return () => clearInterval(id);
  }, [recording, hasSR, tokens.length, expectedSeconds]);

  useEffect(() => () => stopAll(), []); // eslint-disable-line react-hooks/exhaustive-deps

  function stopAll() {
    capRef.current?.stop();
    capRef.current = null;
    try {
      recRef.current?.abort();
    } catch {
      /* ignore */
    }
    recRef.current = null;
  }

  async function start() {
    setError(null);
    framesRef.current = [];
    heardRef.current = "";
    setPointer(0);
    setElapsed(0);
    try {
      capRef.current = await startCapture({
        mode: "mic",
        onFrame: (pcm) => framesRef.current.push(new Int16Array(pcm)),
        onLevel: setLevel,
      });
    } catch (e) {
      setError(t("enroll.micError", { error: errMsg(e) }));
      return;
    }
    const SR = getSpeechRecognition();
    if (SR) {
      const rec = new SR();
      rec.lang = locale === "zh-TW" ? "zh-TW" : "en-US";
      rec.continuous = true;
      rec.interimResults = true;
      rec.onresult = (ev) => {
        let finals = "";
        let interim = "";
        for (let i = 0; i < ev.results.length; i++) {
          const r = ev.results[i];
          if (r.isFinal) finals += r[0].transcript + " ";
          else interim += r[0].transcript + " ";
        }
        heardRef.current = finals;
        setPointer((p) => Math.max(p, advancePointer(tokens, finals + interim, locale)));
      };
      rec.onerror = () => {};
      rec.onend = () => {
        // Chrome stops after silence; restart while still recording
        if (capRef.current && recRef.current === rec) {
          try {
            rec.start();
          } catch {
            /* ignore */
          }
        }
      };
      recRef.current = rec;
      try {
        rec.start();
      } catch {
        /* ignore */
      }
    }
    startRef.current = performance.now();
    setRecording(true);
  }

  function stop() {
    const seconds = (performance.now() - startRef.current) / 1000;
    stopAll();
    setRecording(false);
    setLevel(0);
    const total = framesRef.current.reduce((n, f) => n + f.length, 0);
    const pcm = new Int16Array(total);
    let off = 0;
    for (const f of framesRef.current) {
      pcm.set(f, off);
      off += f.length;
    }
    if (seconds < MIN_SECONDS) {
      setError(t("enroll.tooShort", { seconds: MIN_SECONDS }));
      return;
    }
    setPointer(tokens.length);
    setTakes((ts) => ts.map((x, i) => (i === idx ? { pcm, seconds: total / AUDIO_SAMPLE_RATE } : x)));
  }

  const allDone = takes.every(Boolean);

  async function submit() {
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.post<{ voiceprint: VoiceprintDTO }>("/api/voiceprints/enroll", {
        consent: true,
        sampleRate: AUDIO_SAMPLE_RATE,
        samples: takes.map((x) => bytesToBase64(x!.pcm.buffer as ArrayBuffer)),
      });
      onDone(res.voiceprint);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setSubmitting(false);
    }
  }

  const take = takes[idx];

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div className="flex gap-2" aria-label={t("enroll.progress")}>
          {passages.map((_, i) => (
            <button
              key={i}
              disabled={recording}
              onClick={() => setIdx(i)}
              className={cx(
                "flex size-7 items-center justify-center rounded-full border text-xs font-medium",
                i === idx ? "border-amber bg-amber/20" : "border-paper-3 dark:border-ink-3",
                takes[i] && "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
              )}
            >
              {takes[i] ? <Check className="size-3.5" /> : i + 1}
            </button>
          ))}
        </div>
        <span className="muted text-xs">{hasSR ? t("enroll.followMode") : t("enroll.timedMode")}</span>
      </div>

      <div className="surface p-5 text-xl leading-relaxed" lang={locale}>
        {tokens.map((tok, i) => (
          <span key={i} className={cx("transition-colors", i < pointer ? "text-ink dark:text-paper" : "text-ink/35 dark:text-paper/35", i === pointer && recording && "underline decoration-amber decoration-2 underline-offset-4")}>
            {tok.text}
          </span>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        {!recording ? (
          <Button variant="accent" onClick={start}>
            {take ? <RotateCcw className="size-4" /> : <Mic className="size-4" />}
            {take ? t("enroll.rerecord") : t("enroll.record")}
          </Button>
        ) : (
          <Button variant="primary" onClick={stop} disabled={elapsed < MIN_SECONDS}>
            <Square className="size-4" />
            {elapsed < MIN_SECONDS ? t("enroll.keepReading", { seconds: Math.ceil(MIN_SECONDS - elapsed) }) : t("enroll.stop")}
          </Button>
        )}
        <LevelMeter level={level} />
        <span className="muted font-mono text-sm tabular-nums">{recording ? `${elapsed.toFixed(1)}s` : take ? `${take.seconds.toFixed(1)}s ✓` : ""}</span>
        {take && !recording && idx < passages.length - 1 && (
          <Button variant="secondary" onClick={() => setIdx(idx + 1)}>
            {t("enroll.next")}
          </Button>
        )}
      </div>

      {error && <ErrorBox message={error} />}

      {allDone && (
        <div className="surface space-y-3 p-4">
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            <span>
              <ShieldCheck className="mr-1 inline size-4 text-slate-blue" />
              {t("enroll.consent")}
            </span>
          </label>
          <Button variant="primary" onClick={submit} disabled={!consent} loading={submitting}>
            {t("enroll.create")}
          </Button>
        </div>
      )}
      {onSkip && (
        <button className="muted text-sm underline" onClick={onSkip}>
          {t("enroll.skip")}
        </button>
      )}
    </div>
  );
}
