import { createCipheriv, createDecipheriv, createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { config } from "../config";
import { db } from "../db";

/**
 * Meeting recordings, encrypted at rest. The file is a sequence of records, one per audio chunk:
 * [u32 length][iv 12][tag 16][ciphertext], so chunks can be appended while the meeting runs
 * without ever writing plain audio to disk. Key: SHA-256(secret || "meeting-audio").
 */
const key = createHash("sha256").update(config.secret).update("meeting-audio").digest();
const dir = () => {
  const d = resolve(config.dataDir, "audio");
  mkdirSync(d, { recursive: true, mode: 0o700 });
  return d;
};

export function meetingAudioFile(meetingId: string) {
  return resolve(dir(), `${meetingId.replace(/[^a-zA-Z0-9_-]/g, "")}.pcm.enc`);
}

export function encryptChunk(chunk: Buffer): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update(chunk), c.final()]);
  const head = Buffer.alloc(4);
  head.writeUInt32LE(ct.length + 28);
  return Buffer.concat([head, iv, c.getAuthTag(), ct]);
}

export function decryptRecords(buf: Buffer): Buffer {
  const parts: Buffer[] = [];
  let o = 0;
  while (o + 4 <= buf.length) {
    const len = buf.readUInt32LE(o);
    if (o + 4 + len > buf.length) break; // a torn last record (crash mid-write) is dropped
    const rec = buf.subarray(o + 4, o + 4 + len);
    const d = createDecipheriv("aes-256-gcm", key, rec.subarray(0, 12));
    d.setAuthTag(rec.subarray(12, 28));
    parts.push(Buffer.concat([d.update(rec.subarray(28)), d.final()]));
    o += 4 + len;
  }
  return Buffer.concat(parts);
}

export function appendMeetingAudio(meetingId: string, chunk: Buffer) {
  appendFileSync(meetingAudioFile(meetingId), encryptChunk(chunk), { mode: 0o600 });
}

/** Whole recording as PCM16LE 16 kHz mono, or null when none is kept. */
export function readMeetingAudio(meetingId: string): Buffer | null {
  const p = meetingAudioFile(meetingId);
  if (!existsSync(p)) return null;
  return decryptRecords(readFileSync(p));
}

export function hasMeetingAudio(meetingId: string) {
  const p = meetingAudioFile(meetingId);
  return existsSync(p) && statSync(p).size > 0;
}

export function deleteMeetingAudio(meetingId: string) {
  rmSync(meetingAudioFile(meetingId), { force: true });
  db().run("UPDATE meetings SET audio_state = 'deleted', audio_expires_at = NULL WHERE id = ? AND audio_state != 'none'", meetingId);
}

/** When a kept recording should be deleted, per the workspace setting. null = keep, "now" = delete right away. */
export function retentionExpiry(policy: "delete" | "7d" | "30d" | "keep", now = new Date()): "now" | string | null {
  if (policy === "keep") return null;
  if (policy === "delete") return "now";
  const days = policy === "7d" ? 7 : 30;
  return new Date(now.getTime() + days * 86_400_000).toISOString().replace("T", " ").slice(0, 19);
}

/** Delete recordings whose retention ran out. Returns how many were removed. */
export function sweepExpiredAudio(now = new Date()): number {
  const ts = now.toISOString().replace("T", " ").slice(0, 19);
  const rows = db().all<{ id: string }>("SELECT id FROM meetings WHERE audio_state = 'kept' AND audio_expires_at IS NOT NULL AND audio_expires_at <= ?", ts);
  for (const r of rows) deleteMeetingAudio(r.id);
  return rows.length;
}
