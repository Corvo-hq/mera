import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { FolderPlus, FolderKanban, FileText, Video } from "lucide-react";
import type { ProjectDTO } from "@ravenote/shared";
import { api, errMsg } from "../lib/api";
import { useAsync } from "../lib/useAsync";
import { useMe } from "../lib/auth";
import { emit } from "../lib/data";
import { Button, Empty, ErrorBox, Field, Modal, PageLoader } from "../components/ui";

export function ProjectsPage() {
  const { t } = useTranslation();
  const me = useMe();
  const nav = useNavigate();
  const list = useAsync(() => api.get<ProjectDTO[]>("/api/projects"));
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [objective, setObjective] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canCreate = me.workspace.role !== "viewer";

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const p = await api.post<ProjectDTO>("/api/projects", { name, objective });
      emit("projects");
      nav(`/projects/${p.id}`);
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-5 p-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-semibold">{t("nav.projects")}</h1>
          <p className="muted text-sm">{t("projects.subtitle")}</p>
        </div>
        {canCreate && (
          <Button variant="accent" onClick={() => setOpen(true)}>
            <FolderPlus className="size-4" /> {t("projects.new")}
          </Button>
        )}
      </div>
      {list.loading ? (
        <PageLoader />
      ) : list.error ? (
        <ErrorBox message={list.error} />
      ) : !list.data?.length ? (
        <Empty icon={<FolderKanban className="size-8" />} title={t("projects.empty")} hint={t("projects.emptyHint")} />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {list.data.map((p) => (
            <Link key={p.id} to={`/projects/${p.id}`} className="surface block p-4 hover:border-amber/60">
              <div className="font-medium">{p.name}</div>
              <p className="muted mt-1 line-clamp-2 min-h-[2.5em] text-sm">{p.objective || t("projects.noObjective")}</p>
              <div className="muted mt-3 flex gap-4 text-xs">
                <span className="flex items-center gap-1">
                  <Video className="size-3" /> {t("projects.meetingCount", { n: p.meetingCount })}
                </span>
                <span className="flex items-center gap-1">
                  <FileText className="size-3" /> {t("projects.fileCount", { n: p.fileCount })}
                </span>
              </div>
            </Link>
          ))}
        </div>
      )}
      <Modal open={open} onClose={() => setOpen(false)} title={t("projects.new")}>
        <form onSubmit={create} className="space-y-3">
          <Field label={t("projects.name")}>
            <input className="input" required autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder={t("projects.namePlaceholder")} />
          </Field>
          <Field label={t("projects.objective")} hint={t("projects.objectiveHint")}>
            <textarea className="input min-h-20" value={objective} onChange={(e) => setObjective(e.target.value)} />
          </Field>
          {error && <ErrorBox message={error} />}
          <div className="flex justify-end">
            <Button type="submit" variant="primary" loading={busy}>
              {t("common.create")}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
