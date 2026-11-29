'use strict';
require('dotenv').config();
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.resolve(ROOT, process.env.DATA_DIR || './data');

// ── Secrets ────────────────────────────────────────────────────
// In production both MUST be provided via environment (install.sh generates them).
// In development we derive ephemeral-but-stable secrets stored in DATA_DIR so the
// app remains usable without manual configuration.
function stableSecret(envVal, fileName, bytes) {
  if (envVal && !envVal.startsWith('change-me')) return envVal;
  try {
    const p = path.join(DATA_DIR, fileName);
    if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8').trim();
    const secret = crypto.randomBytes(bytes).toString('hex');
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(p, secret, { mode: 0o600 });
    return secret;
  } catch {
    return crypto.randomBytes(bytes).toString('hex');
  }
}

try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch {}

const config = {
  env: process.env.NODE_ENV || 'production',
  isProd: (process.env.NODE_ENV || 'production') === 'production',
  host: process.env.HOST || '0.0.0.0',
  port: parseInt(process.env.PORT || '8080', 10),
  panelUrl: process.env.PANEL_URL || '',
  dataDir: DATA_DIR,
  dbPath: path.resolve(ROOT, process.env.DB_PATH || path.join(DATA_DIR, 'zkdb.sqlite')),
  backupDir: path.resolve(ROOT, process.env.BACKUP_DIR || path.join(DATA_DIR, 'backups')),
  jwtSecret: stableSecret(process.env.JWT_SECRET, '.jwt_secret', 48),
  encryptionKey: stableSecret(process.env.ENCRYPTION_KEY, '.encryption_key', 32),
  sessionExpiryHours: Math.max(1, parseInt(process.env.SESSION_EXPIRY_HOURS || '12', 10) || 12),
  bcryptRounds: Math.max(8, Math.min(14, parseInt(process.env.BCRYPT_ROUNDS || '10', 10) || 10)),
  defaultRetention: Math.max(1, parseInt(process.env.BACKUP_RETENTION_DEFAULT || '7', 10) || 7),
  backupEncryption: String(process.env.BACKUP_ENCRYPTION || 'false').toLowerCase() === 'true',
  admin: {
    name: process.env.ADMIN_NAME || 'Administrator',
    email: (process.env.ADMIN_EMAIL || 'admin@gmail.com').toLowerCase(),
    password: process.env.ADMIN_PASSWORD || 'admin123',
  },
  version: require('../package.json').version,
  startedAt: Date.now(),
};

// Public reachability hint for Codespaces: https://<name>-<port>.app.github.dev
// (port visibility must be "Public" in the PORTS tab). Empty when not in Codespaces.
function externalUrl(port) {
  const name = process.env.CODESPACES_NAME || process.env.CODESPACE_NAME || '';
  if (!name) return null;
  return { host: `${name}-${port}.app.github.dev`, port: 443, tls: true, port_visibility: 'public' };
}
config.externalUrl = externalUrl;

try { fs.mkdirSync(config.backupDir, { recursive: true }); } catch {}

module.exports = config;
