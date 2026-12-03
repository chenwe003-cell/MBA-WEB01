# MBA-Web01 資安與 LINE Messaging API 規格審查報告（t10 Review-CommandCode）

> 審查者：`t10` Review-CommandCode  
> 審查日期：2026-12-01  
> 審查範圍：`ARCHITECTURE.md`、`src/bookSearch.mjs`、`src/lineHandler.mjs`、`server.mjs`、`line-simulator.html`、`index.html`  
> 審查性質：**唯讀審查**；本次未修改任何應用程式碼，僅撰寫本報告。  
> 任務來源：PM-Antigravity（`t3`）

---

## 1. 審查結論

- 整體判定：**Pass（建議 hardening）**
- Critical / High：0 件
- Medium：0 件
- Low：3 件
- Info：2 件

本次核心安全與 LINE Messaging API 規格檢查均已通過：HMAC 驗證、timing-safe comparison、LINE reply 上限、XSS 防護、靜態檔案白名單、錯誤處理流程。

---

## 2. 逐項審查結果

### 2.1 HMAC-SHA256 與 `crypto.timingSafeEqual` — 通過

- `computeLineSignature` 使用 `createHmac('sha256', secret).update(rawBody).digest('base64')`。
- `verifyLineSignature` 先檢查缺任務參數，再將簽章轉為 Buffer，先比對 byte length，成功後使用 `crypto.timingSafeEqual`。
- 長度不符時直接回傳 `false`，未發生 `RangeError`。
- 以原始 `Buffer` 計算簽章，未見 parse-then-hash 問題。
- **結論：通過。**

### 2.2 LINE Messaging API 硬性上限 — 通過

- `messages` ≤ 5：`MAX_MESSAGES = 5`，各回傳分支與 `handleWebhookEvents` 均有 slice。
- Carousel bubbles ≤ 12：`MAX_CAROUSEL_BUBBLES = 10`，實作已低於 LINE 上限；18 本輸入已驗證截斷為 10 bubble，合規。
- `quickReply.items` ≤ 13：`MAX_QUICK_REPLY_ITEMS = 13`，`buildQuickReply` 達上限即停止。
- `quickReply.action.label` ≤ 20：label 經 code-point `clip`；實測最長 5 字元，合規。  
  附帶缺口：`action.text` 未同步 clip，建議修正。
- `altText` ≤ 400：經 `clip` 處理。
- 文字訊息 ≤ 5,000：teacher list 與 summary 有 clip；welcome / not-found 未顯式 clip，但長度遠低於上限，建議統一處理。
- Flex 結構檢查：通過。

### 2.3 HTML XSS 防護 — 通過

- `line-simulator.html`：動態文字使用 `esc()`；Flex / QuickReply / JSON 使用 `textContent`；`innerHTML` 僅用靜態字串或已轉義內容。
- `index.html`：使用 `escapeHtml()` 與安全 `highlight()`；未見使用者輸入進 unescaped `innerHTML`。
- **結論：無 DOM XSS。**

### 2.4 server 靜態檔案路徑穿越 — 通過

- 白名單精確比對 `STATIC_FILES` key，後續 `path.join` 使用白名單常數。
- 實測多種路徑穿越變體回 `404`；無使用者輸入進入檔案路徑。
- **結論：通過。**
- 附帶低優先建議：`/​/` 前綴行為可列為修正項目。

### 2.5 錯誤處理 — 通過

- 1 MB body limit、content-length 提前 413、JSON parse 400、外層 catch 500、Reply API fetch timeout、錯誤捕獲均已具備。
- 對外 fetch 已使用 `AbortSignal.timeout(LINE_REPLY_TIMEOUT_MS)`。
- 超限後 `readRawBody` reject 但未在該路徑 resume 剩餘；一般有 Content-Length 時由 `rejectOversizedByLength` 提前處理，屬低風險缺口。

---

## 3. 主要發現

| ID | 嚴重度 | 摘要 | 狀態 |
| :--- | :--- | :--- | :--- |
| F-01 | Low | `quickReply.action.text` 未與 label 同步 clip。 | 建議修復 |
| F-02 | Low | 前端 `href` / `src` 未做 scheme allowlist；缺少 CSP；HEAD 支援不足；body 超限後未 resume。 | 建議 hardening |
| F-03 | Info | `highlight()` 可能在已轉義字串上切斷 HTML 實體；`getAllBooks()` 使用淺拷貝。 | 資訊性 |

---

## 4. 建議修復順序

1. 正式部署前：補 URI scheme allowlist、CSP、HEAD 支援、body 超限後 resume / 清理。
2. 次要：quickReply `action.text` clip、文字訊息統一 clip。
3. 測試：補簽章邊界、fetch 失敗、超大 body、quickReply 邊界測試。

---

## 5. 最終判定

- **可整合驗收（Conditional Pass）**
- 無 Critical / High 阻斷。
- 建議正式部署前完成 Low 級 hardening 與對應測試。

---

*本報告為唯讀審查產出；審查過程未修改 `server.mjs`、`src/*.mjs`、`*.html`、`tests/*.mjs` 或任何應用程式碼。*
