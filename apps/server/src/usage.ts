import type { UsageDTO } from "@ravenote/shared";
import { db } from "./db";
import { newId } from "./crypto";

export function recordUsage(workspaceId: string, userId: string, meetingId: string | null, kind: "meeting_minutes" | "summary" | "review", amount: number) {
  db().run("INSERT INTO usage_events (id, workspace_id, user_id, meeting_id, kind, amount) VALUES (?, ?, ?, ?, ?, ?)", newId("ue_"), workspaceId, userId, meetingId, kind, amount);
}

export function usageFor(userId: string): UsageDTO {
  const month = new Date().toISOString().slice(0, 7);
  const sum = (kind: string) =>
    db().get("SELECT COALESCE(SUM(amount), 0) s FROM usage_events WHERE user_id = ? AND kind = ? AND substr(created_at, 1, 7) = ?", userId, kind, month)!.s as number;
  const meetings = db().get("SELECT COUNT(*) n FROM meetings WHERE owner_id = ? AND substr(created_at, 1, 7) = ?", userId, month)!.n as number;
  return { month, meetingMinutes: Math.round(sum("meeting_minutes") * 10) / 10, summaries: sum("summary"), reviews: sum("review"), meetings };
}
