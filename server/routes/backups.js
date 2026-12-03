'use strict';
const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const config = require('../config');
const { db } = require('../db');
const { authenticate, requireAdmin, requireManager, wrap, intParam } = require('../auth');
const { audit } = require('../audit');
const { startBackup, restoreBackup, restoreUpload } = require('../backup');

const router = express.Router();
router.use(authenticate);

const upload = multer({
  dest: path.join(config.dataDir, 'uploads'),
  limits: { fileSize: 512 * 1024 * 1024 },
});

function safeBackup(b) {
  return {
    id: b.id, database_id: b.database_id, engine: b.engine, db_name: b.db_name,
    filename: b.filename, type: b.type, status: b.status, size_bytes: b.size_bytes,
    error: b.error, encrypted: !!b.encrypted, created_by_email: b.created_by_email,
    created_at: b.created_at, completed_at: b.completed_at,
  };
}

// List backups (optionally by database)
router.get('/', wrap(async (req, res) => {
  const { database_id, status } = req.query;
  const params = [];
  const where = [];
  if (database_id) { where.push('database_id = ?'); params.push(parseInt(database_id, 10)); }
  if (status && ['running', 'completed', 'failed'].includes(status)) { where.push('status = ?'); params.push(status); }
  let sql = 'SELECT * FROM backups';
  if (where.length) sql += ' WHERE ' + where.join(' AND ');
  sql += ' ORDER BY id DESC LIMIT 500';
  const rows = db.all(sql, params);
  const totals = db.all(`SELECT status, COUNT(*) AS c, COALESCE(SUM(size_bytes),0) AS bytes FROM backups GROUP BY status`);
  res.json({ backups: rows.map(safeBackup), totals });
}));

router.get('/:id', wrap(async (req, res) => {
  const b = db.get('SELECT * FROM backups WHERE id = ?', [parseInt(req.params.id, 10)]);
  if (!b) return res.status(404).json({ error: 'Backup not found' });
  res.json({ backup: safeBackup(b) });
}));

// Trigger a backup (async — poll /api/backups/:id)
router.post('/', requireManager, wrap(async (req, res) => {
  const { database_id } = req.body || {};
  const row = db.get('SELECT * FROM databases WHERE id = ?', [parseInt(database_id, 10)]);
  if (!row) return res.status(404).json({ error: 'Database not found' });
  const backupId = startBackup({ databaseId: row.id, type: 'manual', userId: req.user.id, userEmail: req.user.email });
  audit(req, 'backups.create', 'backup', `Manual backup started for "${row.db_name}"`);
  res.status(202).json({ backup_id: backupId, status: 'running' });
}));

// Download backup file
router.get('/:id/download', requireManager, wrap(async (req, res) => {
  const b = db.get('SELECT * FROM backups WHERE id = ?', [parseInt(req.params.id, 10)]);
  if (!b) return res.status(404).json({ error: 'Backup not found' });
  if (b.status !== 'completed' || !b.file_path) return res.status(400).json({ error: 'Backup file not available' });
  if (!fs.existsSync(b.file_path)) return res.status(410).json({ error: 'Backup file is missing on disk' });
  audit(req, 'backups.download', 'backup', `Downloaded backup ${b.filename}`);
  res.download(b.file_path, b.filename);
}));

// Restore a stored backup (admin only — destructive)
router.post('/:id/restore', requireAdmin, wrap(async (req, res) => {
  const b = db.get('SELECT * FROM backups WHERE id = ?', [parseInt(req.params.id, 10)]);
  if (!b) return res.status(404).json({ error: 'Backup not found' });
  const row = db.get('SELECT * FROM databases WHERE id = ?', [b.database_id]);
  const { confirm } = req.body || {};
  if (!row || String(confirm || '') !== row.db_name) {
    return res.status(400).json({ error: `Type the database name "${row ? row.db_name : ''}" to confirm restore` });
  }
  try {
    const result = await restoreBackup(b.id, req.user.id, req.user.email);
    audit(req, 'backups.restore', 'backup', `Restored backup ${b.filename} into "${row.db_name}"`);
    res.json(result);
  } catch (e) {
    audit(req, 'backups.restore', 'backup', `Restore of ${b.filename} failed: ${e.message}`, 'failed');
    res.status(502).json({ error: e.message });
  }
}));

// Restore from an uploaded dump file (admin only)
router.post('/restore-upload', requireAdmin, upload.single('file'), wrap(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded (field name: file)' });
  const databaseId = parseInt(req.body.database_id, 10);
  const row = db.get('SELECT * FROM databases WHERE id = ?', [databaseId]);
  if (!row) { fs.promises.unlink(req.file.path).catch(() => {}); return res.status(404).json({ error: 'Database not found' }); }
  const { confirm } = req.body || {};
  if (String(confirm || '') !== row.db_name) {
    fs.promises.unlink(req.file.path).catch(() => {});
    return res.status(400).json({ error: `Type the database name "${row.db_name}" to confirm restore` });
  }
  try {
    const result = await restoreUpload(req.file.path, databaseId, row.engine);
    // Persist the uploaded dump as a managed backup record
    const finalName = `upload-${Date.now()}-${(req.file.originalname || 'dump').replace(/[^A-Za-z0-9_.\-]/g, '_')}`;
    const dest = path.join(config.backupDir, finalName);
    await fs.promises.copyFile(req.file.path, dest).catch(() => {});
    const stat = await fs.promises.stat(dest).catch(() => ({ size: 0 }));
    db.run(
      `INSERT INTO backups(database_id, engine, db_name, filename, type, status, size_bytes, file_path, created_by, created_by_email, completed_at) VALUES (?,?,?,?,?,'completed',?,?,?,?,datetime('now'))`,
      [row.id, row.engine, row.db_name, finalName, 'upload', stat.size, dest, req.user.id, req.user.email]
    );
    audit(req, 'backups.restore_upload', 'backup', `Uploaded and restored ${req.file.originalname} into "${row.db_name}"`);
    res.json(result);
  } catch (e) {
    audit(req, 'backups.restore_upload', 'backup', `Upload restore into "${row.db_name}" failed: ${e.message}`, 'failed');
    res.status(502).json({ error: e.message });
  } finally {
    fs.promises.unlink(req.file.path).catch(() => {});
  }
}));

// Delete a backup record + file (manager+)
router.delete('/:id', requireManager, wrap(async (req, res) => {
  const b = db.get('SELECT * FROM backups WHERE id = ?', [parseInt(req.params.id, 10)]);
  if (!b) return res.status(404).json({ error: 'Backup not found' });
  if (b.file_path) await fs.promises.unlink(b.file_path).catch(() => {});
  db.run('DELETE FROM backups WHERE id = ?', [b.id]);
  audit(req, 'backups.delete', 'backup', `Deleted backup ${b.filename}`);
  res.json({ ok: true });
}));

module.exports = router;
