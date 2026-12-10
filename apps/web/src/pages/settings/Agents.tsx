import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus, Pencil, Trash2, Lock } from "lucide-react";
import { CARD_TYPES, type AgentDTO, type CardType } from "@ravenote/shared";
import { api, errMsg } from "../../lib/api";
import { useAsync } from "../../lib/useAsync";
import { useToast } from "../../lib/toast";
import { useMe } from "../../lib/auth";
import { Badge, Button, Field, Modal, PageLoader } from "../../components/ui";
import { CardIcon } from "../../components/CardIcon";
import { Section } from "./Section";

interface Draft {
  id?: string;
  name: string;
  description: string;
  systemPrompt: string;
  cardTypes: CardType[];
}

export function AgentsSettings() {
  const { t } = useTranslation();
  const me = useMe();
  const toast = useToast();
  const list = useAsync(() => api.get<AgentDTO[]>("/api/agents"));
  const [draft, setDraft] = useState<Draft | null>(null);
  const [view, setView] = useState<AgentDTO | null>(null);
  const [busy, setBusy] = useState(false);
  const canEdit = me.workspace.role !== "viewer";

  async function save() {
    if (!draft) return;
    setBusy(true);
    try {
      const body = { name: draft.name, description: draft.description, systemPrompt: draft.systemPrompt, cardTypes: draft.cardTypes };
      if (draft.id) await api.patch(`/api/agents/${draft.id}`, body);
      else await api.post("/api/agents", body);
      setDraft(null);
      await list.reload();
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setBusy(false);
    }
  }

  async function remove(a: AgentDTO) {
    if (!confirm(t("agents.confirmDelete"))) return;
    try {
      await api.del(`/api/agents/${a.id}`);
      await list.reload();
    } catch (e) {
      toast(errMsg(e), "error");
    }
  }

  return (
    <Section
      title={t("settings.tabs.agents")}
      description={t("agents.description")}
      actions={
        canEdit && (
          <Button variant="accent" size="sm" onClick={() => setDraft({ name: "", description: "", systemPrompt: "", cardTypes: ["question", "response", "steer"] })}>
            <Plus className="size-3.5" /> {t("agents.new")}
          </Button>
        )
      }
    >
      {list.loading ? (
        <PageLoader />
      ) : (
        <ul className="space-y-3">
          {list.data?.map((a) => (
            <li key={a.id} className="rounded-lg border border-paper-3 p-3 dark:border-ink-3">
              <div className="flex items-center gap-2">
                <span className="font-medium">{a.builtin ? t(`agents.builtin.${a.key}.name`, { defaultValue: a.name }) : a.name}</span>
                {a.builtin && (
                  <Badge>
                    <Lock className="size-3" /> {t("agents.builtinBadge")}
                  </Badge>
                )}
                {a.id === me.user.defaultAgentId && <Badge tone="amber">{t("agents.default")}</Badge>}
                <div className="ml-auto flex gap-1">
                  {a.builtin ? (
                    <Button size="sm" variant="ghost" onClick={() => setView(a)}>
                      {t("agents.viewPrompt")}
                    </Button>
                  ) : (
                    canEdit && (
                      <>
                        <Button size="sm" variant="ghost" onClick={() => setDraft({ id: a.id, name: a.name, description: a.description, systemPrompt: a.systemPrompt, cardTypes: a.cardTypes })}>
                          <Pencil className="size-3.5" />
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => remove(a)}>
                          <Trash2 className="size-3.5" />
                        </Button>
                      </>
                    )
                  )}
                </div>
              </div>
              <p className="muted mt-1 text-sm">{a.builtin ? t(`agents.builtin.${a.key}.description`, { defaultValue: a.description }) : a.description}</p>
              <div className="mt-2 flex flex-wrap gap-1">
                {a.cardTypes.map((c) => (
                  <Badge key={c}>
                    <CardIcon type={c} className="size-3" /> {t(`cards.${c}`)}
                  </Badge>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
      <Modal open={!!view} onClose={() => setView(null)} title={view?.name ?? ""} wide>
        <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-lg bg-paper-2 p-3 text-xs dark:bg-ink-3">{view?.systemPrompt}</pre>
      </Modal>
      <Modal open={!!draft} onClose={() => setDraft(null)} title={draft?.id ? t("agents.edit") : t("agents.new")} wide>
        {draft && (
          <div className="space-y-3">
            <Field label={t("agents.name")}>
              <input className="input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
            </Field>
            <Field label={t("agents.descriptionLabel")}>
              <input className="input" value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
            </Field>
            <Field label={t("agents.systemPrompt")} hint={t("agents.systemPromptHint")}>
              <textarea className="input min-h-40 font-mono text-xs" value={draft.systemPrompt} onChange={(e) => setDraft({ ...draft, systemPrompt: e.target.value })} />
            </Field>
            <div>
              <span className="label">{t("agents.cardTypes")}</span>
              <div className="flex flex-wrap gap-3">
                {CARD_TYPES.map((c) => (
                  <label key={c} className="flex items-center gap-1.5 text-sm">
                    <input
                      type="checkbox"
                      checked={draft.cardTypes.includes(c)}
                      onChange={(e) => setDraft({ ...draft, cardTypes: e.target.checked ? [...draft.cardTypes, c] : draft.cardTypes.filter((x) => x !== c) })}
                    />
                    <CardIcon type={c} className="size-3.5" /> {t(`cards.${c}`)}
                  </label>
                ))}
              </div>
            </div>
            <div className="flex justify-end">
              <Button variant="primary" onClick={save} loading={busy} disabled={!draft.name.trim() || !draft.systemPrompt.trim() || !draft.cardTypes.length}>
                {t("common.save")}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </Section>
  );
}
