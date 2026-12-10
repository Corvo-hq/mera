import { Document, HeadingLevel, Packer, Paragraph, TextRun } from "docx";
import type { ExportSection, ReportDTO, SegmentDTO } from "@ravenote/shared";

export interface ExportInput {
  title: string;
  objective: string;
  startedAt: string | null;
  durationMs: number;
  locale: "zh-TW" | "en";
  report: ReportDTO;
  /** which parts to include (default: summary + review) */
  sections?: ExportSection[];
  transcript?: SegmentDTO[];
}

const has = (x: ExportInput, s: ExportSection) => (x.sections ?? ["summary", "review"]).includes(s);
const line = (s: SegmentDTO) => `[${ts(s.startMs)}] ${s.speakerName}: ${s.text}`;

const T = {
  "zh-TW": {
    objective: "會議目標",
    date: "日期",
    duration: "長度",
    summary: "摘要",
    decisions: "決策",
    actions: "待辦事項",
    review: "會後回顧",
    goals: "目標達成",
    moments: "關鍵時刻",
    next: "下次可以這樣做",
    say: "可以說",
    speakers: "發言分析",
    transcript: "逐字稿",
    status: { achieved: "已達成", partial: "部分達成", missed: "未達成" },
    owner: "負責人",
    due: "期限",
    talk: "發言時間",
    questions: "提問",
    min: "分鐘",
  },
  en: {
    objective: "Objective",
    date: "Date",
    duration: "Duration",
    summary: "Summary",
    decisions: "Decisions",
    actions: "Action items",
    review: "Review",
    goals: "Goals",
    moments: "Key moments",
    next: "For next time",
    say: "You could say",
    speakers: "Speakers",
    transcript: "Transcript",
    status: { achieved: "Achieved", partial: "Partly achieved", missed: "Missed" },
    owner: "Owner",
    due: "Due",
    talk: "Talk time",
    questions: "Questions",
    min: "min",
  },
};

const ts = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

/** Markdown export: summary + review + follow-ups + speaker stats (no raw transcript, like the product's export policy). */
export function toMarkdown(x: ExportInput): string {
  const t = T[x.locale];
  const r = x.report;
  const out: string[] = [`# ${r.summary?.title || x.title}`, ""];
  out.push(`- **${t.objective}:** ${x.objective || "—"}`);
  if (x.startedAt) out.push(`- **${t.date}:** ${x.startedAt}`);
  out.push(`- **${t.duration}:** ${Math.round(x.durationMs / 60000)} ${t.min}`, "");
  if (r.summary && has(x, "summary")) {
    out.push(`## ${t.summary}`, "", r.summary.overview, "");
    for (const s of r.summary.sections) {
      out.push(`### ${s.heading}`, "");
      for (const p of s.points) out.push(`- ${p.text}`);
      out.push("");
    }
    if (r.summary.decisions.length) {
      out.push(`### ${t.decisions}`, "");
      for (const d of r.summary.decisions) out.push(`- ${d.text}`);
      out.push("");
    }
  }
  if (r.followups.length && has(x, "summary")) {
    out.push(`## ${t.actions}`, "");
    for (const f of r.followups) out.push(`- [${f.done ? "x" : " "}] ${f.text}${f.owner ? ` — ${t.owner}: ${f.owner}` : ""}${f.due ? ` · ${t.due}: ${f.due}` : ""}`);
    out.push("");
  }
  if (r.review && has(x, "review")) {
    out.push(`## ${t.review}`, "", `**${r.review.headline}**`, "", `### ${t.goals}`, "");
    for (const g of r.review.goals) out.push(`- **${t.status[g.status]}** — ${g.goal}: ${g.evidence}`);
    out.push("", `### ${t.moments}`, "");
    for (const m of r.review.keyMoments) out.push(`- \`${ts(m.atMs)}\` **${m.label}** — ${m.description}${m.youCouldSay ? `\n  - ${t.say}: “${m.youCouldSay}”` : ""}`);
    out.push("", `### ${t.next}`, "");
    for (const n of r.review.forNextTime) out.push(`- ${n.text}${n.youCouldSay ? `\n  - ${t.say}: “${n.youCouldSay}”` : ""}`);
    out.push("", r.review.emotion.narrative, "");
  }
  if (r.stats.length && has(x, "summary")) {
    out.push(`## ${t.speakers}`, "", `| | ${t.talk} | % | ${t.questions} |`, "|---|---|---|---|");
    for (const s of r.stats) out.push(`| ${s.name} | ${ts(s.talkMs)} | ${Math.round(s.share * 100)}% | ${s.questions} |`);
    out.push("");
  }
  if (x.transcript?.length && has(x, "transcript")) {
    out.push(`## ${t.transcript}`, "");
    for (const s of x.transcript) out.push(line(s), "");
  }
  return out.join("\n");
}

export async function toDocx(x: ExportInput): Promise<Buffer> {
  const t = T[x.locale];
  const r = x.report;
  const P = (text: string, opts: { bold?: boolean } = {}) => new Paragraph({ children: [new TextRun({ text, bold: opts.bold })] });
  const H = (text: string, level: (typeof HeadingLevel)[keyof typeof HeadingLevel]) => new Paragraph({ text, heading: level });
  const B = (text: string) => new Paragraph({ text, bullet: { level: 0 } });
  const kids: Paragraph[] = [H(r.summary?.title || x.title, HeadingLevel.TITLE), P(`${t.objective}: ${x.objective || "—"}`), P(`${t.duration}: ${Math.round(x.durationMs / 60000)} ${t.min}`)];
  if (r.summary && has(x, "summary")) {
    kids.push(H(t.summary, HeadingLevel.HEADING_1), P(r.summary.overview));
    for (const s of r.summary.sections) {
      kids.push(H(s.heading, HeadingLevel.HEADING_2));
      for (const p of s.points) kids.push(B(p.text));
    }
    if (r.summary.decisions.length) {
      kids.push(H(t.decisions, HeadingLevel.HEADING_2));
      for (const d of r.summary.decisions) kids.push(B(d.text));
    }
  }
  if (r.followups.length && has(x, "summary")) {
    kids.push(H(t.actions, HeadingLevel.HEADING_1));
    for (const f of r.followups) kids.push(B(`${f.done ? "☑" : "☐"} ${f.text}${f.owner ? ` (${f.owner})` : ""}${f.due ? ` · ${f.due}` : ""}`));
  }
  if (r.review && has(x, "review")) {
    kids.push(H(t.review, HeadingLevel.HEADING_1), P(r.review.headline, { bold: true }), H(t.goals, HeadingLevel.HEADING_2));
    for (const g of r.review.goals) kids.push(B(`${t.status[g.status]} — ${g.goal}: ${g.evidence}`));
    kids.push(H(t.moments, HeadingLevel.HEADING_2));
    for (const m of r.review.keyMoments) kids.push(B(`${ts(m.atMs)} ${m.label} — ${m.description}${m.youCouldSay ? ` · ${t.say}: “${m.youCouldSay}”` : ""}`));
    kids.push(H(t.next, HeadingLevel.HEADING_2));
    for (const n of r.review.forNextTime) kids.push(B(`${n.text}${n.youCouldSay ? ` · ${t.say}: “${n.youCouldSay}”` : ""}`));
    kids.push(P(r.review.emotion.narrative));
  }
  if (r.stats.length && has(x, "summary")) {
    kids.push(H(t.speakers, HeadingLevel.HEADING_1));
    for (const s of r.stats) kids.push(B(`${s.name}: ${t.talk} ${ts(s.talkMs)} (${Math.round(s.share * 100)}%), ${t.questions} ${s.questions}`));
  }
  if (x.transcript?.length && has(x, "transcript")) {
    kids.push(H(t.transcript, HeadingLevel.HEADING_1));
    for (const s of x.transcript) kids.push(P(line(s)));
  }
  const doc = new Document({ creator: "Ravenote", title: x.title, sections: [{ children: kids }] });
  return Packer.toBuffer(doc);
}
