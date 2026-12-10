import { useTranslation } from "react-i18next";
import type { ReviewDoc } from "@ravenote/shared";
import { fmtDuration } from "../lib/format";

/** Two emotion curves ("You" and "The room") on one axis, score -2..+2 over meeting time. */
export function EmotionChart({ emotion, durationMs }: { emotion: ReviewDoc["emotion"]; durationMs: number }) {
  const { t } = useTranslation();
  const W = 640;
  const H = 200;
  const P = { l: 64, r: 16, t: 12, b: 28 };
  const maxT = Math.max(durationMs, ...emotion.you.map((p) => p.atMs), ...emotion.room.map((p) => p.atMs), 1);
  const x = (ms: number) => P.l + (ms / maxT) * (W - P.l - P.r);
  const y = (s: number) => P.t + ((2 - Math.max(-2, Math.min(2, s))) / 4) * (H - P.t - P.b);
  const path = (pts: { atMs: number; score: number }[]) =>
    [...pts].sort((a, b) => a.atMs - b.atMs).map((p, i) => `${i ? "L" : "M"}${x(p.atMs).toFixed(1)},${y(p.score).toFixed(1)}`).join(" ");
  const levels = [2, 1, 0, -1, -2];
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * maxT);

  return (
    <figure className="space-y-2">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={t("review.emotionTitle")}>
        {levels.map((l) => (
          <g key={l}>
            <line x1={P.l} x2={W - P.r} y1={y(l)} y2={y(l)} className="stroke-paper-3 dark:stroke-ink-3" strokeDasharray={l === 0 ? "" : "3 4"} />
            <text x={P.l - 6} y={y(l) + 3} textAnchor="end" className="fill-current text-[9px] opacity-60">
              {t(`review.emotionLevel.${l}`)}
            </text>
          </g>
        ))}
        {ticks.map((ms, i) => (
          <text key={i} x={x(ms)} y={H - 8} textAnchor="middle" className="fill-current text-[9px] opacity-60">
            {fmtDuration(ms)}
          </text>
        ))}
        <path d={path(emotion.room)} fill="none" stroke="#4F6D8F" strokeWidth={2.2} strokeLinejoin="round" />
        <path d={path(emotion.you)} fill="none" stroke="#E8A33D" strokeWidth={2.6} strokeLinejoin="round" />
        {emotion.you.map((p, i) => (
          <circle key={`y${i}`} cx={x(p.atMs)} cy={y(p.score)} r={3} fill="#E8A33D">
            <title>{`${fmtDuration(p.atMs)} · ${p.note}`}</title>
          </circle>
        ))}
        {emotion.room.map((p, i) => (
          <circle key={`r${i}`} cx={x(p.atMs)} cy={y(p.score)} r={3} fill="#4F6D8F">
            <title>{`${fmtDuration(p.atMs)} · ${p.note}`}</title>
          </circle>
        ))}
      </svg>
      <figcaption className="flex items-center gap-4 text-xs">
        <span className="flex items-center gap-1.5">
          <span className="h-0.5 w-4 bg-amber" /> {t("review.you")}
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-0.5 w-4 bg-slate-blue" /> {t("review.room")}
        </span>
      </figcaption>
      {emotion.narrative && <p className="muted text-sm">{emotion.narrative}</p>}
    </figure>
  );
}
