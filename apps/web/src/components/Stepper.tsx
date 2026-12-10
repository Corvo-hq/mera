import { Check } from "lucide-react";
import { cx } from "../lib/format";

/** Numbered step indicator: done steps get a check, the current one is highlighted. */
export function Stepper({ labels, current }: { labels: string[]; current: number }) {
  return (
    <ol className="flex flex-wrap items-center justify-center gap-x-2 gap-y-2" aria-label={`${current + 1} / ${labels.length}`}>
      {labels.map((label, i) => (
        <li key={i} className="flex items-center gap-2">
          <span
            aria-current={i === current ? "step" : undefined}
            className={cx(
              "flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
              i < current && "bg-amber text-white",
              i === current && "bg-ink text-paper dark:bg-paper dark:text-ink",
              i > current && "border border-paper-3 text-ink/50 dark:border-ink-3 dark:text-paper/50",
            )}
          >
            {i < current ? <Check className="size-3.5" /> : i + 1}
          </span>
          <span className={cx("hidden text-xs sm:inline", i === current ? "font-medium" : "muted")}>{label}</span>
          {i < labels.length - 1 && <span className="hidden h-px w-5 bg-paper-3 sm:block dark:bg-ink-3" />}
        </li>
      ))}
    </ol>
  );
}
