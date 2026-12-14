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
apps/site         官網（靜態 HTML + TypeScript，繁中／英文、深淺色、依系統顯示下載）
apps/desktop      桌面版（Rust + GPUI）
services/voiceprint  Python FastAPI + SpeechBrain ECAPA-TDNN 聲紋服務
scripts/smoke.ts  端到端測試
```

介面文字的唯一來源是 `apps/web/scripts/locales.py`，修改後執行它重新產生 `src/i18n/*.json`；`parity.test.ts` 會檢查兩種語言的鍵值一致。

## 官網（apps/site）

```bash
npm run dev --workspace @mera/site      # http://localhost:5180
npm run build --workspace @mera/site    # 產出 apps/site/dist，任何靜態主機都能放
```

下載按鈕依訪客的系統（`navigator.userAgentData`，沒有就看 user agent）先顯示 macOS、Windows 或 Linux，其他系統放在下面一行；手機、平板和 ChromeOS 會三個並列。連結預設指向公開的安裝檔 repo：`https://github.com/Corvo-hq/mera-releases/releases/latest/download/<檔名>`（這個 repo 是私人的，訪客下載不到這裡的 Release）；檔案放在別處時，建置時設 `VITE_DOWNLOAD_BASE=https://…/`。偵測規則和檔名在 `src/platform.ts`，測試在 `src/platform.test.ts`。

目前的樣式和截圖是暫時的，定稿的設計會換掉 `src/style.css` 和 `public/shots/`。

## 桌面版發佈（GitHub Actions）

| Workflow | 什麼時候跑 | 做什麼 |
| --- | --- | --- |
| `.github/workflows/ci.yml` | 每次 push 到 main、每個 PR | `npm ci`、typecheck、`npm test`、建置官網；`cargo test --workspace` |
| `.github/workflows/desktop-release.yml` | push 到 main 且改到 `apps/desktop/**`、`crates/**`、`Cargo.toml`、`Cargo.lock`；push `v*` tag；手動 | 先跑上面的 CI，全過才建置三個平台、上傳 GitHub Release 並設為 latest |

- 版本：`Cargo.toml` 的 major.minor 加上這個 workflow 的執行次數（0.1.0 → 0.1.37 這樣），不需要把版本號 commit 回 main；push `v1.2.3` tag 時就用 1.2.3。
- 發佈兩個地方：這個 repo 的 Release（私人，留存用），以及公開的 [Corvo-hq/mera-releases](https://github.com/Corvo-hq/mera-releases)（只放安裝檔、README 和使用條款，官網的下載連結指向這裡）。
- 發佈到公開 repo 需要 secret `RELEASES_TOKEN`。沒設定時 workflow 不會失敗，但會留下警告，公開 repo 和官網就停在上一版。設定方式：
  1. 到 GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token。
  2. Resource owner 選 Corvo-hq；Repository access 選 Only select repositories → `mera-releases`；Permissions → Repository permissions → Contents 選 Read and write，其他都不要。到期日自己決定，到期前要換新的。
  3. 如果組織要求核准 fine-grained token，到 Corvo-hq → Settings → Personal access tokens → Pending requests 核准。
  4. 在 repo 目錄執行 `gh secret set RELEASES_TOKEN -R Corvo-hq/mera`，貼上 token（不會顯示在畫面上）。
- 同時只跑一組，新的 push 會取消舊的。Release 先存成草稿，三個檔案和 `SHA256SUMS.txt` 都上傳完才公開，所以取消時不會留下壞掉的 latest。
- 檔名固定，官網直接連：

| 系統 | 檔案 | 安裝 |
| --- | --- | --- |
| macOS（Apple 晶片和 Intel） | `mera-desktop-macos-universal.zip` | 解壓縮後把 Mera.app 拖到「應用程式」 |
| Windows 10 以上（64 位元） | `mera-desktop-windows-x86_64.zip` | 解壓縮後執行 Mera.exe |
| Linux x86_64 | `mera-desktop-linux-x86_64.tar.gz` | 解壓縮後執行 `mera/install.sh` |

### 之後要補的 secrets

沒有這些也能建置和發佈，只是使用者第一次打開時系統會警告。

| Secret | 用途 |
| --- | --- |
| `MACOS_CERTIFICATE` | Developer ID Application 憑證（.p12）的 base64 |
| `MACOS_CERTIFICATE_PASSWORD` | 這個 .p12 的密碼 |
| `MACOS_SIGN_IDENTITY` | 例如 `Developer ID Application: Corvo (TEAMID)` |
| `APPLE_ID`、`APPLE_APP_PASSWORD`、`APPLE_TEAM_ID` | 公證（notarytool）用的 Apple ID、App 專用密碼和 Team ID |

沒有簽章時，macOS 要在 Mera.app 上按右鍵 →「打開」才能開；Windows 的 SmartScreen 要按「其他資訊」→「仍要執行」。Windows 的程式碼簽章（Authenticode）還沒有接上。

`apps/desktop/release/` 放打包腳本：`package-linux.sh`、`package-macos.sh`、`Info.plist`（含麥克風權限說明）和 `entitlements.plist`。

## 隱私

- 不保存會議錄音；只保存逐字稿。聲紋只保存加密後的向量（embedding），註冊用的音訊用完即丟。
- 選用的 pyannote 會後辨識會把音訊暫存在 `data/tmp/`，辨識結束就刪除。
- 開始錄音前，請告知所有與會者並取得同意。
