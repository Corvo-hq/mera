import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { ArrowRight } from "lucide-react";

/** Explains why a report failed, using the server's coded reason, with a link to the fix. */
export function ReportError({ error }: { error: string | null }) {
  const { t } = useTranslation();
  const e = error ?? "";
  const known: Record<string, { msg: string; to: string; link: string }> = {
    NO_TRANSCRIPT_NOT_STARTED: { msg: t("reportError.notStarted"), to: "/settings/providers", link: t("reportError.openProviders") },
    NO_TRANSCRIPT_SILENT: { msg: t("reportError.silent"), to: "/settings/meetings#capture", link: t("reportError.openAudio") },
  };
  const k = known[e] ?? (e.startsWith("LLM_ERROR:") ? { msg: t("reportError.llm", { error: e.slice(10) }), to: "/settings/providers", link: t("reportError.openProviders") } : null);
  return (
    <div role="alert" className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900 dark:border-red-900 dark:bg-red-950/60 dark:text-red-100">
      <p className="font-medium">{t("reportError.title")}</p>
      <p className="mt-1">{k ? k.msg : t("report.failed", { error: e })}</p>
      {k && (
        <Link to={k.to} className="mt-2 inline-flex items-center gap-1 font-medium underline-offset-2 hover:underline">
          {k.link} <ArrowRight className="size-3.5" />
        </Link>
      )}
    </div>
  );
}
