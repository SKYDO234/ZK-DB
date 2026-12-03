#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════════════════
# ZK-DB PANEL — back up every registered database via the HTTP API
#
#   Requires: curl, python3, a running panel and admin credentials.
#   Usage:    PANEL_URL=http://localhost:8080 ADMIN_EMAIL=admin@gmail.com \
#             ADMIN_PASSWORD=admin123 ./scripts/backup-all.sh
#
#   Backups are created server-side (same pipeline as the UI): native
#   mysqldump/pg_dump when available, otherwise the built-in logical dump;
#   retention pruning applies automatically after completion.
# ═══════════════════════════════════════════════════════════════════════════
set -Eeuo pipefail

PANEL_URL="${PANEL_URL:-http://127.0.0.1:${PORT:-8080}}"
ADMIN_EMAIL="${ADMIN_EMAIL:-admin@gmail.com}"
ADMIN_PASSWORD="${ADMIN_PASSWORD:-admin123}"

command -v curl >/dev/null || { echo "curl is required" >&2; exit 1; }
command -v python3 >/dev/null || { echo "python3 is required" >&2; exit 1; }

echo "[backup-all] Logging in as ${ADMIN_EMAIL} on ${PANEL_URL}…"
TOKEN=$(curl -fsS -X POST "${PANEL_URL}/api/auth/login" \
  -H 'Content-Type: application/json' \
  -d "{\"email\":\"${ADMIN_EMAIL}\",\"password\":\"${ADMIN_PASSWORD}\"}" \
  | python3 -c 'import sys, json; print(json.load(sys.stdin)["token"])')

if [ -z "${TOKEN:-}" ]; then echo "[backup-all] Login failed" >&2; exit 1; fi

DB_JSON=$(curl -fsS "${PANEL_URL}/api/databases" -H "Authorization: Bearer ${TOKEN}")
COUNT=$(python3 -c 'import sys, json; print(len(json.load(sys.stdin)["databases"]))' <<< "$DB_JSON")
echo "[backup-all] ${COUNT} database(s) registered"

if [ "$COUNT" -eq 0 ]; then
  echo "[backup-all] Nothing to back up."
  exit 0
fi

FAILED=0
python3 -c '
import sys, json
for d in json.load(sys.stdin)["databases"]:
    print(f"{d[\"id\"]}\t{d[\"display_name\"]}\t{d[\"engine\"]}")
' <<< "$DB_JSON" | while IFS=$'\t' read -r id name engine; do
  echo "[backup-all] → #${id} ${name} (${engine})…"
  RESP=$(curl -s -X POST "${PANEL_URL}/api/backups" \
    -H "Authorization: Bearer ${TOKEN}" -H 'Content-Type: application/json' \
    -d "{\"database_id\":${id}}")
  BID=$(python3 -c 'import sys, json; d=json.load(sys.stdin); print(d.get("backup_id") or d.get("error") or "unknown")' <<< "$RESP")
  echo "        job started (backup_id=${BID})"
done

echo "[backup-all] All backup jobs dispatched. Track them in Backups, or poll:"
echo "  curl ${PANEL_URL}/api/backups?status=completed -H \"Authorization: Bearer <token>\""
exit $FAILED
