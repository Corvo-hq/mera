import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Fingerprint, Merge, Pause, Pencil, Play, RefreshCw, Sparkles, Trash2 } from "lucide-react";
import type { MeetingDTO, MeetingSpeakerDTO, SegmentDTO, SpeakerAssignment, VoiceLibraryEntryDTO } from "@mera/shared";
import { api, errMsg } from "../lib/api";
import { useToast } from "../lib/toast";
import { fmtDate, fmtDuration } from "../lib/format";
import { Badge, Button, Field, Modal, Spinner } from "./ui";
import { speakerColor } from "./Transcript";

/** Display info for one speaker label: the saved assignment, else the name the transcript shows. */
function info(label: string, speakers: SpeakerAssignment[], segments: SegmentDTO[]) {
  const a = speakers.find((s) => s.speakerLabel === label);
  const seg = segments.find((s) => s.speakerLabel === label);
  return { name: a?.displayName ?? seg?.speakerName ?? label, key: a?.speakerKey ?? seg?.speakerKey ?? `spk:${label}`, source: a?.source ?? null, score: a?.score ?? null, isSelf: a?.isSelf ?? false };
}

/**
 * "Who spoke": the speakers the post-meeting analysis found, how each was identified (voiceprint,
 * AI guess with its evidence, or unknown), clips to listen to, and the corrections: rename, confirm
 * a guess, merge two speakers, save a voice to the library.
 */
export function SpeakerPanel({
  meeting,
  segments,
  speakers,
  onRename,
  onChanged,
}: {
  meeting: MeetingDTO;
  segments: SegmentDTO[];
  speakers: SpeakerAssignment[];
  onRename: (label: string) => void;
  onChanged: () => Promise<void> | void;
}) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const [list, setList] = useState<MeetingSpeakerDTO[] | null>(null);
  const [running, setRunning] = useState(meeting.analysis.status === "running");
  const [playing, setPlaying] = useState<string | null>(null);
  const [merge, setMerge] = useState<string | null>(null);
  const [save, setSave] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const canEdit = meeting.canEdit;
  const hasAudio = meeting.audio.state === "kept" || meeting.audio.state === "recording";

  async function load() {
    try {
      const r = await api.get<{ speakers: MeetingSpeakerDTO[]; running: boolean }>(`/api/meetings/${meeting.id}/speakers/analysis`);
      setList(r.speakers);
      setRunning(r.running);
      return r.running;
    } catch {
      setList([]);
      return false;
    }
  }
  useEffect(() => {
    void load();
    return () => audio.current?.pause();
  }, [meeting.id]);
  // while the analysis runs, check back every few seconds
  useEffect(() => {
    if (!running) return;
    const iv = setInterval(async () => {
      if (!(await load())) {
        clearInterval(iv);
        await onChanged();
      }
    }, 2500);
    return () => clearInterval(iv);
  }, [running]);

  function play(key: string, startMs: number, endMs: number) {
    audio.current?.pause();
    if (playing === key) return setPlaying(null);
    const a = new Audio(`/api/meetings/${meeting.id}/audio/clip?start=${startMs}&end=${endMs}`);
    a.onended = () => setPlaying(null);
    a.onerror = () => {
      setPlaying(null);
      toast(t("speakerPanel.clipGone"), "error");
    };
    audio.current = a;
    setPlaying(key);
    void a.play();
  }

  async function act(fn: () => Promise<unknown>, ok?: string) {
    try {
      await fn();
      await load();
      await onChanged();
      if (ok) toast(ok);
    } catch (e) {
      toast(errMsg(e), "error");
    }
  }

  async function reanalyze() {
    await act(() => api.post(`/api/meetings/${meeting.id}/speakers/analyze`, {}));
    setRunning(true);
  }

  async function deleteAudio() {
    if (!confirm(t("speakerPanel.deleteAudioConfirm"))) return;
    await act(() => api.del(`/api/meetings/${meeting.id}/audio`), t("speakerPanel.audioDeleted"));
  }

  const status = meeting.analysis.status;
  if (status === "none" && !list?.length)
    return (
      <div className="surface muted p-4 text-sm">
        {t("speakerPanel.none")} <a className="text-amber-dark underline" href="/settings/recognition#analysis">{t("speakerPanel.turnOn")}</a>
      </div>
    );

  return (
    <section className="space-y-3" aria-label={t("speakerPanel.title")}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="font-semibold">{t("speakerPanel.title")}</h2>
        {running ? (
          <Badge tone="amber">
            <Spinner className="size-3" /> {t("speakerPanel.running")}
          </Badge>
        ) : status === "failed" ? (
          <Badge tone="red">{t(`speakerPanel.failed.${meeting.analysis.error === "NO_AUDIO" ? "noAudio" : "other"}`)}</Badge>
        ) : null}
        <span className="muted ml-auto text-xs">
          {meeting.audio.state === "kept"
            ? meeting.audio.expiresAt
              ? t("speakerPanel.audioUntil", { date: fmtDate(meeting.audio.expiresAt.replace(" ", "T") + "Z", i18n.language) })
              : t("speakerPanel.audioKept")
            : meeting.audio.state === "deleted"
              ? t("speakerPanel.audioDeletedState")
              : null}
        </span>
        {canEdit && hasAudio && (
          <>
            <Button size="sm" variant="ghost" onClick={reanalyze} disabled={running}>
              <RefreshCw className="size-3.5" /> {t("speakerPanel.reanalyze")}
            </Button>
            <Button size="sm" variant="ghost" onClick={deleteAudio} className="text-red-600">
              <Trash2 className="size-3.5" /> {t("speakerPanel.deleteAudio")}
            </Button>
          </>
        )}
      </div>

      {!list ? (
        <Spinner />
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {list.map((sp) => {
            const who = info(sp.speakerLabel, speakers, segments);
            const guess = sp.guess;
            return (
              <li key={sp.speakerLabel} className="surface space-y-2.5 p-4" data-testid="speaker-card">
                <div className="flex items-start gap-2.5">
                  <span className="mt-1 size-3 shrink-0 rounded-full" style={{ background: speakerColor(who.key) }} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium">{who.name}</span>
                      <SourceBadge source={who.source} score={who.score} isSelf={who.isSelf} />
                    </div>
                    <div className="muted text-xs">
                      {fmtDuration(sp.talkMs)} · {t("speakerPanel.turns", { n: sp.turns })}
                    </div>
                  </div>
                  {canEdit && (
                    <button className="rounded p-1.5 opacity-70 hover:bg-paper-2 hover:opacity-100 dark:hover:bg-ink-3" title={t("speakerPanel.rename")} aria-label={t("speakerPanel.rename")} onClick={() => onRename(sp.speakerLabel)}>
                      <Pencil className="size-4" />
                    </button>
                  )}
                </div>

                {sp.clips.length > 0 && hasAudio && (
                  <div className="flex flex-wrap gap-1.5">
                    {sp.clips.map((c, i) => {
                      const k = `${sp.speakerLabel}:${i}`;
                      return (
                        <button
                          key={k}
                          className="flex items-center gap-1 rounded-full border border-paper-3 px-2.5 py-1 text-xs hover:bg-paper-2 dark:border-ink-3 dark:hover:bg-ink-3"
                          onClick={() => play(k, c.startMs, c.endMs)}
                          aria-label={t("speakerPanel.listen", { n: i + 1 })}
                        >
                          {playing === k ? <Pause className="size-3" /> : <Play className="size-3" />}
                          {fmtDuration(c.startMs)}
                        </button>
                      );
                    })}
                  </div>
                )}

                {guess && who.source !== "manual" && who.source !== "voiceprint" && (
                  <div className="rounded-lg bg-paper-2 p-2.5 text-xs dark:bg-ink-3">
                    <div className="mb-1 flex items-center gap-1 font-medium">
                      <Sparkles className="size-3.5 text-amber-dark" />
                      {guess.name ? t("speakerPanel.guess", { name: guess.name, pct: Math.round(guess.confidence * 100) }) : t("speakerPanel.noGuess")}
                    </div>
                    {guess.evidence.map((e, i) => (
                      <p key={i} className="muted">
                        <span className="tabular-nums">{fmtDuration(e.atMs)}</span> 「{e.quote}」
                      </p>
                    ))}
                  </div>
                )}

                {canEdit && (
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {who.source === "ai-guess" && (
                      <Button size="sm" variant="secondary" onClick={() => act(() => api.post(`/api/meetings/${meeting.id}/speakers/${sp.speakerLabel}/confirm`, {}), t("speakerPanel.confirmed"))}>
                        <Check className="size-3.5" /> {t("speakerPanel.confirm")}
                      </Button>
                    )}
                    {meeting.isOwner && (
                      <Button size="sm" variant="secondary" disabled={!sp.hasEmbedding} title={sp.hasEmbedding ? undefined : t("speakerPanel.tooLittle")} onClick={() => setSave(sp.speakerLabel)}>
                        <Fingerprint className="size-3.5" /> {t("speakerPanel.saveVoice")}
                      </Button>
                    )}
                    {list.length > 1 && (
                      <Button size="sm" variant="ghost" onClick={() => setMerge(sp.speakerLabel)}>
                        <Merge className="size-3.5" /> {t("speakerPanel.merge")}
                      </Button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {merge && list && (
        <MergeDialog
          from={merge}
          options={list.filter((s) => s.speakerLabel !== merge).map((s) => ({ label: s.speakerLabel, name: info(s.speakerLabel, speakers, segments).name }))}
          fromName={info(merge, speakers, segments).name}
          onClose={() => setMerge(null)}
          onMerge={(into) => act(() => api.post(`/api/meetings/${meeting.id}/speakers/merge`, { from: merge, into }), t("speakerPanel.merged"))}
        />
      )}
      {save && (
        <SaveVoiceDialog
          meetingId={meeting.id}
          label={save}
          suggested={list?.find((s) => s.speakerLabel === save)?.guess?.name ?? ""}
          currentName={info(save, speakers, segments).name}
          onClose={() => setSave(null)}
          onSaved={() => act(async () => {}, t("speakerPanel.saved"))}
        />
      )}
    </section>
  );
}

function SourceBadge({ source, score, isSelf }: { source: string | null; score: number | null; isSelf: boolean }) {
  const { t } = useTranslation();
  if (isSelf && source !== "ai-guess") return <Badge tone="green">{t("common.me")}</Badge>;
  if (source === "voiceprint") return <Badge tone="green">{t("speakerPanel.byVoice", { pct: Math.round((score ?? 0) * 100) })}</Badge>;
  if (source === "ai-guess") return <Badge tone="amber">{t("speakerPanel.byAi", { pct: Math.round((score ?? 0) * 100) })}</Badge>;
  if (source === "manual") return <Badge tone="blue">{t("speakerPanel.byYou")}</Badge>;
  // the name already says "Unknown n"; no badge needed
  return null;
}

function MergeDialog({ from, fromName, options, onClose, onMerge }: { from: string; fromName: string; options: { label: string; name: string }[]; onClose: () => void; onMerge: (into: string) => Promise<void> }) {
  const { t } = useTranslation();
  const [into, setInto] = useState(options[0]?.label ?? "");
  const [busy, setBusy] = useState(false);
  return (
    <Modal open onClose={onClose} title={t("speakerPanel.mergeTitle", { name: fromName })}>
      <div className="space-y-3">
        <p className="muted text-xs">{t("speakerPanel.mergeHint")}</p>
        <Field label={t("speakerPanel.mergeInto")}>
          <select className="input" value={into} onChange={(e) => setInto(e.target.value)} data-from={from}>
            {options.map((o) => (
              <option key={o.label} value={o.label}>
                {o.name}
              </option>
            ))}
          </select>
        </Field>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={async () => {
              setBusy(true);
              await onMerge(into);
              setBusy(false);
              onClose();
            }}
          >
            {t("speakerPanel.merge")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function SaveVoiceDialog({ meetingId, label, suggested, currentName, onClose, onSaved }: { meetingId: string; label: string; suggested: string; currentName: string; onClose: () => void; onSaved: () => Promise<void> }) {
  const { t } = useTranslation();
  const toast = useToast();
  const [target, setTarget] = useState<string>("new");
  const [name, setName] = useState(suggested || (/^(未知|Unknown|講者|Speaker) /.test(currentName) ? "" : currentName));
  const [consent, setConsent] = useState(false);
  const [contacts, setContacts] = useState<VoiceLibraryEntryDTO[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.get<VoiceLibraryEntryDTO[]>("/api/voice-library").then((l) => setContacts(l.filter((e) => e.kind === "contact")), () => {});
  }, []);
  const isSelf = target === "self";

  async function submit() {
    setBusy(true);
    try {
      await api.post(`/api/meetings/${meetingId}/speakers/${label}/voiceprint`, {
        target: isSelf ? "self" : "contact",
        contactId: target.startsWith("contact:") ? target.slice(8) : undefined,
        name: target === "new" ? name.trim() : undefined,
        consent: isSelf ? true : consent,
      });
      await onSaved();
      onClose();
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open onClose={onClose} title={t("speakerPanel.saveTitle")}>
      <div className="space-y-3">
        <p className="muted text-xs">{t("speakerPanel.saveHint")}</p>
        <Field label={t("speakerPanel.saveAs")}>
          <select className="input" value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="new">{t("speakerPanel.newContact")}</option>
            {contacts.map((c) => (
              <option key={c.id} value={`contact:${c.id}`}>
                {t("speakerPanel.addTo", { name: c.name })}
              </option>
            ))}
            <option value="self">{t("speakerPanel.asMe")}</option>
          </select>
        </Field>
        {target === "new" && (
          <Field label={t("speakers.name")}>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          </Field>
        )}
        {!isSelf && (
          <label className="flex items-start gap-2 text-xs">
            <input type="checkbox" className="mt-0.5" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            <span>{t("speakerPanel.consent")}</span>
          </label>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button variant="accent" loading={busy} disabled={(!isSelf && !consent) || (target === "new" && !name.trim())} onClick={submit}>
            <Fingerprint className="size-4" /> {t("speakerPanel.save")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

