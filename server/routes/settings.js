'use strict';
const express = require('express');
const { getAllSettings, setSetting, getSetting } = require('../db');
const { authenticate, requireAdmin, requireManager, wrap } = require('../auth');
const { audit } = require('../audit');

const router = express.Router();

// Unauthenticated public settings — safe to expose (no secrets): lets the
// login/register screens and the connection panel render before sign-in.
router.get('/public', wrap(async (req, res) => {
  const codespacesName = process.env.CODESPACES_NAME || process.env.CODESPACE_NAME || '';
  res.json({
    panel_name: getSetting('panel_name', 'ZK-DB PANEL'),
    panel_tagline: getSetting('panel_tagline', 'Database Management Platform'),
    theme_accent: getSetting('theme_accent', 'indigo'),
    readonly_mode: String(getSetting('readonly_mode', 'false')) === 'true',
    default_backup_retention: getSetting('default_backup_retention', '7'),
    backup_encryption: String(getSetting('backup_encryption', 'false')) === 'true',
    registration_enabled: String(getSetting('registration_enabled', 'false')) === 'true',
    codespaces_name: codespacesName,
  });
}));

router.use(authenticate);

const ALLOWED_KEYS = new Set([
  'panel_name', 'panel_tagline', 'readonly_mode', 'backup_encryption',
  'default_backup_retention', 'theme_accent', 'registration_enabled',
]);

router.get('/', requireManager, wrap(async (req, res) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin role required' });
  res.json({ settings: getAllSettings() });
}));

router.put('/', requireAdmin, wrap(async (req, res) => {
  const body = req.body || {};
  const updates = {};
  for (const [key, value] of Object.entries(body)) {
    if (!ALLOWED_KEYS.has(key)) continue;
    if (['readonly_mode', 'backup_encryption', 'registration_enabled'].includes(key)) {
      updates[key] = String(value) === 'true' || value === true ? 'true' : 'false';
    } else if (key === 'default_backup_retention') {
      const n = parseInt(value, 10);
      updates[key] = String(Math.min(365, Math.max(1, Number.isNaN(n) ? 7 : n)));
    } else if (key === 'theme_accent') {
      updates[key] = ['indigo', 'cyan', 'emerald', 'violet', 'amber', 'rose'].includes(String(value)) ? String(value) : 'indigo';
    } else {
      updates[key] = String(value).slice(0, 200);
    }
  }
  if (!Object.keys(updates).length) return res.status(400).json({ error: 'No valid settings provided' });
  for (const [k, v] of Object.entries(updates)) setSetting(k, v);
  audit(req, 'settings.update', 'settings', `Updated: ${Object.keys(updates).join(', ')}`);
  res.json({ settings: getAllSettings() });
}));

module.exports = router;
