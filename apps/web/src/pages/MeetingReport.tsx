import { useCallback, useEffect, useState } from "react";
import { ReportError } from "../components/ReportError";
import { Link, useNavigate, useParams } from "react-router";
import { useTranslation } from "react-i18next";
import { Sparkles, RefreshCw, FileDown, Share2, Users, Copy, Trash2, History, Radio, Target, FileText, Clock, Download, ChevronRight, ClipboardCopy } from "lucide-react";
import { Popover } from "../components/Popover";
import {
  SHARE_SECTIONS,
  SHARE_EXPIRY_DAYS,
  type ExportSection,
  type CardDTO,
  type FollowupDTO,
  type MeetingDTO,
  type ReportDTO,
  type SegmentDTO,
  type ShareLinkDTO,
  type ShareSection,
  type SpeakerAssignment,
} from "@mera/shared";
import { api, errMsg } from "../lib/api";
import { useMe } from "../lib/auth";
import { useToast } from "../lib/toast";
import { emit } from "../lib/data";
import { Badge, Button, Empty, ErrorBox, Modal, PageLoader, Spinner, Tabs } from "../components/ui";
import { Transcript, jumpToSegment, resolveSpeaker } from "../components/Transcript";
import { SummaryView, ReviewView, StatsView, FollowupsView } from "../components/ReportViews";
import { SpeakerDialog, type RelabelValue } from "../components/SpeakerDialog";
import { SpeakerPanel } from "../components/SpeakerPanel";
import { CardIcon } from "../components/CardIcon";
import { fmtDate, fmtDuration } from "../lib/format";

type Tab = "summary" | "review" | "speakers" | "followups" | "transcript" | "cards";

export function MeetingReportPage() {
  const { id } = useParams();
  const { t, i18n } = useTranslation();
  const me = useMe();
  const nav = useNavigate();
  const toast = useToast();
  const [meeting, setMeeting] = useState<MeetingDTO | null>(null);
  const [report, setReport] = useState<ReportDTO | null>(null);
  const [segments, setSegments] = useState<SegmentDTO[]>([]);
  const [speakers, setSpeakers] = useState<SpeakerAssignment[]>([]);
  const [cards, setCards] = useState<CardDTO[]>([]);
  const [tab, setTab] = useState<Tab>("summary");
  const [highlight, setHighlight] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [focusOpen, setFocusOpen] = useState(false);
  const [focus, setFocus] = useState("");
  const [shareOpen, setShareOpen] = useState(false);
  const [relabel, setRelabel] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const [m, tr, r] = await Promise.all([
        api.get<MeetingDTO>(`/api/meetings/${id}`),
        api.get<{ segments: SegmentDTO[]; speakers: SpeakerAssignment[]; cards: CardDTO[] }>(`/api/meetings/${id}/transcript`),
        api.get<ReportDTO>(`/api/meetings/${id}/report`),
      ]);
      setMeeting(m);
      setSegments(tr.segments);
      setSpeakers(tr.speakers);
      setCards(tr.cards);
      setReport(r);
      if (!r.summary && r.status !== "generating") setTab(tr.segments.length ? "transcript" : "summary");
    } catch (e) {
      setError(errMsg(e));
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  // poll while the report is being written
  useEffect(() => {
    if (report?.status !== "generating") return;
    const iv = setInterval(async () => {
      try {
        const r = await api.get<ReportDTO>(`/api/meetings/${id}/report`);
        setReport(r);
        if (r.status === "ready") {
          setTab((cur) => (cur === "transcript" ? "summary" : cur));
          emit("meetings");
        }
      } catch {
        /* keep polling */
      }
    }, 2500);
    return () => clearInterval(iv);
  }, [report?.status, id]);

  async function generate(withFocus?: string) {
    setBusy("generate");
    try {
      const r = await api.post<ReportDTO>(`/api/meetings/${id}/report`, withFocus ? { focus: withFocus } : {});
      setReport(r);
      setFocusOpen(false);
      setFocus("");
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setBusy(null);
    }
  }

  async function copySummary() {
    try {
      const res = await fetch(`/api/meetings/${id}/export.md?sections=summary`);
      await navigator.clipboard.writeText(await res.text());
      toast(t("common.copied"));
    } catch (e) {
      toast(errMsg(e), "error");
    }
  }

  async function restore(versionId: string) {
    try {
      setReport(await api.post<ReportDTO>(`/api/meetings/${id}/report/restore`, { versionId }));
    } catch (e) {
      toast(errMsg(e), "error");
    }
  }

  async function toggleFollowup(f: FollowupDTO) {
    setReport((r) => (r ? { ...r, followups: r.followups.map((x) => (x.id === f.id ? { ...x, done: !x.done } : x)) } : r));
    try {
      await api.patch(`/api/followups/${f.id}`, { done: !f.done });
    } catch (e) {
      toast(errMsg(e), "error");
      void load();
    }
  }

  async function importParticipants() {
    setBusy("import");
    try {
      const r = await api.post<{ attendees: string[] }>(`/api/meetings/${id}/google/participants`);
      toast(t("report.importedParticipants", { n: r.attendees.length }));
      void load();
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setBusy(null);
    }
  }

  async function deleteMeeting() {
    if (!confirm(t("report.confirmDelete"))) return;
    await api.del(`/api/meetings/${id}`);
    emit("meetings");
    nav("/meetings");
  }

  function onReceipt(ids: string[]) {
    setHighlight(new Set(ids));
    setTab("transcript");
    setTimeout(() => jumpToSegment(ids[0]), 80);
  }

  function onJumpMs(ms: number) {
    const seg = segments.find((s) => s.endMs >= ms) ?? segments[segments.length - 1];
    if (seg) onReceipt([seg.id]);
  }

  async function saveRelabel(v: RelabelValue) {
    const s = await api.post<SpeakerAssignment[]>(`/api/meetings/${id}/speakers`, v);
    setSpeakers(s);
  }

  if (error) return <div className="p-6"><ErrorBox message={error} /></div>;
  if (!meeting || !report) return <PageLoader />;

  const canEdit = meeting.canEdit;
  const live = meeting.status === "live" || meeting.status === "paused" || meeting.status === "draft";
  const relabelSeg = relabel ? segments.find((s) => s.speakerLabel === relabel) : undefined;
  const relabelInfo = relabelSeg ? resolveSpeaker(relabelSeg, speakers) : null;
  const generating = report.status === "generating";

  return (
    <div className="mx-auto max-w-5xl space-y-5 p-6">
      <header className="space-y-3">
        <nav aria-label="breadcrumb" className="muted flex items-center gap-1 text-xs">
          {meeting.projectId ? <Link to={`/projects/${meeting.projectId}`} className="hover:underline">{meeting.projectName}</Link> : <Link to="/meetings" className="hover:underline">{t("nav.meetings")}</Link>}
          <ChevronRight className="size-3" />
          <span className="max-w-xs truncate">{report.summary?.title || meeting.title || t("meeting.untitled")}</span>
          <ChevronRight className="size-3" />
          <span>{t(`report.tabs.${tab}`)}</span>
        </nav>
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-0 flex-1">
            <h1 className="text-2xl font-semibold tracking-tight">{report.summary?.title || meeting.title || t("meeting.untitled")}</h1>
            <div className="muted mt-1 flex flex-wrap items-center gap-3 text-xs">
              <span className="flex items-center gap-1"><Clock className="size-3" />{fmtDate(meeting.startedAt ?? meeting.createdAt, i18n.language)} · {fmtDuration(meeting.durationMs)}</span>
              {meeting.projectId && <Link to={`/projects/${meeting.projectId}`}><Badge tone="blue">{meeting.projectName}</Badge></Link>}
              {meeting.attendees.length > 0 && <span className="flex items-center gap-1"><Users className="size-3" />{meeting.attendees.slice(0, 6).join(", ")}</span>}
            </div>
            {meeting.objective && meeting.objective.trim() !== (report.summary?.title || meeting.title || "").trim() && (
              <p className="mt-2 flex items-start gap-1.5 text-sm"><Target className="mt-0.5 size-3.5 shrink-0 opacity-60" />{meeting.objective}</p>
            )}
          </div>
          {live && (
            <Button variant="accent" onClick={() => nav(`/meetings/${id}/live`)}>
              <Radio className="size-4" /> {t("report.backToLive")}
            </Button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2 border-t border-paper-3 pt-3 dark:border-ink-3">
          {canEdit && !live && (
            report.summary ? (
              <Button size="sm" variant="secondary" onClick={() => setFocusOpen(true)} disabled={generating}>
                <RefreshCw className="size-3.5" /> {t("report.regenerate")}
              </Button>
            ) : (
              <Button size="sm" variant="accent" onClick={() => generate()} loading={busy === "generate"} disabled={generating || segments.length === 0}>
                <Sparkles className="size-3.5" /> {t("report.generate")}
              </Button>
            )
          )}
          {report.versions.length > 1 && (
            <label className="flex items-center gap-1 text-xs">
              <History className="size-3.5 opacity-60" />
              <select className="input py-1 text-xs" value={report.version?.id ?? ""} onChange={(e) => restore(e.target.value)} disabled={!canEdit}>
                {report.versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    {t("report.versionLabel", { n: v.version, date: fmtDate(v.createdAt, i18n.language) })}{v.focus ? ` · ${v.focus.slice(0, 30)}` : ""}
                  </option>
                ))}
              </select>
            </label>
          )}
          <Button size="sm" variant="secondary" onClick={copySummary} disabled={!report.summary}>
            <ClipboardCopy className="size-3.5" /> {t("report.copy")}
          </Button>
          <DownloadMenu meetingId={id!} />
          {canEdit && (
            <Button size="sm" variant="secondary" onClick={() => setShareOpen(true)}>
              <Share2 className="size-3.5" /> {t("share.button")}
            </Button>
          )}
          {canEdit && meeting.meetUrl && (
            <Button size="sm" variant="secondary" onClick={importParticipants} loading={busy === "import"}>
              <Users className="size-3.5" /> {t("report.importParticipants")}
            </Button>
          )}
          {canEdit && (
            <Button size="sm" variant="ghost" className="ml-auto text-red-600" onClick={deleteMeeting}>
              <Trash2 className="size-3.5" /> {t("common.delete")}
            </Button>
          )}
        </div>
      </header>

      {generating && (
        <div className="surface flex items-center gap-3 p-4 text-sm">
          <Spinner /> {t("report.generating")}
        </div>
      )}
      {report.status === "failed" && <ReportError error={report.error} />}

      <Tabs<Tab>
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "summary", label: t("report.tabs.summary") },
          { id: "review", label: t("report.tabs.review") },
          { id: "speakers", label: t("report.tabs.speakers") },
          { id: "followups", label: t("report.tabs.followups") },
          { id: "transcript", label: t("report.tabs.transcript") },
          { id: "cards", label: t("report.tabs.cards") },
        ]}
      />

      <div className="pb-16">
        {tab === "summary" &&
          (report.summary ? <SummaryView summary={report.summary} onReceipt={onReceipt} /> : <Empty icon={<FileText className="size-8" />} title={t("report.noSummary")} hint={segments.length ? t("report.noSummaryHint") : t("report.noTranscriptHint")} />)}
        {tab === "review" &&
          (report.review ? <ReviewView review={report.review} durationMs={meeting.durationMs} onReceipt={onReceipt} onJumpMs={onJumpMs} /> : <Empty title={t("report.noReview")} hint={t("report.noSummaryHint")} />)}
        {tab === "speakers" && (
          <div className="space-y-6">
            <SpeakerPanel meeting={meeting} segments={segments} speakers={speakers} onRename={setRelabel} onChanged={load} />
            <StatsView stats={report.stats} />
          </div>
        )}
        {tab === "followups" && <FollowupsView followups={report.followups} onToggle={canEdit ? toggleFollowup : undefined} onReceipt={onReceipt} />}
        {tab === "transcript" &&
          (segments.length ? (
            <>
              {canEdit && <p className="muted mb-4 text-xs">{t("speakers.clickHint")}</p>}
              <Transcript segments={segments} speakers={speakers} highlight={highlight} onSpeakerClick={canEdit ? setRelabel : undefined} />
            </>
          ) : (
            <Empty title={t("report.noTranscript")} />
          ))}
        {tab === "cards" &&
          (cards.length ? (
            <ul className="grid gap-3 sm:grid-cols-2">
              {cards.map((c) => (
                <li key={c.id} className="surface p-3">
                  <div className="mb-1 flex items-center gap-2 text-xs">
                    <CardIcon type={c.type} />
                    <span className="muted uppercase">{t(`cards.${c.type}`)}</span>
                  </div>
                  <div className="text-sm font-medium">{c.title}</div>
                  <p className="mt-1 whitespace-pre-wrap text-sm">{c.body}</p>
                  {c.triggerSegmentId && (
                    <button className="muted mt-2 text-xs underline" onClick={() => onReceipt([c.triggerSegmentId!])}>
                      {t("live.jumpToLine")}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <Empty title={t("report.noCards")} />
          ))}
      </div>

      <Modal open={focusOpen} onClose={() => setFocusOpen(false)} title={t("report.differentRead")}>
        <div className="space-y-3">
          <p className="muted text-sm">{t("report.differentReadHint")}</p>
          <textarea className="input min-h-24" value={focus} onChange={(e) => setFocus(e.target.value)} placeholder={t("report.focusPlaceholder")} />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => generate()} loading={busy === "generate" && !focus}>
              {t("report.regenerateSame")}
            </Button>
            <Button variant="primary" onClick={() => generate(focus.trim())} disabled={!focus.trim()} loading={busy === "generate" && !!focus}>
              <Sparkles className="size-4" /> {t("report.regenerateFocus")}
            </Button>
          </div>
        </div>
      </Modal>

      {shareOpen && <ShareDialog meetingId={id!} hasCards={cards.length > 0} onClose={() => setShareOpen(false)} />}
      {relabel && (
        <SpeakerDialog open speakerLabel={relabel} currentName={relabelInfo?.name ?? relabel} currentRole={relabelInfo?.role ?? null} onClose={() => setRelabel(null)} onSave={saveRelabel} />
      )}
      {me.workspace.role === "viewer" && <p className="muted text-xs">{t("errors.viewerReadOnly")}</p>}
    </div>
  );
}

/** Download: pick parts, then Word or Markdown. */
function DownloadMenu({ meetingId }: { meetingId: string }) {
  const { t } = useTranslation();
  const [parts, setParts] = useState<ExportSection[]>(["summary", "review"]);
  const q = `sections=${parts.join(",")}`;
  return (
    <Popover
      trigger={() => (
        <span className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-paper-3 px-2.5 py-1 text-xs font-medium hover:bg-paper-2 dark:border-ink-3 dark:hover:bg-ink-3">
          <Download className="size-3.5" /> {t("report.download")}
        </span>
      )}
    >
      {(close) => (
        <div className="w-56 p-1.5">
          <div className="label px-1">{t("report.include")}</div>
          {(["summary", "review", "transcript"] as ExportSection[]).map((p) => (
            <label key={p} className="flex items-center gap-2 rounded px-1 py-1 text-sm">
              <input type="checkbox" checked={parts.includes(p)} onChange={(e) => setParts((cur) => (e.target.checked ? [...cur, p] : cur.filter((x) => x !== p)))} />
              {t(`report.tabs.${p}`)}
            </label>
          ))}
          <div className="mt-2 grid grid-cols-2 gap-1.5">
            {(["docx", "md"] as const).map((ext) => (
              <a
                key={ext}
                href={parts.length ? `/api/meetings/${meetingId}/export.${ext}?${q}` : undefined}
                onClick={close}
                aria-disabled={!parts.length}
                className={`inline-flex items-center justify-center gap-1 rounded-lg border border-paper-3 px-2 py-1.5 text-xs font-medium hover:bg-paper-2 dark:border-ink-3 dark:hover:bg-ink-3 ${parts.length ? "" : "pointer-events-none opacity-50"}`}
              >
                <FileDown className="size-3.5" /> {ext === "docx" ? "Word (.docx)" : "Markdown (.md)"}
              </a>
            ))}
          </div>
        </div>
      )}
    </Popover>
  );
}

function ShareDialog({ meetingId, hasCards, onClose }: { meetingId: string; hasCards: boolean; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const [sections, setSections] = useState<ShareSection[]>(["summary", "review", "followups"]);
  const [expiresDays, setExpiresDays] = useState<number | null>(30);
  const [links, setLinks] = useState<ShareLinkDTO[] | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.get<ShareLinkDTO[]>(`/api/meetings/${meetingId}/shares`).then(setLinks).catch(() => setLinks([]));
  }, [meetingId]);

  const urlFor = (l: ShareLinkDTO) => l.url || `${location.origin}/share/${l.token}`;

  async function create() {
    setBusy(true);
    try {
      const l = await api.post<ShareLinkDTO>(`/api/meetings/${meetingId}/shares`, { sections, expiresDays });
      setLinks((x) => [l, ...(x ?? [])]);
      await navigator.clipboard?.writeText(urlFor(l)).catch(() => {});
      toast(t("share.created"));
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setBusy(false);
    }
  }

  async function revoke(l: ShareLinkDTO) {
    await api.del(`/api/shares/${l.id}`);
    setLinks((x) => (x ?? []).map((y) => (y.id === l.id ? { ...y, revokedAt: new Date().toISOString() } : y)));
  }

  return (
    <Modal open onClose={onClose} title={t("share.title")} wide>
      <div className="space-y-4">
        <p className="muted text-sm">{t("share.hint")}</p>
        <div className="flex flex-wrap gap-3">
          {SHARE_SECTIONS.map((s) => (
            <label key={s} className={`flex items-center gap-1.5 text-sm ${s === "cards" && !hasCards ? "opacity-50" : ""}`}>
              <input type="checkbox" disabled={s === "cards" && !hasCards} checked={sections.includes(s)} onChange={(e) => setSections((xs) => (e.target.checked ? [...xs, s] : xs.filter((x) => x !== s)))} />
              {t(`share.sections.${s}`)}
            </label>
          ))}
        </div>
        <label className="flex items-center gap-2 text-sm">
          {t("share.expires")}
          <select className="input w-auto py-1" value={expiresDays ?? "never"} onChange={(e) => setExpiresDays(e.target.value === "never" ? null : Number(e.target.value))}>
            {SHARE_EXPIRY_DAYS.map((d) => (
              <option key={String(d)} value={d ?? "never"}>
                {d ? t("share.days", { n: d }) : t("share.never")}
              </option>
            ))}
          </select>
        </label>
        <p className="muted text-xs">{t("share.snapshotNote")}</p>
        <Button variant="primary" onClick={create} loading={busy} disabled={!sections.length}>
          <Share2 className="size-4" /> {t("share.create")}
        </Button>
        <div>
          <div className="label">{t("share.existing")}</div>
          {links === null ? (
            <Spinner />
          ) : links.length === 0 ? (
            <p className="muted text-sm">{t("share.none")}</p>
          ) : (
            <ul className="space-y-2">
              {links.map((l) => (
                <li key={l.id} className="flex flex-wrap items-center gap-2 text-sm">
                  <code className="min-w-0 flex-1 truncate rounded bg-paper-2 px-2 py-1 text-xs dark:bg-ink-3">{urlFor(l)}</code>
                  <span className="muted text-xs">{l.sections.map((s) => t(`share.sections.${s}`)).join(", ")}</span>
                  <span className="muted text-xs">{fmtDate(l.createdAt, i18n.language)}</span>
                  <span className="muted text-xs">{l.expiresAt ? t("share.expiresOn", { date: fmtDate(l.expiresAt, i18n.language) }) : t("share.never")}</span>
                  {l.revokedAt ? (
                    <Badge tone="red">{t("share.revoked")}</Badge>
                  ) : (
                    <>
                      <Button size="sm" variant="ghost" onClick={() => navigator.clipboard?.writeText(urlFor(l)).then(() => toast(t("common.copied")))}>
                        <Copy className="size-3.5" />
                      </Button>
                      <Button size="sm" variant="ghost" className="text-red-600" onClick={() => revoke(l)}>
                        {t("share.revoke")}
                      </Button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
        <p className="muted text-xs">{t("share.warning")}</p>
      </div>
    </Modal>
  );
}
