import { useTranslation } from "react-i18next";
import type { SuggestionFrequency, UserPrefs } from "@mera/shared";
import { useMe } from "../../lib/auth";
import { Toggle } from "../../components/ui";
import { cx } from "../../lib/format";
import { Section } from "./Section";
import { CaptureTest } from "../../components/CaptureTest";
import { usePatchMe } from "./General";

export function MeetingSettings() {
  const { t } = useTranslation();
  const me = useMe();
  const patch = usePatchMe();
  const prefs = me.user.prefs;
  const setPref = (p: Partial<UserPrefs>) => patch({ prefs: p }, true);
  return (
    <>
      <Section id="capture" title={t("capture.settingsTitle")} description={t("capture.settingsBody")}>
        <div className="grid gap-2 sm:grid-cols-2">
          {(["tab+mic", "mic"] as const).map((c) => (
            <button key={c} onClick={() => setPref({ defaultCapture: c })} className={cx("surface p-3 text-left", (prefs.defaultCapture ?? "tab+mic") === c && "ring-2 ring-amber")}>
              <div className="text-sm font-medium">{t(`capture.source_${c === "mic" ? "mic" : "tabMic"}`)}</div>
              <div className="muted text-xs">{t(`capture.sourceHint_${c === "mic" ? "mic" : "tabMic"}`)}</div>
            </button>
          ))}
        </div>
        <CaptureTest />
      </Section>
      <Section title={t("meetingPrefs.liveTitle")} description={t("meetingPrefs.liveBody")}>
        <div className="space-y-4">
          <Toggle checked={prefs.suggestions} onChange={(v) => setPref({ suggestions: v })} label={t("meetingPrefs.suggestions")} />
          <div className={cx(!prefs.suggestions && "pointer-events-none opacity-50")}>
            <div className="label">{t("meetingPrefs.frequency")}</div>
            <div className="grid gap-2 sm:grid-cols-3">
              {(["restrained", "moderate", "proactive"] as SuggestionFrequency[]).map((f) => (
                <button key={f} onClick={() => setPref({ suggestionFrequency: f })} className={cx("surface p-3 text-left", prefs.suggestionFrequency === f && "ring-2 ring-amber")}>
                  <div className="text-sm font-medium">{t(`meetingPrefs.freq_${f}`)}</div>
                  <div className="muted text-xs">{t(`meetingPrefs.freqHint_${f}`)}</div>
                </button>
              ))}
            </div>
          </div>
        </div>
      </Section>
      <Section title={t("meetingPrefs.afterTitle")} description={t("meetingPrefs.afterBody")}>
        <div className="space-y-3">
          <Toggle checked={prefs.autoSummary} onChange={(v) => setPref({ autoSummary: v })} label={t("meetingPrefs.autoSummary")} />
          <Toggle checked={prefs.autoReview} onChange={(v) => setPref({ autoReview: v })} label={t("meetingPrefs.autoReview")} />
        </div>
      </Section>
    </>
  );
}
