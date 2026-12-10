import type { AsrProvider, AsrSession } from "./types";

/**
 * Scripted ASR for local development and tests (no key needed).
 * Lines are released as audio time advances, so timestamps line up with the real audio
 * the browser sends — which keeps voiceprint matching and analytics meaningful.
 */
export const MOCK_SCRIPT: { speaker: string; lang: string; text: string; ms: number }[] = [
  { speaker: "1", lang: "zh", text: "大家好，謝謝今天抽空參加，我們今天主要想確認試點計畫的範圍。", ms: 5200 },
  { speaker: "2", lang: "zh", text: "沒問題。我們團隊八個人，每週大概要開三十場客戶會議。", ms: 4800 },
  { speaker: "1", lang: "zh", text: "這些會議裡，新客戶跟既有客戶的比例大概是多少？", ms: 3800 },
  { speaker: "2", lang: "en", text: "Roughly half are existing accounts, and those are where history really matters.", ms: 4600 },
  { speaker: "3", lang: "en", text: "My concern is the rollout. We can't have a bot joining client calls.", ms: 4200 },
  { speaker: "1", lang: "en", text: "Nothing joins the call. It only listens to the tab audio you choose to share.", ms: 4400 },
  { speaker: "3", lang: "zh", text: "那就好，這樣法務那邊應該比較容易過。", ms: 3400 },
  { speaker: "2", lang: "zh", text: "如果會議一結束就能拿到摘要，每週可以省下好幾個小時。", ms: 4200 },
  { speaker: "1", lang: "zh", text: "那我們先從兩週的小規模試點開始，下週一前我把時程和預算寄給大家，好嗎？", ms: 5200 },
  { speaker: "2", lang: "en", text: "Sounds good. Let's decide what the pilot must show before a full rollout.", ms: 4200 },
];

export const mockAsr: AsrProvider = {
  id: "mock",
  async start(opts) {
    let audioMs = 0;
    let idx = 0;
    let lineStart = 300;
    let interimSent = false;
    let closed = false;
    const advance = () => {
      while (idx < MOCK_SCRIPT.length) {
        const line = MOCK_SCRIPT[idx];
        const end = lineStart + line.ms;
        const id = `mock-${idx}`;
        if (!interimSent && audioMs >= lineStart + line.ms / 2) {
          const half = line.text.slice(0, Math.ceil(line.text.length / 2));
          opts.onSegment({ segmentId: id, text: half, isFinal: false, speakerLabel: line.speaker, startMs: lineStart, endMs: lineStart + line.ms / 2, lang: line.lang });
          interimSent = true;
        }
        if (audioMs < end) return;
        opts.onSegment({ segmentId: id, text: line.text, isFinal: true, speakerLabel: line.speaker, startMs: lineStart, endMs: end, lang: line.lang });
        idx++;
        lineStart = end + 400;
        interimSent = false;
      }
    };
    const session: AsrSession = {
      provider: "mock",
      sendAudio(chunk) {
        if (closed) return;
        audioMs += (chunk.length / 2 / 16000) * 1000;
        advance();
      },
      async finish() {
        closed = true;
      },
      close() {
        closed = true;
      },
    };
    return session;
  },
  async test() {
    return "OK · mock provider (scripted transcript)";
  },
};
