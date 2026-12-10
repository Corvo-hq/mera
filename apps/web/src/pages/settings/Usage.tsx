import { useTranslation } from "react-i18next";
import type { UsageDTO } from "@ravenote/shared";
import { api } from "../../lib/api";
import { useAsync } from "../../lib/useAsync";
import { ErrorBox, PageLoader } from "../../components/ui";
import { Section } from "./Section";

export function UsageSettings() {
  const { t } = useTranslation();
  const u = useAsync(() => api.get<UsageDTO>("/api/usage"));
  if (u.loading) return <PageLoader />;
  if (u.error || !u.data) return <ErrorBox message={u.error ?? "?"} />;
  const tiles = [
    { k: "meetings", v: u.data.meetings },
    { k: "minutes", v: Math.round(u.data.meetingMinutes) },
    { k: "summaries", v: u.data.summaries },
    { k: "reviews", v: u.data.reviews },
  ];
  return (
    <Section title={t("usage.title", { month: u.data.month })} description={t("usage.description")}>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {tiles.map((x) => (
          <div key={x.k} className="rounded-lg border border-paper-3 p-4 dark:border-ink-3">
            <div className="muted text-xs">{t(`usage.${x.k}`)}</div>
            <div className="mt-1 text-2xl font-semibold tabular-nums">{x.v.toLocaleString()}</div>
          </div>
        ))}
      </div>
    </Section>
  );
}
