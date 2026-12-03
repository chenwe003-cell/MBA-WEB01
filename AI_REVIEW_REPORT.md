# MBA-Web01 AI 智能客服資安與防幻覺審查報告（t14 Review-CommandCode）

> 審查者：`t14` Review-CommandCode  
> 審查日期：2026-12-03  
> 審查範圍：`src/chatSession.mjs`、`src/aiConcierge.mjs`、`src/bookSearch.mjs`、`src/lineHandler.mjs`、`server.mjs`、`admin.html`、`line-simulator.html`  
> 審查性質：**唯讀審查**；本次未修改任何應用程式碼，僅撰寫本報告。  
> 任務來源：PM-Antigravity（`t3`）

---

## 1. 審查結論

| 項目 | 結果 |
| :--- | :--- |
| 阻斷性（Critical / High）缺陷 | **0 件** |
| 中風險（Medium） | **0 件** |
| 低風險（Low） | **2 件** |
| 資訊性（Info） | **3 件** |
| 整體判定 | **Pass（建議 hardening）** |

核心要求均通過：API Key 不外洩、工具呼叫有 `MAX_TOOL_ROUNDS` 上限與逾時保護、LLM 回覆受工具資料與 URL 清洗約束、UTM 建構具協定白名單、前端動態渲染具 HTML escape / `safeUrl` 防護。

---

## 2. 逐項審查結果

### 2.1 API Key 遮罩不外洩 — **通過**

**實作位置**：`server.mjs:50-52,101-106,228-272,274-310,374-381`

| 檢查點 | 結果 | 證據 |
| :--- | :--- | :--- |
| 管理狀態不回傳明文 secret/key | ✅ | `buildStatus()` 僅回傳 `lineConfigured.hasSecret/hasAccessToken` 與 `aiConfigured.hasApiKey/hasBaseUrl/enabled/provider/model`（`server.mjs:288-310`），未包含 `channelSecret`、`channelAccessToken`、`llmConfig.apiKey` 明文。 |
| 管理設定回應遮罩敏感欄位 | ✅ | `SECRET_FIELDS = new Set(['channelSecret','channelAccessToken','llmApiKey'])`；`POST /api/admin/config` 回應 `safeUpdated[field] = SECRET_FIELDS.has(field) ? Boolean(value) : value`（`server.mjs:50-52,374-381`）。 |
| `.env` 寫入防注入 | ✅ | `parseAdminConfig` 拒絕非字串、換行與控制字元（`server.mjs:257-266`）；`updateDotEnvFile` 逐行替換並原子 rename（`server.mjs:190-225`）。 |
| 管理 API 僅限 loopback | ✅ | `/api/admin/status`、`/api/admin/config` 先檢查 `isLoopback(req)`，非本機回 `403`（`server.mjs:180-188,325-328`）。 |
| 前端不回填/不顯示明文 key | ✅ | `admin.html` 儲存成功後清空 `keyInput.value`（`admin.html:923`）；`applyAiStatus` 僅根據 `ai.hasApiKey` 顯示「已設定/未設定」（`admin.html:811-816`）；表單不回填既有憑證（`admin.html:400,457`）。 |
| LLM 請求金鑰使用方式 | ✅ | Gemini 以 `x-goog-api-key` header 傳送；OpenAI 以 `Authorization: Bearer` 傳送（`aiConcierge.mjs:297-305,330-338`）。屬必要傳輸，未寫入回應或前端狀態。 |

**結論**：未發現 API Key / Channel Secret / Access Token 經 API 回應、前端 DOM 或日誌字串外洩的路徑。

---

### 2.2 工具呼叫 `MAX_TOOL_ROUNDS` 上限與無限迴圈防護 — **通過**

**實作位置**：`aiConcierge.mjs:20-31,207-247,456-539`

| 檢查點 | 結果 | 證據 |
| :--- | :--- | :--- |
| LLM/工具迴圈上限 | ✅ | `export const MAX_TOOL_ROUNDS = 3`（`aiConcierge.mjs:21`）；OpenAI 與 Gemini 分支皆為 `for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1)`（`aiConcierge.mjs:466,505`）。 |
| 單輪工具呼叫數限制 | ✅ | `MAX_TOOL_CALLS_PER_ROUND = 4`，每輪 `calls.slice(0, MAX_TOOL_CALLS_PER_ROUND)`（`aiConcierge.mjs:30,470,517-519`）。 |
| 無工具呼叫時收斂 | ✅ | 若 `!calls.length`，取文字回覆後 `break`（`aiConcierge.mjs:472-475,518-521`）。 |
| 工具執行錯誤不拋出至迴圈外 | ✅ | `executeTool` 永不拋錯，未知工具回 `{ ok:false, error:'unknown_tool' }`，查無書籍回 `book_not_found`（`aiConcierge.mjs:202-247`）。 |
| 回傳書籍數上限 | ✅ | `MAX_TOOL_BOOKS = 10`；搜尋工具與 book 收集皆受上限控制（`aiConcierge.mjs:29,440-447,552`）。 |

**結論**：工具呼叫有明確輪次上限、單輪呼叫上限與結果數量上限，不會因模型持續要求工具而無限迴圈。

---

### 2.3 `AbortSignal.timeout` 與逾時保護 — **通過**

**實作位置**：`aiConcierge.mjs:24-25,309,344,428-431`、`lineHandler.mjs:15-16,436,609`、`server.mjs:120-162`

| 位置 | 逾時 | 結果 |
| :--- | :--- | :--- |
| Gemini generateContent | `AbortSignal.timeout(timeoutMs)`，預設 `DEFAULT_TIMEOUT_MS=12000`（`aiConcierge.mjs:24-25,309,428-431`） | ✅ |
| OpenAI chat completions | `AbortSignal.timeout(timeoutMs)`（`aiConcierge.mjs:344,428-431`） | ✅ |
| LINE loading animation | `AbortSignal.timeout(LINE_LOADING_TIMEOUT_MS=3000)`（`lineHandler.mjs:16,436`） | ✅ |
| LINE reply API | `AbortSignal.timeout(LINE_REPLY_TIMEOUT_MS=8000)`（`lineHandler.mjs:15,609`） | ✅ |
| HTTP body 讀取 | `readRawBody` 有 1MB 上限，超限 reject 並標記 `statusCode=413`；另有 `Content-Length` 提前拒絕（`server.mjs:108-162`） | ✅ |

**結論**：外部 LLM / LINE API 呼叫與請求 body 讀取均具逾時或大小限制，符合防懸置要求。

---

### 2.4 Strict Grounding 防編造書單 — **通過**

**實作位置**：`aiConcierge.mjs:35-65,183-199,362-385,436-579`、`lineHandler.mjs:455-520`

| 檢查點 | 結果 | 證據 |
| :--- | :--- | :--- |
| System Prompt 明確禁止幻覺 | ✅ | 「只能推薦工具實際回傳的書籍；不得自行編造書名、作者、價格、品號、折扣或連結」「不確定時先呼叫工具」等規則（`aiConcierge.mjs:44-60`）。 |
| 工具資料來源受限 | ✅ | `executeTool` 僅呼叫 `searchBooksStructured`、`getBookById`、`getTeacherDirectory`，資料來自本地 `books-data.json` 載入結果（`aiConcierge.mjs:207-247`）。 |
| 不回傳可被模型濫用的 URL 欄位 | ✅ | `compactBook` 刻意不回傳 `cover/url`（`aiConcierge.mjs:183-199`），降低模型自行拼連結風險。 |
| 回覆文字清洗 | ✅ | `sanitizeReplyText` 移除 `https?://` URL、控制字元、粗體 Markdown，並截斷至 1200 字（`aiConcierge.mjs:362-375`）。 |
| 推薦書卡只來自工具結果 | ✅ | `recommendedBooks` 由 `collect()` 從工具回傳 books 建立；AI 路由僅在 `books.length > 0` 時附加 Flex carousel（`aiConcierge.mjs:436-447,552-558`；`lineHandler.mjs:482-494`）。 |
| 空回覆/錯誤降級 | ✅ | LLM 空回覆且無書時回 `llm-error`；無 key 或 LLM 失敗時 `buildHybridReplyMessages` 降級為既有關鍵字檢索（`aiConcierge.mjs:559-568`；`lineHandler.mjs:511-519`）。 |
| 多輪追問上下文受控 | ✅ | `buildContextNote` 僅注入上一輪 `lastBooks` 的有限欄位（title/bkid/memberPrice）；`appendTurn` 保存最近 8 輪與最多 10 本 lastBooks（`aiConcierge.mjs:387-394,571`；`chatSession.mjs:84-114`）。 |

**結論**：系統具備「提示詞約束 + 工具資料白名單 + 不回傳 URL 欄位 + 輸出 URL 清洗 + 僅工具結果產卡」的多層防幻覺設計。模型仍可能產生不精確自然語言，但無法透過工具結果外的書籍資料產生購書卡片。

---

### 2.5 UTM URL 建構安全 — **通過**

**實作位置**：`lineHandler.mjs:130-158,169-235`

| 檢查點 | 結果 | 證據 |
| :--- | :--- | :--- |
| 只允許 http/https | ✅ | `new URL(raw)` 後拒絕非 `http:`/`https:`，回傳空字串（`lineHandler.mjs:141-148`）。 |
| 不可解析 URL 安全失敗 | ✅ | `try/catch` 解析失敗回傳空字串（`lineHandler.mjs:142-146`）。 |
| UTM 參數以 URL API 寫入 | ✅ | 使用 `parsed.searchParams.set('utm_source', ...)` / `set('utm_medium', ...)`，不做字串拼接注入（`lineHandler.mjs:153-157`）。 |
| 購買連結使用方式 | ✅ | `buildBookBubble` 使用 `appendUtmParams(book.url, { medium: utmMedium }) || book.url` 作為 hero/footer URI（`lineHandler.mjs:169-235`）。 |

**補充驗證**：

```text
appendUtmParams('javascript:alert(1)') => ''（空字串）
appendUtmParams('https://example.com/book?id=1') => https://example.com/book?id=1&utm_source=line_bot&utm_medium=quick_menu
appendUtmParams('data:text/html,<h1>x</h1>') => ''（空字串）
appendUtmParams('//evil.com/a') => ''（空字串）
```

**結論**：UTM 建構本身安全。`|| book.url` fallback 目前依賴書籍資料為可信靜態資料；見 F-01。

---

### 2.6 DOM XSS 防護（admin / simulator）— **通過**

**實作位置**：`admin.html:565-570,648-770,965-973,1010-1019,1125-1157`；`line-simulator.html:419-430,464-483,511-552,605-652,741-751`

#### admin.html

| Sink / 模式 | 結果 | 證據 |
| :--- | :--- | :--- |
| HTML escape 函式 | ✅ | `esc()` 轉義 `& < > " '`（`admin.html:566-570`）。 |
| 健康卡模板 | ✅ | `healthCardHtml` 對 `target.id/name/path` 使用 `esc()`（`admin.html:648-658`）。 |
| 動態狀態更新 | ✅ | `timeEl.innerHTML` 使用 `esc(fmtMs(...))`、`esc(status)`；`metaEl.textContent` 寫入額外資訊（`admin.html:677-679`）。 |
| 通知/狀態 HTML | ✅ | `chip()` 對文字 `esc()`；`showNotice` 僅由靜態模板 + `esc()` 組合呼叫；錯誤訊息 `esc(msg)`（`admin.html:757-770,885-893,925-931`）。 |
| 表格渲染 | ✅ | `teacherRowHtml` 對 name/count/exams/title 全部 `esc()`；寬度以數值計算後 `esc(width)`（`admin.html:1076-1098`）。 |
| JSON 檢視 | ✅ | `jsonView.textContent = lastPayloadText`（`admin.html:1012`）。 |
| Quick tags | ✅ | `data-val` 與文字皆 `esc(v)`（`admin.html:965-973`）。 |

#### line-simulator.html

| Sink / 模式 | 結果 | 證據 |
| :--- | :--- | :--- |
| HTML escape / URL 白名單 | ✅ | `esc()` 轉義 HTML；`safeUrl()` 僅允許 `http/https`（`line-simulator.html:420-430`）。 |
| 訊息文字 | ✅ | 使用者與 bot 文字透過 `esc()` / `textContent`；`bubbleShell` 只在受控呼叫中使用 `innerHTML`（`line-simulator.html:464-483,486,724,729`）。 |
| Flex URI / 圖片 | ✅ | `renderFlexButton`、`renderFlexContent`、hero image 皆以 `safeUrl()` 驗證後才設定 `href/src`；外部連結加 `rel="noopener noreferrer"`（`line-simulator.html:532-536,574-579,615-619`）。 |
| JSON 檢視 | ✅ | `jsonViewer.textContent = ''` 後以 `textContent` 顯示 JSON（`line-simulator.html:741-751`）。 |
| 健康燈號 | ✅ | 僅寫入靜態 badge HTML，無使用者資料插值（`line-simulator.html:819-834`）。 |

**結論**：未發現可由 API 回應或使用者輸入觸發的 DOM XSS。兩頁皆遵循「文字用 `textContent`/escape、URL 用 scheme 白名單」原則。

---

## 3. 發現與建議

| ID | 嚴重度 | 位置 | 摘要 | 建議 |
| :--- | :--- | :--- | :--- | :--- |
| F-01 | Low | `lineHandler.mjs:171` | `buildBookBubble` 在 `appendUtmParams` 回傳空字串時 fallback 為原始 `book.url`。目前資料來自可信靜態 `books-data.json`，不可直接利用；若未來資料來源改為後台/外部輸入，非 http(s) URL 可能被帶入 LINE 按鈕。 | 改為僅在 `safe http(s)` 時輸出 URI action；否則省略該按鈕或改為不可點擊提示。 |
| F-02 | Low | `aiConcierge.mjs:362-375` | `sanitizeReplyText` 僅移除 `https?://` URL。這足以處理模型常見網址輸出，但若模型輸出 `javascript:`、`data:` 等非 HTTP scheme 文本，仍會以純文字顯示。LINE 文字訊息通常不會自動執行，但屬縱深防禦缺口。 | 可選擇性移除 `\b(?:javascript|data|vbscript):\S+` 或統一過濾 URI-like scheme token。 |
| I-01 | Info | `admin.html:643-644,711-713` | `globalDot` / `globalText` 被 JS 參照，但 DOM 中無對應元素。`pingAll()` 更新時會拋 `TypeError`，導致健康燈號後續 UI 更新中斷（非 XSS）。 | 補上對應元素，或在 JS 端加 null guard。 |
| I-02 | Info | `server.mjs:480-503` | `/api/line/simulate` 無認證/限流；但其呼叫會走 `llmConfig`，若部署環境暴露且 LLM key 已設定，可能被濫用消耗 token。 | 部署層加 IP allowlist / rate limit / auth；或僅在管理模式啟用。 |
| I-03 | Info | `chatSession.mjs:20-26,147-149` | 對話記憶存於 process memory，重啟即失；多實例部署時不共享。`getSessionCount` 未暴露管理端點，無敏感資訊外洩。 | 若未來要水平擴充，需改 shared store（Redis 等）並評估 PII/保存期限。 |

---

## 4. 驗證摘要

- 已檢視指定 7 檔案全部內容，確認 API key/secret 流向、LLM 工具迴圈、逾時、URL 清洗與 DOM sink。
- 已實際執行 `appendUtmParams` 驗證：`javascript:`、`data:`、protocol-relative URL 皆回傳空字串；合法 `https` URL 正常附加 UTM。
- 未執行修改程式碼、未執行會改變服務狀態的管理操作。

---

## 5. 最終判定

**Pass（建議 hardening）**。本次審查範圍內未發現 Critical/High 資安或防幻覺缺陷；建議在後續迭代處理 F-01/F-02 的縱深防禦與 I-01/I-02 的可用性/濫用防護。