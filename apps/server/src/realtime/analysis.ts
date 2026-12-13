import { z } from "zod";
import type { MeetingSpeakerDTO, SpeakerGuessDTO } from "@mera/shared";
import { db, j, type Row } from "../db";
import { decrypt, encrypt } from "../crypto";
import { getProviderConfig, getSettings, isConfigured } from "../providers/registry";
import { liveEmbedder } from "../voice";
import { bufferToInt16, concatInt16, pcmToWav, SAMPLE_RATE, voicedOnly } from "../voice/audio";
import { assignSpeakers } from "../voice/matching";
import { deleteMeetingAudio, readMeetingAudio, retentionExpiry } from "../voice/meeting-audio";
import {
  alignSegments,
  heuristicGuess,
  labelCarryOver,
  mergeAdjacent,
  pickClips,
  renameClusters,
  splitAtTurns,
  type SplitPiece,
  talkStats,
  turnsFromSegments,
  type Guess,
  type Turn,
} from "../voice/post-analysis";
import { contactKey, isContactKey, loadLibrary } from "./speaker-id";
import { getLlm } from "../llm";
import type { Llm } from "../llm/types";

const running = new Set<string>();
export const analysisRunning = (id: string) => running.has(id);

/** Offline diarization by the Mera Voiceprint Service (Sortformer). null when unavailable. */
async function diarizeRemote(workspaceId: string, pcm: Int16Array): Promise<Turn[] | null> {
  if (getSettings(workspaceId).voiceprint !== "builtin" || !isConfigured(workspaceId, "builtin")) return null;
  const cfg = getProviderConfig(workspaceId, "builtin")!;
  const base = (cfg.url || "http://localhost:8790").replace(/\/$/, "");
  const headers: Record<string, string> = { "content-type": "audio/wav" };
  if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`;
  try {
    const r = await fetch(`${base}/diarize`, { method: "POST", headers, body: new Uint8Array(pcmToWav(pcm)), signal: AbortSignal.timeout(10 * 60_000) });
    if (!r.ok) return null;
    const out = (await r.json()) as { turns: { start: number; end: number; speaker: string }[] };
    return out.turns.map((t) => ({ startMs: Math.round(t.start * 1000), endMs: Math.round(t.end * 1000), speaker: t.speaker }));
  } catch {
    return null;
  }
}

const GuessSchema = z.object({
  speakers: z.array(
    z.object({
      label: z.string(),
      name: z.string().nullable(),
      confidence: z.number().min(0).max(1),
      evidence: z.array(z.object({ quote: z.string(), atSeconds: z.number() })).max(3),
      reason: z.string(),
    }),
  ),
});

async function llmGuesses(
  llm: Llm,
  lines: { label: string | null; text: string; startMs: number }[],
  unknown: string[],
  ctx: { ownerName: string; known: Map<string, string>; candidates: string[]; objective: string },
): Promise<Map<string, Guess>> {
  const transcript = lines
    .map((l) => `[${Math.round(l.startMs / 1000)}s] ${l.label ? (ctx.known.get(l.label) ?? l.label) : "?"}: ${l.text}`)
    .join("\n")
    .slice(0, 60_000);
  const out = await llm.json({
    system:
      "You identify unnamed speakers in a meeting transcript. Use only evidence in the transcript: self-introductions, being addressed by name, " +
      "replies to a question asked to a named person, stated roles. Never invent a name. If the evidence is weak, return name null. " +
      "Confidence: 0.9 self-introduction, 0.6-0.8 addressed by name and answered, below 0.5 guesswork. Evidence quotes must be verbatim.",
    prompt:
      `Meeting goal: ${ctx.objective || "(none)"}\nMeeting owner: ${ctx.ownerName}\n` +
      `People who may be present: ${ctx.candidates.join(", ") || "(unknown)"}\n` +
      `Unnamed speakers to identify: ${unknown.join(", ")}\n\nTranscript:\n${transcript}\n\n` +
      `Return one entry per unnamed speaker label.`,
    schema: GuessSchema,
    maxTokens: 1500,
  });
  const res = new Map<string, Guess>();
  for (const s of out.speakers) {
    if (!unknown.includes(s.label)) continue;
    res.set(s.label, { name: s.name?.trim() || null, confidence: s.confidence, reason: s.reason, evidence: s.evidence.map((e) => ({ quote: e.quote, atMs: Math.round(e.atSeconds * 1000) })) });
  }
  return res;
}

/** Guesses at or above this confidence are shown as the speaker's name (still marked "AI guess"). */
export const GUESS_APPLY = 0.5;

/**
 * Post-meeting speaker analysis over the full recording:
 * 1. separate speakers again offline (Sortformer on the local GPU; falls back to the live ASR labels),
 * 2. re-align every transcript line to the refined speakers, keeping manual corrections,
 * 3. embed each speaker and match the voiceprint library (you, teammates, friends, saved contacts),
 * 4. for the rest, let the AI guess from what was said (rule-based without an LLM),
 * then apply the workspace's recording retention.
 */
export async function analyzeMeeting(meetingId: string): Promise<void> {
  if (running.has(meetingId)) return;
  running.add(meetingId);
  db().run("UPDATE meetings SET analysis_status = 'running', analysis_error = NULL WHERE id = ?", meetingId);
  try {
    const m = db().get("SELECT * FROM meetings WHERE id = ?", meetingId);
    if (!m) return;
    const raw = readMeetingAudio(meetingId);
    if (!raw || raw.length < SAMPLE_RATE * 2) throw new Error("NO_AUDIO");
    const pcm = bufferToInt16(raw);
    const segs = db()
      .all("SELECT id, speaker_label, start_ms, end_ms, text FROM segments WHERE meeting_id = ? ORDER BY seq", meetingId)
      .map((r) => ({ id: r.id as string, label: r.speaker_label as string | null, startMs: r.start_ms as number, endMs: r.end_ms as number, text: r.text as string }));

    const remote = await diarizeRemote(m.workspace_id, pcm);
    const rawTurns = remote?.length ? mergeAdjacent(remote) : turnsFromSegments(segs);
    const { turns, order } = renameClusters(rawTurns);
    const newLabels = alignSegments(segs, turns);
    // lines the live ASR glued across a speaker change are split where the turns change
    const splits = new Map<string, SplitPiece[]>();
    for (const sg of segs) {
      const parts = splitAtTurns(sg, turns);
      if (parts.length > 1) splits.set(sg.id, parts);
    }

    // manual corrections follow the person to the cluster holding most of their lines
    const carry = labelCarryOver(segs, newLabels);
    const manual = db().all("SELECT * FROM speaker_map WHERE meeting_id = ? AND source = 'manual'", meetingId);
    const carried = new Map<string, Row>();
    for (const r of manual) {
      const to = carry.get(r.speaker_label);
      if (to && !carried.has(to)) carried.set(to, r);
    }

    db().tx(() => {
      for (const s of segs) {
        const parts = splits.get(s.id);
        if (!parts) {
          db().run("UPDATE segments SET speaker_label = ? WHERE id = ?", newLabels.get(s.id) ?? s.label, s.id);
          continue;
        }
        const [first, ...rest] = parts;
        db().run("UPDATE segments SET speaker_label = ?, text = ?, end_ms = ? WHERE id = ?", first.label, first.text, first.endMs, s.id);
        const lang = db().get("SELECT lang FROM segments WHERE id = ?", s.id)?.lang ?? null;
        for (const p of rest)
          db().run(
            "INSERT OR REPLACE INTO segments (id, meeting_id, seq, speaker_label, text, lang, translation, start_ms, end_ms) VALUES (?, ?, 0, ?, ?, ?, NULL, ?, ?)",
            p.id,
            meetingId,
            p.label,
            p.text,
            lang,
            p.startMs,
            p.endMs,
          );
      }
      // keep lines in time order after splitting
      db()
        .all("SELECT id FROM segments WHERE meeting_id = ? ORDER BY start_ms, seq", meetingId)
        .forEach((r, i) => db().run("UPDATE segments SET seq = ? WHERE id = ?", i + 1, r.id));
      db().run("DELETE FROM speaker_map WHERE meeting_id = ?", meetingId);
      db().run("DELETE FROM meeting_speakers WHERE meeting_id = ?", meetingId);
      for (const [label, r] of carried)
        db().run(
          "INSERT INTO speaker_map (meeting_id, speaker_label, user_id, contact_id, display_name, role, source, score) VALUES (?, ?, ?, ?, ?, ?, 'manual', NULL)",
          meetingId,
          label,
          r.user_id,
          r.contact_id ?? null,
          r.display_name,
          r.role,
        );
    });

    // embeddings per cluster (up to 30 s of voiced speech each)
    const embedder = liveEmbedder(m.workspace_id);
    const embeddings = new Map<string, { vec: number[]; seconds: number }>();
    if (embedder) {
      for (const label of order) {
        const parts: Int16Array[] = [];
        let n = 0;
        for (const t of turns.filter((t) => t.speaker === label).sort((a, b) => b.endMs - b.startMs - (a.endMs - a.startMs))) {
          if (n >= SAMPLE_RATE * 30) break;
          const v = voicedOnly(pcm.subarray(Math.floor((t.startMs / 1000) * SAMPLE_RATE), Math.floor((t.endMs / 1000) * SAMPLE_RATE)));
          parts.push(v);
          n += v.length;
        }
        if (n < SAMPLE_RATE * 2) continue;
        try {
          embeddings.set(label, { vec: await embedder.embed(concatInt16(parts)), seconds: n / SAMPLE_RATE });
        } catch {
          /* one bad cluster should not fail the analysis */
        }
      }
    }

    const participants = j.parse<string[]>(m.participants_json, []);
    const library = embedder ? loadLibrary(m.workspace_id, m.owner_id, participants, embedder.id) : [];
    const manualPeople = new Set([...carried.values()].map((r) => r.user_id ?? (r.contact_id ? contactKey(r.contact_id) : null)).filter(Boolean));
    const matches = assignSpeakers(
      order.filter((l) => !carried.has(l) && embeddings.has(l)).map((l) => ({ label: l, embedding: embeddings.get(l)!.vec })),
      library.filter((e) => !manualPeople.has(e.userId)),
      getSettings(m.workspace_id).speakerThreshold,
    );
    for (const [label, mt] of matches) {
      db().run(
        "INSERT INTO speaker_map (meeting_id, speaker_label, user_id, contact_id, display_name, role, source, score) VALUES (?, ?, ?, ?, ?, NULL, 'voiceprint', ?)",
        meetingId,
        label,
        isContactKey(mt.userId) ? null : mt.userId,
        isContactKey(mt.userId) ? mt.userId.slice(8) : null,
        mt.name,
        mt.score,
      );
    }

    // AI guess for whoever is still unnamed
    const named = new Map<string, string>();
    for (const r of db().all("SELECT speaker_label, display_name FROM speaker_map WHERE meeting_id = ?", meetingId)) named.set(r.speaker_label, r.display_name);
    const unknown = order.filter((l) => !named.has(l));
    const lines = segs.flatMap((s) =>
      splits.get(s.id)?.map((p) => ({ label: p.label as string | null, text: p.text, startMs: p.startMs })) ?? [{ label: newLabels.get(s.id) ?? s.label, text: s.text, startMs: s.startMs }],
    );
    const owner = db().get("SELECT name FROM users WHERE id = ?", m.owner_id);
    const people = candidatePeople(m, library.map((e) => e.name));
    let guesses = new Map<string, Guess>();
    if (unknown.length) {
      const llm = getLlm(m.workspace_id);
      if (llm.id !== "mock") {
        try {
          guesses = await llmGuesses(llm, lines, unknown, { ownerName: owner?.name ?? "", known: named, candidates: people, objective: m.objective });
        } catch {
          guesses = new Map();
        }
      }
      const taken = new Set(named.values());
      for (const l of unknown) if (!guesses.has(l)) guesses.set(l, heuristicGuess(lines, l, people, taken));
      for (const l of unknown) {
        const g = guesses.get(l)!;
        if (!g.name || g.confidence < GUESS_APPLY || taken.has(g.name)) continue;
        taken.add(g.name);
        const who = resolvePerson(m, g.name);
        db().run(
          "INSERT INTO speaker_map (meeting_id, speaker_label, user_id, contact_id, display_name, role, source, score) VALUES (?, ?, ?, ?, ?, NULL, 'ai-guess', ?)",
          meetingId,
          l,
          who.userId,
          who.contactId,
          who.name ?? g.name,
          g.confidence,
        );
      }
    }

    const stats = talkStats(turns);
    for (const label of order) {
      const e = embeddings.get(label);
      db().run(
        "INSERT INTO meeting_speakers (meeting_id, speaker_label, talk_ms, turns, clips_json, embedding_enc, embedder, sample_seconds, guess_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        meetingId,
        label,
        stats.get(label)?.talkMs ?? 0,
        stats.get(label)?.turns ?? 0,
        JSON.stringify(pickClips(turns, label)),
        e ? encrypt(JSON.stringify(e.vec)) : null,
        e ? embedder!.id : null,
        e?.seconds ?? 0,
        guesses.has(label) ? JSON.stringify(guesses.get(label)) : null,
      );
    }
    db().run("UPDATE meetings SET analysis_status = 'done', analysis_error = NULL WHERE id = ?", meetingId);
  } catch (e) {
    db().run("UPDATE meetings SET analysis_status = 'failed', analysis_error = ? WHERE id = ?", (e as Error).message.slice(0, 300), meetingId);
  } finally {
    running.delete(meetingId);
    applyRetention(meetingId);
  }
}

/** After analysis: delete the recording now, or mark it kept until its expiry. */
export function applyRetention(meetingId: string) {
  const m = db().get("SELECT workspace_id, audio_state FROM meetings WHERE id = ?", meetingId);
  if (!m || !["recording", "kept"].includes(m.audio_state)) return;
  const exp = retentionExpiry(getSettings(m.workspace_id).audioRetention);
  if (exp === "now") deleteMeetingAudio(meetingId);
  else db().run("UPDATE meetings SET audio_state = 'kept', audio_expires_at = ? WHERE id = ?", exp, meetingId);
}

/** Names the speakers might have: calendar attendees, participants, the owner's friends, library contacts. */
function candidatePeople(m: Row, libraryNames: string[]): string[] {
  const names = new Set<string>(libraryNames);
  for (const a of j.parse<string[]>(m.attendees_json, [])) {
    const n = a.includes("@") ? a.split("@")[0] : a;
    if (n) names.add(n);
  }
  for (const id of j.parse<string[]>(m.participants_json, [])) {
    const u = db().get("SELECT name FROM users WHERE id = ?", id);
    if (u?.name) names.add(u.name);
  }
  return [...names].filter(Boolean);
}

/** A guessed name that is exactly a known person (participant, friend, contact) links to them. */
function resolvePerson(m: Row, name: string): { userId: string | null; contactId: string | null; name: string | null } {
  const ids = [m.owner_id, ...j.parse<string[]>(m.participants_json, [])];
  const friends = db()
    .all("SELECT user_id, friend_id FROM friends WHERE status = 'accepted' AND (user_id = ? OR friend_id = ?)", m.owner_id, m.owner_id)
    .map((r) => (r.user_id === m.owner_id ? r.friend_id : r.user_id));
  for (const id of [...ids, ...friends]) {
    const u = db().get("SELECT id, name FROM users WHERE id = ?", id);
    if (u && u.name === name) return { userId: u.id, contactId: null, name: u.name };
  }
  const c = db().get("SELECT id, name FROM voice_contacts WHERE workspace_id = ? AND name = ?", m.workspace_id, name);
  if (c) return { userId: null, contactId: c.id, name: c.name };
  return { userId: null, contactId: null, name: null };
}

export function meetingSpeakers(meetingId: string): MeetingSpeakerDTO[] {
  return db()
    .all("SELECT * FROM meeting_speakers WHERE meeting_id = ? ORDER BY talk_ms DESC", meetingId)
    .map((r) => ({
      speakerLabel: r.speaker_label,
      talkMs: r.talk_ms,
      turns: r.turns,
      clips: j.parse(r.clips_json, []),
      guess: r.guess_json ? (j.parse(r.guess_json, null) as SpeakerGuessDTO | null) : null,
      hasEmbedding: !!r.embedding_enc,
    }));
}

/** Merge speaker `from` into `into`: lines, stats and the analysis row. */
export function mergeSpeakers(meetingId: string, from: string, into: string) {
  db().tx(() => {
    db().run("UPDATE segments SET speaker_label = ? WHERE meeting_id = ? AND speaker_label = ?", into, meetingId, from);
    db().run("DELETE FROM speaker_map WHERE meeting_id = ? AND speaker_label = ?", meetingId, from);
    const a = db().get("SELECT * FROM meeting_speakers WHERE meeting_id = ? AND speaker_label = ?", meetingId, from);
    const b = db().get("SELECT * FROM meeting_speakers WHERE meeting_id = ? AND speaker_label = ?", meetingId, into);
    if (a && b) {
      const clips = [...j.parse<any[]>(b.clips_json, []), ...j.parse<any[]>(a.clips_json, [])].slice(0, 4);
      db().run(
        "UPDATE meeting_speakers SET talk_ms = ?, turns = ?, clips_json = ? WHERE meeting_id = ? AND speaker_label = ?",
        a.talk_ms + b.talk_ms,
        a.turns + b.turns,
        JSON.stringify(clips),
        meetingId,
        into,
      );
    }
    db().run("DELETE FROM meeting_speakers WHERE meeting_id = ? AND speaker_label = ?", meetingId, from);
  });
}

/** The cluster's voiceprint, for saving to the library. */
export function clusterEmbedding(meetingId: string, label: string): { vec: number[]; embedder: string; seconds: number } | null {
  const r = db().get("SELECT embedding_enc, embedder, sample_seconds FROM meeting_speakers WHERE meeting_id = ? AND speaker_label = ?", meetingId, label);
  if (!r?.embedding_enc) return null;
  return { vec: j.parse<number[]>(decrypt(r.embedding_enc), []), embedder: r.embedder, seconds: r.sample_seconds };
}
