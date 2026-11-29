'use strict';
// Health check — exits 0 when healthy, 1 otherwise. Used by install.sh, CI and ops.
const port = parseInt(process.env.PORT || '8080', 10);
const url = process.env.PANEL_URL || `http://127.0.0.1:${port}`;

fetch(`${url.replace(/\/$/, '')}/api/health`, { signal: AbortSignal.timeout(5000) })
  .then(async (res) => {
    const body = await res.json().catch(() => ({}));
    if (res.ok && body.status === 'ok') {
      console.log(`OK  ${url}/api/health — db: ${body.db}, uptime: ${body.uptime_seconds}s`);
      process.exit(0);
    }
    console.error(`UNHEALTHY  ${JSON.stringify(body)}`);
    process.exit(1);
  })
  .catch((e) => {
    console.error(`UNREACHABLE  ${url}/api/health — ${e.message}`);
    process.exit(1);
  });
