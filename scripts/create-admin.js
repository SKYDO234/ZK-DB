'use strict';
// Create or reset an administrator account.
// Usage: node scripts/create-admin.js <email> <password> [name]
const bcrypt = require('bcryptjs');
const { db } = require('../server/db');
const config = require('../server/config');

const [,, email, password, name] = process.argv;
if (!email || !password) {
  console.error('Usage: node scripts/create-admin.js <email> <password> [name]');
  process.exit(1);
}
if (password.length < 8) {
  console.error('Password must be at least 8 characters.');
  process.exit(1);
}
const normalized = String(email).toLowerCase().trim();
const hash = bcrypt.hashSync(password, config.bcryptRounds);
const existing = db.get('SELECT id FROM users WHERE email = ?', [normalized]);
if (existing) {
  db.run(`UPDATE users SET password_hash = ?, role = 'admin', status = 'active', password_changed_at = datetime('now') WHERE id = ?`, [hash, existing.id]);
  console.log(`Administrator password reset for ${normalized}`);
} else {
  db.run(`INSERT INTO users(name, email, password_hash, role, status, password_changed_at) VALUES (?,?,?,?,?,datetime('now'))`,
    [name || 'Administrator', normalized, hash, 'admin', 'active']);
  console.log(`Administrator created: ${normalized}`);
}
