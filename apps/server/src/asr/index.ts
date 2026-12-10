import type { AsrProvider } from "./types";
import { deepgram } from "./deepgram";
import { soniox } from "./soniox";
import { speechmatics } from "./speechmatics";
import { mockAsr } from "./mock";

export const ASR_PROVIDERS: Record<string, AsrProvider> = { deepgram, soniox, speechmatics, mock: mockAsr };

export function getAsr(id: string): AsrProvider | null {
  return ASR_PROVIDERS[id] ?? null;
}
