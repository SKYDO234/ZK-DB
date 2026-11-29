'use strict';
// Tiny validation helpers — every route validates its own input.

const DB_NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_\-]*$/;
const MONGO_NAME_RE = /^[A-Za-z0-9_\-][A-Za-z0-9_\-.$]*$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function isDbName(v) { return DB_NAME_RE.test(String(v || '')); }
function isMongoName(v) { return MONGO_NAME_RE.test(String(v || '')); }
function isEmail(v) { return EMAIL_RE.test(String(v || '')); }

function isEngine(v) { return ['mysql', 'postgresql', 'mongodb'].includes(String(v)); }

function validateName(name, engine) {
  const v = String(name || '').trim();
  if (!v) return { ok: false, error: 'Name is required' };
  if (v.length > 64) return { ok: false, error: 'Name too long (max 64)' };
  if (engine === 'mongodb' ? !MONGO_NAME_RE.test(v) : !DB_NAME_RE.test(v)) {
    return { ok: false, error: 'Invalid name. Use letters, digits, underscore, hyphen (must start with a letter or digit).' };
  }
  return { ok: true, value: v };
}

function validatePort(p) {
  const n = parseInt(p, 10);
  if (Number.isNaN(n) || n < 1 || n > 65535) return { ok: false, error: 'Port must be 1–65535' };
  return { ok: true, value: n };
}

function validateHost(h) {
  const v = String(h || '').trim();
  if (!v) return { ok: false, error: 'Host is required' };
  if (!/^[A-Za-z0-9._\-:]+$/.test(v)) return { ok: false, error: 'Invalid host' };
  return { ok: true, value: v };
}

function clampInt(v, def, min, max) {
  const n = parseInt(v, 10);
  if (Number.isNaN(n)) return def;
  return Math.min(max, Math.max(min, n));
}

module.exports = { isDbName, isMongoName, isEmail, isEngine, validateName, validatePort, validateHost, clampInt, DB_NAME_RE };
