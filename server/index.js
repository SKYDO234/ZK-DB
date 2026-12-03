'use strict';
const path = require('path');
const express = require('express');
const compression = require('compression');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const config = require('./config');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // Codespaces / reverse proxies

// ── Security headers ───────────────────────────────────────────
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-XSS-Protection', '0');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  next();
});

// ── CORS: same-origin by default; allow PANEL_ORIGIN if set ────
if (process.env.PANEL_ORIGIN) {
  app.use(cors({ origin: process.env.PANEL_ORIGIN.split(','), credentials: true }));
} else {
  app.use(cors({ origin: false }));
}

app.use(compression());
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: false, limit: '2mb' }));

// ── Rate limits ────────────────────────────────────────────────
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 30,
  standardHeaders: true, legacyHeaders: false,
  message: { error: 'Too many attempts. Try again in 15 minutes.' },
});
const apiLimiter = rateLimit({
  windowMs: 60 * 1000, max: 1200,
  standardHeaders: true, legacyHeaders: false,
  message: { error: 'Rate limit exceeded. Slow down.' },
});
app.use('/api/auth/login', authLimiter);
app.use('/api/auth/register', authLimiter);
app.use('/api', apiLimiter);

// ── Health checks (unauthenticated) ────────────────────────────
const startedAt = Date.now();
app.get(['/api/health', '/healthz'], (req, res) => {
  let dbOk = true;
  try { require('./db').db.get('SELECT 1 AS ok'); } catch { dbOk = false; }
  res.status(dbOk ? 200 : 503).json({
    status: dbOk ? 'ok' : 'degraded',
    panel: 'ZK-DB PANEL',
    version: config.version,
    uptime_seconds: Math.floor(process.uptime()),
    db: dbOk ? 'up' : 'down',
    timestamp: new Date().toISOString(),
  });
});

// ── API routes ─────────────────────────────────────────────────
app.use('/api/auth', require('./routes/auth'));
app.use('/api/users', require('./routes/users'));
app.use('/api/instances', require('./routes/instances'));
app.use('/api/databases', require('./routes/databases'));
app.use('/api/query', require('./routes/query'));
app.use('/api/backups', require('./routes/backups'));
app.use('/api/monitoring', require('./routes/monitoring'));
app.use('/api/logs', require('./routes/logs'));
app.use('/api/apikeys', require('./routes/apikeys'));
app.use('/api/settings', require('./routes/settings'));
app.use('/api/system', require('./routes/system'));
app.use('/api/dashboard', require('./routes/dashboard'));

// Unknown API endpoints → JSON 404
app.use('/api', (req, res) => res.status(404).json({ error: `Not found: ${req.method} ${req.path}` }));

// ── Static frontend (SPA) ──────────────────────────────────────
const publicDir = path.join(__dirname, '..', 'public');
app.use(express.static(publicDir, { maxAge: config.isProd ? '1h' : 0, index: 'index.html' }));
app.get('*', (req, res) => res.sendFile(path.join(publicDir, 'index.html')));

// ── Error handler ──────────────────────────────────────────────
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  let status = err.status || (err.type === 'entity.too.large' ? 413 : 500);
  let message = status < 500 ? err.message : 'Internal server error';
  if (err.name === 'MulterError') {
    status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    message = err.code === 'LIMIT_FILE_SIZE' ? 'Uploaded file exceeds the 512 MB limit' : `Upload error: ${err.message}`;
  }
  if (status >= 500) console.error('[error]', err);
  res.status(status).json({ error: message });
});

const server = app.listen(config.port, config.host, () => {
  const shown = config.panelUrl || `http://localhost:${config.port}`;
  console.log('');
  console.log('  ███████╗██╗  ██╗     ██████╗ ██████╗     ██████╗  █████╗ ███╗   ██╗███████╗██╗');
  console.log('  ╚══███╔╝██║ ██╔╝     ██╔══██╗██╔══██╗    ██╔══██╗██╔══██╗████╗  ██║██╔════╝██║');
  console.log('    ███╔╝ █████╔╝      ██║  ██║██████╔╝    ██████╔╝███████║██╔██╗ ██║█████╗  ██║');
  console.log('   ███╔╝  ██╔═██╗      ██║  ██║██╔══██╗    ██╔═══╝ ██╔══██║██║╚██╗██║██╔══╝  ██║');
  console.log('  ███████╗██║  ██╗     ██████╔╝██████╔╝    ██║     ██║  ██║██║ ╚████║███████╗███████╗');
  console.log('  ╚══════╝╚═╝  ╚═╝     ╚═════╝ ╚═════╝     ╚═╝     ╚═╝  ╚═╝╚═╝  ╚═══╝╚══════╝╚══════╝');
  console.log('');
  console.log(`  ZK-DB PANEL v${config.version} — Database Management Platform`);
  console.log(`  Listening on  ${config.host}:${config.port}`);
  console.log(`  Access URL    ${shown}`);
  console.log(`  Environment   ${config.env}`);
  console.log(`  Storage       ${config.dbPath}`);
  console.log('');
  try { require('./scheduler').start(); } catch (e) { console.error('[scheduler] failed to start:', e); }
});

// Graceful shutdown
function shutdown(signal) {
  console.log(`\n[shutdown] ${signal} received, closing…`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => console.error('[unhandledRejection]', reason));

module.exports = app;
