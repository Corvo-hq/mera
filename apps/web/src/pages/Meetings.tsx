import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Search } from "lucide-react";
import type { MeetingSummaryDTO } from "@ravenote/shared";
import { api } from "../lib/api";
import { useAsync } from "../lib/useAsync";
import { Empty, ErrorBox, PageLoader } from "../components/ui";
import { MeetingList } from "../components/MeetingList";

export function MeetingsPage() {
  const { t } = useTranslation();
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  const list = useAsync(() => api.get<MeetingSummaryDTO[]>(`/api/meetings?limit=200&q=${encodeURIComponent(query)}`), [query]);
  return (
    <div className="mx-auto max-w-5xl space-y-5 p-6">
      <h1 className="text-2xl font-semibold">{t("nav.meetings")}</h1>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setQuery(q);
        }}
        className="relative"
      >
        <Search className="muted absolute left-3 top-2.5 size-4" />
        <input className="input pl-9" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("meetings.search")} />
      </form>
      {list.loading ? <PageLoader /> : list.error ? <ErrorBox message={list.error} /> : !list.data?.length ? <Empty title={t("home.noMeetings")} /> : <div className="surface overflow-hidden"><MeetingList meetings={list.data} /></div>}
    </div>
  );
}
