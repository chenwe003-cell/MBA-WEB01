#!/usr/bin/env bash
# MBA-Web01 一鍵啟用：前台 + 後台 + API（systemd --user 常駐）
# 用法：start-all.sh [--open]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

PORT="${PORT:-3000}"
BASE="http://localhost:${PORT}"

# 1) 確保 .env 存在（優先沿用 .env.example 範本）
if [ ! -f .env ]; then
  if [ -f .env.example ]; then
    cp .env.example .env
    echo "[start] 已由 .env.example 建立 .env（請依 LINE_SETUP.md 填入金鑰）"
  else
    touch .env
    echo "[start] 已建立空的 .env"
  fi
fi

# 2) 啟動／重啟 systemd --user 服務
systemctl --user daemon-reload
systemctl --user enable --now mba-web01.service >/dev/null 2>&1 || true
systemctl --user restart mba-web01.service

# 3) 輪詢驗證 /api/health
ok=0
for _ in $(seq 1 30); do
  if curl -fsS "${BASE}/api/health" >/dev/null 2>&1; then
    ok=1
    break
  fi
  sleep 1
done

if [ "$ok" -ne 1 ]; then
  echo "[start] 錯誤：${BASE}/api/health 30 秒內未回 200，請執行 journalctl --user -u mba-web01 -e 查看日誌" >&2
  exit 1
fi

echo "[start] MBA-Web01 已上線 ✓"
curl -fsS "${BASE}/api/health"; echo
cat <<EOF

服務網址：
  前台首頁      ${BASE}/
  管理後台      ${BASE}/admin
  LINE 模擬器   ${BASE}/line-simulator.html
  健康檢查 API  ${BASE}/api/health
  書籍 API      ${BASE}/api/books
  模擬 API      ${BASE}/api/line/simulate
  LINE Webhook  ${BASE}/webhook/line

常用指令：
  停止   bash ./scripts/stop-all.sh
  狀態   bash ./scripts/status.sh
  日誌   journalctl --user -u mba-web01 -f
EOF

# 4) --open：用預設瀏覽器開啟前台與後台
if [ "${1:-}" = "--open" ]; then
  xdg-open "${BASE}/" >/dev/null 2>&1 || true
  xdg-open "${BASE}/admin" >/dev/null 2>&1 || true
fi
