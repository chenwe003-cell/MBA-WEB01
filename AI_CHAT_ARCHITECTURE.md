# MBA-Web01 智能客服升級規格書（混合路由 ＋ LLM Function Calling）

> 專案管理協調：`PM-Antigravity (t3)`  
> 目標：將「知識達依老師找書」升級為「**規則快速通道 ＋ LLM Function Calling 工具呼叫**」混合式 AI 客服，支援多輪對話記憶、嚴格防幻覺查書推薦、LINE Loading Animation 與 UTM 來源追蹤。  
> 執行環境：Node.js v26+（**零外部 npm 套件**，全部使用內建 `fetch`、`crypto`、`http`、`node:test`）

---

## 1. 團隊分工與檔案所有權（零衝突分權）

| 階段 | 終端機 | 工程師 | 唯一負責檔案 | 任務摘要 |
| :--- | :--- | :--- | :--- | :--- |
| **Wave 1** | `t11` | **Backend-CodeBuddy** | `src/bookSearch.mjs`<br>`src/chatSession.mjs`<br>`src/aiConcierge.mjs`<br>`src/lineHandler.mjs` | 結構化查書函式、多輪對話記憶（30m TTL / 近 8 輪）、LLM Function Calling（支援 Gemini & OpenAI-compatible）、混合路由、LINE Loading Animation、Flex UTM 追蹤參數 |
| **Wave 1** | `t13` | **Fullstack-Devin** | `server.mjs`<br>`admin.html`<br>`line-simulator.html`<br>`.env.example` | 載入 LLM 環境變數、擴充 `/api/admin/status` 與 `/api/admin/config`（線上設定 LLM Provider / API Key / Model / Base URL）、Webhook 非同步模式與模擬器支援 `userId` / 清除記憶、更新後台與模擬器 UI |
| **Wave 2** | `t15` | **QA-Junie** | `tests/webhook.test.mjs`<br>`TEST_REPORT.md` | 補齊混合路由、Mock Gemini/OpenAI Function Calling、閒聊不推銷、多輪記憶 TTL、Loading Animation、UTM 參數與降級容錯測試，執行 `npm test` 100% 通過 |
| **Wave 2** | `t14` | **Review-CommandCode** | `AI_REVIEW_REPORT.md` | 獨立審查 API Key 遮罩、工具迴圈上限、Prompt Injection／XSS 防護、URL/UTM 安全與錯誤處理 |
| **Wave 2** | `t16` | **Docs-Hermes** | `README.md`<br>`LINE_SETUP.md` | 補充 AI 客服設定說明（Gemini API Key 申請與 `/admin` 設定、混合路由說明） |

---

## 2. 系統介面契約（Contracts）

### 2.1 `src/bookSearch.mjs` 擴充（`t11`）
保留原有 `getAllBooks()`, `getTeacherDirectory()`, `searchBooks(query)`，新增：
- `getBookById(bkid: string): Book | null`
- `searchBooksStructured(params = { keyword?, teacher?, subject?, exam_type?, series?, max_price?, limit? }): { books: Book[], total: number }`
  - 支援多條件交集篩選（`teacher`、`exam_type`、`series`、`max_price` 篩選 `memberPrice <= max_price`、`subject`/`keyword` 模糊比對）。
  - 預設 `limit = 5`（最多回傳 10 本），依相關度排序。

### 2.2 `src/chatSession.mjs`（`t11`）
多輪對話記憶（依 `userId` 儲存於記憶體）：
- `DEFAULT_TTL_MS = 30 * 60 * 1000`（30 分鐘過期）
- `MAX_TURNS = 8`（保留最近 8 輪 = 16 則訊息）
- `MAX_SESSIONS = 500`（LRU 淘汰）
- 匯出：
  - `getSession(userId, nowMs?)` -> `{ userId, history: Array<{ role: 'user'|'assistant', text: string, ts: number }>, lastBooks: Book[], updatedAt: number }`
  - `appendTurn(userId, userText, assistantText, recommendedBooks = [], nowMs?)`
  - `clearSession(userId)`
  - `pruneExpiredSessions(nowMs?)`

### 2.3 `src/aiConcierge.mjs`（`t11`）
匯出：
- `SYSTEM_PROMPT`（繁體中文客服角色設定：親切專業、一般閒聊不呼叫查書工具、出現選書／備考／預算／比較意圖時呼叫 `search_books` / `get_book_detail` / `list_teachers`、**嚴格防幻覺：只能推薦工具實際回傳的書籍，不得編造書名、價格或連結**；若查無資料則引導換關鍵字或輸入「老師列表」；回覆簡潔 120–220 字內適合手機 LINE 閱讀）。
- `TOOL_SCHEMAS`（`search_books`, `get_book_detail`, `list_teachers` 的標準 JSON Schema）。
- `isFastPathQuery(text: string): boolean`：
  - 命中以下任一即走「規則快速通道（0 延遲、0 Token）」：
    - 既有指令（`老師`、`老師列表`、`名單`、`help`、`說明`、`?`、`選單`）
    - 精確命中任一位老師姓名（忽略空白大小寫，如 `高維奇`、`時旭`、`童律師`、`松阪 微晟`）
    - 精確命中任一考試／分類／系列名稱（`高普考`、`不動產經紀人`、`地政士`、`公職考用書`、`證照考用書`、`圖說關聯記憶`、`一本通完勝`、`狂作題本`、`決戰30天`、`學霸筆記書`）
    - 精確命中品號（如 `68MG100102`）
- `runAiConcierge({ userId, text, llmConfig, fetchImpl })`：
  - `llmConfig`: `{ provider: 'gemini' | 'openai', apiKey, model, baseUrl, timeoutMs }`
    - 預設 `provider = 'gemini'`、`model = 'gemini-2.5-flash'`
  - 若 `!llmConfig?.apiKey`：直接回傳 `{ ok: false, mode: 'no-llm-key', replyText: '', recommendedBooks: [], usedTools: [] }`（由 `lineHandler` 優雅降級至既有關鍵字檢索）。
  - **工具呼叫迴圈上限**：最多執行 `MAX_TOOL_ROUNDS = 3` 輪，每次 `fetch` 帶 `AbortSignal.timeout(timeoutMs || 12000)`。
  - 若呼叫失敗（網路／429／500／timeout）：不拋未捕獲例外，回傳 `{ ok: false, mode: 'llm-error', error, replyText: '', recommendedBooks: [], usedTools: [] }`，由 `lineHandler` 降級回覆。
  - 若成功：將對話寫入 `chatSession`（含本次推薦的 `recommendedBooks`），回傳 `{ ok: true, mode: 'ai', replyText, recommendedBooks, usedTools }`。

### 2.4 `src/lineHandler.mjs` 升級（`t11`）
- **保留所有既有匯出函式與簽章**（確保原本 29 項測試 100% 向後相容！）：
  `computeLineSignature`, `verifyLineSignature`, `buildReplyMessagesForInput`, `handleWebhookEvents`
- **UTM 追蹤參數**：
  - 新增輔助函式 `appendUtmParams(url, { source = 'line_bot', medium = 'quick_menu' })`，使用 `new URL(url)` 安全附加 `utm_source` 與 `utm_medium`（保留原始 `?BKID=...` 參數）。
  - Flex Carousel 的 `hero.action.uri` 與 `footer` 購買連結皆加上 UTM：快速通道用 `utm_medium=quick_menu`，AI 推薦用 `utm_medium=ai_chat`。
- **LINE Loading Animation**：
  - 匯出 `sendLoadingAnimation(chatId, options = { channelAccessToken, loadingSeconds: 15, fetchImpl })`：呼叫 `POST https://api.line.me/v2/bot/chat/loading/start`（僅在 live 模式且有 `chatId` 與 `channelAccessToken` 時發送，失敗只忽略不中斷主流程，帶 `AbortSignal.timeout(3000)`）。
- **混合路由（`buildHybridReplyMessages({ text, eventType, postbackData, userId, llmConfig, fetchImpl })`）**：
  - `follow`、`postback`、或 `isFastPathQuery(text)` → 走原本 `buildReplyMessagesForInput`（`route: 'fast-path'`，0 LLM 呼叫！）。
  - 其他自然語言文字：
    - 呼叫 `runAiConcierge({ userId, text, llmConfig, fetchImpl })`。
    - 若 `mode === 'ai'`：
      - 若 `recommendedBooks.length > 0` → 組合 `[ aiTextMessage, buildBookCarousel(recommendedBooks, ..., utmMedium='ai_chat') ]`（最後一則附 `quickReply`，嚴守 LINE 上限 `messages <= 5`, `bubbles <= 10`, `quickReply <= 13`）。
      - 若 `recommendedBooks.length === 0`（一般閒聊／概念問答）→ 只回 `[ aiTextMessage ]`（不硬推書卡，可附輕量 `quickReply` 如 `老師列表`）。
    - 若無 LLM key 或 LLM 錯誤 → 自動降級至原有 `buildReplyMessagesForInput` 關鍵字檢索（`route: 'fallback'`）。
- `handleWebhookEvents(events, options)` 支援傳入 `options.llmConfig` 與 `options.enableLoadingAnimation`（預設 live 模式開啟）。

### 2.5 `server.mjs`、`admin.html`、`line-simulator.html` 與 `.env.example`（`t13`）
- `.env.example` 新增：
  - `LLM_PROVIDER=gemini`（可選 `gemini` 或 `openai`）
  - `LLM_API_KEY=`（亦相容 `GEMINI_API_KEY`）
  - `LLM_MODEL=gemini-2.5-flash`
  - `LLM_BASE_URL=`（僅 `openai` 相容端點需要）
- `server.mjs`：
  - `createAppServer(customConfig = {})` 支援注入 `llmConfig`（預設從 `process.env` / `.env` 讀取 `LLM_PROVIDER`, `LLM_API_KEY || GEMINI_API_KEY`, `LLM_MODEL`, `LLM_BASE_URL`）。
  - `GET /api/admin/status` 新增 `aiConfigured: { enabled: boolean, provider, model, hasApiKey: boolean, hasBaseUrl: boolean }`（**嚴禁外洩明文 API Key**）。
  - `POST /api/admin/config` 支援更新 `{ llmProvider?, llmApiKey?, llmModel?, llmBaseUrl? }`（拒絕換行防 `.env` 注入，且回應中**不回傳明文 Key**，僅回布林旗標！）。
  - `POST /api/line/simulate` 支援 `{ text, eventType, postbackData, userId?, resetSession? }`，呼叫 `buildHybridReplyMessages` 並回傳 `{ ok: true, route, mode, usedTools, messages, matched }`！
  - `POST /webhook/line` 支援在 live 模式先驗證簽章後快速回應 `200 OK` 或在 `customConfig.syncWebhook !== false`（測試預設同步等待）下等待完成；確保既有測試全部相容。
- `admin.html`：新增「🤖 AI 智能客服設定（LLM Function Calling）」卡片，可於瀏覽器設定 Provider（Gemini / OpenAI 相容）、API Key、Model 與 Base URL。
- `line-simulator.html`：顯示每則回覆的路由徽章（⚡ 快速通道 / 🤖 AI 對話 / 🔁 降級模式）、顯示呼叫的 Tools、並新增「清除對話記憶」按鈕與自然語言範例測試按鈕（如「準備高普考政治學新手推薦哪本？」、「第二本多少錢？」）。
