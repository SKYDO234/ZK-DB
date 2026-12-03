'use strict';
// MySQL / MariaDB adapter — real operations over TCP (mysql2).
const mysql = require('mysql2/promise');
const { escapeIdentifier } = require('../crypto');

const CONNECT_TIMEOUT_MS = 5000;

function baseOpts(conn) {
  const opts = {
    host: conn.host,
    port: parseInt(conn.port, 10) || 3306,
    user: conn.username || conn.user || 'root',
    password: conn.password || '',
    connectTimeout: CONNECT_TIMEOUT_MS,
    // Dates as ISO strings keeps JSON output sane
    dateStrings: true,
  };
  if (conn.database) opts.database = conn.database;
  if (conn.ssl) opts.ssl = { rejectUnauthorized: false };
  if (conn.socketPath) opts.socketPath = conn.socketPath;
  return opts;
}

function assertSafeIdentifier(name, what) {
  if (!/^[A-Za-z0-9_][A-Za-z0-9_\-]*$/.test(String(name))) {
    throw new Error(`Invalid ${what || 'identifier'} "${name}". Use letters, digits, underscore, hyphen.`);
  }
  return String(name);
}

function escapeValue(v) {
  return mysql.escape(v);
}

function sanitizeRows(rows) {
  return rows.map((row) => {
    const out = {};
    for (const [k, v] of Object.entries(row)) {
      if (v === undefined) out[k] = null;
      else if (typeof v === 'bigint') out[k] = v.toString();
      else if (Buffer.isBuffer(v)) out[k] = `<binary ${v.length} bytes>`;
      else out[k] = v;
    }
    return out;
  });
}

async function testConnection(conn) {
  const connection = await mysql.createConnection(baseOpts(conn));
  try {
    const [rows] = await connection.query('SELECT VERSION() AS version, @@character_set_server AS charset');
    return { ok: true, version: rows[0].version, charset: rows[0].charset };
  } finally { await connection.end().catch(() => {}); }
}

async function createDatabase(instanceConn, dbName, opts) {
  assertSafeIdentifier(dbName, 'database name');
  const charset = (opts && opts.charset) || 'utf8mb4';
  const collate = (opts && opts.collate) || 'utf8mb4_unicode_ci';
  const connection = await mysql.createConnection(baseOpts(instanceConn));
  try {
    await connection.query(`CREATE DATABASE IF NOT EXISTS \`${escapeIdentifier(dbName)}\` CHARACTER SET ? COLLATE ?`, [charset, collate]);
    return { created: true };
  } finally { await connection.end().catch(() => {}); }
}

async function dropDatabase(instanceConn, dbName) {
  assertSafeIdentifier(dbName, 'database name');
  const connection = await mysql.createConnection(baseOpts(instanceConn));
  try {
    await connection.query(`DROP DATABASE IF EXISTS \`${escapeIdentifier(dbName)}\``);
    return { dropped: true };
  } finally { await connection.end().catch(() => {}); }
}

async function createDedicatedUser(instanceConn, dbName, username, password) {
  assertSafeIdentifier(username, 'username');
  assertSafeIdentifier(dbName, 'database name');
  const connection = await mysql.createConnection(baseOpts(instanceConn));
  try {
    await connection.query(`CREATE USER IF NOT EXISTS ?@'%' IDENTIFIED BY ?`, [username, password]);
    await connection.query(`CREATE USER IF NOT EXISTS ?@'localhost' IDENTIFIED BY ?`, [username, password]);
    await connection.query(`GRANT ALL PRIVILEGES ON \`${escapeIdentifier(dbName)}\`.* TO ?@'%'`, [username]);
    await connection.query(`GRANT ALL PRIVILEGES ON \`${escapeIdentifier(dbName)}\`.* TO ?@'localhost'`, [username]);
    await connection.query('FLUSH PRIVILEGES');
    return { created: true };
  } finally { await connection.end().catch(() => {}); }
}

async function dropUser(instanceConn, username) {
  assertSafeIdentifier(username, 'username');
  const connection = await mysql.createConnection(baseOpts(instanceConn));
  try {
    await connection.query('DROP USER IF EXISTS ?@\'%\'', [username]);
    await connection.query('DROP USER IF EXISTS ?@\'localhost\'', [username]);
    return { dropped: true };
  } finally { await connection.end().catch(() => {}); }
}

async function getServerStatus(conn) {
  const connection = await mysql.createConnection(baseOpts(conn));
  try {
    const [[ver]] = await connection.query('SELECT VERSION() AS version');
    const [statusRows] = await connection.query(
      "SHOW GLOBAL STATUS WHERE Variable_name IN ('Uptime','Threads_connected','Max_used_connections','Questions','Slow_queries')"
    );
    const status = {};
    for (const r of statusRows) status[r.Variable_name] = r.Value;
    const [[maxc]] = await connection.query('SELECT @@max_connections AS max_connections');
    return {
      version: ver.version,
      uptime_seconds: parseInt(status.Uptime || '0', 10),
      connections: parseInt(status.Threads_connected || '0', 10),
      max_connections: parseInt(maxc.max_connections || '0', 10),
      questions: parseInt(status.Questions || '0', 10),
      slow_queries: parseInt(status.Slow_queries || '0', 10),
    };
  } finally { await connection.end().catch(() => {}); }
}

async function getStats(conn, dbName) {
  const connection = await mysql.createConnection(baseOpts({ ...conn, database: dbName }));
  try {
    const [[row]] = await connection.query(
      `SELECT COALESCE(SUM(data_length + index_length),0) AS size_bytes,
              COUNT(*) AS tables,
              COALESCE(SUM(table_rows),0) AS est_rows
         FROM information_schema.tables WHERE table_schema = ?`, [dbName]);
    const [[dbRow]] = await connection.query('SELECT @@version AS version');
    return {
      size_bytes: Number(row.size_bytes) || 0,
      tables: Number(row.tables) || 0,
      est_rows: Number(row.est_rows) || 0,
      version: dbRow.version,
    };
  } finally { await connection.end().catch(() => {}); }
}

async function listTables(conn, dbName) {
  const connection = await mysql.createConnection(baseOpts({ ...conn, database: dbName }));
  try {
    const [rows] = await connection.query(
      `SELECT table_name AS name,
              table_type AS type,
              engine,
              COALESCE(table_rows,0) AS row_estimate,
              COALESCE(data_length,0) + COALESCE(index_length,0) AS size_bytes
         FROM information_schema.tables WHERE table_schema = ? ORDER BY table_name`, [dbName]);
    return rows.map((r) => ({ ...r, size_bytes: Number(r.size_bytes) || 0, row_estimate: Number(r.row_estimate) || 0 }));
  } finally { await connection.end().catch(() => {}); }
}

async function describeTable(conn, dbName, table) {
  assertSafeIdentifier(table, 'table name');
  const connection = await mysql.createConnection(baseOpts({ ...conn, database: dbName }));
  try {
    const [columns] = await connection.query(`SHOW FULL COLUMNS FROM \`${escapeIdentifier(table)}\``);
    const [indexes] = await connection.query(`SHOW INDEX FROM \`${escapeIdentifier(table)}\``);
    return {
      columns: columns.map((c) => ({ name: c.Field, type: c.Type, nullable: c.Null === 'YES', key: c.Key, default: c.Default, extra: c.Extra, privileges: c.Privileges })),
      indexes: indexes.map((i) => ({ name: i.Key_name, column: i.Column_name, unique: i.Non_unique === 0, seq: i.Seq_in_index })),
    };
  } finally { await connection.end().catch(() => {}); }
}

async function tableRows(conn, dbName, table, page, limit) {
  assertSafeIdentifier(table, 'table name');
  const connection = await mysql.createConnection(baseOpts({ ...conn, database: dbName }));
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(200, Math.max(1, parseInt(limit, 10) || 25));
  const offset = (pageNum - 1) * limitNum;
  try {
    const [[countRow]] = await connection.query(`SELECT COUNT(*) AS c FROM \`${escapeIdentifier(table)}\``);
    const [rows, fields] = await connection.query(`SELECT * FROM \`${escapeIdentifier(table)}\` LIMIT ? OFFSET ?`, [limitNum, offset]);
    return {
      columns: (fields || []).map((f) => f.name),
      rows: sanitizeRows(rows),
      total: Number(countRow.c) || 0, page: pageNum, limit: limitNum,
    };
  } finally { await connection.end().catch(() => {}); }
}

async function executeQuery(conn, dbName, sql, maxRows) {
  const cap = Math.min(1000, Math.max(1, parseInt(maxRows, 10) || 500));
  const connection = await mysql.createConnection({ ...baseOpts({ ...conn, database: dbName }), multipleStatements: false });
  try {
    const start = Date.now();
    const [rows, fields] = await connection.query(String(sql));
    const ms = Date.now() - start;
    if (Array.isArray(rows)) {
      const total = rows.length;
      const sliced = sanitizeRows(rows.slice(0, cap));
      return { kind: 'rows', columns: (fields || []).map((f) => f.name), rows: sliced, rowCount: total, truncated: total > cap, executionMs: ms };
    }
    // Result of INSERT/UPDATE/DELETE/DDL
    return { kind: 'write', affectedRows: rows.affectedRows ?? 0, insertId: rows.insertId ? String(rows.insertId) : null, changedRows: rows.changedRows ?? 0, executionMs: ms };
  } finally { await connection.end().catch(() => {}); }
}

/** Full logical dump written to a writable stream. */
async function dumpToStream(conn, dbName, stream) {
  assertSafeIdentifier(dbName, 'database name');
  const connection = await mysql.createConnection({ ...baseOpts({ ...conn, database: dbName }), rowsAsArray: false });
  const write = (s) => stream.write(s);
  try {
    write(`-- ZK-DB PANEL logical dump\n-- Database: ${dbName}\n-- Date: ${new Date().toISOString()}\n\n`);
    write('SET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS = 0;\n\n');
    const [tables] = await connection.query('SHOW FULL TABLES');
    for (const row of tables) {
      const tableName = Object.values(row)[0];
      const tableType = row[Object.keys(row).find((k) => k.toLowerCase().includes('type'))] || 'BASE TABLE';
      if (tableType !== 'BASE TABLE') continue;
      write(`\n-- ── Table: ${tableName} ──\n`);
      const [[createRow]] = await connection.query(`SHOW CREATE TABLE \`${escapeIdentifier(tableName)}\``);
      const createSql = createRow['Create Table'];
      write(`DROP TABLE IF EXISTS \`${escapeIdentifier(tableName)}\`;\n${createSql};\n\n`);
      const [rows] = await connection.query(`SELECT * FROM \`${escapeIdentifier(tableName)}\``);
      if (rows.length) {
        const cols = Object.keys(rows[0]);
        const colList = cols.map((c) => `\`${escapeIdentifier(c)}\``).join(',');
        for (let i = 0; i < rows.length; i += 200) {
          const chunk = rows.slice(i, i + 200);
          const values = chunk.map((r) => `(${cols.map((c) => normalizeDumpValue(r[c])).join(',')})`).join(',\n');
          write(`INSERT INTO \`${escapeIdentifier(tableName)}\` (${colList}) VALUES\n${values};\n`);
        }
        write('\n');
      }
    }
    write('SET FOREIGN_KEY_CHECKS = 1;\n');
  } finally { await connection.end().catch(() => {}); }
}

function normalizeDumpValue(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (Buffer.isBuffer(v)) return `0x${v.toString('hex') || '0'}`;
  if (v instanceof Date) return mysql.escape(v.toISOString().slice(0, 19).replace('T', ' '));
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (typeof v === 'object') return mysql.escape(JSON.stringify(v));
  return mysql.escape(v);
}

/** Execute a (possibly multi-statement) SQL script. */
async function importSql(conn, dbName, sqlText) {
  const connection = await mysql.createConnection({ ...baseOpts({ ...conn, database: dbName || undefined }), multipleStatements: true });
  try {
    await connection.query(String(sqlText));
    return { executed: true };
  } finally { await connection.end().catch(() => {}); }
}

module.exports = {
  name: 'mysql',
  testConnection, createDatabase, dropDatabase, createDedicatedUser, dropUser,
  getServerStatus, getStats, listTables, describeTable, tableRows, executeQuery,
  dumpToStream, importSql, assertSafeIdentifier, escapeValue,
};
