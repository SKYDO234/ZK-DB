'use strict';
// Background jobs: resource snapshots + scheduled backups.
const os = require('os');
const cron = require('node-cron');
const { execSync } = require('child_process');
const { db } = require('./db');
const { startBackup } = require('./backup');

let prevCpu = null;
const tasks = new Map();

function cpuTimes() {
  const cpus = os.cpus() || [];
  let idle = 0, total = 0;
  for (const c of cpus) {
    for (const v of Object.values(c.times)) total += v;
    idle += c.times.idle;
  }
  return { idle, total };
}

function sampleCpuPercent() {
  const now = cpuTimes();
  if (!prevCpu) { prevCpu = now; return Math.min(100, Math.round((os.loadavg()[0] / (os.cpus().length || 1)) * 100)); }
  const idleDiff = now.idle - prevCpu.idle;
  const totalDiff = now.total - prevCpu.total;
  prevCpu = now;
  if (totalDiff <= 0) return 0;
  return Math.round((1 - idleDiff / totalDiff) * 1000) / 10;
}

function diskUsage() {
  try {
    const out = execSync('df -B1 / --output=size,used', { encoding: 'utf8', timeout: 3000 }).trim().split('\n');
    const [total, used] = out[out.length - 1].trim().split(/\s+/).map(Number);
    if (Number.isFinite(total)) return { total, used };
  } catch {}
  return { total: 0, used: 0 };
}

function takeSnapshot() {
  try {
    const cpu = sampleCpuPercent();
    const memTotal = os.totalmem();
    const memUsed = memTotal - os.freemem();
    const disk = diskUsage();
    db.run(
      `INSERT INTO stats_snapshots(cpu_percent, mem_used_bytes, mem_total_bytes, load_1, disk_used_bytes, disk_total_bytes) VALUES (?,?,?,?,?,?)`,
      [cpu, memUsed, memTotal, os.loadavg()[0], disk.used, disk.total]
    );
    db.run(`DELETE FROM stats_snapshots WHERE id NOT IN (SELECT id FROM stats_snapshots ORDER BY id DESC LIMIT 2880)`);
  } catch (e) { console.warn('[scheduler] snapshot failed:', e.message); }
}

function reloadScheduledBackups() {
  for (const task of tasks.values()) { try { task.destroy(); } catch {} }
  tasks.clear();
  let rows = [];
  try { rows = db.all(`SELECT id, db_name, backup_schedule FROM databases WHERE backup_schedule != ''`); } catch { return; }
  for (const row of rows) {
    if (!cron.validate(row.backup_schedule)) {
      console.warn(`[scheduler] invalid cron for database ${row.db_name}: ${row.backup_schedule}`);
      continue;
    }
    const task = cron.schedule(row.backup_schedule, () => {
      try {
        console.log(`[scheduler] scheduled backup triggered for ${row.db_name}`);
        startBackup({ databaseId: row.id, type: 'scheduled', userEmail: 'scheduler' });
      } catch (e) { console.error('[scheduler] backup trigger failed:', e.message); }
    });
    tasks.set(row.id, task);
  }
  console.log(`[scheduler] ${tasks.size} scheduled backup job(s) active`);
}

function start() {
  // Prime CPU baseline, then snapshot every minute
  prevCpu = cpuTimes();
  cron.schedule('* * * * *', takeSnapshot);
  setTimeout(takeSnapshot, 3000);
  reloadScheduledBackups();
  console.log('[scheduler] background jobs started');
}

module.exports = { start, reloadScheduledBackups, sampleCpuPercent, diskUsage };
