import { useTranslation } from "react-i18next";
import { CheckCircle2, CircleDashed, XCircle, Quote, Gavel, ListChecks, Flag } from "lucide-react";
import type { FollowupDTO, GoalStatus, ReviewDoc, SpeakerStatDTO, SummaryDoc } from "@ravenote/shared";
import { Badge } from "./ui";
import { EmotionChart } from "./EmotionChart";
import { cx, fmtDuration } from "../lib/format";

type OnReceipt = ((segmentIds: string[]) => void) | undefined;

function Receipt({ ids, onReceipt }: { ids: string[]; onReceipt: OnReceipt }) {
  const { t } = useTranslation();
  if (!ids?.length || !onReceipt) return null;
  return (
    <button onClick={() => onReceipt(ids)} className="ml-1 inline-flex items-center rounded bg-paper-2 px-1 text-[10px] font-medium text-slate-blue hover:bg-paper-3 dark:bg-ink-3 dark:text-sky-300" title={t("report.showSource")}>
      <Quote className="mr-0.5 size-2.5" />
      {ids.length}
    </button>
  );
}

export function SummaryView({ summary, onReceipt }: { summary: SummaryDoc; onReceipt?: OnReceipt }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-6">
      <p className="text-[15px] leading-relaxed">{summary.overview}</p>
      {summary.sections.map((s, i) => (
        <section key={i}>
          <h3 className="mb-2 font-semibold">{s.heading}</h3>
          <ul className="list-disc space-y-1.5 pl-5 text-sm">
            {s.points.map((p, j) => (
              <li key={j}>
                {p.text}
                <Receipt ids={p.segmentIds} onReceipt={onReceipt} />
              </li>
            ))}
          </ul>
        </section>
      ))}
      {summary.decisions.length > 0 && (
        <section>
          <h3 className="mb-2 flex items-center gap-1.5 font-semibold">
            <Gavel className="size-4" /> {t("report.decisions")}
          </h3>
          <ul className="list-disc space-y-1.5 pl-5 text-sm">
            {summary.decisions.map((d, i) => (
              <li key={i}>
                {d.text}
                <Receipt ids={d.segmentIds} onReceipt={onReceipt} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {summary.actionItems.length > 0 && (
        <section>
          <h3 className="mb-2 flex items-center gap-1.5 font-semibold">
            <ListChecks className="size-4" /> {t("report.actionItems")}
          </h3>
          <ul className="space-y-1.5 text-sm">
            {summary.actionItems.map((a, i) => (
              <li key={i} className="flex flex-wrap items-baseline gap-2">
                <span>• {a.text}</span>
                {a.owner && <Badge tone="blue">{a.owner}</Badge>}
                {a.due && <Badge>{a.due}</Badge>}
                <Receipt ids={a.segmentIds} onReceipt={onReceipt} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

const GOAL: Record<GoalStatus, { icon: typeof CheckCircle2; tone: "green" | "amber" | "red" }> = {
  achieved: { icon: CheckCircle2, tone: "green" },
  partial: { icon: CircleDashed, tone: "amber" },
  missed: { icon: XCircle, tone: "red" },
};

export function ReviewView({ review, durationMs, onReceipt, onJumpMs }: { review: ReviewDoc; durationMs: number; onReceipt?: OnReceipt; onJumpMs?: (ms: number) => void }) {
  const { t } = useTranslation();
  const counts = { achieved: 0, partial: 0, missed: 0 };
  review.goals.forEach((g) => counts[g.status]++);
  return (
    <div className="space-y-8">
      <div>
        <p className="text-lg font-medium leading-snug">{review.headline}</p>
        <p className="muted mt-1 text-sm">{t("review.goalCount", { total: review.goals.length, achieved: counts.achieved, partial: counts.partial, missed: counts.missed })}</p>
      </div>

      <section>
        <h3 className="mb-3 font-semibold">{t("review.goals")}</h3>
        <div className="space-y-3">
          {review.goals.map((g, i) => {
            const G = GOAL[g.status];
            return (
              <div key={i} className="surface flex gap-3 p-3">
                <G.icon className={cx("mt-0.5 size-5 shrink-0", G.tone === "green" ? "text-emerald-600" : G.tone === "amber" ? "text-amber" : "text-red-600")} />
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{g.goal}</span>
                    <Badge tone={G.tone}>{t(`review.status.${g.status}`)}</Badge>
                  </div>
                  <p className="muted mt-1 text-sm">
                    {g.evidence}
                    <Receipt ids={g.segmentIds} onReceipt={onReceipt} />
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {review.keyMoments.length > 0 && (
        <section>
          <h3 className="mb-3 font-semibold">{t("review.keyMoments")}</h3>
          <ol className="relative space-y-4 border-l border-paper-3 pl-5 dark:border-ink-3">
            {[...review.keyMoments].sort((a, b) => a.atMs - b.atMs).map((m, i) => (
              <li key={i} className="relative">
                <span className={cx("absolute -left-[25px] top-1.5 size-2.5 rounded-full", m.kind === "win" ? "bg-emerald-500" : m.kind === "missed" ? "bg-amber" : m.kind === "risk" ? "bg-red-500" : "bg-slate-blue")} />
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <button className="font-mono text-xs text-slate-blue underline-offset-2 hover:underline" onClick={() => onJumpMs?.(m.atMs)} disabled={!onJumpMs}>
                    {fmtDuration(m.atMs)}
                  </button>
                  <span className="font-medium">{m.label}</span>
                  <Badge>{t(`review.kind.${m.kind}`)}</Badge>
                </div>
                <p className="mt-1 text-sm">
                  {m.description}
                  <Receipt ids={m.segmentIds} onReceipt={onReceipt} />
                </p>
                {m.youCouldSay && (
                  <p className="mt-2 rounded-md border-l-2 border-amber bg-amber/10 px-3 py-2 text-sm">
                    <span className="muted mr-1 text-xs font-medium uppercase">{t("review.youCouldSay")}</span>“{m.youCouldSay}”
                  </p>
                )}
              </li>
            ))}
          </ol>
        </section>
      )}

      {review.forNextTime.length > 0 && (
        <section>
          <h3 className="mb-3 flex items-center gap-1.5 font-semibold">
            <Flag className="size-4" /> {t("review.forNextTime")}
          </h3>
          <ul className="space-y-3">
            {review.forNextTime.map((n, i) => (
              <li key={i} className="text-sm">
                <p>{n.text}</p>
                {n.youCouldSay && <p className="muted mt-1 italic">“{n.youCouldSay}”</p>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {(review.emotion.you.length > 0 || review.emotion.room.length > 0) && (
        <section>
          <h3 className="mb-3 font-semibold">{t("review.emotionTitle")}</h3>
          <EmotionChart emotion={review.emotion} durationMs={durationMs} />
          <p className="muted mt-2 text-xs">{t("review.emotionNote")}</p>
        </section>
      )}
    </div>
  );
}

export function StatsView({ stats }: { stats: SpeakerStatDTO[] }) {
  const { t } = useTranslation();
  if (!stats.length) return <p className="muted text-sm">{t("report.noStats")}</p>;
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="muted text-left text-xs uppercase">
          <th className="py-2 font-medium">{t("stats.speaker")}</th>
          <th className="py-2 font-medium">{t("stats.talkTime")}</th>
          <th className="w-1/3 py-2 font-medium">{t("stats.share")}</th>
          <th className="py-2 text-right font-medium">{t("stats.turns")}</th>
          <th className="py-2 text-right font-medium">{t("stats.questions")}</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-paper-3 dark:divide-ink-3">
        {[...stats].sort((a, b) => b.talkMs - a.talkMs).map((s) => (
          <tr key={s.speakerKey}>
            <td className="py-2 font-medium">{s.isSelf ? t("common.you") : s.name}</td>
            <td className="py-2 font-mono text-xs tabular-nums">{fmtDuration(s.talkMs)}</td>
            <td className="py-2">
              <div className="flex items-center gap-2">
                <div className="h-2 flex-1 overflow-hidden rounded-full bg-paper-3 dark:bg-ink-3">
                  <div className={cx("h-full rounded-full", s.isSelf ? "bg-amber" : "bg-slate-blue")} style={{ width: `${Math.round(s.share * 100)}%` }} />
                </div>
                <span className="w-10 text-right text-xs tabular-nums">{Math.round(s.share * 100)}%</span>
              </div>
            </td>
            <td className="py-2 text-right tabular-nums">{s.turns}</td>
            <td className="py-2 text-right tabular-nums">{s.questions}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function FollowupsView({ followups, onToggle, onReceipt }: { followups: FollowupDTO[]; onToggle?: (f: FollowupDTO) => void; onReceipt?: OnReceipt }) {
  const { t } = useTranslation();
  if (!followups.length) return <p className="muted text-sm">{t("report.noFollowups")}</p>;
  return (
    <ul className="space-y-2">
      {followups.map((f) => (
        <li key={f.id} className="flex items-start gap-3 text-sm">
          <input type="checkbox" className="mt-1 size-4 accent-amber" checked={f.done} disabled={!onToggle} onChange={() => onToggle?.(f)} />
          <div className={cx("flex-1", f.done && "line-through opacity-60")}>
            {f.text}
            {f.owner && <Badge tone="blue" className="ml-2">{f.owner}</Badge>}
            {f.due && <Badge className="ml-1">{f.due}</Badge>}
            <Receipt ids={f.segmentIds} onReceipt={onReceipt} />
          </div>
        </li>
      ))}
    </ul>
  );
}
