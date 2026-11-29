'use strict';
const { db } = require('./db');

/**
 * Record an audit entry. Never throws — logging must not break requests.
 */
function audit(req, action, resource, details, status) {
  try {
    const user = req && req.user ? req.user : {};
    const ip = req ? (req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').toString().split(',')[0].trim() : '';
    db.run(
      `INSERT INTO activity_logs(user_id, user_email, action, resource, details, ip, status) VALUES (?,?,?,?,?,?,?)`,
      [user.id || null, user.email || null, action, resource || null,
       details ? String(details).slice(0, 2000) : null, ip, status || 'success']
    );
  } catch (e) {
    console.warn('[audit] failed:', e.message);
  }
}

module.exports = { audit };
