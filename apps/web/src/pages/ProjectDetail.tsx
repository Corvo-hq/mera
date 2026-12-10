import { useState } from "react";
import { useNavigate, useParams } from "react-router";
import { useTranslation } from "react-i18next";
import { Paperclip, Trash2, Sparkles, Plus, Pencil, FileText, FolderInput } from "lucide-react";
import type { KnowledgeFileDTO, MeetingSummaryDTO, ProjectDTO } from "@ravenote/shared";
import { api, errMsg } from "../lib/api";
import { useAsync } from "../lib/useAsync";
import { useMe } from "../lib/auth";
import { useToast } from "../lib/toast";
import { emit } from "../lib/data";
import { extractText, ACCEPTED_FILES } from "../lib/extract";
import { Button, Empty, ErrorBox, Field, Modal, PageLoader } from "../components/ui";
import { MeetingList } from "../components/MeetingList";
import { fmtDate } from "../lib/format";

interface ProjectDetail {
  project: ProjectDTO;
  meetings: MeetingSummaryDTO[];
  files: KnowledgeFileDTO[];
}

export function ProjectDetailPage() {
  const { id } = useParams();
  const { t, i18n } = useTranslation();
  const me = useMe();
  const nav = useNavigate();
  const toast = useToast();
  const d = useAsync(() => api.get<ProjectDetail>(`/api/projects/${id}`), [id]);
  const [uploading, setUploading] = useState(false);
  const [summarizing, setSummarizing] = useState(false);
  const [edit, setEdit] = useState(false);
  const [name, setName] = useState("");
  const [objective, setObjective] = useState("");
  const [moveOpen, setMoveOpen] = useState(false);
  const [movable, setMovable] = useState<MeetingSummaryDTO[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [moving, setMoving] = useState(false);
  const canEdit = me.workspace.role !== "viewer";

  if (d.loading && !d.data) return <PageLoader />;
  if (d.error || !d.data) return <div className="p-6"><ErrorBox message={d.error ?? "?"} /></div>;
  const { project, meetings, files } = d.data;

  async function upload(list: FileList | null) {
    if (!list) return;
    setUploading(true);
    try {
      for (const f of Array.from(list)) {
        const ex = await extractText(f);
        await api.post<KnowledgeFileDTO>(`/api/projects/${id}/files`, ex);
      }
      await d.reload();
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setUploading(false);
    }
  }

  async function openMove() {
    setPicked(new Set());
    setMoveOpen(true);
    try {
      const all = await api.get<MeetingSummaryDTO[]>("/api/meetings");
      setMovable(all.filter((m) => m.projectId !== id));
    } catch (e) {
      toast(errMsg(e), "error");
    }
  }

  async function moveHere() {
    setMoving(true);
    try {
      for (const mid of picked) await api.patch(`/api/meetings/${mid}`, { projectId: id });
      setMoveOpen(false);
      emit("meetings");
      await d.reload();
      toast(t("projects.moved", { n: picked.size }));
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setMoving(false);
    }
  }

  async function removeFile(f: KnowledgeFileDTO) {
    await api.del(`/api/files/${f.id}`);
    await d.reload();
  }

  async function summarize() {
    setSummarizing(true);
    try {
      const p = await api.post<ProjectDTO>(`/api/projects/${id}/summary`);
      d.setData({ ...d.data!, project: p });
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setSummarizing(false);
    }
  }

  async function save() {
    try {
      const p = await api.patch<ProjectDTO>(`/api/projects/${id}`, { name, objective });
      d.setData({ ...d.data!, project: p });
      emit("projects");
      setEdit(false);
    } catch (e) {
      toast(errMsg(e), "error");
    }
  }

  async function remove() {
    if (!confirm(t("projects.confirmDelete"))) return;
    await api.del(`/api/projects/${id}`);
    emit("projects");
    nav("/projects");
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-6">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-semibold">{project.name}</h1>
          <p className="muted mt-1 text-sm">{project.objective || t("projects.noObjective")}</p>
        </div>
        {canEdit && (
          <>
            <Button variant="ghost" size="sm" onClick={() => { setName(project.name); setObjective(project.objective); setEdit(true); }}>
              <Pencil className="size-3.5" /> {t("common.edit")}
            </Button>
            <Button variant="ghost" size="sm" onClick={openMove}>
              <FolderInput className="size-3.5" /> {t("projects.moveHere")}
            </Button>
            <Button variant="accent" size="sm" onClick={() => nav(`/?project=${project.id}`)}>
              <Plus className="size-3.5" /> {t("projects.newMeetingHere")}
            </Button>
          </>
        )}
      </div>

      <section className="surface space-y-3 p-5">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold">{t("projects.summary")}</h2>
          {canEdit && (
            <Button size="sm" variant="secondary" onClick={summarize} loading={summarizing} disabled={!meetings.length}>
              <Sparkles className="size-3.5" /> {project.summary ? t("projects.refreshSummary") : t("projects.generateSummary")}
            </Button>
          )}
        </div>
        {project.summary ? <p className="whitespace-pre-wrap text-sm leading-relaxed">{project.summary}</p> : <p className="muted text-sm">{t("projects.noSummary")}</p>}
      </section>

      <section className="surface space-y-3 p-5">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="font-semibold">{t("projects.knowledge")}</h2>
            <p className="muted text-xs">{t("projects.knowledgeHint")}</p>
          </div>
          {canEdit && (
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-paper-3 px-3 py-1.5 text-sm dark:border-ink-3">
              <Paperclip className="size-4" /> {uploading ? t("common.loading") : t("projects.addFiles")}
              <input type="file" multiple accept={ACCEPTED_FILES} className="hidden" onChange={(e) => upload(e.target.files)} disabled={uploading} />
            </label>
          )}
        </div>
        {files.length === 0 ? (
          <p className="muted text-sm">{t("projects.noFiles")}</p>
        ) : (
          <ul className="divide-y divide-paper-3 dark:divide-ink-3">
            {files.map((f) => (
              <li key={f.id} className="flex items-center gap-2 py-2 text-sm">
                <FileText className="size-4 opacity-60" />
                <span className="flex-1 truncate">{f.name}</span>
                <span className="muted text-xs">{t("projects.tokens", { n: f.tokens.toLocaleString() })}</span>
                <span className="muted text-xs">{fmtDate(f.createdAt, i18n.language)}</span>
                {canEdit && (
                  <button onClick={() => removeFile(f)} aria-label={t("common.delete")}>
                    <Trash2 className="size-4 opacity-60" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2 className="mb-3 font-semibold">{t("nav.meetings")}</h2>
        {meetings.length === 0 ? <Empty title={t("projects.noMeetings")} /> : <div className="surface overflow-hidden"><MeetingList meetings={meetings} /></div>}
      </section>

      {canEdit && (
        <div className="pt-4">
          <Button variant="ghost" className="text-red-600" onClick={remove}>
            <Trash2 className="size-4" /> {t("projects.delete")}
          </Button>
        </div>
      )}

      <Modal open={moveOpen} onClose={() => setMoveOpen(false)} title={t("projects.moveTitle", { name: project.name })} wide>
        {!movable.length ? (
          <p className="muted text-sm">{t("projects.nothingToMove")}</p>
        ) : (
          <ul className="max-h-[50vh] divide-y divide-paper-3 overflow-y-auto dark:divide-ink-3">
            {movable.map((m) => (
              <li key={m.id}>
                <label className="flex cursor-pointer items-center gap-3 py-2 text-sm">
                  <input
                    type="checkbox"
                    checked={picked.has(m.id)}
                    onChange={(e) => setPicked((cur) => {
                      const n = new Set(cur);
                      if (e.target.checked) n.add(m.id);
                      else n.delete(m.id);
                      return n;
                    })}
                  />
                  <span className="min-w-0 flex-1 truncate">{m.title || t("meeting.untitled")}</span>
                  <span className="muted text-xs">{m.projectName ?? t("newMeeting.noProject")} · {fmtDate(m.createdAt, i18n.language)}</span>
                </label>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setMoveOpen(false)}>{t("common.cancel")}</Button>
          <Button variant="primary" onClick={moveHere} loading={moving} disabled={!picked.size}>{t("projects.moveN", { n: picked.size })}</Button>
        </div>
      </Modal>
      <Modal open={edit} onClose={() => setEdit(false)} title={t("common.edit")}>
        <div className="space-y-3">
          <Field label={t("projects.name")}>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label={t("projects.objective")}>
            <textarea className="input min-h-20" value={objective} onChange={(e) => setObjective(e.target.value)} />
          </Field>
          <div className="flex justify-end">
            <Button variant="primary" onClick={save}>
              {t("common.save")}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
