import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Fingerprint, Trash2, Mail } from "lucide-react";
import { roleAtLeast, type InviteDTO, type MemberDTO, type WorkspaceRole, type MeDTO } from "@mera/shared";
import { api, errMsg } from "../../lib/api";
import { useAuth, useMe } from "../../lib/auth";
import { useAsync } from "../../lib/useAsync";
import { useToast } from "../../lib/toast";
import { Badge, Button, PageLoader } from "../../components/ui";
import { Section } from "./Section";

const ROLES: WorkspaceRole[] = ["owner", "admin", "member", "viewer"];

export function TeamSettings() {
  const { t } = useTranslation();
  const me = useMe();
  const { setMe } = useAuth();
  const toast = useToast();
  const isAdmin = roleAtLeast(me.workspace.role, "admin");
  const isOwner = me.workspace.role === "owner";
  const members = useAsync(() => api.get<MemberDTO[]>("/api/workspace/members"));
  const invites = useAsync(() => (isAdmin ? api.get<InviteDTO[]>("/api/workspace/invites") : Promise.resolve([] as InviteDTO[])));
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<WorkspaceRole>("member");
  const [wsName, setWsName] = useState(me.workspace.name);

  async function act(fn: () => Promise<unknown>) {
    try {
      await fn();
      await Promise.all([members.reload(), invites.reload()]);
    } catch (e) {
      toast(errMsg(e), "error");
    }
  }

  return (
    <>
      {isOwner && (
        <Section title={t("team.workspace")}>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void act(async () => {
                await api.patch("/api/workspace", { name: wsName });
                setMe(await api.get<MeDTO>("/api/me"));
                toast(t("common.saved"));
              });
            }}
          >
            <input className="input" value={wsName} onChange={(e) => setWsName(e.target.value)} />
            <Button type="submit" variant="primary">
              {t("common.save")}
            </Button>
          </form>
        </Section>
      )}
      <Section title={t("team.members")} description={t("team.membersHint")}>
        {members.loading ? (
          <PageLoader />
        ) : (
          <ul className="divide-y divide-paper-3 dark:divide-ink-3">
            {members.data?.map((m) => (
              <li key={m.userId} className="flex flex-wrap items-center gap-3 py-2.5 text-sm">
                <div className="min-w-0 flex-1">
                  <div className="font-medium">
                    {m.name || m.username} {m.userId === me.user.id && <span className="muted text-xs">({t("common.you")})</span>}
                  </div>
                  <div className="muted flex flex-wrap gap-x-3 text-xs">
                    <span>{m.email}</span>
                    <span>@{m.username}</span>
                  </div>
                </div>
                {m.hasVoiceprint ? (
                  <Badge tone="green">
                    <Fingerprint className="size-3" /> {t("common.hasVoiceprint")}
                  </Badge>
                ) : (
                  <Badge>{t("common.noVoiceprint")}</Badge>
                )}
                {isAdmin && m.userId !== me.user.id && (m.role !== "owner" || isOwner) ? (
                  <select className="input w-32 py-1 text-xs" value={m.role} onChange={(e) => act(() => api.patch(`/api/workspace/members/${m.userId}`, { role: e.target.value }))}>
                    {ROLES.filter((r) => isOwner || r !== "owner").map((r) => (
                      <option key={r} value={r}>
                        {t(`roles.${r}`)}
                      </option>
                    ))}
                  </select>
                ) : (
                  <Badge tone="blue">{t(`roles.${m.role}`)}</Badge>
                )}
                {isAdmin && m.userId !== me.user.id && m.role !== "owner" && (
                  <button onClick={() => confirm(t("team.confirmRemove")) && act(() => api.del(`/api/workspace/members/${m.userId}`))} aria-label={t("common.remove")}>
                    <Trash2 className="size-4 opacity-60" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>
      {isAdmin && (
        <Section title={t("team.invites")} description={t("team.invitesHint")}>
          <form
            className="mb-4 flex flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void act(async () => {
                await api.post("/api/workspace/invites", { email, role });
                setEmail("");
                toast(t("team.invited"));
              });
            }}
          >
            <input className="input min-w-56 flex-1" type="email" required placeholder="name@company.com" value={email} onChange={(e) => setEmail(e.target.value)} />
            <select className="input w-36" value={role} onChange={(e) => setRole(e.target.value as WorkspaceRole)}>
              {ROLES.filter((r) => r !== "owner").map((r) => (
                <option key={r} value={r}>
                  {t(`roles.${r}`)}
                </option>
              ))}
            </select>
            <Button type="submit" variant="primary">
              <Mail className="size-4" /> {t("team.invite")}
            </Button>
          </form>
          {invites.data?.length ? (
            <ul className="space-y-1 text-sm">
              {invites.data.map((i) => (
                <li key={i.id} className="flex items-center gap-2">
                  <span className="flex-1">{i.email}</span>
                  <Badge>{t(`roles.${i.role}`)}</Badge>
                  <button onClick={() => act(() => api.del(`/api/workspace/invites/${i.id}`))} aria-label={t("common.remove")}>
                    <Trash2 className="size-4 opacity-60" />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted text-sm">{t("team.noInvites")}</p>
          )}
        </Section>
      )}
      <Section title={t("team.rbacTitle")}>
        <table className="w-full text-sm">
          <tbody className="divide-y divide-paper-3 dark:divide-ink-3">
            {ROLES.map((r) => (
              <tr key={r}>
                <td className="w-28 py-2 font-medium">{t(`roles.${r}`)}</td>
                <td className="muted py-2">{t(`team.rbac.${r}`)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
    </>
  );
}
