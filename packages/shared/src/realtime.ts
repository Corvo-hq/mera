// Realtime meeting protocol over WebSocket: /ws/meetings/:id
//
// Browser -> server:
//   * binary frames: PCM16 little-endian, 16 kHz, mono (already mixed tab+mic in the AudioWorklet)
//   * JSON text frames: ClientMessage
// Server -> browser: JSON text frames: ServerMessage

export const AUDIO_SAMPLE_RATE = 16000;

/** A transcript segment after provider normalization (vendor-agnostic). */
export interface NormalizedSegment {
  /** stable id within a meeting; interim updates reuse it until final */
  segmentId: string;
  text: string;
  isFinal: boolean;
  /** raw diarization label from the ASR vendor, e.g. "S1", "0", "speaker_2"; null if none */
  speakerLabel: string | null;
  /** ms from the start of the audio stream */
  startMs: number;
  endMs: number;
  /** BCP-47-ish language code if detected ("zh", "en", "zh-TW") */
  lang: string | null;
  /** ASR-native translation, if the vendor provides it (Soniox) */
  translation?: string | null;
}

export type SpeakerSource = "voiceprint" | "manual" | "pyannote" | "self-default" | "ai-guess" | "none";

export interface SpeakerAssignment {
  /** vendor label (meeting-scoped) */
  speakerLabel: string;
  /** stable display key, e.g. "user:abc" or "spk:S2" */
  speakerKey: string;
  displayName: string;
  userId: string | null;
  /** a saved contact from the voiceprint library (not a Mera user) */
  contactId?: string | null;
  isSelf: boolean;
  role: string | null;
  source: SpeakerSource;
  score: number | null;
}

export interface SegmentDTO {
  id: string;
  seq: number;
  speakerLabel: string | null;
  speakerKey: string;
  speakerName: string;
  isSelf: boolean;
  text: string;
  lang: string | null;
  translation: string | null;
  startMs: number;
  endMs: number;
  isFinal: boolean;
}

export interface CardDTO {
  id: string;
  type: import("./index").CardType;
  title: string;
  body: string;
  triggerSegmentId: string | null;
  createdAt: string;
}

export type ClientMessage =
  | { type: "start"; sampleRate?: number }
  | { type: "pause" }
  | { type: "resume" }
  | { type: "stop" }
  | { type: "relabel"; speakerLabel: string; userId?: string | null; name?: string | null; role?: string | null }
  /** Browser-side ASR (Web Speech API fallback): the browser sends recognized text instead of audio. */
  | { type: "text"; segment: NormalizedSegment }
  | { type: "ping" };

export type LivePhase = "connecting" | "calibrating" | "live" | "paused" | "ended";

export type ServerMessage =
  | { type: "ready"; asr: string; voiceprint: string; liveVoiceMatching: boolean; resumedFromMs: number }
  | { type: "phase"; phase: LivePhase }
  | { type: "segment"; segment: SegmentDTO }
  | { type: "translation"; segmentId: string; translation: string }
  | { type: "speakers"; speakers: SpeakerAssignment[] }
  | { type: "card"; card: CardDTO }
  | { type: "elapsed"; ms: number }
  | { type: "error"; message: string; fatal?: boolean }
  | { type: "ended"; meetingId: string }
  | { type: "pong" };
