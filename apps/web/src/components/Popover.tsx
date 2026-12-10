import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check } from "lucide-react";
import { cx } from "../lib/format";

/** Small click-to-open menu anchored to its trigger. Closes on outside click or Escape. */
export function Popover({
  trigger,
  children,
  align = "left",
  side = "bottom",
  className,
}: {
  trigger: (open: boolean) => ReactNode;
  children: (close: () => void) => ReactNode;
  align?: "left" | "right";
  side?: "bottom" | "top";
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div ref={ref} className={cx("relative", className)}>
      <div onClick={() => setOpen((o) => !o)}>{trigger(open)}</div>
      {open && (
        <div
          role="menu"
          className={cx(
            "surface absolute z-30 min-w-52 p-1 shadow-lg",
            align === "right" ? "right-0" : "left-0",
            side === "top" ? "bottom-full mb-1" : "top-full mt-1",
          )}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

export function MenuItem({ children, onClick, selected, hint, danger }: { children: ReactNode; onClick: () => void; selected?: boolean; hint?: string; danger?: boolean }) {
  return (
    <button
      role="menuitem"
      type="button"
      onClick={onClick}
      className={cx("flex w-full items-start gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm hover:bg-paper-2 dark:hover:bg-ink-3", danger && "text-red-600")}
    >
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">{children}</span>
        {hint && <span className="muted block text-xs">{hint}</span>}
      </span>
      {selected !== undefined && <Check className={cx("mt-0.5 size-4 shrink-0", selected ? "text-amber" : "invisible")} />}
    </button>
  );
}

export function MenuDivider() {
  return <div className="my-1 border-t border-paper-3 dark:border-ink-3" />;
}

/** Rounded chip used as a menu trigger (composer selectors). */
export function Chip({ children, active }: { children: ReactNode; active?: boolean }) {
  return (
    <span
      className={cx(
        "inline-flex cursor-pointer select-none items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs",
        active ? "border-amber/60 bg-amber/10" : "border-paper-3 hover:bg-paper-2 dark:border-ink-3 dark:hover:bg-ink-3",
      )}
    >
      {children}
    </span>
  );
}
