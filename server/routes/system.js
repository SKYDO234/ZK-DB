'use strict';
const os = require('os');
const { execSync } = require('child_process');
const express = require('express');
const { db } = require('../db');
const config = require('../config');
const { authenticate, wrap } = require('../auth');

const router = express.Router();
router.use(authenticate);

function binaryVersion(cmd) {
  try {
    const out = execSync(cmd, { encoding: 'utf8', timeout: 2500, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return out.split('\n')[0].slice(0, 120);
  } catch { return null; }
}

router.get('/info', wrap(async (req, res) => {
  const instances = db.all('SELECT id, name, engine, host, port, last_test_at, last_test_ok, is_default FROM instances ORDER BY engine, name');
  const counts = {
    users: db.get('SELECT COUNT(*) AS c FROM users').c,
    databases: db.get('SELECT COUNT(*) AS c FROM databases').c,
    backups: db.get('SELECT COUNT(*) AS c FROM backups').c,
    logs: db.get('SELECT COUNT(*) AS c FROM activity_logs').c,
    api_keys: db.get('SELECT COUNT(*) AS c FROM api_keys WHERE revoked = 0').c,
  };
  const engines = db.all('SELECT engine, COUNT(*) AS c, COALESCE(SUM(size_bytes),0) AS bytes FROM databases GROUP BY engine');
  const proc = process.memoryUsage();
  res.json({
    panel: { name: 'ZK-DB PANEL', version: config.version, node_env: config.env, uptime_seconds: Math.floor(process.uptime()), started_at: new Date(config.startedAt).toISOString() },
    system: {
      hostname: os.hostname(), platform: os.platform(), release: os.release(), arch: os.arch(),
      cpus: os.cpus().length, cpu_model: os.cpus()[0]?.model || 'unknown',
      total_memory_bytes: os.totalmem(), free_memory_bytes: os.freemem(),
      load_avg: os.loadavg(), uptime_seconds: Math.floor(os.uptime()),
    },
    process: { rss_bytes: proc.rss, heap_used_bytes: proc.heapUsed, pid: process.pid, node: process.version },
    tooling: {
      nodejs: process.version,
      mysqldump: binaryVersion('mysqldump --version'),
      mysql_client: binaryVersion('mysql --version'),
      pg_dump: binaryVersion('pg_dump --version'),
      psql: binaryVersion('psql --version'),
      mongosh: binaryVersion('mongosh --version'),
      mongodump: binaryVersion('mongodump --version'),
      sqlite: 'node:sqlite (built-in)',
    },
    instances, counts, engines,
  });
}));

module.exports = router;
