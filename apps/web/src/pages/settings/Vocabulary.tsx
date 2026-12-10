import { useState } from "react";
import { useTranslation } from "react-i18next";
import { X, Plus } from "lucide-react";
import type { VocabularyTermDTO } from "@ravenote/shared";
import { api, errMsg } from "../../lib/api";
import { useAsync } from "../../lib/useAsync";
import { useToast } from "../../lib/toast";
import { useMe } from "../../lib/auth";
import { Button, PageLoader } from "../../components/ui";
import { Section } from "./Section";

export function VocabularySettings() {
  const { t } = useTranslation();
  const me = useMe();
  const toast = useToast();
  const list = useAsync(() => api.get<VocabularyTermDTO[]>("/api/vocabulary"));
  const [term, setTerm] = useState("");
  const canEdit = me.workspace.role !== "viewer";

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const terms = term.split(/[,，\n]/).map((x) => x.trim()).filter(Boolean);
    try {
      for (const x of terms) await api.post("/api/vocabulary", { term: x });
      setTerm("");
      await list.reload();
    } catch (err) {
      toast(errMsg(err), "error");
    }
  }

  return (
    <Section title={t("settings.tabs.vocabulary")} description={t("vocabulary.description")}>
      {canEdit && (
        <form onSubmit={add} className="mb-4 flex gap-2">
          <input className="input" value={term} onChange={(e) => setTerm(e.target.value)} placeholder={t("vocabulary.placeholder")} />
          <Button type="submit" variant="primary" disabled={!term.trim()}>
            <Plus className="size-4" /> {t("common.add")}
          </Button>
        </form>
      )}
      {list.loading ? (
        <PageLoader />
      ) : !list.data?.length ? (
        <p className="muted text-sm">{t("vocabulary.none")}</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {list.data.map((v) => (
            <span key={v.id} className="inline-flex items-center gap-1 rounded-full border border-paper-3 px-3 py-1 text-sm dark:border-ink-3">
              {v.term}
              {canEdit && (
                <button onClick={() => api.del(`/api/vocabulary/${v.id}`).then(list.reload)} aria-label={t("common.remove")}>
                  <X className="size-3.5 opacity-60" />
                </button>
              )}
            </span>
          ))}
        </div>
      )}
      <p className="muted mt-4 text-xs">{t("vocabulary.count", { n: list.data?.length ?? 0 })}</p>
    </Section>
  );
}
