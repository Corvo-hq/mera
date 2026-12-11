import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { AppWindow, ChevronDown, Lock, Mic, MonitorUp, RotateCcw, Settings2, Volume2 } from "lucide-react";
import { Button } from "./ui";
import { cx } from "../lib/format";

export type CaptureProblem = "noTabAudio" | "tabCancelled" | "tabUnsupported" | "micBlocked" | "micMissing";

/** Maps a capture error to a problem we can explain and offer a fix for. */
export function captureProblem(message: string): CaptureProblem | null {
  return (
    ({
      NO_TAB_AUDIO: "noTabAudio",
      TAB_CANCELLED: "tabCancelled",
      TAB_UNSUPPORTED: "tabUnsupported",
      MIC_BLOCKED: "micBlocked",
      MIC_MISSING: "micMissing",
    } as const)[message] ?? null
  );
}

/**
 * Error banner for audio capture with one-click fixes: pick the tab again (re-opens the browser's
 * share picker), fall back to the microphone, or open the audio source settings.
 */
export function CaptureHelp({ problem, onRetryTab, onUseMic, busy, settingsLink = true }: { problem: CaptureProblem; onRetryTab?: () => void; onUseMic?: () => void; busy?: boolean; settingsLink?: boolean }) {
  const { t } = useTranslation();
  const isMic = problem === "micBlocked" || problem === "micMissing";
  const [open, setOpen] = useState(problem === "noTabAudio" || problem === "micBlocked");
  return (
    <div role="alert" className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900 dark:border-red-900 dark:bg-red-950/60 dark:text-red-100">
      <p className="font-medium">{t(`capture.${problem}`)}</p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {!isMic && problem !== "tabUnsupported" && onRetryTab && (
          <Button size="sm" variant="primary" onClick={onRetryTab} loading={busy}>
            <MonitorUp className="size-4" /> {t("capture.retryTab")}
          </Button>
        )}
        {problem === "micBlocked" && onRetryTab && (
          <Button size="sm" variant="primary" onClick={onRetryTab} loading={busy}>
            <RotateCcw className="size-4" /> {t("capture.retry")}
          </Button>
        )}
        {!isMic && onUseMic && (
          <Button size="sm" variant="secondary" onClick={onUseMic} disabled={busy}>
            <Mic className="size-4" /> {t("capture.useMic")}
          </Button>
        )}
        {settingsLink && <Link to="/settings/meetings#capture" className="inline-flex items-center gap-1 px-1 text-sm font-medium underline-offset-2 hover:underline">
          <Settings2 className="size-4" /> {t("capture.openSettings")}
        </Link>}
        {problem !== "micMissing" && (
          <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="ml-auto inline-flex items-center gap-1 text-xs opacity-80 hover:opacity-100">
            {t("capture.how")} <ChevronDown className={cx("size-3.5 transition", open && "rotate-180")} />
          </button>
        )}
      </div>
      {open && problem !== "micMissing" && (isMic ? <MicSteps /> : <TabSteps />)}
    </div>
  );
}

function Step({ n, icon, children }: { n: number; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <li className="flex gap-3 rounded-md bg-white/70 p-2.5 dark:bg-ink-2/60">
      <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-ink text-xs font-semibold text-paper dark:bg-paper dark:text-ink">{n}</span>
      <span className="flex items-start gap-2 text-ink/80 dark:text-paper/80">
        <span className="mt-0.5 shrink-0 text-ink/50 dark:text-paper/50">{icon}</span>
        <span>{children}</span>
      </span>
    </li>
  );
}

export function TabSteps() {
  const { t } = useTranslation();
  return (
    <div className="mt-3">
      <ol className="grid gap-2 sm:grid-cols-3">
        <Step n={1} icon={<AppWindow className="size-4" />}>{t("capture.tabStep1")}</Step>
        <Step n={2} icon={<MonitorUp className="size-4" />}>{t("capture.tabStep2")}</Step>
        <Step n={3} icon={<Volume2 className="size-4" />}>{t("capture.tabStep3")}</Step>
      </ol>
      <p className="mt-2 text-xs opacity-75">{t("capture.tabNote")}</p>
    </div>
  );
}

export function MicSteps() {
  const { t } = useTranslation();
  return (
    <div className="mt-3">
      <ol className="grid gap-2 sm:grid-cols-3">
        <Step n={1} icon={<Lock className="size-4" />}>{t("capture.micStep1")}</Step>
        <Step n={2} icon={<Mic className="size-4" />}>{t("capture.micStep2")}</Step>
        <Step n={3} icon={<RotateCcw className="size-4" />}>{t("capture.micStep3")}</Step>
      </ol>
      <p className="mt-2 text-xs opacity-75">{t("capture.micNote")}</p>
    </div>
  );
}
