'use strict';
// Unified SQL (MySQL/PostgreSQL) and command (MongoDB) query endpoint.
const express = require('express');
const { getSetting, db } = require('../db');
const { authenticate, wrap, ROLE_RANK } = require('../auth');
const { audit } = require('../audit');
const { decrypt } = require('../crypto');
const { getAdapter, connForDatabase } = require('../adapters');

const router = express.Router();
router.use(authenticate);

const WRITE_SQL_RE = /\b(insert|update|delete|drop|create|alter|truncate|grant|revoke|replace|rename|vacuum|reindex|comment|copy|load|call|do\b)\b/i;

function isWriteSql(sql) {
  const stripped = String(sql).replace(/--.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  return WRITE_SQL_RE.test(stripped);
}

function canWrite(req) {
  const role = req.user.role;
  if (role === 'admin') return true;
  if (role === 'manager') return String(getSetting('readonly_mode', 'false')).toLowerCase() !== 'true';
  return false; // viewers are always read-only
}

router.post('/', wrap(async (req, res) => {
  const body = req.body || {};
  const row = db.get('SELECT * FROM databases WHERE id = ?', [parseInt(body.database_id, 10)]);
  if (!row) return res.status(404).json({ error: 'Database not found' });
  const adapter = getAdapter(row.engine);
  const conn = connForDatabase(row, decrypt);
  const limit = Math.min(1000, Math.max(1, parseInt(body.limit, 10) || 500));

  try {
    if (row.engine === 'mongodb') {
      const mode = body.mode || 'find';
      if (mode === 'find') {
        const result = await adapter.findDocuments(conn, row.db_name, String(body.collection || ''), body.filter || {}, body.sort || null, body.projection || null, 1, limit);
        audit(req, 'query.mongo.find', 'database', `find ${body.collection} in ${row.db_name}`);
        return res.json({ kind: 'rows', engine: 'mongodb', ...result });
      }
      if (mode === 'aggregate') {
        const docs = await adapter.aggregate(conn, row.db_name, String(body.collection || ''), body.pipeline || [], limit);
        audit(req, 'query.mongo.aggregate', 'database', `aggregate ${body.collection} in ${row.db_name}`);
        return res.json({ kind: 'rows', engine: 'mongodb', documents: docs, rowCount: docs.length });
      }
      if (mode === 'command') {
        if (!canWrite(req) && !/^\s*\{?\s*"?(ping|buildInfo|connectionStatus|hostInfo|serverStatus|whatsmyuri)"?\s*:/i.test(typeof body.command === 'string' ? body.command : JSON.stringify(body.command))) {
          return res.status(403).json({ error: 'Your role may only run read-only commands (ping, buildInfo, serverStatus, ...)' });
        }
        const result = await adapter.runCommand(conn, row.db_name, body.command || {});
        audit(req, 'query.mongo.command', 'database', `command ${JSON.stringify(body.command || {}).slice(0, 200)} on ${row.db_name}`);
        return res.json({ kind: 'command', engine: 'mongodb', result });
      }
      return res.status(400).json({ error: 'mode must be find | aggregate | command' });
    }

    // SQL engines
    const sql = String(body.sql || '').trim();
    if (!sql) return res.status(400).json({ error: 'sql is required' });
    if (sql.length > 100000) return res.status(400).json({ error: 'Query too large (max 100 KB)' });
    if (isWriteSql(sql) && !canWrite(req)) {
      audit(req, 'query.blocked', 'database', `Blocked mutating query on ${row.db_name} by ${req.user.role}`, 'failed');
      return res.status(403).json({ error: 'Mutating statements are not allowed for your role (read-only mode)' });
    }
    const result = await adapter.executeQuery(conn, row.db_name, sql, limit);
    audit(req, 'query.sql', 'database', `${sql.replace(/\s+/g, ' ').slice(0, 200)}`);
    return res.json({ engine: row.engine, ...result });
  } catch (e) {
    audit(req, 'query.error', 'database', `Error on ${row.db_name}: ${String(e.message).slice(0, 300)}`, 'failed');
    return res.status(400).json({ error: e.message });
  }
}));

module.exports = router;
