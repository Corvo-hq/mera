import { useEffect, useState } from "react";
import { NavLink, Outlet, useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { Plus, FolderKanban, Settings, LogOut, Menu, X, Sun, Moon, Monitor, Languages, Home, ListVideo, Radio, Search, UserPlus, PanelLeftClose, PanelLeftOpen, ChevronsUpDown, UserRound } from "lucide-react";
import type { MeetingSummaryDTO, ProjectDTO, ThemePref, Locale, MeDTO } from "@mera/shared";
import { Logo } from "./Logo";
import { useAuth, useMe } from "../lib/auth";
import { api } from "../lib/api";
import { subscribe } from "../lib/data";
import { cx } from "../lib/format";
import { Avatar } from "./Avatar";
import { CommandPalette } from "./CommandPalette";
import { MenuDivider, MenuItem, Popover } from "./Popover";

const COLLAPSE_KEY = "mera.sidebarCollapsed";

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
  const [searchOpen, setSearchOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSE_KEY) === "1");

  useEffect(() => {
    localStorage.setItem(COLLAPSE_KEY, collapsed ? "1" : "0");
  }, [collapsed]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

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
        <button className="hidden rounded p-1 opacity-60 hover:opacity-100 md:block" onClick={() => setCollapsed(true)} title={t("nav.collapse")} aria-label={t("nav.collapse")}>
          <PanelLeftClose className="size-4" />
        </button>
      </div>
      <button
        onClick={() => {
          setOpen(false);
          setSearchOpen(true);
        }}
        className="mb-2 flex items-center gap-2 rounded-lg border border-paper-3 bg-paper px-2.5 py-1.5 text-sm text-ink/60 hover:text-ink dark:border-ink-3 dark:bg-ink dark:text-paper/60 dark:hover:text-paper"
      >
        <Search className="size-4" /> <span className="flex-1 text-left">{t("search.button")}</span>
        <kbd className="rounded border border-paper-3 px-1 text-[10px] dark:border-ink-3">{isMac ? "⌘K" : "Ctrl K"}</kbd>
      </button>
      <button
        onClick={() => nav("/?compose=1")}
        className="mb-3 flex items-center justify-center gap-2 rounded-lg bg-ink px-3 py-2 text-sm font-medium text-paper shadow-xs hover:bg-ink-3 dark:bg-paper dark:text-ink dark:hover:bg-paper-2"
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
        <SideLink to="/friends" icon={<UserPlus className="size-4" />}>
          {t("nav.friends")}
        </SideLink>
        <SideLink to="/settings" icon={<Settings className="size-4" />}>
          {t("nav.settings")}
        </SideLink>
      </nav>
      <div className="mt-4 min-h-0 flex-1 overflow-y-auto">
        {projects.length > 0 && (
          <div className="mb-4">
            <div className="label px-2.5">{t("nav.projects")}</div>
            {projects.slice(0, 8).map((p) => (
              <SideLink key={p.id} to={`/projects/${p.id}`} icon={null}>
                {p.name}
              </SideLink>
            ))}
          </div>
        )}
        <div>
          <div className="label px-2.5">{t("nav.recents")}</div>
          {recents.length === 0 && <div className="muted px-2.5 text-xs">{t("nav.noRecents")}</div>}
          {recents.map((m) => (
            <SideLink key={m.id} to={m.status === "live" || m.status === "paused" ? `/meetings/${m.id}/live` : `/meetings/${m.id}`} icon={m.status === "live" ? <Radio className="size-3.5 text-red-500" /> : null}>
              {m.title || t("meeting.untitled")}
            </SideLink>
          ))}
        </div>
      </div>
      <div className="mt-3 border-t border-paper-3 pt-3 dark:border-ink-3">
        <Popover
          side="top"
          trigger={() => (
            <button type="button" className="flex w-full items-center gap-2 rounded-lg px-1.5 py-1.5 text-left hover:bg-paper-2 dark:hover:bg-ink-2">
              <Avatar name={me.user.name || me.user.email} src={me.user.avatarUrl} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{me.user.name || me.user.username}</span>
                <span className="muted block truncate text-xs">{me.user.email}</span>
              </span>
              <ChevronsUpDown className="size-4 opacity-50" />
            </button>
          )}
        >
          {(close) => (
            <div className="w-60">
              <div className="px-2.5 py-1.5">
                <div className="truncate text-sm font-medium">{me.user.name || me.user.username}</div>
                <div className="muted truncate text-xs">@{me.user.username}</div>
                <div className="mt-0.5 flex items-baseline gap-2 text-xs">
                  <span className="truncate">{me.workspace.name}</span>
                  <span className="muted shrink-0">{t(`roles.${me.workspace.role}`)}</span>
                </div>
              </div>
              <MenuDivider />
              <MenuItem onClick={() => (close(), nav("/settings/profile"))}>
                <UserRound className="size-4" /> {t("settings.tabs.profile")}
              </MenuItem>
              <MenuItem onClick={() => (close(), nav("/settings"))}>
                <Settings className="size-4" /> {t("nav.settings")}
              </MenuItem>
              <MenuDivider />
              <div className="flex items-center gap-1 px-2 py-1">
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
              <MenuDivider />
              <MenuItem
                onClick={async () => {
                  close();
                  await logout();
                  nav("/sign-in");
                }}
              >
                <LogOut className="size-4" /> {t("nav.signOut")}
              </MenuItem>
            </div>
          )}
        </Popover>
      </div>
    </aside>
  );

  return (
    <div className="flex h-full">
      <div className={cx("hidden", !collapsed && "md:block")}>{sidebar}</div>
      {collapsed && (
        <div className="hidden w-12 shrink-0 flex-col items-center gap-2 border-r border-paper-3 bg-paper-2/60 py-3 md:flex dark:border-ink-3 dark:bg-ink-2/60">
          <button className="rounded p-1.5 opacity-70 hover:opacity-100" onClick={() => setCollapsed(false)} title={t("nav.expand")} aria-label={t("nav.expand")}>
            <PanelLeftOpen className="size-4" />
          </button>
          <button className="rounded p-1.5 opacity-70 hover:opacity-100" onClick={() => setSearchOpen(true)} title={t("search.button")} aria-label={t("search.button")}>
            <Search className="size-4" />
          </button>
          <button className="rounded bg-ink p-1.5 text-paper dark:bg-paper dark:text-ink" onClick={() => nav("/?compose=1")} title={t("nav.newMeeting")} aria-label={t("nav.newMeeting")}>
            <Plus className="size-4" />
          </button>
        </div>
      )}
      <CommandPalette open={searchOpen} onClose={() => setSearchOpen(false)} />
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
