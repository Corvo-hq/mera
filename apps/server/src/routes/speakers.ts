import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { VoiceLibraryEntryDTO } from "@mera/shared";
import { auth, HttpError, requireAuth } from "../auth";
import { db } from "../db";
import { encrypt, newId } from "../crypto";
import { loadMeeting, speakerMap } from "../dto";
import { analysisRunning, analyzeMeeting, applyRetention, clusterEmbedding, meetingSpeakers, mergeSpeakers } from "../realtime/analysis";
import { isLive } from "../realtime/session";
import { deleteMeetingAudio, hasMeetingAudio, readMeetingAudio } from "../voice/meeting-audio";
import { bufferToInt16, pcmToWav, SAMPLE_RATE } from "../voice/audio";
import { body, type Params } from "./util";

/** Decrypting a long recording for every clip is wasteful: keep the last one for a minute. */
let cache: { id: string; pcm: Int16Array; at: number } | null = null;
function meetingPcm(id: string): Int16Array | null {
  if (cache?.id === id && Date.now() - cache.at < 60_000) return cache.pcm;
  const raw = readMeetingAudio(id);
  if (!raw) return null;
  cache = { id, pcm: bufferToInt16(raw), at: Date.now() };
  return cache.pcm;
}
export function dropAudioCache(id: string) {
  if (cache?.id === id) cache = null;
}

const MAX_CLIP_MS = 15_000;

export async function speakerRoutes(app: FastifyInstance) {
  app.register(async (r) => {
    r.addHook("preHandler", requireAuth);

    r.get<Params>("/api/meetings/:id/speakers/analysis", async (req) => {
      const m = loadMeeting(req.params.id, auth(req));
      return { speakers: meetingSpeakers(m.id), running: analysisRunning(m.id) };
    });

    /** Run the analysis again (needs the recording to still be kept). */
    r.post<Params>("/api/meetings/:id/speakers/analyze", async (req) => {
      const m = loadMeeting(req.params.id, auth(req), "edit");
      if (isLive(m.id)) throw new HttpError(409, "Stop the meeting first");
      if (!hasMeetingAudio(m.id)) throw new HttpError(409, "The recording of this meeting was already deleted", "no_audio");
      void analyzeMeeting(m.id);
      await new Promise((res) => setTimeout(res, 50));
      return { ok: true };
    });

    /** A short WAV clip of the meeting, for listening to one speaker. */
    r.get<Params & { Querystring: { start?: string; end?: string } }>("/api/meetings/:id/audio/clip", async (req, reply) => {
      const m = loadMeeting(req.params.id, auth(req));
      const start = Math.max(0, Number(req.query.start) || 0);
      const end = Math.min(start + MAX_CLIP_MS, Number(req.query.end) || start + 5000);
      if (!(end > start)) throw new HttpError(400, "bad range");
      const pcm = meetingPcm(m.id);
      if (!pcm) throw new HttpError(404, "The recording of this meeting was deleted", "no_audio");
      const slice = pcm.subarray(Math.floor((start / 1000) * SAMPLE_RATE), Math.floor((end / 1000) * SAMPLE_RATE));
      reply.header("content-type", "audio/wav").header("cache-control", "private, max-age=300");
      return pcmToWav(slice);
    });

    r.delete<Params>("/api/meetings/:id/audio", async (req) => {
      const m = loadMeeting(req.params.id, auth(req), "edit");
      if (isLive(m.id)) throw new HttpError(409, "Stop the meeting first");
      dropAudioCache(m.id);
      deleteMeetingAudio(m.id);
      return { ok: true };
    });

    r.post<Params>("/api/meetings/:id/speakers/merge", async (req) => {
      const m = loadMeeting(req.params.id, auth(req), "edit");
      const p = body(z.object({ from: z.string().min(1), into: z.string().min(1) }), req.body);
      if (p.from === p.into) throw new HttpError(400, "Pick two different speakers");
      const has = (l: string) => db().get("SELECT 1 FROM segments WHERE meeting_id = ? AND speaker_label = ? LIMIT 1", m.id, l);
      if (!has(p.from) || !has(p.into)) throw new HttpError(404, "Unknown speaker");
      mergeSpeakers(m.id, p.from, p.into);
      return { speakers: [...speakerMap(m.id, m.owner_id).values()], analysis: meetingSpeakers(m.id) };
    });

    /** Move one transcript line to another speaker (split). */
    r.post<Params<"id" | "segId">>("/api/meetings/:id/segments/:segId/speaker", async (req) => {
      const m = loadMeeting(req.params.id, auth(req), "edit");
      const p = body(z.object({ speakerLabel: z.string().min(1).max(40) }), req.body);
      const res = db().run("UPDATE segments SET speaker_label = ? WHERE id = ? AND meeting_id = ?", p.speakerLabel, req.params.segId, m.id);
      if (!res.changes) throw new HttpError(404, "Line not found");
      return { ok: true };
    });

    /** Accept the AI's guess as a confirmed (manual) name. */
    r.post<Params<"id" | "label">>("/api/meetings/:id/speakers/:label/confirm", async (req) => {
      const m = loadMeeting(req.params.id, auth(req), "edit");
      const res = db().run("UPDATE speaker_map SET source = 'manual', score = NULL WHERE meeting_id = ? AND speaker_label = ? AND source = 'ai-guess'", m.id, req.params.label);
      if (!res.changes) throw new HttpError(404, "No AI guess to confirm for this speaker");
      return [...speakerMap(m.id, m.owner_id).values()];
    });

    /**
     * Save a speaker's voice from this meeting to the library: as yourself, or as a contact
     * (new or existing). Only the vector is stored, never audio. Only the meeting owner may do this,
     * and saving someone else's voice needs an explicit consent confirmation.
     */
    r.post<Params<"id" | "label">>("/api/meetings/:id/speakers/:label/voiceprint", async (req) => {
      const a = auth(req);
      const m = loadMeeting(req.params.id, a, "edit");
      if (m.owner_id !== a.user.id) throw new HttpError(403, "Only the meeting owner can save voiceprints from it", "forbidden");
      const p = body(
        z.object({
          target: z.enum(["self", "contact"]),
          contactId: z.string().optional(),
          name: z.string().trim().min(1).max(80).optional(),
          consent: z.boolean(),
        }),
        req.body,
      );
      if (!p.consent) throw new HttpError(400, "Confirm you have this person's consent first", "consent_required");
      const e = clusterEmbedding(m.id, req.params.label);
      if (!e) throw new HttpError(409, "Not enough clear speech from this speaker to make a voiceprint", "no_embedding");
      if (p.target === "self") {
        const id = newId("vp_");
        db().run(
          `INSERT INTO voiceprints (id, user_id, language, provider, embedding_enc, dims, sample_seconds, consent_at, source, meeting_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), 'meeting', ?)`,
          id,
          a.user.id,
          a.user.locale === "en" ? "en" : "zh-TW",
          e.embedder,
          encrypt(JSON.stringify(e.vec)),
          e.vec.length,
          e.seconds,
          m.id,
        );
        relabel(m, req.params.label, { userId: a.user.id, contactId: null, name: a.user.name });
        return { ok: true, kind: "user", id: a.user.id };
      }
      let contactId = p.contactId;
      if (contactId) {
        if (!db().get("SELECT 1 FROM voice_contacts WHERE id = ? AND workspace_id = ?", contactId, a.workspaceId)) throw new HttpError(404, "Contact not found");
      } else {
        if (!p.name) throw new HttpError(400, "Give the contact a name");
        contactId = newId("vc_");
        db().run("INSERT INTO voice_contacts (id, workspace_id, created_by, name) VALUES (?, ?, ?, ?)", contactId, a.workspaceId, a.user.id, p.name);
      }
      db().run(
        "INSERT INTO contact_voiceprints (id, contact_id, provider, embedding_enc, dims, sample_seconds, meeting_id, consent_at) VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))",
        newId("cv_"),
        contactId,
        e.embedder,
        encrypt(JSON.stringify(e.vec)),
        e.vec.length,
        e.seconds,
        m.id,
      );
      const c = db().get("SELECT name FROM voice_contacts WHERE id = ?", contactId)!;
      relabel(m, req.params.label, { userId: null, contactId, name: c.name });
      return { ok: true, kind: "contact", id: contactId };
    });

    // ---------------- voiceprint library ----------------
    r.get("/api/voice-library", async (req) => {
      const a = auth(req);
      const list: VoiceLibraryEntryDTO[] = [];
      const title = (id: string | null) => (id ? (db().get("SELECT title FROM meetings WHERE id = ?", id)?.title ?? null) : null);
      const mine = db().all("SELECT * FROM voiceprints WHERE user_id = ? ORDER BY created_at DESC", a.user.id);
      list.push({
        kind: "user",
        id: a.user.id,
        name: a.user.name,
        isSelf: true,
        voiceprints: mine.map((v) => ({
          id: v.id,
          source: v.source === "meeting" ? "meeting" : "enroll",
          provider: v.provider,
          createdAt: v.created_at,
          sampleSeconds: v.sample_seconds,
          meetingId: v.meeting_id ?? null,
          meetingTitle: title(v.meeting_id),
        })),
      });
      for (const c of db().all("SELECT * FROM voice_contacts WHERE workspace_id = ? ORDER BY name", a.workspaceId)) {
        list.push({
          kind: "contact",
          id: c.id,
          name: c.name,
          isSelf: false,
          voiceprints: db()
            .all("SELECT * FROM contact_voiceprints WHERE contact_id = ? ORDER BY created_at DESC", c.id)
            .map((v) => ({ id: v.id, source: "meeting" as const, provider: v.provider, createdAt: v.created_at, sampleSeconds: v.sample_seconds, meetingId: v.meeting_id, meetingTitle: title(v.meeting_id) })),
        });
      }
      return list;
    });

    r.patch<Params>("/api/voice-library/contacts/:id", async (req) => {
      const a = auth(req);
      const { name } = body(z.object({ name: z.string().trim().min(1).max(80) }), req.body);
      const res = db().run("UPDATE voice_contacts SET name = ? WHERE id = ? AND workspace_id = ?", name, req.params.id, a.workspaceId);
      if (!res.changes) throw new HttpError(404, "Contact not found");
      db().run("UPDATE speaker_map SET display_name = ? WHERE contact_id = ?", name, req.params.id);
      return { ok: true };
    });

    r.delete<Params>("/api/voice-library/contacts/:id", async (req) => {
      const a = auth(req);
      const c = db().get("SELECT * FROM voice_contacts WHERE id = ? AND workspace_id = ?", req.params.id, a.workspaceId);
      if (!c) throw new HttpError(404, "Contact not found");
      if (c.created_by !== a.user.id && !["owner", "admin"].includes(a.role)) throw new HttpError(403, "Only who saved this contact, or an admin, can delete it", "forbidden");
      db().run("DELETE FROM voice_contacts WHERE id = ?", c.id);
      return { ok: true };
    });

    r.delete<Params>("/api/voice-library/contact-voiceprints/:id", async (req) => {
      const a = auth(req);
      const v = db().get(
        "SELECT v.id, c.created_by FROM contact_voiceprints v JOIN voice_contacts c ON c.id = v.contact_id WHERE v.id = ? AND c.workspace_id = ?",
        req.params.id,
        a.workspaceId,
      );
      if (!v) throw new HttpError(404, "Voiceprint not found");
      if (v.created_by !== a.user.id && !["owner", "admin"].includes(a.role)) throw new HttpError(403, "Only who saved this contact, or an admin, can delete it", "forbidden");
      db().run("DELETE FROM contact_voiceprints WHERE id = ?", v.id);
      return { ok: true };
    });
  });
}

function relabel(m: Record<string, any>, label: string, who: { userId: string | null; contactId: string | null; name: string }) {
  db().run(
    `INSERT INTO speaker_map (meeting_id, speaker_label, user_id, contact_id, display_name, role, source, score) VALUES (?, ?, ?, ?, ?, NULL, 'manual', NULL)
     ON CONFLICT(meeting_id, speaker_label) DO UPDATE SET user_id = excluded.user_id, contact_id = excluded.contact_id, display_name = excluded.display_name, source = 'manual', score = NULL`,
    m.id,
    label,
    who.userId,
    who.contactId,
    who.name,
  );
}

export { applyRetention };
