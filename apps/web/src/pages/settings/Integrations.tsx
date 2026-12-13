import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router";
import { Copy, Trash2, Plus, Link2, Unlink, Video } from "lucide-react";
import type { McpTokenDTO } from "@mera/shared";
import { api, errMsg } from "../../lib/api";
import { useAsync } from "../../lib/useAsync";
import { useToast } from "../../lib/toast";
import { Badge, Button, PageLoader } from "../../components/ui";
import { fmtDate } from "../../lib/format";
import { Section } from "./Section";

const CONNECT_URL = `/api/google/connect?next=${encodeURIComponent("/settings/integrations?google=connected")}`;

export function IntegrationsSettings() {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const google = useAsync(() => api.get<{ configured: boolean; connected: boolean; email: string | null }>("/api/google/status"));
  const tokens = useAsync(() => api.get<McpTokenDTO[]>("/api/mcp/tokens"));
  const [name, setName] = useState("Claude");
  const [fresh, setFresh] = useState<McpTokenDTO | null>(null);
  const mcpUrl = `${location.origin}/mcp`;
  const [params] = useSearchParams();
  // the desktop app sends people here with ?connect=google: go straight on to Google's consent
  const autoConnect = params.get("connect") === "google" && google.data?.configured && !google.data.connected;
  useEffect(() => {
    if (autoConnect) location.assign(CONNECT_URL);
  }, [autoConnect]);

  async function createToken(e: React.FormEvent) {
    e.preventDefault();
    try {
      const tok = await api.post<McpTokenDTO>("/api/mcp/tokens", { name });
      setFresh(tok);
      await tokens.reload();
    } catch (err) {
      toast(errMsg(err), "error");
    }
  }

  const copy = (s: string) => navigator.clipboard?.writeText(s).then(() => toast(t("common.copied")));

  return (
    <>
      <Section title="Google Calendar & Meet" description={t("integrations.googleDescription")}>
        {google.loading ? (
          <PageLoader />
        ) : !google.data?.configured ? (
          <p className="text-sm">
            {t("integrations.googleNotConfigured")}{" "}
            <Link to="/settings/providers" className="underline">
              {t("settings.tabs.providers")}
            </Link>
          </p>
        ) : google.data.connected ? (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <Video className="size-5 text-slate-blue" />
            <span className="flex-1">{t("integrations.googleConnected", { email: google.data.email ?? "" })}</span>
            <Button
              variant="ghost"
              onClick={async () => {
                await api.del("/api/google");
                await google.reload();
              }}
            >
              <Unlink className="size-4" /> {t("integrations.disconnect")}
            </Button>
          </div>
        ) : (
          <a href={CONNECT_URL} className="inline-flex items-center gap-1.5 rounded-lg bg-ink px-3 py-2 text-sm font-medium text-paper dark:bg-paper dark:text-ink">
            <Link2 className="size-4" /> {t("integrations.connectGoogle")}
          </a>
        )}
        <p className="muted mt-3 text-xs">{t("integrations.googleScopes")}</p>
      </Section>

      <Section title={t("integrations.mcpTitle")} description={t("integrations.mcpDescription")}>
        <div className="mb-4 space-y-2 text-sm">
          <div className="label">{t("integrations.mcpUrl")}</div>
          <div className="flex gap-2">
            <code className="flex-1 truncate rounded-lg bg-paper-2 px-3 py-2 text-xs dark:bg-ink-3">{mcpUrl}</code>
            <Button variant="secondary" size="sm" onClick={() => copy(mcpUrl)}>
              <Copy className="size-3.5" />
            </Button>
          </div>
          <p className="muted text-xs">{t("integrations.mcpHowTo")}</p>
        </div>
        <form onSubmit={createToken} className="mb-4 flex gap-2">
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={t("integrations.tokenName")} />
            <Button type="submit" variant="primary">
              <Plus className="size-4" /> {t("integrations.createToken")}
            </Button>
          </form>
        {fresh?.token && (
          <div className="mb-4 rounded-lg border border-amber/60 bg-amber/10 p-3 text-sm">
            <p className="mb-2 font-medium">{t("integrations.tokenOnce")}</p>
            <div className="flex gap-2">
              <code className="flex-1 break-all rounded bg-white px-2 py-1 text-xs dark:bg-ink">{fresh.token}</code>
              <Button size="sm" variant="secondary" onClick={() => copy(fresh.token!)}>
                <Copy className="size-3.5" />
              </Button>
            </div>
          </div>
        )}
        {tokens.loading ? (
          <PageLoader />
        ) : !tokens.data?.length ? (
          <p className="muted text-sm">{t("integrations.noTokens")}</p>
        ) : (
          <ul className="divide-y divide-paper-3 text-sm dark:divide-ink-3">
            {tokens.data.map((tk) => (
              <li key={tk.id} className="flex items-center gap-3 py-2">
                <span className="flex-1 font-medium">{tk.name}</span>
                <span className="muted text-xs">{t("integrations.created", { date: fmtDate(tk.createdAt, i18n.language) })}</span>
                {tk.lastUsedAt ? <Badge>{t("integrations.lastUsed", { date: fmtDate(tk.lastUsedAt, i18n.language) })}</Badge> : <Badge>{t("integrations.neverUsed")}</Badge>}
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-red-600"
                  onClick={async () => {
                    await api.del(`/api/mcp/tokens/${tk.id}`);
                    await tokens.reload();
                  }}
                >
                  <Trash2 className="size-3.5" /> {t("integrations.revoke")}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}
