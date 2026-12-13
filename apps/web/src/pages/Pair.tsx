import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import { Laptop, Check, X } from "lucide-react";
import { api, errMsg } from "../lib/api";
import { Button, ErrorBox, PageLoader } from "../components/ui";

/** Approve a desktop app's sign-in: the app shows the same code and opened this page. */
export function PairPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const [code, setCode] = useState(params.get("code") ?? "");
  const [info, setInfo] = useState<{ userCode: string; deviceName: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!params.get("code"));
  const [done, setDone] = useState<"approved" | "denied" | null>(null);
  const [busy, setBusy] = useState(false);

  async function lookup(c: string) {
    setLoading(true);
    setError(null);
    try {
      setInfo(await api.get(`/api/devices/pair?code=${encodeURIComponent(c)}`));
    } catch (e) {
      setInfo(null);
      setError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    if (params.get("code")) void lookup(params.get("code")!);
  }, [params]);

  async function answer(approve: boolean) {
    if (!info) return;
    setBusy(true);
    try {
      await api.post("/api/devices/pair/approve", { code: info.userCode, approve });
      setDone(approve ? "approved" : "denied");
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-md px-5 py-12" data-testid="pair-page">
      <div className="mb-5 flex items-center gap-2">
        <Laptop className="size-5 opacity-70" />
        <h1 className="text-lg font-semibold">{t("pair.title")}</h1>
      </div>
      {done ? (
        <p className="surface p-4 text-sm" data-testid="pair-done">
          {done === "approved" ? t("pair.approved") : t("pair.denied")}
        </p>
      ) : loading ? (
        <PageLoader />
      ) : info ? (
        <div className="surface space-y-4 p-5">
          <p className="text-sm">{t("pair.ask", { name: info.deviceName })}</p>
          <p className="text-center font-mono text-2xl tracking-widest" data-testid="pair-code">
            {info.userCode}
          </p>
          <p className="muted text-xs">{t("pair.check")}</p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => void answer(false)} disabled={busy}>
              <X className="size-4" /> {t("pair.deny")}
            </Button>
            <Button variant="accent" onClick={() => void answer(true)} loading={busy}>
              <Check className="size-4" /> {t("pair.approve")}
            </Button>
          </div>
        </div>
      ) : (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void lookup(code);
          }}
        >
          {error && <ErrorBox message={error} />}
          <label className="block text-sm">
            {t("pair.enterCode")}
            <input className="input mt-1 font-mono uppercase tracking-widest" value={code} onChange={(e) => setCode(e.target.value)} placeholder="ABCD-EFGH" />
          </label>
          <Button variant="accent" type="submit" disabled={code.trim().length < 8}>
            {t("pair.next")}
          </Button>
        </form>
      )}
      {error && info && <ErrorBox message={error} />}
    </div>
  );
}
