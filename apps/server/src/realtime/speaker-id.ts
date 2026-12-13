import type { SpeakerAssignment } from "@mera/shared";
import { db, j } from "../db";
import { decrypt } from "../crypto";
import { AudioRing, concatInt16, voicedOnly, SAMPLE_RATE } from "../voice/audio";
import type { VoiceEmbedder } from "../voice/embedders";
import { matchVoice, type EnrolledVoice } from "../voice/matching";

/** "user:…" ids stay bare; contacts from the voiceprint library are keyed "contact:<id>". */
export const contactKey = (id: string) => `contact:${id}`;
export const isContactKey = (k: string) => k.startsWith("contact:");
export const personKeyOf = (a: { userId: string | null; contactId?: string | null }) => a.userId ?? (a.contactId ? contactKey(a.contactId) : null);

/** Voiceprints of contacts saved in this workspace's library (same embedder only). */
export function loadContacts(workspaceId: string, embedderId: string): EnrolledVoice[] {
  return db()
    .all(
      "SELECT c.id, c.name, v.embedding_enc FROM contact_voiceprints v JOIN voice_contacts c ON c.id = v.contact_id WHERE c.workspace_id = ? AND v.provider = ?",
      workspaceId,
      embedderId,
    )
    .map((r) => ({ userId: contactKey(r.id), name: r.name, embedding: j.parse<number[]>(decrypt(r.embedding_enc), []) }));
}

/**
 * Everyone Mera may recognise in a meeting: the owner and participants, the owner's friends,
 * and the workspace's saved contacts.
 */
export function loadLibrary(workspaceId: string, ownerId: string, participantIds: string[], embedderId: string): EnrolledVoice[] {
  const friends = db()
    .all("SELECT user_id, friend_id FROM friends WHERE status = 'accepted' AND (user_id = ? OR friend_id = ?)", ownerId, ownerId)
    .map((r) => (r.user_id === ownerId ? r.friend_id : r.user_id) as string);
  return [...loadEnrolled([ownerId, ...participantIds, ...friends], embedderId), ...loadContacts(workspaceId, embedderId)];
}

/** Enrolled voices usable in this meeting: the owner + added participants, same embedder only. */
export function loadEnrolled(userIds: string[], embedderId: string): EnrolledVoice[] {
  const out: EnrolledVoice[] = [];
  for (const id of [...new Set(userIds)]) {
    // a person may have several voiceprints (e.g. one per language); each is matched, best score wins
    const rows = db().all("SELECT v.embedding_enc, v.provider, u.name FROM voiceprints v JOIN users u ON u.id = v.user_id WHERE v.user_id = ?", id);
    for (const r of rows) {
      if (!r.embedding_enc || r.provider !== embedderId) continue;
      out.push({ userId: id, name: r.name, embedding: j.parse<number[]>(decrypt(r.embedding_enc), []) });
    }
  }
  return out;
}

interface LabelState {
  pcm: Int16Array[];
  voicedSamples: number;
  lastCheckedSamples: number;
  checks: number;
}

/**
 * Live speaker identification. ASR diarization gives meeting-scoped labels (S1, 0, "2"…);
 * we collect each label's audio (cut from the ring buffer by segment timestamps), embed it once
 * there are N seconds of voiced speech, and cosine-match against enrolled voiceprints.
 * Labels are re-checked as more audio arrives; manual corrections are never overridden.
 */
export class SpeakerIdentifier {
  private labels = new Map<string, LabelState>();
  private busy = false;
  private queue: string[] = [];

  constructor(
    private readonly opts: {
      meetingId: string;
      ownerId: string;
      embedder: VoiceEmbedder | null;
      enrolled: EnrolledVoice[];
      /** user ids invited to this meeting (calibration waits for them) */
      expected: string[];
      threshold: number;
      minSeconds: number;
      ring: AudioRing;
      onChange: (s: SpeakerAssignment[]) => void;
      onError: (e: Error) => void;
      getAssignments: () => Map<string, SpeakerAssignment>;
    },
  ) {}

  get active() {
    return !!this.opts.embedder && this.opts.enrolled.length > 0;
  }

  /** All enrolled people are matched, or nobody can be matched any more → calibration done. */
  calibrated(): boolean {
    if (!this.active) return true;
    const assigned = new Set([...this.opts.getAssignments().values()].map(personKeyOf).filter(Boolean));
    // only the people invited to this meeting are expected; library contacts and friends may be absent
    if (this.opts.expected.every((id) => assigned.has(id))) return true;
    // otherwise: give calibration ~45 s of audio, then settle once every speaker heard so far was checked
    return this.opts.ring.durationMs > 45_000 && [...this.labels.values()].every((l) => l.checks > 0);
  }

  /** Called for every final segment with stream-relative timestamps. */
  addSegment(label: string | null, startMs: number, endMs: number) {
    if (!this.active || !label) return;
    const existing = this.opts.getAssignments().get(label);
    if (existing?.source === "manual") return;
    const st = this.labels.get(label) ?? { pcm: [], voicedSamples: 0, lastCheckedSamples: 0, checks: 0 };
    this.labels.set(label, st);
    const slice = voicedOnly(this.opts.ring.slice(startMs, endMs));
    if (slice.length < SAMPLE_RATE * 0.5) return;
    st.pcm.push(slice);
    st.voicedSamples += slice.length;
    // keep at most ~30 s per label
    while (st.voicedSamples > SAMPLE_RATE * 30 && st.pcm.length > 1) st.voicedSamples -= st.pcm.shift()!.length;
    const need = this.opts.minSeconds * SAMPLE_RATE;
    const firstCheck = st.checks === 0 && st.voicedSamples >= need;
    const recheck = st.checks > 0 && st.voicedSamples - st.lastCheckedSamples >= SAMPLE_RATE * 10 && st.checks < 6;
    if (firstCheck || recheck) this.enqueue(label);
  }

  private enqueue(label: string) {
    if (!this.queue.includes(label)) this.queue.push(label);
    void this.drain();
  }

  private async drain() {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.queue.length) {
        const label = this.queue.shift()!;
        await this.identify(label);
      }
    } finally {
      this.busy = false;
    }
  }

  private async identify(label: string) {
    const st = this.labels.get(label);
    if (!st || !this.opts.embedder) return;
    st.lastCheckedSamples = st.voicedSamples;
    st.checks++;
    try {
      const emb = await this.opts.embedder.embed(concatInt16(st.pcm));
      const current = this.opts.getAssignments();
      if (current.get(label)?.source === "manual") return;
      // exclusivity: a person already matched to another label is not a candidate
      const taken = new Set([...current.values()].filter((a) => a.speakerLabel !== label).map(personKeyOf).filter(Boolean));
      const candidates = this.opts.enrolled.filter((e) => !taken.has(e.userId));
      const m = matchVoice(emb, candidates, this.opts.threshold);
      const prev = current.get(label);
      if (m && (prev?.userId !== m.userId || Math.abs((prev?.score ?? 0) - m.score) > 0.02)) {
        db().run(
          `INSERT INTO speaker_map (meeting_id, speaker_label, user_id, contact_id, display_name, role, source, score) VALUES (?, ?, ?, ?, ?, NULL, 'voiceprint', ?)
           ON CONFLICT(meeting_id, speaker_label) DO UPDATE SET user_id = excluded.user_id, contact_id = excluded.contact_id, display_name = excluded.display_name, source = 'voiceprint', score = excluded.score`,
          this.opts.meetingId,
          label,
          isContactKey(m.userId) ? null : m.userId,
          isContactKey(m.userId) ? m.userId.slice(8) : null,
          m.name,
          m.score,
        );
      } else if (!m && prev?.source === "voiceprint") {
        // lost confidence after more audio → back to anonymous
        db().run("DELETE FROM speaker_map WHERE meeting_id = ? AND speaker_label = ?", this.opts.meetingId, label);
      }
      this.opts.onChange([]);
    } catch (e) {
      this.opts.onError(e as Error);
    }
  }
}
