# MBA-Web01: 知識達依老師找書 Web + LINE Messaging API Webhook 系統規格書

> 專案管理協調：`PM-Antigravity (t3)`  
> 專案路徑：`/home/b822726/project/AI/MBA-Web01`  
> 執行環境：Node.js v26+（**零外部 npm 套件相依**，統一使用 Node 內建模組 `node:http`, `node:crypto`, `node:fs`, `node:path`, `node:url`, `node:test` 與 ES Modules `.mjs`）

---

## 1. 團隊分工與檔案所有權（嚴禁跨界修改他人檔案）

| 終端機 ID | 工程師角色 | 負責檔案（唯一寫入權） | 任務摘要 |
| :--- | :--- | :--- | :--- |
| `t3` | **PM-Antigravity** | `ARCHITECTURE.md` | 架構契約制定、派工協調、整合驗收 |
| `t6` | **Backend-CodeBuddy** | `src/bookSearch.mjs`<br>`src/lineHandler.mjs` | 書籍／老師檢索核心、HMAC-SHA256 簽章驗證、LINE Flex Message 輪播與 Quick Reply 建構、LINE Reply API 呼叫 |
| `t8` | **Fullstack-Devin** | `server.mjs`<br>`package.json` | `.env` 載入、HTTP 伺服器、`/webhook/line`、`/api/line/simulate`、`/api/health`、`/api/books` 與靜態檔案路由 |
| `t7` | **Frontend-Vibe** | `line-simulator.html`<br>`index.html`（導覽連結確認） | 互動式 LINE 聊天室模擬器（支援 Flex Carousel 視覺渲染、Quick Reply 點擊、Webhook JSON 檢視） |
| `t5` | **Docs-Hermes** | `.env.example`<br>`LINE_SETUP.md`<br>`README.md` | LINE Developers 申請與 Webhook 串接完整教學、環境變數範本、專案文件 |
| `t9` | **QA-Junie** | `tests/webhook.test.mjs`<br>`TEST_REPORT.md` | 自動化單元與 E2E 整合測試（簽章、Verify、老師查詢、Flex 規格、Mock LINE API、靜態防穿越） |
| `t10` | **Review-CommandCode** | `REVIEW_REPORT.md` | 資安與 LINE 規格獨立審查（`timingSafeEqual`、LINE 字數與 Bubble 上限、XSS 防護、路徑穿越） |
| `t13` | **Fullstack-Devin** | `styles/ivy-theme.css`<br>`admin.html`<br>`line-simulator.html`<br>`scripts/`<br>`systemd/` | Ivy 書城風格設計系統、後台與模擬器改版、管理 API 前端、systemd 一鍵啟用 |
| `t11` | **Frontend-Vibe** | `index.html` | 前台書城改版（8 層架構、`safeUrl`、`highlight()` 修復） |
| `t16` | **Docs-Hermes** | `README.md`<br>`ARCHITECTURE.md` | 文件更新（UI 設計系統、路由、管理 API、一鍵啟用） |

---

## 2. 模組介面契約（Module & API Contracts）

### 2.1 `src/bookSearch.mjs`（由 `t6` 實作）
讀取專案根目錄 `./books-data.json`（共 28 本書、21 位老師），匯出以下具名函式：
- `getAllBooks()`：`Array<Book>`
- `getTeacherDirectory()`：`Array<{ name: string, count: number, exams: string[], books: Book[] }>`（依 `count` 降冪、再依 `zh-Hant` 字順排序）
- `searchBooks(query: string)`：
  - 回傳 `{ query: string, matchedTeacher: string | null, books: Book[], total: number }`
  - 空字串時回傳全部 28 本書。
  - 比對優先序：
    1. 老師姓名精確或部分相符（如 `高維奇`、`時旭`、`童律師`、`松阪 微晟`、`松阪`）
    2. 考試類別／分類／系列精確或部分相符（`公職考用書`、`證照考用書`、`高普考`、`不動產經紀人`、`地政士`、`圖說關聯記憶`、`一本通完勝`、`狂作題本`、`決戰30天`、`學霸筆記書`）
    3. 書名 `title`、科目 `subject`、品號 `code`、適用範圍 `scope` 關鍵字比對（忽略空白與大小寫）。

### 2.2 `src/lineHandler.mjs`（由 `t6` 實作）
匯出以下具名函式：
- `computeLineSignature(rawBody: Buffer | string, channelSecret: string): string`
  - 使用 `crypto.createHmac('sha256', channelSecret).update(rawBody).digest('base64')`。
- `verifyLineSignature(rawBody: Buffer | string, signatureHeader: string | undefined, channelSecret: string): boolean`
  - 若缺 `signatureHeader` 或 `channelSecret` 回傳 `false`。
  - 使用 `Buffer.from(..., 'utf8')`，先檢查 byte length 相等再呼叫 `crypto.timingSafeEqual`（避免 RangeError）。
- `buildReplyMessagesForInput(input: { text?: string, eventType?: string, postbackData?: string } | string): { messages: Array<object>, matched: object }`
  - **LINE 規格硬性限制**：
    - `messages` 陣列最多 **5** 則訊息。
    - Flex `carousel` 的 `contents` 最多 **10** 個 `bubble`（LINE 上限 12）。
    - `quickReply.items` 最多 **13** 個項目，每個 `action.label` 長度 **不得超過 20 字元**！
    - `altText` 長度不得超過 400 字元。
  - 行為：
    - `eventType === 'follow'`：回傳歡迎文字訊息（說明可輸入老師姓名找書）並附帶 `quickReply`（熱門老師與 `老師列表`）。
    - 指令關鍵字（`老師`、`老師列表`、`名單`、`help`、`說明`、`?`、`選單`）：回傳全部 21 位老師名單與著作數摘要文字，附帶 `quickReply`。
    - 一般查詢（`text` 或 `postbackData` 解析如 `teacher=高維奇` / `q=高維奇`）：
      - 找不到（`total === 0`）：回傳友善提示文字訊息 + `quickReply` 熱門老師按鈕。
      - 找到（`total >= 1`）：回傳 `[ summaryTextMessage, flexCarouselMessage ]`（最後一則帶 `quickReply`）。
        - Flex Bubble 結構：`type: "bubble"`, `hero`（`type: "image"`, `url: book.cover`, `size: "full"`, `aspectRatio: "3:4"`, `aspectMode: "cover"`, `action: { type: "uri", label: "查看書籍", uri: book.url }`）, `body`（考試與系列標籤、粗體書名 `wrap: true`、`👤 師資`、出版與品號、`會員價 NT$...` 與 `定價 NT$...`）, `footer`（`前往購課館` URI 按鈕 + `同師資著作` message 按鈕）。
- `handleWebhookEvents(events: Array<object>, options?: { channelAccessToken?: string, dryRun?: boolean, fetchImpl?: typeof fetch }): Promise<{ handled: number, replies: Array<object> }>`
  - 若 `events` 為空陣列 `[]`（LINE Console Verify 探測）：回傳 `{ handled: 0, replies: [] }`。
  - 逐一處理 `follow`、`message`（`message.type === 'text'`）、`postback` 事件；忽略無 `replyToken` 或其他類型事件。
  - 若 `options.dryRun === true` 或未提供 `channelAccessToken`：不發外部請求，紀錄 `{ replyToken, messages, delivered: false, mode: "dry-run" }`。
  - 否則呼叫 `(options.fetchImpl || globalThis.fetch)("https://api.line.me/v2/bot/message/reply", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + channelAccessToken }, body: JSON.stringify({ replyToken, messages }) })`，紀錄 `{ replyToken, messages, delivered: res.ok, status: res.status, mode: "live" }`。

### 2.3 `server.mjs` 與 `package.json`（由 `t8` 實作）
- `package.json`：`"type": "module"`, `"scripts": { "start": "node server.mjs", "test": "node --test tests/*.test.mjs" }`。
- `server.mjs` 匯出 `createAppServer(customConfig = {})`：
  - 支援啟動時自動載入根目錄 `.env`（若存在且不覆蓋既有 `process.env`）。
  - `customConfig` 可覆寫 `{ channelSecret, channelAccessToken, dryRun, allowUnsignedDev, fetchImpl }` 供自動化測試注入！
  - 路由契約：
    - `GET /api/health` -> `200` JSON `{ ok: true, bookCount: 28, teacherCount: 21, lineConfigured: { hasSecret: boolean, hasAccessToken: boolean }, dryRun: boolean }`
    - `GET /api/books` -> `200` JSON：`?q=...` 回傳 `{ ok: true, ...searchBooks(q) }`；無 `q` 時回傳 `{ ok: true, total: 28, books: getAllBooks(), teachers: getTeacherDirectory() }`
    - `POST /webhook/line` -> 讀取原始 `Buffer` body：
      - 若未設定 `channelSecret` 且 `!allowUnsignedDev` -> 回傳 `503` `{ ok: false, error: "LINE_CHANNEL_SECRET not configured" }`
      - 若設定了 `channelSecret`，驗證 `req.headers['x-line-signature']`，失敗回傳 `401` `{ ok: false, error: "Invalid LINE signature" }`
      - 解析 JSON body，呼叫 `handleWebhookEvents(body.events || [], ...)`，回傳 `200` `{ ok: true, handled, replies }`
    - `POST /api/line/simulate` -> 讀取 JSON `{ text, eventType, postbackData }`，呼叫 `buildReplyMessagesForInput`，回傳 `200` `{ ok: true, messages, matched }`
    - `GET /`, `GET /index.html`, `GET /admin`, `GET /admin.html`, `GET /line-simulator.html`, `GET /books-data.json`, `GET /styles/ivy-theme.css` -> 安全靜態檔案服務（嚴格限制在 `STATIC_FILES` 白名單，防止 `..` 路徑穿越，未列出者回 `404`）。
  - 當直接以 `node server.mjs` 執行時，監聽 `Number(process.env.PORT) || 3000`。

### 2.4 `line-simulator.html`（由 `t7` 實作）
- 雙欄響應式介面：
  - 左欄：LINE 官方帳號聊天室模擬器（聊天氣泡、橫向捲動 **Flex Message Carousel** 書籍卡片渲染、可點擊的 **Quick Reply** 膠囊列、輸入框送出查詢至 `POST /api/line/simulate`）。
  - 右欄：Webhook 連線健檢狀態（讀取 `GET /api/health`）、一鍵測試按鈕（`歡迎訊息`、`老師列表`、`高維奇`、`時旭`、`童律師`、`松阪 微晟`、`高普考`、`查無測試`）與即時 LINE Reply JSON Payload 檢視器。
- 所有動態渲染字串務必做 HTML escape 防止 XSS。

---

## 3. UI 改版與管理功能補充契約（2026-12 更新）

> 規格來源：`UI_REDESIGN_PLAN.md`（參考 `ivy.com.tw` 常春藤書城視覺）

### 3.1 共用設計系統 `styles/ivy-theme.css`（由 `t13` 實作）
- 靜態路由：`GET /styles/ivy-theme.css` → `200 text/css; charset=utf-8`（`server.mjs` `STATIC_FILES` 白名單）。
- 色彩 Token：`--ivy-teal:#00ADA9`（主色）、`--ivy-teal-hover:#008F8B`、`--ivy-teal-soft:#E6F7F6`、`--ivy-gold:#FFCC4D`、`--ivy-blue:#6E8AE6`、`--ivy-coral:#FF6B57`、`--ivy-price:#FF3F3F`、`--ivy-gradient:linear-gradient(90deg,#00B5A5 0%,#5B8FD9 100%)`、`--ivy-bg-white:#FFFFFF`、`--ivy-bg-band:#F5F6F8`、`--ivy-border:#E8ECEF`、`--ivy-ink:#222222`、`--ivy-muted:#64748B`。
- 元件類別：`.ivy-promo-bar`（頂部公告列）、`.ivy-header`＋`.ivy-circle-btn`（純白頁首與圓形行動鈕）、`.ivy-nav`＋`.ivy-nav-item`＋`.ivy-nav-pill`（單行導覽）、`.ivy-hero-grid`（雙欄橫幅）、`.ivy-quick-grid`（快速分類格）、`.ivy-tabs`＋`.ivy-book-grid`/`.ivy-book-card`（分頁書展）、`.ivy-gradient-band`（名師漸層區）、`.ivy-btn*`/`.ivy-pill`/`.ivy-tag`、`.ivy-card`/`.ivy-table`、`.ivy-json-viewer`、`.ivy-chat-*`、`.ivy-footer`、`.ivy-float-helper`，並含 1100/860/640/420px 響應式斷點。

**設計系統說明**：

**字體與排版**：`Noto Sans TC`（中文）+ `Inter`（數字與英文），`font-variant-numeric: tabular-nums`。區塊大標 `22–26px / 700`（主色 `#00ADA9`）、書名 `15px / 700`（兩行截斷 `-webkit-line-clamp: 2`）、會員價 `17px / 700`（`#FF3F3F`）、折扣膠囊 `11px / 700`（紅底白字圓角）。

**8 層電商書城架構**：
1. 頂部細公告列（`.ivy-promo-bar`）：`#00ADA9` 全寬，右側關閉 `×`。
2. 純白電商頁首（`.ivy-header`＋`.ivy-circle-btn`）：logo、統一搜尋條、兩枚圓形行動按鈕（後台管理金、LINE 模擬器藍）。
3. 單行主導覽列（`.ivy-nav`＋`.ivy-nav-item`＋`.ivy-nav-pill`）：置中文字分頁，帶珊瑚紅小氣泡標籤。
4. 雙欄大型行動橫幅（`.ivy-hero-grid`）：左湖水綠「名師著作總覽」卡、右暖金「LINE Bot 找書模擬器」卡。
5. 4×2 快速分類圖示格（`.ivy-quick-grid`）：`44×44` 圖示＋粗標題＋單行副標。
6. 分頁書展區（`.ivy-tabs`＋`.ivy-book-grid`＋`.ivy-book-card`）：底線分頁＋老師快速點選列＋3:4 書卡網格（封面角標、會員價紅粗體、`9折` 折扣膠囊、定價刪除线）。
7. 湖水綠→藍紫全寬漸層區（`.ivy-gradient-band`）：熱門名師白卡。
8. 簡潔頁尾（`.ivy-footer`）＋右下角懸浮小幫手（`.ivy-float-helper`）。

### 3.2 三頁統一導覽與安全規範

三頁（`index.html`、`admin.html`、`line-simulator.html`）共用相同版型骨架：公告列 → 純白頁首（logo＋圓形鈕）→ 單行導覽（active 態＋小氣泡）→ 內容 → 頁尾。

| 頁面 | 品牌標 | 導覽項目 | 行動按鈕 | 角標（`ivy-nav-pill`） |
| :--- | :--- | :--- | :--- | :--- |
| 前台 `index.html` | 知識達 · MBA 網路書城 | 全部書目 / 公職考用書 / 證照考用書 / 依老師分組 / LINE 模擬器 / 后台管理 | 後台管理（金 #FFCC4D）、LINE 模擬器（藍 #6E8AE6） | `28本`、`LINE串接` |
| 後台 `admin.html` | 知識達 · DEPEND ON TEACHER BOOKS | 全部書目 / 後台管理（active）/ LINE 模擬器 | 後台管理（金）、LINE 模擬器（藍） | `ADMIN` |
| LINE 模擬器 `line-simulator.html` | 知識達 · DEPEND ON TEACHER BOOKS | 全部書目 / 後台管理 / LINE 模擬器（active） | 後台管理（金）、LINE 模擬器（藍） | `LIVE` |

- **Logo**：永遠連結至首頁 `/`；前台標 `知識達 / MBA 網路書城`，後台與模擬器標 `知識達 / DEPEND ON TEACHER BOOKS`。
- **行動按鈕**：`後台管理`（溫暖金 `#FFCC4D`）與 `LINE 模擬器`（藍紫 `#6E8AE6`）兩枚圓形圖示＋文字按鈕，置於頁首右側。
- **主導覽列**：置中文字分頁；當前項目底線 `#00ADA9`、文字湖水綠，並在右上角顯示對應角標。
- **頁尾**：三頁共用 `ivy-footer`（純白、左側版權資訊、右側導覽連結）。
- **安全規範**：動態 URI／圖片一律經 `safeUrl()` 白名單（僅 `http(s)://`）；動態文字一律 `esc()` 或 `textContent`，禁止未跳脫字串進入 `innerHTML`/`href`/`src`。

### 3.3 管理 API（`server.mjs`，僅限 loopback）
- 允許來源：`127.0.0.1`、`::1`、`::ffff:127.0.0.1`；非本機一律 `403 { ok:false, error:"Forbidden: loopback only" }`。
- `GET /api/admin/status` → `200 { ok:true, uptimeSec, port, bookCount, teacherCount, lineConfigured:{hasSecret,hasAccessToken}, dryRun, endpoints:["/","/admin","/line-simulator.html","/api/health","/api/books","/api/line/simulate","/webhook/line"] }`（支援 HEAD）。
- `POST /api/admin/config` → body `{ channelSecret?, channelAccessToken?, dryRun? }`：
  - 值含 `\r`/`\n`/`\0` → `400`（防 `.env` 注入）；`dryRun` 僅接受 boolean。
  - 通過後更新記憶體 `config` 並原子寫回專案 `.env`（tmp+rename，保留其他行），回傳 `200 { ok:true, updated, ...status }`。
- 靜態白名單另含 `/admin`、`/admin.html` → `admin.html`。

### 3.4 一鍵啟用與常駐（`scripts/`、`systemd/`，由 `t13` 實作）
- `scripts/start-all.sh [--open]`：確保 `.env` 存在（缺則複製 `.env.example`）→ `systemctl --user daemon-reload` → `enable --now`＋`restart` → 輪詢 `/api/health` ≤30s → 列出全部端點網址；`--open` 以 `xdg-open` 開啟 `/` 與 `/admin`。
- `scripts/stop-all.sh`、`scripts/status.sh`；`systemd/mba-web01.service`（`PORT=3000`、`Restart=on-failure`），安裝於 `~/.config/systemd/user/`；桌面啟動器 `~/.local/share/applications/mba-web01.desktop`。
- `package.json` scripts：`up`、`up:open`、`down`、`status`。

### 3.5 靜態路由白名單最終清單
`/`、`/index.html`、`/admin`、`/admin.html`、`/line-simulator.html`、`/books-data.json`、`/styles/ivy-theme.css`；其餘一律 `404`，並拒絕 `//` 開頭路徑。
