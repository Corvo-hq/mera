import type { NormalizedSegment } from "@ravenote/shared";

export interface AsrStartOptions {
  config: Record<string, string>;
  /** "auto" means mixed zh/en with language identification */
  language: "auto" | "zh-TW" | "en";
  /** custom vocabulary / key terms */
  vocabulary: string[];
  /** ASR-native translation target (only Soniox supports it) */
  translateTo: "zh-TW" | "en" | null;
  onSegment: (seg: NormalizedSegment) => void;
  /** ASR-native translation for an already-emitted final segment */
  onTranslation?: (u: { segmentId: string; translation: string }) => void;
  onError: (err: Error) => void;
  onClose?: () => void;
}

export interface AsrSession {
  readonly provider: string;
  /** PCM16LE 16 kHz mono */
  sendAudio(chunk: Buffer): void;
  /** flush pending audio and wait for final results (bounded) */
  finish(): Promise<void>;
  close(): void;
}

export interface AsrProvider {
  id: string;
  start(opts: AsrStartOptions): Promise<AsrSession>;
  /** cheap credential check */
  test(config: Record<string, string>): Promise<string>;
}

export interface AsrToken {
  text: string;
  startMs: number;
  endMs: number;
  speaker: string | null;
  lang: string | null;
  /** punctuation attaches to the previous word without a space */
  punct?: boolean;
}
