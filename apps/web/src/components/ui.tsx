import { useEffect, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Loader2, X } from "lucide-react";
import { cx } from "../lib/format";

type Variant = "primary" | "secondary" | "ghost" | "danger" | "accent";

export function Button({
  variant = "secondary",
  size = "md",
  loading,
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "sm" | "md" | "lg"; loading?: boolean }) {
  const v: Record<Variant, string> = {
    primary: "bg-ink text-paper hover:bg-ink-3 dark:bg-paper dark:text-ink dark:hover:bg-paper-2",
    accent: "bg-amber text-white shadow-xs hover:bg-amber-dark",
    secondary: "border-paper-3 bg-white shadow-xs hover:bg-paper-2 dark:bg-ink-2 dark:border-ink-3 dark:hover:bg-ink-3",
    ghost: "hover:bg-paper-2 dark:hover:bg-ink-3",
    danger: "bg-red-600 text-white shadow-xs hover:bg-red-700",
  };
  const s = { sm: "px-2.5 py-1 text-xs", md: "px-3.5 py-2 text-sm", lg: "px-5 py-2.5 text-base" }[size];
  return (
    <button
      className={cx(
        "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-transparent font-medium transition disabled:cursor-not-allowed disabled:opacity-50",
        v[variant],
        s,
        className,
      )}
      disabled={rest.disabled || loading}
      {...rest}
    >
      {loading && <Loader2 className="size-4 animate-spin" />}
      {children}
    </button>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cx("size-5 animate-spin opacity-60", className)} />;
}

export function PageLoader() {
  return (
    <div className="flex h-full min-h-40 items-center justify-center">
      <Spinner />
    </div>
  );
}

export function Empty({ icon, title, hint, action }: { icon?: ReactNode; title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-paper-3 px-6 py-10 text-center dark:border-ink-3">
      {icon && <div className="opacity-50">{icon}</div>}
      <div className="font-medium">{title}</div>
      {hint && <div className="muted max-w-md text-sm">{hint}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function ErrorBox({ message }: { message: string }) {
  return <div className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200">{message}</div>;
}

export function Badge({ children, tone = "neutral", className }: { children: ReactNode; tone?: "neutral" | "amber" | "blue" | "green" | "red"; className?: string }) {
  const t = {
    neutral: "bg-paper-2 text-ink/70 dark:bg-ink-3 dark:text-paper/70",
    amber: "bg-amber/20 text-amber-dark dark:text-amber",
    blue: "bg-slate-blue/15 text-slate-blue dark:text-sky-300",
    green: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
    red: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  }[tone];
  return <span className={cx("inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium", t, className)}>{children}</span>;
}

export function Modal({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-4" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={cx("surface max-h-[90vh] w-full overflow-auto p-5 shadow-xl", wide ? "max-w-2xl" : "max-w-md")}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button onClick={onClose} aria-label="close" className="rounded p-1 hover:bg-paper-2 dark:hover:bg-ink-3">
            <X className="size-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange }: { tabs: { id: T; label: string; icon?: ReactNode }[]; value: T; onChange: (v: T) => void }) {
  return (
    // the grey rule is an inset shadow (not a border the tabs overlap with -mb-px), so nothing spills
    // out vertically; narrow screens scroll the row sideways without showing a scrollbar
    <div className="no-scrollbar flex gap-1 overflow-x-auto overflow-y-hidden shadow-[inset_0_-1px_0] shadow-paper-3 dark:shadow-ink-3" role="tablist">
      {tabs.map((t) => (
        <button
          key={t.id}
          role="tab"
          aria-selected={value === t.id}
          onClick={() => onChange(t.id)}
          className={cx(
            "flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2 text-sm",
            value === t.id ? "border-amber font-medium" : "border-transparent opacity-60 hover:opacity-100",
          )}
        >
          {t.icon}
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="muted mt-1 block text-xs">{hint}</span>}
    </label>
  );
}

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <label className={cx("flex cursor-pointer items-center gap-3 text-sm", disabled && "cursor-not-allowed opacity-60")}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cx("relative h-5 w-9 rounded-full transition", checked ? "bg-amber" : "bg-paper-3 dark:bg-ink-3")}
      >
        <span className={cx("absolute top-0.5 size-4 rounded-full bg-white shadow transition", checked ? "left-4.5" : "left-0.5")} />
      </button>
      {label}
    </label>
  );
}

export function LevelMeter({ level, className }: { level: number; className?: string }) {
  // rms ~0..0.3 for speech; map to 0..1 with a soft curve
  const pct = Math.min(1, Math.sqrt(level) * 2.2);
  const bars = 16;
  return (
    <div className={cx("flex h-6 items-end gap-0.5", className)} aria-hidden>
      {Array.from({ length: bars }, (_, i) => {
        const on = i / bars < pct;
        return <div key={i} className={cx("w-1.5 rounded-sm transition-all", on ? "bg-amber" : "bg-paper-3 dark:bg-ink-3")} style={{ height: `${30 + (i / bars) * 70}%` }} />;
      })}
    </div>
  );
}
