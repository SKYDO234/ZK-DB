'use strict';
const mysql = require('./mysql');
const postgresql = require('./postgres');
const mongodb = require('./mongodb');

const adapters = { mysql, postgresql, mongodb };

function getAdapter(engine) {
  const adapter = adapters[engine];
  if (!adapter) throw new Error(`Unsupported engine "${engine}". Use one of: mysql, postgresql, mongodb`);
  return adapter;
}

/** Build a connection object for a managed database row (decrypts password). */
function connForDatabase(db, decrypt) {
  return {
    host: db.host,
    port: db.port,
    username: db.username,
    password: db.password_enc ? decrypt(db.password_enc) : '',
    database: db.engine === 'mongodb' ? undefined : db.db_name,
    dbName: db.db_name,
    ssl: !!db.ssl,
    authSource: process.env.MONGO_AUTH_SOURCE || 'admin',
  };
}

/** Build a connection object for an instance row (decrypts admin password). */
function connForInstance(inst, decrypt) {
  return {
    host: inst.host,
    port: inst.port,
    username: inst.admin_user,
    password: inst.admin_password_enc ? decrypt(inst.admin_password_enc) : '',
    ssl: !!inst.ssl,
    authSource: process.env.MONGO_AUTH_SOURCE || 'admin',
  };
}

module.exports = { getAdapter, connForDatabase, connForInstance, adapters };
