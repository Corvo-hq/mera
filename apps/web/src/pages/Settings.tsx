import { Navigate, useNavigate, useParams } from "react-router";
import { useTranslation } from "react-i18next";
import { UserRound, SlidersHorizontal, CalendarClock, Fingerprint, Users, Bot, KeyRound, Plug, Gauge, ShieldCheck } from "lucide-react";
import { cx } from "../lib/format";
import { ProfileSettings } from "./settings/Profile";
import { GeneralSettings } from "./settings/General";
import { MeetingSettings } from "./settings/Meetings";
import { RecognitionSettings } from "./settings/Recognition";
import { TeamSettings } from "./settings/Team";
import { AgentsSettings } from "./settings/Agents";
import { ProvidersSettings } from "./settings/Providers";
import { IntegrationsSettings } from "./settings/Integrations";
import { UsageSettings } from "./settings/Usage";
import { AccountSettings } from "./settings/Account";

const TABS = [
  { id: "profile", icon: UserRound, C: ProfileSettings },
  { id: "general", icon: SlidersHorizontal, C: GeneralSettings },
  { id: "meetings", icon: CalendarClock, C: MeetingSettings },
  { id: "recognition", icon: Fingerprint, C: RecognitionSettings },
  { id: "team", icon: Users, C: TeamSettings },
  { id: "agents", icon: Bot, C: AgentsSettings },
  { id: "providers", icon: KeyRound, C: ProvidersSettings },
  { id: "integrations", icon: Plug, C: IntegrationsSettings },
  { id: "usage", icon: Gauge, C: UsageSettings },
  { id: "account", icon: ShieldCheck, C: AccountSettings },
] as const;
/** old links keep working */
const ALIASES: Record<string, string> = { voiceprint: "recognition", vocabulary: "recognition" };

export function SettingsPage() {
  const { t } = useTranslation();
  const { tab: raw = "profile" } = useParams();
  const nav = useNavigate();
  if (raw === "friends") return <Navigate to="/friends" replace />;
  const tab = ALIASES[raw] ?? raw;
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
