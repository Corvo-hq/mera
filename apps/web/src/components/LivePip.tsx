import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Minus, Pause, Play, Plus, PictureInPicture2, ArrowUpLeft } from "lucide-react";
import type { LivePhase, SegmentDTO, SpeakerAssignment } from "@mera/shared";
import { documentPip, pipView } from "./livePip";
import { speakerColor } from "./Transcript";
import { cx, fmtDuration } from "../lib/format";

/** Copy the page's styles (Vite emits <link> in builds, <style> in dev) and theme class into the PiP window. */
function adoptStyles(win: Window) {
  for (const node of document.querySelectorAll('link[rel="stylesheet"], style')) win.document.head.appendChild(node.cloneNode(true));
  win.document.documentElement.className = document.documentElement.className;
  win.document.body.className = "bg-paper text-ink dark:bg-ink dark:text-paper";
}

/** Open/close a Document Picture-in-Picture window and keep a root element to portal into. */
export function useLivePip() {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const winRef = useRef<Window | null>(null);
  const supported = documentPip() !== null;

  async function open() {
    const api = documentPip();
    if (!api) return false;
    if (winRef.current && !winRef.current.closed) {
      winRef.current.focus();
      return true;
    }
    const win = await api.requestWindow({ width: 380, height: 300 });
    adoptStyles(win);
    win.document.title = "Mera";
    const el = win.document.createElement("div");
    el.id = "mera-pip";
    win.document.body.appendChild(el);
    winRef.current = win;
    win.addEventListener("pagehide", () => {
      winRef.current = null;
      setRoot(null);
    });
    setRoot(el);
    return true;
  }
  function close() {
    winRef.current?.close();
    winRef.current = null;
    setRoot(null);
  }
  // the window belongs to this page: close it when the live page goes away
  useEffect(() => () => winRef.current?.close(), []);
  return { supported, root, open, close, isOpen: root !== null };
}

const SIZES = ["text-sm", "text-base", "text-lg", "text-xl"];

export function LivePipPanel({
  root,
  segments,
  speakers,
  phase,
  elapsed,
  onPause,
  onResume,
  onBack,
}: {
  root: HTMLElement;
  segments: SegmentDTO[];
  speakers: SpeakerAssignment[];
  phase: LivePhase | "idle";
  elapsed: number;
  onPause: () => void;
  onResume: () => void;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const [size, setSize] = useState(() => Math.min(SIZES.length - 1, Math.max(0, Number(localStorage.getItem("mera.pipSize") ?? 1))));
  const listRef = useRef<HTMLDivElement>(null);
  const view = pipView(segments, speakers, (n) => t("pip.unknown", { n }), 8);
  const running = phase === "live" || phase === "calibrating" || phase === "connecting";

  useLayoutEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [view.lines.length, view.speaking?.text]);

  function resize(d: number) {
    const n = Math.min(SIZES.length - 1, Math.max(0, size + d));
    setSize(n);
    localStorage.setItem("mera.pipSize", String(n));
  }

  const iconBtn = "inline-flex size-7 items-center justify-center rounded-md hover:bg-paper-2 dark:hover:bg-ink-3";
  return createPortal(
    <div className="flex h-screen flex-col" data-testid="pip-panel">
      <div className="flex items-center gap-2 border-b border-paper-3 px-3 py-1.5 text-xs dark:border-ink-3">
        <span className={cx("size-2 rounded-full", phase === "live" ? "animate-pulse bg-red-500" : phase === "paused" ? "bg-amber-500" : "bg-paper-3 dark:bg-ink-3")} />
        <span className="font-mono tabular-nums">{fmtDuration(elapsed)}</span>
        {view.speaking && running && (
          <span className="muted min-w-0 truncate" data-testid="pip-speaking">
            · {t("pip.speaking")}
            <b style={{ color: view.speaking.isSelf ? undefined : speakerColor(view.speaking.key) }}>{view.speaking.isSelf ? t("common.you") : view.speaking.name}</b>
          </span>
        )}
        <span className="flex-1" />
        <button className={iconBtn} onClick={() => resize(-1)} title={t("pip.smaller")} aria-label={t("pip.smaller")}>
          <Minus className="size-3.5" />
        </button>
        <button className={iconBtn} onClick={() => resize(1)} title={t("pip.bigger")} aria-label={t("pip.bigger")}>
          <Plus className="size-3.5" />
        </button>
        {phase === "paused" ? (
          <button className={iconBtn} onClick={onResume} title={t("live.resumeBtn")} aria-label={t("live.resumeBtn")}>
            <Play className="size-3.5" />
          </button>
        ) : (
          running && (
            <button className={iconBtn} onClick={onPause} title={t("live.pause")} aria-label={t("live.pause")}>
              <Pause className="size-3.5" />
            </button>
          )
        )}
        <button className={iconBtn} onClick={onBack} title={t("pip.back")} aria-label={t("pip.back")}>
          <ArrowUpLeft className="size-3.5" />
        </button>
      </div>
      <div ref={listRef} className={cx("min-h-0 flex-1 space-y-2 overflow-y-auto px-3 py-2 leading-snug", SIZES[size])}>
        {view.lines.length === 0 ? (
          <p className="muted py-6 text-center text-sm">{phase === "idle" ? t("pip.notStarted") : t("pip.waiting")}</p>
        ) : (
          view.lines.map((l) => (
            <div key={l.id} data-testid="pip-line">
              <span className={cx("mr-1.5 text-[0.8em] font-semibold", l.unknown && "italic")} style={{ color: l.isSelf ? undefined : speakerColor(l.key) }}>
                {l.isSelf ? t("common.you") : l.name}
              </span>
              <span className={cx(!l.final && "muted")}>{l.text}</span>
            </div>
          ))
        )}
      </div>
    </div>,
    root,
  );
}

export { PictureInPicture2 as PipIcon };
