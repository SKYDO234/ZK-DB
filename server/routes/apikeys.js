'use strict';
const express = require('express');
const { db } = require('../db');
const { authenticate, wrap, ROLE_RANK } = require('../auth');
const { audit } = require('../audit');
const { generateApiKey, sha256 } = require('../crypto');

const router = express.Router();
router.use(authenticate);

router.get('/', wrap(async (req, res) => {
  const rows = db.all(
    `SELECT k.id, k.name, k.prefix, k.role, k.last_used_at, k.created_at, k.revoked, u.email AS owner_email
       FROM api_keys k JOIN users u ON u.id = k.user_id
      WHERE k.revoked = 0 ${req.user.role === 'admin' && req.query.all === 'true' ? '' : 'AND k.user_id = ?'} ORDER BY k.id DESC`,
    req.user.role === 'admin' && req.query.all === 'true' ? [] : [req.user.id]
  );
  res.json({ keys: rows });
}));

router.post('/', wrap(async (req, res) => {
  const { name, role } = req.body || {};
  const vName = String(name || '').trim();
  if (vName.length < 2 || vName.length > 80) return res.status(400).json({ error: 'Key name must be 2–80 characters' });
  let vRole = ['admin', 'manager', 'viewer'].includes(role) ? role : 'viewer';
  // Non-admins cannot mint keys more powerful than themselves
  if ((ROLE_RANK[vRole] || 0) > (ROLE_RANK[req.user.role] || 0)) vRole = req.user.role;
  if (vRole === 'admin' && req.user.role !== 'admin') vRole = req.user.role;
  const key = generateApiKey();
  const prefix = key.slice(0, 10);
  const result = db.run(
    `INSERT INTO api_keys(user_id, name, key_hash, prefix, role) VALUES (?,?,?,?,?)`,
    [req.user.id, vName, sha256(key), prefix, vRole]
  );
  audit(req, 'apikeys.create', 'api_key', `Created API key "${vName}" (${vRole})`);
  res.status(201).json({ id: Number(result.lastInsertRowid), name: vName, role: vRole, prefix, key });
}));

router.delete('/:id', wrap(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const key = db.get('SELECT * FROM api_keys WHERE id = ?', [id]);
  if (!key) return res.status(404).json({ error: 'API key not found' });
  if (key.user_id !== req.user.id && req.user.role !== 'admin') return res.status(403).json({ error: 'You can only revoke your own API keys' });
  db.run('UPDATE api_keys SET revoked = 1 WHERE id = ?', [id]);
  audit(req, 'apikeys.revoke', 'api_key', `Revoked API key "${key.name}" (prefix ${key.prefix})`);
  res.json({ ok: true });
}));

module.exports = router;
