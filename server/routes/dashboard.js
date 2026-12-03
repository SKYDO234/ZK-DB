'use strict';
const express = require('express');
const { db } = require('../db');
const { authenticate, wrap } = require('../auth');

const router = express.Router();
router.use(authenticate);

router.get('/', wrap(async (req, res) => {
  const byEngine = db.all('SELECT engine, COUNT(*) AS c, COALESCE(SUM(size_bytes),0) AS bytes FROM databases GROUP BY engine');
  const totals = {
    databases: db.get('SELECT COUNT(*) AS c FROM databases').c,
    online: db.get(`SELECT COUNT(*) AS c FROM databases WHERE status = 'online'`).c,
    storage_bytes: db.get('SELECT COALESCE(SUM(size_bytes),0) AS c FROM databases').c,
    users: db.get('SELECT COUNT(*) AS c FROM users WHERE status = \'active\'').c,
    backups_total: db.get('SELECT COUNT(*) AS c FROM backups').c,
    backups_completed: db.get(`SELECT COUNT(*) AS c FROM backups WHERE status = 'completed'`).c,
    backups_failed: db.get(`SELECT COUNT(*) AS c FROM backups WHERE status = 'failed'`).c,
    backup_bytes: db.get(`SELECT COALESCE(SUM(size_bytes),0) AS c FROM backups WHERE status = 'completed'`).c,
    last_backup_at: db.get(`SELECT MAX(completed_at) AS t FROM backups WHERE status = 'completed'`).t,
    activity_24h: db.get(`SELECT COUNT(*) AS c FROM activity_logs WHERE created_at >= datetime('now','-1 day')`).c,
  };
  const recentActivity = db.all('SELECT user_email, action, resource, details, status, created_at FROM activity_logs ORDER BY id DESC LIMIT 10');
  const recentDatabases = db.all('SELECT id, display_name, engine, db_name, status, size_bytes, created_at FROM databases ORDER BY id DESC LIMIT 5');
  const recentBackups = db.all('SELECT id, db_name, engine, filename, type, status, size_bytes, created_at FROM backups ORDER BY id DESC LIMIT 6');
  const instances = db.all('SELECT id, name, engine, host, port, is_default, last_test_at, last_test_ok FROM instances ORDER BY engine, name');
  // 14-day backup volume per day
  const backupSeries = db.all(`
    SELECT date(created_at) AS day, COUNT(*) AS c
      FROM backups WHERE created_at >= datetime('now','-13 days')
     GROUP BY date(created_at) ORDER BY day ASC`);
  res.json({ totals, by_engine: byEngine, recent_activity: recentActivity, recent_databases: recentDatabases, recent_backups: recentBackups, instances, backup_series: backupSeries });
}));

module.exports = router;
