import { useState } from "react";
import { useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { Mail, Monitor, LogOut, Trash2 } from "lucide-react";
import type { SessionDTO, SignInMethodsDTO } from "@mera/shared";
import { api, errMsg } from "../../lib/api";
import { useAuth, useMe } from "../../lib/auth";
import { useAsync } from "../../lib/useAsync";
import { useToast } from "../../lib/toast";
import { Badge, Button, PageLoader } from "../../components/ui";
import { fmtDate } from "../../lib/format";
import { Section } from "./Section";

/** "Chrome on macOS" from a user agent, without a dependency. */
export function deviceName(ua: string): string {
  if (!ua) return "—";
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : /curl|node|undici/i.test(ua) ? "API client" : "Browser";
  const os = /Windows/.test(ua) ? "Windows" : /iPhone|iPad/.test(ua) ? "iOS" : /Mac OS X/.test(ua) ? "macOS" : /Android/.test(ua) ? "Android" : /Linux/.test(ua) ? "Linux" : "";
  return os ? `${browser} (${os})` : browser;
}

export function AccountSettings() {
  const { t, i18n } = useTranslation();
  const me = useMe();
  const { logout } = useAuth();
  const nav = useNavigate();
  const toast = useToast();
  const methods = useAsync(() => api.get<SignInMethodsDTO>("/api/auth/methods"));
  const sessions = useAsync(() => api.get<SessionDTO[]>("/api/sessions"));
  const [confirmText, setConfirmText] = useState("");
  const [busy, setBusy] = useState(false);

  async function act(fn: () => Promise<unknown>, ok: string) {
    try {
      await fn();
      await sessions.reload();
      toast(ok);
    } catch (e) {
      toast(errMsg(e), "error");
    }
  }

  async function del() {
    setBusy(true);
    try {
      await api.del("/api/me");
      await logout();
      nav("/sign-in");
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setBusy(false);
    }
  }

  const others = (sessions.data ?? []).filter((s) => !s.current).length;

  return (
    <>
      <Section title={t("security.methods")} description={t("security.methodsBody")}>
        {methods.loading ? (
          <PageLoader />
        ) : (
          <ul className="divide-y divide-paper-3 text-sm dark:divide-ink-3">
            <li className="flex items-center gap-3 py-2.5">
              <Mail className="size-4" />
              <div className="flex-1">
                <div className="font-medium">{t("security.emailCode")}</div>
                <div className="muted text-xs">{methods.data?.email}</div>
              </div>
              <Badge tone="green">{t("security.connected")}</Badge>
            </li>
            <li className="flex items-center gap-3 py-2.5">
              <span className="flex size-4 items-center justify-center text-xs font-bold">G</span>
              <div className="flex-1">
                <div className="font-medium">Google</div>
                <div className="muted text-xs">{methods.data?.google.connectedEmail ?? (methods.data?.google.available ? t("security.googleNotLinked") : t("security.googleUnavailable"))}</div>
              </div>
              {methods.data?.google.connectedEmail ? (
                <Badge tone="green">{t("security.connected")}</Badge>
              ) : (
                methods.data?.google.available && (
                  <Button size="sm" variant="secondary" onClick={() => (location.href = "/api/google/connect")}>
                    {t("security.connect")}
                  </Button>
                )
              )}
            </li>
          </ul>
        )}
      </Section>

      <Section
        title={t("security.sessions")}
        description={t("security.sessionsBody")}
        actions={
          others > 0 && (
            <Button size="sm" variant="secondary" onClick={() => act(() => api.post("/api/sessions/revoke-others"), t("security.signedOutOthers"))}>
              <LogOut className="size-3.5" /> {t("security.signOutOthers")}
            </Button>
          )
        }
      >
        {sessions.loading ? (
          <PageLoader />
        ) : (
          <ul className="divide-y divide-paper-3 text-sm dark:divide-ink-3">
            {sessions.data?.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-3 py-2.5">
                <Monitor className="size-4" />
                <div className="min-w-0 flex-1">
                  <div className="font-medium">
                    {deviceName(s.userAgent)} {s.current && <Badge tone="blue">{t("security.current")}</Badge>}
                  </div>
                  <div className="muted flex flex-wrap gap-x-3 text-xs">
                    {s.ip && <span>{s.ip}</span>}
                    <span>{t("security.lastSeen", { date: fmtDate(s.lastSeenAt ?? s.createdAt, i18n.language) })}</span>
                  </div>
                </div>
                {!s.current && (
                  <Button size="sm" variant="ghost" onClick={() => act(() => api.del(`/api/sessions/${s.id}`), t("security.signedOut"))}>
                    {t("nav.signOut")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title={t("account.dangerTitle")} description={t("account.dangerDescription")}>
        <div className="rounded-lg border border-red-200 bg-red-50/60 p-4 dark:border-red-900/50 dark:bg-red-950/20">
          <label className="mb-1.5 block break-all text-sm" htmlFor="confirm-delete">
            {t("account.typeEmail", { email: me.user.email })}
          </label>
          <input id="confirm-delete" className="input max-w-md" autoComplete="off" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} placeholder={me.user.email} />
          <div className="mt-3 flex justify-end border-t border-red-200 pt-3 dark:border-red-900/50">
            <Button variant="danger" onClick={del} loading={busy} disabled={confirmText !== me.user.email}>
              <Trash2 className="size-4" /> {t("account.delete")}
            </Button>
          </div>
        </div>
      </Section>
    </>
  );
}
