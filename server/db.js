'use strict';
// SQLite persistence layer built on node:sqlite (no native build required).
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');
const config = require('./config');

try { fs.mkdirSync(path.dirname(config.dbPath), { recursive: true }); } catch {}

const raw = new DatabaseSync(config.dbPath);
raw.exec('PRAGMA journal_mode = WAL;');
raw.exec('PRAGMA foreign_keys = ON;');
raw.exec('PRAGMA busy_timeout = 5000;');

// ── Apply migrations ───────────────────────────────────────────
const migrationFile = path.join(__dirname, '..', 'migrations', '001_init.sql');
if (fs.existsSync(migrationFile)) {
  raw.exec(fs.readFileSync(migrationFile, 'utf8'));
}

// ── better-sqlite3-style query helpers ─────────────────────────
const db = {
  raw,
  prepare(sql) { return raw.prepare(sql); },
  run(sql, params) { return raw.prepare(sql).run(...(params || [])); },
  get(sql, params) { return raw.prepare(sql).get(...(params || [])); },
  all(sql, params) { return raw.prepare(sql).all(...(params || [])); },
  exec(sql) { return raw.exec(sql); },
  transaction(fn) {
    raw.exec('BEGIN');
    try { const out = fn(); raw.exec('COMMIT'); return out; }
    catch (e) { try { raw.exec('ROLLBACK'); } catch {} throw e; }
  },
};

// ── Settings helpers ───────────────────────────────────────────
function getSetting(key, fallback) {
  const row = db.get('SELECT value FROM settings WHERE key = ?', [key]);
  return row ? row.value : fallback;
}
function setSetting(key, value) {
  db.run('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, String(value)]);
}
function getAllSettings() {
  const out = {};
  for (const row of db.all('SELECT key, value FROM settings')) out[row.key] = row.value;
  return out;
}

// ── Seeds: default settings, instances, admin user ─────────────
function seedDefaults() {
  const defaults = {
    panel_name: 'ZK-DB PANEL',
    panel_tagline: 'Database Management Platform',
    session_expiry_note: '',
    readonly_mode: 'false',          // when true, non-admin roles cannot run mutating SQL/commands
    backup_encryption: String(config.backupEncryption),
    default_backup_retention: String(config.defaultRetention),
    registration_enabled: 'false',
    theme_accent: 'indigo',
    date_format: 'YYYY-MM-DD HH:mm',
  };
  for (const [k, v] of Object.entries(defaults)) {
    if (getSetting(k, null) === null) setSetting(k, v);
  }

  // Seed local engine instances from environment (first run only)
  const bcrypt = require('bcryptjs');
  void bcrypt; // (kept for symmetry; hashing happens in seedAdmin)
  const { encrypt } = require('./crypto');
  const instanceCount = db.get('SELECT COUNT(*) AS c FROM instances').c;
  if (instanceCount === 0) {
    const env = process.env;
    const seeds = [
      { name: 'Local MySQL', engine: 'mysql', host: env.MYSQL_HOST || '127.0.0.1', port: parseInt(env.MYSQL_PORT || '3306', 10), user: env.MYSQL_ADMIN_USER || '', pass: env.MYSQL_ADMIN_PASSWORD || '', def: 1 },
      { name: 'Local PostgreSQL', engine: 'postgresql', host: env.PG_HOST || '127.0.0.1', port: parseInt(env.PG_PORT || '5432', 10), user: env.PG_ADMIN_USER || '', pass: env.PG_ADMIN_PASSWORD || '', def: 1 },
      { name: 'Local MongoDB', engine: 'mongodb', host: env.MONGO_HOST || '127.0.0.1', port: parseInt(env.MONGO_PORT || '27017', 10), user: env.MONGO_ADMIN_USER || '', pass: env.MONGO_ADMIN_PASSWORD || '', def: 1 },
    ];
    for (const s of seeds) {
      try {
        db.run(
          `INSERT INTO instances(name, engine, host, port, admin_user, admin_password_enc, is_default) VALUES (?,?,?,?,?,?,?)`,
          [s.name, s.engine, s.host, s.port, s.user, s.pass ? encrypt(s.pass) : '', s.def]
        );
      } catch (e) { console.warn('[seed] instance seed failed:', s.name, e.message); }
    }
  }
}

function seedAdmin() {
  const bcrypt = require('bcryptjs');
  const count = db.get('SELECT COUNT(*) AS c FROM users').c;
  if (count === 0) {
    const hash = bcrypt.hashSync(config.admin.password, config.bcryptRounds);
    db.run(
      `INSERT INTO users(name, email, password_hash, role, status, password_changed_at) VALUES (?,?,?,?,?,datetime('now'))`,
      [config.admin.name, config.admin.email, hash, 'admin', 'active']
    );
    console.log(`[seed] Default administrator created: ${config.admin.email}`);
  }
}

seedDefaults();
seedAdmin();

module.exports = { db, getSetting, setSetting, getAllSettings };
