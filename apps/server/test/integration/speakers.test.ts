import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { MOCK_SCRIPT } from "../../src/asr/mock";
import { b64, concat, silence, speak, VOICES } from "../support/voices";
import { startServer, waitFor, type Client } from "../support/harness";

/**
 * The scenario from the feature request: a meeting with A (me, voiceprint on file), B and C
 * (no voiceprints). After the meeting B and C are separated, can be saved to my library, and
 * the next meeting recognises them. Runs on the real server, DB and WebSocket with the
 * deterministic mock ASR/embedder (no GPU needed).
 */
const voiceOf: Record<string, keyof typeof VOICES> = { "1": "A", "2": "B", "3": "C" };
function meetingAudio(): Int16Array {
  const parts = [silence(300)];
  MOCK_SCRIPT.forEach((l, i) => parts.push(speak(VOICES[voiceOf[l.speaker]], l.ms, i + 7), silence(400)));
  parts.push(silence(1500));
  return concat(parts);
}

let srv: Awaited<ReturnType<typeof startServer>>;
let me: Client;

beforeAll(async () => {
  srv = await startServer("speakers");
  me = await srv.login("owner@example.com");
  const s = await me.patch("/api/settings/workspace", { asr: "mock", voiceprint: "mock", llm: "mock", postMeetingAnalysis: true, audioRetention: "7d", speakerThreshold: 0.9 });
  expect(s.status).toBe(200);
  const enroll = await me.post("/api/voiceprints/enroll", { consent: true, samples: [b64(speak(VOICES.A, 4000, 1)), b64(speak(VOICES.A, 4000, 2))], language: "zh-TW" });
  expect(enroll.status).toBe(200);
}, 30_000);
afterAll(async () => srv?.close());

async function newMeeting(c: Client, title: string) {
  const r = await c.post("/api/meetings", { title, objective: title });
  expect(r.status).toBe(200);
  return r.body.id as string;
}

describe("post-meeting speaker analysis", () => {
  let m1: string;
  let analysis: any[];

  it("separates the speakers after the meeting, names me by voiceprint and leaves B, C as unknown", async () => {
    m1 = await newMeeting(me, "Pilot sync");
    const run = await me.runMeeting(m1, meetingAudio());
    expect(run.fatal).toBeNull();
    const meeting = await waitFor(async () => {
      const r = await me.get(`/api/meetings/${m1}`);
      return r.body.analysis.status === "done" || r.body.analysis.status === "failed" ? r.body : null;
    });
    expect(meeting.analysis).toEqual({ status: "done", error: null });
    expect(meeting.audio.state).toBe("kept");
    expect(meeting.audio.expiresAt).toBeTruthy();

    analysis = (await me.get(`/api/meetings/${m1}/speakers/analysis`)).body.speakers;
    expect(analysis).toHaveLength(3);
    const tr = (await me.get(`/api/meetings/${m1}/transcript`)).body;
    const names = new Set(tr.segments.map((s: any) => s.speakerName));
    expect(names).toEqual(new Set(["owner", "未知 2", "未知 3"]));
    // every line of a speaker stays with that speaker
    const byText = (t: string) => tr.segments.find((s: any) => s.text === t)!.speakerName;
    expect(byText(MOCK_SCRIPT[1].text)).toBe(byText(MOCK_SCRIPT[3].text));
    expect(byText(MOCK_SCRIPT[4].text)).toBe(byText(MOCK_SCRIPT[6].text));
    expect(byText(MOCK_SCRIPT[1].text)).not.toBe(byText(MOCK_SCRIPT[4].text));
    for (const sp of analysis) {
      expect(sp.clips.length).toBeGreaterThan(0);
      expect(sp.hasEmbedding).toBe(true);
    }
  }, 60_000);

  it("keeps the recording encrypted on disk and serves short WAV clips", async () => {
    const file = srv.db().get("SELECT id FROM meetings WHERE id = ?", m1)!;
    const { meetingAudioFile } = await import("../../src/voice/meeting-audio");
    const raw = readFileSync(meetingAudioFile(file.id));
    // the plain PCM of the first spoken line must not appear in the file
    const plain = Buffer.from(speak(VOICES.A, 200, 1).buffer);
    expect(raw.includes(plain.subarray(400, 464))).toBe(false);
    const clip = analysis[0].clips[0];
    const r = await me.get(`/api/meetings/${m1}/audio/clip?start=${clip.startMs}&end=${clip.endMs}`);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("audio/wav");
    expect((r.body as Buffer).subarray(0, 4).toString()).toBe("RIFF");
  });

  it("saves B to the library as a contact (consent required) and the next meeting recognises B and C", async () => {
    const unknown = (await me.get(`/api/meetings/${m1}/transcript`)).body.segments;
    const labelOf = (t: string) => unknown.find((s: any) => s.text === t)!.speakerLabel;
    const bLabel = labelOf(MOCK_SCRIPT[1].text);
    const cLabel = labelOf(MOCK_SCRIPT[4].text);

    const noConsent = await me.post(`/api/meetings/${m1}/speakers/${bLabel}/voiceprint`, { target: "contact", name: "Bob", consent: false });
    expect(noConsent.status).toBe(400);
    const b = await me.post(`/api/meetings/${m1}/speakers/${bLabel}/voiceprint`, { target: "contact", name: "Bob", consent: true });
    expect(b.status).toBe(200);
    const c = await me.post(`/api/meetings/${m1}/speakers/${cLabel}/voiceprint`, { target: "contact", name: "Carol", consent: true });
    expect(c.status).toBe(200);

    const lib = (await me.get("/api/voice-library")).body;
    expect(lib.map((e: any) => e.name).sort()).toEqual(["Bob", "Carol", "owner"]);
    expect(lib.find((e: any) => e.name === "Bob").voiceprints[0]).toMatchObject({ source: "meeting", meetingId: m1 });

    // the corrected names show in this meeting's transcript right away
    const names1 = new Set((await me.get(`/api/meetings/${m1}/transcript`)).body.segments.map((s: any) => s.speakerName));
    expect(names1).toEqual(new Set(["owner", "Bob", "Carol"]));

    // second meeting: B and C are matched live (not only after the meeting)
    const m2 = await newMeeting(me, "Follow-up");
    const run = await me.runMeeting(m2, meetingAudio());
    const live = run.msgs.filter((m: any) => m.type === "segment" && m.segment.isFinal).map((m: any) => m.segment.speakerName);
    expect(live).toEqual(expect.arrayContaining(["Bob", "Carol"]));
    await waitFor(async () => (await me.get(`/api/meetings/${m2}`)).body.analysis.status === "done");
    const names2 = new Set((await me.get(`/api/meetings/${m2}/transcript`)).body.segments.map((s: any) => s.speakerName));
    expect(names2).toEqual(new Set(["owner", "Bob", "Carol"]));
  }, 90_000);

  it("merges two speakers and moves a single line to another speaker", async () => {
    const segs = (await me.get(`/api/meetings/${m1}/transcript`)).body.segments;
    const labels = [...new Set(segs.map((s: any) => s.speakerLabel))] as string[];
    const merged = await me.post(`/api/meetings/${m1}/speakers/merge`, { from: labels[2], into: labels[1] });
    expect(merged.status).toBe(200);
    const after = (await me.get(`/api/meetings/${m1}/transcript`)).body.segments;
    expect(new Set(after.map((s: any) => s.speakerLabel)).size).toBe(2);
    const moved = await me.post(`/api/meetings/${m1}/segments/${after[0].id}/speaker`, { speakerLabel: labels[1] });
    expect(moved.status).toBe(200);
    const again = (await me.get(`/api/meetings/${m1}/transcript`)).body.segments;
    expect(again[0].speakerLabel).toBe(labels[1]);
  });

  it("only the meeting owner can save voiceprints; other workspaces cannot see the meeting or its audio", async () => {
    const other = await srv.login("someone@elsewhere.org");
    const label = (await me.get(`/api/meetings/${m1}/speakers/analysis`)).body.speakers[0].speakerLabel;
    expect((await other.get(`/api/meetings/${m1}/audio/clip?start=0&end=1000`)).status).toBe(404);
    expect((await other.post(`/api/meetings/${m1}/speakers/${label}/voiceprint`, { target: "self", consent: true })).status).toBe(404);
    // an admin of the same workspace may edit the meeting but not take voiceprints from it
    const admin = await srv.login("admin@example.com");
    const ws = me.me.workspace.id;
    srv.db().run("DELETE FROM workspace_members WHERE user_id = ?", admin.me.user.id);
    srv.db().run("INSERT INTO workspace_members (workspace_id, user_id, role) VALUES (?, ?, 'admin')", ws, admin.me.user.id);
    const r = await admin.post(`/api/meetings/${m1}/speakers/${label}/voiceprint`, { target: "self", consent: true });
    expect(r.status).toBe(403);
  });

  it("deletes the recording on request; clips and re-analysis then report it is gone", async () => {
    const { meetingAudioFile } = await import("../../src/voice/meeting-audio");
    expect((await me.del(`/api/meetings/${m1}/audio`)).status).toBe(200);
    expect(existsSync(meetingAudioFile(m1))).toBe(false);
    expect((await me.get(`/api/meetings/${m1}`)).body.audio.state).toBe("deleted");
    expect((await me.get(`/api/meetings/${m1}/audio/clip?start=0&end=1000`)).status).toBe(404);
    expect((await me.post(`/api/meetings/${m1}/speakers/analyze`)).status).toBe(409);
  });

  it("with retention 'delete', the recording is removed as soon as the analysis finishes", async () => {
    await me.patch("/api/settings/workspace", { audioRetention: "delete" });
    const m3 = await newMeeting(me, "Short");
    await me.runMeeting(m3, meetingAudio());
    const meeting = await waitFor(async () => {
      const r = await me.get(`/api/meetings/${m3}`);
      return r.body.analysis.status === "done" ? r.body : null;
    });
    expect(meeting.audio.state).toBe("deleted");
    const { meetingAudioFile } = await import("../../src/voice/meeting-audio");
    expect(existsSync(meetingAudioFile(m3))).toBe(false);
    // the speakers stay named even though the audio is gone
    expect((await me.get(`/api/meetings/${m3}/speakers/analysis`)).body.speakers).toHaveLength(3);
  }, 60_000);
});
