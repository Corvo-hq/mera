// Post-meeting report shapes. Produced by the LLM (structured output) + local analytics.

export interface SourceRef {
  /** transcript segment ids that support the claim ("receipts") */
  segmentIds: string[];
}

export interface SummaryDoc {
  title: string;
  overview: string;
  sections: { heading: string; points: ({ text: string } & SourceRef)[] }[];
  decisions: ({ text: string } & SourceRef)[];
  actionItems: ({ text: string; owner: string | null; due: string | null } & SourceRef)[];
}

export type GoalStatus = "achieved" | "partial" | "missed";

export interface ReviewDoc {
  headline: string;
  goals: ({ goal: string; status: GoalStatus; evidence: string } & SourceRef)[];
  keyMoments: ({ atMs: number; label: string; kind: "turn" | "missed" | "win" | "risk"; description: string; youCouldSay: string | null } & SourceRef)[];
  forNextTime: { text: string; youCouldSay: string | null }[];
  emotion: {
    /** score -2 (strongly negative) .. +2 (strongly positive) */
    you: { atMs: number; score: number; note: string }[];
    room: { atMs: number; score: number; note: string }[];
    narrative: string;
  };
}

export interface SpeakerStatDTO {
  speakerKey: string;
  name: string;
  isSelf: boolean;
  talkMs: number;
  share: number;
  turns: number;
  questions: number;
  words: number;
}

export interface FollowupDTO {
  id: string;
  text: string;
  owner: string | null;
  due: string | null;
  done: boolean;
  segmentIds: string[];
}

export interface ReportVersionDTO {
  id: string;
  version: number;
  focus: string | null;
  createdAt: string;
  model: string;
}

export interface ReportDTO {
  meetingId: string;
  version: ReportVersionDTO | null;
  versions: ReportVersionDTO[];
  summary: SummaryDoc | null;
  review: ReviewDoc | null;
  stats: SpeakerStatDTO[];
  followups: FollowupDTO[];
  status: "none" | "generating" | "ready" | "failed";
  error: string | null;
}

export type ShareSection = "summary" | "review" | "followups" | "stats" | "transcript" | "cards";
export const SHARE_SECTIONS: ShareSection[] = ["summary", "review", "followups", "stats", "transcript", "cards"];
/** share link lifetime in days; null = never expires */
export const SHARE_EXPIRY_DAYS = [7, 30, 90, null] as const;
export type ExportSection = "summary" | "review" | "transcript";

export interface ShareLinkDTO {
  id: string;
  token: string;
  url: string;
  sections: ShareSection[];
  createdAt: string;
  revokedAt: string | null;
  expiresAt: string | null;
}
