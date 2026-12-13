import type { WebSocket } from "ws";
import type {
  ClientMessage,
  Locale,
  NormalizedSegment,
  SegmentDTO,
  ServerMessage,
  SpeakerAssignment,
} from "@mera/shared";
import { db, j, type Row } from "../db";
import { newId } from "../crypto";
import type { AuthCtx } from "../auth";
import { aiLocale, cardDTO, fallbackSpeaker, speakerMap, userPrefs } from "../dto";
import { getAsr } from "../asr";
import type { AsrSession } from "../asr/types";
import { getProviderConfig, getSettings, isConfigured } from "../providers/registry";
import { AudioRing, bufferToInt16 } from "../voice/audio";
import { liveEmbedder } from "../voice";
import { loadLibrary, SpeakerIdentifier } from "./speaker-id";
import { appendMeetingAudio } from "../voice/meeting-audio";
import { analyzeMeeting } from "./analysis";
import { translate } from "../translation";
import { getLlm } from "../llm";
import { buildContext, generateReport } from "../reports";
import { generateCards, needsTranslation } from "../llm/tasks";
import { recordUsage } from "../usage";

const live = new Map<string, LiveMeeting>();

export function isLive(meetingId: string) {
  return live.has(meetingId);
}

/**
 * One live meeting connection: browser audio in → upstream ASR (BYOK) → normalized segments →
 * speaker identification → translation → guidance cards → browser. Everything persisted as it happens.
 */
export class LiveMeeting {
  private asr: AsrSession | null = null;
  private ring = new AudioRing(180);
  private ident: SpeakerIdentifier;
  private seq: number;
  private offsetMs: number;
  private audioMs = 0;
  private paused = false;
  private started = false;
  private stopped = false;
  private lastElapsedSent = 0;
  private finalsSinceCards = 0;
  private lastCardsAt = 0;
  private lastCardsWall = 0;
  private cardsBusy = false;
  private translateChain: Promise<void> = Promise.resolve();
  private recentFinalTexts: string[] = [];
  private settings;
  private locale: Locale;
  private connId = newId().slice(0, 6);
  private keepAudio: boolean;
  private audioMarked = false;
  /** audio that arrives while the speech service is still connecting; sent once it is up */
  private pendingAudio: Buffer[] | null = null;
  /** the speech service connection being opened; stop waits for it so no audio is lost */
  private starting: Promise<void> | null = null;

  constructor(
    private readonly ws: WebSocket,
    private meeting: Row,
    private readonly a: AuthCtx,
    private readonly log: { info: (m: string) => void; warn: (m: string) => void },
  ) {
    this.settings = getSettings(meeting.workspace_id);
    this.locale = aiLocale(db().get("SELECT * FROM users WHERE id = ?", meeting.owner_id) ?? a.user, meeting);
    this.seq = db().get("SELECT COALESCE(MAX(seq), 0) s FROM segments WHERE meeting_id = ?", meeting.id)!.s;
    // a reconnect that replaces a session the server still holds (the old socket may not have
    // noticed the drop yet) continues from exactly the audio that session received; the DB value
    // is only written every ~10 s
    const prev = live.get(meeting.id);
    this.offsetMs = prev && !prev.stopped ? Math.max(prev.elapsed(), meeting.duration_ms ?? 0) : (meeting.duration_ms ?? 0);
    // the full recording feeds the post-meeting speaker analysis (and pyannoteAI identify)
    this.keepAudio =
      (this.settings.postMeetingAnalysis && ["builtin", "mock"].includes(this.settings.voiceprint)) ||
      (this.settings.postMeetingIdentify && this.settings.voiceprint === "pyannote");
    const embedder = liveEmbedder(meeting.workspace_id);
    const people = [meeting.owner_id, ...j.parse<string[]>(meeting.participants_json, [])];
    this.ident = new SpeakerIdentifier({
      meetingId: meeting.id,
      ownerId: meeting.owner_id,
      embedder,
      enrolled: embedder ? loadLibrary(meeting.workspace_id, meeting.owner_id, people.slice(1), embedder.id) : [],
      expected: embedder ? [...new Set(people)].filter((id) => db().get("SELECT 1 FROM voiceprints WHERE user_id = ? AND provider = ?", id, embedder.id)) : [],
      threshold: this.settings.speakerThreshold,
      minSeconds: this.settings.speakerMinSeconds,
      ring: this.ring,
      onChange: () => this.pushSpeakers(),
      onError: (e) => this.log.warn(`[speaker-id] ${e.message}`),
      getAssignments: () => speakerMap(meeting.id, meeting.owner_id),
    });
    live.get(meeting.id)?.ws.close(4000, "Opened in another tab");
    live.set(meeting.id, this);
    ws.on("message", (data, isBinary) => void this.onMessage(data as Buffer, isBinary));
    ws.on("close", () => void this.onClose());
    this.send({
      type: "ready",
      asr: this.settings.asr,
      voiceprint: embedder?.id ?? "none",
      liveVoiceMatching: this.ident.active,
      resumedFromMs: this.offsetMs,
    });
    this.pushSpeakers();
  }

  private send(m: ServerMessage) {
    if (this.ws.readyState === 1) this.ws.send(JSON.stringify(m));
  }

  private phase() {
    if (this.stopped) return "ended" as const;
    if (this.paused) return "paused" as const;
    return this.ident.active && !this.ident.calibrated() ? ("calibrating" as const) : ("live" as const);
  }
  private lastPhase = "";
  private pushPhase() {
    const p = this.phase();
    if (p !== this.lastPhase) {
      this.lastPhase = p;
      this.send({ type: "phase", phase: p });
    }
  }

  private pushSpeakers() {
    this.send({ type: "speakers", speakers: [...speakerMap(this.meeting.id, this.meeting.owner_id).values()] });
    this.pushPhase();
  }

  private async onMessage(data: Buffer, isBinary: boolean) {
    if (isBinary) return this.onAudio(data);
    let msg: ClientMessage;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    try {
      switch (msg.type) {
        case "start":
          this.starting = this.start();
          await this.starting;
          break;
        case "pause":
          this.paused = true;
          db().run("UPDATE meetings SET status = 'paused', duration_ms = ? WHERE id = ?", this.elapsed(), this.meeting.id);
          this.pushPhase();
          break;
        case "resume":
          this.paused = false;
          db().run("UPDATE meetings SET status = 'live' WHERE id = ?", this.meeting.id);
          this.pushPhase();
          break;
        case "stop":
          await this.stop();
          break;
        case "relabel":
          relabelSpeaker(this.meeting, msg.speakerLabel, msg.userId ?? null, msg.name ?? null, msg.role ?? null);
          this.pushSpeakers();
          break;
        case "text":
          if (!this.paused && this.started) this.onSegment(msg.segment);
          break;
        case "ping":
          this.send({ type: "pong" });
          break;
      }
    } catch (e) {
      this.log.warn(`[live] ${(e as Error).message}`);
      this.send({ type: "error", message: (e as Error).message });
    }
  }

  private elapsed() {
    return Math.round(this.offsetMs + this.audioMs);
  }

  /** Only Soniox translates natively; with any other ASR the "asr" translation setting falls back to the LLM. */
  private asrTranslates() {
    return this.settings.translation === "asr" && this.settings.asr === "soniox";
  }

  private async start() {
    if (this.started) return;
    this.started = true;
    const id = this.settings.asr;
    if (id !== "webspeech") {
      const provider = getAsr(id);
      if (!provider) throw new Error(`ASR provider "${id}" is not available`);
      const cfg = id === "mock" ? {} : getProviderConfig(this.meeting.workspace_id, id as any);
      if (!isConfigured(this.meeting.workspace_id, id as any)) {
        this.started = false;
        this.send({ type: "error", message: `ASR provider "${id}" is not set up (missing API key). Configure it in Settings → Providers.`, fatal: true });
        return;
      }
      const vocabulary = db().all("SELECT term FROM vocabulary WHERE workspace_id = ?", this.meeting.workspace_id).map((r) => r.term);
      this.pendingAudio = [];
      try {
        this.asr = await provider.start({
          config: cfg ?? {},
          language: this.meeting.language,
          vocabulary,
          translateTo: this.asrTranslates() ? this.meeting.translate_to : null,
          onSegment: (s) => this.onSegment(s),
          onTranslation: (u) => this.saveTranslation(`sg_${this.connId}_${u.segmentId}`, u.translation),
          onError: (e) => {
            this.log.warn(`[asr:${id}] ${e.message}`);
            this.send({ type: "error", message: `ASR: ${e.message}` });
          },
        });
      } catch (e) {
        this.pendingAudio = null;
        this.started = false;
        throw e;
      }
    }
    // nothing said while the connection was opening is lost, and timestamps stay aligned with the audio
    const pending = this.pendingAudio ?? [];
    this.pendingAudio = null;
    for (const b of pending) this.asr?.sendAudio(b);
    db().run(
      "UPDATE meetings SET status = 'live', started_at = COALESCE(started_at, datetime('now')) WHERE id = ?",
      this.meeting.id,
    );
    this.pushPhase();
  }

  private onAudio(buf: Buffer) {
    if (!this.started || this.paused || this.stopped) return;
    const pcm = bufferToInt16(buf);
    this.ring.push(pcm);
    this.audioMs += (pcm.length / 16000) * 1000;
    if (this.pendingAudio) this.pendingAudio.push(buf);
    else this.asr?.sendAudio(buf);
    if (this.keepAudio) {
      if (!this.audioMarked) {
        this.audioMarked = true;
        db().run("UPDATE meetings SET audio_state = 'recording', audio_expires_at = NULL WHERE id = ?", this.meeting.id);
      }
      appendMeetingAudio(this.meeting.id, buf);
    }
    if (this.audioMs - this.lastElapsedSent >= 1000) {
      this.lastElapsedSent = this.audioMs;
      this.send({ type: "elapsed", ms: this.elapsed() });
      if (Math.round(this.audioMs) % 10000 < 1000) db().run("UPDATE meetings SET duration_ms = ? WHERE id = ?", this.elapsed(), this.meeting.id);
    }
  }

  private toDTO(seg: NormalizedSegment, id: string, seq: number, translation: string | null): SegmentDTO {
    const map = speakerMap(this.meeting.id, this.meeting.owner_id);
    const sp: SpeakerAssignment = (seg.speakerLabel && map.get(seg.speakerLabel)) || fallbackSpeaker(seg.speakerLabel, this.locale);
    return {
      id,
      seq,
      speakerLabel: seg.speakerLabel,
      speakerKey: sp.speakerKey,
      speakerName: sp.displayName,
      isSelf: sp.isSelf,
      text: seg.text,
      lang: seg.lang,
      translation,
      startMs: this.offsetMs + seg.startMs,
      endMs: this.offsetMs + seg.endMs,
      isFinal: seg.isFinal,
    };
  }

  private onSegment(seg: NormalizedSegment) {
    const id = `sg_${this.connId}_${seg.segmentId}`;
    if (!seg.isFinal) {
      this.send({ type: "segment", segment: this.toDTO(seg, id, this.seq + 1, null) });
      return;
    }
    const seq = ++this.seq;
    const nativeTr = seg.translation ?? null;
    db().run(
      `INSERT INTO segments (id, meeting_id, seq, speaker_label, text, lang, translation, start_ms, end_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET text = excluded.text, speaker_label = excluded.speaker_label, end_ms = excluded.end_ms`,
      id,
      this.meeting.id,
      seq,
      seg.speakerLabel,
      seg.text,
      seg.lang,
      nativeTr,
      this.offsetMs + seg.startMs,
      this.offsetMs + seg.endMs,
    );
    this.send({ type: "segment", segment: this.toDTO(seg, id, seq, nativeTr) });
    // speaker identification uses stream-relative times (ring buffer is per connection)
    this.ident.addSegment(seg.speakerLabel, seg.startMs, seg.endMs);
    this.pushPhase();
    this.maybeTranslate(id, seg);
    this.recentFinalTexts.push(seg.text);
    if (this.recentFinalTexts.length > 5) this.recentFinalTexts.shift();
    this.finalsSinceCards++;
    void this.maybeCards();
  }

  private maybeTranslate(id: string, seg: NormalizedSegment) {
    const target = this.meeting.translate_to as Locale | null;
    if (!target || seg.translation || this.asrTranslates() || this.settings.translation === "none") return;
    if (!needsTranslation(seg.lang, seg.text, target)) return;
    const context = [...this.recentFinalTexts];
    // serialize so translations arrive in transcript order
    this.translateChain = this.translateChain.then(async () => {
      try {
        const tr = await translate(this.meeting.workspace_id, seg.text, target, context);
        if (tr) this.saveTranslation(id, tr);
      } catch (e) {
        this.log.warn(`[translate] ${(e as Error).message}`);
      }
    });
  }

  private saveTranslation(segmentId: string, translation: string) {
    db().run("UPDATE segments SET translation = ? WHERE id = ?", translation, segmentId);
    this.send({ type: "translation", segmentId, translation });
  }

  private async maybeCards() {
    if (!this.settings.liveCards || this.cardsBusy) return;
    // the owner's preferences are read each time, so turning suggestions off applies to a meeting in progress
    const prefs = userPrefs(db().get("SELECT prefs_json FROM users WHERE id = ?", this.meeting.owner_id));
    if (!prefs.suggestions) return;
    const llm = getLlm(this.meeting.workspace_id);
    // gap measured in meeting (audio) time, plus a wall-clock floor for real LLM calls
    const gapS = { restrained: 30, moderate: 15, proactive: 8 }[prefs.suggestionFrequency];
    const minGapMs = (llm.id === "mock" ? Math.min(gapS, 8) : gapS) * 1000;
    if (this.finalsSinceCards < 2 || this.elapsed() - this.lastCardsAt < minGapMs) return;
    if (llm.id !== "mock" && Date.now() - this.lastCardsWall < 5000) return;
    this.cardsBusy = true;
    this.finalsSinceCards = 0;
    this.lastCardsAt = this.elapsed();
    this.lastCardsWall = Date.now();
    try {
      this.meeting = db().get("SELECT * FROM meetings WHERE id = ?", this.meeting.id)!;
      const ctx = buildContext(this.meeting, this.locale);
      const shown = db().all("SELECT type, title, body FROM cards WHERE meeting_id = ? ORDER BY created_at DESC LIMIT 12", this.meeting.id).map((c) => `[${c.type}] ${c.title}: ${c.body}`);
      const cards = await generateCards(llm, ctx, shown);
      for (const c of cards) {
        if (shown.some((s) => s.includes(c.title))) continue;
        const id = newId("cd_");
        const trigger = c.triggerSegmentId && db().get("SELECT 1 FROM segments WHERE id = ?", c.triggerSegmentId) ? c.triggerSegmentId : null;
        db().run("INSERT INTO cards (id, meeting_id, type, title, body, trigger_segment_id) VALUES (?, ?, ?, ?, ?, ?)", id, this.meeting.id, c.type, c.title, c.body, trigger);
        this.send({ type: "card", card: cardDTO(db().get("SELECT * FROM cards WHERE id = ?", id)!) });
      }
    } catch (e) {
      this.log.warn(`[cards] ${(e as Error).message}`);
    } finally {
      this.cardsBusy = false;
    }
  }

  private async finishAsr() {
    await this.starting?.catch(() => {});
    const s = this.asr;
    this.asr = null;
    if (s) await s.finish().catch(() => s.close());
  }

  async stop() {
    if (this.stopped) return;
    this.stopped = true;
    await this.finishAsr();
    await this.translateChain;
    const minutes = this.audioMs / 60000;
    db().run("UPDATE meetings SET status = 'ended', ended_at = datetime('now'), duration_ms = ? WHERE id = ?", this.elapsed(), this.meeting.id);
    if (minutes > 0) recordUsage(this.meeting.workspace_id, this.a.user.id, this.meeting.id, "meeting_minutes", minutes);
    this.send({ type: "phase", phase: "ended" });
    this.send({ type: "ended", meetingId: this.meeting.id });
    live.delete(this.meeting.id);
    // the report starts writing the moment the meeting ends
    // ...after the speaker analysis, so the report already uses the refined speakers
    const prefs = userPrefs(db().get("SELECT prefs_json FROM users WHERE id = ?", this.meeting.owner_id));
    const analysis = this.audioMarked && this.settings.postMeetingAnalysis ? analyzeMeeting(this.meeting.id) : Promise.resolve();
    void analysis.then(() => {
      if (prefs.autoSummary || prefs.autoReview)
        return generateReport(this.meeting.id, this.locale, null, this.a.user.id, { summary: prefs.autoSummary, review: prefs.autoReview });
    });
    this.ws.close(1000, "ended");
  }

  private async onClose() {
    if (this.stopped) return;
    // connection lost or tab closed: keep the meeting resumable
    await this.finishAsr();
    if (this.started) {
      const minutes = this.audioMs / 60000;
      if (minutes > 0) recordUsage(this.meeting.workspace_id, this.a.user.id, this.meeting.id, "meeting_minutes", minutes);
      // replaced by a newer connection (reconnect, another tab): that one owns the meeting's state now
      if (live.get(this.meeting.id) === this) db().run("UPDATE meetings SET status = 'paused', duration_ms = ? WHERE id = ? AND status != 'ended'", this.elapsed(), this.meeting.id);
    }
    if (live.get(this.meeting.id) === this) live.delete(this.meeting.id);
  }
}

/** Meeting-scoped speaker correction. Does not train anything; applies to this meeting only. */
export function relabelSpeaker(meeting: Row, label: string, userId: string | null, name: string | null, role: string | null, contactId: string | null = null) {
  let display = name?.trim() || null;
  if (userId) {
    const u = db().get("SELECT name FROM users WHERE id = ?", userId);
    if (!u) throw new Error("Unknown user");
    display = u.name;
    contactId = null;
  } else if (contactId) {
    const c = db().get("SELECT name FROM voice_contacts WHERE id = ? AND workspace_id = ?", contactId, meeting.workspace_id);
    if (!c) throw new Error("Unknown contact");
    display = c.name;
  }
  if (!display && !role) {
    db().run("DELETE FROM speaker_map WHERE meeting_id = ? AND speaker_label = ?", meeting.id, label);
    return;
  }
  const existing = db().get("SELECT * FROM speaker_map WHERE meeting_id = ? AND speaker_label = ?", meeting.id, label);
  db().run(
    `INSERT INTO speaker_map (meeting_id, speaker_label, user_id, contact_id, display_name, role, source, score) VALUES (?, ?, ?, ?, ?, ?, 'manual', NULL)
     ON CONFLICT(meeting_id, speaker_label) DO UPDATE SET user_id = excluded.user_id, contact_id = excluded.contact_id, display_name = excluded.display_name, role = excluded.role, source = 'manual', score = NULL`,
    meeting.id,
    label,
    userId,
    contactId,
    display ?? existing?.display_name ?? label,
    role,
  );
}
