'use strict';
// Backup & restore engine for MySQL, PostgreSQL and MongoDB.
// Prefers native binaries (mysqldump / pg_dump / psql) when available,
// falls back to built-in logical export so it works anywhere.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFile, spawn } = require('child_process');
const { db, getSetting } = require('./db');
const config = require('./config');
const { decrypt, encryptBuffer, decryptBuffer } = require('./crypto');
const { getAdapter, connForDatabase, connForInstance } = require('./adapters');

function which(bin) {
  return new Promise((resolve) => {
    execFile('sh', ['-c', `command -v ${bin}`], (err, stdout) => resolve(err ? null : String(stdout).trim()));
  });
}

function timestampName(dbName) {
  const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const safe = String(dbName).replace(/[^A-Za-z0-9_-]/g, '_');
  return `${safe}-${ts}`;
}

async function fileExists(p) { try { await fs.promises.access(p); return true; } catch { return false; } }

/**
 * Create a backup for a managed database. Runs asynchronously:
 * inserts a 'running' row, returns its id, completes in background.
 */
function startBackup({ databaseId, type, userId, userEmail }) {
  const row = db.get('SELECT * FROM databases WHERE id = ?', [databaseId]);
  if (!row) throw new Error('Database not found');
  const ext = row.engine === 'mongodb' ? 'json' : 'sql';
  const filename = `${timestampName(row.db_name)}-${Date.now() % 100000}.${ext}`;
  const filePath = path.join(config.backupDir, filename);
  const result = db.run(
    `INSERT INTO backups(database_id, engine, db_name, filename, type, status, file_path, created_by, created_by_email)
     VALUES (?,?,?,?,?, 'running', ?, ?, ?)`,
    [row.id, row.engine, row.db_name, filename, type || 'manual', filePath, userId || null, userEmail || null]
  );
  const backupId = Number(result.lastInsertRowid);
  setImmediate(() => finalizeBackup(backupId, row, filePath).catch((e) => {
    console.error('[backup] failed:', e);
  }));
  return backupId;
}

async function finalizeBackup(backupId, row, filePath) {
  const conn = connForDatabase(row, decrypt);
  let tmpFile = filePath;
  try {
    const usedBinary = await dumpWithBinaries(row, conn, filePath);
    if (!usedBinary) {
      await dumpWithAdapter(row, conn, filePath);
    }
    // Optional encryption at rest
    const shouldEncrypt = String(getSetting('backup_encryption', 'false')).toLowerCase() === 'true';
    let finalPath = filePath;
    let finalName = path.basename(filePath);
    if (shouldEncrypt) {
      const plain = await fs.promises.readFile(filePath);
      const enc = encryptBuffer(plain);
      finalPath = filePath + '.enc';
      finalName = path.basename(finalPath);
      await fs.promises.writeFile(finalPath, enc);
      await fs.promises.unlink(filePath).catch(() => {});
    }
    const stat = await fs.promises.stat(finalPath);
    db.run(`UPDATE backups SET status = 'completed', size_bytes = ?, file_path = ?, filename = ?, encrypted = ?, completed_at = datetime('now') WHERE id = ?`,
      [stat.size, finalPath, finalName, shouldEncrypt ? 1 : 0, backupId]);
    db.run(`UPDATE databases SET last_backup_at = datetime('now') WHERE id = ?`, [row.id]);
    pruneOldBackups(row.id);
  } catch (e) {
    await fs.promises.unlink(filePath).catch(() => {});
    await fs.promises.unlink(filePath + '.enc').catch(() => {});
    db.run(`UPDATE backups SET status = 'failed', error = ?, completed_at = datetime('now') WHERE id = ?`, [String(e.message || e).slice(0, 2000), backupId]);
  }
}

async function dumpWithBinaries(row, conn, filePath) {
  try {
    if (row.engine === 'mysql') {
      const bin = await which('mysqldump');
      if (!bin) return false;
      // Note: password is passed via MYSQL_PWD env, never on the command line
      await runBinary(bin, [
        '-h', conn.host, '-P', String(conn.port), '-u', conn.username,
        '--single-transaction', '--routines', '--triggers', '--databases', row.db_name,
      ], filePath, { MYSQL_PWD: conn.password });
      return true;
    }
    if (row.engine === 'postgresql') {
      const bin = await which('pg_dump');
      if (!bin) return false;
      await runBinary(bin, [
        '-h', conn.host, '-p', String(conn.port), '-U', conn.username, '-d', row.db_name,
        '--clean', '--if-exists', '--no-owner', '--no-privileges', '-f', filePath,
      ], null, { PGPASSWORD: conn.password });
      return true;
    }
    return false; // mongodb: use streaming EJSON dump (portable)
  } catch (e) {
    console.warn('[backup] native binary dump failed, falling back to built-in export:', e.message);
    return false;
  }
}

function runBinary(bin, args, outFile, envExtra) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { env: { ...process.env, ...(envExtra || {}) }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d.toString(); });

    let spawnError = null;
    let exitCode = null;
    let outError = null;
    let outFinished = !outFile;

    const maybeFinish = () => {
      if (exitCode === null && !spawnError) return; // still running
      if (!outFinished) return;                     // still flushing to disk
      if (spawnError) return reject(spawnError);
      if (outError) return reject(outError);
      if (exitCode === 0) return resolve();
      reject(new Error(`${bin} exited with code ${exitCode}: ${stderr.slice(0, 500)}`));
    };

    if (outFile) {
      const out = fs.createWriteStream(outFile);
      child.stdout.pipe(out);
      out.on('error', (e) => { outError = e; outFinished = true; maybeFinish(); });
      out.on('finish', () => { outFinished = true; maybeFinish(); });
    } else {
      child.stdout.resume(); // drain stdout
    }
    child.on('error', (e) => { spawnError = e; exitCode = null; maybeFinish(); });
    child.on('close', (code) => { exitCode = code; maybeFinish(); });
  });
}

async function dumpWithAdapter(row, conn, filePath) {
  const adapter = getAdapter(row.engine);
  const stream = fs.createWriteStream(filePath);
  try {
    if (row.engine === 'mongodb') {
      await adapter.dumpToStream(conn, row.db_name, stream);
    } else {
      await adapter.dumpToStream(conn, row.db_name, stream);
    }
  } finally {
    await new Promise((resolve, reject) => { stream.end(() => resolve()); stream.on('error', reject); });
  }
}

function pruneOldBackups(databaseId) {
  try {
    const row = db.get('SELECT backup_retention FROM databases WHERE id = ?', [databaseId]);
    const keep = Math.max(1, (row && row.backup_retention) || config.defaultRetention);
    const old = db.all(`SELECT id, file_path FROM backups WHERE database_id = ? AND status = 'completed' ORDER BY id DESC LIMIT -1 OFFSET ?`, [databaseId, keep]);
    for (const b of old) {
      if (b.file_path) fs.promises.unlink(b.file_path).catch(() => {});
      db.run('DELETE FROM backups WHERE id = ?', [b.id]);
    }
  } catch (e) { console.warn('[backup] prune failed:', e.message); }
}

/** Read a (possibly encrypted) backup file, returning the raw dump buffer. */
async function readBackupFile(filePath) {
  const buf = await fs.promises.readFile(filePath);
  if (String(filePath).endsWith('.enc')) return decryptBuffer(buf);
  return decryptBuffer(buf); // decryptBuffer is a no-op on plain files (magic sniff)
}

/** Restore a backup row (or explicit file) into its database. */
async function restoreBackup(backupId, userId, userEmail) {
  const backup = db.get('SELECT * FROM backups WHERE id = ?', [backupId]);
  if (!backup) throw new Error('Backup not found');
  if (backup.status !== 'completed') throw new Error('Backup is not in completed state');
  const row = db.get('SELECT * FROM databases WHERE id = ?', [backup.database_id]);
  if (!row) throw new Error('Target database no longer exists');
  const conn = connForDatabase(row, decrypt);
  await restoreFile(backup.file_path, row, conn);
  return { restored: true, database: row.db_name };
}

async function restoreUpload(filePath, databaseId, engine) {
  const row = db.get('SELECT * FROM databases WHERE id = ?', [databaseId]);
  if (!row) throw new Error('Database not found');
  const conn = connForDatabase(row, decrypt);
  await restoreFile(filePath, row, conn);
  return { restored: true, database: row.db_name };
}

async function restoreFile(filePath, row, conn) {
  const buf = await readBackupFile(filePath);
  const name = String(filePath).toLowerCase();
  const isMongo = row.engine === 'mongodb' || name.endsWith('.json') || name.endsWith('.json.enc') || name.endsWith('.archive');

  if (isMongo) {
    const adapter = getAdapter('mongodb');
    await adapter.restoreFromString(conn, row.db_name, buf.toString('utf8'));
    return;
  }
  const sql = buf.toString('utf8');
  // Try native clients first for full-fidelity restores
  const usedNative = await restoreWithBinaries(row, conn, sql);
  if (usedNative) return;
  const adapter = getAdapter(row.engine);
  await adapter.importSql(conn, row.db_name, sql);
}

async function restoreWithBinaries(row, conn, sql) {
  try {
    const tmp = path.join(os.tmpdir(), `zkdb-restore-${Date.now()}.sql`);
    await fs.promises.writeFile(tmp, sql);
    if (row.engine === 'mysql') {
      const bin = await which('mysql');
      if (bin) {
        // mysql client reads stdin
        await new Promise((resolve, reject) => {
          const child = spawn(bin, ['-h', conn.host, '-P', String(conn.port), '-u', conn.username], { env: { ...process.env, MYSQL_PWD: conn.password } });
          fs.createReadStream(tmp).pipe(child.stdin);
          let err = '';
          child.stderr.on('data', (d) => (err += d.toString()));
          child.on('error', reject);
          child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`mysql exited ${code}: ${err.slice(0, 400)}`))));
        });
        await fs.promises.unlink(tmp).catch(() => {});
        return true;
      }
    } else if (row.engine === 'postgresql') {
      const bin = await which('psql');
      if (bin) {
        await new Promise((resolve, reject) => {
          const child = spawn(bin, ['-h', conn.host, '-p', String(conn.port), '-U', conn.username, '-d', row.db_name, '-v', 'ON_ERROR_STOP=0'], { env: { ...process.env, PGPASSWORD: conn.password } });
          fs.createReadStream(tmp).pipe(child.stdin);
          let err = '';
          child.stderr.on('data', (d) => (err += d.toString()));
          child.on('error', reject);
          child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`psql exited ${code}: ${err.slice(0, 400)}`))));
        });
        await fs.promises.unlink(tmp).catch(() => {});
        return true;
      }
    }
    await fs.promises.unlink(tmp).catch(() => {});
    return false;
  } catch (e) {
    console.warn('[restore] native client failed, falling back to driver:', e.message);
    return false;
  }
}

module.exports = { startBackup, restoreBackup, restoreUpload, readBackupFile, restoreFile };
