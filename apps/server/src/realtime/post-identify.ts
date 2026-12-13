import { db, type Row } from "../db";
import { readMeetingAudio } from "../voice/meeting-audio";
import { decrypt } from "../crypto";
import { getSettings } from "../providers/registry";
import { bufferToInt16 } from "../voice/audio";
import { pyannoteClient } from "../voice";
import { j } from "../db";

/**
 * Second pass after the meeting: send the full recording + stored pyannote voiceprints to
 * pyannoteAI /v1/identify, then map ASR speaker labels to people by time overlap.
 * Manual corrections win. The recording itself is handled by the retention setting.
 */
export async function postMeetingIdentify(meeting: Row) {
  const raw = readMeetingAudio(meeting.id);
  if (!raw) return;
  {
    if (!getSettings(meeting.workspace_id).postMeetingIdentify) return;
    const client = pyannoteClient(meeting.workspace_id);
    if (!client) return;
    const people = [meeting.owner_id, ...j.parse<string[]>(meeting.participants_json, [])];
    const vps = people
      .map((id) => db().get("SELECT v.pyannote_enc, u.name, u.id FROM voiceprints v JOIN users u ON u.id = v.user_id WHERE v.user_id = ? AND v.pyannote_enc IS NOT NULL ORDER BY v.created_at DESC", id))
      .filter((r) => r?.pyannote_enc)
      .map((r) => ({ label: `${r!.name}`.slice(0, 90) + `#${r!.id.slice(-6)}`, voiceprint: decrypt(r!.pyannote_enc), userId: r!.id as string, name: r!.name as string }));
    if (!vps.length) return;
    const pcm = bufferToInt16(raw);
    const out = await client.identify(pcm, vps, 50);
    const segs = db().all("SELECT speaker_label, start_ms, end_ms FROM segments WHERE meeting_id = ? AND speaker_label IS NOT NULL", meeting.id);
    // vote: ASR label -> matched label, weighted by overlap seconds
    const votes = new Map<string, Map<string, number>>();
    for (const s of segs) {
      for (const idn of out.identification) {
        if (!idn.match) continue;
        const ov = Math.min(s.end_ms, idn.end * 1000) - Math.max(s.start_ms, idn.start * 1000);
        if (ov <= 0) continue;
        const m = votes.get(s.speaker_label) ?? new Map();
        m.set(idn.match, (m.get(idn.match) ?? 0) + ov);
        votes.set(s.speaker_label, m);
      }
    }
    for (const [label, m] of votes) {
      const [best] = [...m.entries()].sort((a, b) => b[1] - a[1]);
      const vp = vps.find((v) => v.label === best[0]);
      if (!vp) continue;
      const cur = db().get("SELECT source FROM speaker_map WHERE meeting_id = ? AND speaker_label = ?", meeting.id, label);
      if (cur?.source === "manual") continue;
      db().run(
        `INSERT INTO speaker_map (meeting_id, speaker_label, user_id, display_name, source, score) VALUES (?, ?, ?, ?, 'pyannote', NULL)
         ON CONFLICT(meeting_id, speaker_label) DO UPDATE SET user_id = excluded.user_id, display_name = excluded.display_name, source = 'pyannote'`,
        meeting.id,
        label,
        vp.userId,
        vp.name,
      );
    }
  }
}
