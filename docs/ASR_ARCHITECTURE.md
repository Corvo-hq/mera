# 會議即時語音辨識：業界做法與 Mera 的架構

## 1. 一般最佳做法

會議即時轉錄通常拆成四層，每層各自挑最好的方案：

1. **收音**：不派機器人進會議，而是直接抓「會議分頁的音訊＋自己的麥克風」混成單聲道。Google Meet／Zoom／Teams 網頁版都適用，對方看不到機器人，也不需要會議平台的 API 權限。實體會議則只用麥克風。
2. **串流 ASR（雲端）**：把 16 kHz PCM16 以 20–100 ms 為單位透過 WebSocket 送到串流語音辨識服務，取得：
   - 暫定結果（interim / non-final，約 100–300 ms 延遲，用來即時顯示）
   - 確定結果（final，會覆蓋暫定結果）
   - 每個字的時間戳記與**說話者分離標籤**（diarization：講者 1、講者 2…，只知道「不同人」，不知道是誰）
   - 中英混說（code-switching）、自訂詞彙、端點偵測（一句話說完）
   - 有些服務直接附帶翻譯（Soniox）
3. **說話者辨識（聲紋）**：diarization 標籤只是匿名代號。要變成人名，需要事先註冊聲紋（朗讀 20–60 秒），會議中把每個匿名標籤累積到的語音切出來算 embedding，跟已註冊的聲紋做 cosine 相似度比對。業界常見模型：ECAPA-TDNN（SpeechBrain）、WeSpeaker ResNet、pyannote 的商用 voiceprint API。
4. **LLM 層**：在確定結果上做翻譯、即時建議、會後摘要與檢討。即時部分要限速（每 N 秒、至少 M 句新內容才觸發一次），並使用低延遲的設定；會後部分用高品質設定。

關鍵取捨：

- **延遲 vs 準確度**：暫定結果先顯示、確定結果再覆蓋；翻譯和卡片只用確定結果。
- **中文輸出要繁體**：有些服務的多語模式只輸出簡體（見下表），要選有繁體輸出的服務，或在後面再轉換。
- **聲紋在伺服器端比對**：瀏覽器只送音訊，聲紋向量加密存在伺服器，不回傳到前端；不保存原始錄音。
- **BYOK**：金鑰存在伺服器（加密），瀏覽器永遠只看到遮罩後的值。

## 2. 服務比較（2026-12 查證，詳見 `research/vendor-apis.md`）

| 服務 | 中英混說 | 繁體輸出 | 說話者分離 | 原生翻譯 | 備註 |
| --- | --- | --- | --- | --- | --- |
| **Soniox** `stt-rt-v6` | ✅ language hints `zh`,`en` | ⚠️ 文件只列 `zh`，未確認能否指定繁體，請實測 | ✅ | ✅ 單向／雙向 | 延遲低、原生翻譯；`<end>` token 標示一句結束 |
| **Deepgram** `nova-3` | `language=multi` 可中英混說 | ⚠️ multi 模式輸出簡體；`zh-TW` 為單語 | ✅ `diarize_model=latest` | ❌ | 需定期送 KeepAlive，結束送 CloseStream |
| **Speechmatics** | ✅ `cmn_en` 雙語包 | ✅ `output_locale=cmn-Hant` | ✅ | 有 API（Mera 目前改用 DeepL／LLM） | 結束送 EndOfStream（帶 last_seq_no） |
| 瀏覽器 Web Speech | 單一語言 | 依瀏覽器 | ❌ | ❌ | 免金鑰，僅 Chrome，無法分辨說話者 |
| 模擬（mock） | — | — | ✅ | — | 開發與測試用，播放預設腳本 |

聲紋：

| 服務 | 用法 | 備註 |
| --- | --- | --- |
| **Mera Voiceprint Service**（`services/voiceprint`） | 自架，SpeechBrain ECAPA-TDNN，192 維 | 即時比對用；音訊只在記憶體處理 |
| **pyannoteAI** | 建立 voiceprint（最多 30 秒）＋ identify | 非即時；Mera 用在「會後重新辨識」選項 |
| 模擬 | 頻譜特徵描述子 | 只適合開發，不是真的說話者模型 |

翻譯：Soniox 原生翻譯（最即時）＞ DeepL（`ZH-HANT`／`EN-US`）＞ LLM 翻譯。

## 3. Mera 的資料流

```
瀏覽器
  getDisplayMedia(分頁音訊) + getUserMedia(麥克風)
  → AudioWorklet 混音、降取樣到 16 kHz PCM16
  → WebSocket /ws/meetings/:id（二進位音訊幀＋JSON 控制訊息）
伺服器（LiveMeeting）
  ├─ 上游 ASR WebSocket（BYOK 金鑰）→ NormalizedSegment（interim/final、標籤、時間、語言）
  ├─ AudioRing（最近 180 秒音訊）
  ├─ SpeakerIdentifier：每個標籤累積 ≥ 4 秒有效語音 → embedding → 與已註冊聲紋比對
  │     門檻 0.5、與第二名差距 ≥ 0.05、一人只能對應一個標籤；
  │     每多 10 秒重新確認一次（最多 6 次）；手動改名永遠優先
  ├─ 翻譯（ASR 原生 / DeepL / LLM），只翻確定結果
  └─ 即時建議卡片（LLM，限速：依會議音訊時間 15 秒＋至少 2 句新內容）
  → segment / translation / speakers / card / phase 訊息推回瀏覽器
結束會議
  → 會後摘要＋檢討（同時跑、有版本）→ 待辦 → 自動命名
  → （選用）pyannote 會後重新辨識
```

校準期（phase = calibrating）：直到所有加入的與會者都被比對到，或累積超過 45 秒且每個標籤都檢查過，才進入 live。

## 4. 建議設定

- 中英混說、一定要繁體輸出：**Speechmatics**（`cmn_en`＋`cmn-Hant`）＋**Mera Voiceprint Service**＋**Anthropic**。
- 最低延遲、要原生即時翻譯：**Soniox**＋**Mera Voiceprint Service**＋**Anthropic**（先用自己的會議實測中文輸出是不是繁體）。
- 已有 Deepgram 合約：Deepgram（英文或純中文會議）＋DeepL 翻譯。
- 純體驗：Web Speech（免金鑰）或模擬模式。

## 5. Vercel AI Gateway（2026-12-10 查證）

- **LLM**：走 Gateway 的 Anthropic 相容 Messages API（`baseURL https://ai-gateway.vercel.sh`，模型 `provider/model`），結構化輸出與 effort 都支援。Mera 預設 `anthropic/claude-opus-5.5`（摘要、檢討、專案彙整）與 `anthropic/claude-haiku-5.5`（即時建議卡、逐句翻譯）。
- **語音轉文字**：Gateway 有串流 STT 模型（`elevenlabs/scribe-v2-realtime`、`microsoft/mai-transcribe-2-streaming`、`openai/gpt-live-transcribe`、`google/gemini-3.5-transcribe-live`、`spacexai/grok-stt`），但官方文件只透過 AI SDK 的 `experimental_streamTranscribe` 使用，原始 WebSocket 協定沒公開，串流模式是否回傳說話者分離也沒寫明。批次轉錄（`/v4/ai/transcription-model`）有 ElevenLabs 的說話者標籤，但不是即時。所以即時逐字稿目前仍建議 Soniox／Speechmatics／Deepgram；Gateway STT 列為下一步評估項目。
- **Embedding**：有文字 embedding，但沒有聲紋（speaker embedding）模型，聲紋仍用自架服務或 pyannote。

## 6. 用自己的 Claude Code／Codex 訂閱（2026-12-14）

設定 → 服務供應商 → AI 模型可以選「Claude Code（你的訂閱）」或「Codex（你的訂閱）」。伺服器在自己的電腦上執行那台電腦已登入的 CLI，用量算在你的訂閱，不需要 API 金鑰；**只適用伺服器跑在你自己電腦的情況**。伺服器不讀它們的登入資料，只執行指令（`apps/server/src/llm/cli.ts`）：

- Claude Code：`claude -p --output-format json --tools "" --no-session-persistence --setting-sources "" --strict-mcp-config --system-prompt …`，提示從 stdin 送入。
- Codex：`codex exec --ignore-user-config --ignore-rules --sandbox read-only --ephemeral -o 回覆檔 -`。略過使用者的 config.toml（裡面的 hooks、MCP 和預設模型是給寫程式用的，預設模型用 ChatGPT 登入時不一定能用）。
- 兩者都在一個空的暫存資料夾執行，用完就刪；同一種最多同時跑 2 個；即時路徑 90 秒、報告 600 秒逾時（可設定）。結構化輸出用提示附上 JSON Schema 再驗證，不合格會重問一次。
- 「測試連線」只跑 `--version` 和登入狀態檢查（`claude auth status`／`codex login status`），不花用量，也不會顯示帳號資料。
- 測試用假的 CLI 腳本（`test/unit/llm-cli.test.ts`），不會碰到真的訂閱。
