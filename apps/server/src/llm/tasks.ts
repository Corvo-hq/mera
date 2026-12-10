import { z } from "zod";
import type { AgentDTO, CardType, Locale, ReviewDoc, SummaryDoc } from "@ravenote/shared";
import { CARD_TYPES } from "@ravenote/shared";
import type { Llm } from "./types";

export interface TranscriptLine {
  id: string;
  atMs: number;
  speaker: string;
  isSelf: boolean;
  role: string | null;
  text: string;
}

export interface MeetingContext {
  title: string;
  objective: string;
  agent: AgentDTO | null;
  outputLocale: Locale;
  projectName?: string | null;
  projectObjective?: string | null;
  knowledge: { name: string; text: string }[];
  lines: TranscriptLine[];
  focus?: string | null;
}

const LANG_NAME: Record<Locale, string> = { "zh-TW": "Traditional Chinese (zh-TW, Taiwan usage)", en: "English" };
const fmt = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

export function renderTranscript(lines: TranscriptLine[], maxChars = 120_000): string {
  const out = lines.map((l) => `[${l.id}] ${fmt(l.atMs)} ${l.speaker}${l.isSelf ? " (me)" : ""}${l.role ? ` <${l.role}>` : ""}: ${l.text}`);
  let s = out.join("\n");
  if (s.length > maxChars) s = "…(earlier lines omitted)…\n" + s.slice(s.length - maxChars);
  return s;
}

function renderKnowledge(k: MeetingContext["knowledge"], maxChars = 60_000): string {
  if (!k.length) return "(none)";
  let budget = maxChars;
  const parts: string[] = [];
  for (const f of k) {
    if (budget <= 0) break;
    const t = f.text.slice(0, budget);
    budget -= t.length;
    parts.push(`<document name="${f.name}">\n${t}\n</document>`);
  }
  return parts.join("\n");
}

function header(ctx: MeetingContext) {
  return [
    `Meeting: ${ctx.title || "(untitled)"}`,
    `Objective (set by me, the account holder): ${ctx.objective || "(none)"}`,
    ctx.projectName ? `Project: ${ctx.projectName}${ctx.projectObjective ? ` — ${ctx.projectObjective}` : ""}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

// ---------------- Live guidance cards ----------------
const CardsSchema = z.object({
  cards: z.array(
    z.object({
      type: z.enum(CARD_TYPES as [CardType, ...CardType[]]),
      title: z.string(),
      body: z.string(),
      triggerSegmentId: z.string().nullable(),
    }),
  ),
});
export type CardsOut = z.infer<typeof CardsSchema>;

export async function generateCards(llm: Llm, ctx: MeetingContext, recentCards: string[]): Promise<CardsOut["cards"]> {
  const allowed = ctx.agent?.cardTypes?.length ? ctx.agent.cardTypes : CARD_TYPES;
  if (llm.id === "mock") return mockCards(ctx, allowed);
  const system = [
    ctx.agent?.systemPrompt || "You are Ravenote, a realtime meeting copilot.",
    "You watch a live meeting transcript and surface at most 2 short guidance cards ONLY at turns worth stepping into. Usually return an empty list.",
    `Allowed card types: ${allowed.join(", ")}. question=a question I should ask now; context=a fact or background note; knowledge=an answer grounded in the attached documents (quote/cite the doc name); response=what I could say next; steer=pull the conversation back to the objective; decision=a decision just made; risk=an objection or risk to address.`,
    "Every card must reference the transcript line id that triggered it (triggerSegmentId). Titles ≤ 8 words, bodies ≤ 40 words. Never repeat a card already shown.",
    `Write cards in ${LANG_NAME[ctx.outputLocale]}.`,
  ].join("\n");
  const prompt = `${header(ctx)}\n\n<knowledge>\n${renderKnowledge(ctx.knowledge, 30_000)}\n</knowledge>\n\nCards already shown:\n${recentCards.join("\n") || "(none)"}\n\nTranscript so far (latest at bottom):\n${renderTranscript(ctx.lines.slice(-60), 20_000)}`;
  const out = await llm.json({ system, prompt, schema: CardsSchema, fast: true, maxTokens: 3000 });
  return out.cards.filter((c) => allowed.includes(c.type)).slice(0, 2);
}

// ---------------- Translation ----------------
const TranslationSchema = z.object({ translation: z.string() });

export async function translateLine(llm: Llm, text: string, target: Locale, context: string[] = []): Promise<string> {
  if (llm.id === "mock") return mockTranslate(text, target);
  const out = await llm.json({
    system: `Translate meeting speech into ${LANG_NAME[target]}. Keep names, numbers and product terms. Output only the translation of the LAST line; earlier lines are context.`,
    prompt: `${context.slice(-3).map((c) => `(context) ${c}`).join("\n")}\nLAST: ${text}`,
    schema: TranslationSchema,
    fast: true,
    maxTokens: 2000,
  });
  return out.translation.trim();
}

/** Fallback title: the objective's first clause. */
export function titleFromObjective(objective: string): string {
  const first = objective.trim().split(/[，,。.;；:：\n]/)[0].trim();
  if (first.length <= 40) return first;
  // cut long Latin text at a word boundary instead of mid-word
  const cut = first.slice(0, 40);
  const space = cut.lastIndexOf(" ");
  return (space > 15 ? cut.slice(0, space) : cut) + "…";
}

/** A short meeting name from the objective, written when the meeting is created. */
export async function shortTitle(llm: Llm, objective: string, locale: Locale): Promise<string> {
  if (llm.id === "mock" || !objective.trim()) return titleFromObjective(objective);
  const out = await llm.json({
    system: `Name a meeting in ${LANG_NAME[locale]} from its objective: at most 6 words (or 16 Chinese characters), no quotes, no trailing punctuation.`,
    prompt: objective.slice(0, 2000),
    schema: z.object({ title: z.string() }),
    fast: true,
    maxTokens: 400,
  });
  return out.title.trim().slice(0, 60) || titleFromObjective(objective);
}

export function needsTranslation(lang: string | null, text: string, target: Locale): boolean {
  const isZh = lang ? lang.startsWith("zh") || lang.startsWith("cmn") : /[一-鿿]/.test(text);
  return target === "zh-TW" ? !isZh : isZh;
}

// ---------------- Summary ----------------
const Ref = { segmentIds: z.array(z.string()) };
const SummarySchema = z.object({
  title: z.string(),
  overview: z.string(),
  sections: z.array(z.object({ heading: z.string(), points: z.array(z.object({ text: z.string(), ...Ref })) })),
  decisions: z.array(z.object({ text: z.string(), ...Ref })),
  actionItems: z.array(z.object({ text: z.string(), owner: z.string().nullable(), due: z.string().nullable(), ...Ref })),
});

export async function summarize(llm: Llm, ctx: MeetingContext): Promise<SummaryDoc> {
  if (llm.id === "mock") return mockSummary(ctx);
  const system = [
    ctx.agent?.systemPrompt || "You are Ravenote, an AI meeting assistant.",
    "Write a one-page meeting summary from the transcript. Every point, decision and action item MUST cite the transcript line ids it comes from in segmentIds (these are the receipts users click to verify). Do not invent facts.",
    "Sections: group by topic (3-6 sections). Action items: concrete, with owner and due date if stated (else null).",
    `Write in ${LANG_NAME[ctx.outputLocale]}. Title: a short descriptive meeting name.`,
    ctx.focus ? `The user asked this version to focus on: ${ctx.focus}` : "",
  ].join("\n");
  const prompt = `${header(ctx)}\n\n<knowledge>\n${renderKnowledge(ctx.knowledge)}\n</knowledge>\n\n<transcript>\n${renderTranscript(ctx.lines)}\n</transcript>`;
  return llm.json({ system, prompt, schema: SummarySchema });
}

// ---------------- Review ----------------
const ReviewSchema = z.object({
  headline: z.string(),
  goals: z.array(z.object({ goal: z.string(), status: z.enum(["achieved", "partial", "missed"]), evidence: z.string(), ...Ref })),
  keyMoments: z.array(
    z.object({
      atMs: z.number(),
      label: z.string(),
      kind: z.enum(["turn", "missed", "win", "risk"]),
      description: z.string(),
      youCouldSay: z.string().nullable(),
      ...Ref,
    }),
  ),
  forNextTime: z.array(z.object({ text: z.string(), youCouldSay: z.string().nullable() })),
  emotion: z.object({
    you: z.array(z.object({ atMs: z.number(), score: z.number(), note: z.string() })),
    room: z.array(z.object({ atMs: z.number(), score: z.number(), note: z.string() })),
    narrative: z.string(),
  }),
});

export async function review(llm: Llm, ctx: MeetingContext, cardsShown: string[]): Promise<ReviewDoc> {
  if (llm.id === "mock") return mockReview(ctx);
  const system = [
    ctx.agent?.systemPrompt || "You are Ravenote, an AI meeting coach.",
    "Review the meeting against MY objective (I am the speaker marked (me)). Split the objective into 1-4 concrete goals and judge each achieved / partial / missed with evidence and line-id receipts.",
    "keyMoments: 3-6 moments that shaped the outcome (atMs = the line's timestamp in ms), including missed openings with a concrete 'youCouldSay'.",
    "forNextTime: 2-4 specific, actionable suggestions with suggested wording.",
    "emotion: two curves on the same time axis — 'you' (me) and 'room' (everyone else as one group, never individuals) — 5-10 points each, score from -2 (strongly negative) to +2 (strongly positive), each with a short note. Never score or profile any other individual.",
    `Write in ${LANG_NAME[ctx.outputLocale]}.`,
    ctx.focus ? `The user asked this version to focus on: ${ctx.focus}` : "",
  ].join("\n");
  const prompt = `${header(ctx)}\n\nCards shown during the meeting:\n${cardsShown.join("\n") || "(none)"}\n\n<transcript>\n${renderTranscript(ctx.lines)}\n</transcript>`;
  const out = await llm.json({ system, prompt, schema: ReviewSchema });
  const clamp = (n: number) => Math.max(-2, Math.min(2, n));
  out.emotion.you = out.emotion.you.map((p) => ({ ...p, score: clamp(p.score) }));
  out.emotion.room = out.emotion.room.map((p) => ({ ...p, score: clamp(p.score) }));
  return out;
}

export async function projectRollup(llm: Llm, name: string, objective: string, summaries: { title: string; overview: string }[], locale: Locale) {
  if (llm.id === "mock")
    return locale === "zh-TW"
      ? `「${name}」共 ${summaries.length} 場會議。${summaries.map((s) => s.title).join("、")}。`
      : `"${name}" has ${summaries.length} meeting(s): ${summaries.map((s) => s.title).join(", ")}.`;
  return llm.text({
    system: `Write a concise project status roll-up (≤150 words) in ${LANG_NAME[locale]}: where things stand vs the project objective, open threads, next steps.`,
    prompt: `Project: ${name}\nObjective: ${objective}\n\n${summaries.map((s, i) => `Meeting ${i + 1}: ${s.title}\n${s.overview}`).join("\n\n")}`,
  });
}

// ================= Mock (no-key) implementations: deterministic heuristics for dev & tests =================
const zh = (l: Locale) => l === "zh-TW";
const isQuestion = (t: string) => /[?？]\s*$|嗎[？?]?$|呢[？?]?$|^(what|how|why|when|who|which|could|can|do|does|is|are)\b/i.test(t.trim());
const isConcern = (t: string) => /(concern|worry|can't|cannot|risk|but |however|擔心|不行|風險|但是|問題是)/i.test(t);
const isCommit = (t: string) => /(I'll|I will|let's|we will|will send|下週|我會|我把|寄給|先從|決定)/i.test(t);
const positive = (t: string) => /(good|great|sounds good|glad|thanks|好|沒問題|謝謝|省下|那就好)/i.test(t);

function mockCards(ctx: MeetingContext, allowed: CardType[]): CardsOut["cards"] {
  const last = ctx.lines[ctx.lines.length - 1];
  if (!last) return [];
  const L = ctx.outputLocale;
  const cards: CardsOut["cards"] = [];
  if (!last.isSelf && isQuestion(last.text) && allowed.includes("response"))
    cards.push({ type: "response", title: zh(L) ? "可以這樣回答" : "You could answer", body: zh(L) ? `直接回應對方的問題，並連回目標：${ctx.objective.slice(0, 40)}` : `Answer directly, then tie it back to: ${ctx.objective.slice(0, 60)}`, triggerSegmentId: last.id });
  else if (!last.isSelf && isConcern(last.text) && allowed.includes("risk"))
    cards.push({ type: "risk", title: zh(L) ? "對方提出疑慮" : "Objection raised", body: zh(L) ? "先確認疑慮的具體內容，再給出可驗證的保證。" : "Acknowledge it, ask what would resolve it, then offer something verifiable.", triggerSegmentId: last.id });
  else if (isCommit(last.text) && allowed.includes("decision"))
    cards.push({ type: "decision", title: zh(L) ? "記下決定" : "Decision captured", body: last.text.slice(0, 120), triggerSegmentId: last.id });
  else if (ctx.lines.length % 4 === 0 && allowed.includes("question"))
    cards.push({ type: "question", title: zh(L) ? "值得問的問題" : "Worth asking now", body: zh(L) ? "這件事成功的話，要看到什麼數字或結果？" : "What number or outcome would make this a success for you?", triggerSegmentId: last.id });
  if (ctx.knowledge.length && allowed.includes("knowledge") && ctx.lines.length % 5 === 0)
    cards.push({ type: "knowledge", title: zh(L) ? "相關資料" : "From your files", body: `${ctx.knowledge[0].name}: ${ctx.knowledge[0].text.slice(0, 120)}`, triggerSegmentId: last.id });
  return cards.slice(0, 2);
}

function mockTranslate(text: string, target: Locale): string {
  return target === "zh-TW" ? `（譯）${text}` : `(tr) ${text}`;
}

function mockSummary(ctx: MeetingContext): SummaryDoc {
  const L = ctx.outputLocale;
  const lines = ctx.lines;
  const half = Math.ceil(lines.length / 2);
  const chunk = (ls: TranscriptLine[]) => ls.map((l) => ({ text: `${l.speaker}: ${l.text}`, segmentIds: [l.id] }));
  return {
    title: ctx.title || (ctx.objective ? titleFromObjective(ctx.objective) : zh(L) ? "會議摘要" : "Meeting summary"),
    overview: zh(L)
      ? `本次會議共有 ${lines.length} 段發言，圍繞「${ctx.objective}」展開。`
      : `${lines.length} turns were captured, centred on "${ctx.objective}".`,
    sections: [
      { heading: zh(L) ? "背景與需求" : "Context and needs", points: chunk(lines.slice(0, half)).slice(0, 5) },
      { heading: zh(L) ? "討論與共識" : "Discussion and agreement", points: chunk(lines.slice(half)).slice(0, 5) },
    ].filter((s) => s.points.length),
    decisions: lines.filter((l) => isCommit(l.text)).slice(0, 3).map((l) => ({ text: l.text, segmentIds: [l.id] })),
    actionItems: lines
      .filter((l) => isCommit(l.text))
      .slice(0, 4)
      .map((l) => ({ text: l.text, owner: l.speaker, due: /下週一|Monday/.test(l.text) ? (zh(L) ? "下週一" : "Monday") : null, segmentIds: [l.id] })),
  };
}

function mockReview(ctx: MeetingContext): ReviewDoc {
  const L = ctx.outputLocale;
  const goals = ctx.objective.split(/[\n;；。]|\band\b/).map((g) => g.trim()).filter(Boolean).slice(0, 3);
  const lines = ctx.lines;
  const qs = lines.filter((l) => isQuestion(l.text));
  const concerns = lines.filter((l) => isConcern(l.text));
  const curve = (pred: (l: TranscriptLine) => boolean) =>
    lines.filter(pred).filter((_, i, a) => a.length <= 8 || i % Math.ceil(a.length / 8) === 0).map((l) => ({
      atMs: l.atMs,
      score: isConcern(l.text) ? -1 : positive(l.text) ? 1 : 0,
      note: l.text.slice(0, 40),
    }));
  return {
    headline: zh(L) ? `${goals.length} 個目標中，有 1 個達成，其餘部分達成。` : `Of ${goals.length} goal(s), 1 achieved and the rest partly achieved.`,
    goals: goals.map((g, i) => ({
      goal: g,
      status: i === 0 ? "achieved" : "partial",
      evidence: lines[Math.min(lines.length - 1, i * 2)]?.text ?? "",
      segmentIds: lines[Math.min(lines.length - 1, i * 2)] ? [lines[Math.min(lines.length - 1, i * 2)].id] : [],
    })),
    keyMoments: [...qs.slice(0, 2), ...concerns.slice(0, 2)].map((l) => ({
      atMs: l.atMs,
      label: isConcern(l.text) ? (zh(L) ? "疑慮出現" : "Objection") : zh(L) ? "關鍵提問" : "Key question",
      kind: isConcern(l.text) ? ("risk" as const) : ("turn" as const),
      description: l.text,
      youCouldSay: isConcern(l.text) ? (zh(L) ? "要怎樣才能讓您放心？" : "What would you need to see to feel comfortable?") : null,
      segmentIds: [l.id],
    })),
    forNextTime: [
      { text: zh(L) ? "在提出方案前，先問出可量化的基準。" : "Before proposing, get a baseline number to measure against.", youCouldSay: zh(L) ? "現在每週大概花多少時間在這件事上？" : "Roughly how many hours a week does this take today?" },
    ],
    emotion: {
      you: curve((l) => l.isSelf),
      room: curve((l) => !l.isSelf),
      narrative: zh(L) ? "開場保守，中段因疑慮轉為謹慎，釐清後明顯回暖。" : "Guarded opening, a dip around the objection, then a clear warm-up once it was answered.",
    },
  };
}
