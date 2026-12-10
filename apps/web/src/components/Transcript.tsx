import { useTranslation } from "react-i18next";
import type { SegmentDTO, SpeakerAssignment } from "@ravenote/shared";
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
        return (
          <div key={g.seg0.id} className="flex gap-3">
            <div className="w-28 shrink-0 pt-0.5 text-right">
              <button
                disabled={!onSpeakerClick || !label}
                onClick={() => label && onSpeakerClick?.(label)}
                title={onSpeakerClick && label ? t("speakers.clickToRelabel") : undefined}
                className={cx("max-w-full truncate rounded px-1.5 py-0.5 text-xs font-semibold", onSpeakerClick && label && "hover:bg-paper-2 dark:hover:bg-ink-3")}
                style={{ color: sp.isSelf ? "#C9862A" : speakerColor(sp.key) }}
              >
                {sp.isSelf ? t("common.you") : sp.name}
              </button>
              {sp.role && <div className="muted truncate text-[10px]">{sp.role}</div>}
              <div className="muted font-mono text-[10px]">{fmtDuration(g.seg0.startMs)}</div>
            </div>
            <div className={cx("min-w-0 flex-1 border-l-2 pl-3", sp.isSelf ? "border-amber" : "border-paper-3 dark:border-ink-3")}>
              {g.segs.map((s) => (
                <div key={s.id} id={`seg-${s.id}`} className={cx("rounded px-1 py-0.5", highlight?.has(s.id) && "bg-amber/25")}>
                  <p className={cx("leading-relaxed", !s.isFinal && "text-ink/45 dark:text-paper/45")}>{s.text}</p>
                  {s.translation && <p className="muted text-sm leading-relaxed">↳ {s.translation}</p>}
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
