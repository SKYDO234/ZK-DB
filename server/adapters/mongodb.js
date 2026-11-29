'use strict';
// MongoDB adapter — official driver, EJSON round-trip for dumps.
const { MongoClient } = require('mongodb');
const { EJSON } = require('bson');

const TIMEOUT_MS = 5000;

function mongoUri(conn, forAdmin) {
  const host = conn.host || '127.0.0.1';
  const port = parseInt(conn.port, 10) || 27017;
  const user = conn.username || '';
  const password = conn.password || '';
  const authSource = conn.authSource || process.env.MONGO_AUTH_SOURCE || 'admin';
  const auth = user ? `${encodeURIComponent(user)}:${encodeURIComponent(password)}@` : '';
  const authQuery = user ? `?authSource=${encodeURIComponent(authSource)}` : '';
  return `mongodb://${auth}${host}:${port}/${authQuery}`;
}

function clientFor(conn) {
  return new MongoClient(mongoUri(conn), {
    serverSelectionTimeoutMS: TIMEOUT_MS,
    connectTimeoutMS: TIMEOUT_MS,
    socketTimeoutMS: 30000,
    maxPoolSize: 5,
  });
}

function assertSafeName(name, what) {
  if (!/^[A-Za-z0-9_\-][A-Za-z0-9_\-.$]*$/.test(String(name))) {
    throw new Error(`Invalid ${what || 'name'} "${name}".`);
  }
  return String(name);
}

async function withClient(conn, fn) {
  const client = clientFor(conn);
  await client.connect();
  try { return await fn(client); } finally { await client.close().catch(() => {}); }
}

async function testConnection(conn) {
  return withClient(conn, async (client) => {
    const result = await client.db('admin').command({ ping: 1 });
    let version = 'unknown';
    try { const info = await client.db('admin').command({ buildInfo: 1 }); version = info.version || 'unknown'; } catch {}
    return { ok: result.ok === 1, version };
  });
}

async function createDatabase(instanceConn, dbName, opts) {
  assertSafeName(dbName, 'database name');
  return withClient(instanceConn, async (client) => {
    const db = client.db(dbName);
    await db.createCollection('_zkdb_init').catch(() => {});
    if (!(opts && opts.keepInitCollection)) {
      await db.dropCollection('_zkdb_init').catch(() => {});
    }
    return { created: true };
  });
}

async function dropDatabase(instanceConn, dbName) {
  assertSafeName(dbName, 'database name');
  return withClient(instanceConn, async (client) => {
    await client.db(dbName).dropDatabase();
    return { dropped: true };
  });
}

async function createDedicatedUser(instanceConn, dbName, username, password) {
  assertSafeName(username, 'username');
  assertSafeName(dbName, 'database name');
  return withClient(instanceConn, async (client) => {
    const db = client.db(dbName);
    await db.command({
      createUser: username, pwd: password,
      roles: [{ role: 'readWrite', db: dbName }],
    });
    return { created: true };
  });
}

async function dropUser(instanceConn, dbName, username) {
  assertSafeName(username, 'username');
  return withClient(instanceConn, async (client) => {
    await client.db(dbName).command({ dropUser: username }).catch(() => {});
    return { dropped: true };
  });
}

async function getServerStatus(conn) {
  return withClient(conn, async (client) => {
    const out = { connections: null, version: 'unknown', uptime_seconds: null };
    try { const info = await client.db('admin').command({ buildInfo: 1 }); out.version = info.version; } catch {}
    try {
      const status = await client.db('admin').command({ serverStatus: 1 });
      out.connections = status?.connections?.current ?? null;
      out.uptime_seconds = Math.floor(status?.uptime || 0);
      out.mem_resident_mb = status?.mem?.resident ?? null;
    } catch {}
    return out;
  });
}

async function getStats(conn, dbName) {
  return withClient(conn, async (client) => {
    const db = client.db(dbName);
    let sizeBytes = 0, collections = 0, objects = 0;
    try {
      const stats = await db.stats();
      sizeBytes = (stats.dataSize || 0) + (stats.indexSize || 0);
      collections = stats.collections || 0;
      objects = stats.objects || 0;
    } catch {
      collections = (await db.listCollections().toArray()).length;
    }
    return { size_bytes: Number(sizeBytes) || 0, tables: collections, est_rows: objects, version: null };
  });
}

async function listCollections(conn, dbName) {
  return withClient(conn, async (client) => {
    const db = client.db(dbName);
    const cols = await db.listCollections().toArray();
    const out = [];
    for (const c of cols) {
      let count = 0;
      try { count = await db.collection(c.name).estimatedDocumentCount({ timeoutMS: 3000 }); } catch {}
      out.push({ name: c.name, type: c.type || 'collection', row_estimate: count, size_bytes: 0 });
    }
    return out;
  });
}

async function describeCollection(conn, dbName, name) {
  assertSafeName(name, 'collection name');
  return withClient(conn, async (client) => {
    const db = client.db(dbName);
    const indexes = await db.collection(name).indexes().catch(() => []);
    const sample = await db.collection(name).find({}).limit(5).toArray();
    const fields = {};
    for (const doc of sample) {
      for (const [k, v] of Object.entries(doc)) {
        fields[k] = fields[k] || new Set();
        fields[k].add(Array.isArray(v) ? 'array' : (v === null ? 'null' : typeof v));
      }
    }
    return {
      columns: Object.entries(fields).map(([name2, types]) => ({ name: name2, type: [...types].filter(t => t !== 'null').join(' | ') || 'unknown' })),
      indexes: indexes.map((i) => ({ name: i.name, key: i.key, unique: !!i.unique })),
    };
  });
}

async function findDocuments(conn, dbName, collection, filter, sort, projection, page, limit) {
  assertSafeName(collection, 'collection name');
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(200, Math.max(1, parseInt(limit, 10) || 25));
  return withClient(conn, async (client) => {
    const col = client.db(dbName).collection(collection);
    const f = filter || {};
    const total = await col.countDocuments(typeof f === 'string' ? EJSON.parse(f) : f, { limit: 100000 }).catch(() => 0);
    const cursor = col.find(typeof f === 'string' ? EJSON.parse(f) : f, { projection: projection || undefined });
    if (sort) cursor.sort(typeof sort === 'string' ? EJSON.parse(sort) : sort);
    cursor.skip((pageNum - 1) * limitNum).limit(limitNum);
    const docs = await cursor.toArray();
    return { columns: null, documents: docs.map(toRestDoc), total, page: pageNum, limit: limitNum };
  });
}

function toRestDoc(doc) {
  // EJSON → plain JSON for transport
  return EJSON.parse(EJSON.stringify(doc));
}

async function countDocuments(conn, dbName, collection) {
  return withClient(conn, async (client) => {
    const col = client.db(dbName).collection(collection);
    return col.estimatedDocumentCount().catch(() => 0);
  });
}

async function insertDocument(conn, dbName, collection, document) {
  assertSafeName(collection, 'collection name');
  return withClient(conn, async (client) => {
    const doc = typeof document === 'string' ? EJSON.parse(document) : document;
    const result = await client.db(dbName).collection(collection).insertOne(doc);
    return { insertedId: String(result.insertedId) };
  });
}

async function replaceDocument(conn, dbName, collection, id, document) {
  assertSafeName(collection, 'collection name');
  return withClient(conn, async (client) => {
    const _id = typeof id === 'string' ? smartId(id) : id;
    const doc = typeof document === 'string' ? EJSON.parse(document) : document;
    delete doc._id;
    const result = await client.db(dbName).collection(collection).replaceOne({ _id }, doc);
    return { matchedCount: result.matchedCount, modifiedCount: result.modifiedCount };
  });
}

async function deleteDocument(conn, dbName, collection, id) {
  assertSafeName(collection, 'collection name');
  return withClient(conn, async (client) => {
    const _id = typeof id === 'string' ? smartId(id) : id;
    const result = await client.db(dbName).collection(collection).deleteOne({ _id });
    return { deletedCount: result.deletedCount };
  });
}

function smartId(id) {
  // Accept: raw ObjectId hex strings, numeric ids, or EJSON {$oid|$date|...} objects
  if (id && typeof id === 'object' && (id.$oid || id.$numberInt || id.$numberLong)) {
    try { return require('bson').EJSON.parse(JSON.stringify(id)); } catch { /* fall through */ }
  }
  if (typeof id === 'string') {
    if (/^[a-fA-F0-9]{24}$/.test(id)) { try { return new (require('mongodb').ObjectId)(id); } catch {} }
    if (/^-?\d+$/.test(id)) return parseInt(id, 10);
  }
  return id;
}

async function createCollection(conn, dbName, collection) {
  assertSafeName(collection, 'collection name');
  return withClient(conn, async (client) => {
    await client.db(dbName).createCollection(collection);
    return { created: true };
  });
}

async function dropCollection(conn, dbName, collection) {
  assertSafeName(collection, 'collection name');
  return withClient(conn, async (client) => {
    await client.db(dbName).dropCollection(collection);
    return { dropped: true };
  });
}

async function runCommand(conn, dbName, command) {
  return withClient(conn, async (client) => {
    const cmd = typeof command === 'string' ? EJSON.parse(command) : command;
    const result = await client.db(dbName).command(cmd);
    return toRestDoc(result);
  });
}

async function aggregate(conn, dbName, collection, pipeline, limit) {
  assertSafeName(collection, 'collection name');
  return withClient(conn, async (client) => {
    const pipe = typeof pipeline === 'string' ? EJSON.parse(pipeline) : pipeline;
    const cap = Math.min(500, Math.max(1, parseInt(limit, 10) || 100));
    const docs = await client.db(dbName).collection(collection).aggregate(pipe).limit(cap).toArray();
    return docs.map(toRestDoc);
  });
}

/** Dump all collections to a single EJSON document (string). */
async function dumpToStream(conn, dbName, stream) {
  assertSafeName(dbName, 'database name');
  await withClient(conn, async (client) => {
    const db = client.db(dbName);
    const cols = await db.listCollections().toArray();
    const out = { format: 'zkdb-mongo-v1', database: dbName, exportedAt: new Date().toISOString(), collections: [] };
    for (const c of cols) {
      if (c.type && c.type !== 'collection') continue;
      const docs = await db.collection(c.name).find({}).toArray();
      const indexes = await db.collection(c.name).indexes().catch(() => []);
      out.collections.push({ name: c.name, documents: docs.map((d) => EJSON.parse(EJSON.stringify(d))), indexes });
    }
    stream.write(JSON.stringify(out));
  });
}

/** Restore from dump created by dumpToStream (expects full file contents as string). */
async function restoreFromString(conn, dbName, dumpText) {
  assertSafeName(dbName, 'database name');
  const parsed = JSON.parse(dumpText);
  if (parsed.format !== 'zkdb-mongo-v1') throw new Error('Unrecognized MongoDB dump format');
  return withClient(conn, async (client) => {
    const db = client.db(dbName);
    let inserted = 0, collections = 0;
    for (const col of parsed.collections || []) {
      const colName = assertSafeName(col.name, 'collection name');
      await db.dropCollection(colName).catch(() => {});
      if (col.documents && col.documents.length) {
        const docs = col.documents.map((d) => EJSON.parse(EJSON.stringify(d)));
        for (let i = 0; i < docs.length; i += 1000) {
          await db.collection(colName).insertMany(docs.slice(i, i + 1000), { ordered: false }).catch((e) => {
            // partial failure is acceptable; count what we can
            if (e.result && e.result.result) inserted += e.result.result.n || 0;
          });
        }
        inserted += col.documents.length;
      } else {
        await db.createCollection(colName).catch(() => {});
      }
      for (const idx of col.indexes || []) {
        if (idx.name === '_id_') continue;
        await db.collection(colName).createIndex(idx.key || { _id: 1 }, { name: idx.name, unique: !!idx.unique }).catch(() => {});
      }
      collections++;
    }
    return { restoredCollections: collections, insertedApprox: inserted };
  });
}

module.exports = {
  name: 'mongodb',
  testConnection, createDatabase, dropDatabase, createDedicatedUser, dropUser,
  getServerStatus, getStats, listTables: listCollections, describeTable: describeCollection,
  findDocuments, countDocuments, insertDocument, replaceDocument, deleteDocument,
  createCollection, dropCollection, runCommand, aggregate,
  dumpToStream, restoreFromString, assertSafeName,
};
