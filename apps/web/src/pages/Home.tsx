import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import { CalendarDays, Video, Mic, Link2 } from "lucide-react";
import type { CalendarEventDTO, MeetingSummaryDTO } from "@ravenote/shared";
import { api, errMsg } from "../lib/api";
import { useMe } from "../lib/auth";
import { useAsync } from "../lib/useAsync";
import { Button, Empty, ErrorBox, PageLoader, Badge } from "../components/ui";
import { MeetingList } from "../components/MeetingList";
import { fmtDay, fmtTime } from "../lib/format";
import { Composer } from "../components/Composer";

export interface MeetingPrefill {
  title?: string;
  attendees?: string[];
  meetUrl?: string | null;
  googleEventId?: string | null;
  objective?: string;
  captureSource?: "tab+mic" | "mic";
  projectId?: string;
}

export function startForEvent(ev: CalendarEventDTO, nav: (to: string, opts: { state: MeetingPrefill }) => void) {
  if (ev.meetUrl) window.open(ev.meetUrl, "_blank", "noopener");
  nav("/meetings/new", {
    state: { title: ev.title, attendees: ev.attendees, meetUrl: ev.meetUrl, googleEventId: ev.id, captureSource: ev.meetUrl ? "tab+mic" : "mic" },
  });
}

export function HomePage() {
  const { t, i18n } = useTranslation();
  const me = useMe();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const recents = useAsync(() => api.get<MeetingSummaryDTO[]>("/api/meetings?limit=10"));
  const [google, setGoogle] = useState<{ configured: boolean; connected: boolean } | null>(null);
  const [events, setEvents] = useState<CalendarEventDTO[] | null>(null);
  const [evError, setEvError] = useState<string | null>(null);

  useEffect(() => {
    api
      .get<{ configured: boolean; connected: boolean }>("/api/google/status")
      .then((s) => {
        setGoogle(s);
        if (s.connected) api.get<CalendarEventDTO[]>("/api/google/events").then(setEvents).catch((e) => setEvError(errMsg(e)));
      })
      .catch(() => setGoogle({ configured: false, connected: false }));
  }, []);

  const hour = new Date().getHours();
  const greet = hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening";

  return (
    <div className="mx-auto max-w-5xl space-y-8 p-6">
      <div className="mx-auto max-w-3xl space-y-3 pt-6">
        <h1 className="text-center text-2xl font-semibold tracking-tight">{t(`home.greet_${greet}`, { name: me.user.name || me.user.username })}</h1>
        <p className="muted text-center text-sm">{t("home.subtitle")}</p>
        <Composer projectId={params.get("project")} autoFocus={params.has("compose") || params.has("project")} />
        <div className="flex justify-center">
          <button className="muted inline-flex items-center gap-1 text-xs hover:underline" onClick={() => nav("/meetings/new", { state: { captureSource: "mic" } satisfies MeetingPrefill })}>
            <Mic className="size-3.5" /> {t("home.inPerson")}
          </button>
        </div>
      </div>

      {!me.user.hasVoiceprint && (
        <div className="surface flex flex-wrap items-center gap-3 border-amber/50 p-4 text-sm">
          <Mic className="size-4 text-amber" />
          <span className="flex-1">{t("home.noVoiceprint")}</span>
          <Link to="/settings/recognition" className="font-medium underline">
            {t("home.enrollNow")}
          </Link>
        </div>
      )}

      <section>
        <h2 className="mb-3 flex items-center gap-2 font-semibold">
          <CalendarDays className="size-4" /> {t("home.upcoming")}
        </h2>
        {google === null ? (
          <PageLoader />
        ) : !google.connected ? (
          <Empty
            icon={<Video className="size-8" />}
            title={t("home.connectGoogleTitle")}
            hint={google.configured ? t("home.connectGoogleHint") : t("home.configureGoogleHint")}
            action={
              google.configured ? (
                <a href="/api/google/connect" className="inline-flex items-center gap-1 rounded-lg bg-ink px-3 py-2 text-sm font-medium text-paper dark:bg-paper dark:text-ink">
                  <Link2 className="size-4" /> {t("integrations.connectGoogle")}
                </a>
              ) : (
                <Link to="/settings/providers" className="text-sm font-medium underline">
                  {t("home.openSettings")}
                </Link>
              )
            }
          />
        ) : evError ? (
          <ErrorBox message={evError} />
        ) : events === null ? (
          <PageLoader />
        ) : events.length === 0 ? (
          <Empty title={t("home.noEvents")} />
        ) : (
          <ul className="surface divide-y divide-paper-3 dark:divide-ink-3">
            {events.map((ev) => (
              <li key={ev.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="w-28 text-xs">
                  <div className="font-medium">{fmtDay(ev.start, i18n.language)}</div>
                  <div className="muted">
                    {fmtTime(ev.start, i18n.language)}–{fmtTime(ev.end, i18n.language)}
                  </div>
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{ev.title}</div>
                  <div className="muted truncate text-xs">{ev.attendees.slice(0, 5).join(", ")}</div>
                </div>
                {ev.meetUrl ? <Badge tone="blue">Google Meet</Badge> : <Badge>{t("home.noMeetLink")}</Badge>}
                <Button size="sm" variant="accent" onClick={() => startForEvent(ev, nav)}>
                  {t("home.startForEvent")}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2 className="mb-3 font-semibold">{t("home.recent")}</h2>
        {recents.loading ? (
          <PageLoader />
        ) : recents.error ? (
          <ErrorBox message={recents.error} />
        ) : !recents.data?.length ? (
          <Empty title={t("home.noMeetings")} hint={t("home.noMeetingsHint")} action={<Button variant="accent" onClick={() => nav("/meetings/new")}>{t("nav.newMeeting")}</Button>} />
        ) : (
          <div className="surface overflow-hidden">
            <MeetingList meetings={recents.data} />
          </div>
        )}
      </section>
    </div>
  );
}
