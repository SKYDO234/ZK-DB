'use strict';
const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');
const multer = require('multer');
const cron = require('node-cron');
const { db, getSetting } = require('../db');
const config = require('../config');
const { authenticate, requireAdmin, requireManager, wrap, intParam } = require('../auth');
const { audit } = require('../audit');
const { encrypt, decrypt, generatePassword } = require('../crypto');
const { getAdapter, connForDatabase, connForInstance } = require('../adapters');
const { validateName, clampInt } = require('../validate');
const { reloadScheduledBackups } = require('../scheduler');

const router = express.Router();
router.use(authenticate);

const upload = multer({
  dest: path.join(config.dataDir, 'imports'),
  limits: { fileSize: 512 * 1024 * 1024 },
});

function safeDb(row) {
  return {
    id: row.id, display_name: row.display_name, engine: row.engine, db_name: row.db_name,
    host: row.host, port: row.port, username: row.username, has_password: !!row.password_enc,
    ssl: !!row.ssl, instance_id: row.instance_id, notes: row.notes, status: row.status,
    size_bytes: row.size_bytes, table_count: row.table_count, dedicated_user: !!row.dedicated_user,
    backup_schedule: row.backup_schedule, backup_retention: row.backup_retention,
    last_backup_at: row.last_backup_at, created_at: row.created_at, created_by: row.created_by,
  };
}

function getDbOr404(id, res) {
  const row = db.get('SELECT * FROM databases WHERE id = ?', [id]);
  if (!row) { res.status(404).json({ error: 'Database not found' }); return null; }
  return row;
}

function connFromRow(row) { return connForDatabase(row, decrypt); }

// ── List ───────────────────────────────────────────────────────
router.get('/', wrap(async (req, res) => {
  const { engine, search } = req.query;
  const params = [];
  let sql = 'SELECT * FROM databases';
  const where = [];
  if (engine && ['mysql', 'postgresql', 'mongodb'].includes(engine)) { where.push('engine = ?'); params.push(engine); }
  if (search) { where.push('(display_name LIKE ? OR db_name LIKE ? OR host LIKE ?)'); const s = `%${search}%`; params.push(s, s, s); }
  if (where.length) sql += ' WHERE ' + where.join(' AND ');
  sql += ' ORDER BY created_at DESC';
  const rows = db.all(sql, params);
  res.json({ databases: rows.map(safeDb) });
}));

// ── Create (real database + optional dedicated user) ──────────
router.post('/create', requireManager, wrap(async (req, res) => {
  const body = req.body || {};
  const instance = db.get('SELECT * FROM instances WHERE id = ?', [parseInt(body.instance_id, 10)]);
  if (!instance) return res.status(400).json({ error: 'Instance not found' });
  const nameCheck = validateName(body.db_name, instance.engine);
  if (!nameCheck.ok) return res.status(400).json({ error: nameCheck.error });
  const dbName = nameCheck.value;
  const displayName = String(body.display_name || dbName).trim().slice(0, 120) || dbName;
  const charset = String(body.charset || 'utf8mb4');
  const collate = String(body.collate || 'utf8mb4_unicode_ci');
  const createUser = body.create_user !== false; // default true
  const notes = String(body.notes || '').slice(0, 2000);
  const schedule = String(body.backup_schedule || '').trim();
  if (schedule && !cron.validate(schedule)) return res.status(400).json({ error: 'Invalid cron expression for backup schedule' });
  const retention = clampInt(body.backup_retention, config.defaultRetention, 1, 365);
  const username = String(body.username || (dbName.slice(0, 20))).trim();

  const existing = db.get('SELECT id FROM databases WHERE engine = ? AND host = ? AND port = ? AND db_name = ?', [instance.engine, instance.host, instance.port, dbName]);
  if (existing) return res.status(409).json({ error: `Database "${dbName}" is already registered on this instance` });

  const adminConn = connForInstance(instance, decrypt);
  const adapter = getAdapter(instance.engine);

  // 1) physically create the database
  try {
    await adapter.createDatabase(adminConn, dbName, { charset, collate, encoding: charset === 'utf8mb4' ? 'UTF8' : undefined });
  } catch (e) {
    audit(req, 'databases.create', 'database', `Failed to create ${instance.engine} database ${dbName}: ${e.message}`, 'failed');
    return res.status(502).json({ error: `Could not create database on ${instance.engine}: ${e.message}` });
  }

  // 2) optionally create a dedicated user
  let storedUser, storedPass, dedicated = 0;
  try {
    if (createUser) {
      const uCheck = validateName(username, instance.engine);
      if (!uCheck.ok) throw new Error(`Invalid username: ${uCheck.error}`);
      const password = generatePassword(18);
      if (instance.engine === 'mongodb') await adapter.createDedicatedUser(adminConn, dbName, username, password);
      else await adapter.createDedicatedUser(adminConn, dbName, username, password);
      storedUser = username; storedPass = password; dedicated = 1;
    } else {
      storedUser = instance.admin_user; storedPass = instance.admin_password_enc ? decrypt(instance.admin_password_enc) : '';
    }
  } catch (e) {
    // Roll back the created database so we don't leave orphans
    await adapter.dropDatabase(adminConn, dbName).catch(() => {});
    audit(req, 'databases.create', 'database', `Failed to provision user for ${dbName}: ${e.message}`, 'failed');
    return res.status(502).json({ error: `Database created but dedicated user provisioning failed (rolled back): ${e.message}` });
  }

  // 3) register in panel + best-effort stats
  let sizeBytes = 0, tableCount = 0, version = null;
  try {
    const testConn = { host: instance.host, port: instance.port, username: storedUser, password: storedPass, ssl: !!instance.ssl, authSource: 'admin' };
    const stats = await adapter.getStats(testConn, dbName);
    sizeBytes = stats.size_bytes || 0; tableCount = stats.tables || 0; version = stats.version || null;
  } catch (e) { console.warn('[databases] stats after create failed:', e.message); }

  const result = db.run(
    `INSERT INTO databases(display_name, engine, db_name, host, port, username, password_enc, ssl, instance_id, notes, status, size_bytes, table_count, dedicated_user, created_by, backup_schedule, backup_retention)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [displayName, instance.engine, dbName, instance.host, instance.port, storedUser, storedPass ? encrypt(storedPass) : '', instance.ssl ? 1 : 0, instance.id,
     notes, 'online', sizeBytes, tableCount, dedicated, req.user.id, schedule, retention]
  );
  const id = Number(result.lastInsertRowid);
  if (schedule) reloadScheduledBackups();
  audit(req, 'databases.create', 'database', `Created ${instance.engine} database "${dbName}"${dedicated ? ` with dedicated user "${storedUser}"` : ''}`);
  const row = db.get('SELECT * FROM databases WHERE id = ?', [id]);
  res.status(201).json({ database: safeDb(row), credentials: createUser ? { username: storedUser, password: storedPass } : null });
}));

// ── Details ────────────────────────────────────────────────────
router.get('/:id', wrap(async (req, res) => {
  const row = getDbOr404(parseInt(req.params.id, 10), res); if (!row) return;
  let live = null, server = null;
  try { live = await getAdapter(row.engine).getStats(connFromRow(row), row.db_name); } catch (e) { live = { error: e.message }; }
  try { server = await getAdapter(row.engine).getServerStatus(connFromRow(row)); } catch (e) { server = { error: e.message }; }
  const backups = db.all(`SELECT id, filename, type, status, size_bytes, error, created_by_email, created_at, completed_at FROM backups WHERE database_id = ? ORDER BY id DESC LIMIT 20`, [row.id]);
  if (live && !live.error) {
    db.run(`UPDATE databases SET size_bytes = ?, table_count = ?, status = 'online' WHERE id = ?`, [live.size_bytes || 0, live.tables || 0, row.id]);
    row.size_bytes = live.size_bytes || 0; row.table_count = live.tables || 0; row.status = 'online';
  } else if (live && live.error) {
    db.run(`UPDATE databases SET status = 'offline' WHERE id = ?`, [row.id]);
    row.status = 'offline';
  }
  res.json({ database: safeDb(row), live, server, backups });
}));

// ── Update metadata / schedule ─────────────────────────────────
router.put('/:id', requireManager, wrap(async (req, res) => {
  const row = getDbOr404(parseInt(req.params.id, 10), res); if (!row) return;
  const { display_name, notes, backup_schedule, backup_retention } = req.body || {};
  const updates = [], params = [];
  if (display_name !== undefined) { const v = String(display_name).trim(); if (v.length < 1 || v.length > 120) return res.status(400).json({ error: 'display_name must be 1–120 chars' }); updates.push('display_name = ?'); params.push(v); }
  if (notes !== undefined) { updates.push('notes = ?'); params.push(String(notes).slice(0, 2000)); }
  if (backup_schedule !== undefined) {
    const v = String(backup_schedule).trim();
    if (v && !cron.validate(v)) return res.status(400).json({ error: 'Invalid cron expression (e.g. "0 2 * * *" for daily at 02:00)' });
    updates.push('backup_schedule = ?'); params.push(v);
  }
  if (backup_retention !== undefined) { updates.push('backup_retention = ?'); params.push(clampInt(backup_retention, config.defaultRetention, 1, 365)); }
  if (!updates.length) return res.status(400).json({ error: 'Nothing to update' });
  params.push(row.id);
  db.run(`UPDATE databases SET ${updates.join(', ')} WHERE id = ?`, params);
  reloadScheduledBackups();
  audit(req, 'databases.update', 'database', `Updated metadata for "${row.db_name}"`);
  res.json({ database: safeDb(db.get('SELECT * FROM databases WHERE id = ?', [row.id])) });
}));

// ── Test connection ────────────────────────────────────────────
router.post('/:id/test', wrap(async (req, res) => {
  const row = getDbOr404(parseInt(req.params.id, 10), res); if (!row) return;
  const adapter = getAdapter(row.engine);
  const started = Date.now();
  try {
    const result = await adapter.testConnection({ ...connFromRow(row), database: row.engine === 'mongodb' ? undefined : row.db_name });
    db.run(`UPDATE databases SET status = 'online' WHERE id = ?`, [row.id]);
    res.json({ ok: true, latency_ms: Date.now() - started, ...result });
  } catch (e) {
    db.run(`UPDATE databases SET status = 'offline' WHERE id = ?`, [row.id]);
    res.status(502).json({ ok: false, error: e.message, latency_ms: Date.now() - started });
  }
}));

// ── Drop (admin only, requires typed confirmation) ────────────
router.delete('/:id', requireAdmin, wrap(async (req, res) => {
  const row = getDbOr404(parseInt(req.params.id, 10), res); if (!row) return;
  const { confirm } = req.body || {};
  if (String(confirm || '') !== row.db_name) return res.status(400).json({ error: `Confirmation mismatch. Type the database name "${row.db_name}" to proceed.` });
  const instance = row.instance_id ? db.get('SELECT * FROM instances WHERE id = ?', [row.instance_id]) : null;
  const adapter = getAdapter(row.engine);
  const adminConn = instance ? connForInstance(instance, decrypt) : null;
  const errors = [];
  if (adminConn) {
    try { await adapter.dropDatabase(adminConn, row.db_name); } catch (e) { errors.push(`drop: ${e.message}`); }
    if (row.dedicated_user) {
      try {
        if (row.engine === 'mongodb') await adapter.dropUser(adminConn, row.db_name, row.username);
        else await adapter.dropUser(adminConn, row.username);
      } catch (e) { errors.push(`drop user: ${e.message}`); }
    }
  } else {
    errors.push('no linked instance (removed from panel only)');
  }
  // Remove backup files, cascade removes rows
  const backups = db.all('SELECT file_path FROM backups WHERE database_id = ?', [row.id]);
  for (const b of backups) if (b.file_path) await fs.promises.unlink(b.file_path).catch(() => {});
  db.run('DELETE FROM databases WHERE id = ?', [row.id]);
  audit(req, 'databases.drop', 'database', `Dropped ${row.engine} database "${row.db_name}"${errors.length ? ' with warnings: ' + errors.join('; ') : ''}`);
  res.json({ ok: true, warnings: errors });
}));

// ── Tables / collections ───────────────────────────────────────
router.get('/:id/tables', wrap(async (req, res) => {
  const row = getDbOr404(parseInt(req.params.id, 10), res); if (!row) return;
  try {
    const tables = await getAdapter(row.engine).listTables(connFromRow(row), row.db_name);
    res.json({ tables });
  } catch (e) { res.status(502).json({ error: e.message }); }
}));

router.get('/:id/tables/:table/describe', wrap(async (req, res) => {
  const row = getDbOr404(parseInt(req.params.id, 10), res); if (!row) return;
  try {
    const info = await getAdapter(row.engine).describeTable(connFromRow(row), row.db_name, req.params.table);
    res.json(info);
  } catch (e) { res.status(502).json({ error: e.message }); }
}));

router.get('/:id/tables/:table/rows', wrap(async (req, res) => {
  const row = getDbOr404(parseInt(req.params.id, 10), res); if (!row) return;
  try {
    const result = await getAdapter(row.engine).tableRows(connFromRow(row), row.db_name, req.params.table, intParam(req.query.page, 1), intParam(req.query.limit, 25));
    res.json(result);
  } catch (e) { res.status(502).json({ error: e.message }); }
}));

// ── MongoDB document management ────────────────────────────────
router.post('/:id/collections', requireManager, wrap(async (req, res) => {
  const row = getDbOr404(parseInt(req.params.id, 10), res); if (!row) return;
  if (row.engine !== 'mongodb') return res.status(400).json({ error: 'Only MongoDB databases have collections' });
  const { name } = req.body || {};
  try {
    await getAdapter('mongodb').createCollection(connFromRow(row), row.db_name, String(name || ''));
    audit(req, 'mongo.collection.create', 'database', `Created collection ${name} in ${row.db_name}`);
    res.status(201).json({ ok: true });
  } catch (e) { res.status(502).json({ error: e.message }); }
}));

router.delete('/:id/collections/:name', requireManager, wrap(async (req, res) => {
  const row = getDbOr404(parseInt(req.params.id, 10), res); if (!row) return;
  if (row.engine !== 'mongodb') return res.status(400).json({ error: 'Only MongoDB databases have collections' });
  try {
    await getAdapter('mongodb').dropCollection(connFromRow(row), row.db_name, req.params.name);
    audit(req, 'mongo.collection.drop', 'database', `Dropped collection ${req.params.name} in ${row.db_name}`);
    res.json({ ok: true });
  } catch (e) { res.status(502).json({ error: e.message }); }
}));

router.get('/:id/documents', wrap(async (req, res) => {
  const row = getDbOr404(parseInt(req.params.id, 10), res); if (!row) return;
  if (row.engine !== 'mongodb') return res.status(400).json({ error: 'Only MongoDB databases have documents' });
  const collection = String(req.query.collection || '');
  if (!collection) return res.status(400).json({ error: 'collection query param required' });
  try {
    const result = await getAdapter('mongodb').findDocuments(
      connFromRow(row), row.db_name, collection,
      req.query.filter || '{}', req.query.sort || null, req.query.projection || null,
      intParam(req.query.page, 1), intParam(req.query.limit, 25)
    );
    res.json(result);
  } catch (e) { res.status(502).json({ error: e.message }); }
}));

router.post('/:id/documents', requireManager, wrap(async (req, res) => {
  const row = getDbOr404(parseInt(req.params.id, 10), res); if (!row) return;
  if (row.engine !== 'mongodb') return res.status(400).json({ error: 'Only MongoDB' });
  const { collection, document } = req.body || {};
  try {
    const result = await getAdapter('mongodb').insertDocument(connFromRow(row), row.db_name, String(collection), document);
    audit(req, 'mongo.doc.insert', 'database', `Insert into ${collection} (${row.db_name})`);
    res.status(201).json(result);
  } catch (e) { res.status(502).json({ error: e.message }); }
}));

router.put('/:id/documents', requireManager, wrap(async (req, res) => {
  const row = getDbOr404(parseInt(req.params.id, 10), res); if (!row) return;
  if (row.engine !== 'mongodb') return res.status(400).json({ error: 'Only MongoDB' });
  const { collection, id, document } = req.body || {};
  try {
    const result = await getAdapter('mongodb').replaceDocument(connFromRow(row), row.db_name, String(collection), id, document);
    audit(req, 'mongo.doc.update', 'database', `Replace doc ${id} in ${collection} (${row.db_name})`);
    res.json(result);
  } catch (e) { res.status(502).json({ error: e.message }); }
}));

router.delete('/:id/documents', requireManager, wrap(async (req, res) => {
  const row = getDbOr404(parseInt(req.params.id, 10), res); if (!row) return;
  if (row.engine !== 'mongodb') return res.status(400).json({ error: 'Only MongoDB' });
  const { collection, id } = req.body || {};
  try {
    const result = await getAdapter('mongodb').deleteDocument(connFromRow(row), row.db_name, String(collection), id);
    audit(req, 'mongo.doc.delete', 'database', `Delete doc ${id} in ${collection} (${row.db_name})`);
    res.json(result);
  } catch (e) { res.status(502).json({ error: e.message }); }
}));

// ── Connection string reveal (managers+, audited) ─────────────
router.get('/:id/connection', requireManager, wrap(async (req, res) => {
  const row = getDbOr404(parseInt(req.params.id, 10), res); if (!row) return;
  const password = row.password_enc ? decrypt(row.password_enc) : '';
  const userEnc = encodeURIComponent(row.username);
  const passEnc = encodeURIComponent(password);
  let connectionString = '';
  if (row.engine === 'mysql') connectionString = `mysql://${userEnc}:${passEnc}@${row.host}:${row.port}/${row.db_name}`;
  else if (row.engine === 'postgresql') connectionString = `postgresql://${userEnc}:${passEnc}@${row.host}:${row.port}/${row.db_name}`;
  else connectionString = `mongodb://${row.username ? `${userEnc}:${passEnc}@` : ''}${row.host}:${row.port}/${row.db_name}${row.username ? '?authSource=admin' : ''}`;
  audit(req, 'databases.reveal', 'database', `Revealed credentials for "${row.db_name}"`);
  const external = config.externalUrl(row.port);
  res.json({
    engine: row.engine, host: row.host, port: row.port, database: row.db_name,
    username: row.username, password, ssl: !!row.ssl, connection_string: connectionString,
    external,
    external_connection_string: external && row.engine === 'mysql' ? `mysql://${userEnc}:${passEnc}@${external.host}:443/${row.db_name}?ssl={"rejectUnauthorized":false}`
      : external && row.engine === 'postgresql' ? `postgresql://${userEnc}:${passEnc}@${external.host}:443/${row.db_name}?sslmode=require`
      : external && row.engine === 'mongodb' ? `mongodb://${row.username ? `${userEnc}:${passEnc}@` : ''}${external.host}:443/${row.db_name}?tls=true${row.username ? '&authSource=admin' : ''}`
      : null,
  });
}));

// ── Export logical dump (download) ─────────────────────────────
router.get('/:id/export', requireManager, wrap(async (req, res) => {
  const row = getDbOr404(parseInt(req.params.id, 10), res); if (!row) return;
  const adapter = getAdapter(row.engine);
  const tmpFile = path.join(os.tmpdir(), `zkdb-export-${row.id}-${Date.now()}.${row.engine === 'mongodb' ? 'json' : 'sql'}`);
  try {
    const stream = fs.createWriteStream(tmpFile);
    await adapter.dumpToStream(connFromRow(row), row.db_name, stream);
    await new Promise((resolve, reject) => { stream.end(resolve); stream.on('error', reject); });
    audit(req, 'databases.export', 'database', `Exported dump of "${row.db_name}"`);
    res.download(tmpFile, `${row.db_name}-export.${row.engine === 'mongodb' ? 'json' : 'sql'}`, () => {
      fs.promises.unlink(tmpFile).catch(() => {});
    });
  } catch (e) {
    await fs.promises.unlink(tmpFile).catch(() => {});
    res.status(502).json({ error: e.message });
  }
}));

// ── Import (upload .sql / .json) ───────────────────────────────
router.post('/:id/import', requireManager, upload.single('file'), wrap(async (req, res) => {
  const row = getDbOr404(parseInt(req.params.id, 10), res); if (!row) { if (req.file) fs.promises.unlink(req.file.path).catch(() => {}); return; }
  if (!req.file) return res.status(400).json({ error: 'No file uploaded (field name: file)' });
  const filePath = req.file.path;
  try {
    const buf = await fs.promises.readFile(filePath);
    const adapter = getAdapter(row.engine);
    if (row.engine === 'mongodb') {
      await adapter.restoreFromString(connFromRow(row), row.db_name, buf.toString('utf8'));
    } else {
      await adapter.importSql(connFromRow(row), row.db_name, buf.toString('utf8'));
    }
    audit(req, 'databases.import', 'database', `Imported file ${req.file.originalname || ''} into "${row.db_name}"`);
    res.json({ ok: true });
  } catch (e) {
    res.status(502).json({ error: `Import failed: ${e.message}` });
  } finally {
    fs.promises.unlink(filePath).catch(() => {});
  }
}));

module.exports = router;
