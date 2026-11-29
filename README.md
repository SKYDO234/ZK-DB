# ZK-DB PANEL

**Production-ready database management platform for MySQL, PostgreSQL and MongoDB — one dark, fast, self-hosted control plane.**

ZK-DB PANEL provisions real databases, manages least-privilege credentials, runs SQL/queries in a built-in console, ships automated backups and restores, watches CPU/RAM/disk in real time, and keeps a full audit trail — all behind JWT/API-key authentication with role-based access control.

> Built for GitHub Codespaces and any Ubuntu/Debian Linux host. No external SaaS required; panel metadata lives in a local SQLite vault (`node:sqlite`), credentials are encrypted at rest with AES-256-GCM.

---

## Features

| Area | What you get |
|---|---|
| **Databases** | Real `CREATE DATABASE` / `DROP DATABASE` on MySQL, PostgreSQL **and** MongoDB; dedicated per-database users with generated passwords; charset/collation selection; connection strings |
| **Engine pages** | Dedicated MySQL, PostgreSQL and MongoDB views with instance health checks |
| **Query console** | Engine-aware console — SQL with row limits, MongoDB `find` / `aggregate` / `runCommand` (EJSON), query history, Ctrl+Enter |
| **Tables & documents** | Browse tables/collections, pagination, column/index inspection, MongoDB document insert/edit/delete, arbitrary EJSON filters |
| **Backups** | Manual & scheduled (cron) backups; native `mysqldump`/`pg_dump` when available with built-in logical-dump fallback; retention pruning; optional AES-256-GCM backup encryption; restore from stored backups or uploaded dumps; download |
| **Monitoring** | Live CPU/RAM/disk/load + per-database server stats (version, connections, uptime, size), 1-minute history charts |
| **Import / Export** | One-click SQL/EJSON dump download; upload & apply `.sql`/`.json` dumps |
| **API keys** | Scoped programmatic keys (`X-API-Key`), role-capped, revocable, last-used tracking |
| **RBAC** | `admin` (full control) · `manager` (databases/backups/import/export) · `viewer` (read-only); optional global read-only mode for managers |
| **Audit** | Every mutating action logged with user, IP, status; filterable; CSV export |
| **Settings** | Panel identity, accent theme, read-only mode, backup encryption, retention defaults, engine instance management |
| **Security** | bcrypt passwords, JWT sessions (configurable expiry), AES-256-GCM for all stored secrets, rate-limited auth, security headers, secret-free process listing |

---

## Requirements

- **Ubuntu 22.04 / 24.04** or **Debian 12+** (GitHub Codespaces "Blank" template works out of the box)
- **Node.js ≥ 20** (install.sh installs Node 22 automatically if missing)
- **MariaDB/MySQL** and **PostgreSQL** — installed & provisioned automatically by `install.sh`
- **MongoDB** — installed automatically when a supported MongoDB apt repo exists for your distro, otherwise optional
- Outbound access from the server to the database ports (localhost by default)

---

## Quick start (GitHub Codespaces)

1. Open this repository in a Codespace.
2. Run:

   ```bash
   ./install.sh
   ```

3. The script installs everything, initializes the engines, seeds the panel, **starts it and prints the URL**:

   ```
   Local URL    : http://localhost:8080
   Login        : admin@gmail.com / admin123
   ```

4. Open the forwarded port `8080` in the **PORTS** tab (Codespaces auto-forwards).

### Quick start (any Ubuntu/Debian host)

```bash
git clone https://github.com/SKYDO234/ZK-DB.git && cd ZK-DB
./install.sh
```

`./install.sh` is idempotent — re-running upgrades dependencies and re-seeds without touching existing data. Custom port: `PORT=9090 ./install.sh`.

---

## Default credentials

| Account | Credentials |
|---|---|
| Administrator | **`admin@gmail.com`** / **`admin123`** (created on first install — change it immediately) |
| MySQL/PostgreSQL superuser | `zkpanel` / random per-install password (written to `.env`) |

MongoDB on a fresh install is **localhost-only with no auth** until you set credentials on the instance in *Settings → Engine Instances*. For production, create a root user in `mongosh` and add it to the Local MongoDB instance (or point the panel at your secured Atlas/replica set).

---

## What `install.sh` does, step by step

1. **System packages** — curl, git, build toolchain, sqlite, openssl… (failure-tolerant)
2. **Node.js 22** via NodeSource if `node` is missing or older than 20
3. **`.env`** — generated with random `JWT_SECRET` / `ENCRYPTION_KEY` and random DB superuser passwords (an existing `.env` is preserved)
4. **MariaDB** — installs server/client, starts it, provisions superuser `zkpanel` (localhost + 127.0.0.1 + `%`) with `GRANT OPTION`
5. **PostgreSQL** — installs + starts the cluster (`pg_ctlcluster`), provisions superuser `zkpanel` (handles both fresh clusters and pre-existing roles)
6. **MongoDB 8.0** — adds the official apt repo for your distro codename (Ubuntu jammy/noble/focal, Debian bookworm/trixie) and installs `mongodb-org-server`; **on any failure it warns and continues** — the panel still manages MySQL/PostgreSQL fully and can use an external MongoDB
7. **Panel** — `npm ci`, schema migrations + seed (admin account, default engine instances, default settings), starts on `$PORT`, health-checks `/api/health`, prints the access URL

Useful follow-ups:

```bash
./scripts/start.sh        # (re)start in the background, waits for /api/health
./scripts/stop.sh         # stop
npm run health            # one-shot health probe (exit 0/1)
npm run create-admin -- you@example.com 'StrongPass!' "Your Name"
node scripts/seed.js      # verify admin account, instances and settings
```

---

## Manual installation (no install.sh)

```bash
npm ci
cp .env.example .env          # edit secrets at minimum!
npm start                     # or: ./scripts/start.sh
```

Schema migrations in [`migrations/001_init.sql`](migrations/001_init.sql) are applied idempotently on every boot.

---

## Configuration (`.env`)

| Variable | Default | Purpose |
|---|---|---|
| `PORT` / `HOST` | `8080` / `0.0.0.0` | Listen address |
| `JWT_SECRET` | generated | Session token signing key |
| `ENCRYPTION_KEY` | generated | AES-256-GCM key for all stored credentials & backups |
| `SESSION_EXPIRY_HOURS` | `12` | JWT lifetime |
| `DATA_DIR` / `DB_PATH` / `BACKUP_DIR` | `./data…` | Panel SQLite vault, backups, uploads |
| `MYSQL_*` / `PG_*` / `MONGO_*` | localhost | Used **once** to seed the Local instances on first boot |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | `admin@gmail.com` / `admin123` | First-run administrator |
| `BACKUP_RETENTION_DEFAULT` | `7` | Completed backups kept per database |
| `BACKUP_ENCRYPTION` | `false` | Encrypt new backup files at rest (toggle also in Settings) |

> Secrets shorter than acceptable fall back to per-install random file secrets in `data/.jwt_secret` / `data/.encryption_key`, so a fresh clone is never running with public keys — but set your own via `.env` for anything real.

---

## Roles

| Capability | viewer | manager | admin |
|---|:-:|:-:|:-:|
| Dashboard, monitoring, own profile, own API keys | ✔ | ✔ | ✔ |
| Browse databases/tables/documents, download backups | ✔ | ✔ | ✔ |
| Run read-only queries | ✔ | ✔ | ✔ |
| Create databases / collections / documents / rows | — | ✔ | ✔ |
| Run mutating SQL / Mongo commands | — | ✔¹ | ✔ |
| Trigger & delete backups, import dumps, export | — | ✔ | ✔ |
| Reveal connection strings | — | ✔ (audited) | ✔ (audited) |
| Drop databases, restore backups | — | — | ✔ |
| Manage users, instances, settings, CSV log export | — | — | ✔ |

¹ Unless **read-only mode** is enabled in *Settings → Security*, which restricts managers to read statements. API keys carry the owner's role capped to the key's configured role.

---

## Backups & restore

- **Manual** — *Backups → New backup* (or per-database, or the database card icon)
- **Scheduled** — per database, `backup_schedule` cron (e.g. `0 2 * * *`) + retention count; managed by the built-in `node-cron` scheduler and pruned automatically
- **Formats** — MySQL: `.sql` (native `mysqldump`, else built-in logical dump) · PostgreSQL: `.sql` (native `pg_dump` with `--clean --if-exists`, else data-only fallback) · MongoDB: `.json` (EJSON with indexes, always built-in for portability)
- **Encryption** — *Settings → Security* or `BACKUP_ENCRYPTION=true`; files stored as `*.enc`, decrypted transparently on download/restore
- **Restore** — stored backups (typed name confirmation) or uploaded dump files; both are audited and recorded
- **Downloads** — any completed backup can be downloaded from Backups or the database details page

Backup health shows up on the Dashboard (14-day bar chart) and Backups (totals) — retention keeps disk usage bounded.

---

## HTTP API (summary)

All endpoints are JSON under `/api`. Auth: `Authorization: Bearer <jwt>` or `X-API-Key: zkd_…`.

```bash
TOKEN=$(curl -s -X POST $URL/api/auth/login -H 'Content-Type: application/json' \
  -d '{"email":"admin@gmail.com","password":"admin123"}' | jq -r .token)

# Create a real database + dedicated user
curl -X POST $URL/api/databases/create -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"instance_id":1,"db_name":"shop","create_user":true}'

# Run SQL
curl -X POST $URL/api/query -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"database_id":1,"sql":"SELECT version()"}'

# Back up now and list backups
curl -X POST $URL/api/backups -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"database_id":1}'

# Health (no auth)
curl $URL/api/health
```

Full route map lives in [`server/index.js`](server/index.js) (auth, users, instances, databases, query, backups, monitoring, logs, apikeys, settings, system, dashboard).

---

## Architecture

```
public/               SPA (vanilla ES, no build step) — hash routing, 16 pages
server/
  index.js            Express app — security headers, CORS, rate limits, health, SPA fallback
  config.js           Env loading, secret bootstrap (never ships public defaults)
  db.js               node:sqlite vault — schema migration + idempotent seeds
  crypto.js           AES-256-GCM encrypt/decrypt, SHA-256 key hashing, token generation
  auth.js             JWT + API-key auth, RBAC middleware
  adapters/           mysql2 / pg / mongodb drivers behind one adapter interface
  backup.js           Logical dumps, optional native binaries, encryption, pruning
  scheduler.js        node-cron: 1-min resource snapshots + scheduled backups
  routes/             Thin REST routers; every input validated; all actions audited
migrations/001_init.sql   Idempotent schema (applied at boot)
scripts/              start.sh / stop.sh / health.js / seed.js / create-admin.js
```

Design decisions:

- **Panel metadata in SQLite** (`node:sqlite`) — zero external service required to run the panel itself; WAL mode, busy timeout set.
- **No frontend build step** — static assets served by Express; works offline-ish, trivially cached, no supply-chain surprises at deploy time.
- **Real engines, real mutations** — panel talks to your actual MariaDB/PostgreSQL/MongoDB; nothing is mocked. Where a native binary is missing, built-in dump/restore paths keep every feature functional.
- **Defense in depth** — parameterized SQL everywhere, identifier allow-listing + doubling, AES-256-GCM at rest, bcrypt at rest, per-IP auth rate limiting, full audit trail.

---

## Troubleshooting

| Symptom | Fix |
|---|---|
| `install.sh`: engine not reachable | `service mariadb start` / `service postgresql start` / `service mongod start`; check logs (`journalctl -u postgresql` or `/var/log/mongod.log`) |
| MySQL auth fails for `zkpanel` | Re-run `./install.sh` (idempotent — re-provisions) or check `.env` credentials match what MariaDB has |
| Port already in use | `PORT=8081 ./scripts/start.sh` after editing `PORT` in `.env` |
| Forgot admin password | `npm run create-admin -- admin@gmail.com 'NewStrongPass1!'` |
| Backups slow on huge databases | Native binaries (`mysqldump`, `pg_dump`) are auto-detected and preferred |
| MongoDB missing | Install it (see `./install.sh` output) or point at an external server in *Settings → Engine Instances* |
| Reset all panel state | Stop panel, `rm -rf data && ./install.sh` |

---

## Security notes

- Change the default admin password immediately; prefer strong unique passwords.
- Put the panel behind TLS (Codespaces forwarding, Caddy, nginx) for anything beyond localhost.
- Restrict panel access by network/VPN for production use; rotate API keys.
- The audit log (`/logs`) records credential reveals, restores, drops and logins — review it.
- Report issues via GitHub issues in this repository.

## License

MIT — see `package.json`.
