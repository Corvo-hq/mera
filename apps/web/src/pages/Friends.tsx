import { useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router";
import QRCode from "qrcode";
import { useTranslation } from "react-i18next";
import { Fingerprint, UserPlus, Check, X, Copy, QrCode, Info } from "lucide-react";
import type { FriendDTO } from "@ravenote/shared";
import { api, errMsg } from "../lib/api";
import { useAsync } from "../lib/useAsync";
import { useToast } from "../lib/toast";
import { useMe } from "../lib/auth";
import { Badge, Button, Modal, PageLoader } from "../components/ui";
import { Avatar } from "../components/Avatar";
import { Section } from "./settings/Section";

/** Friends: people whose voiceprints may label their lines in your meetings (and yours in theirs). /add/:username prefills an invite. */
export function FriendsPage() {
  const { t } = useTranslation();
  const me = useMe();
  const toast = useToast();
  const nav = useNavigate();
  const { username: invited } = useParams();
  const list = useAsync(() => api.get<FriendDTO[]>("/api/friends"));
  const [username, setUsername] = useState(invited ?? "");
  const [qr, setQr] = useState<string | null>(null);
  const [qrOpen, setQrOpen] = useState(false);
  const link = `${location.origin}/add/${me.user.username}`;

  useEffect(() => {
    QRCode.toDataURL(link, { margin: 1, width: 240, color: { dark: "#14161a", light: "#ffffff" } }).then(setQr).catch(() => setQr(null));
  }, [link]);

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
    <div className="mx-auto max-w-3xl space-y-5 p-6">
      <h1 className="text-xl font-semibold">{t("nav.friends")}</h1>
      <Section title={t("friends.shareTitle")} description={t("friends.shareBody")}>
        <div className="flex flex-wrap items-center gap-3">
          <Avatar name={me.user.name || me.user.username} src={me.user.avatarUrl} className="size-10 text-sm" />
          <div className="min-w-0 flex-1">
            <div className="font-medium">{me.user.name}</div>
            <div className="muted truncate text-xs">{link}</div>
          </div>
          <Button size="sm" variant="secondary" onClick={() => navigator.clipboard.writeText(link).then(() => toast(t("common.copied")))}>
            <Copy className="size-3.5" /> {t("friends.copyLink")}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setQrOpen(true)} disabled={!qr}>
            <QrCode className="size-3.5" /> {t("friends.showQr")}
          </Button>
        </div>
        <Modal open={qrOpen} onClose={() => setQrOpen(false)} title={t("friends.qrTitle")}>
          <div className="flex flex-col items-center gap-3 text-center">
            {qr && <img src={qr} alt={link} className="size-60 rounded-lg bg-white p-2" />}
            <div className="font-medium">@{me.user.username}</div>
            <p className="muted text-sm">{t("friends.qrHint")}</p>
          </div>
        </Modal>
      </Section>
      <Section title={t("friends.addTitle")} description={t("friends.description")}>
      {invited && invited !== me.user.username && <p className="mb-3 rounded-lg bg-amber/10 px-3 py-2 text-sm">{t("friends.invitedBy", { username: invited })}</p>}
      <form
        className="mb-5 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void act(async () => {
            await api.post("/api/friends", { username: username.replace(/^@/, "") });
            setUsername("");
            if (invited) nav("/friends", { replace: true });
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
        <p className="muted mt-4 flex items-start gap-1.5 text-xs">
          <Info className="mt-0.5 size-3.5 shrink-0" /> {t("friends.unfriendNote")}
        </p>
      </Section>
    </div>
  );
}
