'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const { db } = require('../db');
const config = require('../config');
const { authenticate, requireAdmin, requireManager, wrap } = require('../auth');
const { audit } = require('../audit');
const { isEmail } = require('../validate');

const router = express.Router();
router.use(authenticate);

// List users — managers+ may view (needed for attribution dropdowns), admins manage.
router.get('/', requireManager, wrap(async (req, res) => {
  const rows = db.all('SELECT id, name, email, role, status, avatar_color, created_at, last_login FROM users ORDER BY created_at ASC');
  res.json({ users: rows });
}));

router.post('/', requireAdmin, wrap(async (req, res) => {
  const { name, email, password, role } = req.body || {};
  const vName = String(name || '').trim();
  const vEmail = String(email || '').toLowerCase().trim();
  if (vName.length < 2 || vName.length > 80) return res.status(400).json({ error: 'Name must be 2–80 characters' });
  if (!isEmail(vEmail)) return res.status(400).json({ error: 'Valid email required' });
  if (!password || String(password).length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
  const vRole = ['admin', 'manager', 'viewer'].includes(role) ? role : 'viewer';
  const exists = db.get('SELECT id FROM users WHERE email = ?', [vEmail]);
  if (exists) return res.status(409).json({ error: 'A user with this email already exists' });
  const hash = bcrypt.hashSync(String(password), config.bcryptRounds);
  const colors = ['#6366f1', '#8b5cf6', '#06b6d4', '#10b981', '#f59e0b', '#ef4444', '#ec4899'];
  const color = colors[Math.floor(Math.random() * colors.length)];
  const result = db.run(
    `INSERT INTO users(name, email, password_hash, role, status, avatar_color, password_changed_at) VALUES (?,?,?,?,?,?,datetime('now'))`,
    [vName, vEmail, hash, vRole, 'active', color]
  );
  audit(req, 'users.create', 'user', `Created user ${vEmail} (${vRole})`);
  const user = db.get('SELECT id, name, email, role, status, avatar_color, created_at FROM users WHERE id = ?', [Number(result.lastInsertRowid)]);
  res.status(201).json({ user });
}));

router.put('/:id', requireAdmin, wrap(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const target = db.get('SELECT * FROM users WHERE id = ?', [id]);
  if (!target) return res.status(404).json({ error: 'User not found' });
  const { name, email, role, status } = req.body || {};
  const updates = [], params = [];
  if (name !== undefined) {
    const v = String(name).trim();
    if (v.length < 2 || v.length > 80) return res.status(400).json({ error: 'Name must be 2–80 characters' });
    updates.push('name = ?'); params.push(v);
  }
  if (email !== undefined) {
    const v = String(email).toLowerCase().trim();
    if (!isEmail(v)) return res.status(400).json({ error: 'Invalid email' });
    const taken = db.get('SELECT id FROM users WHERE email = ? AND id != ?', [v, id]);
    if (taken) return res.status(409).json({ error: 'Email already in use' });
    updates.push('email = ?'); params.push(v);
  }
  if (role !== undefined) {
    if (!['admin', 'manager', 'viewer'].includes(role)) return res.status(400).json({ error: 'Role must be admin, manager or viewer' });
    if (target.id === req.user.id && role !== 'admin') return res.status(400).json({ error: 'You cannot demote your own account' });
    updates.push('role = ?'); params.push(role);
  }
  if (status !== undefined) {
    if (!['active', 'suspended'].includes(status)) return res.status(400).json({ error: 'Status must be active or suspended' });
    if (target.id === req.user.id && status !== 'active') return res.status(400).json({ error: 'You cannot suspend your own account' });
    updates.push('status = ?'); params.push(status);
  }
  if (!updates.length) return res.status(400).json({ error: 'Nothing to update' });
  // Guard: never allow removing the last active admin
  const demotingSelf = (role !== undefined && role !== 'admin') || (status !== undefined && status !== 'active');
  void demotingSelf;
  if (target.role === 'admin' && ((role && role !== 'admin') || (status && status !== 'active'))) {
    const admins = db.get(`SELECT COUNT(*) AS c FROM users WHERE role = 'admin' AND status = 'active'`).c;
    if (admins <= 1) return res.status(400).json({ error: 'Cannot remove the last active administrator' });
  }
  params.push(id);
  db.run(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`, params);
  audit(req, 'users.update', 'user', `Updated user ${target.email}`);
  const user = db.get('SELECT id, name, email, role, status, avatar_color, created_at, last_login FROM users WHERE id = ?', [id]);
  res.json({ user });
}));

router.put('/:id/password', requireAdmin, wrap(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const target = db.get('SELECT * FROM users WHERE id = ?', [id]);
  if (!target) return res.status(404).json({ error: 'User not found' });
  const { password } = req.body || {};
  if (!password || String(password).length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
  const hash = bcrypt.hashSync(String(password), config.bcryptRounds);
  db.run(`UPDATE users SET password_hash = ?, password_changed_at = datetime('now') WHERE id = ?`, [hash, id]);
  audit(req, 'users.password', 'user', `Reset password for ${target.email}`);
  res.json({ ok: true });
}));

router.delete('/:id', requireAdmin, wrap(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const target = db.get('SELECT * FROM users WHERE id = ?', [id]);
  if (!target) return res.status(404).json({ error: 'User not found' });
  if (target.id === req.user.id) return res.status(400).json({ error: 'You cannot delete your own account' });
  if (target.role === 'admin') {
    const admins = db.get(`SELECT COUNT(*) AS c FROM users WHERE role = 'admin' AND status = 'active'`).c;
    if (admins <= 1) return res.status(400).json({ error: 'Cannot delete the last active administrator' });
  }
  db.run('DELETE FROM users WHERE id = ?', [id]);
  audit(req, 'users.delete', 'user', `Deleted user ${target.email}`);
  res.json({ ok: true });
}));

module.exports = router;
