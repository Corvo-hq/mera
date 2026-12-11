import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Mic, MonitorUp, Square } from "lucide-react";
import { startCapture, type CaptureHandle, type CaptureMode } from "../audio/capture";
import { Button } from "./ui";
import { CaptureHelp, captureProblem, TabSteps, type CaptureProblem } from "./CaptureHelp";
import { errMsg } from "../lib/api";

/** Try the microphone or a tab's audio without starting a meeting; shows a live level meter. */
export function CaptureTest() {
  const { t } = useTranslation();
  const [mode, setMode] = useState<CaptureMode | null>(null);
  const [level, setLevel] = useState(0);
  const [heard, setHeard] = useState(false);
  const [problem, setProblem] = useState<CaptureProblem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cap = useRef<CaptureHandle | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const stop = () => {
    clearTimeout(timer.current);
    cap.current?.stop();
    cap.current = null;
    setMode(null);
    setLevel(0);
  };
  useEffect(() => stop, []);

  async function run(m: CaptureMode) {
    stop();
    setProblem(null);
    setError(null);
    setHeard(false);
    try {
      cap.current = await startCapture({
        mode: m,
        onFrame: () => {},
        onLevel: (rms) => {
          setLevel(rms);
          if (rms > 0.02) setHeard(true);
        },
        onTabEnded: stop,
      });
      setMode(m);
      timer.current = setTimeout(stop, 15000);
    } catch (e) {
      const p = captureProblem(errMsg(e));
      if (p) setProblem(p);
      else setError(errMsg(e));
    }
  }

  const pct = Math.min(100, Math.round(Math.sqrt(level) * 220));
  return (
    <div className="mt-4 border-t border-paper-3 pt-4 dark:border-ink-3">
      <div className="label">{t("capture.testTitle")}</div>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="secondary" onClick={() => void run("mic")} disabled={!!mode}>
          <Mic className="size-4" /> {t("capture.testMic")}
        </Button>
        <Button size="sm" variant="secondary" onClick={() => void run("tab")} disabled={!!mode}>
          <MonitorUp className="size-4" /> {t("capture.testTab")}
        </Button>
        {mode && (
          <Button size="sm" variant="ghost" onClick={stop}>
            <Square className="size-3.5" /> {t("capture.testStop")}
          </Button>
        )}
      </div>
      {mode && (
        <div className="mt-3" aria-live="polite">
          <div className="h-2 overflow-hidden rounded-full bg-paper-3 dark:bg-ink-3">
            <div className="h-full rounded-full bg-amber transition-[width] duration-100" style={{ width: `${pct}%` }} />
          </div>
          <p className="muted mt-1.5 text-xs">{heard ? t("capture.testHeard") : t(mode === "mic" ? "capture.testSpeak" : "capture.testPlay")}</p>
        </div>
      )}
      {problem && (
        <div className="mt-3">
          <CaptureHelp problem={problem} settingsLink={false} onRetryTab={() => void run(problem.startsWith("mic") ? "mic" : "tab")} />
        </div>
      )}
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
      {!mode && !problem && (
        <details className="mt-3 text-sm">
          <summary className="muted cursor-pointer text-xs">{t("capture.how")}</summary>
          <TabSteps />
        </details>
      )}
    </div>
  );
}
