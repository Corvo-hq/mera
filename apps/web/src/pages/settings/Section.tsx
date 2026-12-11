import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router";
import { cx } from "../../lib/format";

/** A settings card. Give it an `id` to make it deep-linkable (e.g. /settings/meetings#capture): it scrolls into view and flashes. */
export function Section({ id, title, description, children, actions }: { id?: string; title: string; description?: string; children: ReactNode; actions?: ReactNode }) {
  const { hash } = useLocation();
  const ref = useRef<HTMLElement>(null);
  const [flash, setFlash] = useState(false);
  useEffect(() => {
    if (!id || hash !== `#${id}`) return;
    ref.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    setFlash(true);
    const timer = setTimeout(() => setFlash(false), 2400);
    return () => clearTimeout(timer);
  }, [id, hash]);
  return (
    <section id={id} ref={ref} className={cx("surface mb-5 scroll-mt-6 p-5 transition-shadow duration-700", flash && "ring-2 ring-amber ring-offset-2 ring-offset-paper dark:ring-offset-ink")}>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-semibold">{title}</h2>
          {description && <p className="muted mt-0.5 text-sm">{description}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}
