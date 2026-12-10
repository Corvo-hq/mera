import { useNavigate, useParams } from "react-router";
import { useTranslation } from "react-i18next";
import { User, Fingerprint, Users, UserPlus, Bot, BookA, KeyRound, Plug, Gauge, AlertOctagon } from "lucide-react";
import { cx } from "../lib/format";
import { GeneralSettings } from "./settings/General";
import { VoiceprintSettings } from "./settings/Voiceprint";
import { TeamSettings } from "./settings/Team";
import { FriendsSettings } from "./settings/Friends";
import { AgentsSettings } from "./settings/Agents";
import { VocabularySettings } from "./settings/Vocabulary";
import { ProvidersSettings } from "./settings/Providers";
import { IntegrationsSettings } from "./settings/Integrations";
import { UsageSettings } from "./settings/Usage";
import { AccountSettings } from "./settings/Account";

const TABS = [
  { id: "general", icon: User, C: GeneralSettings },
  { id: "voiceprint", icon: Fingerprint, C: VoiceprintSettings },
  { id: "team", icon: Users, C: TeamSettings },
  { id: "friends", icon: UserPlus, C: FriendsSettings },
  { id: "agents", icon: Bot, C: AgentsSettings },
  { id: "vocabulary", icon: BookA, C: VocabularySettings },
  { id: "providers", icon: KeyRound, C: ProvidersSettings },
  { id: "integrations", icon: Plug, C: IntegrationsSettings },
  { id: "usage", icon: Gauge, C: UsageSettings },
  { id: "account", icon: AlertOctagon, C: AccountSettings },
] as const;

export function SettingsPage() {
  const { t } = useTranslation();
  const { tab = "general" } = useParams();
  const nav = useNavigate();
  const cur = TABS.find((x) => x.id === tab) ?? TABS[0];
  const C = cur.C;
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-6 p-6 md:flex-row">
      <nav className="flex shrink-0 gap-1 overflow-x-auto md:w-52 md:flex-col">
        <h1 className="mb-2 hidden px-2 text-xl font-semibold md:block">{t("nav.settings")}</h1>
        {TABS.map((x) => (
          <button
            key={x.id}
            onClick={() => nav(`/settings/${x.id}`)}
            className={cx("flex items-center gap-2 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-left text-sm", cur.id === x.id ? "bg-paper-3/70 font-medium dark:bg-ink-3" : "hover:bg-paper-2 dark:hover:bg-ink-2")}
          >
            <x.icon className="size-4" /> {t(`settings.tabs.${x.id}`)}
          </button>
        ))}
      </nav>
      <div className="min-w-0 flex-1">
        <C />
      </div>
    </div>
  );
}
