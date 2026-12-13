import { useEffect, useState } from "react";
import { Navigate, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import { Mail } from "lucide-react";
import type { MeDTO } from "@mera/shared";
import { api, errMsg } from "../lib/api";
import { useAuth } from "../lib/auth";
import { Button, ErrorBox, PageLoader } from "../components/ui";
import { MarkIcon } from "../components/Logo";
import { setLocale } from "../i18n";

export function SignInPage() {
  const { t, i18n } = useTranslation();
  const { me, loading, setMe } = useAuth();
  const [params] = useSearchParams();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"email" | "code">("email");
  const [devCode, setDevCode] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(() => {
    const e = params.get("error");
    return e === "google" ? t("signIn.googleFailed") : e === "google_email" ? t("signIn.googleEmail") : e;
  });
  const [google, setGoogle] = useState(false);

  useEffect(() => {
    api.get<{ email: boolean; google: boolean }>("/api/auth/providers").then((p) => setGoogle(p.google)).catch(() => {});
  }, []);

  if (loading) return <PageLoader />;
  if (me) return <Navigate to={params.get("next") || "/"} replace />;

  async function sendCode(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ ok: boolean; devCode?: string }>("/api/auth/email/start", { email });
      setDevCode(r.devCode ?? null);
      setStep("code");
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const m = await api.post<MeDTO>("/api/auth/email/verify", { email, code: code.trim() });
      setMe(m);
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-full items-center justify-center bg-paper p-4 dark:bg-ink">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center gap-3 text-center">
          <MarkIcon className="size-12" />
          <h1 className="text-2xl font-semibold tracking-tight">{t("signIn.title")}</h1>
          <p className="muted text-sm">{t("signIn.subtitle")}</p>
        </div>
        <div className="surface space-y-4 p-6">
          {step === "email" ? (
            <form onSubmit={sendCode} className="space-y-3">
              <label className="block">
                <span className="label">{t("signIn.email")}</span>
                <input className="input" type="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" />
              </label>
              <Button type="submit" variant="primary" className="w-full" loading={busy}>
                <Mail className="size-4" /> {t("signIn.continueEmail")}
              </Button>
            </form>
          ) : (
            <form onSubmit={verify} className="space-y-3">
              <p className="text-sm">{t("signIn.codeSent", { email })}</p>
              <label className="block">
                <span className="label">{t("signIn.code")}</span>
                <input
                  className="input text-center font-mono text-lg tracking-[0.4em]"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  required
                  autoFocus
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                />
              </label>
              {devCode && <div className="rounded-md bg-amber/15 px-3 py-2 text-xs">{t("signIn.devCode", { code: devCode })}</div>}
              <Button type="submit" variant="primary" className="w-full" loading={busy} disabled={code.length !== 6}>
                {t("signIn.verify")}
              </Button>
              <button type="button" className="muted w-full text-xs underline" onClick={() => setStep("email")}>
                {t("signIn.useOther")}
              </button>
            </form>
          )}
          {google && (
            <>
              <div className="muted flex items-center gap-3 text-xs">
                <div className="h-px flex-1 bg-paper-3 dark:bg-ink-3" />
                {t("signIn.or")}
                <div className="h-px flex-1 bg-paper-3 dark:bg-ink-3" />
              </div>
              <a href={`/api/auth/google/start${params.get("next") ? `?next=${encodeURIComponent(params.get("next")!)}` : ""}`} className="flex w-full items-center justify-center gap-2 rounded-lg border border-paper-3 px-3 py-2 text-sm font-medium hover:bg-paper-2 dark:border-ink-3 dark:hover:bg-ink-3">
                <svg viewBox="0 0 48 48" className="size-4" aria-hidden>
                  <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
                  <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
                  <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
                  <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
                </svg>
                {t("signIn.continueGoogle")}
              </a>
            </>
          )}
          {error && <ErrorBox message={error} />}
        </div>
        <div className="mt-4 flex justify-center gap-3 text-xs">
          {(["zh-TW", "en"] as const).map((l) => (
            <button key={l} onClick={() => setLocale(l)} className={i18n.language === l ? "font-semibold" : "muted"}>
              {l === "en" ? "English" : "繁體中文"}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
