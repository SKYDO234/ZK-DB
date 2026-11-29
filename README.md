# ZK-DB PANEL

**Production-style database management platform for MySQL, PostgreSQL and MongoDB — running directly inside GitHub Codespaces or any Ubuntu/Debian host, with Docker-isolated engines and persistent volumes.**

Real `CREATE/DROP DATABASE` on live engines, dedicated least-privilege per-database users, an encrypted credential vault (AES-256-GCM), bcrypt + JWT auth with RBAC (admin/manager/viewer), API keys, a SQL/MongoDB query console, scheduled & on-demand backups with one-click restore, live CPU/RAM/disk monitoring, a complete audit trail — and a modern dark responsive UI with 19 pages.

---

## Architecture

```
┌──────────────────────── GitHub Codespaces / Ubuntu host ─────────────────────┐
│                                                                              │
│   ┌──────────────┐    ┌──────────────────────────────────────────────┐      │
│   │ ZK-DB PANEL  │    │  Docker Compose stack (docker-compose.yml)   │      │
│   │ Node.js 22   │    │  ┌─────────┐ ┌───────────┐ ┌──────────────┐  │      │
│   │ Express REST │◀──▶│  │ mysql8.0│ │ postgres16│ │ mongo 8.0    │  │      │
│   │ SPA (static) │    │  │ :3306   │ │ :5432     │ │ :27017       │  │      │
│   │ :8080        │    │  └────┬────┘ └─────┬─────┘ └──────┬───────┘  │      │
│   └──────┬───────┘    │       └────────────┴──────────────┘          │      │
│          │            │      zkdb-mysql-data · zkdb-postgres-data    │      │
│   SQLite │            │             · zkdb-mongo-data                 │      │
│   vault  │            └──────────────────────────────────────────────┘      │
│   data/  │            (optional: `docker compose --profile full` also       │
│          │             containerizes the panel itself)                       │
└──────────┼───────────────────────────────────────────────────────────────────┘
           │ forwarded ports (8080 panel · 3306 · 5432 · 27017)
           ▼
   Your browser / external apps (TLS via app.github.dev when ports are Public)
```

- **Engines are real, isolated Docker services** with named persistent volumes — data survives Codespace rebuilds of the workspace layer.
- **The panel** is a Node.js/Express app serving a dependency-free static SPA (hash routing) — no build step.
- **Panel metadata** (users, encrypted credentials, backups records, audit logs, settings) lives in a local SQLite vault (`node:sqlite`, WAL mode) under `data/`.
- **Secrets** for the engines are generated per install into `.env` (chmod 600), and stored in the vault encrypted with AES-256-GCM.

---

## Feature map

| Area | What works |
|---|---|
| **Authentication** | Login · **self-service Register** (optional, viewer-only, admin-togglable) · JWT sessions · bcrypt · rate limiting · profile/password management |
| **RBAC** | `admin` (everything incl. drops/restores/settings/users) · `manager` (create databases/users, backups, import/export, reveal credentials) · `viewer` (read-only browsing + own profile) · global **manager read-only mode** |
| **Databases** | Create/drop on MySQL·PostgreSQL·MongoDB with charset/collation, **dedicated least-privilege users** + generated passwords, per-database backup schedules & retention, size/table stats |
| **Engine pages** | Dedicated MySQL / PostgreSQL / MongoDB dashboards with instance health, live test buttons |
| **Query Console** | Engine-aware: SQL with row caps, Mongo `find`/`aggregate`/`runCommand` (EJSON), Ctrl+Enter, history |
| **Backups** | Manual & cron-scheduled · native `mysqldump`/`pg_dump` with built-in logical-dump fallback · Mongo EJSON dumps · retention pruning · optional AES-256-GCM encryption · download · per-database or fleet-wide (`scripts/backup-all.sh`) |
| **Restore** | Dedicated **Restore** page: restore any stored backup (typed confirmation) or upload a `.sql`/`.json` dump; transparently decrypts `.enc` backups |
| **Monitoring** | Live CPU/RAM/disk/load, per-minute history charts, per-engine server stats (version, connections, uptime, size, table count) |
| **Logs** | Full audit trail: auth, reveals, creates, drops, restores, backups — filterable, CSV export |
| **API keys** | Scoped `X-API-Key` auth with role cap, usage tracking, revoke |
| **Admin Panel** | One-glance console: resources, engine health (test-all), security toggles (registration / read-only mode / backup encryption), failed-backup triage, quick actions |
| **Settings** | Panel identity, accent theme, instance management (add/test/edit/remove external engines) |

Pages: **Login · Register · Dashboard · All Databases · MySQL · PostgreSQL · MongoDB · Create Database · Database Details · Query Console · Backups · Restore · Users & Roles · API Keys · Activity Logs · Monitoring · System Info · Settings · Profile · Admin Panel**

---

## Quick start (GitHub Codespaces)

1. This repository is Codespaces-ready (`.devcontainer/devcontainer.json` uses Ubuntu 24.04 + docker-in-docker, forwards 8080/3306/5432/27017, and runs `install.sh` automatically on create).
2. Or open any Codespace and run:
   ```bash
   ./install.sh
   ```
3. The installer will: install dependencies → install **Docker** if needed (falling back to native apt provisioning if Docker is unavailable) → start `mysql:8.0`, `postgres:16-alpine`, `mongo:8.0` with persistent volumes → wait for health checks → generate `.env` with random secrets → run migrations + seed → start the panel → **print the access URL**:
   ```
   http://localhost:8080
   https://<codespace-name>-8080.app.github.dev   (forwarded)
   Login: admin@gmail.com / admin123  (change immediately)
   ```

### Quick start (any Ubuntu/Debian host)

```bash
git clone https://github.com/SKYDO234/ZK-DB.git && cd ZK-DB
./install.sh
```
`install.sh` is idempotent — safe to re-run. Override the panel port: `PORT=9090 ./install.sh`. Force native packages instead of Docker: `FORCE_APT=1 ./install.sh`.

### Default credentials

| What | Credentials |
|---|---|
| Panel admin | **`admin@gmail.com`** / **`admin123`** (first install only — change it!) |
| MySQL | user `root` + random password from `.env` (`MYSQL_ADMIN_PASSWORD`) — root is required to provision per-database users |
| PostgreSQL | superuser `zkpanel` + random password from `.env` (`PG_ADMIN_PASSWORD`) |
| MongoDB | root `zkpanel` + random password from `.env` (`MONGO_ADMIN_PASSWORD`, root role on `admin`) |

The panel's seeded "Local …" instances use these automatically.

---

## Connecting from outside (Codespaces forwarding)

Apps **inside** the Codespace use `127.0.0.1:3306|5432|27017` directly. To connect from your laptop or external services:

1. Open the **PORTS** tab in VS Code, right-click the port → **Port Visibility → Public**.
2. Connect to `https://<codespace-name>-<port>.app.github.dev` on **443** with **TLS** — e.g. `postgresql://user:pass@<name>-5432.app.github.dev:443/mydb?sslmode=require`.

The panel shows these per-database external connection strings under **Database Details → Connection** (host/port/TLS) and after "Reveal credentials" (full engine URLs with credentials). Ports already listed: `8080` panel (opens in browser automatically).

---

## What `install.sh` does, step by step

1. **System deps** — curl, git, build-essential, sqlite, openssl, lsof…
2. **Node.js 22** via NodeSource (if missing/older than 20)
3. **Engine strategy + secrets** — detects/installs **Docker** (`docker.io` + Compose v2 from apt, systemd/service/dockerd fallback), or honors `FORCE_APT=1`; writes `.env` (chmod 600) with random `JWT_SECRET`, `ENCRYPTION_KEY`, MySQL/PostgreSQL/MongoDB passwords
4. **Engines** — Docker path: `docker compose up -d mysql postgres mongo` + 150s health wait · apt fallback: MariaDB + PostgreSQL provisioned (`zkpanel` superusers) and MongoDB 8.0 from the official apt repo when available
5. **Panel** — `npm ci`, schema migrations, seed (admin + Local instances + default settings), start on `$PORT`, wait for `/api/health`, print access URLs

Useful follow-ups:

```bash
./scripts/start.sh        # start the panel (idempotent, waits for /api/health)
./scripts/stop.sh         # stop it
npm run health            # one-shot health probe
npm run create-admin      # reset/create an administrator
./scripts/backup-all.sh   # back up every registered database via the API
docker compose ps         # engine container status
docker compose logs -f    # engine logs
docker compose stop       # stop engines (data persists in named volumes)
```

---

## Configuration (`.env`)

| Variable | Default | Purpose |
|---|---|---|
| `PORT` / `HOST` | `8080` / `0.0.0.0` | Panel listen address |
| `JWT_SECRET` / `ENCRYPTION_KEY` | generated | Session signing / AES-256-GCM vault key |
| `SESSION_EXPIRY_HOURS` | `12` | JWT lifetime |
| `DATA_DIR` / `DB_PATH` / `BACKUP_DIR` | `./data…` | Vault DB, backups, uploads |
| `MYSQL_ADMIN_USER` / `MYSQL_ADMIN_PASSWORD` | `root` / random | Docker path bootstrap (apt path provisions `zkpanel`) |
| `PG_ADMIN_USER` / `PG_ADMIN_PASSWORD` | `zkpanel` / random | PostgreSQL superuser (`POSTGRES_USER`) |
| `MONGO_ADMIN_USER` / `MONGO_ADMIN_PASSWORD` | `zkpanel` / random | Mongo root user (`MONGO_INITDB_ROOT_*`) |
| `*_HOST` / `*_PORT` | `127.0.0.1` / standard | Engine endpoints (change for external engines) |
| `BACKUP_RETENTION_DEFAULT` | `7` | Completed backups kept per database |
| `BACKUP_ENCRYPTION` | `false` | Store new backups AES-256-GCM (`*.enc`) |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | `admin@gmail.com` / `admin123` | First-run administrator |
| `CODESPACES_NAME` | auto | Enables forwarded-URL hints in the UI |

> Shorter-than-expected secrets automatically fall back to per-install random file secrets in `data/` so the panel never runs on public keys — still, set your own in real deployments.

### Optional: panel in Docker too
```bash
docker compose --profile full up -d --build   # builds Dockerfile, panel on :8080, engines on internal network
```

---

## Roles

| Capability | viewer | manager | admin |
|---|:-:|:-:|:-:|
| Dashboard, monitoring, profile, own API keys | ✔ | ✔ | ✔ |
| Browse databases/tables/documents/collections | ✔ | ✔ | ✔ |
| Read-only queries | ✔ | ✔ | ✔ |
| Create databases / users / collections / rows | — | ✔ | ✔ |
| Mutating queries (unless global read-only mode) | — | ✔¹ | ✔ |
| Backups (create/schedule), import, export, reveal creds | — | ✔ | ✔ |
| Drop databases, **restore**, manage users/instances/settings, CSV log export, register toggle | — | — | ✔ |

Self-registered accounts are always `viewer` until an admin promotes them.

---

## HTTP API (summary)

All endpoints are JSON under `/api`; auth via `Authorization: Bearer <jwt>` or `X-API-Key: zkd_…`.

```bash
TOKEN=$(curl -s -X POST $URL/api/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"admin@gmail.com","password":"admin123"}' | jq -r .token)

curl -X POST $URL/api/databases/create -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"instance_id":1,"db_name":"shop","create_user":true}'

curl -X POST $URL/api/query -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"database_id":1,"sql":"SELECT version()"}'

curl -X POST $URL/api/backups -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"database_id":1}'

curl $URL/api/health
```

Route map: `auth` (login/register/me/profile/password) · `users` · `instances` · `databases` (CRUD, tables, documents, connection, import/export, permissions) · `query` · `backups` (list/create/download/restore/restore-upload/delete) · `monitoring` · `logs` · `apikeys` · `settings` · `system` · `dashboard`.

---

## Repository layout

```
docker-compose.yml     engines (+ optional full panel profile), named volumes, healthchecks
Dockerfile             all-in-one panel image (profile "full")
.devcontainer/         Codespaces config: ports, extensions, auto-install
install.sh             one-shot installer (Docker-first, apt fallback)
.env.example           every supported variable, documented
migrations/001_init.sql idempotent schema (applied at every boot)
scripts/               start.sh · stop.sh · health.js · seed.js · create-admin.js · backup-all.sh
server/                Express API: adapters (mysql2/pg/mongodb) · backup engine · scheduler
public/                SPA: index.html · css/style.css · js/app.js (no build step)
```

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| `install.sh` says Docker unavailable | Check `docker info`; in Codespaces use the docker-in-docker devcontainer (default) or `FORCE_APT=1 ./install.sh` |
| Engine container unhealthy | `docker compose logs mysql\|postgres\|mongo` · `docker inspect zkdb-mysql --format '{{json .State.Health}}'`; ensure ports 3306/5432/27017 are free |
| Panel can't connect to engines | Confirm `.env` credentials match the running engines (fresh installs: delete `.env`, keep/drop `data/` deliberately, re-run `./install.sh`) |
| Port already in use | Set `PORT` in `.env` (panel) or `MYSQL_PORT`/`PG_PORT`/`MONGO_PORT` (engines, via compose) and re-run |
| Forgot admin password | `npm run create-admin -- admin@gmail.com 'NewStrongPass1!'` |
| Backups slow on huge DBs | Native binaries are auto-detected (`mysqldump`, `pg_dump`); inside the slim panel container they are absent → logical dump is used |
| MongoDB missing | It's optional: install via your distro or point at an external server in **Settings → Engine Instances** |
| Full reset | Stop panel, `./scripts/stop.sh`; drop volumes: `docker compose down -v`; `rm -rf data .env && ./install.sh` |
| Codespace URL 404s after rebuild | Ensure port 8080 visibility is Private/Public as intended; `./scripts/start.sh` to restart |

---

## Security notes

- Change `admin123` immediately; toggle off/delete API keys you don't use; keep `registration_enabled=false` unless you want open sign-ups.
- Restrict the panel's network exposure; put TLS in front (Codespaces forwarding, Caddy, nginx).
- All secrets in the vault are AES-256-GCM encrypted; JWT verification, bcrypt, per-IP auth rate limits, security headers and parameterized SQL everywhere.
- Review the audit log (`/logs` → CSV export) — credential reveals and restores are always recorded.

## License

MIT — see `package.json`.
