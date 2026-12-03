'use strict';
const express = require('express');
const { db } = require('../db');
const { authenticate, requireAdmin, requireManager, wrap } = require('../auth');
const { audit } = require('../audit');
const { encrypt, decrypt } = require('../crypto');
const { getAdapter, connForInstance } = require('../adapters');
const { validatePort, validateHost, isEngine } = require('../validate');

const router = express.Router();
router.use(authenticate);

function safeInstance(inst) {
  return {
    id: inst.id, name: inst.name, engine: inst.engine, host: inst.host, port: inst.port,
    admin_user: inst.admin_user, has_password: !!inst.admin_password_enc,
    ssl: !!inst.ssl, is_default: !!inst.is_default, notes: inst.notes,
    last_test_at: inst.last_test_at, last_test_ok: inst.last_test_ok === null ? null : !!inst.last_test_ok,
    created_at: inst.created_at,
  };
}

router.get('/', requireManager, wrap(async (req, res) => {
  const rows = db.all('SELECT * FROM instances ORDER BY engine, name');
  res.json({ instances: rows.map(safeInstance) });
}));

router.post('/', requireAdmin, wrap(async (req, res) => {
  const { name, engine, host, port, admin_user, admin_password, ssl, notes } = req.body || {};
  const vName = String(name || '').trim();
  if (vName.length < 2 || vName.length > 80) return res.status(400).json({ error: 'Instance name must be 2–80 characters' });
  if (!isEngine(engine)) return res.status(400).json({ error: 'Engine must be mysql, postgresql or mongodb' });
  const h = validateHost(host); if (!h.ok) return res.status(400).json({ error: h.error });
  const p = validatePort(port); if (!p.ok) return res.status(400).json({ error: p.error });
  try {
    const result = db.run(
      `INSERT INTO instances(name, engine, host, port, admin_user, admin_password_enc, ssl, notes) VALUES (?,?,?,?,?,?,?,?)`,
      [vName, engine, h.value, p.value, String(admin_user || '').trim(), admin_password ? encrypt(admin_password) : '', ssl ? 1 : 0, String(notes || '').slice(0, 500)]
    );
    audit(req, 'instances.create', 'instance', `Created ${engine} instance "${vName}"`);
    const inst = db.get('SELECT * FROM instances WHERE id = ?', [Number(result.lastInsertRowid)]);
    res.status(201).json({ instance: safeInstance(inst) });
  } catch (e) {
    if (String(e.message).includes('UNIQUE')) return res.status(409).json({ error: 'An instance with this name already exists' });
    throw e;
  }
}));

router.put('/:id', requireAdmin, wrap(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const inst = db.get('SELECT * FROM instances WHERE id = ?', [id]);
  if (!inst) return res.status(404).json({ error: 'Instance not found' });
  const { name, host, port, admin_user, admin_password, ssl, notes, is_default } = req.body || {};
  const updates = [], params = [];
  if (name !== undefined) { const v = String(name).trim(); if (v.length < 2) return res.status(400).json({ error: 'Name too short' }); updates.push('name = ?'); params.push(v); }
  if (host !== undefined) { const h = validateHost(host); if (!h.ok) return res.status(400).json({ error: h.error }); updates.push('host = ?'); params.push(h.value); }
  if (port !== undefined) { const p = validatePort(port); if (!p.ok) return res.status(400).json({ error: p.error }); updates.push('port = ?'); params.push(p.value); }
  if (admin_user !== undefined) { updates.push('admin_user = ?'); params.push(String(admin_user).trim()); }
  if (admin_password !== undefined && admin_password !== '') { updates.push('admin_password_enc = ?'); params.push(encrypt(admin_password)); }
  if (ssl !== undefined) { updates.push('ssl = ?'); params.push(ssl ? 1 : 0); }
  if (notes !== undefined) { updates.push('notes = ?'); params.push(String(notes).slice(0, 500)); }
  if (is_default !== undefined) { updates.push('is_default = ?'); params.push(is_default ? 1 : 0); }
  if (!updates.length) return res.status(400).json({ error: 'Nothing to update' });
  params.push(id);
  db.run(`UPDATE instances SET ${updates.join(', ')} WHERE id = ?`, params);
  audit(req, 'instances.update', 'instance', `Updated instance "${inst.name}"`);
  res.json({ instance: safeInstance(db.get('SELECT * FROM instances WHERE id = ?', [id])) });
}));

router.delete('/:id', requireAdmin, wrap(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const inst = db.get('SELECT * FROM instances WHERE id = ?', [id]);
  if (!inst) return res.status(404).json({ error: 'Instance not found' });
  const used = db.get('SELECT COUNT(*) AS c FROM databases WHERE instance_id = ?', [id]).c;
  if (used > 0) return res.status(400).json({ error: `Instance is used by ${used} database(s). Reassign or delete them first.` });
  db.run('DELETE FROM instances WHERE id = ?', [id]);
  audit(req, 'instances.delete', 'instance', `Deleted instance "${inst.name}"`);
  res.json({ ok: true });
}));

router.post('/:id/test', requireManager, wrap(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const inst = db.get('SELECT * FROM instances WHERE id = ?', [id]);
  if (!inst) return res.status(404).json({ error: 'Instance not found' });
  const adapter = getAdapter(inst.engine);
  const conn = connForInstance(inst, decrypt);
  const started = Date.now();
  try {
    const result = await adapter.testConnection(conn);
    db.run(`UPDATE instances SET last_test_at = datetime('now'), last_test_ok = 1 WHERE id = ?`, [id]);
    audit(req, 'instances.test', 'instance', `Test OK for "${inst.name}" (${result.version || ''})`);
    res.json({ ok: true, latency_ms: Date.now() - started, ...result });
  } catch (e) {
    db.run(`UPDATE instances SET last_test_at = datetime('now'), last_test_ok = 0 WHERE id = ?`, [id]);
    audit(req, 'instances.test', 'instance', `Test FAILED for "${inst.name}": ${e.message}`, 'failed');
    res.status(502).json({ ok: false, error: e.message, latency_ms: Date.now() - started });
  }
}));

module.exports = router;
