import { Link } from "react-router";
import { useTranslation } from "react-i18next";
import { Radio, FileText, Clock } from "lucide-react";
import type { MeetingSummaryDTO } from "@ravenote/shared";
import { fmtDate, fmtDuration } from "../lib/format";
import { Badge } from "./ui";

export function MeetingList({ meetings }: { meetings: MeetingSummaryDTO[] }) {
  const { t, i18n } = useTranslation();
  return (
    <ul className="divide-y divide-paper-3 dark:divide-ink-3">
      {meetings.map((m) => {
        const live = m.status === "live" || m.status === "paused";
        return (
          <li key={m.id}>
            <Link to={live ? `/meetings/${m.id}/live` : `/meetings/${m.id}`} className="flex items-center gap-3 px-3 py-3 hover:bg-paper-2 dark:hover:bg-ink-3/50">
              {live ? <Radio className="size-4 text-red-500" /> : <FileText className="size-4 opacity-50" />}
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{m.title || t("meeting.untitled")}</div>
                <div className="muted truncate text-xs">{m.objective}</div>
              </div>
              {m.projectName && <Badge tone="blue">{m.projectName}</Badge>}
              {live && <Badge tone="red">{t(`meeting.status.${m.status}`)}</Badge>}
              {m.status === "draft" && <Badge>{t("meeting.status.draft")}</Badge>}
              <span className="muted hidden w-36 text-right text-xs sm:block">{fmtDate(m.startedAt ?? m.createdAt, i18n.language)}</span>
              <span className="muted hidden w-16 items-center justify-end gap-1 text-xs tabular-nums sm:flex">
                <Clock className="size-3" />
                {fmtDuration(m.durationMs)}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
