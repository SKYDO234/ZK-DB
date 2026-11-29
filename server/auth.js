'use strict';
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const config = require('./config');
const { db } = require('./db');
const { sha256 } = require('./crypto');

const ROLE_RANK = { viewer: 1, manager: 2, admin: 3 };

function signToken(user) {
  return jwt.sign(
    { sub: user.id, email: user.email, role: user.role, name: user.name },
    config.jwtSecret,
    { expiresIn: `${config.sessionExpiryHours}h` }
  );
}

function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id, name: u.name, email: u.email, role: u.role, status: u.status,
    avatar_color: u.avatar_color, created_at: u.created_at, last_login: u.last_login,
  };
}

function verifyPassword(plain, hash) {
  try { return bcrypt.compareSync(String(plain), hash); } catch { return false; }
}

/**
 * Express middleware: accepts Bearer JWT or X-API-Key.
 * Populates req.user = {id, email, name, role, via}
 */
function authenticate(req, res, next) {
  const apiKey = req.headers['x-api-key'];
  if (apiKey) {
    const row = db.get('SELECT * FROM api_keys WHERE key_hash = ? AND revoked = 0', [sha256(apiKey)]);
    if (!row) return res.status(401).json({ error: 'Invalid API key' });
    const user = db.get('SELECT * FROM users WHERE id = ? AND status = ?', [row.user_id, 'active']);
    if (!user) return res.status(401).json({ error: 'API key owner is not active' });
    try { db.run(`UPDATE api_keys SET last_used_at = datetime('now') WHERE id = ?`, [row.id]); } catch {}
    // API key role is the minimum of key role and owner role (can't escalate)
    const role = ROLE_RANK[row.role] <= ROLE_RANK[user.role] ? row.role : user.role;
    req.user = { id: user.id, email: user.email, name: user.name, role, via: 'api_key', api_key_id: row.id };
    return next();
  }

  const header = req.headers.authorization || '';
  const m = header.match(/^Bearer\s+(.+)$/i);
  if (!m) return res.status(401).json({ error: 'Authentication required' });
  try {
    const payload = jwt.verify(m[1], config.jwtSecret);
    const user = db.get('SELECT * FROM users WHERE id = ?', [payload.sub]);
    if (!user || user.status !== 'active') {
      return res.status(401).json({ error: 'Account not found or suspended' });
    }
    req.user = { id: user.id, email: user.email, name: user.name, role: user.role, via: 'jwt' };
    next();
  } catch (e) {
    return res.status(401).json({ error: 'Invalid or expired session' });
  }
}

/** Require minimum role. */
function requireRole(minRole) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Authentication required' });
    if ((ROLE_RANK[req.user.role] || 0) < ROLE_RANK[minRole]) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }
    next();
  };
}

const requireAdmin = requireRole('admin');
const requireManager = requireRole('manager');

/** Parse a positive int query param with default. */
function intParam(v, def, max) {
  const n = parseInt(v, 10);
  if (Number.isNaN(n) || n < 0) return def;
  return max ? Math.min(n, max) : n;
}

/** Standard async wrapper so route handlers can throw. */
function wrap(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}

module.exports = { signToken, publicUser, verifyPassword, authenticate, requireRole, requireAdmin, requireManager, intParam, wrap, ROLE_RANK };
