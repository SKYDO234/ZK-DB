'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const { db } = require('../db');
const config = require('../config');
const { signToken, publicUser, verifyPassword, authenticate, wrap } = require('../auth');
const { audit } = require('../audit');
const { isEmail } = require('../validate');
const { getSetting } = require('../db');

const router = express.Router();

// Optional self-service registration — only when the admin enables it in Settings.
// New accounts are always created as 'viewer' (least privilege) and audited.
router.post('/register', wrap(async (req, res) => {
  if (getSetting('registration_enabled', 'false') !== 'true') {
    return res.status(403).json({ error: 'Public registration is disabled. Ask an administrator to create your account.' });
  }
  const { name, email, password } = req.body || {};
  const safeName = String(name || '').trim();
  const safeEmail = String(email || '').toLowerCase().trim();
  if (safeName.length < 2 || safeName.length > 80) return res.status(400).json({ error: 'Name must be 2–80 characters' });
  if (!isEmail(safeEmail)) return res.status(400).json({ error: 'A valid email address is required' });
  if (!password || String(password).length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
  if (String(password).length > 200) return res.status(400).json({ error: 'Password too long' });
  const existing = db.get('SELECT id FROM users WHERE email = ?', [safeEmail]);
  if (existing) return res.status(409).json({ error: 'An account with this email already exists' });
  const hash = bcrypt.hashSync(String(password), config.bcryptRounds);
  const info = db.run(
    `INSERT INTO users(name, email, password_hash, role, status, password_changed_at) VALUES (?,?,?,?,'active',datetime('now'))`,
    [safeName, safeEmail, hash, 'viewer']
  );
  const user = db.get('SELECT * FROM users WHERE id = ?', [info.lastInsertRowid]);
  const token = signToken(user);
  audit(req, 'auth.register', 'user', `Self-registered viewer account ${safeEmail}`);
  res.status(201).json({ token, user: publicUser(user) });
}));

// Rate limiting handled in index.js for /api/auth
router.post('/login', wrap(async (req, res) => {
  const { email, password } = req.body || {};
  if (!isEmail(email) || !password) {
    return res.status(400).json({ error: 'A valid email and password are required' });
  }
  const user = db.get('SELECT * FROM users WHERE email = ?', [String(email).toLowerCase().trim()]);
  if (!user || !verifyPassword(password, user.password_hash)) {
    audit(req, 'auth.login', 'session', `Failed login for ${email}`, 'failed');
    return res.status(401).json({ error: 'Invalid email or password' });
  }
  if (user.status !== 'active') {
    audit(req, 'auth.login', 'session', `Suspended account attempted login: ${email}`, 'failed');
    return res.status(403).json({ error: 'Account is suspended. Contact an administrator.' });
  }
  db.run(`UPDATE users SET last_login = datetime('now') WHERE id = ?`, [user.id]);
  const token = signToken(user);
  audit(req, 'auth.login', 'session', `Successful login`, 'success');
  res.json({ token, user: publicUser({ ...user, last_login: new Date().toISOString() }) });
}));

router.post('/logout', authenticate, wrap(async (req, res) => {
  audit(req, 'auth.logout', 'session', 'Logged out');
  res.json({ ok: true });
}));

router.get('/me', authenticate, wrap(async (req, res) => {
  const user = db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  res.json({ user: publicUser(user) });
}));

router.put('/profile', authenticate, wrap(async (req, res) => {
  const { name, email, avatar_color } = req.body || {};
  const updates = [];
  const params = [];
  if (name !== undefined) {
    const v = String(name).trim();
    if (v.length < 2 || v.length > 80) return res.status(400).json({ error: 'Name must be 2–80 characters' });
    updates.push('name = ?'); params.push(v);
  }
  if (email !== undefined) {
    const v = String(email).toLowerCase().trim();
    if (!isEmail(v)) return res.status(400).json({ error: 'Invalid email address' });
    const taken = db.get('SELECT id FROM users WHERE email = ? AND id != ?', [v, req.user.id]);
    if (taken) return res.status(409).json({ error: 'Email already in use' });
    updates.push('email = ?'); params.push(v);
  }
  if (avatar_color !== undefined) {
    const v = String(avatar_color);
    if (!/^#[0-9a-fA-F]{6}$/.test(v)) return res.status(400).json({ error: 'avatar_color must be a hex color like #6366f1' });
    updates.push('avatar_color = ?'); params.push(v);
  }
  if (!updates.length) return res.status(400).json({ error: 'Nothing to update' });
  params.push(req.user.id);
  db.run(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`, params);
  const user = db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  audit(req, 'profile.update', 'profile', 'Updated profile');
  res.json({ user: publicUser(user) });
}));

router.put('/password', authenticate, wrap(async (req, res) => {
  const { current_password, new_password } = req.body || {};
  if (!current_password || !new_password) return res.status(400).json({ error: 'Current and new password are required' });
  if (String(new_password).length < 8) return res.status(400).json({ error: 'New password must be at least 8 characters' });
  if (String(new_password).length > 200) return res.status(400).json({ error: 'New password too long' });
  const user = db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  if (!verifyPassword(current_password, user.password_hash)) {
    audit(req, 'profile.password', 'profile', 'Incorrect current password', 'failed');
    return res.status(400).json({ error: 'Current password is incorrect' });
  }
  const hash = bcrypt.hashSync(String(new_password), config.bcryptRounds);
  db.run(`UPDATE users SET password_hash = ?, password_changed_at = datetime('now') WHERE id = ?`, [hash, user.id]);
  audit(req, 'profile.password', 'profile', 'Changed own password');
  res.json({ ok: true });
}));

module.exports = router;
