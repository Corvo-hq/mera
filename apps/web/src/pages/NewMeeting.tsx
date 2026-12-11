import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { Paperclip, Plus, Trash2, Mic, MonitorSpeaker, ShieldAlert, Fingerprint, Play } from "lucide-react";
import type { AgentDTO, CaptureSource, CreateMeetingInput, FriendDTO, Locale, MeetingDTO, MemberDTO, ProjectDTO, SpeakerRoleDTO } from "@mera/shared";
import { api, errMsg } from "../lib/api";
import { useMe } from "../lib/auth";
import { emit } from "../lib/data";
import { extractText, ACCEPTED_FILES, type ExtractedFile } from "../lib/extract";
import { Button, ErrorBox, Field, Badge } from "../components/ui";
import { cx } from "../lib/format";
import type { MeetingPrefill } from "./Home";

interface Person {
  userId: string;
  name: string;
  hasVoiceprint: boolean;
  source: "team" | "friend";
}

export function NewMeetingPage() {
  const { t } = useTranslation();
  const me = useMe();
  const nav = useNavigate();
  const prefill = (useLocation().state ?? {}) as MeetingPrefill;

  const [objective, setObjective] = useState(prefill.objective ?? "");
  const [title, setTitle] = useState(prefill.title ?? "");
  const [agentId, setAgentId] = useState<string | null>(me.user.defaultAgentId);
  const [projectId, setProjectId] = useState<string | null>(prefill.projectId ?? null);
  const [language, setLanguage] = useState<"auto" | Locale>("auto");
  const [translateTo, setTranslateTo] = useState<Locale | null>(me.user.prefs.defaultTranslateTo);
  const [capture, setCapture] = useState<CaptureSource>(prefill.captureSource ?? me.user.prefs.defaultCapture ?? "tab+mic");
  const [participantIds, setParticipantIds] = useState<string[]>([]);
  const [roles, setRoles] = useState<SpeakerRoleDTO[]>([]);
  const [files, setFiles] = useState<ExtractedFile[]>([]);
  const [agents, setAgents] = useState<AgentDTO[]>([]);
  const [projects, setProjects] = useState<ProjectDTO[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [busy, setBusy] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.get<AgentDTO[]>("/api/agents").then((a) => {
      setAgents(a);
      setAgentId((cur) => cur ?? a[0]?.id ?? null);
    }).catch(() => {});
    api.get<ProjectDTO[]>("/api/projects").then(setProjects).catch(() => {});
    Promise.all([api.get<MemberDTO[]>("/api/workspace/members").catch(() => []), api.get<FriendDTO[]>("/api/friends").catch(() => [])]).then(([members, friends]) => {
      const map = new Map<string, Person>();
      members.filter((m) => m.userId !== me.user.id).forEach((m) => map.set(m.userId, { userId: m.userId, name: m.name || m.username, hasVoiceprint: m.hasVoiceprint, source: "team" }));
      friends.filter((f) => f.status === "accepted" && !map.has(f.userId)).forEach((f) => map.set(f.userId, { userId: f.userId, name: f.name || f.username, hasVoiceprint: f.hasVoiceprint, source: "friend" }));
      setPeople([...map.values()]);
    });
  }, [me.user.id]);

  const agent = useMemo(() => agents.find((a) => a.id === agentId), [agents, agentId]);

  async function addFiles(list: FileList | null) {
    if (!list) return;
    setExtracting(true);
    try {
      const out: ExtractedFile[] = [];
      for (const f of Array.from(list)) out.push(await extractText(f));
      setFiles((x) => [...x, ...out]);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setExtracting(false);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body: CreateMeetingInput = {
        title: title.trim() || undefined,
        objective: objective.trim(),
        agentId,
        projectId,
        language,
        translateTo,
        captureSource: capture,
        participantIds,
        speakerRoles: roles.filter((r) => r.role.trim()),
        meetUrl: prefill.meetUrl ?? null,
        googleEventId: prefill.googleEventId ?? null,
        attendees: prefill.attendees ?? [],
      };
      const m = await api.post<MeetingDTO>("/api/meetings", body);
      for (const f of files) await api.post(`/api/meetings/${m.id}/files`, f);
      emit("meetings");
      nav(`/meetings/${m.id}/live`);
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  const readOnly = me.workspace.role === "viewer";

  return (
    <form onSubmit={submit} className="mx-auto max-w-3xl space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-semibold">{t("newMeeting.title")}</h1>
        <p className="muted text-sm">{t("newMeeting.subtitle")}</p>
      </div>
      {readOnly && <ErrorBox message={t("errors.viewerReadOnly")} />}

      <section className="surface space-y-4 p-5">
        <Field label={t("newMeeting.objective")} hint={t("newMeeting.objectiveHint")}>
          <textarea className="input min-h-24" required value={objective} onChange={(e) => setObjective(e.target.value)} placeholder={t("newMeeting.objectivePlaceholder")} />
        </Field>
        <Field label={t("newMeeting.meetingTitle")} hint={t("newMeeting.meetingTitleHint")}>
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
      </section>

      <section className="surface space-y-3 p-5">
        <div className="label">{t("newMeeting.agent")}</div>
        <div className="grid gap-2 sm:grid-cols-3">
          {agents.map((a) => (
            <button type="button" key={a.id} onClick={() => setAgentId(a.id)} className={cx("rounded-lg border p-3 text-left text-sm", agentId === a.id ? "border-amber bg-amber/10" : "border-paper-3 dark:border-ink-3")}>
              <div className="font-medium">{a.builtin ? t(`agents.builtin.${a.key}.name`, { defaultValue: a.name }) : a.name}</div>
              <div className="muted line-clamp-2 text-xs">{a.builtin ? t(`agents.builtin.${a.key}.description`, { defaultValue: a.description }) : a.description}</div>
            </button>
          ))}
        </div>
        {agent && (
          <div className="flex flex-wrap gap-1">
            {agent.cardTypes.map((c) => (
              <Badge key={c}>{t(`cards.${c}`)}</Badge>
            ))}
          </div>
        )}
      </section>

      <section className="surface grid gap-4 p-5 sm:grid-cols-2">
        <Field label={t("newMeeting.project")}>
          <select className="input" value={projectId ?? ""} onChange={(e) => setProjectId(e.target.value || null)}>
            <option value="">{t("newMeeting.noProject")}</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t("newMeeting.language")}>
          <select className="input" value={language} onChange={(e) => setLanguage(e.target.value as "auto" | Locale)}>
            <option value="auto">{t("newMeeting.langAuto")}</option>
            <option value="zh-TW">繁體中文</option>
            <option value="en">English</option>
          </select>
        </Field>
        <Field label={t("newMeeting.translateTo")} hint={t("newMeeting.translateHint")}>
          <select className="input" value={translateTo ?? ""} onChange={(e) => setTranslateTo((e.target.value || null) as Locale | null)}>
            <option value="">{t("newMeeting.translateOff")}</option>
            <option value="zh-TW">繁體中文</option>
            <option value="en">English</option>
          </select>
        </Field>
        <div>
          <span className="label">{t("newMeeting.capture")}</span>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={() => setCapture("tab+mic")} className={cx("flex items-center gap-2 rounded-lg border p-2.5 text-left text-sm", capture === "tab+mic" ? "border-amber bg-amber/10" : "border-paper-3 dark:border-ink-3")}>
              <MonitorSpeaker className="size-4 shrink-0" />
              <span>
                <span className="block font-medium">{t("newMeeting.captureTab")}</span>
                <span className="muted text-xs">{t("newMeeting.captureTabHint")}</span>
              </span>
            </button>
            <button type="button" onClick={() => setCapture("mic")} className={cx("flex items-center gap-2 rounded-lg border p-2.5 text-left text-sm", capture === "mic" ? "border-amber bg-amber/10" : "border-paper-3 dark:border-ink-3")}>
              <Mic className="size-4 shrink-0" />
              <span>
                <span className="block font-medium">{t("newMeeting.captureMic")}</span>
                <span className="muted text-xs">{t("newMeeting.captureMicHint")}</span>
              </span>
            </button>
          </div>
        </div>
      </section>

      <section className="surface space-y-3 p-5">
        <div>
          <div className="label">{t("newMeeting.participants")}</div>
          <p className="muted text-xs">{t("newMeeting.participantsHint")}</p>
        </div>
        {people.length === 0 ? (
          <p className="muted text-sm">{t("newMeeting.noPeople")}</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {people.map((p) => {
              const on = participantIds.includes(p.userId);
              return (
                <button
                  type="button"
                  key={p.userId}
                  onClick={() => setParticipantIds((ids) => (on ? ids.filter((x) => x !== p.userId) : [...ids, p.userId]))}
                  className={cx("flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm", on ? "border-amber bg-amber/15" : "border-paper-3 dark:border-ink-3")}
                >
                  {p.name}
                  {p.hasVoiceprint ? <Fingerprint className="size-3.5 text-emerald-600" aria-label={t("common.hasVoiceprint")} /> : <span className="muted text-[10px]">{t("common.noVoiceprint")}</span>}
                </button>
              );
            })}
          </div>
        )}
        {prefill.attendees && prefill.attendees.length > 0 && <p className="muted text-xs">{t("newMeeting.calendarAttendees", { list: prefill.attendees.join(", ") })}</p>}

        <div className="pt-2">
          <div className="label">{t("newMeeting.roles")}</div>
          <p className="muted mb-2 text-xs">{t("newMeeting.rolesHint")}</p>
          {roles.map((r, i) => (
            <div key={i} className="mb-2 flex gap-2">
              <input className="input" placeholder={t("newMeeting.rolePlaceholder")} value={r.role} onChange={(e) => setRoles((rs) => rs.map((x, j) => (j === i ? { ...x, role: e.target.value } : x)))} />
              <select
                className="input"
                value={r.userId ?? (r.name ? "__name" : "")}
                onChange={(e) => {
                  const v = e.target.value;
                  setRoles((rs) => rs.map((x, j) => (j === i ? { ...x, userId: v && v !== "__name" ? v : null, name: v === "__name" ? (x.name ?? "") : null } : x)));
                }}
              >
                <option value="">{t("newMeeting.roleWhoUnknown")}</option>
                <option value={me.user.id}>{t("common.me")}</option>
                {people.map((p) => (
                  <option key={p.userId} value={p.userId}>
                    {p.name}
                  </option>
                ))}
                <option value="__name">{t("newMeeting.roleWhoName")}</option>
              </select>
              {r.name !== null && r.name !== undefined && !r.userId && (
                <input className="input" placeholder={t("newMeeting.roleNamePlaceholder")} value={r.name} onChange={(e) => setRoles((rs) => rs.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
              )}
              <Button type="button" variant="ghost" onClick={() => setRoles((rs) => rs.filter((_, j) => j !== i))} aria-label={t("common.remove")}>
                <Trash2 className="size-4" />
              </Button>
            </div>
          ))}
          <Button type="button" size="sm" variant="secondary" onClick={() => setRoles((rs) => [...rs, { role: "", userId: null, name: null }])}>
            <Plus className="size-3.5" /> {t("newMeeting.addRole")}
          </Button>
        </div>
      </section>

      <section className="surface space-y-3 p-5">
        <div>
          <div className="label">{t("newMeeting.files")}</div>
          <p className="muted text-xs">{t("newMeeting.filesHint")}</p>
        </div>
        {files.map((f, i) => (
          <div key={i} className="flex items-center gap-2 text-sm">
            <Paperclip className="size-4 opacity-60" />
            <span className="flex-1 truncate">{f.name}</span>
            <span className="muted text-xs">{t("newMeeting.chars", { n: f.text.length.toLocaleString() })}</span>
            <button type="button" onClick={() => setFiles((x) => x.filter((_, j) => j !== i))} aria-label={t("common.remove")}>
              <Trash2 className="size-4 opacity-60" />
            </button>
          </div>
        ))}
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-dashed border-paper-3 px-3 py-2 text-sm dark:border-ink-3">
          <Paperclip className="size-4" /> {extracting ? t("common.loading") : t("newMeeting.attach")}
          <input type="file" multiple accept={ACCEPTED_FILES} className="hidden" onChange={(e) => addFiles(e.target.files)} />
        </label>
      </section>

      <div className="flex items-start gap-2 rounded-lg bg-amber/10 p-3 text-sm">
        <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-dark" />
        {t("newMeeting.consent")}
      </div>
      {error && <ErrorBox message={error} />}
      <div className="flex justify-end">
        <Button type="submit" variant="accent" size="lg" loading={busy} disabled={!objective.trim() || readOnly}>
          <Play className="size-4" /> {t("newMeeting.start")}
        </Button>
      </div>
    </form>
  );
}
