import { useTranslation } from "react-i18next";
import type { SegmentDTO, SpeakerAssignment } from "@ravenote/shared";
import { ArrowUpDown } from "lucide-react";
import { cx, fmtDuration } from "../lib/format";

const PALETTE = ["#4F6D8F", "#8F5F4F", "#4F8F6D", "#7A4F8F", "#8F7F4F", "#4F858F", "#8F4F6A"];

export function speakerColor(key: string): string {
  let h = 0;
  for (const c of key) h = (h * 31 + c.charCodeAt(0)) | 0;
  return PALETTE[Math.abs(h) % PALETTE.length];
}

export function resolveSpeaker(seg: SegmentDTO, speakers: SpeakerAssignment[]) {
  const a = seg.speakerLabel ? speakers.find((s) => s.speakerLabel === seg.speakerLabel) : undefined;
  return {
    name: a?.displayName ?? seg.speakerName,
    isSelf: a?.isSelf ?? seg.isSelf,
    key: a?.speakerKey ?? seg.speakerKey,
    role: a?.role ?? null,
    source: a?.source ?? null,
  };
}

/** Transcript, grouped into consecutive turns by speaker. */
export function Transcript({
  segments,
  speakers,
  onSpeakerClick,
  highlight,
}: {
  segments: SegmentDTO[];
  speakers: SpeakerAssignment[];
  onSpeakerClick?: (speakerLabel: string) => void;
  highlight?: Set<string>;
}) {
  const { t } = useTranslation();
  const groups: { key: string; seg0: SegmentDTO; segs: SegmentDTO[] }[] = [];
  for (const s of segments) {
    const sp = resolveSpeaker(s, speakers);
    const last = groups[groups.length - 1];
    if (last && last.key === sp.key) last.segs.push(s);
    else groups.push({ key: sp.key, seg0: s, segs: [s] });
  }
  return (
    <div className="space-y-4">
      {groups.map((g) => {
        const sp = resolveSpeaker(g.seg0, speakers);
        const label = g.seg0.speakerLabel;
        const self = sp.isSelf;
        return (
          <div key={g.seg0.id} className={cx("flex flex-col", self ? "items-end" : "items-start")}>
            <div className={cx("mb-1 flex items-center gap-1.5 px-1 text-xs", self && "flex-row-reverse")}>
              <span className="font-semibold" style={{ color: self ? undefined : speakerColor(sp.key) }}>
                {self ? t("common.you") : sp.name}
              </span>
              {sp.role && <span className="muted text-[10px]">· {sp.role}</span>}
              {onSpeakerClick && label && (
                <button onClick={() => onSpeakerClick(label)} title={t("speakers.reassign")} aria-label={t("speakers.reassign")} className="rounded p-0.5 opacity-50 hover:bg-paper-2 hover:opacity-100 dark:hover:bg-ink-3">
                  <ArrowUpDown className="size-3" />
                </button>
              )}
              <span className="muted font-mono text-[10px]">{fmtDuration(g.seg0.startMs)}</span>
            </div>
            <div
              className={cx(
                "max-w-[85%] rounded-2xl px-3.5 py-2",
                self ? "rounded-tr-md bg-ink text-paper dark:bg-paper dark:text-ink" : "rounded-tl-md bg-paper-2 dark:bg-ink-2",
              )}
            >
              {g.segs.map((s) => (
                <div key={s.id} id={`seg-${s.id}`} className={cx("rounded px-1 py-0.5", highlight?.has(s.id) && "bg-amber/30")}>
                  <p className={cx("leading-relaxed", !s.isFinal && "opacity-50")}>{s.text}</p>
                  {s.translation && <p className="text-sm leading-relaxed opacity-70">↳ {s.translation}</p>}
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function jumpToSegment(id: string) {
  const el = document.getElementById(`seg-${id}`);
  if (!el) return false;
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.classList.remove("highlight-flash");
  void el.offsetWidth;
  el.classList.add("highlight-flash");
  return true;
}
