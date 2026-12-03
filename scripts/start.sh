#!/usr/bin/env bash
# ZK-DB PANEL — start the panel (idempotent)
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

mkdir -p data/logs
if [ ! -f .env ]; then
  echo "[start] No .env found — generating one from .env.example with random secrets…"
  cp .env.example .env
  if command -v openssl >/dev/null 2>&1; then
    JWT=$(openssl rand -hex 32); ENC=$(openssl rand -hex 32)
    sed -i "s|^JWT_SECRET=.*|JWT_SECRET=$JWT|" .env
    sed -i "s|^ENCRYPTION_KEY=.*|ENCRYPTION_KEY=$ENC|" .env
  fi
fi

if [ -f data/panel.pid ] && kill -0 "$(cat data/panel.pid)" 2>/dev/null; then
  echo "[start] Panel already running (pid $(cat data/panel.pid))"
else
  echo "[start] Launching ZK-DB PANEL…"
  nohup node server/index.js >> data/logs/panel.log 2>&1 &
  echo $! > data/panel.pid
fi

PORT=$(grep -E '^PORT=' .env | head -1 | cut -d= -f2 | tr -d '"' || echo 8080)
PORT=${PORT:-8080}
echo "[start] Panel starting on port ${PORT} (logs: data/logs/panel.log)"
for i in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${PORT}/api/health" >/dev/null 2>&1; then
    echo "[start] ✔ Healthy — http://localhost:${PORT}"
    exit 0
  fi
  sleep 1
done
echo "[start] ✘ Panel did not become healthy in 30s. See data/logs/panel.log" >&2
exit 1
