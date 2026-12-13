# Google 登入與行事曆（部署端設定）

雲端部署時，由部署的人在伺服器設定一次 Google OAuth 用戶端。之後每個使用者只要按「使用 Google 帳號繼續」就能登入，按「連結 Google 行事曆」就能在首頁看到即將開始的會議。不需要任何人到設定頁填 Client ID。

沒有設定這兩個環境變數時（例如自架），系統會沿用舊的做法：由工作區管理員在「設定 → 服務供應商 → Google」填入自己的用戶端。

## 1. 建立 OAuth 用戶端

1. 到 Google Cloud Console，選（或建立）部署要用的專案。
2. 「API 和服務 → 程式庫」啟用：
   - Google Calendar API
   - Google Meet REST API（會後匯入 Meet 與會者用；不需要可略過）
3. 「API 和服務 → 憑證 → 建立憑證 → OAuth 用戶端 ID」，類型選「網頁應用程式」。
4. 「已授權的重新導向 URI」加入：

   ```
   ${MERA_PUBLIC_URL}/api/auth/google/callback
   ```

   例如 `https://mera.corvoai.io/api/auth/google/callback`。必須和 `MERA_PUBLIC_URL` 完全一致（含 https、沒有結尾斜線）。

5. 記下 Client ID 與 Client secret。

## 2. OAuth 同意畫面

- **使用者類型：內部（Internal）**，只開放 corvoai.io 的 Google Workspace 帳號。
  `calendar.readonly` 屬於敏感範圍（sensitive scope），設成「外部」會需要 Google 的應用程式驗證；設成內部則不用。
- 應用程式名稱：Mera。支援信箱與開發人員聯絡資訊填公司信箱。
- 範圍（Scopes）：
  - `openid`、`email`、`profile`：登入
  - `https://www.googleapis.com/auth/calendar.readonly`：讀取行事曆（使用者按「連結 Google 行事曆」時才要求）
  - `https://www.googleapis.com/auth/meetings.space.readonly`：會後讀取 Meet 與會者（同上）

## 3. 伺服器環境變數

```bash
MERA_PUBLIC_URL=https://mera.corvoai.io
MERA_GOOGLE_CLIENT_ID=xxxxxxxx.apps.googleusercontent.com
MERA_GOOGLE_CLIENT_SECRET=GOCSPX-xxxxxxxx
```

設定後重新啟動伺服器。這兩個值只存在伺服器的環境裡，不會出現在任何頁面或 API 回應中。設定之後，「設定 → 服務供應商」不再顯示 Google 欄位。

另外建議在「設定 → 服務供應商 → 允許的信箱網域」填 `corvoai.io`：用 Google 第一次登入的同事會直接以「成員」身分加入同一個工作區，不需要邀請。

## 運作方式

- **登入**：OpenID Connect 授權碼流程，帶 `state`（防 CSRF，一次性、10 分鐘內有效）、PKCE（S256）與 `nonce`。
  伺服器從 token 端點直接（經 TLS）取得 id_token，檢查發行者是 Google、對象是這個用戶端、沒過期、`nonce` 相符，且信箱已驗證。
  Google 帳號和 Email 驗證碼登入是同一個帳號（以信箱對應）。
- **行事曆**：登入時只要求基本資料。使用者按「連結 Google 行事曆」時，才再要求行事曆權限（增量授權，`include_granted_scopes`，並以目前帳號當 `login_hint`）。
  refresh token 以 `MERA_SECRET` 加密（AES-256-GCM）存在資料庫，存取權杖過期時自動更新。中斷連結時會向 Google 撤銷權杖。
- **桌面版**：桌面版用系統瀏覽器登入（配對頁 `/pair`）。在瀏覽器裡選 Google 登入，完成後會回到配對頁，按確認後桌面版就登入了。
  桌面版的「連結 Google 行事曆」同樣在瀏覽器裡完成，桌面版自己不處理任何 Google 權杖。

## 測試

`apps/server/test/integration/google.test.ts` 用 `test/support/fake-google.ts` 這個假的 Google（OAuth、token、行事曆端點都在本機），完全不會連到真的 Google。
測試用的 `MERA_GOOGLE_BASE_URL` 只給測試使用，正式環境不要設定。
