import { useEffect, useState } from "react";
import { useParams } from "react-router";
import { useTranslation } from "react-i18next";
import type { CardDTO, FollowupDTO, ReviewDoc, SegmentDTO, ShareSection, SpeakerStatDTO, SummaryDoc } from "@mera/shared";
import { api, errMsg } from "../lib/api";
import { ErrorBox, PageLoader } from "../components/ui";
import { Logo } from "../components/Logo";
import { SummaryView, ReviewView, StatsView, FollowupsView } from "../components/ReportViews";
import { Transcript } from "../components/Transcript";
import { fmtDate, fmtDuration } from "../lib/format";

interface PublicShare {
  title: string;
  startedAt: string | null;
  durationMs: number;
  sections: ShareSection[];
  summary?: SummaryDoc | null;
  review?: ReviewDoc | null;
  followups?: FollowupDTO[];
  stats?: SpeakerStatDTO[];
  segments?: SegmentDTO[];
  cards?: CardDTO[];
  agentName?: string | null;
  projectName?: string | null;
}

export function SharePage() {
  const { token } = useParams();
  const { t, i18n } = useTranslation();
  const [data, setData] = useState<PublicShare | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.get<PublicShare>(`/api/public/shares/${token}`).then(setData).catch((e) => setError(errMsg(e)));
  }, [token]);

  return (
    <div className="min-h-full bg-paper dark:bg-ink">
      <header className="border-b border-paper-3 px-6 py-3 dark:border-ink-3">
        <div className="mx-auto flex max-w-3xl items-center justify-between">
          <Logo />
          <span className="muted text-xs">{t("share.readOnly")}</span>
        </div>
      </header>
      <main className="mx-auto max-w-3xl space-y-10 px-6 py-8">
        {error ? (
          <ErrorBox message={t("share.unavailable", { error })} />
        ) : !data ? (
          <PageLoader />
        ) : (
          <>
            <div>
              <h1 className="text-2xl font-semibold">{data.summary?.title || data.title}</h1>
              <p className="muted flex flex-wrap gap-x-4 text-sm">
                <span>{fmtDate(data.startedAt, i18n.language)}</span>
                <span>{fmtDuration(data.durationMs)}</span>
                {data.projectName && <span>{data.projectName}</span>}
                {data.agentName && <span>{data.agentName}</span>}
              </p>
            </div>
            {data.summary && (
              <section>
                <h2 className="mb-4 text-lg font-semibold">{t("share.sections.summary")}</h2>
                <SummaryView summary={data.summary} />
              </section>
            )}
            {data.review && (
              <section>
                <h2 className="mb-4 text-lg font-semibold">{t("share.sections.review")}</h2>
                <ReviewView review={data.review} durationMs={data.durationMs} />
              </section>
            )}
            {data.followups && (
              <section>
                <h2 className="mb-4 text-lg font-semibold">{t("share.sections.followups")}</h2>
                <FollowupsView followups={data.followups} />
              </section>
            )}
            {data.stats && (
              <section>
                <h2 className="mb-4 text-lg font-semibold">{t("share.sections.stats")}</h2>
                <StatsView stats={data.stats} />
              </section>
            )}
            {data.segments && (
              <section>
                <h2 className="mb-4 text-lg font-semibold">{t("share.sections.transcript")}</h2>
                <Transcript segments={data.segments} speakers={[]} />
              </section>
            )}
            {data.cards && data.cards.length > 0 && (
              <section>
                <h2 className="mb-4 text-lg font-semibold">{t("share.sections.cards")}</h2>
                <ul className="space-y-2">
                  {data.cards.map((c) => (
                    <li key={c.id} className="surface p-3 text-sm">
                      <div className="font-medium">{c.title}</div>
                      <p className="muted">{c.body}</p>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}
