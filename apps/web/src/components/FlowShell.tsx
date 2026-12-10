import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { RavenMark } from "./Logo";
import { Stepper } from "./Stepper";

/** Full-screen, distraction-free layout for multi-step flows (onboarding, voiceprint recording). */
export function FlowShell({ labels, current, onExit, exitLabel, right, children }: { labels: string[]; current: number; onExit?: () => void; exitLabel?: string; right?: ReactNode; children: ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-full flex-col bg-paper dark:bg-ink">
      <header className="flex items-center gap-3 px-5 py-4">
        {onExit ? (
          <button onClick={onExit} className="flex items-center gap-1.5 rounded-lg px-2 py-1 text-sm opacity-70 hover:bg-paper-2 hover:opacity-100 dark:hover:bg-ink-2">
            <X className="size-4" /> {exitLabel ?? t("vpflow.exit")}
          </button>
        ) : (
          <RavenMark className="size-8" />
        )}
        <div className="flex-1" />
        {right}
      </header>
      <div className="px-5 pb-2">
        <Stepper labels={labels} current={current} />
      </div>
      <main className="flex flex-1 flex-col justify-center px-5 py-10">{children}</main>
    </div>
  );
}
