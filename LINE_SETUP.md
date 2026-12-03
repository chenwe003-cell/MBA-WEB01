# LINE Messaging API 申請與 Webhook 串接教學

本文件帶你從零建立一個 LINE 官方帳號（Messaging API Channel），把 **MBA-Web01** 的找書機器人接上 LINE，並用本機模擬器完成驗證。

- 執行環境：Node.js **v26+**（本專案零外部 npm 套件）
- 對外端點：`POST https://<你的網域>/webhook/line`
- 相關環境變數：`LINE_CHANNEL_SECRET`、`LINE_CHANNEL_ACCESS_TOKEN`、`LINE_DRY_RUN`、`ALLOW_UNSIGNED_WEBHOOK`、`PORT`

---

## 目錄

1. [建立 Provider 與 Messaging API Channel](#1-建立-provider-與-messaging-api-channel)
2. [取得 Channel Secret 與 Channel Access Token](#2-取得-channel-secret-與-channel-access-token)
3. [設定 .env](#3-設定-env)
4. [啟動伺服器並確認健康狀態](#4-啟動伺服器並確認健康狀態)
5. [建立 HTTPS 通道（cloudflared / ngrok）](#5-建立-https-通道cloudflared--ngrok)
6. [設定 Webhook URL 並按 Verify](#6-設定-webhook-url-並按-verify)
7. [關閉官方帳號的自動回應訊息](#7-關閉官方帳號的自動回應訊息)
8. [加入好友並實機測試](#8-加入好友並實機測試)
9. [使用本機模擬器（免 LINE 帳號）](#9-使用本機模擬器免-line-帳號)
10. [疑難排解](#10-疑難排解)
11. [AI 智能客服設定（選用）](#11-ai-智能客服設定選用)
12. [資安注意事項](#12-資安注意事項)

---

## 1. 建立 Provider 與 Messaging API Channel

1. 前往 [LINE Developers Console](https://developers.line.biz/console/)，用你的 LINE 帳號登入。
2. 首次使用需建立 **Provider**（提供者），名稱可填公司或專案名稱，例如 `知識達 MBA-Web01`。
3. 進入該 Provider → 點 **Create a new channel** → 選擇 **Messaging API**。
4. 填寫欄位：

   | 欄位 | 建議值 / 說明 |
   | :--- | :--- |
   | Channel type | Messaging API |
   | Channel name | 知識達找書小幫手（會顯示在聊天室） |
   | Channel description | 依老師姓名查詢知識達出版書籍 |
   | Category | 教育 / Education（依實際狀況） |
   | Subcategory | 可留空 |
   | Email address | 你的聯絡信箱 |
   | Privacy policy URL / Terms of use URL | 可留空（正式上線建議補上） |

5. 勾選同意條款 → **Create**。

> 建立完成後會同時產生一個 LINE 官方帳號（LINE Official Account）。之後可在 [LINE Official Account Manager](https://manager.line.biz/) 管理圖文選單、自動回應等設定。

---

## 2. 取得 Channel Secret 與 Channel Access Token

### 2.1 Channel Secret

1. 進入剛建立的 Channel → 上方分頁 **Basic settings**。
2. 找到 **Channel secret**，點 **Show** 後複製。
3. 這個值用於驗證 LINE 送到 `/webhook/line` 的 `x-line-signature`（HMAC-SHA256 + Base64），**不可外流**。

### 2.2 Channel Access Token（長效型）

1. 切到 **Messaging API** 分頁。
2. 捲到 **Channel access token (long-lived)** 區塊 → 點 **Issue**。
3. 複製產生的 token（通常是一長串字元）。
4. 此 token 用於呼叫 `POST https://api.line.me/v2/bot/message/reply` 回覆訊息，**視同密碼**。

> 若 token 外流，請回到同一頁點 **Reissue** 重新簽發，並同步更新 `.env` 後重啟伺服器。

---

## 3. 設定 .env

在專案根目錄複製範本並填入上一步取得的兩個值：

```bash
cp .env.example .env
```

編輯 `.env`：

```dotenv
LINE_CHANNEL_SECRET=你的_channel_secret
LINE_CHANNEL_ACCESS_TOKEN=你的_long_lived_channel_access_token
LINE_DRY_RUN=false
ALLOW_UNSIGNED_WEBHOOK=false
PORT=3000

# --- AI 智能客服（選填，見第 11 節） ---
LLM_PROVIDER=gemini
LLM_API_KEY=
LLM_MODEL=gemini-2.5-flash
LLM_BASE_URL=
```

重點說明：

| 變數 | 用途 | 建議 |
| :--- | :--- | :--- |
| `LINE_CHANNEL_SECRET` | 驗證 Webhook 簽章；未設定時 `/webhook/line` 會回 `503` | 必填 |
| `LINE_CHANNEL_ACCESS_TOKEN` | 呼叫 Reply API；未設定時系統自動進入 dry-run（只記錄不回傳） | 必填 |
| `LINE_DRY_RUN` | `true` 時不發外部請求，僅在回應 JSON 記錄 `mode: "dry-run"` | 本機開發可 `true` |
| `ALLOW_UNSIGNED_WEBHOOK` | `true` 時允許無簽章的 Webhook（僅供本機除錯） | 正式環境務必 `false` |
| `PORT` | 伺服器監聽埠號 | 預設 `3000` |
| `LLM_PROVIDER` | AI 客服供應商：`gemini` 或 `openai`（OpenAI 相容端點） | 預設 `gemini` |
| `LLM_API_KEY` | LLM API Key；亦相容 `GEMINI_API_KEY`；留空則自動降級為關鍵字快速通道 | 選填 |
| `LLM_MODEL` | LLM 模型名稱 | 預設 `gemini-2.5-flash` |
| `LLM_BASE_URL` | 僅 OpenAI 相容端點需要自訂 Base URL | 選填 |

注意事項：

- `server.mjs` 只在 **直接執行** `node server.mjs` 時載入 `.env`，且**不會覆蓋**已存在的系統環境變數。
- `.env` 含機密資訊，**不要提交到版本控制**（建議列入 `.gitignore`）。
- 修改 `.env` 後必須**重啟伺服器**才會生效。

---

## 4. 啟動伺服器並確認健康狀態

```bash
npm start
# 或
node server.mjs
```

看到 `MBA-Web01 server listening on http://localhost:3000` 即啟動成功。

開另一個終端機確認設定是否被正確讀取：

```bash
curl -s http://localhost:3000/api/health
```

預期回應（重點欄位）：

```json
{
  "ok": true,
  "bookCount": 28,
  "teacherCount": 21,
  "lineConfigured": { "hasSecret": true, "hasAccessToken": true },
  "dryRun": false
}
```

- `hasSecret` / `hasAccessToken` 必須為 `true`，否則代表 `.env` 沒被讀到（檢查檔名是否為 `.env`、是否放在專案根目錄）。
- `dryRun: true` 表示目前不會真的回覆 LINE 訊息（`LINE_DRY_RUN=true` 或未設定 access token）。

順手驗證查詢 API：

```bash
curl -s "http://localhost:3000/api/books?q=高維奇"
```

---

## 5. 建立 HTTPS 通道（cloudflared / ngrok）

LINE 的 Webhook URL **必須是公開的 HTTPS 網址且憑證有效**，`http://localhost` 無法通過 Verify。以下兩種工具擇一即可。

### 5.1 使用 cloudflared（免註冊，最快）

安裝：

```bash
# macOS
brew install cloudflared

# Windows（winget）
winget install --id Cloudflare.cloudflared

# Linux（Debian/Ubuntu，使用 Cloudflare 官方套件庫）
curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg | sudo tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null
echo "deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main" | sudo tee /etc/apt/sources.list.d/cloudflared.list
sudo apt-get update && sudo apt-get install -y cloudflared
```

啟動臨時通道：

```bash
cloudflared tunnel --url http://localhost:3000
```

終端機會印出類似：

```
Your quick Tunnel has been created! Visit it at:
https://random-words-1234.trycloudflare.com
```

這個 `https://xxxx.trycloudflare.com` 就是你的對外網域。

> 免費快速通道的網域**每次重啟都會改變**，變更後必須回 LINE Console 重新設定 Webhook URL 並重新 Verify。

### 5.2 使用 ngrok

安裝後啟動：

```bash
ngrok http 3000
```

畫面中的 `Forwarding  https://abcd-123-45-67-89.ngrok-free.app -> http://localhost:3000` 即為對外網域。

> 免費方案同樣每次重啟可能變更網域；若需固定網域可申請 ngrok 保留網域（付費）或使用 cloudflared 具名通道。

### 5.3 確認通道可用

```bash
curl -s https://<你的網域>/api/health
```

能取得與本機相同的 JSON，代表通道打通。

---

## 6. 設定 Webhook URL 並按 Verify

1. 回到 [LINE Developers Console](https://developers.line.biz/console/) → 你的 Channel → **Messaging API** 分頁。
2. 找到 **Webhook settings**：
   - **Webhook URL** 填入：`https://<你的網域>/webhook/line`
   - 點 **Update** 儲存。
3. 點 **Verify**。
   - 成功：顯示 `Success`。
   - 失敗：顯示 `A request to the webhook URL failed.` 等訊息，請看 [第 10 節](#10-疑難排解)。
4. 確認 **Use webhook** 已開啟（ON）。

Verify 背後的機制：LINE 會送出一筆 `events: []` 的空事件請求，伺服器必須回 `200`。本專案對空事件回傳：

```json
{ "ok": true, "handled": 0, "replies": [] }
```

若你的環境設定了 `LINE_CHANNEL_SECRET`，Verify 請求同樣會帶正確簽章；若簽章驗證失敗會得到 `401`，Verify 就會失敗。

---

## 7. 關閉官方帳號的自動回應訊息

LINE 官方帳號預設會用「自動回應訊息」回覆使用者，這會讓使用者同時收到罐頭訊息與機器人回覆。請關閉它，讓所有訊息都交給 Webhook 處理。

1. 前往 [LINE Official Account Manager](https://manager.line.biz/) 並登入（選擇同一個官方帳號）。
2. 左側選單 → **設定** → **回應設定**（Response settings）。
3. 調整如下：

   | 項目 | 設定值 | 原因 |
   | :--- | :--- | :--- |
   | 回應模式（Response mode） | **Bot**（聊天機器人） | 由 API 回覆 |
   | Webhook | **開啟（ON）** | 事件才會送到你的伺服器 |
   | 自動回應訊息（Auto-response messages） | **關閉（OFF）** | 避免與 Flex 卡片重複回覆 |
   | 加入好友的歡迎訊息（Greeting message） | **關閉（OFF）** | 歡迎訊息改由本專案 `follow` 事件回覆 |

4. 若曾建立「圖文選單」或關鍵字自動回應，也請一併停用，避免搶先回覆。

> 提醒：LINE Developers Console 的 **Use webhook** 與 LINE Official Account Manager 的 **Webhook** 是兩個相關開關，兩邊都要開啟。

---

## 8. 加入好友並實機測試

1. 在 LINE Developers Console → **Messaging API** 分頁找到 **QR code**，用手機 LINE 掃描加入好友。
   - 或用 Basic settings 的 **Bot basic ID**（`@xxx`）在 LINE 搜尋加入。
2. 加入後應立即收到本專案的歡迎訊息（`follow` 事件），並附帶熱門老師的 Quick Reply。
3. 依序測試：

   | 輸入 | 預期結果 |
   | :--- | :--- |
   | `高維奇` | 摘要文字 + 4 本書的 Flex 輪播卡片 |
   | `時旭` | 3 本書卡片 |
   | `童律師` | 2 本書卡片 |
   | `松阪 微晟` 或 `松阪` | 1 本書卡片 |
   | `高普考` | 18 本考試類別書籍（最多顯示 10 張卡片） |
   | `老師列表` / `老師` / `help` / `?` | 21 位師資名單與著作數 |
   | `查無測試` | 友善提示 + 熱門老師 Quick Reply |
   | 點擊卡片「前往購課館」 | 開啟知識達購書頁 |
   | 點擊卡片「同師資著作」 | 回傳同一位老師的著作 |

4. 伺服器端可觀察 `POST /webhook/line` 的回應 JSON（`handled`、`replies[].mode`、`delivered`、`status`）確認是否成功送出。

---

## 9. 使用本機模擬器（免 LINE 帳號）

不需要 Channel、不需要 HTTPS，也能完整驗證 Flex 卡片與 Quick Reply 的渲染結果。

1. 啟動伺服器：`npm start`
2. 瀏覽器開啟：<http://localhost:3000/line-simulator.html>
3. 左欄是 LINE 聊天室模擬器：
   - 輸入框輸入老師姓名或關鍵字 → 送出，會呼叫 `POST /api/line/simulate` 並渲染回覆。
   - Flex Carousel 以橫向捲動卡片呈現，Quick Reply 以膠囊按鈕呈現，點擊即送出該文字。
4. 右欄是開發輔助面板：
   - **Webhook 連線健檢**：讀取 `GET /api/health`，顯示書籍數、老師數、Secret/Token 是否設定、是否 dry-run。
   - **一鍵測試**：`歡迎訊息`（模擬 follow）、`老師列表`、`高維奇`、`時旭`、`童律師`、`松阪 微晟`、`高普考`、`查無測試`。
   - **LINE Reply JSON Payload 檢視器**：即時顯示送往 LINE 的訊息結構，方便對照規格（messages ≤ 5、carousel ≤ 10 bubbles、quickReply ≤ 13 項、label ≤ 20 字元、altText ≤ 400 字元）。

也可以直接用 curl 模擬：

```bash
curl -s -X POST http://localhost:3000/api/line/simulate \
  -H 'Content-Type: application/json' \
  -d '{"text":"高維奇"}'
```

模擬 follow 事件：

```bash
curl -s -X POST http://localhost:3000/api/line/simulate \
  -H 'Content-Type: application/json' \
  -d '{"eventType":"follow"}'
```

模擬 postback：

```bash
curl -s -X POST http://localhost:3000/api/line/simulate \
  -H 'Content-Type: application/json' \
  -d '{"postbackData":"teacher=時旭"}'
```

---

## 10. 疑難排解

| 症狀 | 可能原因 | 處理方式 |
| :--- | :--- | :--- |
| Verify 顯示失敗 | Webhook URL 打錯、少了 `/webhook/line`、通道未啟動 | 確認 `https://<網域>/webhook/line`，並用 `curl` 測 `/api/health` |
| Verify 失敗且伺服器回 `503` | 未設定 `LINE_CHANNEL_SECRET` | 補上 `.env` 的 secret 並重啟 |
| Verify 失敗且伺服器回 `401` | 簽章不符（secret 貼錯、多餘空白、用到別的 Channel） | 重新複製 Channel secret，確認沒有引號或換行 |
| 通道重啟後 Verify 失敗 | cloudflared/ngrok 免費網域已變更 | 用新網域更新 Webhook URL 後重新 Verify |
| 使用者收不到回覆，但 `handled` 正常 | `LINE_DRY_RUN=true` 或未設定 access token（`mode: "dry-run"`） | 設為 `false` 並填入 token，重啟伺服器 |
| 回覆失敗，`status: 401` | Access token 錯誤或已重新簽發 | 重新 Issue token 並更新 `.env` |
| 回覆失敗，`status: 429` | 觸發 LINE 訊息用量上限／限流 | 稍後再試，或檢查官方帳號的方案用量 |
| 同時收到罐頭訊息與卡片 | 官方帳號「自動回應訊息」未關閉 | 見 [第 7 節](#7-關閉官方帳號的自動回應訊息) |
| 加入好友沒有歡迎訊息 | 「加入好友的歡迎訊息」仍開啟，或 `follow` 事件沒送到 | 關閉官方歡迎訊息，確認 Webhook 為 ON |
| `lineConfigured.hasSecret` 為 `false` | `.env` 不在專案根目錄、檔名錯誤、或直接用 `node --env-file` 以外的啟動方式 | 確認檔名為 `.env`、與 `server.mjs` 同層，重啟 |
| 中文查詢亂碼 | 終端機或 curl 編碼問題 | 改用 `--data-urlencode` 或改用模擬器測試 |

除錯小技巧：

```bash
# 看目前伺服器讀到的設定（不會回傳 secret 內容）
curl -s http://localhost:3000/api/health

# 檢查 port 是否被占用
lsof -i :3000        # macOS / Linux
netstat -ano | findstr :3000   # Windows
```

---

## 11. AI 智能客服設定（選用）

系統採「**規則快速通道 ＋ LLM Function Calling**」混合路由（規格見 `AI_CHAT_ARCHITECTURE.md`）：
老師／指令／類別等精確輸入走 0 延遲快速通道；自然語言由 LLM 透過 `search_books`／`get_book_detail`／`list_teachers` 工具查書，
支援多輪記憶（30 分鐘 TTL）、LINE Loading Animation 與 UTM 追蹤。**未設定 API Key 時完全走快速通道，不影響既有功能。**

### 11.1 申請 Gemini API Key（推薦，免費）

1. 至 [Google AI Studio](https://aistudio.google.com/) 登入 Google 帳號。
2. 左側選單 **Get API key** → **Create API key**，複製金鑰。
3. 預設模型 `gemini-2.5-flash` 免額度申請即可使用（免費層有速率限制，正式上線建議評估付費方案）。

### 11.2 於 `/admin` 後台線上設定（免重啟）

1. 開啟 <http://localhost:3000/admin>（僅限本機 loopback）。
2. 捲到「🤖 AI 智能客服設定（LLM Function Calling）」卡片：
   - **Provider**：`Gemini（Google）` 或 `OpenAI 相容端點`
   - **API Key**：貼上申請到的金鑰（密碼欄位，頁面不回填明文）
   - **Model**：預設 `gemini-2.5-flash`（OpenAI 相容端點依其支援模型填寫）
   - **Base URL**：僅 OpenAI 相容端點需要，例如 `http://localhost:11434/v1`
3. 按「💾 儲存 AI 設定」→ 伺服器寫入 `.env` 並**即時生效，無需重啟**。
4. 狀態列會顯示「AI 客服 已啟用／Provider／Model／API Key 已設定／Base URL」旗標。

> 也可手動編輯 `.env` 的 `LLM_PROVIDER` / `LLM_API_KEY` / `LLM_MODEL` / `LLM_BASE_URL`，但需重啟服務才生效。
> `LLM_API_KEY` 亦相容環境變數 `GEMINI_API_KEY`。

### 11.3 驗證 AI 客服

用 LINE 模擬器 <http://localhost:3000/line-simulator.html> 測試：

- 點「🤖 AI 新手推薦」（`準備高普考政治學新手推薦哪本？`）→ 聊天室上方徽章顯示 **🤖 AI 對話** 與呼叫的 Tools。
- 接著點「🤖 第二本多少錢」→ 驗證多輪記憶（30 分鐘內有效）。
- 「🧹 清除對話記憶」可重置該使用者的對話狀態。
- 老師姓名等精確輸入仍走 **⚡ 快速通道**（0 Token）；未設 Key 或 LLM 異常時自動 **🔁 降級** 至關鍵字檢索。

### 11.4 Google 6 模型免費配額自動切換池

當 `LLM_MODEL=auto` 時，系統會啟用 6 模型免費配額自動切換池，依優先順序輪換使用：

1. `gemma-4-26b-a4b-it`
2. `gemma-4-31b-it`
3. `gemini-3.5-flash-lite`
4. `gemini-3.1-flash-lite`
5. `gemini-3.8-flash`
6. `gemini-4-hydrogen`

遇到 `429`（速率限制）或 `5xx`（伺服器錯誤）時，自動冷卻切換到下一個模型；`thought` 過濾機制會移除推理過程，只保留最終回答。

---

## 12. 資安注意事項

- **Channel Secret 與 Access Token 視同密碼**：只放在 `.env` 或部署平台的環境變數，切勿寫進前端、提交到 Git 或貼到公開頻道。
- **`ALLOW_UNSIGNED_WEBHOOK` 僅供本機除錯**：正式環境必須為 `false`，否則任何人都能偽造事件觸發回覆。
- **簽章驗證使用 `crypto.timingSafeEqual`**：先比對長度再比較，避免時序攻擊與 `RangeError`。
- **Reply API 只用 replyToken**：本專案不主動推播，replyToken 一次性且會過期。
- **`.env` 加入 `.gitignore`**，並定期輪替 token。
- 若懷疑 token 外流：立即在 LINE Developers Console 重新簽發，更新 `.env`，重啟服務。

## 13. LINE 圖文選單一鍵發布（Rich Menu）

專案提供 `scripts/setup-richmenu.mjs`，可一鍵建立並發布「4 格常春藤風格」LINE Rich Menu，並設為帳號預設選單。

**用法：**

```bash
# 使用預設 cloudflared.log 中的 tunnel 網址
node scripts/setup-richmenu.mjs

# 指定 web URL（例如 ngrok/cloudflared 網址）
node scripts/setup-richmenu.mjs --web-url https://xxxx.trycloudflare.com
```

**功能特色：**
- 零 npm 套件（僅 Node.js 內建模組 + 系統 google-chrome-stable）
- 從 `.env` 讀取 `LINE_CHANNEL_ACCESS_TOKEN`
- 從 `cloudflared.log` 或 `--web-url` 取得目前 https tunnel 網址
- 以 headless Chrome 將 `richmenu.html` 渲染成 PNG
- 建立 rich menu → 上傳圖片 → 設為預設 → 驗證 → 清理同名舊選單
- 全程不列印明文 token
