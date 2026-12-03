'use strict';
// PostgreSQL adapter — pg driver, unix-socket friendly, pg_dump/psql aware.
const { Client } = require('pg');
const { escapeIdentifier } = require('../crypto');

const CONNECT_TIMEOUT_MS = 5000;

function baseOpts(conn) {
  const opts = {
    host: conn.host,
    port: parseInt(conn.port, 10) || 5432,
    user: conn.username || conn.user || 'postgres',
    password: conn.password || '',
    database: conn.database || 'postgres',
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    statement_timeout: 20000,
  };
  if (conn.ssl) opts.ssl = { rejectUnauthorized: false };
  return opts;
}

function assertSafeIdentifier(name, what) {
  if (!/^[A-Za-z_][A-Za-z0-9_\-]*$/.test(String(name))) {
    throw new Error(`Invalid ${what || 'identifier'} "${name}". Use letters, digits, underscore, hyphen.`);
  }
  return String(name);
}

function qi(name) { return '"' + String(name).replace(/"/g, '""') + '"'; }

async function withClient(conn, fn) {
  const client = new Client(baseOpts(conn));
  await client.connect();
  try { return await fn(client); } finally { await client.end().catch(() => {}); }
}

async function testConnection(conn) {
  return withClient(conn, async (client) => {
    const { rows } = await client.query('SELECT version() AS version, current_setting(\'server_encoding\') AS encoding');
    return { ok: true, version: rows[0].version.split(',')[0], encoding: rows[0].encoding };
  });
}

async function createDatabase(instanceConn, dbName, opts) {
  assertSafeIdentifier(dbName, 'database name');
  const enc = (opts && opts.encoding) || 'UTF8';
  return withClient({ ...instanceConn, database: 'postgres' }, async (client) => {
    await client.query(`CREATE DATABASE ${qi(dbName)} WITH ENCODING '${enc.replace(/'/g, '')}' TEMPLATE template0`);
    return { created: true };
  });
}

async function dropDatabase(instanceConn, dbName) {
  assertSafeIdentifier(dbName, 'database name');
  return withClient({ ...instanceConn, database: 'postgres' }, async (client) => {
    // Terminate connections then drop
    await client.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`, [dbName]);
    await client.query(`DROP DATABASE IF EXISTS ${qi(dbName)}`);
    return { dropped: true };
  });
}

async function createDedicatedUser(instanceConn, dbName, username, password) {
  assertSafeIdentifier(username, 'username');
  assertSafeIdentifier(dbName, 'database name');
  const pw = `'${String(password).replace(/'/g, "''")}'`;
  return withClient({ ...instanceConn, database: 'postgres' }, async (client) => {
    const { rows } = await client.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [username]);
    if (rows.length === 0) {
      await client.query(`CREATE ROLE ${qi(username)} LOGIN PASSWORD ${pw}`);
    } else {
      await client.query(`ALTER ROLE ${qi(username)} WITH LOGIN PASSWORD ${pw}`);
    }
    await client.query(`GRANT ALL PRIVILEGES ON DATABASE ${qi(dbName)} TO ${qi(username)}`);
  }).then(() => withClient({ ...instanceConn, database: dbName }, async (client) => {
    // PostgreSQL 15+: public schema is no longer world-writable
    await client.query(`GRANT USAGE, CREATE ON SCHEMA public TO ${qi(username)}`).catch(() => {});
    await client.query(`GRANT ALL ON ALL TABLES IN SCHEMA public TO ${qi(username)}`).catch(() => {});
    await client.query(`GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO ${qi(username)}`).catch(() => {});
    await client.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO ${qi(username)}`).catch(() => {});
    return { created: true };
  }));
}

async function dropUser(instanceConn, username) {
  assertSafeIdentifier(username, 'username');
  return withClient({ ...instanceConn, database: 'postgres' }, async (client) => {
    await client.query(`DROP ROLE IF EXISTS ${qi(username)}`).catch(async (e) => {
      if (/cannot be dropped because some objects/i.test(e.message)) {
        // Reassign and retry
        await client.query(`REASSIGN OWNED BY ${qi(username)} TO CURRENT_USER`).catch(() => {});
        await client.query(`DROP OWNED BY ${qi(username)}`).catch(() => {});
        await client.query(`DROP ROLE IF EXISTS ${qi(username)}`);
      } else throw e;
    });
    return { dropped: true };
  });
}

async function getServerStatus(conn) {
  return withClient(conn, async (client) => {
    const { rows: [v] } = await client.query('SELECT version() AS version, pg_postmaster_start_time() AS up');
    const { rows: [c] } = await client.query('SELECT count(*)::int AS c FROM pg_stat_activity');
    const { rows: [mc] } = await client.query('SHOW max_connections');
    return {
      version: v.version.split(',')[0],
      uptime_seconds: Math.max(0, Math.floor((Date.now() - new Date(v.up).getTime()) / 1000)),
      connections: c.c,
      max_connections: parseInt(mc.max_connections, 10) || 100,
    };
  });
}

async function getStats(conn, dbName) {
  return withClient({ ...conn, database: dbName }, async (client) => {
    const { rows: [sizeRow] } = await client.query('SELECT pg_database_size(current_database()) AS size_bytes');
    const { rows: [tablesRow] } = await client.query(`SELECT count(*)::int AS c FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema')`);
    const { rows: [verRow] } = await client.query('SHOW server_version');
    return { size_bytes: Number(sizeRow.size_bytes) || 0, tables: tablesRow.c, version: verRow.server_version };
  });
}

async function listTables(conn, dbName) {
  return withClient({ ...conn, database: dbName }, async (client) => {
    const { rows } = await client.query(
      `SELECT table_schema || '.' || table_name AS name,
              table_type AS type,
              COALESCE((SELECT reltuples::bigint FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = t.table_schema AND c.relname = t.table_name), 0) AS row_estimate,
              COALESCE((SELECT pg_total_relation_size(c.oid) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = t.table_schema AND c.relname = t.table_name), 0) AS size_bytes
         FROM information_schema.tables t
        WHERE table_schema NOT IN ('pg_catalog','information_schema')
        ORDER BY table_schema, table_name`);
    return rows.map((r) => ({ ...r, row_estimate: Math.max(0, Number(r.row_estimate) || 0), size_bytes: Number(r.size_bytes) || 0 }));
  });
}

function splitQualified(name) {
  const parts = String(name).split('.');
  if (parts.length === 2) return { schema: parts[0], table: parts[1] };
  return { schema: 'public', table: String(name) };
}

async function describeTable(conn, dbName, table) {
  const { schema, table: tbl } = splitQualified(table);
  assertSafeIdentifier(schema, 'schema'); assertSafeIdentifier(tbl, 'table name');
  return withClient({ ...conn, database: dbName }, async (client) => {
    const { rows: columns } = await client.query(
      `SELECT column_name AS name, data_type AS type, is_nullable = 'YES' AS nullable,
              column_default AS default,
              CASE WHEN EXISTS (SELECT 1 FROM information_schema.table_constraints tc
                    JOIN information_schema.key_column_usage kcu ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
                    WHERE tc.constraint_type = 'PRIMARY KEY' AND kcu.column_name = c.column_name AND kcu.table_name = c.table_name AND kcu.table_schema = c.table_schema) THEN 'PRI' ELSE '' END AS key
         FROM information_schema.columns c
        WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position`, [schema, tbl]);
    const { rows: indexes } = await client.query(
      `SELECT indexname AS name, indexdef AS definition FROM pg_indexes WHERE schemaname = $1 AND tablename = $2`, [schema, tbl]);
    return { columns, indexes };
  });
}

async function tableRows(conn, dbName, table, page, limit) {
  const { schema, table: tbl } = splitQualified(table);
  assertSafeIdentifier(schema, 'schema'); assertSafeIdentifier(tbl, 'table name');
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(200, Math.max(1, parseInt(limit, 10) || 25));
  const offset = (pageNum - 1) * limitNum;
  return withClient({ ...conn, database: dbName }, async (client) => {
    const { rows: [c] } = await client.query(`SELECT count(*)::int AS c FROM ${qi(schema)}.${qi(tbl)}`);
    const { rows, fields } = await client.query(`SELECT * FROM ${qi(schema)}.${qi(tbl)} LIMIT $1 OFFSET $2`, [limitNum, offset]);
    return { columns: (fields || []).map((f) => f.name), rows: sanitizeRows(rows), total: c.c, page: pageNum, limit: limitNum };
  });
}

function sanitizeRows(rows) {
  return rows.map((row) => {
    const out = {};
    for (const [k, v] of Object.entries(row)) {
      if (v === undefined) out[k] = null;
      else if (typeof v === 'bigint') out[k] = v.toString();
      else if (Buffer.isBuffer(v)) out[k] = `<binary ${v.length} bytes>`;
      else if (v instanceof Date) out[k] = v.toISOString();
      else out[k] = v;
    }
    return out;
  });
}

const WRITE_RE = /^\s*(insert|update|delete|drop|alter|create|truncate|grant|revoke|vacuum|reindex|cluster|copy|comment)\b/i;
function isWriteSql(sql) { return WRITE_RE.test(String(sql)); }

async function executeQuery(conn, dbName, sql, maxRows) {
  const cap = Math.min(1000, Math.max(1, parseInt(maxRows, 10) || 500));
  return withClient({ ...conn, database: dbName }, async (client) => {
    const start = Date.now();
    const result = await client.query(String(sql));
    const ms = Date.now() - start;
    // Multi-statement simples queries return an array of results
    const results = Array.isArray(result) ? result : [result];
    const lastWithRows = [...results].reverse().find((r) => Array.isArray(r.rows) && r.fields && r.fields.length);
    const affected = results.reduce((acc, r) => acc + (typeof r.rowCount === 'number' && r.command !== 'SELECT' ? r.rowCount : 0), 0);
    if (lastWithRows) {
      const total = lastWithRows.rows.length;
      return { kind: 'rows', columns: (lastWithRows.fields || []).map((f) => f.name), rows: sanitizeRows(lastWithRows.rows.slice(0, cap)), rowCount: total, truncated: total > cap, executionMs: ms };
    }
    return { kind: 'write', affectedRows: affected, executionMs: ms, commands: results.map((r) => r.command).filter(Boolean) };
  });
}

/** Fallback logical dump (used only if pg_dump is unavailable): data-only inserts. */
async function dumpToStream(conn, dbName, stream) {
  assertSafeIdentifier(dbName, 'database name');
  const write = (s) => stream.write(s);
  await withClient({ ...conn, database: dbName }, async (client) => {
    write(`-- ZK-DB PANEL logical dump (data-only fallback — pg_dump unavailable)\n-- Database: ${dbName}\n-- Date: ${new Date().toISOString()}\n-- NOTE: schema objects are NOT included in this fallback dump.\n\n`);
    const { rows: tables } = await client.query(
      `SELECT table_schema, table_name FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema') AND table_type = 'BASE TABLE' ORDER BY 1,2`);
    for (const { table_schema, table_name } of tables) {
      const fq = `${qi(table_schema)}.${qi(table_name)}`;
      write(`\n-- ── Table: ${table_schema}.${table_name} ──\n`);
      const { rows, fields } = await client.query(`SELECT * FROM ${fq}`);
      if (!rows.length) { write('-- (empty)\n'); continue; }
      const cols = (fields || []).map((f) => f.name);
      const colList = cols.map(qi).join(',');
      for (let i = 0; i < rows.length; i += 200) {
        const chunk = rows.slice(i, i + 200);
        const values = chunk.map((r) => `(${cols.map((c) => pgEscape(r[c])).join(',')})`).join(',\n');
        write(`INSERT INTO ${fq} (${colList}) VALUES\n${values};\n`);
      }
    }
  });
}

function pgEscape(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (v instanceof Date) return `'${v.toISOString()}'`;
  if (Buffer.isBuffer(v)) return `'\\x${v.toString('hex')}'`;
  return `'${String(v).replace(/'/g, "''")}'`;
}

async function importSql(conn, dbName, sqlText) {
  return withClient({ ...conn, database: dbName || 'postgres' }, async (client) => {
    await client.query(String(sqlText)); // simple protocol: multiple statements allowed
    return { executed: true };
  });
}

module.exports = {
  name: 'postgresql',
  testConnection, createDatabase, dropDatabase, createDedicatedUser, dropUser,
  getServerStatus, getStats, listTables, describeTable, tableRows, executeQuery,
  dumpToStream, importSql, isWriteSql, assertSafeIdentifier,
};
