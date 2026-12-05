#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════════════════
#  ZK-DB PANEL — one-shot installer for GitHub Codespaces / Ubuntu / Debian
#
#  Strategy: Docker first. Database engines run as isolated Docker services
#  (mysql:8.0, postgres:16-alpine, mongo:8.0) with persistent named volumes
#  defined in ./docker-compose.yml. If Docker is unavailable on this host,
#  the installer falls back to installing & provisioning the same engines
#  directly via apt (legacy path) so the panel still works.
#
#  What it does:
#    1. Installs system dependencies (curl, git, build tools, sqlite)
#    2. Installs Node.js 22 if missing/outdated
#    3. Installs & starts Docker (if needed), validates docker-compose.yml
#    4. Writes .env with random secrets (credentials for the engines)
#    5a. Docker path — brings up mysql/postgres/mongo containers, waits for
#        their health checks; OR
#    5b. apt path — installs MariaDB/PostgreSQL/MongoDB directly and
#        provisions superusers
#    6. npm ci, schema migrations + seed (admin: admin@gmail.com / admin123)
#    7. Starts the panel, waits for /api/health, prints access URLs
#
#  Usage:   ./install.sh            (idempotent; safe to re-run)
#           PORT=9090 ./install.sh  (custom port)
#           FORCE_APT=1 ./install.sh (skip Docker, always provision via apt)
# ═══════════════════════════════════════════════════════════════════════════
set -Eeuo pipefail
cd "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# ───────────────────────── pretty logging ─────────────────────────
BOLD='\033[1m'; DIM='\033[2m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; RED='\033[0;31m'; CYAN='\033[0;36m'; NC='\033[0m'
log()  { echo -e "${CYAN}[install]${NC} $*"; }
ok()   { echo -e "${GREEN}  ✔${NC} $*"; }
warn() { echo -e "${YELLOW}  !${NC} $*"; }
die()  { echo -e "${RED}[install] ERROR: $*${NC}" >&2; exit 1; }

PORT="${PORT:-8080}"
NODE_MAJOR=22

# ───────────────────────── privileges ─────────────────────────
if [ "$(id -u)" -eq 0 ]; then
  SUDO=""
elif command -v sudo >/dev/null 2>&1; then
  SUDO="sudo"
else
  die "Root privileges required (or passwordless sudo). Aborting."
fi

# ───────────────────────── OS detection ─────────────────────────
. /etc/os-release 2>/dev/null || true
DISTRO_ID="${ID:-unknown}"
DISTRO_CODENAME="${VERSION_CODENAME:-}"
log "Detected OS: ${PRETTY_NAME:-unknown}"
case "$DISTRO_ID" in
  ubuntu|debian) ;;
  *) warn "Unsupported distro '$DISTRO_ID' — continuing, but package names may differ." ;;
esac

APT_UPDATED=0
apt_update() {
  if [ "$APT_UPDATED" -eq 0 ]; then
    log "Refreshing apt package lists…"
    $SUDO apt-get update -y || warn "apt-get update reported errors — continuing with cached lists."
    APT_UPDATED=1
  fi
}

apt_install() {
  apt_update
  $SUDO DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "$@"
}

service_start() {
  local svc="$1"
  ( $SUDO service "$svc" start ) >/dev/null 2>&1 && return 0
  if command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files 2>/dev/null | grep -q "^$svc"; then
    $SUDO systemctl enable --now "$svc" >/dev/null 2>&1 && return 0
  fi
  warn "Could not start '$svc' via service/systemctl — will try manual start."
  return 1
}

wait_for_port() { # host port timeout
  local host="$1" port="$2" timeout="${3:-30}" i
  for i in $(seq 1 "$timeout"); do
    if (echo >"/dev/tcp/$host/$port") >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  return 1
}

# Safely load KEY=VALUE pairs from a .env file (no code execution; strips
# surrounding quotes; ignores comments/blank lines and invalid keys).
load_env() {
  local file="$1" key value
  [ -f "$file" ] || return 0
  while IFS='=' read -r key value || [ -n "$key" ]; do
    key="$(printf '%s' "$key" | tr -d ' \t\r')"
    case "$key" in ''|'#'*) continue ;; esac
    case "$key" in *[!A-Za-z0-9_]*) continue ;; esac
    value="$(printf '%s' "$value" | tr -d '\r')"
    value="${value%\"}"; value="${value#\"}"
    value="${value%\'}"; value="${value#\'}"
    export "$key=$value"
  done < "$file"
}

# ════════════════════════ Docker helpers ════════════════════════
CODESPACES=0
if [ -n "${CODESPACES_NAME:-}" ] || [ "${CODESPACES:-}" = "true" ]; then CODESPACES=1; fi

DOCKER=""
COMPOSE=""
detect_docker() {
  local dc
  for dc in "docker" "sudo docker"; do
    if $dc info >/dev/null 2>&1; then DOCKER="$dc"; break; fi
  done
  if [ -n "$DOCKER" ]; then
    if $DOCKER compose version >/dev/null 2>&1; then COMPOSE="$DOCKER compose";
    elif command -v docker-compose >/dev/null 2>&1 && docker-compose version >/dev/null 2>&1; then COMPOSE="docker-compose";
    elif [ "$DOCKER" = "sudo docker" ] && sudo docker-compose version >/dev/null 2>&1; then COMPOSE="sudo docker-compose";
    fi
    [ -n "$COMPOSE" ] && return 0
  fi
  return 1
}

install_docker() {
  log "Installing Docker engine + Compose plugin…"
  apt_install docker.io docker-compose-v2 || apt_install docker.io docker-compose || true
  # Bring the daemon up (Codespaces runs systemd; classic VMs use service)
  if command -v systemctl >/dev/null 2>&1; then
    $SUDO systemctl enable --now docker >/dev/null 2>&1 || true
  fi
  $SUDO service docker start >/dev/null 2>&1 || true
  # Give the daemon a moment, then fall back to starting dockerd directly
  local i
  for i in $(seq 1 15); do
    if $SUDO docker info >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  if command -v dockerd >/dev/null 2>&1; then
    ( $SUDO nohup dockerd >/var/log/dockerd.log 2>&1 & ) || true
    for i in $(seq 1 20); do
      if $SUDO docker info >/dev/null 2>&1; then return 0; fi
      sleep 1
    done
  fi
  return 1
}

compose_up() {
  # Validate config, start engines, wait for healthy containers.
  # Returns non-zero on failure (does NOT exit) so the caller can fall back
  # to native apt provisioning instead of aborting the whole install.
  if ! $COMPOSE config -q; then
    warn "docker-compose.yml failed validation"
    return 1
  fi
  if ! $COMPOSE up -d mysql postgres mongo; then
    warn "First 'docker compose up' attempt failed — retrying once (image pulls can flake)…"
    sleep 5
    if ! $COMPOSE up -d mysql postgres mongo; then
      warn "'docker compose up' failed — see the output above."
      return 1
    fi
  fi
  log "Waiting for engines to become healthy (up to 150s)…"
  local svc i status healthy all_healthy=1
  for svc in zkdb-mysql zkdb-postgres zkdb-mongo; do
    healthy=0
    for i in $(seq 1 150); do
      status=$($DOCKER inspect --format '{{.State.Health.Status}}' "$svc" 2>/dev/null || echo missing)
      case "$status" in
        healthy) ok "$svc healthy"; healthy=1; break ;;
        missing) sleep 1 ;;
        *) if [ "$i" -eq 150 ]; then warn "$svc did not become healthy in 150s (state: $status) — check: $DOCKER logs $svc"; fi; sleep 1 ;;
      esac
    done
    [ "$healthy" -eq 1 ] || all_healthy=0
  done
  [ "$all_healthy" -eq 1 ]
}

# ════════════════════════ 1. System packages ════════════════════════
log "Step 1 — System dependencies"
apt_install ca-certificates curl gnupg git sqlite3 build-essential python3 make g++ openssl procps lsof || warn "Some base packages could not be installed (offline or restricted apt?) — continuing."
ok "Base packages installed"

# ════════════════════════ 2. Node.js ════════════════════════
log "Step 2 — Node.js"
NEED_NODE=1
if command -v node >/dev/null 2>&1; then
  CURRENT_MAJOR=$(node -e 'console.log(process.versions.node.split(".")[0])' 2>/dev/null || echo 0)
  if [ "${CURRENT_MAJOR:-0}" -ge 20 ]; then NEED_NODE=0; ok "Node.js $(node --version) already present"; fi
fi
if [ "$NEED_NODE" -eq 1 ]; then
  log "Installing Node.js ${NODE_MAJOR}.x via NodeSource…"
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | $SUDO bash -
  apt_install nodejs
  ok "Node.js $(node --version) installed"
fi

# ════════════════════════ 3. Engines config & secrets ════════════════════════
gen() { openssl rand -hex 32 2>/dev/null || head -c 64 /dev/urandom | od -An -tx1 | tr -d ' \n'; }

log "Step 3 — Configuration (.env)"

# Decide the engine strategy BEFORE generating .env so credentials match.
# FORCE_APT=1 skips Docker entirely.
USE_DOCKER=0
if [ "${FORCE_APT:-0}" = "1" ]; then
  warn "FORCE_APT=1 — skipping Docker, engines will be provisioned via apt."
elif detect_docker; then
  USE_DOCKER=1
else
  log "Docker not usable yet — attempting Docker installation…"
  if install_docker && detect_docker; then
    USE_DOCKER=1
  else
    warn "Docker unavailable — falling back to native apt provisioning."
  fi
fi
if [ "$USE_DOCKER" = "1" ]; then
  ok "Using Docker: ${DOCKER} + ${COMPOSE}"
fi

if [ -f .env ]; then
  warn ".env already exists — preserving it (delete it to regenerate)."
  load_env .env
  if [ "$USE_DOCKER" = "1" ] && [ "${MYSQL_ADMIN_USER:-}" != "root" ]; then
    warn "Preserved .env uses MYSQL_ADMIN_USER='${MYSQL_ADMIN_USER:-}' but the Docker MySQL container bootstraps only 'root'."
    warn "If the panel cannot connect to MySQL after this run, delete .env and data/ and re-run ./install.sh (fresh init),"
    warn "or run with FORCE_APT=1 to provision engines natively instead of via Docker."
  fi
else
  MYSQL_PW=$(gen); PG_PW=$(gen); MONGO_PW=$(gen)
  if [ "$USE_DOCKER" = "1" ]; then
    MYSQL_USER=root   # official mysql image: root bootstrap is required to provision per-DB users
  else
    MYSQL_USER=zkpanel
  fi
  cat > .env <<EOF
# Generated by install.sh on $(date -u +%Y-%m-%dT%H:%M:%SZ)
PORT=${PORT}
HOST=0.0.0.0
NODE_ENV=production
PANEL_URL=http://localhost:${PORT}
JWT_SECRET=$(gen)
ENCRYPTION_KEY=$(gen)
SESSION_EXPIRY_HOURS=12
BCRYPT_ROUNDS=10
DATA_DIR=./data
DB_PATH=./data/zkdb.sqlite
BACKUP_DIR=./data/backups

MYSQL_HOST=127.0.0.1
MYSQL_PORT=3306
MYSQL_ADMIN_USER=${MYSQL_USER}
MYSQL_ADMIN_PASSWORD=${MYSQL_PW}
PG_HOST=127.0.0.1
PG_PORT=5432
PG_ADMIN_USER=zkpanel
PG_ADMIN_PASSWORD=${PG_PW}
MONGO_HOST=127.0.0.1
MONGO_PORT=27017
MONGO_ADMIN_USER=zkpanel
MONGO_ADMIN_PASSWORD=${MONGO_PW}
MONGO_AUTH_SOURCE=admin

BACKUP_RETENTION_DEFAULT=7
BACKUP_ENCRYPTION=false

ADMIN_NAME=Administrator
ADMIN_EMAIL=admin@gmail.com
ADMIN_PASSWORD=admin123
EOF
  chmod 600 .env
  load_env .env
  ok ".env generated with random secrets (admin: admin@gmail.com / admin123)"
fi
# Defaults for any engine vars missing from a hand-edited .env
MYSQL_HOST="${MYSQL_HOST:-127.0.0.1}"; MYSQL_PORT="${MYSQL_PORT:-3306}"
MYSQL_ADMIN_USER="${MYSQL_ADMIN_USER:-zkpanel}"; MYSQL_ADMIN_PASSWORD="${MYSQL_ADMIN_PASSWORD:-}"
PG_HOST="${PG_HOST:-127.0.0.1}"; PG_PORT="${PG_PORT:-5432}"
PG_ADMIN_USER="${PG_ADMIN_USER:-zkpanel}"; PG_ADMIN_PASSWORD="${PG_ADMIN_PASSWORD:-}"
MONGO_HOST="${MONGO_HOST:-127.0.0.1}"; MONGO_PORT="${MONGO_PORT:-27017}"
MONGO_ADMIN_USER="${MONGO_ADMIN_USER:-zkpanel}"; MONGO_ADMIN_PASSWORD="${MONGO_ADMIN_PASSWORD:-}"
mkdir -p data/backups data/imports data/uploads data/logs

# ════════════════════════ 4. Engines ════════════════════════
# Engine reachability flags — set only when the engine is confirmed listening.
MYSQL_OK=0; PG_OK=0; MONGO_OK=0

if [ "$USE_DOCKER" = "1" ]; then
  log "Step 4 — Database engines via Docker Compose (mysql:8.0, postgres:16-alpine, mongo:8.0)"
  if compose_up; then
    ENGINES_VIA="docker"
    if wait_for_port 127.0.0.1 "${MYSQL_PORT:-3306}" 10; then MYSQL_OK=1; fi
    if wait_for_port 127.0.0.1 "${PG_PORT:-5432}" 10; then PG_OK=1; fi
    if wait_for_port 127.0.0.1 "${MONGO_PORT:-27017}" 10; then MONGO_OK=1; fi
  else
    warn "Docker engine startup failed — falling back to native apt provisioning."
    USE_DOCKER=0
  fi
fi
if [ "$USE_DOCKER" != "1" ]; then
  log "Step 4 — Database engines via native packages (Docker unavailable)"

if ! command -v mariadb >/dev/null 2>&1 && ! command -v mysql >/dev/null 2>&1; then
  log "Provisioning MariaDB (MySQL-compatible)…"
  apt_install mariadb-server mariadb-client || warn "MariaDB install failed — MySQL features will be unavailable."
fi
if command -v mysql >/dev/null 2>&1 || command -v mariadb >/dev/null 2>&1; then
  service_start mariadb || service_start mysql || true
  if wait_for_port 127.0.0.1 3306 25; then MYSQL_OK=1; ok "MariaDB is listening on 127.0.0.1:3306"; else warn "MariaDB not reachable yet — continuing."; fi
  log "Provisioning '${MYSQL_ADMIN_USER}' superuser…"
  $SUDO mysql -u root <<SQL
CREATE USER IF NOT EXISTS '${MYSQL_ADMIN_USER}'@'localhost' IDENTIFIED BY '${MYSQL_ADMIN_PASSWORD}';
CREATE USER IF NOT EXISTS '${MYSQL_ADMIN_USER}'@'127.0.0.1' IDENTIFIED BY '${MYSQL_ADMIN_PASSWORD}';
CREATE USER IF NOT EXISTS '${MYSQL_ADMIN_USER}'@'%' IDENTIFIED BY '${MYSQL_ADMIN_PASSWORD}';
ALTER USER '${MYSQL_ADMIN_USER}'@'localhost' IDENTIFIED BY '${MYSQL_ADMIN_PASSWORD}';
GRANT ALL PRIVILEGES ON *.* TO '${MYSQL_ADMIN_USER}'@'localhost' WITH GRANT OPTION;
GRANT ALL PRIVILEGES ON *.* TO '${MYSQL_ADMIN_USER}'@'127.0.0.1' WITH GRANT OPTION;
GRANT ALL PRIVILEGES ON *.* TO '${MYSQL_ADMIN_USER}'@'%' WITH GRANT OPTION;
FLUSH PRIVILEGES;
SQL
  ok "MariaDB superuser ready"
else
  warn "MySQL client not found — skipping MariaDB provisioning."
fi

# ════════════════════════ 4b. PostgreSQL (apt fallback) ════════════════════════
log "Provisioning PostgreSQL…"
if ! command -v psql >/dev/null 2>&1; then
  apt_install postgresql postgresql-contrib || warn "PostgreSQL install failed — PostgreSQL features will be unavailable."
fi
if command -v psql >/dev/null 2>&1; then
  service_start postgresql || true
  # Ubuntu packages create cluster 'main' automatically; ensure it is up
  if command -v pg_lsclusters >/dev/null 2>&1; then
    $SUDO pg_lsclusters --no-header 2>/dev/null | awk '{print $1" "$2}' | while read -r vname cl; do
      [ -n "$vname" ] && [ -n "$cl" ] && $SUDO pg_ctlcluster "$vname" "$cl" start >/dev/null 2>&1 || true
    done
  fi
  if wait_for_port 127.0.0.1 5432 25; then PG_OK=1; ok "PostgreSQL is listening on 127.0.0.1:5432"; else warn "PostgreSQL not reachable yet — continuing."; fi
  log "Provisioning '${PG_ADMIN_USER}' superuser…"
  $SUDO -u postgres psql -v ON_ERROR_STOP=1 <<SQL
DO \$\$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${PG_ADMIN_USER}') THEN
    CREATE ROLE ${PG_ADMIN_USER} LOGIN SUPERUSER PASSWORD '${PG_ADMIN_PASSWORD}';
  ELSE
    ALTER ROLE ${PG_ADMIN_USER} WITH LOGIN SUPERUSER PASSWORD '${PG_ADMIN_PASSWORD}';
  END IF;
END
\$\$;
SQL
  ok "PostgreSQL superuser ready"
else
  warn "psql not found — skipping PostgreSQL provisioning."
fi

# ════════════════════════ 4c. MongoDB (apt fallback, optional) ════════════════════════
log "MongoDB…"
MONGO_OK=0
if command -v mongod >/dev/null 2>&1; then
  ok "MongoDB already installed ($(mongod --version 2>/dev/null | head -1 || echo present))"
  MONGO_OK=1
else
  MONGO_REPO=""
  MONGO_VER="8.0"
  case "$DISTRO_ID" in
    ubuntu)
      if [ "$DISTRO_CODENAME" = "noble" ] || [ "$DISTRO_CODENAME" = "jammy" ] || [ "$DISTRO_CODENAME" = "focal" ]; then
        MONGO_REPO="ubuntu ${DISTRO_CODENAME}/mongodb-org/${MONGO_VER}"
      fi
      ;;
    debian)
      if [ "$DISTRO_CODENAME" = "bookworm" ] || [ "$DISTRO_CODENAME" = "trixie" ]; then
        MONGO_REPO="debian ${DISTRO_CODENAME}/mongodb-org/${MONGO_VER}"
      fi
      ;;
  esac
  if [ -n "$MONGO_REPO" ] && [ -f /etc/apt/sources.list.d/mongodb-org-${MONGO_VER}.list ]; then
    MONGO_REPO="present" # already configured
  fi
  if [ -n "$MONGO_REPO" ]; then
    set +e
    if [ "$MONGO_REPO" != "present" ]; then
      log "Adding MongoDB ${MONGO_VER} apt repository ($MONGO_REPO)…"
      curl -fsSL "https://www.mongodb.org/static/pgp/server-${MONGO_VER}.asc" | $SUDO gpg --dearmor -o "/usr/share/keyrings/mongodb-server-${MONGO_VER}.gpg" && \
      echo "deb [signed-by=/usr/share/keyrings/mongodb-server-${MONGO_VER}.gpg] http://repo.mongodb.org/apt/${MONGO_REPO} main" | $SUDO tee "/etc/apt/sources.list.d/mongodb-org-${MONGO_VER}.list" >/dev/null && \
      apt_update && \
      $SUDO DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends mongodb-org-server mongodb-mongosh
      RC=$?
    else
      $SUDO DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends mongodb-org-server mongodb-mongosh
      RC=$?
    fi
    set -e
    if [ "${RC:-1}" -eq 0 ] && command -v mongod >/dev/null 2>&1; then
      MONGO_OK=1
      service_start mongod || $SUDO mongod --fork --logpath /var/log/mongod.log --dbpath /var/lib/mongodb >/dev/null 2>&1 || true
      if wait_for_port 127.0.0.1 27017 25; then MONGO_OK=1; ok "MongoDB is listening on 127.0.0.1:27017"; else warn "mongod not reachable yet — continuing."; fi
    else
      warn "MongoDB could not be installed automatically — the panel remains fully functional for MySQL/PostgreSQL."
      warn "You can point the panel at any external MongoDB later in Settings → Engine Instances."
    fi
  else
    warn "No MongoDB repository mapping for ${DISTRO_ID}/${DISTRO_CODENAME} — skipping MongoDB."
    warn "Configure an external MongoDB in Settings → Engine Instances, or install mongod manually."
  fi
fi

  ENGINES_VIA="apt"
fi

# ════════════════════════ 5. Panel install & seed ════════════════════════
log "Step 5 — Panel dependencies, seed & start"
if [ -f package-lock.json ]; then
  npm ci --no-audit --no-fund || npm install --no-audit --no-fund
else
  npm install --no-audit --no-fund
fi
ok "npm dependencies installed"

if ! node scripts/seed.js; then
  die "Seeding failed — see the output above. The panel was NOT started."
fi

chmod +x scripts/start.sh scripts/stop.sh || true
if ! ./scripts/start.sh; then
  die "Panel failed to start — see data/logs/panel.log"
fi

# ── Final verification: are the engines actually reachable? ──
log "Verifying database engines…"
DOWN=0
check_engine() { # label port
  if wait_for_port 127.0.0.1 "$2" 3; then
    echo -e "  ${GREEN}✔${NC} $1 — 127.0.0.1:$2"
  else
    echo -e "  ${RED}✘${NC} $1 — 127.0.0.1:$2 (unreachable)"
    DOWN=$((DOWN + 1))
  fi
}
check_engine "MySQL"      "${MYSQL_PORT:-3306}"
check_engine "PostgreSQL" "${PG_PORT:-5432}"
check_engine "MongoDB"    "${MONGO_PORT:-27017}"

echo ""
echo -e "${BOLD}════════════════════════════════════════════════════════════${NC}"
if [ "$DOWN" -eq 0 ]; then
  echo -e "${BOLD}  ZK-DB PANEL is ready${NC}"
else
  echo -e "${YELLOW}${BOLD}  ZK-DB PANEL is running — but ${DOWN} engine(s) unreachable${NC}"
fi
echo -e "  Local URL    : ${GREEN}http://localhost:${PORT}${NC}"
echo -e "  Health check : http://localhost:${PORT}/api/health"
echo -e "  Login        : ${BOLD}admin@gmail.com${NC} / ${BOLD}admin123${NC}   ${YELLOW}(change immediately)${NC}"
ENGINE_LINE="docker compose (isolated containers)"
if [ "${ENGINES_VIA:-apt}" != "docker" ]; then ENGINE_LINE="native apt packages"; fi
echo -e "  Engines      : ${ENGINE_LINE}"
if [ -n "${CODESPACES_NAME:-}" ]; then
  echo -e "  Codespaces   : panel   →  https://${CODESPACES_NAME}-${PORT}.app.github.dev"
  echo -e "                 mysql   →  ${CODESPACES_NAME}-3306.app.github.dev:443 (TLS, port 3306)"
  echo -e "                 postgres→  ${CODESPACES_NAME}-5432.app.github.dev:443 (TLS, port 5432)"
  echo -e "                 mongodb →  ${CODESPACES_NAME}-27017.app.github.dev:443 (TLS, port 27017)"
  echo -e "                 (set each port's visibility to ${BOLD}Public${NC} in the PORTS tab to connect from outside)"
else
  echo -e "  Engines      : mysql 127.0.0.1:3306 · postgres 127.0.0.1:5432 · mongo 127.0.0.1:27017"
fi
echo -e "${BOLD}════════════════════════════════════════════════════════════${NC}"
if [ "$DOWN" -ne 0 ]; then
  echo ""
  echo -e "${YELLOW}  ⚠ Some engines are not reachable. The panel itself is up, but database"
  echo -e "    features for the unreachable engine(s) will fail until they are running.${NC}"
  echo "  Fix hints:"
  echo "    docker compose ps && docker compose logs -f mysql   # Docker path"
  echo "    sudo systemctl status mariadb postgresql mongod    # apt path"
  echo "    ./install.sh                                       # re-run (idempotent)"
  echo "    FORCE_APT=1 ./install.sh                           # force native provisioning"
fi
echo ""
echo "Useful commands:"
echo "  ./scripts/start.sh     — start the panel"
echo "  ./scripts/stop.sh      — stop the panel"
echo "  npm run health         — verify /api/health"
echo "  npm run create-admin   — reset/create an administrator"
echo "  ./scripts/backup-all.sh — back up every database via the API"
echo "  docker compose ps      — engine containers (or: docker-compose ps)"
echo "  docker compose logs -f — follow engine logs"
echo "Logs: data/logs/panel.log"
