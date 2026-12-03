'use strict';
const express = require('express');
const { db } = require('../db');
const { authenticate, requireAdmin, requireManager, wrap } = require('../auth');
const { audit } = require('../audit');

const router = express.Router();
router.use(authenticate, requireManager);

router.get('/', wrap(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
  const offset = (page - 1) * limit;
  const where = [];
  const params = [];
  if (req.query.action) { where.push('action = ?'); params.push(String(req.query.action)); }
  if (req.query.status && ['success', 'failed'].includes(req.query.status)) { where.push('status = ?'); params.push(req.query.status); }
  if (req.query.user) { where.push('user_email LIKE ?'); params.push(`%${req.query.user}%`); }
  if (req.query.search) { where.push('(details LIKE ? OR resource LIKE ? OR action LIKE ?)'); const s = `%${req.query.search}%`; params.push(s, s, s); }
  if (req.query.from) { where.push("created_at >= ?"); params.push(String(req.query.from)); }
  if (req.query.to) { where.push("created_at <= ?"); params.push(String(req.query.to)); }
  const whereSql = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const total = db.get(`SELECT COUNT(*) AS c FROM activity_logs${whereSql}`, params).c;
  const rows = db.all(`SELECT * FROM activity_logs${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`, [...params, limit, offset]);
  const actions = db.all('SELECT action, COUNT(*) AS c FROM activity_logs GROUP BY action ORDER BY c DESC');
  res.json({ logs: rows, total, page, limit, pages: Math.ceil(total / limit), actions });
}));

router.get('/export', requireAdmin, wrap(async (req, res) => {
  const rows = db.all('SELECT created_at, user_email, action, resource, details, ip, status FROM activity_logs ORDER BY id DESC LIMIT 100000');
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const csv = ['created_at,user_email,action,resource,details,ip,status', ...rows.map((r) => [r.created_at, r.user_email, r.action, r.resource, r.details, r.ip, r.status].map(esc).join(','))].join('\n');
  audit(req, 'logs.export', 'logs', 'Exported activity logs as CSV');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="zkdb-activity-logs.csv"');
  res.send(csv);
}));

module.exports = router;
