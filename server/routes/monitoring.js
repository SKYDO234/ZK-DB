'use strict';
const os = require('os');
const express = require('express');
const { db } = require('../db');
const { authenticate, requireManager, wrap } = require('../auth');
const { sampleCpuPercent, diskUsage } = require('../scheduler');
const { decrypt } = require('../crypto');
const { getAdapter, connForDatabase } = require('../adapters');

const router = express.Router();
router.use(authenticate);

// Live system snapshot
router.get('/system', wrap(async (req, res) => {
  const cpus = os.cpus() || [];
  const memTotal = os.totalmem();
  const memUsed = memTotal - os.freemem();
  const disk = diskUsage();
  const proc = process.memoryUsage();
  res.json({
    cpu_percent: sampleCpuPercent(),
    cpu_count: cpus.length,
    cpu_model: cpus[0] ? cpus[0].model : 'unknown',
    load_avg: os.loadavg(),
    mem_total_bytes: memTotal,
    mem_used_bytes: memUsed,
    mem_free_bytes: os.freemem(),
    mem_percent: Math.round((memUsed / memTotal) * 1000) / 10,
    disk_total_bytes: disk.total,
    disk_used_bytes: disk.used,
    disk_percent: disk.total ? Math.round((disk.used / disk.total) * 1000) / 10 : 0,
    uptime_seconds: Math.floor(os.uptime()),
    process: { rss_bytes: proc.rss, heap_used_bytes: proc.heapUsed, uptime_seconds: Math.floor(process.uptime()) },
    timestamp: new Date().toISOString(),
  });
}));

// History for charts (last N snapshots, default 120 = 2h)
router.get('/history', wrap(async (req, res) => {
  const limit = Math.min(2880, Math.max(10, parseInt(req.query.limit, 10) || 120));
  const rows = db.all('SELECT cpu_percent, mem_used_bytes, mem_total_bytes, load_1, disk_used_bytes, disk_total_bytes, created_at FROM stats_snapshots ORDER BY id DESC LIMIT ?', [limit]).reverse();
  res.json({ snapshots: rows });
}));

// Per-database engine server stats (best effort, parallel with timeout)
router.get('/databases', requireManager, wrap(async (req, res) => {
  const rows = db.all('SELECT * FROM databases ORDER BY engine, db_name');
  const results = await Promise.all(rows.map(async (row) => {
    const started = Date.now();
    try {
      const conn = connForDatabase(row, decrypt);
      const adapter = getAdapter(row.engine);
      const [status, stats] = await Promise.all([
        adapter.getServerStatus(conn).catch((e) => ({ error: e.message })),
        adapter.getStats(conn, row.db_name).catch((e) => ({ error: e.message })),
      ]);
      // Refresh stored size opportunistically
      if (stats && !stats.error) {
        db.run(`UPDATE databases SET size_bytes = ?, table_count = ?, status = 'online' WHERE id = ?`, [stats.size_bytes || 0, stats.tables || 0, row.id]);
      } else if (stats && stats.error) {
        db.run(`UPDATE databases SET status = 'offline' WHERE id = ?`, [row.id]);
      }
      return {
        id: row.id, db_name: row.db_name, display_name: row.display_name, engine: row.engine,
        status: stats && stats.error ? 'offline' : 'online',
        size_bytes: stats && stats.error ? row.size_bytes : stats.size_bytes,
        tables: stats && stats.error ? row.table_count : stats.tables,
        version: (status && status.version) || (stats && stats.version) || null,
        server: status || null, latency_ms: Date.now() - started,
      };
    } catch (e) {
      return { id: row.id, db_name: row.db_name, display_name: row.display_name, engine: row.engine, status: 'offline', error: e.message, latency_ms: Date.now() - started };
    }
  }));
  res.json({ databases: results });
}));

module.exports = router;
