import type { AsrProvider } from "./types";
import { deepgram } from "./deepgram";
import { soniox } from "./soniox";
import { speechmatics } from "./speechmatics";
import { mockAsr } from "./mock";
import { localAsr } from "./local";

export const ASR_PROVIDERS: Record<string, AsrProvider> = { local: localAsr, deepgram, soniox, speechmatics, mock: mockAsr };

export function getAsr(id: string): AsrProvider | null {
  return ASR_PROVIDERS[id] ?? null;
}
