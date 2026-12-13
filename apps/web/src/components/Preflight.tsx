import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { AlertTriangle, ArrowRight, CheckCircle2, ChevronDown, RefreshCw, ShieldCheck, XCircle } from "lucide-react";
import type { PreflightCheckDTO } from "@mera/shared";
import { api, errMsg } from "../lib/api";
import { cx } from "../lib/format";
import { Button, Spinner } from "./ui";

type Status = PreflightCheckDTO["status"];
export interface CheckRow {
  id: string;
  status: Status;
  code: string;
  provider?: string;
  detail?: string;
  fix?: string;
}

function browserName(): { desktopChromium: boolean; name: string } {
  const ua = navigator.userAgent;
  const mobile = /Android|iPhone|iPad|Mobile/i.test(ua);
  const edge = /Edg\//.test(ua);
  const chrome = /Chrome\//.test(ua) && !edge && !/OPR\//.test(ua);
  const name = edge ? "Edge" : chrome ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "this browser";
  return { desktopChromium: !mobile && (edge || chrome), name };
}

/** Checks that only the browser can answer: tab-audio support and microphone permission. */
async function clientChecks(needsTab: boolean): Promise<CheckRow[]> {
  const out: CheckRow[] = [];
  const b = browserName();
  if (needsTab) {
    const can = !!navigator.mediaDevices?.getDisplayMedia && b.desktopChromium;
    out.push(can ? { id: "browser", status: "ok", code: "browserOk", detail: b.name } : { id: "browser", status: "error", code: "browserNoTab", detail: b.name, fix: "/settings/meetings#capture" });
  }
  if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === "undefined") {
    out.push({ id: "mic", status: "error", code: "micUnsupported", detail: b.name });
    return out;
  }
  let state: PermissionState | "unknown" = "unknown";
  try {
    state = (await navigator.permissions.query({ name: "microphone" as PermissionName })).state;
  } catch {
    /* Firefox/Safari: no permission query for the mic */
  }
  const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
  const hasMic = devices.some((d) => d.kind === "audioinput");
  if (state === "denied") out.push({ id: "mic", status: "error", code: "micBlocked", fix: "/settings/meetings#capture" });
  else if (!hasMic) out.push({ id: "mic", status: "error", code: "micMissing" });
  else if (state === "granted") out.push({ id: "mic", status: "ok", code: "micOk" });
  else out.push({ id: "mic", status: "warn", code: "micAsk" });
  return out;
}

const ORDER: Record<Status, number> = { error: 0, warn: 1, ok: 2 };
export const worst = (rows: CheckRow[]): Status => rows.reduce<Status>((w, r) => (ORDER[r.status] < ORDER[w] ? r.status : w), "ok");

/** Runs every pre-meeting check (browser + server) and exposes the result. */
export function usePreflight(needsTab: boolean, translateTo: string | null) {
  const [rows, setRows] = useState<CheckRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const run = useCallback(async () => {
    setBusy(true);
    const [client, server] = await Promise.all([
      clientChecks(needsTab),
      api
        .get<{ checks: PreflightCheckDTO[] }>(`/api/preflight${translateTo ? `?translateTo=${translateTo}` : ""}`)
        .then((r) => [{ id: "server", status: "ok", code: "serverOk" } as CheckRow, ...r.checks])
        .catch((e) => [{ id: "server", status: "error", code: "serverDown", detail: errMsg(e) } as CheckRow]),
    ]);
    setRows([...client, ...server]);
    setBusy(false);
  }, [needsTab, translateTo]);
  useEffect(() => {
    void run();
  }, [run]);
  return { rows, busy, run, status: rows ? worst(rows) : null };
}

const ICON = {
  ok: <CheckCircle2 className="size-4 text-emerald-600 dark:text-emerald-400" />,
  warn: <AlertTriangle className="size-4 text-amber-600 dark:text-amber-400" />,
  error: <XCircle className="size-4 text-red-600 dark:text-red-400" />,
};

/** Compact status pill for the live page header; opens a panel with each check and its fix. */
export function PreflightPill({
  pf,
  open,
  setOpen,
  onStartAnyway,
}: {
  pf: ReturnType<typeof usePreflight>;
  open: boolean;
  setOpen: (v: boolean) => void;
  /** shown when the panel was opened because Start was pressed with failing checks */
  onStartAnyway?: () => void;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, setOpen]);

  const { rows, status, busy } = pf;
  const bad = rows?.filter((r) => r.status !== "ok").length ?? 0;
  const tone =
    status === "error"
      ? "border-red-300 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/60 dark:text-red-200"
      : status === "warn"
        ? "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-200"
        : "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/50 dark:text-emerald-200";
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className={cx("inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-lg border px-3 text-sm font-medium transition", status ? tone : "border-paper-3 dark:border-ink-3")}
      >
        {!rows ? <Spinner className="size-4" /> : status === "ok" ? <ShieldCheck className="size-4" /> : status === "warn" ? <AlertTriangle className="size-4" /> : <XCircle className="size-4" />}
        {t("preflight.pill")}
        {rows && bad > 0 && <span className="rounded-full bg-black/5 px-1.5 dark:bg-white/10 text-xs tabular-nums">{bad}</span>}
        <ChevronDown className={cx("size-3.5 opacity-60 transition", open && "rotate-180")} />
      </button>
      {open && (
        <div className="surface absolute right-0 top-11 z-30 w-[min(92vw,26rem)] p-0 shadow-xl">
          <div className="flex items-center justify-between border-b border-paper-3 px-4 py-3 dark:border-ink-3">
            <div>
              <div className="text-sm font-semibold">{t("preflight.title")}</div>
              <div className="muted text-xs">{t(`preflight.summary_${status ?? "ok"}`)}</div>
            </div>
            <Button size="sm" variant="ghost" onClick={() => void pf.run()} loading={busy}>
              {!busy && <RefreshCw className="size-3.5" />} {t("preflight.recheck")}
            </Button>
          </div>
          <ul className="max-h-[60vh] divide-y divide-paper-3 overflow-y-auto dark:divide-ink-3">
            {(rows ?? []).map((r) => (
              <li key={r.id} className="flex gap-3 px-4 py-2.5">
                <span className="mt-0.5 shrink-0">{ICON[r.status]}</span>
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium">{t(`preflight.check_${r.id}`)}</div>
                  <div className="muted text-xs">{t(`preflight.${r.code}`, { provider: r.provider ? t(`providers.names.${r.provider}`, { defaultValue: r.provider }) : "", detail: r.id === "analysis" && r.detail ? t(`analysis.keep.${r.detail}`) : (r.detail ?? "") })}</div>
                  {r.detail && r.status !== "ok" && r.id !== "analysis" && <div className="mt-0.5 truncate font-mono text-[11px] opacity-60" title={r.detail}>{r.detail}</div>}
                  {r.fix && r.status !== "ok" && (
                    <Link to={r.fix} className="mt-1 inline-flex items-center gap-1 text-xs font-medium underline-offset-2 hover:underline" onClick={() => setOpen(false)}>
                      {t("preflight.fix")} <ArrowRight className="size-3" />
                    </Link>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {onStartAnyway && status === "error" && (
            <div className="flex items-center justify-between gap-3 border-t border-paper-3 bg-paper-2/60 px-4 py-3 dark:border-ink-3 dark:bg-ink-3/40">
              <span className="text-xs">{t("preflight.startWarning")}</span>
              <Button size="sm" variant="secondary" onClick={onStartAnyway}>
                {t("preflight.startAnyway")}
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
