#!/usr/bin/env bash
# MBA-Web01 服務狀態檢查
set -uo pipefail

PORT="${PORT:-3000}"
BASE="http://localhost:${PORT}"

echo "===== systemd --user 服務狀態 ====="
systemctl --user status mba-web01.service --no-pager -l 2>&1 | head -15 || true

echo
echo "===== /api/health ====="
if curl -fsS "${BASE}/api/health" 2>/dev/null; then
  echo
else
  echo "（無回應 — 服務可能未啟動，請執行 bash ./scripts/start-all.sh）"
fi

echo
echo "===== 端點清單 ====="
for p in / /admin /line-simulator.html /api/health /api/books /api/line/simulate /webhook/line; do
  code=$(curl -s -o /dev/null -w '%{http_code}' "${BASE}${p}" || echo '---')
  printf '  %-28s %s\n' "${p}" "${code}"
done
