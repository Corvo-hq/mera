import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Fingerprint, UserPlus, Check, X } from "lucide-react";
import type { FriendDTO } from "@ravenote/shared";
import { api, errMsg } from "../../lib/api";
import { useAsync } from "../../lib/useAsync";
import { useToast } from "../../lib/toast";
import { useMe } from "../../lib/auth";
import { Badge, Button, PageLoader } from "../../components/ui";
import { Section } from "./Section";

export function FriendsSettings() {
  const { t } = useTranslation();
  const me = useMe();
  const toast = useToast();
  const list = useAsync(() => api.get<FriendDTO[]>("/api/friends"));
  const [username, setUsername] = useState("");

  async function act(fn: () => Promise<unknown>, okMsg?: string) {
    try {
      await fn();
      if (okMsg) toast(okMsg);
      await list.reload();
    } catch (e) {
      toast(errMsg(e), "error");
    }
  }

  return (
    <Section title={t("settings.tabs.friends")} description={t("friends.description")}>
      <p className="muted mb-3 text-xs">{t("friends.yourUsername", { username: me.user.username })}</p>
      <form
        className="mb-5 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void act(async () => {
            await api.post("/api/friends", { username: username.replace(/^@/, "") });
            setUsername("");
          }, t("friends.sent"));
        }}
      >
        <input className="input" required placeholder={t("friends.usernamePlaceholder")} value={username} onChange={(e) => setUsername(e.target.value)} />
        <Button type="submit" variant="primary">
          <UserPlus className="size-4" /> {t("friends.add")}
        </Button>
      </form>
      {list.loading ? (
        <PageLoader />
      ) : !list.data?.length ? (
        <p className="muted text-sm">{t("friends.none")}</p>
      ) : (
        <ul className="divide-y divide-paper-3 dark:divide-ink-3">
          {list.data.map((f) => (
            <li key={f.userId} className="flex items-center gap-3 py-2.5 text-sm">
              <div className="flex-1">
                <div className="font-medium">{f.name}</div>
                <div className="muted text-xs">@{f.username}</div>
              </div>
              {f.hasVoiceprint && (
                <Badge tone="green">
                  <Fingerprint className="size-3" /> {t("common.hasVoiceprint")}
                </Badge>
              )}
              {f.status === "incoming" ? (
                <>
                  <Button size="sm" variant="primary" onClick={() => act(() => api.post(`/api/friends/${f.userId}/accept`))}>
                    <Check className="size-3.5" /> {t("friends.accept")}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => act(() => api.del(`/api/friends/${f.userId}`))}>
                    <X className="size-3.5" /> {t("friends.decline")}
                  </Button>
                </>
              ) : (
                <>
                  {f.status === "outgoing" && <Badge>{t("friends.pending")}</Badge>}
                  <Button size="sm" variant="ghost" onClick={() => confirm(t("friends.confirmRemove")) && act(() => api.del(`/api/friends/${f.userId}`))}>
                    {f.status === "outgoing" ? t("common.cancel") : t("friends.remove")}
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
