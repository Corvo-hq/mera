import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { Search, FolderKanban, FileText, Plus, Settings, UserPlus, Radio } from "lucide-react";
import type { SearchResultsDTO } from "@ravenote/shared";
import { api } from "../lib/api";
import { cx, fmtDate } from "../lib/format";

interface Item {
  key: string;
  icon: React.ReactNode;
  label: string;
  hint?: string;
  to: string;
}

/** Ctrl/⌘ K: jump to a meeting (title, objective or anything said in it), a project, or a common action. */
export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const nav = useNavigate();
  const [q, setQ] = useState("");
  const [res, setRes] = useState<SearchResultsDTO>({ meetings: [], projects: [] });
  const [sel, setSel] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setQ("");
    setSel(0);
    setRes({ meetings: [], projects: [] });
    setTimeout(() => inputRef.current?.focus(), 0);
  }, [open]);

  useEffect(() => {
    if (!open || !q.trim()) {
      setRes({ meetings: [], projects: [] });
      return;
    }
    const id = setTimeout(() => {
      api.get<SearchResultsDTO>(`/api/search?q=${encodeURIComponent(q.trim())}`).then(setRes).catch(() => {});
    }, 150);
    return () => clearTimeout(id);
  }, [q, open]);

  const items: Item[] = useMemo(() => {
    const actions: Item[] = [
      { key: "a:new", icon: <Plus className="size-4" />, label: t("nav.newMeeting"), to: "/" },
      { key: "a:projects", icon: <FolderKanban className="size-4" />, label: t("nav.projects"), to: "/projects" },
      { key: "a:friends", icon: <UserPlus className="size-4" />, label: t("nav.friends"), to: "/friends" },
      { key: "a:settings", icon: <Settings className="size-4" />, label: t("nav.settings"), to: "/settings" },
    ];
    const needle = q.trim().toLowerCase();
    const acts = needle ? actions.filter((a) => a.label.toLowerCase().includes(needle)) : actions;
    return [
      ...res.meetings.map((m) => ({
        key: `m:${m.id}`,
        icon: m.status === "live" ? <Radio className="size-4 text-red-500" /> : <FileText className="size-4" />,
        label: m.title || t("meeting.untitled"),
        hint: m.snippet ?? fmtDate(m.createdAt, i18n.language),
        to: m.status === "live" || m.status === "paused" || m.status === "draft" ? `/meetings/${m.id}/live` : `/meetings/${m.id}`,
      })),
      ...res.projects.map((p) => ({ key: `p:${p.id}`, icon: <FolderKanban className="size-4" />, label: p.name, to: `/projects/${p.id}` })),
      ...acts,
    ];
  }, [res, q, t, i18n.language]);

  useEffect(() => setSel(0), [items.length]);

  if (!open) return null;

  const go = (it: Item | undefined) => {
    if (!it) return;
    onClose();
    nav(it.to);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-4 pt-[12vh]" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" aria-label={t("search.title")} className="surface w-full max-w-xl overflow-hidden shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 border-b border-paper-3 px-4 dark:border-ink-3">
          <Search className="size-4 opacity-60" />
          <input
            ref={inputRef}
            className="w-full bg-transparent py-3 text-sm outline-none"
            placeholder={t("search.placeholder")}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") onClose();
              else if (e.key === "ArrowDown") (e.preventDefault(), setSel((s) => Math.min(items.length - 1, s + 1)));
              else if (e.key === "ArrowUp") (e.preventDefault(), setSel((s) => Math.max(0, s - 1)));
              else if (e.key === "Enter") (e.preventDefault(), go(items[sel]));
            }}
          />
          <kbd className="muted rounded border border-paper-3 px-1.5 text-[10px] dark:border-ink-3">Esc</kbd>
        </div>
        <ul className="max-h-[50vh] overflow-y-auto p-1">
          {q.trim() && !res.meetings.length && !res.projects.length && <li className="muted px-3 py-2 text-sm">{t("search.none")}</li>}
          {items.map((it, i) => (
            <li key={it.key}>
              <button
                type="button"
                onMouseEnter={() => setSel(i)}
                onClick={() => go(it)}
                className={cx("flex w-full items-start gap-3 rounded-lg px-3 py-2 text-left text-sm", i === sel && "bg-paper-2 dark:bg-ink-3")}
              >
                <span className="mt-0.5 opacity-70">{it.icon}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{it.label}</span>
                  {it.hint && <span className="muted block truncate text-xs">{it.hint}</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
