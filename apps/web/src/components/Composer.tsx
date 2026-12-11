import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { ArrowUp, Bot, FolderKanban, Languages, Paperclip, X, SlidersHorizontal } from "lucide-react";
import type { AgentDTO, Locale, MeetingDTO, ProjectDTO } from "@mera/shared";
import { api, errMsg } from "../lib/api";
import { useMe } from "../lib/auth";
import { useToast } from "../lib/toast";
import { emit } from "../lib/data";
import { extractText, ACCEPTED_FILES, type ExtractedFile } from "../lib/extract";
import { cx } from "../lib/format";
import { Chip, MenuDivider, MenuItem, Popover } from "./Popover";
import { Spinner } from "./ui";

const LANG_LABEL: Record<Locale, string> = { en: "English", "zh-TW": "繁體中文" };

/**
 * One box to start a meeting: say what it is for (and who is in it), pick the agent / project / live translation,
 * attach notes, press Enter. The meeting is created, named from the objective, and opened ready to record.
 */
export function Composer({ projectId: initialProject, autoFocus }: { projectId?: string | null; autoFocus?: boolean }) {
  const { t } = useTranslation();
  const me = useMe();
  const nav = useNavigate();
  const toast = useToast();
  const [text, setText] = useState("");
  const [agents, setAgents] = useState<AgentDTO[]>([]);
  const [projects, setProjects] = useState<ProjectDTO[]>([]);
  const [agentId, setAgentId] = useState<string | null>(me.user.defaultAgentId);
  const [projectId, setProjectId] = useState<string | null>(initialProject ?? null);
  const [translateTo, setTranslateTo] = useState<Locale | null>(me.user.prefs.defaultTranslateTo);
  const [files, setFiles] = useState<ExtractedFile[]>([]);
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const readOnly = me.workspace.role === "viewer";

  useEffect(() => {
    api
      .get<AgentDTO[]>("/api/agents")
      .then((a) => {
        setAgents(a);
        setAgentId((cur) => cur ?? a[0]?.id ?? null);
      })
      .catch(() => {});
    api.get<ProjectDTO[]>("/api/projects").then(setProjects).catch(() => {});
  }, []);
  useEffect(() => setProjectId(initialProject ?? null), [initialProject]);
  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);

  const agent = agents.find((a) => a.id === agentId);
  const agentName = (a: AgentDTO) => (a.builtin ? t(`agents.builtin.${a.key}.name`, { defaultValue: a.name }) : a.name);
  const agentDesc = (a: AgentDTO) => (a.builtin ? t(`agents.builtin.${a.key}.description`, { defaultValue: a.description }) : a.description);
  const project = projects.find((p) => p.id === projectId);

  async function addFiles(list: FileList | null) {
    if (!list?.length) return;
    setReading(true);
    try {
      const out: ExtractedFile[] = [];
      for (const f of Array.from(list)) out.push(await extractText(f));
      setFiles((cur) => [...cur, ...out]);
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setReading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function submit() {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      const m = await api.post<MeetingDTO>("/api/meetings", { objective: text.trim(), agentId, projectId, translateTo, captureSource: me.user.prefs.defaultCapture ?? "tab+mic" });
      for (const f of files) await api.post(`/api/meetings/${m.id}/files`, f);
      emit("meetings");
      nav(`/meetings/${m.id}/live`);
    } catch (e) {
      toast(errMsg(e), "error");
      setBusy(false);
    }
  }

  return (
    <div className="surface p-3 shadow-sm focus-within:ring-2 focus-within:ring-amber/40">
      <textarea
        ref={ref}
        className="min-h-24 w-full resize-none bg-transparent px-1 py-1 text-base outline-none placeholder:text-ink/40 dark:placeholder:text-paper/40"
        placeholder={t("composer.placeholder")}
        value={text}
        disabled={readOnly}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void submit();
          }
        }}
      />
      {files.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5 px-1">
          {files.map((f, i) => (
            <span key={i} className="inline-flex items-center gap-1 rounded-md bg-paper-2 px-2 py-0.5 text-xs dark:bg-ink-3">
              <Paperclip className="size-3" /> {f.name}
              <button onClick={() => setFiles((cur) => cur.filter((_, j) => j !== i))} aria-label={t("common.remove")}>
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <Popover trigger={() => <Chip active>{<Bot className="size-3.5" />} {agent ? agentName(agent) : t("composer.agent")}</Chip>}>
          {(close) => (
            <div className="w-72">
              {agents.map((a) => (
                <MenuItem key={a.id} selected={a.id === agentId} hint={agentDesc(a)} onClick={() => (setAgentId(a.id), close())}>
                  {agentName(a)}
                </MenuItem>
              ))}
              <MenuDivider />
              <MenuItem onClick={() => (close(), nav("/settings/agents"))}>{t("composer.manageAgents")}</MenuItem>
            </div>
          )}
        </Popover>
        <Popover trigger={() => <Chip active={!!project}>{<FolderKanban className="size-3.5" />} {project ? project.name : t("newMeeting.noProject")}</Chip>}>
          {(close) => (
            <div className="max-h-72 w-64 overflow-y-auto">
              <MenuItem selected={!projectId} onClick={() => (setProjectId(null), close())}>
                {t("newMeeting.noProject")}
              </MenuItem>
              {projects.map((p) => (
                <MenuItem key={p.id} selected={p.id === projectId} onClick={() => (setProjectId(p.id), close())}>
                  {p.name}
                </MenuItem>
              ))}
            </div>
          )}
        </Popover>
        <Popover trigger={() => <Chip active={!!translateTo}>{<Languages className="size-3.5" />} {translateTo ? t("composer.translateTo", { lang: LANG_LABEL[translateTo] }) : t("composer.translateOff")}</Chip>}>
          {(close) => (
            <div className="w-56">
              <MenuItem selected={!translateTo} onClick={() => (setTranslateTo(null), close())}>
                {t("newMeeting.translateOff")}
              </MenuItem>
              {(["en", "zh-TW"] as Locale[]).map((l) => (
                <MenuItem key={l} selected={translateTo === l} onClick={() => (setTranslateTo(l), close())}>
                  {LANG_LABEL[l]}
                </MenuItem>
              ))}
            </div>
          )}
        </Popover>
        <button type="button" className="rounded-full p-1.5 opacity-70 hover:bg-paper-2 hover:opacity-100 dark:hover:bg-ink-3" onClick={() => fileRef.current?.click()} title={t("newMeeting.attach")} aria-label={t("newMeeting.attach")}>
          {reading ? <Spinner className="size-4" /> : <Paperclip className="size-4" />}
        </button>
        <input ref={fileRef} type="file" multiple accept={ACCEPTED_FILES} className="hidden" onChange={(e) => addFiles(e.target.files)} />
        <Link
          to="/meetings/new"
          state={{ objective: text, projectId: projectId ?? undefined }}
          className="muted ml-1 inline-flex items-center gap-1 text-xs hover:underline"
          title={t("composer.advancedHint")}
        >
          <SlidersHorizontal className="size-3.5" /> {t("composer.advanced")}
        </Link>
        <button
          type="button"
          onClick={submit}
          disabled={!text.trim() || busy || readOnly}
          aria-label={t("composer.start")}
          title={t("composer.start")}
          className={cx("ml-auto flex size-9 items-center justify-center rounded-full transition", text.trim() && !busy ? "bg-amber text-white hover:bg-amber-dark" : "bg-paper-3 text-ink/40 dark:bg-ink-3 dark:text-paper/40")}
        >
          {busy ? <Spinner className="size-4" /> : <ArrowUp className="size-4" />}
        </button>
      </div>
    </div>
  );
}
