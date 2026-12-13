# Mera

<p align="center"><img src="apps/web/public/icon-512.png" width="96" alt="Mera"></p>

**Mera**（MEeting Record Agent）是 AI 會議助理：即時逐字稿（中英混說）、聲紋辨識說話者、即時翻譯、依會議目標給即時建議，會後自動產生摘要、檢討、發言分析與待辦。所有語音與 LLM 服務都用工作區自己設定的 API 金鑰（BYOK）。

- 介面語言：繁體中文、English；主題：淺色／跟隨系統／深色
- 收音：瀏覽器分享「會議分頁音訊＋麥克風」（Google Meet、Zoom、Teams 網頁版），不會派機器人進會議；或只用麥克風（實體會議）
- 沒有設定任何金鑰時，用內建的「模擬」供應商就能完整體驗

文件：

| 檔案 | 內容 |
| --- | --- |
| [docs/SPEC.md](docs/SPEC.md) | 功能規格與完成狀態 |
| [docs/ASR_ARCHITECTURE.md](docs/ASR_ARCHITECTURE.md) | 會議即時語音辨識的做法與 Mera 架構 |
| [docs/API.md](docs/API.md) | REST／WebSocket 介面 |
| [docs/research/vendor-apis.md](docs/research/vendor-apis.md) | 各供應商 API 查證筆記 |
| [services/voiceprint/README.md](services/voiceprint/README.md) | 自架聲紋服務（ECAPA-TDNN） |

## 快速開始

需要 Node.js 22.13 以上（使用內建的 `node:sqlite`）。

```bash
npm install
MERA_DEV_LOGIN=1 npm run dev
```

打開 http://localhost:5173 。開發模式下登入頁會直接顯示 Email 驗證碼（`MERA_DEV_LOGIN=1`）；沒設定 SMTP 時，驗證碼也會印在伺服器日誌。第一個登入的人會成為以自己命名的工作區擁有者。

正式執行（同一個 port 提供 API 與前端）：

```bash
npm run build
PORT=8787 MERA_PUBLIC_URL=https://mera.example.com npm start
```

## 在本機常駐執行（systemd --user）

```bash
npm install && npm run build
cp .env.example .env && chmod 600 .env   # 設定 MERA_SECRET、PORT、AI_GATEWAY_API_KEY…
mkdir -p ~/.config/systemd/user
cp deploy/mera.service ~/.config/systemd/user/   # 依實際路徑修改 WorkingDirectory / ExecStart
systemctl --user daemon-reload && systemctl --user enable --now mera
```

狀態與日誌：`systemctl --user status mera`、`journalctl --user -u mera -f`。改了 `.env` 或程式碼後：`npm run build && systemctl --user restart mera`。

## 檢查

```bash
npm run typecheck
npm test
npm run smoke        # 需先啟動伺服器；可用 BASE=http://localhost:8787 指定
```

`smoke` 會用模擬語音跑完整流程：登入、建立聲紋、開會議（WebSocket 串流）、說話者比對、翻譯、建議卡片、會後報告、匯出、分享連結、MCP。

## 環境變數

| 變數 | 預設 | 說明 |
| --- | --- | --- |
| `PORT` / `HOST` | `8787` / `0.0.0.0` | 伺服器位址 |
| `MERA_PUBLIC_URL` | `http://localhost:5173` | 對外網址；用於 Email 連結、分享連結與 Google OAuth 回呼 |
| `MERA_SECRET` | 自動產生到 `data/.secret` | 加密 BYOK 金鑰與聲紋的主金鑰。**正式環境請自行設定並備份**，遺失後已存的金鑰與聲紋都無法解密 |
| `MERA_DATA_DIR` | `data/` | SQLite 資料庫與暫存檔位置 |
| `MERA_GOOGLE_CLIENT_ID` / `MERA_GOOGLE_CLIENT_SECRET` | 未設定 | 部署端的 Google OAuth 用戶端；設定後使用者可直接用 Google 登入並連結行事曆，見 [docs/GOOGLE_OAUTH.md](docs/GOOGLE_OAUTH.md) |
| `MERA_DEV_LOGIN` | 未設定 | 設為 `1` 時，登入 API 直接回傳驗證碼（僅限開發） |
| `SMTP_URL` / `SMTP_FROM` | 未設定 | 寄送登入驗證碼（被邀請的人用 Email 驗證碼登入後會自動加入工作區） |
| `AI_GATEWAY_API_KEY` | 未設定 | Vercel AI Gateway 金鑰；設定後新工作區預設使用 AI Gateway |
| `ANTHROPIC_API_KEY` | 未設定 | 工作區沒設定 Anthropic 金鑰時的備用金鑰 |
| `MERA_DEFAULT_MODEL` | `claude-opus-5-5` | 預設 LLM 模型 |
| `LOG_LEVEL` | `info` | 伺服器日誌等級 |

範例見 [.env.example](.env.example)。

## 設定服務供應商（BYOK）

設定 → 服務供應商：

| 類別 | 選項 |
| --- | --- |
| 語音辨識與說話者分離 | Soniox、Deepgram、Speechmatics、瀏覽器內建（Web Speech）、模擬 |
| 聲紋 | Mera Voiceprint Service（自架，見 `services/voiceprint`）、pyannoteAI（會後辨識）、模擬 |
| AI | Vercel AI Gateway（預設 `anthropic/claude-opus-5.5` 寫報告、`anthropic/claude-haiku-5.5` 跑即時建議與翻譯）、Anthropic、OpenAI 相容 API、模擬 |
| 翻譯 | 語音辨識服務原生翻譯、DeepL、AI |
| 整合 | Google（登入、行事曆、Meet 與會者） |

金鑰以 AES-256-GCM 加密存在伺服器，瀏覽器只會看到遮罩後的值。每個供應商都有「測試連線」。

### Google 行事曆與 Meet

雲端部署請在伺服器設定 `MERA_GOOGLE_CLIENT_ID` 與 `MERA_GOOGLE_CLIENT_SECRET`（步驟見 [docs/GOOGLE_OAUTH.md](docs/GOOGLE_OAUTH.md)），使用者不需要另外設定。自架且沒有設定這兩個變數時：

1. 在 Google Cloud Console 建立 OAuth 用戶端（網頁應用程式）。
2. 授權的重新導向 URI：`${MERA_PUBLIC_URL}/api/auth/google/callback`（開發時為 `http://localhost:5173/api/auth/google/callback`）。
3. 啟用 Google Calendar API 與 Google Meet REST API。
4. 把 Client ID／Secret 填到「設定 → 服務供應商 → Google」。

之後首頁會顯示即將開始的會議，會議報告可匯入 Meet 的與會者名單（限主辦人、會議結束後 30 天內）。

### MCP

設定 → 整合 → 建立 MCP 權杖，然後在 AI 工具裡加入：

- URL：`${MERA_PUBLIC_URL}/mcp`（JSON-RPC over HTTP POST）
- Header：`Authorization: Bearer <權杖>`

提供唯讀工具：`list_meetings`、`get_meeting`、`get_transcript`、`list_projects`、`search_transcripts`。

## 專案結構

```
packages/shared   前後端共用型別（REST DTO、WebSocket 訊息、報告格式、朗讀文本）
apps/server       Fastify 5 + WebSocket + node:sqlite；語音／聲紋／LLM／翻譯供應商轉接
apps/web          Vite + React 19 + Tailwind v4 + i18next
services/voiceprint  Python FastAPI + SpeechBrain ECAPA-TDNN 聲紋服務
scripts/smoke.ts  端到端測試
```

介面文字的唯一來源是 `apps/web/scripts/locales.py`，修改後執行它重新產生 `src/i18n/*.json`；`parity.test.ts` 會檢查兩種語言的鍵值一致。

## 隱私

- 不保存會議錄音；只保存逐字稿。聲紋只保存加密後的向量（embedding），註冊用的音訊用完即丟。
- 選用的 pyannote 會後辨識會把音訊暫存在 `data/tmp/`，辨識結束就刪除。
- 開始錄音前，請告知所有與會者並取得同意。
