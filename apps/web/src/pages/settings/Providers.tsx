import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { CheckCircle2, XCircle, ExternalLink, PlugZap, Save } from "lucide-react";
import {
  roleAtLeast,
  type ProviderStatusDTO,
  type ProvidersResponse,
  type TestResultDTO,
  type WorkspaceSettingsDTO,
  type MeDTO,
} from "@mera/shared";
import { api, errMsg } from "../../lib/api";
import { useAuth, useMe } from "../../lib/auth";
import { useToast } from "../../lib/toast";
import { useAsync } from "../../lib/useAsync";
import { Badge, Button, ErrorBox, Field, PageLoader, Toggle } from "../../components/ui";
import { cx } from "../../lib/format";
import { Section } from "./Section";

type Kind = "asr" | "voiceprint" | "llm" | "translation";

const OPTIONS: Record<Kind, string[]> = {
  asr: ["local", "deepgram", "soniox", "speechmatics", "webspeech", "mock"],
  voiceprint: ["builtin", "pyannote", "mock", "none"],
  llm: ["aigateway", "anthropic", "openai", "claudecode", "codex", "mock"],
  translation: ["llm", "asr", "deepl", "none"],
};

export function ProvidersSettings() {
  const { t } = useTranslation();
  const me = useMe();
  const { setMe } = useAuth();
  const toast = useToast();
  const isAdmin = roleAtLeast(me.workspace.role, "admin");
  const data = useAsync(() => api.get<ProvidersResponse>("/api/settings/providers"));
  const [settings, setSettings] = useState<WorkspaceSettingsDTO | null>(null);

  useEffect(() => {
    if (data.data) setSettings(data.data.settings);
  }, [data.data]);

  async function patchSettings(p: Partial<WorkspaceSettingsDTO>) {
    if (!settings) return;
    const prev = settings;
    setSettings({ ...settings, ...p });
    try {
      const s = await api.patch<WorkspaceSettingsDTO>("/api/settings/workspace", p);
      if (s && typeof s === "object" && "asr" in s) setSettings(s);
      setMe(await api.get<MeDTO>("/api/me"));
    } catch (e) {
      setSettings(prev);
      toast(errMsg(e), "error");
    }
  }

  if (data.loading && !data.data) return <PageLoader />;
  if (data.error) return <ErrorBox message={data.error} />;
  if (!data.data || !settings) return null;

  const providers = data.data.providers;
  const byKind = (k: ProviderStatusDTO["kind"]) => providers.filter((p) => p.kind === k);

  const kinds: { kind: Kind; providerKind: ProviderStatusDTO["kind"] }[] = [
    { kind: "asr", providerKind: "asr" },
    { kind: "voiceprint", providerKind: "voiceprint" },
    { kind: "llm", providerKind: "llm" },
    { kind: "translation", providerKind: "translation" },
  ];

  return (
    <>
      <div className="mb-5 rounded-lg bg-slate-blue/10 p-4 text-sm">
        <p className="font-medium">{t("providers.byokTitle")}</p>
        <p className="muted mt-1">{t("providers.byokBody")}</p>
        {!isAdmin && <p className="mt-2 text-amber-dark">{t("providers.adminOnly")}</p>}
      </div>

      {kinds.map(({ kind, providerKind }) => {
        const active = settings[kind];
        const list = byKind(providerKind);
        return (
          <Section key={kind} title={t(`providers.kinds.${kind}.title`)} description={t(`providers.kinds.${kind}.description`)}>
            <div className="mb-4 flex flex-wrap gap-2">
              {OPTIONS[kind].map((opt) => {
                const p = providers.find((x) => x.id === opt);
                return (
                  <button
                    key={opt}
                    disabled={!isAdmin}
                    onClick={() => patchSettings({ [kind]: opt } as Partial<WorkspaceSettingsDTO>)}
                    className={cx("rounded-lg border px-3 py-1.5 text-sm", active === opt ? "border-amber bg-amber/15 font-medium" : "border-paper-3 dark:border-ink-3", !isAdmin && "cursor-not-allowed")}
                  >
                    {t(`providers.names.${opt}`)}
                    {p && p.fields.length > 0 && (p.configured ? <CheckCircle2 className="ml-1 inline size-3.5 text-emerald-600" /> : <span className="muted ml-1 text-[10px]">{t("providers.notConfigured")}</span>)}
                  </button>
                );
              })}
            </div>
            <p className="muted mb-4 text-xs">{t(`providers.notes.${kind}.${active}`, { defaultValue: "" })}</p>
            <div className="space-y-4">
              {list.map((p) => (
                <ProviderCard key={p.id} p={p} active={active === p.id || (kind === "translation" && p.id === "deepl" && active === "deepl")} disabled={!isAdmin} onSaved={data.reload} />
              ))}
            </div>
            {kind === "voiceprint" && (
              <div className="mt-5 grid gap-4 border-t border-paper-3 pt-4 sm:grid-cols-2 dark:border-ink-3">
                <Field label={t("providers.threshold", { value: settings.speakerThreshold.toFixed(2) })} hint={t("providers.thresholdHint")}>
                  <input
                    type="range"
                    min={0.2}
                    max={0.9}
                    step={0.01}
                    disabled={!isAdmin}
                    value={settings.speakerThreshold}
                    onChange={(e) => setSettings({ ...settings, speakerThreshold: Number(e.target.value) })}
                    onMouseUp={() => patchSettings({ speakerThreshold: settings.speakerThreshold })}
                    onKeyUp={() => patchSettings({ speakerThreshold: settings.speakerThreshold })}
                    onTouchEnd={() => patchSettings({ speakerThreshold: settings.speakerThreshold })}
                    className="w-full accent-amber"
                  />
                </Field>
                <Field label={t("providers.minSeconds")} hint={t("providers.minSecondsHint")}>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    step={0.5}
                    className="input"
                    disabled={!isAdmin}
                    value={settings.speakerMinSeconds}
                    onChange={(e) => setSettings({ ...settings, speakerMinSeconds: Number(e.target.value) })}
                    onBlur={() => patchSettings({ speakerMinSeconds: settings.speakerMinSeconds })}
                  />
                </Field>
                <div className="sm:col-span-2">
                  <Toggle checked={settings.postMeetingIdentify} disabled={!isAdmin} onChange={(v) => patchSettings({ postMeetingIdentify: v })} label={t("providers.postIdentify")} />
                </div>
              </div>
            )}
            {kind === "llm" && (
              <div className="mt-5 border-t border-paper-3 pt-4 dark:border-ink-3">
                <Toggle checked={settings.liveCards} disabled={!isAdmin} onChange={(v) => patchSettings({ liveCards: v })} label={t("providers.liveCards")} />
              </div>
            )}
          </Section>
        );
      })}

      {byKind("integration").length > 0 && (
      <Section title={t("providers.kinds.integration.title")} description={t("providers.kinds.integration.description")}>
        <div className="space-y-4">
          {byKind("integration").map((p) => (
            <ProviderCard key={p.id} p={p} active disabled={!isAdmin} onSaved={data.reload} />
          ))}
        </div>
        <p className="muted mt-3 text-xs">{t("providers.googleRedirect", { url: `${location.origin}/api/auth/google/callback` })}</p>
      </Section>
      )}

      <Section title={t("providers.access")}>
        <Field label={t("providers.allowedDomains")} hint={t("providers.allowedDomainsHint")}>
          <input
            className="input"
            disabled={!isAdmin}
            value={settings.allowedEmailDomains}
            onChange={(e) => setSettings({ ...settings, allowedEmailDomains: e.target.value })}
            onBlur={() => patchSettings({ allowedEmailDomains: settings.allowedEmailDomains })}
            placeholder="example.com"
          />
        </Field>
      </Section>
    </>
  );
}

function ProviderCard({ p, active, disabled, onSaved }: { p: ProviderStatusDTO; active: boolean; disabled: boolean; onSaved: () => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const [values, setValues] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<TestResultDTO | null>(null);

  useEffect(() => {
    // secrets start empty (placeholder shows the masked stored value); config fields prefill
    const v: Record<string, string> = {};
    p.fields.forEach((f) => (v[f.key] = f.secret ? "" : (p.values[f.key] ?? "")));
    setValues(v);
  }, [p]);

  async function save() {
    setSaving(true);
    try {
      await api.put(`/api/settings/providers/${p.id}`, { values });
      toast(t("common.saved"));
      onSaved();
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setSaving(false);
    }
  }

  async function test() {
    setTesting(true);
    setResult(null);
    try {
      setResult(await api.post<TestResultDTO>(`/api/settings/providers/${p.id}/test`));
    } catch (e) {
      setResult({ ok: false, message: errMsg(e) });
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className={cx("rounded-lg border p-4", active ? "border-amber/60" : "border-paper-3 opacity-80 dark:border-ink-3")}>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span className="font-medium">{t(`providers.names.${p.id}`)}</span>
        {p.configured ? <Badge tone="green">{t("providers.configured")}</Badge> : p.fields.length > 0 && <Badge>{t("providers.notConfigured")}</Badge>}
        {active && <Badge tone="amber">{t("providers.active")}</Badge>}
        <a href={p.docsUrl} target="_blank" rel="noreferrer" className="muted ml-auto inline-flex items-center gap-1 text-xs underline">
          {t("providers.docs")} <ExternalLink className="size-3" />
        </a>
      </div>
      {p.fields.length === 0 ? (
        <p className="muted text-sm">{t("providers.noFields")}</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {p.fields.map((f) => (
            <Field key={f.key} label={f.label + (f.required ? " *" : "")}>
              <input
                className="input font-mono text-xs"
                type={f.secret ? "password" : "text"}
                autoComplete="off"
                disabled={disabled}
                placeholder={f.secret ? (p.values[f.key] ? p.values[f.key] : (f.placeholder ?? "")) : (f.placeholder ?? "")}
                value={values[f.key] ?? ""}
                onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
              />
            </Field>
          ))}
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {p.fields.length > 0 && (
          <Button size="sm" variant="primary" onClick={save} loading={saving} disabled={disabled}>
            <Save className="size-3.5" /> {t("common.save")}
          </Button>
        )}
        <Button size="sm" variant="secondary" onClick={test} loading={testing}>
          <PlugZap className="size-3.5" /> {t("providers.test")}
        </Button>
        {result && (
          <span className={cx("flex items-center gap-1 text-xs", result.ok ? "text-emerald-600" : "text-red-600")}>
            {result.ok ? <CheckCircle2 className="size-3.5" /> : <XCircle className="size-3.5" />}
            {result.message}
            {result.latencyMs != null && <span className="muted">({result.latencyMs} ms)</span>}
          </span>
        )}
        {p.fields.some((f) => f.secret) && <span className="muted ml-auto text-[11px]">{t("providers.secretNote")}</span>}
      </div>
    </div>
  );
}
