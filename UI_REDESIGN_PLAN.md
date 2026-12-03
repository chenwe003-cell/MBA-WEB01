# MBA-Web01 UI／視覺改版規格與 Agents 派工計畫（參考 ivy.com.tw）

> 參考網站：`https://www.ivy.com.tw/`（常春藤網路書城）  
> 視覺分析與 PM 規劃：`t3` (`PM-Antigravity`)  
> 適用專案：`/home/b822726/project/AI/MBA-Web01`（前台 `index.html`、後台 `admin.html`、LINE 模擬器 `line-simulator.html`）

---

## 1. `ivy.com.tw` UI 與視覺系統深度分析

### 1.1 色彩系統（Color Tokens）
常春藤網路書城採用「**高明度純白底 × 湖水綠品牌主色 × 暖金黃輔助色 × 促銷紅價格強調**」的清爽電商書城風格，與現行深藍暖米色風格相比更具現代感與閱讀明快度：

| Token 用途 | 色碼 | 在 `ivy.com.tw` 的應用位置 | 對應到 `MBA-Web01` |
| :--- | :--- | :--- | :--- |
| `--ivy-teal`（主色） | `#00ADA9` | 頂部公告列、搜尋按鈕、分類 Tab 底線、排行編號角標、區塊主標題 | 頂部公告條、搜尋送出鈕、主導覽 active、書卡編號／老師角標 |
| `--ivy-teal-hover` | `#008F8B` | 主按鈕 Hover | 按鈕 Hover 狀態 |
| `--ivy-teal-soft` | `#E6F7F6` | 淺湖水綠徽章與選中背景 | 老師膠囊選中／Hover、狀態綠燈底 |
| `--ivy-gold`（輔色） | `#FFCC4D` | 右側「優惠活動」橫幅卡片、圓形註冊按鈕 | 右側「LINE Bot 即時找書」行動卡、後台管理圓形鈕 |
| `--ivy-blue`（點綴） | `#6E8AE6` | 圓形登入按鈕、讀者推薦區漸層右端 | 「LINE 模擬器」圓形鈕、名師精選橫幅漸層 |
| `--ivy-gradient` | `linear-gradient(90deg, #00B5A5 0%, #5B8FD9 100%)` | 「讀者推薦」全寬橫幅區塊 | 「21 位合作名師精選」全寬漸層區 |
| `--ivy-price`（促銷紅） | `#FF3F3F` | 優惠價數字與圓角折扣膠囊（如 `75折`） | 會員價 `$360` 與折扣膠囊 `9折` |
| `--ivy-coral`（氣泡標籤） | `#FF6B57` | 導覽列上方小氣泡（如「下單即開通!」） | 導覽列上方亮點膠囊（如 `28本`、`LINE串接`） |
| `--ivy-bg-white` | `#FFFFFF` | 頁首、分類網格、書卡本體 | 頁首、快速入口格、書卡本體 |
| `--ivy-bg-band` | `#F5F6F8` | 排行榜／熱門書展的淺灰分隔區塊 | 書目主展示區外框背景 |
| `--ivy-border` | `#E8ECEF` | 卡片與按鈕細框線 | 全站 `1px` 細框線 |
| `--ivy-ink` / `--ivy-muted` | `#222222` / `#64748B` | 主標題、內文與輔助說明 | 維持高對比易讀性 |

### 1.2 字體與排版（Typography）
- **字型**：`Noto Sans TC`（中文）+ `Inter`（數字與英文），`font-variant-numeric: tabular-nums` 讓書價對齊更俐落。
- **字級層次**：區塊大標 `22–26px / 700`（主色 `#00ADA9`）、書名 `15px / 700`（兩行截斷 `-webkit-line-clamp: 2`）、會員價 `17px / 700`（`#FF3F3F`）、折扣膠囊 `11px / 700`（紅底白字圓角）。

### 1.3 版面節奏與核心元件（8 層電商書城架構）
1. **頂部細公告列（Top Promo Bar）**：全寬 `#00ADA9` 湖水綠，置中白字公告（收錄 28 本公職／證照名師用書＋LINE Bot 同步找書）＋右側可關閉 `×`。
2. **純白電商頁首（Clean Bookstore Header）**：
   - 左側：品牌 Logo（`知識達・依老師找書` 湖水綠字標）
   - 中間：**一體化搜尋條**（左側範圍下拉選單 `找老師+找書 ▾` + 中間輸入框 + 右側 `#00ADA9` 放大鏡送出鈕）
   - 右側：兩顆 **圓形圖示＋文字按鈕**（暖金 `#FFCC4D` `後台管理`、藍紫 `#6E8AE6` `LINE 模擬器`）
3. **單行主導覽列（Main Nav with Floating Pills）**：置中文字分頁（`全部書目`、`公職考用書`、`證照考用書`、`依老師分組`、`LINE 模擬器`、`後台管理`），上方點綴珊瑚紅小氣泡標籤。
4. **雙欄大型行動橫幅（Dual Feature Banners）**：
   - 左側湖水綠大卡（`#00ADA9`）：**「名師著作總覽」**（21 位名師 × 28 本考用書，一鍵切換依老師分組 →）
   - 右側暖金黃大卡（`#FFCC4D`）：**「LINE Bot 找書模擬器」**（串接 LINE Webhook、即時預覽 Flex 書卡輪播 →）
5. **4×2 快速分類圖示格（Quick Entry Grid）**：白底細框、左側 `44×44` 方框圖示＋右側粗體標題與單行副標，對應 3 大考試（`高普考`、`不動產經紀人`、`地政士`）＋ 5 大系列（`圖說關聯記憶`、`一本通完勝`、`狂作題本`、`決戰30天`、`學霸筆記書`），點擊直接套用篩選。
6. **淺灰底 × 白卡分頁書展區（Tabbed Book Showcase）**：
   - 頂部置中底線分頁（`全部`、`高普考`、`不動產經紀人`、`地政士`、`依老師分組`，選中為 `#00ADA9` 粗底線）＋可摺疊／展開的 **21 位老師快速點選列**。
   - **直式書卡網格（桌機 4 欄、平板 2–3 欄、手機 1–2 欄）**：
     - 封面圖左上角壓印 **湖水綠圓角角標**（`#00ADA9`，顯示序號或老師名）
     - 3:4 乾淨書封陰影
     - 書名（粗體 2 行）＋可點擊老師膠囊（`👤 高維奇`）＋系列標籤
     - 底部價格列：**紅色粗體會員價 `$360`** ＋ **紅底白字折扣膠囊 `9折`** ＋ 刪除線定價 `$400`
7. **湖水綠→藍紫全寬漸層區（Featured Teachers Band）**：對應常春藤「讀者推薦」漸層視覺節奏，展示熱門名師白底圓角卡片（高維奇 4 本、時旭 3 本、童律師 2 本、雅晴 2 本等，點擊直接篩選該師全部書籍）。
8. **簡潔頁尾 + 右下角懸浮小幫手（Floating LINE Helper）**：右下角固定迷你圓角氣泡，一鍵連往 `line-simulator.html` 體驗 LINE 找書。

---

## 2. `hc` 團隊分工與執行階段（零衝突檔案所有權）

| 階段 | 終端機 | 工程師 | 唯一負責檔案 | 任務內容 |
| :--- | :--- | :--- | :--- | :--- |
| **Stage 1** | `t13` | **Fullstack-Devin** | `styles/ivy-theme.css`<br>`server.mjs`（僅補白名單） | 建立共用 Ivy 設計系統樣式表 `styles/ivy-theme.css`，並將 `/styles/ivy-theme.css` 加入 `server.mjs` 的 `STATIC_FILES` 白名單（Content-Type `text/css; charset=utf-8`） |
| **Stage 1** | `t12` | **Frontend-Vibe** | 唯讀檢核（輸出元件設計與無障礙對比清單） | 依 `UI_REDESIGN_PLAN.md` 檢視現有 3 頁 HTML 元件結構，產出 RWD 斷點與 WCAG 對比度建議清單回報 PM |
| **Stage 2** | `t11` | **Backend-CodeBuddy** | `index.html` | 依第 1 節 8 層書城視覺規格全面改版前台 `index.html`，保留全部 28 本書／21 位老師搜尋、多維篩選與分組功能，並順手修復先前審查的 `F-08 highlight()` 實體切斷與 `F-07 safeUrl()` 協定檢查 |
| **Stage 2** | `t13` | **Fullstack-Devin** | `admin.html`<br>`line-simulator.html` | 套用共用 `styles/ivy-theme.css` 與統一頁首導覽，將後台控制台與 LINE 模擬器視覺統一為常春藤湖水綠×純白清爽風格，保留 100% API／模擬器功能與 XSS 防護 |
| **Stage 3** | `t16` | **Docs-Hermes** | `README.md`<br>`ARCHITECTURE.md` | 更新文件：補充 Ivy 視覺系統說明、`/styles/ivy-theme.css` 靜態路由與截圖預覽指引 |
| **Stage 3** | `t15` | **QA-Junie** | `tests/webhook.test.mjs`<br>`TEST_REPORT.md` | 補測 `/styles/ivy-theme.css` 回傳 `200 text/css` 與 raw-socket 路徑穿越測試，重跑 `npm test` 並重啟 `mba-web01.service` 驗證全端點 200 |
| **Stage 3** | `t14` | **Review-CommandCode** | `UI_REVIEW_REPORT.md` | 獨立審查改版後三頁的 DOM XSS、`safeUrl`、`highlight()`、RWD 與 CSS 載入，產出唯讀審查報告 |

---

## 3. 執行方式（由 PM 審核後觸發）

派工腳本已準備於 `scripts/dispatch-ui-redesign.sh`，支援分階段執行：
```bash
# 階段 1：共用設計系統樣式表 + 靜態路由白名單 + 前端無障礙檢核
bash ./scripts/dispatch-ui-redesign.sh stage1

# 階段 2：三頁 UI 平行改版（index.html / admin.html / line-simulator.html）
bash ./scripts/dispatch-ui-redesign.sh stage2

# 階段 3：文件更新 + 自動化測試補強 + 獨立資安與視覺審查
bash ./scripts/dispatch-ui-redesign.sh stage3
```
