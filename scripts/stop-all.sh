#!/usr/bin/env bash
# MBA-Web01 一鍵停止常駐服務
set -euo pipefail

if systemctl --user is-active --quiet mba-web01.service; then
  systemctl --user stop mba-web01.service
  echo "[stop] mba-web01.service 已停止（localhost:3000 下線）"
else
  echo "[stop] mba-web01.service 目前未運行"
fi
