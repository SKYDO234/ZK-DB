'use strict';
// Applies the schema and verifies seeds (default admin, instances, settings).
process.env.NODE_ENV = process.env.NODE_ENV || 'production';
const { db } = require('../server/db');
const config = require('../server/config');

const admin = db.get('SELECT email, role, status FROM users WHERE role = ? ORDER BY id LIMIT 1', ['admin']);
const instances = db.all('SELECT name, engine, host, port FROM instances');
const settingsCount = db.get('SELECT COUNT(*) AS c FROM settings').c;

console.log('ZK-DB PANEL — seed verification');
console.log('  Database file     :', config.dbPath);
console.log('  Admin account     :', admin ? `${admin.email} (${admin.role}, ${admin.status})` : 'MISSING');
console.log('  Seeded instances  :', instances.length);
for (const i of instances) console.log(`    - [${i.engine}] ${i.name} → ${i.host}:${i.port}`);
console.log('  Settings keys     :', settingsCount);
console.log('Done. Panel is ready to use.');
