import { useState } from "react";
import { useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { api, errMsg } from "../../lib/api";
import { useAuth, useMe } from "../../lib/auth";
import { useToast } from "../../lib/toast";
import { Button } from "../../components/ui";
import { Section } from "./Section";

export function AccountSettings() {
  const { t } = useTranslation();
  const me = useMe();
  const { logout } = useAuth();
  const nav = useNavigate();
  const toast = useToast();
  const [confirmText, setConfirmText] = useState("");
  const [busy, setBusy] = useState(false);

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

  return (
    <Section title={t("account.dangerTitle")} description={t("account.dangerDescription")}>
      <p className="mb-2 text-sm">{t("account.typeEmail", { email: me.user.email })}</p>
      <div className="flex gap-2">
        <input className="input" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} />
        <Button variant="danger" onClick={del} loading={busy} disabled={confirmText !== me.user.email}>
          {t("account.delete")}
        </Button>
      </div>
    </Section>
  );
}
