import { HelpCircle, Info, BookOpen, MessageSquareQuote, Compass, Gavel, AlertTriangle } from "lucide-react";
import type { CardType } from "@ravenote/shared";

const MAP: Record<CardType, { icon: typeof Info; cls: string }> = {
  question: { icon: HelpCircle, cls: "text-slate-blue" },
  context: { icon: Info, cls: "text-ink/60 dark:text-paper/60" },
  knowledge: { icon: BookOpen, cls: "text-emerald-600" },
  response: { icon: MessageSquareQuote, cls: "text-amber-dark dark:text-amber" },
  steer: { icon: Compass, cls: "text-violet-600 dark:text-violet-400" },
  decision: { icon: Gavel, cls: "text-sky-700 dark:text-sky-400" },
  risk: { icon: AlertTriangle, cls: "text-red-600" },
};

export function CardIcon({ type, className = "size-4" }: { type: CardType; className?: string }) {
  const m = MAP[type] ?? MAP.context;
  const I = m.icon;
  return <I className={`${className} ${m.cls}`} />;
}
