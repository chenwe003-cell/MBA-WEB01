#!/usr/bin/env bash
set -euo pipefail

# MBA-Web01 Ivy-style UI Redesign Agent Dispatch Script
# Managed by PM-Antigravity (t3)
# Usage:
#   bash ./scripts/dispatch-ui-redesign.sh stage1   # Shared CSS tokens + server static route + UX check
#   bash ./scripts/dispatch-ui-redesign.sh stage2   # Parallel 3-page UI redesign (index / admin / simulator)
#   bash ./scripts/dispatch-ui-redesign.sh stage3   # Docs + QA tests + Independent Review
#   bash ./scripts/dispatch-ui-redesign.sh status   # Show live hc team status

STAGE="${1:-status}"
PROJECT_DIR="/home/b822726/project/AI/MBA-Web01"
PLAN_FILE="${PROJECT_DIR}/UI_REDESIGN_PLAN.md"

case "$STAGE" in
  stage1)
    echo ">>> [Stage 1] Dispatching shared Ivy theme CSS & server whitelist (t13) + UX checklist (t12)..."
    hc send t13 "你是 Fullstack-Devin (t13)。請閱讀 ${PLAN_FILE} 第 1、2 節，執行 Stage 1：1. 建立共用樣式表 styles/ivy-theme.css（完整定義常春藤書城風格 CSS 變數 --ivy-teal:#00ADA9、--ivy-gold:#FFCC4D、--ivy-blue:#6E8AE6、--ivy-price:#FF3F3F、--ivy-gradient、--ivy-bg-band:#F5F6F8、共用頂部公告列、純白電商頁首、圓形行動按鈕、單行導覽列與響應式規則）；2. 在 server.mjs 的 STATIC_FILES 白名單新增 '/styles/ivy-theme.css': 'styles/ivy-theme.css' 並支援 .css 回傳 text/css; charset=utf-8。切勿修改 HTML 或 src/。完成後用 node --check server.mjs 驗證並執行 hc send t3 \"DONE t13-stage1: ivy-theme.css and static route ready\" 回報 PM。"
    hc send t12 "你是 Frontend-Vibe (t12)。請唯讀檢視 ${PLAN_FILE} 與 index.html、admin.html、line-simulator.html，針對常春藤書城風格改版提供簡要的 RWD 斷點（1440/1024/768/390）、WCAG 對比度（特別是 #FFCC4D 暖金底與 #00ADA9 湖水綠底上的文字色）及元件一致性建議清單（不需修改程式碼）。完成後回覆整理清單即可。"
    hc ls
    ;;

  stage2)
    echo ">>> [Stage 2] Dispatching parallel 3-page UI redesign: index.html (t11) + admin.html & line-simulator.html (t13)..."
    hc send t11 "你是 Backend-CodeBuddy (t11)，本階段支援前台改版。請先閱讀 ${PLAN_FILE} 與 styles/ivy-theme.css，全面改版 /home/b822726/project/AI/MBA-Web01/index.html 為常春藤網路書城風格 8 層架構（頂部湖水綠公告列、純白搜尋頁首與兩顆圓形快捷鈕、單行主導覽列含氣泡標籤、湖水綠與暖金黃雙欄大卡、4x2 考試與系列快速圖示格、淺灰底白卡分頁書展區搭配直式書卡+湖水綠角標+#FF3F3F會員價與折扣膠囊、湖水綠→藍紫漸層名師推薦橫幅、右下角懸浮 LINE 找書小幫手）。務必保留原有 28 本書/21 位老師內嵌資料、搜尋與分組功能，並同步修復 highlight() 純文字分段跳脫與 safeUrl() https?:// 白名單。完成後用 node --check 驗證內嵌 JS 並以 headless Chrome 確認無 console error，執行 hc send t3 \"DONE t11-stage2: index.html redesigned\" 回報 PM。"
    hc send t13 "你是 Fullstack-Devin (t13)。請依 ${PLAN_FILE} 與 styles/ivy-theme.css，執行 Stage 2：將 admin.html 與 line-simulator.html 套用一致的常春藤書城清爽視覺（引入 /styles/ivy-theme.css、統一頂部導覽列與純白/淺灰卡片配色、暖金與湖水綠點綴），同時 100% 保留原有 LINE 聊天室模擬、Flex Carousel 渲染、Quick Reply、線上憑證設定與 API 測試功能，並補上 safeUrl() 協定白名單。完成後驗證兩頁內嵌 JS 語法無誤，重啟 systemctl --user restart mba-web01.service，執行 hc send t3 \"DONE t13-stage2: admin and simulator redesigned\" 回報 PM。"
    hc ls
    ;;

  stage3)
    echo ">>> [Stage 3] Dispatching Docs (t16), QA Automation (t15), and Independent Review (t14)..."
    hc send t16 "你是 Docs-Hermes (t16)。請閱讀 ${PLAN_FILE} 與 styles/ivy-theme.css，更新 README.md 與 ARCHITECTURE.md：補上常春藤書城風格 UI 設計系統說明、/styles/ivy-theme.css 靜態白名單路由與前台/後台/模擬器統一導覽介紹。切勿修改任何程式碼檔案。完成後執行 hc send t3 \"DONE t16-stage3: docs updated\" 回報 PM。"
    hc send t15 "你是 QA-Junie (t15)。請閱讀 ${PLAN_FILE}、server.mjs 與 tests/webhook.test.mjs，執行 Stage 3：1. 在 tests/webhook.test.mjs 新增 /styles/ivy-theme.css 回傳 200 text/css、/admin 與 /api/admin/status 測試，以及原始 net.connect raw-socket 路徑穿越測試（補齊你先前指出的 URL 正規化覆蓋缺口）；2. 執行 npm test 確認 100% 通過並更新 TEST_REPORT.md。切勿修改應用程式原始碼。完成後執行 hc send t3 \"DONE t15-stage3: QA tests passed\" 回報 PM。"
    hc send t14 "你是獨立審查工程師 Review-CommandCode (t14)。請對改版後的 styles/ivy-theme.css、index.html、admin.html、line-simulator.html 與 server.mjs 進行唯讀資安與視覺規格審查（確認 DOM XSS、safeUrl 協定白名單、highlight 實體安全、靜態檔案白名單與 RWD 設計），將審查結果寫入 UI_REVIEW_REPORT.md（切勿修改程式碼）。完成後執行 hc send t3 \"DONE t14-stage3: UI_REVIEW_REPORT.md ready\" 回報 PM。"
    hc ls
    ;;

  status)
    hc ls
    ;;

  *)
    echo "Usage: $0 {stage1|stage2|stage3|status}" >&2
    exit 1
    ;;
esac
