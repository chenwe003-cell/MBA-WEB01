# TEST_REPORT.md — MBA-Web01 自動化測試報告

> 測試執行者：t15 (QA-Junie)，Wave 2 AI Concierge、跨雲備援、聊天紀錄與主題分析 QA
> 測試檔案：`tests/webhook.test.mjs`
> 執行環境：Node.js v26+，零外部套件（`node:test` + `node:assert/strict`）
> 日期：2026-12-03

## 執行指令

```bash
npm test        # 實際執行：node --test tests/*.test.mjs
```

## 結果摘要（Wave 2 AI Concierge／跨雲模型備援／聊天紀錄與主題分析 QA）

| 項目 | 數值 |
| :--- | :--- |
| 測試總數 | 48 |
| 通過 | 48 |
| 失敗 | 0 |
| 略過／取消 | 0 |
| 耗時 | 4,826.361 ms（duration_ms 4826.361195） |
| 結論 | **PASS — 全部測試通過** |

前一輪（Stage 3）：29/29 通過，5,551.382 ms。

## 既有修復測試背景（Stage 3，依據 REVIEW_REPORT.md）

| 發現 | 修復位置 | 對應測試 |
| :--- | :--- | :--- |
| F-01 超大 body → ECONNRESET | `server.mjs`：Content-Length 提早 413 + 串流超限 reject `statusCode:413`（不再 `req.destroy()`，改為 discard 剩餘資料後正常回應） | G-03 |
| F-02 缺安全標頭 | `server.mjs`：`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: no-referrer` 套用於 JSON 與靜態回應 | F-02/F-03/F-04 測試 |
| F-03 `//host` 誤解析 | `server.mjs`：`req.url.startsWith('//')` → 404 | 同上 |
| F-04 HEAD 探活 404 | `server.mjs`：GET 路由支援 HEAD，`headOnly` 只送標頭不送 body | 同上 |
| G-01 簽章單元測試缺口 | `tests/webhook.test.mjs` | G-01 測試（9 種畸形輸入 + 2 種合法） |
| G-02 fetch 拋錯路徑 | `tests/webhook.test.mjs` | G-02 測試 |
| G-03 >1MB body | `tests/webhook.test.mjs` | G-03 測試（Content-Length 路徑 ×2 endpoint + chunked 串流路徑） |

> F-06（Reply API 無逾時）由 t6 於 `src/lineHandler.mjs` 以 `AbortSignal.timeout(LINE_REPLY_TIMEOUT_MS)` 修復；Stage 3 與本輪測試均確認整合無迴歸。

## 測試項目明細（48 項）

### 1. HMAC-SHA256 簽章驗證（5 項）
- 正確簽章 + 空 events → `200`，`handled:0`、`replies:[]`
- 遺漏 `x-line-signature` → `401` `{ ok:false, error:"Invalid LINE signature" }`
- 錯誤簽章 → `401`
- 未設 `channelSecret` 且未允許 unsigned → `503` `LINE_CHANNEL_SECRET not configured`
- 未設 secret 但 `allowUnsignedDev:true` → `200`

### 2. LINE Console Verify（1 項）
- `POST /webhook/line` body `{ events: [] }` → `200`，`handled:0`、`replies:[]`

### 3. 書籍／老師搜尋與事件（7 項）
- `/api/books?q=`：高維奇→4 本、時旭→3 本、童律師→2 本、松阪 微晟→1 本（含 `matchedTeacher` 驗證）
- 查無關鍵字 `查無關鍵字XYZ` → `total:0`、`books:[]`
- 模組層：`getAllBooks()=28`、`getTeacherDirectory()=21`、空查詢回 28 本
- 指令關鍵字（老師列表／老師／名單／help／?／選單）→ `matched.type:'command'` + 文字訊息 + quickReply
- Webhook `follow` 事件 → 歡迎訊息；`postback`（`teacher=高維奇` URL-encoded）→ summary + flex carousel，`handled:2`
- 無 `replyToken` 及不支援事件類型 → 忽略，`handled:0`，不呼叫外部 API
- `message`/`text` 事件 → 正常回覆（時旭 3 本）

### 4. LINE 規格硬性上限（1 項，涵蓋 8 種輸入情境）
- `messages` ≤ 5、Flex carousel `contents` ≤ 10 bubble、`quickReply.items` ≤ 13、`action.label` ≤ 20 字元、`altText` ≤ 400 字元
- 涵蓋：follow、老師列表、各老師查詢、高普考（18 本→carousel 截斷）、查無結果、空字串、postback

### 5. Mock LINE Reply API（2 項）
- 注入 `fetchImpl` spy：驗證 `POST https://api.line.me/v2/bot/message/reply`、`Authorization: Bearer <token>`、`Content-Type: application/json`、body 含 `replyToken` 與 `messages`（1–5 則）；回應 `delivered:true, mode:'live'`
- `dryRun:true`：不發外部請求，`delivered:false, mode:'dry-run'`

### 6. API 路由與靜態檔案（9 項）
- `GET /api/health` → `ok:true, bookCount:28, teacherCount:21, lineConfigured, dryRun`
- `GET /api/admin/status` → `200`，驗證管理狀態欄位、目前 port、設定狀態與端點清單
- `GET /api/books`（無 q）→ `total:28, books[28], teachers[21]`
- `POST /api/line/simulate` `{text:'童律師'}` → `matched.total:2` + messages
- `/api/line/simulate` 非法 JSON → `400`
- 靜態：`/`、`/index.html`、`/admin`、`/line-simulator.html`（text/html）、`/books-data.json`（application/json，28 筆）、`/styles/ivy-theme.css`（text/css）→ `200`
- raw socket 直接送出原始 request-target：`/../package.json`、`/books-data.json/../server.mjs`、`/%2e%2e%2fpackage.json` → `404 Not found`（不經 `fetch()` URL 正規化）
- 路徑穿越與非白名單 → `404`：`/../package.json`、`/..%2f`、`/%2e%2e/`、`/books-data.json/../server.mjs`、`/server.mjs`、`/src/bookSearch.mjs`、`/.env`、不存在檔案、`/favicon.ico`
- 未知 API 路由 `/api/nonexistent` → `404`

### 7. 審查修復對應測試（4 項，Stage 3 新增）
- **G-01** `verifyLineSignature` 直接單元測試：合法簽章（string/Buffer）→ `true`；9 種畸形輸入（缺/空/非 base64/長度不符 ±1/多位元組/缺 secret/錯 secret）→ 全部 `false` 且 `doesNotThrow`
- **G-02** `fetchImpl` 拋 `Error` → webhook 仍 `200`，`replies[0]` 為 `delivered:false, status:0, mode:'live'` 且含 `error` 欄位與 messages
- **G-03** >1MB body：`/api/line/simulate` 與 `/webhook/line`（Content-Length 路徑）→ `413 {ok:false,error:"Payload too large"}`；chunked 無 Content-Length 串流超限 → `413`
- **F-02/F-03/F-04**：JSON 與靜態回應含 `X-Content-Type-Options: nosniff`；`HEAD /api/health` 與 `HEAD /index.html` → `200` 且空 body；`GET //server.mjs` → `404`

### 8. AI Concierge 混合路由與記憶（10 項，本輪新增）
- 快速通道：高維奇與老師列表皆走 `fast-path`，不呼叫 LLM；Flex 購書連結帶 `utm_source=line_bot&utm_medium=quick_menu`
- Gemini Function Calling：mock `search_books` 工具呼叫後收到工具結果，回覆 `[AI 文字, Flex 輪播]`，輪播連結帶 `utm_medium=ai_chat`
- Gemini 閒聊未呼叫工具時僅回覆 AI 文字，不產生 Flex 書卡
- 同一 `userId` 的後續請求包含先前 user/model 訊息；`resetSession:true` 清除指定對話記憶
- `chatSession` 超過 `DEFAULT_TTL_MS`（30 分鐘）後清除過期 session
- 自然語言 webhook 以 mock 驗證 `POST https://api.line.me/v2/bot/chat/loading/start`、Bearer token 與 `chatId`/`loadingSeconds` body
- 無 LLM API key 時不呼叫 fetch 並降級到既有搜尋；Gemini fetch 拋錯時仍回傳 fallback，不使模擬 API 失敗
- `/api/admin/status` 與成功的 `/api/admin/config` 回應均驗證不包含明文測試 API key

### 9. Gemini 模型池自動切換與 thought 過濾（3 項，本輪新增）
- 每項測試開始前呼叫 `resetModelPoolState()`，避免共享模型狀態造成測試相依
- 模型池第一模型回 `429` 後自動切換第二模型成功；驗證 `modelUsed`、`attemptedModels`、呼叫順序與第一模型進入冷卻
- Gemini 回應含 `thought:true` 思考文字與正常文字時，驗證 LINE Reply payload 僅包含正常文字
- `/api/admin/status` 的 `aiConfigured.modelPool` 確認六個模型及指定優先順序

### 10. NVIDIA 跨供應商備援與金鑰遮罩（2 項，本輪新增）
- 每項測試開始前呼叫 `resetModelPoolState()`，避免共享模型狀態造成測試相依
- 模擬六個 Google 模型依序回 `429`，驗證接續呼叫 NVIDIA NIM `https://integrate.api.nvidia.com/v1/chat/completions`、使用 `Authorization: Bearer <nvidiaApiKey>`，並由 `nvidia/nemotron-3.5-super-vl-120b-a12b` 成功回覆
- `/api/admin/status` 的 `aiConfigured.hasNvidiaKey` 是布林值且為 `true`；序列化回應不得含明文 NVIDIA API key

### 11. 學員聊天紀錄與來源篩選（2 項，本輪新增）
- 有效簽章 webhook 訊息會建立 `source=webhook` 紀錄；驗證 `userIdMasked`、`route`、`replyPreview`、`latencyMs`，且 JSON 不含明文 user ID、channel secret、channel access token 或 reply token
- `POST /api/admin/chat-logs/clear` 清除紀錄後查詢為空；模擬器訊息記為 `source=simulate`，`source=webhook` 不混入，而 `source=all` 包含該紀錄

### 12. Topic Insights 主題分析（2 項，本輪新增）
- 以不動產、高普考、老師查詢 postback 與閒聊提問建立四種主題紀錄；`GET /api/admin/chat-topics?source=simulate` 驗證 `total=4`、各主題 `count=1`／`percent=25`，及每類 `topQuestions`
- `GET /api/admin/chat-logs?source=simulate&topic=...` 僅回傳指定主題對話，並驗證同時附帶包含四筆紀錄之 `topicSummary`

## 備註
- 測試以 ephemeral port（`listen(0)`）啟動 `createAppServer`，每個測試獨立 server instance 並於結束時關閉。
- 簽章測試使用 `computeLineSignature` 對原始字串計算 HMAC-SHA256 Base64，與 server 端 raw body 驗證一致。
- 本輪執行 `npm test`：48 項通過、0 失敗／略過／取消，exit code `0`，總耗時 `4826.361195 ms`。
- AI/LINE 網路呼叫全由 mock `fetchImpl` 處理，未發出真實外部請求。
- 管理設定遮罩測試會暫時更新 `.env`，並在測試結束時還原原始內容；模型池、Gemini、NVIDIA 與 LINE 請求均由 mock `fetchImpl` 處理，未發出真實外部請求。本輪僅修改 `tests/webhook.test.mjs` 與本報告，未修改應用程式原始碼。
