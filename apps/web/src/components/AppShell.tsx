import { useEffect, useState } from "react";
import { NavLink, Outlet, useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { Plus, FolderKanban, Settings, LogOut, Menu, X, Sun, Moon, Monitor, Languages, Home, ListVideo, Radio } from "lucide-react";
import type { MeetingSummaryDTO, ProjectDTO, ThemePref, Locale, MeDTO } from "@ravenote/shared";
import { Logo } from "./Logo";
import { useAuth, useMe } from "../lib/auth";
import { api } from "../lib/api";
import { subscribe } from "../lib/data";
import { cx } from "../lib/format";

function SideLink({ to, icon, children, end }: { to: string; icon: React.ReactNode; children: React.ReactNode; end?: boolean }) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        cx("flex items-center gap-2 truncate rounded-lg px-2.5 py-1.5 text-sm", isActive ? "bg-paper-3/70 font-medium dark:bg-ink-3" : "hover:bg-paper-2 dark:hover:bg-ink-2")
      }
    >
      {icon}
      <span className="truncate">{children}</span>
    </NavLink>
  );
}

export function AppShell() {
  const { t } = useTranslation();
  const me = useMe();
  const { logout, setMe } = useAuth();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const [projects, setProjects] = useState<ProjectDTO[]>([]);
  const [recents, setRecents] = useState<MeetingSummaryDTO[]>([]);

  useEffect(() => {
    const loadP = () => api.get<ProjectDTO[]>("/api/projects").then(setProjects).catch(() => {});
    const loadM = () => api.get<MeetingSummaryDTO[]>("/api/meetings?limit=8").then(setRecents).catch(() => {});
    loadP();
    loadM();
    const u1 = subscribe("projects", loadP);
    const u2 = subscribe("meetings", loadM);
    return () => {
      u1();
      u2();
    };
  }, []);

  async function updatePref(patch: { theme?: ThemePref; locale?: Locale }) {
    const m = await api.patch<MeDTO>("/api/me", patch);
    setMe(m);
  }

  const sidebar = (
    <aside className="flex h-full w-64 shrink-0 flex-col border-r border-paper-3 bg-paper-2/60 p-3 dark:border-ink-3 dark:bg-ink-2/60">
      <div className="mb-4 flex items-center justify-between px-1">
        <Logo />
        <button className="md:hidden" onClick={() => setOpen(false)} aria-label={t("common.close")}>
          <X className="size-5" />
        </button>
      </div>
      <button
        onClick={() => nav("/meetings/new")}
        className="mb-3 flex items-center justify-center gap-2 rounded-lg bg-amber px-3 py-2 text-sm font-medium text-ink hover:bg-amber-dark"
      >
        <Plus className="size-4" /> {t("nav.newMeeting")}
      </button>
      <nav className="space-y-0.5">
        <SideLink to="/" end icon={<Home className="size-4" />}>
          {t("nav.home")}
        </SideLink>
        <SideLink to="/meetings" icon={<ListVideo className="size-4" />}>
          {t("nav.meetings")}
        </SideLink>
        <SideLink to="/projects" end icon={<FolderKanban className="size-4" />}>
          {t("nav.projects")}
        </SideLink>
      </nav>
      <div className="mt-4 min-h-0 flex-1 overflow-y-auto">
        {projects.length > 0 && (
          <div className="mb-4">
            <div className="label px-2.5">{t("nav.projects")}</div>
            {projects.slice(0, 8).map((p) => (
              <SideLink key={p.id} to={`/projects/${p.id}`} icon={<span className="size-1.5 rounded-full bg-slate-blue" />}>
                {p.name}
              </SideLink>
            ))}
          </div>
        )}
        <div>
          <div className="label px-2.5">{t("nav.recents")}</div>
          {recents.length === 0 && <div className="muted px-2.5 text-xs">{t("nav.noRecents")}</div>}
          {recents.map((m) => (
            <SideLink key={m.id} to={m.status === "live" || m.status === "paused" ? `/meetings/${m.id}/live` : `/meetings/${m.id}`} icon={m.status === "live" ? <Radio className="size-3.5 text-red-500" /> : <span className="size-1.5 rounded-full bg-paper-3 dark:bg-ink-3" />}>
              {m.title || t("meeting.untitled")}
            </SideLink>
          ))}
        </div>
      </div>
      <div className="mt-3 space-y-2 border-t border-paper-3 pt-3 dark:border-ink-3">
        <SideLink to="/settings" icon={<Settings className="size-4" />}>
          {t("nav.settings")}
        </SideLink>
        <div className="flex items-center gap-1 px-1">
          {(["light", "system", "dark"] as ThemePref[]).map((th) => (
            <button
              key={th}
              title={t(`theme.${th}`)}
              aria-label={t(`theme.${th}`)}
              onClick={() => updatePref({ theme: th })}
              className={cx("rounded-md p-1.5", me.user.theme === th ? "bg-paper-3 dark:bg-ink-3" : "opacity-60 hover:opacity-100")}
            >
              {th === "light" ? <Sun className="size-4" /> : th === "dark" ? <Moon className="size-4" /> : <Monitor className="size-4" />}
            </button>
          ))}
          <button
            className="ml-auto flex items-center gap-1 rounded-md px-1.5 py-1 text-xs opacity-70 hover:opacity-100"
            onClick={() => updatePref({ locale: me.user.locale === "en" ? "zh-TW" : "en" })}
            title={t("settings.language")}
          >
            <Languages className="size-4" /> {me.user.locale === "en" ? "繁中" : "EN"}
          </button>
        </div>
        <div className="flex items-center gap-2 px-1">
          <div className="flex size-7 items-center justify-center rounded-full bg-slate-blue text-xs font-semibold text-white">{(me.user.name || me.user.email).slice(0, 1).toUpperCase()}</div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium">{me.user.name || me.user.username}</div>
            <div className="muted truncate text-xs">
              {me.workspace.name} · {t(`roles.${me.workspace.role}`)}
            </div>
          </div>
          <button
            title={t("nav.signOut")}
            aria-label={t("nav.signOut")}
            onClick={async () => {
              await logout();
              nav("/sign-in");
            }}
            className="rounded p-1 opacity-60 hover:opacity-100"
          >
            <LogOut className="size-4" />
          </button>
        </div>
      </div>
    </aside>
  );

  return (
    <div className="flex h-full">
      <div className="hidden md:block">{sidebar}</div>
      {open && (
        <div className="fixed inset-0 z-30 flex md:hidden">
          {sidebar}
          <div className="flex-1 bg-black/30" onClick={() => setOpen(false)} />
        </div>
      )}
      <main className="min-w-0 flex-1 overflow-y-auto">
        <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-paper-3 bg-paper/90 px-3 py-2 backdrop-blur md:hidden dark:border-ink-3 dark:bg-ink/90">
          <button onClick={() => setOpen(true)} aria-label={t("nav.menu")}>
            <Menu className="size-5" />
          </button>
          <Logo />
        </div>
        <Outlet />
      </main>
    </div>
  );
}
