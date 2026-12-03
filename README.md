# MBA-Web01：知識達「依老師找書」Web + LINE 聊天機器人

以 **Node.js 原生模組**打造的輕量服務：提供書籍／師資查詢 API、LINE Messaging API Webhook（HMAC-SHA256 簽章驗證 + Flex Message 輪播回覆），以及一個免登入的 LINE 聊天室模擬器。

- **零外部 npm 套件**：只用 `node:http`、`node:crypto`、`node:fs`、`node:path`、`node:url`、`node:test`
- **ES Modules**：所有程式為 `.mjs`
- **資料**：`books-data.json`，共 **28 本書、21 位老師**
- **Node.js v26+**
- **測試**：46/46 項零外部套件自動化測試（`npm test`）

---

## 首頁功能總覽

| 功能 | 說明 |
| :--- | :--- |
| **1. 依老師找書（常春藤書城 8 層風格）** | 前台書城採 8 層電商架構，收錄 **28 本公職／證照考用書**、**21 位名師**，支援依老師／考試類別／書系／關鍵字檢索 |
| **2. 混合式 LINE AI 智能客服** | 規則快速通道（0 延遲／0 Token）＋ LLM Function Calling（防幻覺查書），多輪對話記憶 8 輪／30m TTL、LINE Loading Animation 輸入中動畫、Flex 書卡 UTM 來源追蹤 |
| **3. Google 6 模型＋NVIDIA NIM 3 模型（共 9 支）** | 免費配額跨雲自動備援池：gemma-4-26b-a4b-it → gemma-4-31b-it → gemini-3.5-flash-lite → gemini-3.1-flash-lite → gemini-3.8-flash → gemini-4-hydrogen → nvidia/nemotron-3.5-super-vl-120b-a12b → nvidia/nemotron-3.5-lightning-30b-a3b → nvidia/nemotron-3-ultra-550b-a55b，相容 `NVIDIA_API_KEY` / `LLM_Nvida_KEY` |
| **4. 4 格常春藤風格圖文選單一鍵發布** | `scripts/setup-richmenu.mjs` 一鍵建立並發布 LINE Rich Menu，預設為帳號選單 |
| **5. 後台管理中心 /admin** | 端點燈號、LINE/AI 憑證線上設定、9 模型即時狀態、「LINE Webhook 學員實際聊天紀錄」持久化檢視、userId 遮罩、來源篩選與 Stored XSS 防護 |
| **6. 一鍵常駐啟停** | `npm run up / up:open / down / status`，透過 systemd --user 常駐 `localhost:3000` |

---

## 目錄

- [功能特色](#功能特色)
- [系統架構](#系統架構)
- [UI 設計系統（常春藤書城風格）](#ui-設計系統常春藤書城風格)
- [目錄結構](#目錄結構)
- [快速開始](#快速開始)
- [環境變數](#環境變數)
- [路由表](#路由表)
- [管理 API 與後台 /admin](#管理-api-與後台-admin)
- [AI 智能客服（混合路由＋LLM Function Calling）](#ai-智能客服混合路由llm-function-calling)
- [LINE 圖文選單一鍵發布（Rich Menu）](#line-圖文選單一鍵發布rich-menu)
- [一鍵常駐啟停（常駐服務）](#一鍵常駐啟停常駐服務)
- [模組介面](#模組介面)
- [LINE 聊天機器人行為](#line-聊天機器人行為)
- [測試與指令](#測試與指令)
- [hc 工程師團隊分工](#hc-工程師團隊分工)
- [文件](#文件)
- [授權與資料來源](#授權與資料來源)

---

## 功能特色

| 功能 | 說明 |
| :--- | :--- |
| 老師檢索 | 支援精確與部分比對（`高維奇`、`松阪` → `松阪 微晟`、`高維奇老師`） |
| 類別檢索 | 考試類別／分類／系列（`高普考`、`不動產經紀人`、`地政士`、`狂作題本`…） |
| 關鍵字檢索 | 書名、科目、品號、適用範圍，忽略空白與大小寫（NFKC 正規化） |
| LINE Flex Carousel | 每本書一張 bubble（封面、標籤、書名、師資、價格、購課按鈕） |
| Quick Reply | 熱門老師與指令快速按鈕，符合 LINE 上限（13 項、label ≤ 20 字元） |
| 簽章驗證 | `x-line-signature` HMAC-SHA256 + `crypto.timingSafeEqual` |
| Dry-run 模式 | 無 token 或 `LINE_DRY_RUN=true` 時只記錄 payload，不呼叫外部 API |
| 互動式模擬器 | `line-simulator.html` 即時渲染 Flex／Quick Reply 並檢視 Reply JSON |
| 後台管理台 | `admin.html` 線上設定 LINE 憑證、API 測試台、全端點健康燈號、師資統計、學員聊天紀錄持久化檢視 |
| Ivy 書城風格 | 三頁共用 `styles/ivy-theme.css`：湖水綠×純白×暖金×促銷紅電商書城視覺 |
| 一鍵常駐 | `npm run up` 透過 systemd --user 讓服務常駐 `localhost:3000` |
| AI 智能客服 | 混合路由：精確指令走 0 延遲快速通道，自然語言走 LLM Function Calling（Google 6 模型＋NVIDIA NIM 3 模型跨雲備援），嚴格防幻覺、僅推薦工具實際回傳的書 |
| 跨雲模型備援池 | 9 支模型自動切換，遇到 429/5xx 時自動冷卻切換下一個模型 |
| LINE Loading Animation | AI 對話前發送「輸入中」動畫，失敗靜默忽略不中斷對話 |
| Flex 書卡 UTM 追蹤 | 購買連結附加 `utm_source=line_bot`＋`utm_medium`（快速通道 `quick_menu`／AI 推薦 `ai_chat`），保留原 `?BKID=` 參數 |
| 4 格 Rich Menu 一鍵發布 | `scripts/setup-richmenu.mjs`，零 npm 套件，headless Chrome 渲染 PNG，設為帳號預設選單 |
| 學員聊天紀錄持久化 | `/api/admin/chat-logs` 可檢視 LINE Webhook 實際聊天紀錄，userId 遮罩、來源篩選、Stored XSS 防護 |

---

## 系統架構

```
┌──────────────┐   HTTPS POST /webhook/line    ┌───────────────────────────────┐
│  LINE 平台    │ ────────────────────────────► │  server.mjs (node:http)       │
│  Messaging   │      x-line-signature         │                               │
│  API         │ ◄──────────────────────────── │  1. 讀原始 Buffer body         │
└──────────────┘   POST /v2/bot/message/reply  │  2. verifyLineSignature()     │
                                                │  3. handleWebhookEvents()     │
┌──────────────┐                               │        │                      │
│ 瀏覽器        │  GET /  /line-simulator.html  │        ▼                      │
│ (模擬器/官網) │ ────────────────────────────► │  src/lineHandler.mjs          │
│              │  POST /api/line/simulate      │   ├─ 簽章 / Quick Reply        │
│              │  GET /api/health /api/books   │   ├─ Flex Bubble / Carousel   │
│              │  GET /api/admin/*             │   └─ Reply API 呼叫           │
└──────────────┘                               │        │                      │
                                                │        ▼                      │
                                                │  src/bookSearch.mjs           │
                                                │   ├─ books-data.json (28 本)  │
                                                │  src/chatSession.mjs          │
                                                │   └─ 多輪對話記憶 8 輪/30m TTL │
                                                │  src/chatLog.mjs              │
                                                │   └─ 學員聊天紀錄持久化 JSONL │
                                                │  src/aiConcierge.mjs          │
                                                │   └─ LLM Function Calling    │
                                                │       Google 6 + NVIDIA 3    │
                                                └───────────────────────────────┘
```

資料流：

1. LINE 平台以 `POST /webhook/line` 送出事件，附帶 `x-line-signature`。
2. `server.mjs` 讀取**原始 Buffer**（不可先解析 JSON，否則簽章會失效），呼叫 `verifyLineSignature()`。
3. 驗證通過後解析 JSON，交給 `handleWebhookEvents()`。
4. `lineHandler` 依事件類型（`follow` / `message` / `postback`）呼叫 `buildHybridReplyMessages()`。
5. 規則快速通道命中時 0 延遲、0 Token 直接回覆；否則進入 LLM Function Calling，經 `aiConcierge` 跨雲模型池自動切換（9 支模型），防幻覺僅推薦工具實際回傳的書籍。
6. `chatSession` 儲存多輪對話記憶（8 輪／30m TTL），`chatLog` 記錄學員聊天紀錄（userId 遮罩、JSONL 持久化）。
7. 非 dry-run 時呼叫 LINE Reply API；結果（`delivered`、`status`、`mode`）回傳給呼叫端。

---

## UI 設計系統（常春藤書城風格）

三個頁面（前台 `index.html`、後台 `admin.html`、模擬器 `line-simulator.html`）統一引用共用樣式表 `/styles/ivy-theme.css`，採用參考 `ivy.com.tw` 的「高明度純白底 × 湖水綠主色 × 暖金輔助 × 促銷紅價格」電商書城風格。

### 色彩 Token（CSS 變數）

| Token | 色碼 | 用途 |
| :--- | :--- | :--- |
| `--ivy-teal` | `#00ADA9` | 主色：公告列、搜尋鈕、導覽 active、書卡角標、按鈕 |
| `--ivy-teal-hover` / `--ivy-teal-soft` | `#008F8B` / `#E6F7F6` | Hover 與淺綠選中底 |
| `--ivy-gold` | `#FFCC4D` | 輔色：後台圓鈕、行動卡、懸浮小幫手 |
| `--ivy-blue` | `#6E8AE6` | 點綴：LINE 模擬器圓鈕、漸層右端 |
| `--ivy-coral` | `#FF6B57` | 導覽小氣泡標籤 |
| `--ivy-price` | `#FF3F3F` | 會員價與折扣膠囊 |
| `--ivy-gradient` | `linear-gradient(90deg,#00B5A5,#5B8FD9)` | 名師精選全寬漸層區 |
| `--ivy-bg-white` / `--ivy-bg-band` | `#FFFFFF` / `#F5F6F8` | 頁首／卡片與淺灰分隔區 |
| `--ivy-border` / `--ivy-ink` / `--ivy-muted` | `#E8ECEF` / `#222222` / `#64748B` | 細框線與文字層次 |

### 8 層電商書城架構（前台）

1. 頂部公告列（`--ivy-teal` 全寬、可關閉）
2. 純白電商頁首（logo＋一體化搜尋條＋金/藍圓形行動鈕）
3. 單行主導覽列（置中分頁＋懸浮小氣泡）
4. 雙欄大型行動橫幅（湖水綠名師總覽／暖金 LINE 模擬器）
5. 4×2 快速分類圖示格（考試類別＋系列）
6. 淺灰底×白卡分頁書展（分頁＋老師點選列＋直式書卡網格）
7. 湖水綠→藍紫全寬漸層名師區
8. 簡潔頁尾＋右下角懸浮 LINE 小幫手

### 字體與排版

- **字型**：`Noto Sans TC`（中文）+ `Inter`（數字與英文），`font-variant-numeric: tabular-nums` 讓書價對齊更俐落。
- **字級層次**：區塊大標 `22–26px / 700`（主色 `#00ADA9`）、書名 `15px / 700`（兩行截斷 `-webkit-line-clamp: 2`）、會員價 `17px / 700`（`#FF3F3F`）、折扣膠囊 `11px / 700`（紅底白字圓角）。

### 三頁統一導覽

- 公告列 `.ivy-promo-bar` → 頁首 `.ivy-header`（logo＋`.ivy-circle-btn` 圓形鈕）→ 導覽 `.ivy-nav`（`.ivy-nav-item` active 狀態＋`.ivy-nav-pill` 小氣泡）→ 內容 → `.ivy-footer`
- 後台與模擬器頁的動態 URI／圖片一律經 `safeUrl()` 白名單（僅 `http(s)://`），動態文字一律 `esc()`／`textContent` 防 XSS

---

## 目錄結構

```
MBA-Web01/
├── ARCHITECTURE.md          # 系統規格書（模組契約、分工）
├── README.md                # 本文件
├── LINE_SETUP.md            # LINE Channel 申請與 Webhook 串接教學
├── AI_CHAT_ARCHITECTURE.md  # AI 智能客服規格（混合路由、LLM Function Calling、多輪記憶、UTM）
├── .env.example             # 環境變數範本（.env 請勿提交版本控制）
├── package.json             # type: module、start / test / up / down / status 指令
├── server.mjs               # HTTP 伺服器、路由、.env 載入、靜態檔案、聊天紀錄記錄
├── index.html               # 專案首頁（前台書城）
├── admin.html               # 後台管理與 API 控制台（含學員聊天紀錄檢視）
├── line-simulator.html      # LINE 聊天室模擬器
├── styles/
│   └── ivy-theme.css        # 共用常春藤書城設計系統
├── scripts/
│   ├── start-all.sh         # 一鍵啟用（systemd 常駐 + health 輪詢）
│   ├── stop-all.sh          # 一鍵停止
│   ├── status.sh            # 服務狀態檢查
│   └── setup-richmenu.mjs   # 4 格常春藤風格 LINE Rich Menu 一鍵發布腳本
├── systemd/
│   └── mba-web01.service    # systemd --user 服務單元
├── books-data.json          # 書籍資料（28 本 / 21 位老師）
├── src/
│   ├── bookSearch.mjs       # 書籍／老師檢索核心（含結構化篩選）
│   ├── lineHandler.mjs      # 簽章、Flex／Quick Reply、混合路由、Reply API、Loading Animation、UTM
│   ├── chatSession.mjs      # 多輪對話記憶（30m TTL／8 輪／LRU）
│   ├── chatLog.mjs          # 學員聊天紀錄（userId 遮罩、JSONL 持久化、Stored XSS 防護）
│   └── aiConcierge.mjs      # LLM Function Calling 客服（Google 6 模型＋NVIDIA NIM 3 模型跨雲備援）
├── tests/
│   └── webhook.test.mjs     # 46/46 項單元與 E2E 測試（node:test，零外部套件）
├── logs/                    # 執行階段日誌（不提交版本控制）
└── .gitignore               # 忽略 .env、logs、cloudflared.log 等敏感檔案
```

---

## 快速開始

需求：Node.js **v26 以上**（`node -v` 確認）。本專案**不需要 `npm install`**。

```bash
# 1. 取得專案
cd MBA-Web01

# 2. 設定環境變數（沒有 LINE Channel 也可先留空，系統會以 dry-run 運作）
cp .env.example .env

# 3. 啟動（兩種方式擇一）

# 方式 A：一鍵常駐（推薦）— systemd --user 服務 + health 輪詢驗證
npm run up            # 啟用並啟動 mba-web01.service，驗證後列出所有網址
npm run up:open       # 同上，並自動開啟前台與後台頁面
npm run status        # 查看服務狀態與各端點健康
npm run down          # 停止服務

# 方式 B：前景直接執行
npm start
# → MBA-Web01 server listening on http://localhost:3000
```

開啟瀏覽器：

- 前台首頁：<http://localhost:3000/>
- 後台管理：<http://localhost:3000/admin>
- 模擬器：<http://localhost:3000/line-simulator.html>

想接上真實 LINE 帳號，請照 [LINE_SETUP.md](LINE_SETUP.md) 操作（申請 Channel、設定 `.env`、cloudflared/ngrok、Webhook Verify、關閉自動回應）。

> ⚠️ **安全提醒**：`.env`、`cloudflared.log` 與 `logs/` 目錄皆不得提交版本控制（已列入 `.gitignore`）。README 與公開文件不得出現任何真實金鑰、臨時 trycloudflare 網址或個人憑證。

---

## 環境變數

| 變數 | 預設 | 說明 |
| :--- | :--- | :--- |
| `LINE_CHANNEL_SECRET` | 無 | Channel secret，用於 Webhook 簽章驗證。未設定時 `/webhook/line` 回 `503`（除非開啟 `ALLOW_UNSIGNED_WEBHOOK`） |
| `LINE_CHANNEL_ACCESS_TOKEN` | 無 | 長效 access token，用於呼叫 Reply API。未設定時自動 dry-run |
| `LINE_DRY_RUN` | `false` | `true` / `1` 時不呼叫外部 API，只在回應中記錄 `mode: "dry-run"` |
| `ALLOW_UNSIGNED_WEBHOOK` | `false` | `true` 時允許無簽章 Webhook，**僅供本機除錯** |
| `PORT` | `3000` | 伺服器監聽埠號 |
| `LLM_PROVIDER` | `gemini` | AI 客服供應商：`gemini` 或 `openai`（OpenAI 相容端點） |
| `LLM_API_KEY` | 無 | LLM API Key；亦相容 `GEMINI_API_KEY`。**留空時 AI 對話自動降級為關鍵字快速通道** |
| `LLM_MODEL` | `auto` | 模型名稱；`auto` 啟用 Google 6 模型免費配額自動切換池，耗盡後備援 NVIDIA NIM 3 模型；也可指定單一模型 |
| `NVIDIA_API_KEY` | 無 | NVIDIA NIM 備援 API Key，亦相容 `LLM_NVIDIA_API_KEY`、`LLM_NVIDIA_KEY`、`LLM_Nvida_KEY` |
| `LLM_BASE_URL` | 無 | 僅 OpenAI 相容端點需要（例如 `http://localhost:11434/v1`） |
| `WEB_URL` | 無 | Rich Menu 發布時的 https 基礎網址（亦可由 `--web-url` 指定或從 cloudflared.log 讀取） |

`.env` 由 `server.mjs` 在直接執行時載入，且**不覆蓋**已存在的系統環境變數。`.env` 請勿提交版本控制。

---

## 路由表

| 方法 | 路徑 | 說明 | 成功回應 |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | 健康檢查與 LINE 設定狀態 | `200` `{ ok, bookCount: 28, teacherCount: 21, lineConfigured: { hasSecret, hasAccessToken }, dryRun }` |
| `GET` | `/api/books` | 全部書籍 + 師資通訊錄 | `200` `{ ok: true, total: 28, books, teachers }` |
| `GET` | `/api/books?q=...` | 條件查詢 | `200` `{ ok: true, query, matchedTeacher, books, total }` |
| `POST` | `/webhook/line` | LINE Webhook 接收端（需簽章） | `200` `{ ok: true, handled, replies }` |
| `POST` | `/api/line/simulate` | 模擬輸入（支援 `userId`／`resetSession`） | `200` `{ ok, route, mode, usedTools, messages, matched }` |
| `GET` | `/`、`/index.html` | 前台首頁（書城） | `200` HTML |
| `GET` | `/admin`、`/admin.html` | 後台管理與 API 控制台 | `200` HTML |
| `GET` | `/line-simulator.html` | LINE 聊天室模擬器 | `200` HTML |
| `GET` | `/styles/ivy-theme.css` | 共用 Ivy 設計系統樣式表 | `200` `text/css` |
| `GET` | `/books-data.json` | 書籍原始資料 | `200` JSON |
| `GET` | `/api/admin/status` | 管理狀態（**僅 loopback**） | `200` `{ ok, uptimeSec, port, bookCount, teacherCount, lineConfigured, dryRun, aiConfigured, modelPool, endpoints }`；非本機 `403` |
| `POST` | `/api/admin/config` | 線上更新 LINE 憑證／dry-run／AI 設定（**僅 loopback**） | `200` 更新後 status；含換行的值 `400`；非本機 `403` |
| `GET` | `/api/admin/chat-logs` | 學員聊天紀錄檢視（**僅 loopback**） | `200` `{ ok, logs }`，userId 已遮罩、支援來源篩選與關鍵字搜尋 |
| `POST` | `/api/admin/chat-logs/clear` | 清空聊天紀錄（**僅 loopback**） | `200` `{ ok, cleared }`；非本機 `403` |
| 其他 | 任意 | 未定義路由 | `404` `{ ok: false, error: "Not found" }` |

### `/webhook/line` 狀態碼

| 狀態碼 | 情境 |
| :--- | :--- |
| `200` | 簽章正確（或允許未簽章）且 JSON 解析成功 |
| `400` | body 不是合法 JSON |
| `401` | `x-line-signature` 驗證失敗 |
| `503` | 未設定 `LINE_CHANNEL_SECRET` 且未開啟 `ALLOW_UNSIGNED_WEBHOOK` |

> LINE Console 的 **Verify** 會送出 `{ "events": [] }`，本服務回 `200 { ok: true, handled: 0, replies: [] }`。

---

## 管理 API 與後台 /admin

後台頁面：<http://localhost:3000/admin>（`admin.html`）

功能：全端點即時健康燈號（每 15 秒自動更新）、LINE 憑證線上設定（寫入 `.env` 並即時生效，免重啟）、🤖 AI 智能客服設定卡（Provider／API Key／Model／Base URL 線上設定）、API 即時測試台（`/api/books` 與 `/api/line/simulate`，含 follow／postback 模式）、21 位師資統計表、**LINE Webhook 學員實際聊天紀錄持久化檢視**（userId 遮罩、來源篩選、關鍵字搜尋、Stored XSS 防護）。

管理 API 僅允許本機 loopback（`127.0.0.1` / `::1` / `::ffff:127.0.0.1`），非本機一律 `403`：

| 方法 | 路徑 | 說明 |
| :--- | :--- | :--- |
| `GET` | `/api/admin/status` | `{ ok, uptimeSec, port, bookCount, teacherCount, lineConfigured, dryRun, aiConfigured: { enabled, provider, model, hasApiKey, hasBaseUrl }, modelPool: { chain: [...], models: [...] }, endpoints: [...] }`（**不回傳明文金鑰**） |
| `POST` | `/api/admin/config` | body `{ channelSecret?, channelAccessToken?, dryRun?, llmProvider?, llmApiKey?, llmModel?, llmBaseUrl? }`；含 `\r`/`\n`/`\0` 的值回 `400`（防 `.env` 注入），敏感欄位回應僅回布林旗標，其餘寫入記憶體設定並原子更新 `.env`，回傳更新後 status |
| `GET` | `/api/admin/chat-logs` | 學員聊天紀錄檢視，支援 `source`（`webhook`\|`simulate`）、`q` 關鍵字搜尋、`limit`；回傳 userId 已遮罩、僅保留白名單欄位的紀錄 |
| `POST` | `/api/admin/chat-logs/clear` | 清空記憶體與磁碟中的聊天紀錄 |

```bash
# 查看管理狀態（含 9 支模型即時狀態）
curl -s http://localhost:3000/api/admin/status

# 查看學員聊天紀錄（僅 webhook 來源）
curl -s "http://localhost:3000/api/admin/chat-logs?source=webhook&limit=20"

# 線上更新（範例：開啟 dry-run）
curl -s -X POST http://localhost:3000/api/admin/config \
  -H 'Content-Type: application/json' \
  -d '{"dryRun": true}'
```

---

## AI 智能客服（混合路由＋LLM Function Calling）

系統採「**規則快速通道 ＋ LLM Function Calling**」混合架構（規格見 [AI_CHAT_ARCHITECTURE.md](AI_CHAT_ARCHITECTURE.md)），由 `src/aiConcierge.mjs`（LLM 工具呼叫）與 `src/chatSession.mjs`（多輪記憶）支援：

### 混合路由（`buildHybridReplyMessages`）

| 路由 | 觸發條件 | 說明 |
| :--- | :--- | :--- |
| ⚡ `fast-path` 快速通道 | `follow`／`postback`、老師／指令／考試類別／品號等精確命中 | 走原本關鍵字檢索，**0 延遲、0 Token** |
| 🤖 `ai` AI 對話 | 其他自然語言（如「新手推薦哪本？」「第二本多少錢？」） | LLM Function Calling：`search_books`／`get_book_detail`／`list_teachers` |
| 🔁 `fallback` 降級 | 未設 API Key 或 LLM 呼叫失敗（429／500／timeout） | 自動降級回關鍵字檢索，不中斷對話 |

- **防幻覺**：LLM 只能推薦工具實際回傳的書籍，不得編造書名、價格或連結；查無資料時引導換關鍵字或輸入「老師列表」。
- **工具迴圈上限**：最多 `MAX_TOOL_ROUNDS = 3` 輪，單次 fetch 帶 `AbortSignal.timeout`（預設 12 秒）。
- **回覆限制**：繁中簡潔回覆 120–220 字；有推薦書籍時組合「AI 文字＋Flex Carousel（`utm_medium=ai_chat`）」，純閒聊不硬推書卡。

### 多輪對話記憶（`src/chatSession.mjs`）

- 依 `userId` 儲存於記憶體：TTL **30 分鐘**、保留最近 **8 輪**（16 則）、上限 500 sessions（LRU 淘汰）。
- 模擬器以固定 `userId=sim-user-0001` 呈現多輪效果；「🧹 清除對話記憶」按鈕送出 `resetSession`。
- Webhook 端以 LINE `source.userId` 識別使用者。

### LINE Loading Animation 與 UTM 追蹤

- live 模式且有 `chatId`＋access token 時，對 AI 對話先發送 `POST /v2/bot/chat/loading/start`（`loadingSeconds: 15`，3 秒 timeout，失敗靜默忽略）。
- Flex 書卡的 `hero.action.uri` 與購買連結統一附加 `utm_source=line_bot`＋`utm_medium`（快速通道 `quick_menu`／AI 推薦 `ai_chat`），保留原 `?BKID=` 參數。

### Google 6 模型＋NVIDIA NIM 3 模型（共 9 支）跨雲自動備援池

當 `LLM_MODEL=auto` 時，系統會啟用 9 模型免費配額跨雲自動備援池，依優先順序輪換使用：

**Google Gemini 6 支模型：**

1. `gemma-4-26b-a4b-it`
2. `gemma-4-31b-it`
3. `gemini-3.5-flash-lite`
4. `gemini-3.1-flash-lite`
5. `gemini-3.8-flash`
6. `gemini-4-hydrogen`

**NVIDIA NIM 3 支模型（Google 全數不可用時才啟用）：**

7. `nvidia/nemotron-3.5-super-vl-120b-a12b`
8. `nvidia/nemotron-3.5-lightning-30b-a3b`
9. `nvidia/nemotron-3-ultra-550b-a55b`

遇到 `429`（速率限制）或 `5xx`（伺服器錯誤）時，自動冷卻切換到下一個模型；`thought` 過濾機制會移除推理過程，只保留最終回答。NVIDIA NIM 為 OpenAI-compatible 端點，相容 `NVIDIA_API_KEY` / `LLM_Nvida_KEY`。

API Key 申請與線上設定請見「環境變數」與「管理 API 與後台 /admin」章節。

---

## LINE 圖文選單一鍵發布（Rich Menu）

專案提供 `scripts/setup-richmenu.mjs`，可一鍵建立並發布「4 格常春藤風格」LINE Rich Menu，並設為帳號預設選單。

**四格內容：**

1. 師：老師列表（21 位名師・著作一次看）
2. 考：高普考用書（18 本考試用書）
3. 地：不動產・地政士（證照考用書 10 本）
4. 網：網頁版找書（完整書展・依老師分組）

**用法：**

```bash
# 從 cloudflared.log 或 --web-url 取得 tunnel 網址
node scripts/setup-richmenu.mjs

# 指定 web URL（例如 ngrok/cloudflared 網址，必須為 https）
node scripts/setup-richmenu.mjs --web-url https://your-tunnel.example.com
```

**功能特色：**

- 零 npm 套件（僅 Node.js 內建模組 + 系統 google-chrome-stable）
- 從 `.env` 讀取 `LINE_CHANNEL_ACCESS_TOKEN`
- 從 `cloudflared.log` 或 `--web-url` 取得目前 https tunnel 網址
- 以 headless Chrome 將 `richmenu.html` 渲染成 PNG（2500×843）
- 建立 rich menu → 上傳圖片 → 設為預設 → 驗證 → 清理同名舊選單
- 全程不列印明文 token

---

## 一鍵常駐啟停（常駐服務）

服務以 **systemd --user** 常駐，開機後可自動恢復（`Restart=on-failure`）：

| 指令 | 說明 |
| :--- | :--- |
| `npm run up` | `bash scripts/start-all.sh`：確保 `.env` 存在 → `systemctl --user daemon-reload` → `enable --now`＋restart → 輪詢 `/api/health`（最多 30 秒）→ 列出全部網址 |
| `npm run up:open` | 同上，並以 `xdg-open` 開啟前台與後台 |
| `npm run status` | `bash scripts/status.sh`：systemd 狀態＋`/api/health`＋端點清單 |
| `npm run down` | `bash scripts/stop-all.sh`：停止服務 |

也可直接執行腳本：`bash scripts/start-all.sh --open`。桌面啟動器已安裝於 `~/.local/share/applications/mba-web01.desktop`；服務單元位於 `~/.config/systemd/user/mba-web01.service`（原始檔 `systemd/mba-web01.service`，`PORT=3000`）。

常用維運指令：

```bash
journalctl --user -u mba-web01 -f     # 即時日誌
systemctl --user status mba-web01     # 服務狀態
```

---

## 模組介面

### `src/bookSearch.mjs`

| 匯出 | 回傳 | 說明 |
| :--- | :--- | :--- |
| `getAllBooks()` | `Book[]` | 全部 28 本書 |
| `getTeacherDirectory()` | `Array<{ name, count, exams, books }>` | 依著作數降冪、再依 `zh-Hant` 字順 |
| `searchBooks(query)` | `{ query, matchedTeacher, books, total }` | 空字串回傳全部；比對順序：老師 → 類別/系列 → 關鍵字 |

### `src/lineHandler.mjs`

| 匯出 | 說明 |
| :--- | :--- |
| `computeLineSignature(rawBody, channelSecret)` | HMAC-SHA256 → Base64 |
| `verifyLineSignature(rawBody, signatureHeader, channelSecret)` | 缺參數回 `false`；長度不符先擋，再 `timingSafeEqual` |
| `buildReplyMessagesForInput(input)` | 回 `{ messages, matched }`，套用 LINE 各項上限 |
| `buildHybridReplyMessages({ text, eventType, postbackData, userId, llmConfig, fetchImpl })` | 混合路由：`fast-path`／`ai`／`fallback`，回 `{ route, mode, usedTools, messages, matched }` |
| `sendLoadingAnimation(chatId, options)` | live 模式發送 LINE 輸入中動畫（失敗靜默忽略） |
| `appendUtmParams(url, { source, medium })` | 安全附加 UTM 參數（保留原查詢字串） |
| `handleWebhookEvents(events, options)` | 處理 `follow` / `message(text)` / `postback`，支援 `options.llmConfig` 與 `options.enableLoadingAnimation`，回 `{ handled, replies }` |

### `src/chatSession.mjs`

| 匯出 | 說明 |
| :--- | :--- |
| `getSession(userId)` | 取得／建立對話記憶（TTL 30 分鐘、近 8 輪） |
| `appendTurn(userId, userText, assistantText, recommendedBooks)` | 寫入一輪對話 |
| `clearSession(userId)` | 清除指定使用者記憶 |
| `pruneExpiredSessions()` | 清理過期 sessions |

### `src/chatLog.mjs`

| 匯出 | 說明 |
| :--- | :--- |
| `recordChatLog(entry, options)` | 寫入一筆學員聊天紀錄（userId 遮罩、白名單欄位、JSONL 持久化） |
| `getChatLogs(options)` | 查詢記憶體中的紀錄（新到舊），支援 `source`／`q`／`limit` 篩選 |
| `clearChatLogs(options)` | 清空記憶體與磁碟中的聊天紀錄 |
| `maskUserId(uid)` | 遮蔽 userId，保留前 4 碼與後 4 碼（例：`U61c...f79e`） |

### `src/aiConcierge.mjs`

| 匯出 | 說明 |
| :--- | :--- |
| `SYSTEM_PROMPT` / `TOOL_SCHEMAS` | 繁中客服設定與 `search_books`／`get_book_detail`／`list_teachers` 工具定義 |
| `isFastPathQuery(text)` | 判斷是否走 0 Token 快速通道 |
| `runAiConcierge({ userId, text, llmConfig, fetchImpl })` | LLM Function Calling 迴圈（≤3 輪），跨雲自動切換 9 支模型，回 `{ ok, mode, replyText, recommendedBooks, usedTools, modelUsed, attemptedModels }` |
| `getModelPoolStatus(options)` | 模型池即時狀態（供測試與 `/api/admin/status` 顯示） |
| `resetModelPoolState()` | 重設計數與冷卻（測試／維運用） |

LINE 規格上限（程式內已強制）：

| 項目 | 上限 |
| :--- | :--- |
| `messages` 陣列 | 5 |
| carousel `contents` | 10 個 bubble（LINE 上限 12） |
| `quickReply.items` | 13 |
| `quickReply.action.label` | 20 字元 |
| `altText` | 400 字元 |

---

## LINE 聊天機器人行為

| 輸入 / 事件 | 回覆 |
| :--- | :--- |
| 加入好友（`follow`） | 歡迎文字 + 熱門老師 Quick Reply |
| `老師`、`老師列表`、`名單`、`help`、`說明`、`?`、`選單` | 21 位師資名單與著作數 + Quick Reply |
| 老師姓名（含部分比對） | 摘要文字 + Flex Carousel（最後一則帶 Quick Reply） |
| 考試類別／系列 | 同上 |
| 書名／科目／品號／適用範圍 | 同上 |
| 查無資料 | 友善提示 + 熱門老師 Quick Reply |
| 自然語言（已設 LLM Key） | 🤖 AI 對話（Function Calling 查書，附多輪記憶） |
| 自然語言（未設 Key／LLM 失敗） | 🔁 降級至關鍵字檢索 |

每張書籍卡片包含：

- `hero`：封面圖（`3:4`、`cover`），點擊開啟購書頁
- `body`：類別／考試／系列標籤、粗體書名、`👤 師資`、出版與品號、會員價與定價
- `footer`：`前往購課館`（URI）+ `同師資著作`（message，送出老師姓名）

---

## 測試與指令

```bash
# 啟動服務（前景；常駐請用 npm run up）
npm start

# 一鍵常駐／停止／狀態
npm run up
npm run up:open
npm run status
npm run down

# 執行測試（node:test，無需安裝任何套件，46/46 項全通過）
npm test
```

等價指令：

```bash
node server.mjs
node --test tests/*.test.mjs
```

單一測試檔：

```bash
node --test tests/webhook.test.mjs
```

語法檢查：

```bash
node --check src/bookSearch.mjs
node --check src/lineHandler.mjs
node --check server.mjs
```

---

## hc 工程師團隊分工

| 終端機 ID | 角色 | 負責檔案 | 任務 |
| :--- | :--- | :--- | :--- |
| `t3` | **PM-Antigravity** | `ARCHITECTURE.md` | 架構契約、派工協調、整合驗收 |
| `t6` | **Backend-CodeBuddy** | `src/bookSearch.mjs`、`src/lineHandler.mjs` | 檢索核心、簽章驗證、Flex／Quick Reply、Reply API |
| `t8` | **Fullstack-Devin** | `server.mjs`、`package.json` | `.env` 載入、HTTP 伺服器、Webhook／模擬／健康檢查／靜態路由 |
| `t13` | **Fullstack-Devin** | `styles/ivy-theme.css`、`admin.html`、`line-simulator.html`、`scripts/`、`systemd/` | Ivy 設計系統、後台與模擬器改版、管理 API、systemd 一鍵啟用 |
| `t11` | **Frontend-Vibe** | `index.html` | 前台書城改版（8 層架構、`safeUrl`、`highlight()` 修復） |
| `t5` | **Docs-Hermes** | `.env.example`、`LINE_SETUP.md`、`README.md` | LINE 申請教學、環境變數範本、專案文件 |
| `t16` | **Docs-Kilo** | `README.md`、`LINE_SETUP.md`、`.env.example` | 文件同步、LINE 申請教學、環境變數範本、專案文件 |
| `t9` | **QA-Junie** | `tests/webhook.test.mjs`、`TEST_REPORT.md` | 單元與 E2E 測試（簽章、Verify、查詢、Flex 規格、Mock API、靜態防穿越） |
| `t10` | **Review-CommandCode** | `REVIEW_REPORT.md` | 資安與 LINE 規格獨立審查 |

協作原則：

- 每個檔案只有一位擁有者有寫入權，**不跨界修改他人檔案**。
- 介面變更先更新 `ARCHITECTURE.md` 的模組契約，再通知相關擁有者。
- 完成後以 `hc send <終端機 ID> "DONE ..."` 回報進度。

常用指令：

```bash
hc list                                  # 查看團隊終端機
hc send t3 "DONE t6: ..."                # 回報進度
```

---

## 文件

| 文件 | 內容 |
| :--- | :--- |
| [ARCHITECTURE.md](ARCHITECTURE.md) | 系統規格、模組契約、分工與驗收 |
| [UI_REDESIGN_PLAN.md](UI_REDESIGN_PLAN.md) | Ivy 書城風格改版規格與分階段派工計畫 |
| [AI_CHAT_ARCHITECTURE.md](AI_CHAT_ARCHITECTURE.md) | AI 智能客服規格：混合路由、LLM Function Calling、多輪記憶、UTM |
| [LINE_SETUP.md](LINE_SETUP.md) | LINE Channel 申請、`.env`、cloudflared/ngrok、Webhook Verify、關閉自動回應、模擬器操作 |
| [.env.example](.env.example) | 環境變數範本 |
| [TEST_REPORT.md](TEST_REPORT.md) | 測試報告（由 QA 產出） |
| [REVIEW_REPORT.md](REVIEW_REPORT.md) | 資安與規格審查報告（由 Reviewer 產出） |

---

## 授權與資料來源

書籍資料取自知識達購書網站（`ec.ibrain.com.tw`），僅供本專案展示與查詢使用。
