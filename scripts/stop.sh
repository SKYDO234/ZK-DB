#!/usr/bin/env bash
# ZK-DB PANEL — stop the panel
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
if [ -f data/panel.pid ]; then
  PID=$(cat data/panel.pid)
  if kill -0 "$PID" 2>/dev/null; then
    kill "$PID" && echo "[stop] Stopped panel (pid $PID)"
  else
    echo "[stop] Stale pid file removed"
  fi
  rm -f data/panel.pid
else
  pkill -f 'node server/index.js' 2>/dev/null && echo "[stop] Stopped via pkill" || echo "[stop] Panel not running"
fi
