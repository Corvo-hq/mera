import type { SegmentDTO, SpeakerAssignment } from "@mera/shared";

export interface PipLine {
  id: string;
  /** stable key for the speaker's colour */
  key: string;
  name: string;
  /** nobody has been matched to this voice yet */
  unknown: boolean;
  isSelf: boolean;
  text: string;
  final: boolean;
}

export interface PipView {
  lines: PipLine[];
  /** who is talking in the newest line, or null before anyone has */
  speaking: PipLine | null;
}

/**
 * What the floating live panel shows: the last few lines with who said them. A voice nobody has been
 * matched to yet (no voiceprint match, no manual name) is shown as "Unknown N" rather than the
 * vendor's "Speaker N", numbered in the order the other voices first spoke, so the panel never
 * claims to know a name it doesn't.
 */
export function pipView(segments: SegmentDTO[], speakers: SpeakerAssignment[], unknownName: (n: number) => string, max = 6): PipView {
  const byLabel = new Map(speakers.map((s) => [s.speakerLabel, s]));
  const order = new Map<string, number>();
  const line = (s: SegmentDTO): PipLine => {
    const a = s.speakerLabel ? byLabel.get(s.speakerLabel) : undefined;
    const self = a?.isSelf ?? s.isSelf;
    const label = s.speakerLabel ?? "?";
    // every other voice gets its number when it first speaks, named or not, so naming one voice
    // mid-meeting never renumbers the unknown ones still on screen
    if (!self && !order.has(label)) order.set(label, order.size + 1);
    const known = a ? self || a.userId != null || a.contactId != null || a.source === "manual" || a.source === "voiceprint" : self;
    if (known) return { id: s.id, key: a?.speakerKey ?? s.speakerKey, name: a?.displayName ?? s.speakerName, unknown: false, isSelf: self, text: s.text, final: s.isFinal };
    return { id: s.id, key: `spk:${label}`, name: unknownName(order.get(label)!), unknown: true, isSelf: false, text: s.text, final: s.isFinal };
  };
  // number unknown voices over the whole meeting so "Unknown 2" stays the same person as lines scroll off
  const all = [...segments].sort((a, b) => a.startMs - b.startMs || a.seq - b.seq).filter((s) => s.text.trim()).map(line);
  const lines = all.slice(-max);
  return { lines, speaking: lines[lines.length - 1] ?? null };
}

/** Document Picture-in-Picture (Chromium 116+): an always-on-top window the page renders into. */
export interface DocumentPip {
  requestWindow(opts?: { width?: number; height?: number; disallowReturnToOpener?: boolean; preferInitialWindowPlacement?: boolean }): Promise<Window>;
  window: Window | null;
}
export function documentPip(): DocumentPip | null {
  return (globalThis as unknown as { documentPictureInPicture?: DocumentPip }).documentPictureInPicture ?? null;
}
