'use strict';
/* ═══════════════════════════════════════════════════════════
   ZK-DB PANEL — SPA frontend
   ═══════════════════════════════════════════════════════════ */

// ───────────────────────── State ─────────────────────────
const S = {
  token: localStorage.getItem('zkdb_token') || null,
  user: null,
  settings: null,
  dash: null,
  route: '',
  polls: [],
  queryHistory: JSON.parse(localStorage.getItem('zkdb_query_history') || '[]'),
};

// ───────────────────────── Helpers ─────────────────────────
const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

function fmtBytes(bytes) {
  const b = Number(bytes) || 0;
  if (b === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(b) / Math.log(1024)));
  const v = b / Math.pow(1024, i);
  return (v >= 100 ? v.toFixed(0) : v.toFixed(1)) + ' ' + units[i];
}
function fmtUptime(sec) {
  sec = Number(sec) || 0;
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m ${Math.floor(sec % 60)}s`;
}
function fmtDateTime(iso) {
  if (!iso) return '—';
  try { return new Date(iso.includes('T') ? iso : iso.replace(' ', 'T') + 'Z').toLocaleString(); } catch { return esc(iso); }
}
function statCard(label, value, foot) {
  return `<div class="card kpi"><div class="kpi-label">${esc(label)}</div><div class="kpi-value" style="font-size:22px">${esc(value)}</div><div class="kpi-foot">${foot || ''}</div></div>`;
}

function timeAgo(iso) {
  if (!iso) return '—';
  const then = new Date(iso.includes('T') ? iso : iso.replace(' ', 'T') + 'Z').getTime();
  const diff = Date.now() - then;
  if (diff < 0) return 'just now';
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}
function copyText(text) {
  const done = () => toast('info', 'Copied', 'Copied to clipboard');
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(String(text)).then(done).catch(done);
  else {
    const ta = document.createElement('textarea');
    ta.value = String(text); document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch {}
    ta.remove(); done();
  }
}
function clearPolls() { S.polls.forEach((p) => clearInterval(p)); S.polls = []; }

// ───────────────────────── API client ─────────────────────────
async function api(path, opts) {
  opts = opts || {};
  const headers = opts.headers || {};
  if (S.token) headers['Authorization'] = 'Bearer ' + S.token;
  let body = opts.body;
  if (body && !(body instanceof FormData) && typeof body !== 'string') {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const res = await fetch(path, { method: opts.method || (body ? 'POST' : 'GET'), headers, body });
  if (res.status === 401 && !path.includes('/auth/login')) {
    // Session expired
    S.token = null; localStorage.removeItem('zkdb_token');
    showLogin();
    throw new Error('Session expired. Please sign in again.');
  }
  const contentType = res.headers.get('content-type') || '';
  let data = null;
  if (contentType.includes('application/json')) data = await res.json().catch(() => null);
  else data = await res.text();
  if (!res.ok) {
    const msg = (data && data.error) ? data.error : (typeof data === 'string' ? data.slice(0, 200) : `Request failed (${res.status})`);
    const err = new Error(msg);
    err.status = res.status; err.data = data;
    throw err;
  }
  return data;
}

// ───────────────────────── Toasts ─────────────────────────
function toast(type, title, msg) {
  const container = $('#toasts');
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.innerHTML = `<div><b>${esc(title)}</b>${msg ? `<span>${esc(msg)}</span>` : ''}</div>`;
  container.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transform = 'translateX(20px)'; setTimeout(() => el.remove(), 250); }, 5200);
}

// ───────────────────────── Modal ─────────────────────────
function openModal({ title, body, footer, wide }) {
  const root = $('#modal-root');
  $('#modal-title').textContent = title || '';
  $('#modal-body').innerHTML = body || '';
  $('#modal-foot').innerHTML = footer || '';
  $('.modal', root).classList.toggle('modal-lg', !!wide);
  root.hidden = false;
  document.body.style.overflow = 'hidden';
}
function closeModal() {
  $('#modal-root').hidden = true;
  document.body.style.overflow = '';
}
function confirmDialog({ title, message, confirmText, danger, onConfirm }) {
  openModal({
    title: title || 'Confirm',
    body: `<p style="color:var(--text-soft);line-height:1.6">${message}</p>`,
    footer: `<button class="btn btn-ghost" data-modal-close>Cancel</button>
             <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" id="confirm-ok">${esc(confirmText || 'Confirm')}</button>`,
  });
  $('#confirm-ok').addEventListener('click', async () => {
    try { await onConfirm(); closeModal(); } catch (e) { toast('error', 'Failed', e.message); }
  });
}
document.addEventListener('click', (e) => {
  const closeEl = e.target.closest('[data-modal-close]');
  if (closeEl) closeModal();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

// ───────────────────────── Icons ─────────────────────────
const ICONS = {
  dashboard: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  database: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/>',
  plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
  terminal: '<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>',
  backup: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
  users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  key: '<path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/>',
  logs: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><line x1="10" y1="9" x2="8" y2="9"/>',
  activity: '<polyline points="22 12 16 12 14 15 10 9 8 12 2 12"/>',
  monitor: '<rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/>',
  info: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  user: '<path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>',
  trash: '<polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
  restore: '<polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/>',
  refresh: '<polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>',
  eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12z"/><circle cx="12" cy="12" r="3"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  check: '<polyline points="20 6 9 17 4 10"/>',
  x: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  server: '<rect x="2" y="2" width="20" height="8" rx="2"/><rect x="2" y="14" width="20" height="8" rx="2"/><line x1="6" y1="6" x2="6.01" y2="6"/><line x1="6" y1="18" x2="6.01" y2="18"/>',
  cpu: '<rect x="4" y="4" width="16" height="16" rx="2"/><rect x="9" y="9" width="6" height="6"/><line x1="9" y1="1" x2="9" y2="4"/><line x1="15" y1="1" x2="15" y2="4"/><line x1="9" y1="20" x2="9" y2="23"/><line x1="15" y1="20" x2="15" y2="23"/><line x1="20" y1="9" x2="23" y2="9"/><line x1="20" y1="14" x2="23" y2="14"/><line x1="1" y1="9" x2="4" y2="9"/><line x1="1" y1="14" x2="4" y2="14"/>',
  memory: '<path d="M6 19v3M10 19v3M14 19v3M18 19v3"/><rect x="2" y="8" width="20" height="11" rx="2"/><line x1="6" y1="12" x2="6" y2="15"/><line x1="10" y1="12" x2="10" y2="15"/><line x1="14" y1="12" x2="14" y2="15"/><line x1="18" y1="12" x2="18" y2="15"/>',
  disk: '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/>',
  edit: '<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>',
  collection: '<polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 12 12 17 22 12"/><polyline points="2 17 12 22 22 17"/>',
};
const icon = (name, size) => `<svg viewBox="0 0 24 24" width="${size || 18}" height="${size || 18}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name] || ICONS.info}</svg>`;

function engineIconHTML(engine) {
  const map = { mysql: 'My', postgresql: 'Pg', mongodb: 'Mg' };
  return `<div class="db-engine-icon ${esc(engine)}">${map[engine] || 'DB'}</div>`;
}
function statusBadge(status) {
  const s = String(status || 'unknown').toLowerCase();
  const cls = s === 'online' ? 'badge-green' : s === 'offline' ? 'badge-red' : 'badge-gray';
  return `<span class="badge ${cls}">${esc(s)}</span>`;
}

// ───────────────────────── Sidebar ─────────────────────────
const NAV = [
  { section: 'Overview' },
  { route: '#/dashboard', label: 'Dashboard', icon: 'dashboard' },
  { section: 'Databases' },
  { route: '#/databases', label: 'All Databases', icon: 'database', badge: 'dbCount' },
  { route: '#/create', label: 'Create Database', icon: 'plus' },
  { route: '#/mysql', label: 'MySQL', icon: 'server', dot: 'mysql' },
  { route: '#/postgresql', label: 'PostgreSQL', icon: 'server', dot: 'postgresql' },
  { route: '#/mongodb', label: 'MongoDB', icon: 'server', dot: 'mongodb' },
  { route: '#/console', label: 'Query Console', icon: 'terminal' },
  { route: '#/backups', label: 'Backups', icon: 'backup' },
  { route: '#/restore', label: 'Restore', icon: 'restore', minRole: 'admin' },
  { section: 'Management' },
  { route: '#/users', label: 'Users & Roles', icon: 'users', minRole: 'manager' },
  { route: '#/apikeys', label: 'API Keys', icon: 'key' },
  { route: '#/logs', label: 'Activity Logs', icon: 'logs', minRole: 'manager' },
  { section: 'System' },
  { route: '#/monitoring', label: 'Monitoring', icon: 'monitor' },
  { route: '#/system', label: 'System Info', icon: 'info' },
  { route: '#/settings', label: 'Settings', icon: 'settings', minRole: 'admin' },
  { route: '#/admin', label: 'Admin Panel', icon: 'shield', minRole: 'admin' },
];

function canAccess(item) {
  if (!item.minRole) return true;
  if (!S.user) return false;
  const rank = { viewer: 1, manager: 2, admin: 3 };
  return (rank[S.user.role] || 0) >= (rank[item.minRole] || 0);
}

function renderSidebar() {
  const badges = S.dash ? { dbCount: S.dash.totals.databases } : {};
  const html = `
    <div class="brand">
      <div class="brand-badge">${icon('database', 22)}</div>
      <div>
        <div class="brand-name">ZK-DB <span>PANEL</span></div>
        <div class="brand-sub">Database Platform</div>
      </div>
    </div>
    <nav class="nav" id="side-nav">
      ${NAV.filter(canAccess).map((item) => {
        if (item.section) return `<div class="nav-section">${esc(item.section)}</div>`;
        const badge = item.badge && badges[item.badge] !== undefined ? `<span class="nav-badge">${badges[item.badge]}</span>` : '';
        const dot = item.dot ? `<span class="engine-dot ${esc(item.dot)}"></span>` : '';
        return `<a class="nav-item" href="${item.route}" data-nav="${item.route}">${icon(item.icon, 18)}<span>${esc(item.label)}</span>${badge}${dot}</a>`;
      }).join('')}
    </nav>
    <div class="sidebar-foot">
      <div class="side-storage">
        <div class="side-storage-row"><span>Managed storage</span><b id="side-storage-val">${S.dash ? fmtBytes(S.dash.totals.storage_bytes) : '—'}</b></div>
        <div class="meter"><div class="meter-fill" style="width:${S.dash ? Math.min(100, Math.round((S.dash.totals.storage_bytes / (5 * 1024 * 1024 * 1024)) * 100)) : 0}%"></div></div>
      </div>
      <button class="logout-btn" id="logout-btn">${icon('logout', 17)} Sign out</button>
    </div>`;
  $('#sidebar').innerHTML = html;
  $('#logout-btn').addEventListener('click', logout);
  highlightNav();
}

function highlightNav() {
  const hash = location.hash || '#/dashboard';
  $$('#side-nav .nav-item').forEach((a) => {
    const r = a.getAttribute('data-nav');
    const active = r === hash || (r !== '#/databases' && hash.startsWith(r + '/')) || (r === '#/databases' && hash.startsWith('#/databases'));
    a.classList.toggle('active', active);
  });
}

// ───────────────────────── Router ─────────────────────────
const ROUTES = [
  { match: /^#\/dashboard$/, title: 'Dashboard', subtitle: 'Overview of your database estate', render: () => pageDashboard() },
  { match: /^#\/databases$/, title: 'Databases', subtitle: 'All managed databases across engines', render: () => pageDatabases(null) },
  { match: /^#\/databases\/(\d+)$/, title: 'Database', subtitle: 'Details, tables, backups and settings', render: (m) => pageDatabaseDetails(parseInt(m[1], 10)) },
  { match: /^#\/create$/, title: 'Create Database', subtitle: 'Provision a new database on any engine', render: () => pageCreateDatabase() },
  { match: /^#\/mysql$/, title: 'MySQL', subtitle: 'MySQL & MariaDB management', render: () => pageEngine('mysql') },
  { match: /^#\/postgresql$/, title: 'PostgreSQL', subtitle: 'PostgreSQL management', render: () => pageEngine('postgresql') },
  { match: /^#\/mongodb$/, title: 'MongoDB', subtitle: 'MongoDB document database management', render: () => pageEngine('mongodb') },
  { match: /^#\/console$/, title: 'Query Console', subtitle: 'Run SQL and MongoDB commands safely', render: () => pageConsole() },
  { match: /^#\/backups$/, title: 'Backups', subtitle: 'Automated & manual backups and restore', render: () => pageBackups() },
  { match: /^#\/restore$/, title: 'Restore', subtitle: 'Restore backups and uploaded dumps', render: () => pageRestore(), minRole: 'admin' },
  { match: /^#\/users$/, title: 'Users & Roles', subtitle: 'Panel access control and RBAC', render: () => pageUsers(), minRole: 'manager' },
  { match: /^#\/apikeys$/, title: 'API Keys', subtitle: 'Programmatic access tokens', render: () => pageApiKeys() },
  { match: /^#\/logs$/, title: 'Activity Logs', subtitle: 'Complete audit trail of every action', render: () => pageLogs(), minRole: 'manager' },
  { match: /^#\/monitoring$/, title: 'Monitoring', subtitle: 'Live CPU, RAM, disk and engine health', render: () => pageMonitoring() },
  { match: /^#\/system$/, title: 'System Info', subtitle: 'Platform, runtime and inventory details', render: () => pageSystemInfo() },
  { match: /^#\/settings$/, title: 'Settings', subtitle: 'Panel configuration and engine instances', render: () => pageSettings(), minRole: 'admin' },
  { match: /^#\/profile$/, title: 'My Profile', subtitle: 'Your account and security', render: () => pageProfile() },
  { match: /^#\/admin$/, title: 'Admin Panel', subtitle: 'System control, security toggles and engine health', render: () => pageAdmin(), minRole: 'admin' },
];

function route() {
  clearPolls();
  closeModal();
  const hash = location.hash || '#/dashboard';
  const match = ROUTES.find((r) => r.match.test(hash));
  if (!match) { renderNotFound(); return; }
  if (match.minRole && S.user) {
    const rank = { viewer: 1, manager: 2, admin: 3 };
    if ((rank[S.user.role] || 0) < (rank[match.minRole] || 0)) {
      $('#view').innerHTML = `<div class="empty">${icon('shield', 44)}<h3>Access denied</h3><p>Your role does not have permission to view this page.</p></div>`;
      return;
    }
  }
  S.route = hash;
  $('#page-title').textContent = match.title;
  $('#page-subtitle').textContent = match.subtitle;
  highlightNav();
  window.scrollTo(0, 0);
  $('#view').scrollTop = 0;
  try {
    match.render(hash.match(match.match));
  } catch (e) {
    console.error(e);
    $('#view').innerHTML = `<div class="error-box">Page failed to render: ${esc(e.message)}</div>`;
  }
}
window.addEventListener('hashchange', route);

function renderNotFound() {
  $('#view').innerHTML = `<div class="empty">${icon('info', 44)}<h3>Page not found</h3><p>The route <code>${esc(location.hash)}</code> does not exist.</p><a class="btn btn-primary mt" href="#/dashboard">Go to Dashboard</a></div>`;
}

// ───────────────────────── Auth ─────────────────────────
function setUserChip() {
  if (!S.user) return;
  $('#chip-name').textContent = S.user.name;
  $('#chip-role').textContent = S.user.role;
  const av = $('#chip-avatar');
  av.textContent = (S.user.name || '?').trim().charAt(0).toUpperCase();
  av.style.background = S.user.avatar_color || '#6366f1';
}

async function logout() {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
  S.token = null; S.user = null;
  localStorage.removeItem('zkdb_token');
  showLogin();
}

async function fetchPublicSettings(force) {
  if (S.pub && !force) return S.pub;
  try { S.pub = await api('/api/settings/public'); } catch { S.pub = S.pub || {}; }
  return S.pub;
}

function showAuthScreen(which) {
  $('#login-screen').hidden = which !== 'login';
  $('#register-screen').hidden = which !== 'register';
  $('#app').style.visibility = 'hidden';
}
function showLogin() { showAuthScreen('login'); }
function hideLogin() {
  $('#login-screen').hidden = true;
  $('#register-screen').hidden = true;
  $('#app').style.visibility = 'visible';
}
async function showRegister() {
  showAuthScreen('register');
  const pub = await fetchPublicSettings(true);
  const enabled = String(pub.registration_enabled) === 'true' || pub.registration_enabled === true;
  $('#register-fields').disabled = !enabled;
  $('#register-submit').disabled = !enabled;
  $('#register-disabled').hidden = enabled;
  if (enabled) $('#register-name').focus();
}

async function bootstrap() {
  if (!S.token) { showLogin(); return; }
  try {
    const me = await api('/api/auth/me');
    S.user = me.user;
    try { const pub = await fetchPublicSettings(); if (pub && pub.theme_accent) applyAccent(pub.theme_accent); } catch {}
    hideLogin();
    setUserChip();
    // Load dashboard cache for sidebar
    try { S.dash = await api('/api/dashboard'); } catch { S.dash = null; }
    renderSidebar();
    route();
    startHealthPoll();
  } catch (e) {
    showLogin();
  }
}

function startHealthPoll() {
  const check = async () => {
    try {
      const res = await fetch('/api/health');
      const data = await res.json();
      const pill = $('#health-pill');
      const ok = data.status === 'ok';
      pill.classList.toggle('bad', !ok);
      $('#health-text').textContent = ok ? 'Healthy' : 'Degraded';
    } catch {
      $('#health-pill').classList.add('bad');
      $('#health-text').textContent = 'Unreachable';
    }
  };
  check();
  setInterval(check, 30000);
}

$('#menu-toggle').addEventListener('click', () => {
  $('#sidebar').classList.toggle('open');
  $('#sidebar-overlay').classList.toggle('show', $('#sidebar').classList.contains('open'));
});
$('#sidebar-overlay').addEventListener('click', () => {
  $('#sidebar').classList.remove('open');
  $('#sidebar-overlay').classList.remove('show');
});
$('#refresh-page').addEventListener('click', () => route());
$('#user-chip').addEventListener('click', () => { location.hash = '#/profile'; });
// Close mobile sidebar on navigation
window.addEventListener('hashchange', () => { $('#sidebar').classList.remove('open'); $('#sidebar-overlay').classList.remove('show'); });

$('#toggle-password').addEventListener('click', () => {
  const input = $('#login-password');
  input.type = input.type === 'password' ? 'text' : 'password';
});

$('#goto-register').addEventListener('click', () => showRegister());
$('#goto-login').addEventListener('click', () => showLogin());
$('#register-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('#register-name').value.trim();
  const email = $('#register-email').value.trim();
  const password = $('#register-password').value;
  const confirm = $('#register-confirm').value;
  const errBox = $('#register-error');
  const btn = $('#register-submit');
  errBox.hidden = true;
  if (password !== confirm) { errBox.textContent = 'Passwords do not match'; errBox.hidden = false; return; }
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span> Creating account…';
  try {
    const res = await api('/api/auth/register', { method: 'POST', body: { name, email, password } });
    S.token = res.token;
    localStorage.setItem('zkdb_token', res.token);
    S.user = res.user;
    hideLogin();
    setUserChip();
    try { S.dash = await api('/api/dashboard'); } catch { S.dash = null; }
    renderSidebar();
    location.hash = '#/dashboard';
    route();
    startHealthPoll();
    toast('success', 'Account created', `Welcome, ${res.user.name}! You are on the viewer role.`);
  } catch (err) {
    errBox.textContent = err.message || 'Registration failed';
    errBox.hidden = false;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Create account';
  }
});

$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('#login-email').value.trim();
  const password = $('#login-password').value;
  const errBox = $('#login-error');
  const btn = $('#login-submit');
  errBox.hidden = true;
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span> Signing in…';
  try {
    const res = await api('/api/auth/login', { method: 'POST', body: { email, password } });
    S.token = res.token;
    localStorage.setItem('zkdb_token', res.token);
    S.user = res.user;
    hideLogin();
    setUserChip();
    try { S.dash = await api('/api/dashboard'); } catch { S.dash = null; }
    renderSidebar();
    location.hash = '#/dashboard';
    route();
    startHealthPoll();
    toast('success', 'Welcome back', `Signed in as ${res.user.email}`);
  } catch (err) {
    errBox.textContent = err.message || 'Login failed';
    errBox.hidden = false;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Sign in';
  }
});

// Shared: engine badge + labels
const ENGINE_LABEL = { mysql: 'MySQL', postgresql: 'PostgreSQL', mongodb: 'MongoDB' };
const ENGINE_DESC = {
  mysql: 'MySQL & MariaDB relational databases',
  postgresql: 'PostgreSQL advanced relational databases',
  mongodb: 'MongoDB document-oriented NoSQL databases',
};

bootstrap();

// ───────────────────────── Downloads ─────────────────────────
async function apiDownload(path, filename) {
  const res = await fetch(path, { headers: { Authorization: 'Bearer ' + S.token } });
  if (!res.ok) {
    let msg = `Download failed (${res.status})`;
    try { const j = await res.json(); if (j.error) msg = j.error; } catch {}
    throw new Error(msg);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename || 'export.sql';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function watchBackup(backupId) {
  const timer = setInterval(async () => {
    try {
      const { backup } = await api(`/api/backups/${backupId}`);
      if (backup.status !== 'running') {
        clearInterval(timer);
        if (backup.status === 'completed') toast('success', 'Backup complete', `${backup.db_name} → ${backup.filename}`);
        else toast('error', 'Backup failed', backup.error || 'Unknown error');
        if (S.route === '#/backups' || S.route.startsWith('#/databases')) route();
      }
    } catch { clearInterval(timer); }
  }, 2500);
  S.polls.push(timer);
}

async function triggerBackup(databaseId) {
  const res = await api('/api/backups', { method: 'POST', body: { database_id: databaseId } });
  toast('info', 'Backup started', 'The backup is running in the background.');
  watchBackup(res.backup_id);
}

// ───────────────────────── Dashboard ─────────────────────────
function drawDonut(canvas, segments) {
  const ctx = canvas.getContext('2d');
  const size = canvas.width = canvas.offsetWidth * 2;
  const sizeY = canvas.height = canvas.offsetHeight * 2;
  ctx.scale(2, 2);
  const w = canvas.offsetWidth, h = canvas.offsetHeight;
  ctx.clearRect(0, 0, w, h);
  const total = segments.reduce((a, s) => a + s.value, 0) || 1;
  const cx = w / 2, cy = h / 2, r = Math.min(w, h) / 2 - 6, inner = r * 0.62;
  let start = -Math.PI / 2;
  for (const seg of segments) {
    const angle = (seg.value / total) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, r, start, start + angle);
    ctx.closePath();
    ctx.fillStyle = seg.color;
    ctx.fill();
    start += angle;
  }
  ctx.beginPath();
  ctx.arc(cx, cy, inner, 0, Math.PI * 2);
  ctx.fillStyle = '#121826';
  ctx.fill();
  ctx.fillStyle = '#e6eaf2';
  ctx.font = '700 17px Inter, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(String(total), cx, cy - 4);
  ctx.font = '600 8px Inter, sans-serif';
  ctx.fillStyle = '#8893ab';
  ctx.fillText('DATABASES', cx, cy + 12);
}

async function pageDashboard() {
  $('#view').innerHTML = `<div class="loading-block"><div class="spinner"></div>Loading dashboard…</div>`;
  const d = await api('/api/dashboard');
  S.dash = d;
  const t = d.totals;
  const engineMap = {};
  for (const e of d.by_engine) engineMap[e.engine] = e;
  const storageByEngine = d.by_engine.map((e) => `<div class="legend-item"><span class="legend-dot" style="background:${e.engine === 'mysql' ? '#22d3ee' : e.engine === 'postgresql' ? '#60a5fa' : '#34d399'}"></span>${ENGINE_LABEL[e.engine]} — <b>${fmtBytes(e.bytes)}</b> · ${e.c} db</div>`).join('') || '<div class="muted">No databases yet</div>';

  // 14-day backup bars
  const days = [];
  for (let i = 13; i >= 0; i--) { const dt = new Date(); dt.setDate(dt.getDate() - i); days.push(dt.toISOString().slice(0, 10)); }
  const seriesMap = {};
  for (const s of d.backup_series) seriesMap[s.day] = s.c;
  const maxBar = Math.max(1, ...days.map((day) => seriesMap[day] || 0));

  $('#view').innerHTML = `
    <div class="grid kpi-grid">
      <div class="card kpi"><div class="kpi-top"><div><div class="kpi-label">Databases</div><div class="kpi-value">${t.databases}</div></div><div class="kpi-icon violet">${icon('database', 20)}</div></div><div class="kpi-foot"><b>${t.online}</b> online · <b>${t.databases - t.online}</b> other</div></div>
      <div class="card kpi"><div class="kpi-top"><div><div class="kpi-label">Managed Storage</div><div class="kpi-value">${fmtBytes(t.storage_bytes)}</div></div><div class="kpi-icon cyan">${icon('disk', 20)}</div></div><div class="kpi-foot">across ${t.databases} database(s)</div></div>
      <div class="card kpi"><div class="kpi-top"><div><div class="kpi-label">Backups</div><div class="kpi-value">${t.backups_completed}</div></div><div class="kpi-icon green">${icon('backup', 20)}</div></div><div class="kpi-foot"><b>${t.backups_failed}</b> failed · stored <b>${fmtBytes(t.backup_bytes)}</b>${t.last_backup_at ? ` · last ${timeAgo(t.last_backup_at)}` : ''}</div></div>
      <div class="card kpi"><div class="kpi-top"><div><div class="kpi-label">Activity (24h)</div><div class="kpi-value">${t.activity_24h}</div></div><div class="kpi-icon amber">${icon('activity', 20)}</div></div><div class="kpi-foot"><b>${t.users}</b> active panel user(s)</div></div>
    </div>

    <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(340px,1fr));">
      <div class="card">
        <div class="card-head"><span class="card-title">Storage by Engine</span><a class="btn btn-sm btn-ghost" href="#/databases">View all →</a></div>
        <div class="donut-wrap">
          <canvas id="engine-donut" style="width:150px;height:150px;flex-shrink:0"></canvas>
          <div class="legend">${storageByEngine}</div>
        </div>
      </div>
      <div class="card">
        <div class="card-head"><span class="card-title">Backups — last 14 days</span><a class="btn btn-sm btn-primary" href="#/backups">${icon('backup', 13)} Backups</a></div>
        <div class="bar-chart" id="backup-bars">${days.map((day) => `<div class="bar" data-h="${Math.round(((seriesMap[day] || 0) / maxBar) * 100)}" title="${day}: ${seriesMap[day] || 0} backup(s)"></div>`).join('')}</div>
        <div class="bar-labels">${days.map((day) => `<span>${day.slice(8)}/${day.slice(5, 7)}</span>`).join('')}</div>
      </div>
    </div>

    <div class="grid mt" style="grid-template-columns:repeat(auto-fit,minmax(340px,1fr));">
      <div class="card">
        <div class="card-head"><span class="card-title">Recent Databases</span><a class="btn btn-sm btn-primary" href="#/create">${icon('plus', 13)} New Database</a></div>
        <div class="table-wrap"><table class="table"><thead><tr><th>Name</th><th>Engine</th><th>Size</th><th>Status</th></tr></thead><tbody>
          ${d.recent_databases.map((dbx) => `<tr>
            <td><a href="#/databases/${dbx.id}" style="color:#a5b0ff;text-decoration:none;font-weight:600">${esc(dbx.display_name)}</a></td>
            <td><span class="badge badge-violet">${esc(ENGINE_LABEL[dbx.engine])}</span></td>
            <td>${fmtBytes(dbx.size_bytes)}</td>
            <td>${statusBadge(dbx.status)}</td>
          </tr>`).join('') || '<tr><td colspan="4" class="muted">No databases yet — <a href="#/create" style="color:#a5b0ff">create your first one</a></td></tr>'}
        </tbody></table></div>
      </div>
      <div class="card">
        <div class="card-head"><span class="card-title">Recent Activity</span><a class="btn btn-sm btn-ghost" href="#/logs">All logs →</a></div>
        <div style="display:flex;flex-direction:column;gap:2px;max-height:280px;overflow-y:auto">
          ${d.recent_activity.map((l) => `<div style="display:flex;gap:10px;align-items:baseline;padding:7px 6px;border-bottom:1px solid var(--border);font-size:12px">
            <span class="${l.status === 'failed' ? 'role-admin' : 'muted'}" style="font-family:var(--mono);font-size:10.5px;min-width:52px">${timeAgo(l.created_at)}</span>
            <span style="color:var(--text-soft)"><b style="font-family:var(--mono);font-size:11px">${esc(l.action)}</b>${l.details ? ` — ${esc(l.details)}` : ''}</span>
          </div>`).join('') || '<div class="muted" style="padding:20px">No activity recorded yet.</div>'}
        </div>
      </div>
    </div>

    <div class="card mt">
      <div class="card-head"><span class="card-title">Engine Instances</span><a class="btn btn-sm btn-ghost" href="#/settings">Manage →</a></div>
      <div class="grid" id="dash-instances" style="grid-template-columns:repeat(auto-fill,minmax(260px,1fr))">
        ${d.instances.map((i) => `<div class="kv" style="display:flex;flex-direction:column;gap:6px">
          <div style="display:flex;justify-content:space-between;align-items:center"><b style="font-size:13px">${esc(i.name)}</b><span class="badge ${i.last_test_ok === null ? 'badge-gray' : i.last_test_ok ? 'badge-green' : 'badge-red'}">${i.last_test_ok === null ? 'untested' : i.last_test_ok ? 'reachable' : 'unreachable'}</span></div>
          <div class="muted mono" style="font-size:11px">${esc(i.engine)} · ${esc(i.host)}:${i.port}</div>
          <div class="muted" style="font-size:10.5px">${i.last_test_at ? 'Last tested ' + timeAgo(i.last_test_at) : 'Never tested'}</div>
        </div>`).join('') || '<div class="muted">No instances configured.</div>'}
      </div>
    </div>`;

  // Draw donut after mount
  const canvas = $('#engine-donut');
  const colors = { mysql: '#22d3ee', postgresql: '#60a5fa', mongodb: '#34d399' };
  drawDonut(canvas, d.by_engine.map((e) => ({ label: e.engine, value: e.c, color: colors[e.engine] || '#818cf8' })));
  // Bars
  $$('#backup-bars .bar').forEach((bar) => { const h = Number(bar.dataset.h) || 0; bar.style.height = Math.max(3, h) + '%'; });
}

// ───────────────────────── Databases list ─────────────────────────
function databaseCardHTML(dbx) {
  return `
  <div class="card db-card">
    <div class="db-card-head">
      ${engineIconHTML(dbx.engine)}
      <div style="min-width:0">
        <div class="db-card-name">${esc(dbx.display_name)}</div>
        <div class="db-card-host">${esc(dbx.host)}:${dbx.port} · ${esc(dbx.db_name)}</div>
      </div>
      <div style="margin-left:auto">${statusBadge(dbx.status)}</div>
    </div>
    <div class="db-meta">
      <span>Size <b>${fmtBytes(dbx.size_bytes)}</b></span>
      <span>${dbx.engine === 'mongodb' ? 'Collections' : 'Tables'} <b>${dbx.table_count}</b></span>
      <span>Created <b>${timeAgo(dbx.created_at)}</b></span>
      ${dbx.backup_schedule ? '<span class="badge badge-blue" title="Scheduled backups active">cron</span>' : ''}
    </div>
    <div class="db-actions">
      <a class="btn btn-sm btn-primary" href="#/databases/${dbx.id}">${icon('eye', 13)} Open</a>
      <a class="btn btn-sm" href="#/console?db=${dbx.id}">${icon('terminal', 13)} Console</a>
      <button class="btn btn-sm btn-ghost" data-backup-db="${dbx.id}">${icon('backup', 13)} Backup</button>
      <button class="btn btn-sm btn-ghost" data-export-db="${dbx.id}" title="Export logical dump">${icon('download', 13)}</button>
    </div>
  </div>`;
}

function wireDatabaseCardActions(root) {
  $$('[data-backup-db]', root).forEach((btn) => btn.addEventListener('click', async () => {
    btn.disabled = true;
    try { await triggerBackup(parseInt(btn.dataset.backupDb, 10)); } catch (e) { toast('error', 'Backup failed', e.message); }
    btn.disabled = false;
  }));
  $$('[data-export-db]', root).forEach((btn) => btn.addEventListener('click', async () => {
    const id = parseInt(btn.dataset.exportDb, 10);
    btn.disabled = true;
    try { await apiDownload(`/api/databases/${id}/export`, `export-${id}.dump`); toast('success', 'Export ready', 'Dump downloaded'); }
    catch (e) { toast('error', 'Export failed', e.message); }
    btn.disabled = false;
  }));
}

async function pageDatabases(engineFilter) {
  $('#view').innerHTML = `<div class="loading-block"><div class="spinner"></div>Loading databases…</div>`;
  const engine = engineFilter || null;
  const data = await api('/api/databases' + (engine ? `?engine=${engine}` : ''));
  const states = {
    all: data.databases.length,
    mysql: data.databases.filter((d) => d.engine === 'mysql').length,
    postgresql: data.databases.filter((d) => d.engine === 'postgresql').length,
    mongodb: data.databases.filter((d) => d.engine === 'mongodb').length,
  };
  $('#view').innerHTML = `
    <div class="filter-bar">
      <div class="pill-tabs" id="engine-pills">
        ${[['all', 'All'], ['mysql', 'MySQL'], ['postgresql', 'PostgreSQL'], ['mongodb', 'MongoDB']].map(([k, label]) => `<button class="pill ${(!engine && k === 'all') || engine === k ? 'active' : ''}" data-engine="${k}">${label}${k !== 'all' ? ` <span class="muted">${states[k] || 0}</span>` : ` <span class="muted">${states.all}</span>`}</button>`).join('')}
      </div>
      <input class="search-input" id="db-search" placeholder="Search databases, hosts…" value="" />
      <div class="spacer"></div>
      <a class="btn btn-primary" href="#/create">${icon('plus', 15)} Create Database</a>
    </div>
    <div class="grid" id="db-grid" style="grid-template-columns:repeat(auto-fill,minmax(300px,1fr))"></div>
    <div class="empty hidden" id="db-empty">${icon('database', 44)}<h3>No databases found</h3><p>Create a database to get started, or adjust your filter.</p></div>`;

  const grid = $('#db-grid');
  const renderCards = (list) => {
    grid.innerHTML = list.map(databaseCardHTML).join('');
    $('#db-empty').classList.toggle('hidden', list.length > 0);
    wireDatabaseCardActions(grid);
  };
  renderCards(data.databases);

  $$('#engine-pills .pill').forEach((pill) => pill.addEventListener('click', () => {
    const target = pill.dataset.engine;
    location.hash = target === 'all' ? '#/databases' : `#/${target}`;
  }));
  $('#db-search').addEventListener('input', (e) => {
    const q = e.target.value.toLowerCase().trim();
    const filtered = data.databases.filter((d) => !q || [d.display_name, d.db_name, d.host, d.engine].some((v) => String(v || '').toLowerCase().includes(q)));
    renderCards(filtered);
  });
}

// ───────────────────────── Engine pages ─────────────────────────
async function pageEngine(engine) {
  $('#view').innerHTML = `<div class="loading-block"><div class="spinner"></div>Loading ${esc(engine)}…</div>`;
  const [instRes, dbRes] = await Promise.all([
    api('/api/instances').catch(() => ({ instances: [] })),
    api(`/api/databases?engine=${engine}`),
  ]);
  const instances = instRes.instances.filter((i) => i.engine === engine);
  const mark = { mysql: 'MySQL', postgresql: 'PostgreSQL', mongodb: 'MongoDB' }[engine];
  $('#view').innerHTML = `
    <div class="engine-hero ${esc(engine)}">
      <div>
        <h2>${esc(ENGINE_LABEL[engine])}</h2>
        <p>${esc(ENGINE_DESC[engine])}. Manage databases, ${engine === 'mongodb' ? 'collections and documents' : 'tables and rows'}, credentials, backups and live server statistics.</p>
        <div class="mt" style="display:flex;gap:8px;position:relative">
          <a class="btn btn-primary btn-sm" href="#/create">${icon('plus', 13)} New ${esc(ENGINE_LABEL[engine])} Database</a>
          <a class="btn btn-sm" href="#/console">${icon('terminal', 13)} Open Console</a>
        </div>
      </div>
      <div class="engine-mark">${mark}</div>
    </div>

    <div class="card mb">
      <div class="card-head"><span class="card-title">Connected Instances</span><a class="btn btn-sm btn-ghost" href="#/settings">Manage instances →</a></div>
      <div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(260px,1fr))" id="engine-instances">
        ${instances.map((i) => `
          <div class="kv" data-instance="${i.id}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
              <b style="font-size:13px">${esc(i.name)}</b>
              <span class="badge ${i.last_test_ok === null ? 'badge-gray' : i.last_test_ok ? 'badge-green' : 'badge-red'}" data-test-badge>${i.last_test_ok === null ? 'untested' : i.last_test_ok ? 'online' : 'offline'}</span>
            </div>
            <div class="muted mono" style="font-size:11px;margin:4px 0">${esc(i.host)}:${i.port} · user <b>${esc(i.admin_user || '—')}</b></div>
            <div style="display:flex;gap:6px;margin-top:6px">
              <button class="btn btn-sm btn-ghost" data-test-instance="${i.id}">${icon('refresh', 12)} Test</button>
            </div>
          </div>`).join('') || '<div class="muted">No instance configured for this engine yet. Add one in Settings → Engine Instances (or rerun install.sh).</div>'}
      </div>
    </div>

    <div class="card-head" style="margin-bottom:12px"><span class="card-title">${esc(ENGINE_LABEL[engine])} Databases (${dbRes.databases.length})</span></div>
    <div class="grid" id="db-grid" style="grid-template-columns:repeat(auto-fill,minmax(300px,1fr))">${dbRes.databases.map(databaseCardHTML).join('')}</div>
    <div class="empty hidden" id="db-empty">${icon('database', 44)}<h3>No ${esc(ENGINE_LABEL[engine])} databases yet</h3><p>Create your first ${esc(ENGINE_LABEL[engine])} database.</p></div>`;
  if (!dbRes.databases.length) $('#db-empty').classList.remove('hidden');
  wireDatabaseCardActions($('#view'));

  $$('[data-test-instance]').forEach((btn) => btn.addEventListener('click', async () => {
    const id = btn.dataset.testInstance;
    btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Testing…';
    const badge = btn.closest('[data-instance]').querySelector('[data-test-badge]');
    try {
      const res = await api(`/api/instances/${id}/test`, { method: 'POST' });
      badge.className = 'badge badge-green'; badge.textContent = 'online';
      toast('success', 'Instance reachable', res.version ? `Version ${res.version}` : `Latency ${res.latency_ms}ms`);
    } catch (e) {
      badge.className = 'badge badge-red'; badge.textContent = 'offline';
      toast('error', 'Instance unreachable', e.message);
    } finally {
      btn.disabled = false; btn.innerHTML = `${icon('refresh', 12)} Test`;
    }
  }));
}

// ───────────────────────── Create Database ─────────────────────────
async function pageCreateDatabase() {
  $('#view').innerHTML = `<div class="loading-block"><div class="spinner"></div>Loading instances…</div>`;
  const instRes = await api('/api/instances');
  const instances = instRes.instances;
  const grouped = {};
  for (const i of instances) (grouped[i.engine] = grouped[i.engine] || []).push(i);

  $('#view').innerHTML = `
  <div class="grid" style="grid-template-columns:minmax(0,1.6fr) minmax(280px,1fr);align-items:start" id="create-grid">
    <form class="card" id="create-form">
      <div class="card-head"><span class="card-title-lg">Provision a new database</span></div>

      <div class="field">
        <label for="f-instance">Target instance</label>
        <select id="f-instance" required>
          <option value="">Select an engine instance…</option>
          ${Object.keys(grouped).map((eng) => `<optgroup label="${esc(ENGINE_LABEL[eng])}">${grouped[eng].map((i) => `<option value="${i.id}" data-engine="${eng}">${esc(i.name)} — ${esc(i.host)}:${i.port}</option>`).join('')}</optgroup>`).join('')}
        </select>
        <span class="hint">No instances? Add one under <a href="#/settings" style="color:#a5b0ff">Settings → Engine Instances</a>.</span>
      </div>

      <div class="form-row">
        <div class="field">
          <label for="f-dbname">Database name</label>
          <input id="f-dbname" required placeholder="e.g. shop_prod" autocomplete="off" pattern="[A-Za-z0-9_][A-Za-z0-9_\-]*" title="Letters, digits, underscore, hyphen" />
        </div>
        <div class="field">
          <label for="f-display">Display name <span style="text-transform:none;color:var(--faint)">(optional)</span></label>
          <input id="f-display" placeholder="e.g. Shop – Production" autocomplete="off" />
        </div>
      </div>

      <div class="form-row" id="mysql-only" hidden>
        <div class="field">
          <label for="f-charset">Character set</label>
          <select id="f-charset"><option value="utf8mb4" selected>utf8mb4</option><option value="utf8mb3">utf8mb3</option><option value="latin1">latin1</option><option value="ascii">ascii</option></select>
        </div>
        <div class="field">
          <label for="f-collate">Collation</label>
          <select id="f-collate"><option value="utf8mb4_unicode_ci" selected>utf8mb4_unicode_ci</option><option value="utf8mb4_general_ci">utf8mb4_general_ci</option><option value="utf8mb4_0900_ai_ci">utf8mb4_0900_ai_ci</option><option value="utf8mb4_bin">utf8mb4_bin</option></select>
        </div>
      </div>

      <div class="field" style="background:var(--card-2);border:1px solid var(--border);border-radius:10px;padding:12px;margin-top:4px">
        <label class="check-row" style="font-size:13px"><input type="checkbox" id="f-create-user" checked /> <b>Create a dedicated user with a generated password</b></label>
        <div class="hint" style="margin-top:6px">Recommended. Least-privilege credentials scoped to this database only, stored AES-256-GCM encrypted.</div>
        <div class="field" id="f-username-wrap" style="margin:12px 0 0">
          <label for="f-username">Dedicated username</label>
          <input id="f-username" placeholder="auto-derived from database name" autocomplete="off" />
        </div>
      </div>

      <div class="form-row">
        <div class="field">
          <label for="f-schedule-preset">Scheduled backups</label>
          <select id="f-schedule-preset">
            <option value="">Disabled</option>
            <option value="0 2 * * *">Daily at 02:00</option>
            <option value="0 */6 * * *">Every 6 hours</option>
            <option value="0 2 * * 0">Weekly (Sun 02:00)</option>
            <option value="custom">Custom cron…</option>
          </select>
        </div>
        <div class="field" id="f-cron-wrap" hidden>
          <label for="f-cron">Cron expression</label>
          <input id="f-cron" placeholder="0 2 * * *" autocomplete="off" class="mono" />
        </div>
        <div class="field">
          <label for="f-retention">Backup retention</label>
          <input id="f-retention" type="number" min="1" max="365" value="7" />
        </div>
      </div>

      <div class="field">
        <label for="f-notes">Notes</label>
        <textarea id="f-notes" placeholder="What is this database for?" rows="2"></textarea>
      </div>

      <button type="submit" class="btn btn-primary btn-lg btn-block" id="create-submit">${icon('database', 17)} Create Database</button>
    </form>

    <div class="card" style="position:sticky;top:20px">
      <span class="card-title">What happens next</span>
      <ol style="margin:14px 0 0 18px;display:flex;flex-direction:column;gap:12px;color:var(--text-soft);font-size:12.5px;line-height:1.6">
        <li><b>Physical creation.</b> The panel connects to the selected instance with admin credentials and runs <code>CREATE DATABASE</code>.</li>
        <li><b>Least-privilege user.</b> A dedicated user is created with full rights on <i>this database only</i> and a strong random password.</li>
        <li><b>Encrypted storage.</b> Credentials are stored in the panel's SQLite vault, encrypted with AES-256-GCM.</li>
        <li><b>Registration.</b> The database appears across the panel — console, backups, monitoring, import/export.</li>
        <li><b>One-time reveal.</b> Generated credentials are shown once. Save them, or re-reveal later from the database's Connection tab.</li>
      </ol>
      <div class="divider"></div>
      <div class="muted" style="font-size:11.5px;line-height:1.7"><b style="color:var(--text-soft)">Engine notes</b><br/>MySQL: utf8mb4 charset recommended.<br/>PostgreSQL: created with UTF8 encoding from template0.<br/>MongoDB: databases materialize on first write; a scoped readWrite user is minted.</div>
    </div>
  </div>`;

  const engineSelect = $('#f-instance');
  const updateEngineUI = () => {
    const opt = engineSelect.selectedOptions[0];
    const engine = opt ? opt.dataset.engine : null;
    $('#mysql-only').hidden = engine !== 'mysql';
  };
  engineSelect.addEventListener('change', updateEngineUI);
  updateEngineUI();

  const createUserBox = $('#f-create-user');
  createUserBox.addEventListener('change', () => { $('#f-username-wrap').style.display = createUserBox.checked ? '' : 'none'; });

  $('#f-schedule-preset').addEventListener('change', (e) => {
    $('#f-cron-wrap').hidden = e.target.value !== 'custom';
  });

  const slug = (v) => String(v).toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^[0-9_]+/, '').slice(0, 24);
  $('#f-dbname').addEventListener('input', (e) => {
    if (!$('#f-username').dataset.touched) $('#f-username').value = slug(e.target.value);
  });
  $('#f-username').addEventListener('input', (e) => { e.target.dataset.touched = '1'; });

  if (window.innerWidth < 1024) $('#create-grid').style.gridTemplateColumns = '1fr';

  $('#create-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#create-submit');
    const dbName = $('#f-dbname').value.trim();
    const instanceId = parseInt(engineSelect.value, 10);
    if (!instanceId) { toast('error', 'Missing instance', 'Select a target instance.'); return; }
    const preset = $('#f-schedule-preset').value;
    const schedule = preset === 'custom' ? $('#f-cron').value.trim() : preset;
    btn.disabled = true;
    btn.innerHTML = '<span class="spinner"></span> Provisioning…';
    try {
      const res = await api('/api/databases/create', {
        method: 'POST',
        body: {
          instance_id: instanceId, db_name: dbName,
          display_name: $('#f-display').value.trim() || undefined,
          charset: $('#f-charset').value, collate: $('#f-collate').value,
          create_user: createUserBox.checked, username: $('#f-username').value.trim() || undefined,
          notes: $('#f-notes').value.trim(), backup_schedule: schedule,
          backup_retention: parseInt($('#f-retention').value, 10) || 7,
        },
      });
      toast('success', 'Database created', `"${dbName}" is ready`);
      // One-time credentials reveal
      if (res.credentials) {
        const cs = res.database.engine === 'mongodb'
          ? `mongodb://${encodeURIComponent(res.credentials.username)}:${encodeURIComponent(res.credentials.password)}@${res.database.host}:${res.database.port}/${res.database.db_name}?authSource=admin`
          : `${res.database.engine === 'mysql' ? 'mysql' : 'postgresql'}://${encodeURIComponent(res.credentials.username)}:${encodeURIComponent(res.credentials.password)}@${res.database.host}:${res.database.port}/${res.database.db_name}`;
        openModal({
          title: 'Save your credentials — shown once',
          body: `
            <p class="muted" style="margin-bottom:12px;line-height:1.6">A dedicated user was created for <b>${esc(dbName)}</b>. Store these credentials somewhere safe — they will not be shown again (but you can reveal them later from the Connection tab).</p>
            <div class="field"><label>Username</label><div class="conn-string"><span style="flex:1">${esc(res.credentials.username)}</span><button class="icon-btn" data-copy="${esc(res.credentials.username)}">${icon('copy', 15)}</button></div></div>
            <div class="field"><label>Password</label><div class="conn-string"><span style="flex:1">${esc(res.credentials.password)}</span><button class="icon-btn" data-copy="${esc(res.credentials.password)}">${icon('copy', 15)}</button></div></div>
            <div class="field"><label>Connection string</label><div class="conn-string"><span style="flex:1">${esc(cs)}</span><button class="icon-btn" data-copy="${esc(cs)}">${icon('copy', 15)}</button></div></div>`,
          footer: `<button class="btn btn-primary" data-modal-close>${icon('check', 15)} I've saved them</button>
                   <a class="btn" href="#/databases/${res.database.id}" data-modal-close>Open database →</a>`,
        });
        $$('#modal-body [data-copy]').forEach((b) => b.addEventListener('click', () => copyText(b.dataset.copy)));
      } else {
        location.hash = '#/databases/' + res.database.id;
      }
      api('/api/dashboard').then((d) => { S.dash = d; renderSidebar(); }).catch(() => {});
      $('#create-form').reset();
      updateEngineUI();
      $('#f-cron-wrap').hidden = true;
      $('#f-username-wrap').style.display = '';
    } catch (err) {
      toast('error', 'Creation failed', err.message);
    } finally {
      btn.disabled = false;
      btn.innerHTML = `${icon('database', 17)} Create Database`;
    }
  });
}

// ───────────────────────── Database Details ─────────────────────────
async function pageDatabaseDetails(id) {
  $('#view').innerHTML = `<div class="loading-block"><div class="spinner"></div>Loading database…</div>`;
  let d;
  try { d = await api(`/api/databases/${id}`); }
  catch (e) { $('#view').innerHTML = `<div class="error-box">Failed to load database: ${esc(e.message)}</div>`; return; }
  const row = d.database;
  const live = d.live || {};
  const server = d.server || {};
  const isMongo = row.engine === 'mongodb';

  $('#view').innerHTML = `
    <div class="card mb">
      <div style="display:flex;gap:16px;align-items:center;flex-wrap:wrap">
        ${engineIconHTML(row.engine)}
        <div style="min-width:0;flex:1">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><h2 style="font-size:20px;letter-spacing:-.01em">${esc(row.display_name)}</h2>${statusBadge(row.status)}<span class="badge badge-violet">${esc(ENGINE_LABEL[row.engine])}</span>${row.dedicated_user ? '<span class="badge badge-blue">dedicated user</span>' : ''}</div>
          <div class="muted mono" style="font-size:11.5px;margin-top:5px;word-break:break-all">${esc(row.host)}:${row.port} · <b>${esc(row.db_name)}</b> · user <b>${esc(row.username || 'instance admin')}</b></div>
          ${row.notes ? `<div class="muted" style="font-size:12px;margin-top:6px">${esc(row.notes)}</div>` : ''}
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn btn-sm" id="btn-test">${icon('refresh', 13)} Test</button>
          <button class="btn btn-sm" id="btn-backup">${icon('backup', 13)} Back up now</button>
          <button class="btn btn-sm" id="btn-export">${icon('download', 13)} Export</button>
          <label class="btn btn-sm" style="cursor:pointer">${icon('upload', 13)} Import<input type="file" id="import-input" accept=".sql,.json,.dump,.backup" hidden /></label>
        </div>
      </div>
    </div>

    <div class="tabs" id="detail-tabs">
      <button class="tab-btn active" data-tab="overview">Overview</button>
      <button class="tab-btn" data-tab="tables">${isMongo ? 'Collections' : 'Tables'}</button>
      <button class="tab-btn" data-tab="backups">Backups</button>
      <button class="tab-btn" data-tab="connection">Connection</button>
      <button class="tab-btn" data-tab="danger">Danger Zone</button>
    </div>
    <div id="detail-panel"></div>`;

  const panel = $('#detail-panel');

  const renderOverview = () => {
    const statCard = (label, value, foot) => `<div class="card kpi"><div class="kpi-label">${esc(label)}</div><div class="kpi-value" style="font-size:22px">${esc(value)}</div><div class="kpi-foot">${foot || ''}</div></div>`;
    const size = live.error ? '—' : fmtBytes(live.size_bytes ?? row.size_bytes);
    const tables = live.error ? row.table_count : (live.tables ?? row.table_count);
    const uptime = server && !server.error ? fmtUptime(server.uptime_seconds) : '—';
    const conns = server && !server.error ? `${server.connections ?? '—'} / ${server.max_connections ?? '—'}` : '—';
    panel.innerHTML = `
      <div class="grid kpi-grid">
        ${statCard('Storage used', size, live.error ? `<span class="role-admin">${esc(live.error)}</span>` : 'live from engine')}
        ${statCard(isMongo ? 'Collections' : 'Tables', String(tables), live.est_rows !== undefined ? `~${Number(live.est_rows).toLocaleString()} ${isMongo ? 'documents' : 'rows'}` : '')}
        ${statCard('Engine version', (live.version || server.version || '—'), '')}
        ${statCard('Server uptime', uptime, `connections ${conns}`)}
      </div>
      <div class="card">
        <div class="card-head"><span class="card-title">Recent backups</span><a class="btn btn-sm btn-ghost" href="#/backups">All backups →</a></div>
        <div class="table-wrap"><table class="table"><thead><tr><th>File</th><th>Type</th><th>Size</th><th>Status</th><th>When</th></tr></thead><tbody>
          ${d.backups.slice(0, 6).map((b) => `<tr><td class="mono truncate" style="max-width:220px">${esc(b.filename)}</td><td>${esc(b.type)}</td><td>${fmtBytes(b.size_bytes)}</td><td>${b.status === 'completed' ? '<span class="badge badge-green">completed</span>' : b.status === 'failed' ? '<span class="badge badge-red" title="' + esc(b.error || '') + '">failed</span>' : '<span class="badge badge-amber">running</span>'}</td><td class="muted">${timeAgo(b.created_at)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No backups yet for this database.</td></tr>'}
        </tbody></table></div>
      </div>`;
  };

  const renderTables = async () => {
    panel.innerHTML = `<div class="loading-block"><div class="spinner"></div>Inspecting ${isMongo ? 'collections' : 'tables'}…</div>`;
    try {
      const res = await api(`/api/databases/${id}/tables`);
      panel.innerHTML = `
        <div class="card">
          <div class="card-head">
            <span class="card-title">${isMongo ? 'Collections' : 'Tables'} (${res.tables.length})</span>
            ${isMongo ? `<button class="btn btn-sm btn-primary" id="btn-new-collection">${icon('plus', 13)} New collection</button>` : ''}
          </div>
          <div class="table-wrap"><table class="table"><thead><tr><th>Name</th><th>${isMongo ? 'Est. documents' : 'Est. rows'}</th>${isMongo ? '' : '<th>Size</th>'}<th></th></tr></thead><tbody>
            ${res.tables.map((t) => `<tr><td class="mono"><b>${esc(t.name)}</b></td><td>${Number(t.row_estimate || 0).toLocaleString()}</td>${isMongo ? '' : `<td>${fmtBytes(t.size_bytes)}</td>`}<td style="text-align:right">
              <button class="btn btn-sm" data-browse="${esc(t.name)}">${icon('eye', 12)} Browse</button>
              ${isMongo ? `<button class="btn btn-sm btn-ghost" data-drop-collection="${esc(t.name)}" title="Drop collection">${icon('trash', 12)}</button>` : ''}
            </td></tr>`).join('') || `<tr><td colspan="4" class="muted">${isMongo ? 'No collections yet.' : 'No tables found.'}</td></tr>`}
          </tbody></table></div>
        </div>`;
      $$('[data-browse]', panel).forEach((btn) => btn.addEventListener('click', () => isMongo ? openDocumentsModal(id, btn.dataset.browse) : openTableModal(id, btn.dataset.browse)));
      $$('[data-drop-collection]', panel).forEach((btn) => btn.addEventListener('click', () => {
        const name = btn.dataset.dropCollection;
        confirmDialog({
          title: 'Drop collection', danger: true, confirmText: 'Drop collection',
          message: `Permanently drop collection <code>${esc(name)}</code> and all its documents? This cannot be undone.`,
          onConfirm: async () => { await api(`/api/databases/${id}/collections/${encodeURIComponent(name)}`, { method: 'DELETE' }); toast('success', 'Collection dropped', name); renderTables(); },
        });
      }));
      const nc = $('#btn-new-collection');
      if (nc) nc.addEventListener('click', () => {
        openModal({
          title: 'Create collection',
          body: `<div class="field"><label for="new-coll">Collection name</label><input id="new-coll" placeholder="e.g. orders" autocomplete="off" /></div>`,
          footer: `<button class="btn btn-ghost" data-modal-close>Cancel</button><button class="btn btn-primary" id="create-coll-ok">Create</button>`,
        });
        $('#create-coll-ok').addEventListener('click', async () => {
          const name = $('#new-coll').value.trim();
          if (!name) return;
          try { await api(`/api/databases/${id}/collections`, { method: 'POST', body: { name } }); closeModal(); toast('success', 'Collection created', name); renderTables(); }
          catch (e) { toast('error', 'Failed', e.message); }
        });
      });
    } catch (e) {
      panel.innerHTML = `<div class="error-box">${esc(e.message)}</div>`;
    }
  };

  const renderBackups = () => {
    panel.innerHTML = `
      <div class="card mb">
        <div class="card-head"><span class="card-title">Automated backups</span></div>
        <form id="schedule-form" style="display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap">
          <div class="field" style="margin:0;min-width:220px;flex:1"><label for="sched-cron">Cron schedule</label><input id="sched-cron" class="mono" value="${esc(row.backup_schedule || '')}" placeholder="e.g. 0 2 * * *  (daily 02:00)" /></div>
          <div class="field" style="margin:0;width:150px"><label for="sched-retention">Retention (count)</label><input id="sched-retention" type="number" min="1" max="365" value="${esc(String(row.backup_retention || 7))}" /></div>
          <button type="submit" class="btn btn-primary">${icon('check', 14)} Save schedule</button>
          ${row.backup_schedule ? '<button type="button" class="btn btn-ghost" id="sched-clear">Disable</button>' : ''}
        </form>
        <div class="hint" style="margin-top:8px;font-size:11px;color:var(--faint)">Examples: <code>0 2 * * *</code> daily 02:00 · <code>0 */6 * * *</code> every 6h · <code>0 3 * * 0</code> weekly Sunday · blank disables. Older backups beyond retention are pruned automatically.</div>
      </div>
      <div class="card">
        <div class="card-head"><span class="card-title">Backup history (${d.backups.length})</span><button class="btn btn-sm btn-primary" id="btn-backup-2">${icon('backup', 13)} Back up now</button></div>
        <div class="table-wrap"><table class="table"><thead><tr><th>File</th><th>Type</th><th>Size</th><th>Status</th><th>Created</th><th></th></tr></thead><tbody id="detail-backup-rows">${backupRowsHTML(d.backups, row)}</tbody></table></div>
      </div>`;
    $('#schedule-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api(`/api/databases/${id}`, { method: 'PUT', body: { backup_schedule: $('#sched-cron').value.trim(), backup_retention: parseInt($('#sched-retention').value, 10) || 7 } });
        toast('success', 'Schedule saved', 'Backup schedule updated');
        route();
      } catch (err) { toast('error', 'Invalid schedule', err.message); }
    });
    const clear = $('#sched-clear');
    if (clear) clear.addEventListener('click', async () => {
      try { await api(`/api/databases/${id}`, { method: 'PUT', body: { backup_schedule: '' } }); toast('success', 'Disabled', 'Scheduled backups disabled'); route(); } catch (err) { toast('error', 'Failed', err.message); }
    });
    $('#btn-backup-2').addEventListener('click', () => triggerBackup(id));
    wireBackupRowActions(panel, route);
  };

  const renderConnection = () => {
    panel.innerHTML = `
      <div class="card">
        <div class="card-head"><span class="card-title">Connection details</span></div>
        <div class="kv-grid mb">
          <dl class="kv"><dt>Host</dt><dd>${esc(row.host)}</dd></dl>
          <dl class="kv"><dt>Port</dt><dd>${row.port}</dd></dl>
          <dl class="kv"><dt>Database</dt><dd>${esc(row.db_name)}</dd></dl>
          <dl class="kv"><dt>Username</dt><dd>${esc(row.username || 'instance admin')}</dd></dl>
          <dl class="kv"><dt>SSL/TLS</dt><dd>${row.ssl ? 'enabled' : 'disabled'}</dd></dl>
          <dl class="kv"><dt>Engine</dt><dd>${esc(ENGINE_LABEL[row.engine])}</dd></dl>
        </div>
        <p class="muted" style="font-size:12px;line-height:1.6;margin-bottom:12px">Credentials are stored encrypted with AES-256-GCM and never leave the panel except over this authenticated session. Revealing them is recorded in the audit log.</p>
        <button class="btn btn-primary" id="btn-reveal">${icon('eye', 15)} Reveal credentials & connection string</button>
        <div id="revealed" class="mt"></div>
      </div>
      ${(() => {
        const cs = (S.pub && S.pub.codespaces_name) || '';
        const extHost = cs ? `${cs}-${row.port}.app.github.dev` : null;
        if (!extHost) return `
        <div class="card mt">
          <div class="card-head"><span class="card-title">Connect from outside this machine</span></div>
          <p class="muted" style="font-size:12.5px;line-height:1.7">Point external apps (or other machines on the network) at <code>${esc(row.host)}:${row.port}</code> with the credentials above, provided they can reach this host. In GitHub Codespaces, set the port <b>${row.port}</b> visibility to <b>Public</b> in the PORTS tab, then connect to <code>&lt;codespaces-name&gt;-${row.port}.app.github.dev</code> on port <b>443</b> with TLS.</p>
        </div>`;
        return `
        <div class="card mt">
          <div class="card-head"><span class="card-title">Connect from outside the Codespace</span></div>
          <p class="muted" style="font-size:12.5px;line-height:1.7;margin-bottom:10px">Codespaces forwards ports to <code>app.github.dev</code>. Set port <b>${row.port}</b> visibility to <b>Public</b> in the PORTS tab of VS Code, then connect with TLS on port 443:</p>
          <div class="conn-string"><span style="flex:1">${esc(extHost)}:443 (TLS)</span><button class="icon-btn" data-copy="${esc(extHost)}">${icon('copy', 14)}</button></div>
          <div class="hint" style="margin-top:10px;font-size:11px;color:var(--faint)">Inside this Codespace, apps use <code>127.0.0.1:${row.port}</code> — no TLS needed. From your laptop or external services, use the forwarded host with TLS (the reveal button below shows engine-specific external connection strings).</div>
        </div>`;
      })()}`;
    $$('#detail-panel [data-copy]').forEach((b) => b.addEventListener('click', () => copyText(b.dataset.copy)));
    $('#btn-reveal').addEventListener('click', async () => {
      const btn = $('#btn-reveal');
      btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Decrypting…';
      try {
        const c = await api(`/api/databases/${id}/connection`);
        $('#revealed').innerHTML = `
          <div class="field"><label>Password</label><div class="conn-string"><span style="flex:1">${esc(c.password)}</span><button class="icon-btn" data-copy="${esc(c.password)}">${icon('copy', 14)}</button></div></div>
          <div class="field"><label>Connection string</label><div class="conn-string"><span style="flex:1">${esc(c.connection_string)}</span><button class="icon-btn" data-copy="${esc(c.connection_string)}">${icon('copy', 14)}</button></div></div>
          ${c.external_connection_string ? `<div class="field"><label>External connection string (via Codespaces port forward, TLS)</label><div class="conn-string"><span style="flex:1">${esc(c.external_connection_string)}</span><button class="icon-btn" data-copy="${esc(c.external_connection_string)}">${icon('copy', 14)}</button></div></div>` : ''}`;
        $$('#revealed [data-copy]').forEach((b) => b.addEventListener('click', () => copyText(b.dataset.copy)));
        btn.innerHTML = `${icon('check', 15)} Revealed`;
        toast('info', 'Audit logged', 'Credential reveal recorded in activity logs');
      } catch (e) { toast('error', 'Failed', e.message); btn.disabled = false; btn.innerHTML = `${icon('eye', 15)} Reveal credentials & connection string`; }
    });
  };

  const renderDanger = () => {
    panel.innerHTML = `
      <div class="danger-zone">
        <h4>Drop this database</h4>
        <p style="color:var(--text-soft);font-size:13px;line-height:1.6;margin-bottom:12px">This permanently destroys <code>${esc(row.db_name)}</code> on <code>${esc(row.host)}:${row.port}</code>, all of its data, and its stored backup records. This cannot be undone.</p>
        <div class="field" style="max-width:380px"><label for="confirm-drop">Type <b>${esc(row.db_name)}</b> to confirm</label><input id="confirm-drop" autocomplete="off" class="mono" placeholder="${esc(row.db_name)}" /></div>
        <button class="btn btn-danger" id="btn-drop-db">${icon('trash', 15)} Permanently drop database</button>
      </div>`;
    $('#btn-drop-db').addEventListener('click', () => {
      const typed = $('#confirm-drop').value.trim();
      if (typed !== row.db_name) { toast('error', 'Mismatch', 'Type the database name exactly to confirm.'); return; }
      confirmDialog({
        title: 'Final confirmation', danger: true, confirmText: 'Drop forever',
        message: `Dropping <code>${esc(row.db_name)}</code> erases ALL data in it. Type-confirmed: <b>${esc(typed)}</b>. Continue?`,
        onConfirm: async () => {
          const res = await api(`/api/databases/${id}`, { method: 'DELETE', body: { confirm: typed } });
          if (res.warnings && res.warnings.length) toast('info', 'Dropped with warnings', res.warnings.join('; '));
          else toast('success', 'Database dropped', row.db_name);
          location.hash = '#/databases';
        },
      });
    });
  };

  const tabRenderers = { overview: renderOverview, tables: renderTables, backups: renderBackups, connection: renderConnection, danger: renderDanger };
  $$('#detail-tabs .tab-btn').forEach((btn) => btn.addEventListener('click', () => {
    $$('#detail-tabs .tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
    tabRenderers[btn.dataset.tab]();
  }));
  renderOverview();

  // Header actions
  $('#btn-test').addEventListener('click', async (e) => {
    const btn = e.currentTarget; btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Testing…';
    try { const r = await api(`/api/databases/${id}/test`, { method: 'POST' }); toast('success', 'Connection OK', `${r.latency_ms}ms · ${r.version || ''}`); }
    catch (err) { toast('error', 'Connection failed', err.message); }
    finally { btn.disabled = false; btn.innerHTML = `${icon('refresh', 13)} Test`; route(); }
  });
  $('#btn-backup').addEventListener('click', () => triggerBackup(id));
  $('#btn-export').addEventListener('click', async (e) => {
    const btn = e.currentTarget; btn.disabled = true;
    try { await apiDownload(`/api/databases/${id}/export`, `${row.db_name}-export.${isMongo ? 'json' : 'sql'}`); toast('success', 'Export complete', 'Dump downloaded'); }
    catch (err) { toast('error', 'Export failed', err.message); }
    finally { btn.disabled = false; }
  });
  $('#import-input').addEventListener('change', async (e) => {
    const file = e.target.files[0]; if (!file) return;
    confirmDialog({
      title: 'Import file', confirmText: 'Import now',
      message: `Apply <code>${esc(file.name)}</code> (${fmtBytes(file.size)}) to <code>${esc(row.db_name)}</code>? Existing data may be overwritten depending on the dump contents.`,
      onConfirm: async () => {
        const fd = new FormData(); fd.append('file', file);
        toast('info', 'Importing…', file.name);
        await api(`/api/databases/${id}/import`, { method: 'POST', body: fd });
        toast('success', 'Import complete', file.name);
        route();
      },
    });
    e.target.value = '';
  });
}

// ───────────────────────── Backup rows (shared) ─────────────────────────
function backupBadge(status, error) {
  if (status === 'completed') return '<span class="badge badge-green">completed</span>';
  if (status === 'failed') return `<span class="badge badge-red" title="${esc(error || '')}">failed</span>`;
  return '<span class="badge badge-amber">running</span>';
}
function backupRowsHTML(backups, dbRow) {
  return backups.map((b) => `<tr data-backup-id="${b.id}">
    <td class="mono truncate" style="max-width:200px" title="${esc(b.filename)}">${esc(b.filename)}</td>
    <td>${esc(b.type)}${b.encrypted ? ' · <span class="badge badge-violet">enc</span>' : ''}</td>
    <td>${fmtBytes(b.size_bytes)}</td>
    <td>${backupBadge(b.status, b.error)}</td>
    <td class="muted">${timeAgo(b.created_at)}</td>
    <td style="text-align:right;white-space:nowrap">
      <button class="icon-btn btn-icon-only" data-download-backup="${b.id}" title="Download">${icon('download', 14)}</button>
      <button class="icon-btn btn-icon-only" data-restore-backup="${b.id}" data-db-name="${esc(dbRow ? dbRow.db_name : b.db_name)}" title="Restore into database">${icon('restore', 14)}</button>
      <button class="icon-btn btn-icon-only" data-delete-backup="${b.id}" title="Delete">${icon('trash', 14)}</button>
    </td>
  </tr>`).join('') || '<tr><td colspan="6" class="muted">No backups yet.</td></tr>';
}
function wireBackupRowActions(root, onChange) {
  $$('[data-download-backup]', root).forEach((btn) => btn.addEventListener('click', async () => {
    try { await apiDownload(`/api/backups/${btn.dataset.downloadBackup}/download`, 'backup-' + btn.dataset.downloadBackup + '.dump'); }
    catch (e) { toast('error', 'Download failed', e.message); }
  }));
  $$('[data-restore-backup]', root).forEach((btn) => btn.addEventListener('click', () => {
    const dbName = btn.dataset.dbName;
    openModal({
      title: 'Restore backup',
      body: `<p style="line-height:1.6;color:var(--text-soft)">This overwrites data in <code>${esc(dbName)}</code> with the backup contents. Type the database name to confirm.</p>
             <div class="field mt"><label for="restore-confirm">Confirm database name</label><input id="restore-confirm" class="mono" autocomplete="off" placeholder="${esc(dbName)}" /></div>`,
      footer: `<button class="btn btn-ghost" data-modal-close>Cancel</button><button class="btn btn-danger" id="restore-ok">${icon('restore', 14)} Restore</button>`,
    });
    $('#restore-ok').addEventListener('click', async () => {
      const typed = $('#restore-confirm').value.trim();
      if (typed !== dbName) { toast('error', 'Mismatch', 'Type the database name exactly.'); return; }
      const btn2 = $('#restore-ok'); btn2.disabled = true; btn2.innerHTML = '<span class="spinner"></span> Restoring…';
      try {
        await api(`/api/backups/${btn.dataset.restoreBackup}/restore`, { method: 'POST', body: { confirm: typed } });
        toast('success', 'Restore complete', dbName);
        closeModal();
        if (onChange) onChange();
      } catch (e) { toast('error', 'Restore failed', e.message); btn2.disabled = false; btn2.innerHTML = `${icon('restore', 14)} Restore`; }
    });
  }));
  $$('[data-delete-backup]', root).forEach((btn) => btn.addEventListener('click', () => {
    confirmDialog({
      title: 'Delete backup', danger: true, confirmText: 'Delete',
      message: 'Delete this backup file and its record permanently?',
      onConfirm: async () => { await api(`/api/backups/${btn.dataset.deleteBackup}`, { method: 'DELETE' }); toast('success', 'Deleted', 'Backup removed'); if (onChange) onChange(); },
    });
  }));
}

// ───────────────────────── Table browser modal (SQL engines) ─────────────────────────
async function openTableModal(dbId, table, page) {
  page = page || 1;
  openModal({
    title: `Table: ${table}`, wide: true,
    body: `<div class="loading-block"><div class="spinner"></div>Loading rows…</div>`,
    footer: `<button class="btn" data-modal-close>Close</button>`,
  });
  try {
    const [desc, rows] = await Promise.all([
      api(`/api/databases/${dbId}/tables/${encodeURIComponent(table)}/describe`),
      api(`/api/databases/${dbId}/tables/${encodeURIComponent(table)}/rows?page=${page}&limit=25`),
    ]);
    const pageCount = Math.max(1, Math.ceil(rows.total / rows.limit));
    $('#modal-body').innerHTML = `
      <div class="tabs" style="margin-bottom:12px"><button class="tab-btn active" data-mtab="rows">Rows <span class="muted">(${rows.total.toLocaleString()})</span></button><button class="tab-btn" data-mtab="schema">Columns <span class="muted">(${desc.columns.length})</span></button><button class="tab-btn" data-mtab="indexes">Indexes <span class="muted">(${(desc.indexes||[]).length})</span></button></div>
      <div id="mtab-rows">
        <div class="table-wrap" style="max-height:46vh;overflow:auto"><table class="table"><thead><tr>${rows.columns.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>
          ${rows.rows.map((r) => `<tr>${rows.columns.map((c) => `<td class="mono" style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(r[c] === null ? 'NULL' : typeof r[c] === 'object' ? JSON.stringify(r[c]) : r[c])}">${r[c] === null ? '<span class="muted">NULL</span>' : esc(typeof r[c] === 'object' ? JSON.stringify(r[c]) : r[c])}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${rows.columns.length}" class="muted">Empty table</td></tr>`}
        </tbody></table></div>
        <div class="pagination">Page ${rows.page} of ${pageCount}
          <button id="tbl-prev" ${page <= 1 ? 'disabled' : ''}>‹</button>
          <button id="tbl-next" ${page >= pageCount ? 'disabled' : ''}>›</button>
        </div>
      </div>
      <div id="mtab-schema" hidden>
        <div class="table-wrap" style="max-height:46vh;overflow:auto"><table class="table"><thead><tr><th>Column</th><th>Type</th><th>Nullable</th><th>Key</th><th>Default</th></tr></thead><tbody>
          ${desc.columns.map((c) => `<tr><td class="mono"><b>${esc(c.name)}</b></td><td class="mono muted">${esc(c.type)}</td><td>${c.nullable ? 'YES' : 'NO'}</td><td>${esc(c.key || '')}</td><td class="mono">${esc(c.default === undefined ? '' : c.default)}</td></tr>`).join('')}
        </tbody></table></div>
      </div>
      <div id="mtab-indexes" hidden>
        <div class="table-wrap" style="max-height:46vh;overflow:auto"><table class="table"><thead><tr><th>Name</th><th>Column</th><th>Unique</th></tr></thead><tbody>
          ${(desc.indexes || []).map((i) => `<tr><td class="mono">${esc(i.name || '')}</td><td class="mono">${esc(i.column || (i.key ? JSON.stringify(i.key) : '') || i.definition || '')}</td><td>${i.unique ? 'YES' : i.definition ? '—' : 'NO'}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">No indexes</td></tr>'}
        </tbody></table></div>
      </div>`;
    $$('[data-mtab]', $('#modal-body')).forEach((btn) => btn.addEventListener('click', () => {
      $$('[data-mtab]', $('#modal-body')).forEach((b) => b.classList.toggle('active', b === btn));
      $('#mtab-rows').hidden = btn.dataset.mtab !== 'rows';
      $('#mtab-schema').hidden = btn.dataset.mtab !== 'schema';
      $('#mtab-indexes').hidden = btn.dataset.mtab !== 'indexes';
    }));
    const prev = $('#tbl-prev'), next = $('#tbl-next');
    if (prev) prev.addEventListener('click', () => openTableModal(dbId, table, page - 1));
    if (next) next.addEventListener('click', () => openTableModal(dbId, table, page + 1));
  } catch (e) {
    $('#modal-body').innerHTML = `<div class="error-box">${esc(e.message)}</div>`;
  }
}

// ───────────────────────── Documents browser (MongoDB) ─────────────────────────
async function openDocumentsModal(dbId, collection, page, filterText) {
  page = page || 1;
  filterText = filterText || '{}';
  openModal({
    title: `Collection: ${collection}`, wide: true,
    body: `<div class="loading-block"><div class="spinner"></div>Loading documents…</div>`,
    footer: `<button class="btn" data-modal-close>Close</button>`,
  });
  try {
    const res = await api(`/api/databases/${dbId}/documents?collection=${encodeURIComponent(collection)}&page=${page}&limit=10&filter=${encodeURIComponent(filterText)}`);
    const pageCount = Math.max(1, Math.ceil((res.total || res.documents.length) / res.limit));
    $('#modal-body').innerHTML = `
      <div style="display:flex;gap:8px;margin-bottom:12px;flex-wrap:wrap">
        <input id="doc-filter" class="mono" style="flex:1;min-width:200px;background:var(--bg-soft);border:1px solid var(--border-strong);color:#9ef01a;border-radius:8px;padding:9px 11px;font-size:12px;outline:none" value="${esc(filterText)}" placeholder='{"status":"active"}' />
        <button class="btn btn-sm btn-primary" id="doc-apply-filter">${icon('check', 13)} Filter</button>
        <button class="btn btn-sm" id="doc-insert">${icon('plus', 13)} Insert</button>
      </div>
      <div class="muted" style="font-size:11px;margin-bottom:10px">${(res.total || 0).toLocaleString()} matching document(s) — filter uses MongoDB EJSON</div>
      <div id="doc-list" style="display:flex;flex-direction:column;gap:10px;max-height:48vh;overflow-y:auto">
        ${res.documents.map((doc) => `
          <div style="background:#05070d;border:1px solid var(--border-strong);border-radius:10px;padding:10px 12px">
            <div style="display:flex;justify-content:space-between;gap:8px;align-items:center;margin-bottom:6px">
              <span class="mono" style="font-size:10px;color:#60a5fa">_id: ${esc(JSON.stringify(doc._id))}</span>
              <span style="display:flex;gap:6px">
                <button class="btn btn-sm" data-edit-doc='${esc(JSON.stringify(doc))}'>${icon('edit', 12)} Edit</button>
                <button class="btn btn-sm btn-ghost" data-delete-doc='${esc(JSON.stringify(doc._id))}'>${icon('trash', 12)}</button>
              </span>
            </div>
            <pre class="mono" style="font-size:11px;color:#9ef01a;white-space:pre-wrap;word-break:break-word;margin:0">${esc(JSON.stringify(doc, null, 2))}</pre>
          </div>`).join('') || '<div class="muted" style="padding:24px;text-align:center">No documents match this filter.</div>'}
      </div>
      <div class="pagination">Page ${page} of ${pageCount}
        <button id="doc-prev" ${page <= 1 ? 'disabled' : ''}>‹</button>
        <button id="doc-next" ${page >= pageCount ? 'disabled' : ''}>›</button>
      </div>`;
    $('#doc-apply-filter').addEventListener('click', () => openDocumentsModal(dbId, collection, 1, $('#doc-filter').value.trim() || '{}'));
    $('#doc-filter').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#doc-apply-filter').click(); } });
    $('#doc-prev').addEventListener('click', () => openDocumentsModal(dbId, collection, page - 1, filterText));
    $('#doc-next').addEventListener('click', () => openDocumentsModal(dbId, collection, page + 1, filterText));
    $('#doc-insert').addEventListener('click', () => openDocumentEditor(dbId, collection, null, filterText, page));
    $$('#modal-body [data-edit-doc]').forEach((btn) => btn.addEventListener('click', () => {
      try { openDocumentEditor(dbId, collection, JSON.parse(btn.dataset.editDoc), filterText, page); } catch { toast('error', 'Parse error', 'Could not parse document'); }
    }));
    $$('#modal-body [data-delete-doc]').forEach((btn) => btn.addEventListener('click', () => {
      let id;
      try { id = JSON.parse(btn.dataset.deleteDoc); } catch { id = btn.dataset.deleteDoc; }
      confirmDialog({
        title: 'Delete document', danger: true, confirmText: 'Delete',
        message: 'Permanently delete this document?',
        onConfirm: async () => {
          await api(`/api/databases/${dbId}/documents`, { method: 'DELETE', body: { collection, id } });
          toast('success', 'Document deleted', '');
          openDocumentsModal(dbId, collection, page, filterText);
        },
      });
    }));
  } catch (e) {
    $('#modal-body').innerHTML = `<div class="error-box">${esc(e.message)}</div>`;
  }
}

function openDocumentEditor(dbId, collection, doc, filterText, page) {
  const isNew = !doc;
  const docJson = JSON.stringify(doc || { }, null, 2);
  openModal({
    title: isNew ? `Insert document → ${collection}` : `Edit document → ${collection}`, wide: true,
    body: `<div class="field"><label for="doc-editor">Document (EJSON)</label><textarea id="doc-editor" class="sql-editor" style="color:#9ef01a;min-height:220px" spellcheck="false">${esc(docJson)}</textarea></div>`,
    footer: `<button class="btn btn-ghost" data-modal-close>Cancel</button><button class="btn btn-primary" id="doc-save">${icon('check', 14)} ${isNew ? 'Insert' : 'Replace'}</button>`,
  });
  $('#doc-save').addEventListener('click', async () => {
    const btn = $('#doc-save');
    let parsed;
    try { parsed = JSON.parse($('#doc-editor').value); } catch (e) { toast('error', 'Invalid JSON', e.message); return; }
    btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Saving…';
    try {
      if (isNew) await api(`/api/databases/${dbId}/documents`, { method: 'POST', body: { collection, document: parsed } });
      else await api(`/api/databases/${dbId}/documents`, { method: 'PUT', body: { collection, id: doc._id, document: parsed } });
      toast('success', isNew ? 'Document inserted' : 'Document replaced', '');
      openDocumentsModal(dbId, collection, page || 1, filterText || '{}');
    } catch (e) {
      toast('error', 'Save failed', e.message);
      btn.disabled = false; btn.innerHTML = `${icon('check', 14)} ${isNew ? 'Insert' : 'Replace'}`;
    }
  });
}

// ───────────────────────── Backups page ─────────────────────────
async function pageBackups() {
  $('#view').innerHTML = `<div class="loading-block"><div class="spinner"></div>Loading backups…</div>`;
  const [data, dbs] = await Promise.all([api('/api/backups'), api('/api/databases')]);
  const totals = {};
  for (const t of data.totals) totals[t.status] = t;
  const running = data.backups.filter((b) => b.status === 'running').length;

  $('#view').innerHTML = `
    <div class="grid kpi-grid">
      <div class="card kpi"><div class="kpi-top"><div><div class="kpi-label">Completed</div><div class="kpi-value">${(totals.completed || {}).c || 0}</div></div><div class="kpi-icon green">${icon('backup', 20)}</div></div><div class="kpi-foot">${fmtBytes((totals.completed || {}).bytes || 0)} stored</div></div>
      <div class="card kpi"><div class="kpi-top"><div><div class="kpi-label">Running</div><div class="kpi-value">${running}</div></div><div class="kpi-icon amber">${icon('refresh', 20)}</div></div><div class="kpi-foot">in progress right now</div></div>
      <div class="card kpi"><div class="kpi-top"><div><div class="kpi-label">Failed</div><div class="kpi-value">${(totals.failed || {}).c || 0}</div></div><div class="kpi-icon rose">${icon('x', 20)}</div></div><div class="kpi-foot">need attention</div></div>
      <div class="card kpi"><div class="kpi-top"><div><div class="kpi-label">Total</div><div class="kpi-value">${data.backups.length}</div></div><div class="kpi-icon violet">${icon('logs', 20)}</div></div><div class="kpi-foot">backup records</div></div>
    </div>

    <div class="card">
      <div class="card-head">
        <span class="card-title">All backups</span>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn btn-sm" id="btn-upload-restore">${icon('upload', 13)} Restore from file</button>
          <button class="btn btn-primary" id="btn-new-backup">${icon('plus', 14)} New backup</button>
        </div>
      </div>
      <div class="table-wrap"><table class="table"><thead><tr><th>Database</th><th>Engine</th><th>File</th><th>Type</th><th>Size</th><th>Status</th><th>Created</th><th></th></tr></thead>
        <tbody>${data.backups.map((b) => `<tr>
          <td><b>${esc(b.db_name)}</b></td>
          <td><span class="badge badge-violet">${esc(ENGINE_LABEL[b.engine] || b.engine)}</span></td>
          <td class="mono truncate" style="max-width:180px" title="${esc(b.filename)}">${esc(b.filename)}${b.encrypted ? ' 🔒' : ''}</td>
          <td>${esc(b.type)}</td>
          <td>${fmtBytes(b.size_bytes)}</td>
          <td>${backupBadge(b.status, b.error)}</td>
          <td class="muted">${timeAgo(b.created_at)}</td>
          <td style="text-align:right;white-space:nowrap">
            <button class="icon-btn btn-icon-only" data-download-backup="${b.id}" title="Download">${icon('download', 14)}</button>
            <button class="icon-btn btn-icon-only" data-restore-backup="${b.id}" data-db-name="${esc(b.db_name)}" title="Restore">${icon('restore', 14)}</button>
            <button class="icon-btn btn-icon-only" data-delete-backup="${b.id}" title="Delete">${icon('trash', 14)}</button>
          </td>
        </tr>`).join('') || '<tr><td colspan="8" class="muted">No backups yet — create one with "New backup".</td></tr>'}</tbody>
      </table></div>
    </div>`;

  wireBackupRowActions($('#view'), () => route());

  // Auto-refresh while something is running
  if (running > 0) {
    const t = setInterval(() => { if (S.route === '#/backups') route(); else clearInterval(t); }, 4000);
    S.polls.push(t);
  }

  $('#btn-new-backup').addEventListener('click', () => {
    openModal({
      title: 'New backup',
      body: `<div class="field"><label for="nb-db">Database</label><select id="nb-db">${dbs.databases.map((d) => `<option value="${d.id}">${esc(d.display_name)} — ${esc(ENGINE_LABEL[d.engine])} (${esc(d.db_name)})</option>`).join('')}</select></div>
             ${dbs.databases.length ? '' : '<div class="error-box">No databases available. Create one first.</div>'}`,
      footer: `<button class="btn btn-ghost" data-modal-close>Cancel</button><button class="btn btn-primary" id="nb-start" ${dbs.databases.length ? '' : 'disabled'}>${icon('backup', 14)} Start backup</button>`,
    });
    $('#nb-start').addEventListener('click', async () => {
      try { await triggerBackup(parseInt($('#nb-db').value, 10)); closeModal(); }
      catch (e) { toast('error', 'Failed', e.message); }
    });
  });

  $('#btn-upload-restore').addEventListener('click', () => {
    openModal({
      title: 'Restore from uploaded dump',
      body: `<p class="muted" style="line-height:1.6;margin-bottom:12px">Upload a <code>.sql</code> dump (MySQL/PostgreSQL) or <code>.json</code> EJSON dump (MongoDB). The file is applied to the selected database and stored as a managed backup.</p>
        <div class="field"><label for="up-db">Target database</label><select id="up-db">${dbs.databases.map((d) => `<option value="${d.id}" data-name="${esc(d.db_name)}">${esc(d.display_name)} — ${esc(ENGINE_LABEL[d.engine])} (${esc(d.db_name)})</option>`).join('')}</select></div>
        <div class="field"><label for="up-file">Dump file</label><input type="file" id="up-file" accept=".sql,.json,.dump,.backup" /></div>
        <div class="field"><label for="up-confirm">Type the database name to confirm</label><input id="up-confirm" class="mono" autocomplete="off" /></div>`,
      footer: `<button class="btn btn-ghost" data-modal-close>Cancel</button><button class="btn btn-danger" id="up-restore">${icon('restore', 14)} Restore</button>`,
    });
    $('#up-restore').addEventListener('click', async () => {
      const sel = $('#up-db');
      const dbName = sel.selectedOptions[0] ? sel.selectedOptions[0].dataset.name : '';
      const file = $('#up-file').files[0];
      if (!file) { toast('error', 'No file', 'Choose a dump file.'); return; }
      if ($('#up-confirm').value.trim() !== dbName) { toast('error', 'Mismatch', 'Type the database name exactly.'); return; }
      const btn = $('#up-restore'); btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Restoring…';
      const fd = new FormData();
      fd.append('file', file);
      fd.append('database_id', sel.value);
      fd.append('confirm', dbName);
      try {
        await api('/api/backups/restore-upload', { method: 'POST', body: fd });
        toast('success', 'Restore complete', dbName);
        closeModal(); route();
      } catch (e) { toast('error', 'Restore failed', e.message); btn.disabled = false; btn.innerHTML = `${icon('restore', 14)} Restore`; }
    });
  });
}

// ───────────────────────── Query Console ─────────────────────────
const SQL_QUICK = {
  mysql: [
    ['Show tables', 'SHOW TABLES;'],
    ['Version', 'SELECT VERSION() AS version;'],
    ['Table sizes', "SELECT table_name, table_rows FROM information_schema.tables WHERE table_schema = DATABASE();"],
    ['Process list', 'SHOW PROCESSLIST;'],
  ],
  postgresql: [
    ['List tables', "SELECT table_schema, table_name FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema');"],
    ['Version', 'SELECT version();'],
    ['Database size', 'SELECT pg_size_pretty(pg_database_size(current_database())) AS size;'],
    ['Activity', 'SELECT pid, state, query FROM pg_stat_activity LIMIT 50;'],
  ],
};

async function pageConsole() {
  $('#view').innerHTML = `<div class="loading-block"><div class="spinner"></div>Loading console…</div>`;
  const dbRes = await api('/api/databases');
  const databases = dbRes.databases;
  const urlDb = parseInt(new URLSearchParams(location.hash.split('?')[1] || '').get('db'), 10) || null;
  const groups = {};
  for (const d of databases) (groups[d.engine] = groups[d.engine] || []).push(d);

  $('#view').innerHTML = `
  <div class="console-wrap">
    <div class="card">
      <div class="card-head"><span class="card-title">Target & input</span></div>
      <div class="field">
        <label for="qc-db">Database</label>
        <select id="qc-db">
          ${databases.length === 0 ? '<option value="">No databases available</option>' : Object.keys(groups).map((eng) => `<optgroup label="${esc(ENGINE_LABEL[eng])}">${groups[eng].map((d) => `<option value="${d.id}" data-engine="${eng}" ${urlDb === d.id ? 'selected' : ''}>${esc(d.display_name)} (${esc(d.db_name)})</option>`).join('')}</optgroup>`).join('')}
        </select>
      </div>

      <div id="qc-sql-panel">
        <div class="quick-queries" id="qc-quick"></div>
        <div class="field">
          <label for="qc-sql">SQL</label>
          <textarea id="qc-sql" class="sql-editor" spellcheck="false" placeholder="SELECT * FROM your_table LIMIT 50;"></textarea>
        </div>
        <div class="field" style="max-width:140px"><label for="qc-limit">Row limit</label><input id="qc-limit" type="number" min="1" max="1000" value="500" /></div>
        <button class="btn btn-primary" id="qc-run">${icon('terminal', 15)} Run query</button>
        <div class="hint mt" style="font-size:11px;color:var(--faint)">Ctrl/Cmd + Enter to run. Every query is recorded in the audit log. Viewers are read-only.</div>
      </div>

      <div id="qc-mongo-panel" hidden>
        <div class="field"><label for="qc-mode">Operation</label>
          <select id="qc-mode"><option value="find">find (filter documents)</option><option value="aggregate">aggregate (pipeline)</option><option value="command">command (runCommand)</option></select>
        </div>
        <div class="field" id="qc-coll-wrap"><label for="qc-collection">Collection</label><input id="qc-collection" class="mono" placeholder="e.g. users" autocomplete="off" /></div>
        <div class="field" id="qc-filter-wrap"><label for="qc-filter">Filter (EJSON)</label><textarea id="qc-filter" class="sql-editor" style="min-height:90px" spellcheck="false">{}</textarea></div>
        <div class="field" id="qc-pipeline-wrap" hidden><label for="qc-pipeline">Pipeline (EJSON array)</label><textarea id="qc-pipeline" class="sql-editor" style="min-height:120px" spellcheck="false">[ { "$match": {} }, { "$limit": 20 } ]</textarea></div>
        <div class="field" id="qc-command-wrap" hidden><label for="qc-command">Command (EJSON)</label><textarea id="qc-command" class="sql-editor" style="min-height:90px" spellcheck="false">{ "ping": 1 }</textarea></div>
        <div class="field" style="max-width:140px"><label for="qc-mlimit">Limit</label><input id="qc-mlimit" type="number" min="1" max="1000" value="100" /></div>
        <button class="btn btn-primary" id="qc-run-mongo">${icon('terminal', 15)} Run</button>
      </div>

      <div class="mt" id="qc-history-wrap">
        <div class="card-title" style="margin-bottom:6px">Recent queries</div>
        <div id="qc-history" style="display:flex;flex-direction:column;gap:4px;max-height:180px;overflow-y:auto"></div>
      </div>
    </div>

    <div class="card">
      <div class="card-head"><span class="card-title">Result</span><button class="btn btn-sm btn-ghost" id="qc-copy-result">${icon('copy', 13)} Copy JSON</button></div>
      <div id="qc-meta"></div>
      <div id="qc-result"><div class="empty" style="padding:40px 20px">${icon('terminal', 40)}<h3>No result yet</h3><p>Pick a database and run a query.</p></div></div>
    </div>
  </div>`;

  const dbSelect = $('#qc-db');
  const currentEngine = () => { const o = dbSelect.selectedOptions[0]; return o ? o.dataset.engine : 'mysql'; };
  const currentDbId = () => parseInt(dbSelect.value, 10);

  const syncPanels = () => {
    const eng = currentEngine();
    $('#qc-sql-panel').hidden = eng === 'mongodb';
    $('#qc-mongo-panel').hidden = eng !== 'mongodb';
    // Quick queries for SQL engines
    $('#qc-quick').innerHTML = (SQL_QUICK[eng] || []).map(([label, sql]) => `<button class="qq-btn" data-sql="${esc(sql)}">${esc(label)}</button>`).join('');
    $$('#qc-quick .qq-btn').forEach((b) => b.addEventListener('click', () => { $('#qc-sql').value = b.dataset.sql; }));
  };
  dbSelect.addEventListener('change', syncPanels);
  syncPanels();

  $('#qc-mode').addEventListener('change', (e) => {
    const m = e.target.value;
    $('#qc-filter-wrap').hidden = m !== 'find';
    $('#qc-pipeline-wrap').hidden = m !== 'aggregate';
    $('#qc-command-wrap').hidden = m !== 'command';
    $('#qc-coll-wrap').hidden = m === 'command';
  });

  const renderHistory = () => {
    $('#qc-history').innerHTML = S.queryHistory.map((h, i) => `<button class="qq-btn" style="text-align:left;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%" data-h-index="${i}" title="${esc(h.text)}">${esc(h.text)}</button>`).join('') || '<span class="muted" style="font-size:11px">No history yet</span>';
    $$('#qc-history .qq-btn').forEach((b) => b.addEventListener('click', () => {
      const h = S.queryHistory[parseInt(b.dataset.hIndex, 10)];
      if (!h) return;
      const opt = $$('#qc-db option').find((o) => o.value === String(h.dbId));
      if (opt) { $('#qc-db').value = String(h.dbId); syncPanels(); }
      if (h.engine === 'mongodb') return;
      $('#qc-sql').value = h.text;
    }));
  };
  const pushHistory = (text) => {
    S.queryHistory = [{ text: String(text).slice(0, 300), dbId: currentDbId(), engine: currentEngine(), at: Date.now() }, ...S.queryHistory.filter((x) => x.text !== String(text).slice(0, 300))].slice(0, 15);
    localStorage.setItem('zkdb_query_history', JSON.stringify(S.queryHistory));
    renderHistory();
  };
  renderHistory();

  let lastResult = null;
  $('#qc-copy-result').addEventListener('click', () => lastResult && copyText(JSON.stringify(lastResult, null, 2)));

  const showResult = (data, meta) => {
    lastResult = data;
    $('#qc-meta').innerHTML = meta ? `<div class="result-meta">${meta.map(([k, v]) => `<span>${esc(k)} <b>${esc(v)}</b></span>`).join('')}</div>` : '';
    if (data.kind === 'rows' || Array.isArray(data.rows)) {
      const cols = data.columns || (data.rows[0] ? Object.keys(data.rows[0]) : []);
      const rows = data.rows || [];
      $('#qc-result').innerHTML = rows.length
        ? `<div class="table-wrap" style="max-height:60vh;overflow:auto"><table class="table"><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${cols.map((c) => `<td class="mono" style="max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${r[c] === null ? '<span class="muted">NULL</span>' : esc(typeof r[c] === 'object' ? JSON.stringify(r[c]) : r[c])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
        : '<div class="empty" style="padding:40px"><h3>Query OK — 0 rows</h3></div>';
    } else if (data.kind === 'write') {
      $('#qc-result').innerHTML = `<div class="empty" style="padding:40px"><h3>${data.affectedRows != null ? esc(data.affectedRows) : 0} row(s) affected</h3><p class="muted">${data.insertId ? 'Insert id: ' + esc(data.insertId) : ''}</p></div>`;
    } else if (data.kind === 'command' || data.result) {
      $('#qc-result').innerHTML = `<pre class="sql-editor" style="color:#9ef01a;min-height:120px;max-height:60vh;overflow:auto">${esc(JSON.stringify(data.result ?? data, null, 2))}</pre>`;
    } else if (Array.isArray(data.documents)) {
      $('#qc-result').innerHTML = `<pre class="sql-editor" style="color:#9ef01a;min-height:120px;max-height:60vh;overflow:auto">${esc(JSON.stringify(data.documents, null, 2))}</pre>`;
    } else {
      $('#qc-result').innerHTML = `<pre class="sql-editor" style="color:#9ef01a;min-height:120px">${esc(JSON.stringify(data, null, 2))}</pre>`;
    }
  };
  const showError = (msg) => {
    lastResult = null;
    $('#qc-meta').innerHTML = '';
    $('#qc-result').innerHTML = `<div class="error-box">${esc(msg)}</div>`;
  };

  const runSql = async () => {
    const sql = $('#qc-sql').value.trim();
    if (!sql || !currentDbId()) return;
    const btn = $('#qc-run'); btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Running…';
    try {
      const t0 = performance.now();
      const data = await api('/api/query', { method: 'POST', body: { database_id: currentDbId(), sql, limit: parseInt($('#qc-limit').value, 10) || 500 } });
      const wall = Math.round(performance.now() - t0);
      pushHistory(sql);
      showResult(data, [['engine', data.engine || ''], ['time', (data.executionMs != null ? data.executionMs : wall) + ' ms'], ['rows', data.rowCount != null ? String(data.rowCount) : '—'], ['truncated', data.truncated ? 'yes' : 'no']]);
    } catch (e) { showError(e.message); }
    finally { btn.disabled = false; btn.innerHTML = `${icon('terminal', 15)} Run query`; }
  };
  $('#qc-run').addEventListener('click', runSql);
  $('#qc-sql').addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); runSql(); } });

  $('#qc-run-mongo').addEventListener('click', async () => {
    const btn = $('#qc-run-mongo');
    const mode = $('#qc-mode').value;
    btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Running…';
    try {
      const body = { database_id: currentDbId(), mode, limit: parseInt($('#qc-mlimit').value, 10) || 100 };
      if (mode === 'find') { body.collection = $('#qc-collection').value.trim(); body.filter = $('#qc-filter').value.trim() || '{}'; }
      else if (mode === 'aggregate') { body.collection = $('#qc-collection').value.trim(); body.pipeline = $('#qc-pipeline').value.trim() || '[]'; }
      else { body.command = $('#qc-command').value.trim() || '{}'; }
      const t0 = performance.now();
      const data = await api('/api/query', { method: 'POST', body });
      const wall = Math.round(performance.now() - t0);
      pushHistory(mode === 'command' ? `db.runCommand(${body.command})` : `db.${body.collection}.${mode}(…)`);
      const count = data.rowCount ?? (data.documents ? data.documents.length : undefined);
      showResult(data, [['mode', mode], ['time', wall + ' ms'], ['docs', count != null ? String(count) : '—']]);
    } catch (e) { showError(e.message); }
    finally { btn.disabled = false; btn.innerHTML = `${icon('terminal', 15)} Run`; }
  });
}

// ───────────────────────── Monitoring ─────────────────────────
function drawLineChart(canvas, labels, series) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.offsetWidth, h = canvas.offsetHeight;
  canvas.width = w * dpr; canvas.height = h * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, w, h);
  // Grid
  ctx.strokeStyle = 'rgba(148,163,184,0.09)'; ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i++) {
    const y = 10 + ((h - 26) / 4) * i;
    ctx.beginPath(); ctx.moveTo(34, y); ctx.lineTo(w - 4, y); ctx.stroke();
    ctx.fillStyle = '#5b6680'; ctx.font = '9px JetBrains Mono, monospace'; ctx.textAlign = 'left';
    ctx.fillText(String(100 - i * 25), 2, y + 3);
  }
  const maxV = 100;
  const plotW = w - 40, plotH = h - 26;
  const xFor = (i) => 34 + (labels.length <= 1 ? 0 : (i / (labels.length - 1)) * (plotW - 6));
  const yFor = (v) => 10 + plotH - (Math.min(maxV, Math.max(0, v)) / maxV) * plotH;
  for (const s of series) {
    ctx.beginPath();
    s.data.forEach((v, i) => { const x = xFor(i), y = yFor(v); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
    ctx.strokeStyle = s.color; ctx.lineWidth = 2; ctx.stroke();
    // fill under
    ctx.lineTo(xFor(s.data.length - 1), yFor(0)); ctx.lineTo(xFor(0), yFor(0)); ctx.closePath();
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, s.color + '44'); grad.addColorStop(1, s.color + '00');
    ctx.fillStyle = grad; ctx.fill();
  }
}

async function pageMonitoring() {
  $('#view').innerHTML = `<div class="loading-block"><div class="spinner"></div>Loading monitoring…</div>`;

  const render = async () => {
    const [sys, hist, dblist] = await Promise.all([
      api('/api/monitoring/system'),
      api('/api/monitoring/history?limit=60'),
      api('/api/monitoring/databases').catch(() => ({ databases: [] })),
    ]);
    const snap = hist.snapshots || [];
    const labels = snap.map((s) => s.created_at);
    const cpuSeries = snap.map((s) => s.cpu_percent);
    const memSeries = snap.map((s) => Math.round((s.mem_used_bytes / (s.mem_total_bytes || 1)) * 1000) / 10);

    $('#view').innerHTML = `
      <div class="grid kpi-grid">
        <div class="card kpi"><div class="kpi-top"><div><div class="kpi-label">CPU usage</div><div class="kpi-value" id="m-cpu">${sys.cpu_percent}%</div></div><div class="kpi-icon violet">${icon('cpu', 20)}</div></div><div class="meter mt"><div class="meter-fill ${sys.cpu_percent > 85 ? 'danger' : sys.cpu_percent > 60 ? 'warn' : ''}" id="m-cpu-meter" style="width:${Math.min(100, sys.cpu_percent)}%"></div></div><div class="kpi-foot">${sys.cpu_count} vCPU · load ${sys.load_avg.map((l) => l.toFixed(2)).join(' / ')}</div></div>
        <div class="card kpi"><div class="kpi-top"><div><div class="kpi-label">Memory</div><div class="kpi-value" id="m-mem">${sys.mem_percent}%</div></div><div class="kpi-icon cyan">${icon('memory', 20)}</div></div><div class="meter mt"><div class="meter-fill ${sys.mem_percent > 90 ? 'danger' : sys.mem_percent > 70 ? 'warn' : 'ok'}" id="m-mem-meter" style="width:${sys.mem_percent}%"></div></div><div class="kpi-foot">${fmtBytes(sys.mem_used_bytes)} of ${fmtBytes(sys.mem_total_bytes)}</div></div>
        <div class="card kpi"><div class="kpi-top"><div><div class="kpi-label">Disk ( / )</div><div class="kpi-value">${sys.disk_percent}%</div></div><div class="kpi-icon amber">${icon('disk', 20)}</div></div><div class="meter mt"><div class="meter-fill ${sys.disk_percent > 90 ? 'danger' : sys.disk_percent > 75 ? 'warn' : 'ok'}" style="width:${sys.disk_percent}%"></div></div><div class="kpi-foot">${fmtBytes(sys.disk_used_bytes)} of ${fmtBytes(sys.disk_total_bytes)}</div></div>
        <div class="card kpi"><div class="kpi-top"><div><div class="kpi-label">Panel process</div><div class="kpi-value" style="font-size:19px">${fmtBytes(sys.process.rss_bytes)}</div></div><div class="kpi-icon blue">${icon('monitor', 20)}</div></div><div class="kpi-foot">RSS · heap ${fmtBytes(sys.process.heap_used_bytes)} · up ${fmtUptime(sys.process.uptime_seconds)}</div></div>
      </div>

      <div class="card mb">
        <div class="card-head"><span class="card-title">CPU & memory — recent history (1/min)</span><span class="muted" style="font-size:11px">system uptime ${fmtUptime(sys.uptime_seconds)}</span></div>
        <canvas id="history-chart" class="chart" style="height:170px"></canvas>
        <div style="display:flex;gap:18px;margin-top:8px"><span class="legend-item"><span class="legend-dot" style="background:#818cf8"></span>CPU %</span><span class="legend-item"><span class="legend-dot" style="background:#22d3ee"></span>Memory %</span></div>
      </div>

      <div class="card">
        <div class="card-head"><span class="card-title">Database servers</span><button class="btn btn-sm" id="m-refresh">${icon('refresh', 13)} Refresh</button></div>
        <div class="table-wrap"><table class="table"><thead><tr><th>Database</th><th>Engine</th><th>Size</th><th>Tables</th><th>Version</th><th>Connections</th><th>Status</th><th>Latency</th></tr></thead><tbody>
          ${dblist.databases.map((d) => `<tr>
            <td><a href="#/databases/${d.id}" style="color:#a5b0ff;text-decoration:none;font-weight:600">${esc(d.display_name)}</a><div class="muted mono" style="font-size:10px">${esc(d.db_name)}</div></td>
            <td><span class="badge badge-violet">${esc(ENGINE_LABEL[d.engine])}</span></td>
            <td>${d.size_bytes != null ? fmtBytes(d.size_bytes) : '—'}</td>
            <td>${d.tables != null ? d.tables : '—'}</td>
            <td class="mono" style="font-size:10.5px;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(d.version || '')}">${esc(d.version || '—')}</td>
            <td>${d.server && d.server.connections != null ? `${d.server.connections}${d.server.max_connections ? ' / ' + d.server.max_connections : ''}` : '—'}</td>
            <td>${statusBadge(d.status)}</td>
            <td class="muted">${d.latency_ms != null ? d.latency_ms + ' ms' : '—'}</td>
          </tr>`).join('') || '<tr><td colspan="8" class="muted">No databases registered.</td></tr>'}
        </tbody></table></div>
      </div>`;

    const canvas = $('#history-chart');
    if (canvas && snap.length) drawLineChart(canvas, labels, [
      { color: '#818cf8', data: cpuSeries },
      { color: '#22d3ee', data: memSeries },
    ]);
    else if (canvas) {
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#5b6680'; ctx.font = '12px Inter'; ctx.textAlign = 'center';
      ctx.fillText('Collecting first samples — check back in a minute.', canvas.offsetWidth / 2, 80);
    }
    $('#m-refresh').addEventListener('click', render);
  };
  await render();
  // Light live refresh of the headline numbers only
  const t = setInterval(async () => {
    if (S.route !== '#/monitoring') return;
    try {
      const sys = await api('/api/monitoring/system');
      const cpu = $('#m-cpu'); if (cpu) cpu.textContent = sys.cpu_percent + '%';
      const mem = $('#m-mem'); if (mem) mem.textContent = sys.mem_percent + '%';
      const cpuM = $('#m-cpu-meter'); if (cpuM) cpuM.style.width = Math.min(100, sys.cpu_percent) + '%';
      const memM = $('#m-mem-meter'); if (memM) memM.style.width = sys.mem_percent + '%';
    } catch {}
  }, 3000);
  S.polls.push(t);
}

// ───────────────────────── API Keys ─────────────────────────
async function pageApiKeys() {
  $('#view').innerHTML = `<div class="loading-block"><div class="spinner"></div>Loading API keys…</div>`;
  const isAdmin = S.user && S.user.role === 'admin';
  const data = await api('/api/apikeys' + (isAdmin ? '?all=true' : ''));
  $('#view').innerHTML = `
    <div class="card mb">
      <div class="card-head">
        <div><span class="card-title">Programmatic access</span><div class="card-sub">Authenticate scripts and CI/CD with <code>X-API-Key</code> header. Keys inherit the owner's effective role.</div></div>
        <button class="btn btn-primary" id="btn-new-key">${icon('plus', 14)} Create API key</button>
      </div>
      <div class="table-wrap"><table class="table"><thead><tr><th>Name</th>${isAdmin ? '<th>Owner</th>' : ''}<th>Prefix</th><th>Role</th><th>Last used</th><th>Created</th><th></th></tr></thead><tbody>
        ${data.keys.map((k) => `<tr>
          <td><b>${esc(k.name)}</b></td>
          ${isAdmin ? `<td class="muted">${esc(k.owner_email || '')}</td>` : ''}
          <td class="mono">${esc(k.prefix)}…</td>
          <td class="role-${esc(k.role)}" style="font-weight:700;text-transform:uppercase;font-size:11px">${esc(k.role)}</td>
          <td class="muted">${k.last_used_at ? timeAgo(k.last_used_at) : 'never'}</td>
          <td class="muted">${timeAgo(k.created_at)}</td>
          <td style="text-align:right"><button class="btn btn-sm btn-danger" data-revoke-key="${k.id}" data-key-name="${esc(k.name)}">${icon('trash', 12)} Revoke</button></td>
        </tr>`).join('') || `<tr><td colspan="${isAdmin ? 7 : 6}" class="muted">No API keys yet.</td></tr>`}
      </tbody></table></div>
    </div>
    <div class="card">
      <span class="card-title">Example usage</span>
      <pre class="sql-editor" style="color:#93c5fd;min-height:auto;margin-top:12px">curl -H "X-API-Key: zkd_your_key_here" ${location.origin}/api/dashboard

# or as a library:
#   const r = await fetch('${location.origin}/api/databases', { headers: { 'X-API-Key': KEY } });</pre>
    </div>`;

  $('#btn-new-key').addEventListener('click', () => {
    const roleOpts = ['viewer', 'manager', 'admin'].filter((r) => ({ viewer: 1, manager: 2, admin: 3 })[r] <= ({ viewer: 1, manager: 2, admin: 3 })[S.user.role]);
    openModal({
      title: 'Create API key',
      body: `<div class="field"><label for="ak-name">Key name</label><input id="ak-name" placeholder="e.g. ci-deploy-bot" autocomplete="off" /></div>
             <div class="field"><label for="ak-role">Role</label><select id="ak-role">${roleOpts.map((r) => `<option value="${r}">${r}</option>`).join('')}</select></div>
             <div class="hint" style="font-size:11px;color:var(--faint)">The key cannot exceed your own role. Store it securely — the full key is shown only once.</div>`,
      footer: `<button class="btn btn-ghost" data-modal-close>Cancel</button><button class="btn btn-primary" id="ak-create">${icon('key', 14)} Create key</button>`,
    });
    $('#ak-create').addEventListener('click', async () => {
      const name = $('#ak-name').value.trim();
      if (name.length < 2) { toast('error', 'Invalid name', 'Name must be at least 2 characters.'); return; }
      const btn = $('#ak-create'); btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Creating…';
      try {
        const res = await api('/api/apikeys', { method: 'POST', body: { name, role: $('#ak-role').value } });
        openModal({
          title: 'Save your API key — shown once',
          body: `<p class="muted" style="line-height:1.6;margin-bottom:12px">Copy it now. For security it is stored only as a SHA-256 hash and cannot be retrieved later.</p>
                 <div class="conn-string"><span style="flex:1">${esc(res.key)}</span><button class="icon-btn" id="ak-copy">${icon('copy', 15)}</button></div>`,
          footer: `<button class="btn btn-primary" data-modal-close>${icon('check', 14)} Done</button>`,
        });
        $('#ak-copy').addEventListener('click', () => copyText(res.key));
        pageApiKeys();
      } catch (e) { toast('error', 'Failed', e.message); btn.disabled = false; btn.innerHTML = `${icon('key', 14)} Create key`; }
    });
  });

  $$('[data-revoke-key]').forEach((btn) => btn.addEventListener('click', () => {
    confirmDialog({
      title: 'Revoke API key', danger: true, confirmText: 'Revoke',
      message: `Revoke key <b>${esc(btn.dataset.keyName)}</b>? Any script using it will stop working immediately.`,
      onConfirm: async () => { await api(`/api/apikeys/${btn.dataset.revokeKey}`, { method: 'DELETE' }); toast('success', 'Revoked', 'API key revoked'); pageApiKeys(); },
    });
  }));
}

// ───────────────────────── Activity Logs ─────────────────────────
let logsState = { page: 1, search: '', action: '', status: '', from: '', to: '' };

async function pageLogs(reset) {
  if (reset) logsState.page = 1;
  $('#view').innerHTML = `<div class="loading-block"><div class="spinner"></div>Loading logs…</div>`;
  const params = new URLSearchParams({ page: String(logsState.page), limit: '50' });
  if (logsState.search) params.set('search', logsState.search);
  if (logsState.action) params.set('action', logsState.action);
  if (logsState.status) params.set('status', logsState.status);
  if (logsState.from) params.set('from', logsState.from);
  if (logsState.to) params.set('to', logsState.to + ' 23:59:59');
  const data = await api('/api/logs?' + params.toString());
  const isAdmin = S.user && S.user.role === 'admin';

  $('#view').innerHTML = `
    <div class="card mb">
      <div class="card-head">
        <span class="card-title">Audit trail — ${data.total.toLocaleString()} entries</span>
        ${isAdmin ? `<button class="btn btn-sm" id="btn-export-logs">${icon('download', 13)} Export CSV</button>` : ''}
      </div>
      <div class="filter-bar" style="margin-bottom:0">
        <input class="search-input" id="log-search" placeholder="Search details, resources…" value="${esc(logsState.search)}" />
        <select id="log-action" class="search-input" style="width:220px;background-image:none;padding-left:12px">
          <option value="">All actions</option>
          ${data.actions.map((a) => `<option value="${esc(a.action)}" ${logsState.action === a.action ? 'selected' : ''}>${esc(a.action)} (${a.c})</option>`).join('')}
        </select>
        <select id="log-status" class="search-input" style="width:150px;background-image:none;padding-left:12px">
          <option value="">All statuses</option>
          <option value="success" ${logsState.status === 'success' ? 'selected' : ''}>success</option>
          <option value="failed" ${logsState.status === 'failed' ? 'selected' : ''}>failed</option>
        </select>
        <input type="date" id="log-from" class="search-input" style="width:150px;background-image:none;padding-left:12px" value="${esc(logsState.from)}" title="From date" />
        <input type="date" id="log-to" class="search-input" style="width:150px;background-image:none;padding-left:12px" value="${esc(logsState.to)}" title="To date" />
        <button class="btn btn-sm btn-ghost" id="log-clear">Clear</button>
      </div>
    </div>
    <div class="card">
      <div class="table-wrap"><table class="table"><thead><tr><th>Time</th><th>User</th><th>Action</th><th>Resource</th><th>Details</th><th>IP</th><th>Status</th></tr></thead><tbody>
        ${data.logs.map((l) => `<tr>
          <td class="muted" style="white-space:nowrap">${fmtDateTime(l.created_at)}</td>
          <td>${esc(l.user_email || 'system')}</td>
          <td class="mono" style="font-size:11px">${esc(l.action)}</td>
          <td class="muted">${esc(l.resource || '—')}</td>
          <td class="truncate" style="max-width:340px" title="${esc(l.details || '')}">${esc(l.details || '—')}</td>
          <td class="mono muted" style="font-size:10.5px">${esc(l.ip || '')}</td>
          <td>${l.status === 'success' ? '<span class="badge badge-green">ok</span>' : '<span class="badge badge-red">failed</span>'}</td>
        </tr>`).join('') || '<tr><td colspan="7" class="muted">No log entries match.</td></tr>'}
      </tbody></table></div>
      <div class="pagination">Page ${data.page} of ${Math.max(1, data.pages)}
        <button id="log-prev" ${data.page <= 1 ? 'disabled' : ''}>‹</button>
        <button id="log-next" ${data.page >= data.pages ? 'disabled' : ''}>›</button>
      </div>
    </div>`;

  let searchTimer;
  $('#log-search').addEventListener('input', (e) => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { logsState.search = e.target.value.trim(); pageLogs(true); }, 350); });
  $('#log-action').addEventListener('change', (e) => { logsState.action = e.target.value; pageLogs(true); });
  $('#log-status').addEventListener('change', (e) => { logsState.status = e.target.value; pageLogs(true); });
  $('#log-from').addEventListener('change', (e) => { logsState.from = e.target.value; pageLogs(true); });
  $('#log-to').addEventListener('change', (e) => { logsState.to = e.target.value; pageLogs(true); });
  $('#log-clear').addEventListener('click', () => { logsState = { page: 1, search: '', action: '', status: '', from: '', to: '' }; pageLogs(); });
  $('#log-prev').addEventListener('click', () => { logsState.page = Math.max(1, logsState.page - 1); pageLogs(); });
  $('#log-next').addEventListener('click', () => { logsState.page = logsState.page + 1; pageLogs(); });
  const exportBtn = $('#btn-export-logs');
  if (exportBtn) exportBtn.addEventListener('click', () => apiDownload('/api/logs/export', 'zkdb-activity-logs.csv').catch((e) => toast('error', 'Export failed', e.message)));
}

// ───────────────────────── Users ─────────────────────────
async function pageUsers() {
  $('#view').innerHTML = `<div class="loading-block"><div class="spinner"></div>Loading users…</div>`;
  const data = await api('/api/users');
  const isAdmin = S.user && S.user.role === 'admin';
  $('#view').innerHTML = `
    <div class="card">
      <div class="card-head">
        <div><span class="card-title">Panel users (${data.users.length})</span><div class="card-sub">RBAC — <b class="role-admin">admin</b> full control · <b class="role-manager">manager</b> databases & backups · <b class="role-viewer">viewer</b> read-only</div></div>
        ${isAdmin ? `<button class="btn btn-primary" id="btn-add-user">${icon('plus', 14)} Add user</button>` : ''}
      </div>
      <div class="table-wrap"><table class="table"><thead><tr><th>User</th><th>Role</th><th>Status</th><th>Last login</th><th>Created</th>${isAdmin ? '<th></th>' : ''}</tr></thead><tbody>
        ${data.users.map((u) => `<tr>
          <td><div style="display:flex;align-items:center;gap:10px"><span class="avatar" style="width:32px;height:32px;font-size:13px;background:${esc(u.avatar_color || '#6366f1')}">${esc((u.name || '?').charAt(0).toUpperCase())}</span><div><div style="font-weight:600">${esc(u.name)}${u.id === S.user.id ? ' <span class="muted">(you)</span>' : ''}</div><div class="muted mono" style="font-size:10.5px">${esc(u.email)}</div></div></div></td>
          <td class="role-${esc(u.role)}" style="font-weight:800;text-transform:uppercase;font-size:11px">${esc(u.role)}</td>
          <td>${u.status === 'active' ? '<span class="badge badge-green">active</span>' : '<span class="badge badge-red">suspended</span>'}</td>
          <td class="muted">${u.last_login ? timeAgo(u.last_login) : 'never'}</td>
          <td class="muted">${fmtDateTime(u.created_at)}</td>
          ${isAdmin ? `<td style="text-align:right;white-space:nowrap">
            <button class="icon-btn btn-icon-only" data-edit-user="${u.id}" title="Edit">${icon('edit', 14)}</button>
            <button class="icon-btn btn-icon-only" data-reset-password="${u.id}" data-email="${esc(u.email)}" title="Reset password">${icon('key', 14)}</button>
            ${u.id !== S.user.id ? `<button class="icon-btn btn-icon-only" data-delete-user="${u.id}" data-email="${esc(u.email)}" title="Delete">${icon('trash', 14)}</button>` : ''}
          </td>` : ''}
        </tr>`).join('')}
      </tbody></table></div>
    </div>`;

  if (!isAdmin) return;

  const refresh = () => pageUsers();

  $('#btn-add-user').addEventListener('click', () => {
    openModal({
      title: 'Add panel user',
      body: `<div class="field"><label for="nu-name">Full name</label><input id="nu-name" autocomplete="off" placeholder="Jane Doe" /></div>
             <div class="field"><label for="nu-email">Email</label><input id="nu-email" type="email" autocomplete="off" placeholder="jane@example.com" /></div>
             <div class="form-row">
               <div class="field"><label for="nu-role">Role</label><select id="nu-role"><option value="viewer">viewer — read-only</option><option value="manager">manager — databases & backups</option><option value="admin">admin — full control</option></select></div>
               <div class="field"><label for="nu-password">Password</label><input id="nu-password" type="text" autocomplete="off" placeholder="min. 8 characters" /></div>
             </div>`,
      footer: `<button class="btn btn-ghost" data-modal-close>Cancel</button><button class="btn btn-primary" id="nu-create">${icon('plus', 14)} Create user</button>`,
    });
    $('#nu-create').addEventListener('click', async () => {
      const body = { name: $('#nu-name').value.trim(), email: $('#nu-email').value.trim(), role: $('#nu-role').value, password: $('#nu-password').value };
      try { await api('/api/users', { method: 'POST', body }); toast('success', 'User created', body.email); closeModal(); refresh(); }
      catch (e) { toast('error', 'Failed', e.message); }
    });
  });

  $$('[data-edit-user]').forEach((btn) => btn.addEventListener('click', () => {
    const u = data.users.find((x) => x.id === parseInt(btn.dataset.editUser, 10));
    if (!u) return;
    openModal({
      title: `Edit ${u.email}`,
      body: `<div class="field"><label for="eu-name">Full name</label><input id="eu-name" value="${esc(u.name)}" /></div>
             <div class="field"><label for="eu-email">Email</label><input id="eu-email" type="email" value="${esc(u.email)}" /></div>
             <div class="form-row">
               <div class="field"><label for="eu-role">Role</label><select id="eu-role">${['viewer', 'manager', 'admin'].map((r) => `<option value="${r}" ${u.role === r ? 'selected' : ''}>${r}</option>`).join('')}</select></div>
               <div class="field"><label for="eu-status">Status</label><select id="eu-status"><option value="active" ${u.status === 'active' ? 'selected' : ''}>active</option><option value="suspended" ${u.status === 'suspended' ? 'selected' : ''}>suspended</option></select></div>
             </div>`,
      footer: `<button class="btn btn-ghost" data-modal-close>Cancel</button><button class="btn btn-primary" id="eu-save">${icon('check', 14)} Save</button>`,
    });
    $('#eu-save').addEventListener('click', async () => {
      try {
        await api(`/api/users/${u.id}`, { method: 'PUT', body: { name: $('#eu-name').value.trim(), email: $('#eu-email').value.trim(), role: $('#eu-role').value, status: $('#eu-status').value } });
        toast('success', 'Saved', u.email); closeModal(); refresh();
      } catch (e) { toast('error', 'Failed', e.message); }
    });
  }));

  $$('[data-reset-password]').forEach((btn) => btn.addEventListener('click', () => {
    const id = parseInt(btn.dataset.resetPassword, 10);
    openModal({
      title: 'Reset password',
      body: `<p class="muted" style="margin-bottom:10px">Set a new password for <b>${esc(btn.dataset.email)}</b></p>
             <div class="field"><label for="rp-password">New password</label><input id="rp-password" type="text" autocomplete="off" placeholder="min. 8 characters" /></div>`,
      footer: `<button class="btn btn-ghost" data-modal-close>Cancel</button><button class="btn btn-primary" id="rp-save">${icon('key', 14)} Set password</button>`,
    });
    $('#rp-save').addEventListener('click', async () => {
      const password = $('#rp-password').value;
      if (password.length < 8) { toast('error', 'Too short', 'Password must be at least 8 characters.'); return; }
      try { await api(`/api/users/${id}/password`, { method: 'PUT', body: { password } }); toast('success', 'Password updated', btn.dataset.email); closeModal(); }
      catch (e) { toast('error', 'Failed', e.message); }
    });
  }));

  $$('[data-delete-user]').forEach((btn) => btn.addEventListener('click', () => {
    const id = parseInt(btn.dataset.deleteUser, 10);
    confirmDialog({
      title: 'Delete user', danger: true, confirmText: 'Delete user',
      message: `Delete <b>${esc(btn.dataset.email)}</b> permanently? Their API keys are also revoked.`,
      onConfirm: async () => { await api(`/api/users/${id}`, { method: 'DELETE' }); toast('success', 'Deleted', btn.dataset.email); refresh(); },
    });
  }));
}

// ───────────────────────── Settings ─────────────────────────
const ACCENTS = {
  indigo: ['#6366f1', '#8b5cf6'], cyan: ['#06b6d4', '#22d3ee'], emerald: ['#10b981', '#34d399'],
  violet: ['#8b5cf6', '#a78bfa'], amber: ['#f59e0b', '#fbbf24'], rose: ['#f43f5e', '#fb7185'],
};
function applyAccent(name) {
  const pair = ACCENTS[name] || ACCENTS.indigo;
  document.documentElement.style.setProperty('--accent', pair[0]);
  document.documentElement.style.setProperty('--accent-2', pair[1]);
}

async function pageSettings() {
  $('#view').innerHTML = `<div class="loading-block"><div class="spinner"></div>Loading settings…</div>`;
  const [settingsRes, instRes] = await Promise.all([api('/api/settings'), api('/api/instances')]);
  const s = settingsRes.settings;

  $('#view').innerHTML = `
    <div class="tabs" id="settings-tabs">
      <button class="tab-btn active" data-stab="general">General</button>
      <button class="tab-btn" data-stab="security">Security & Backups</button>
      <button class="tab-btn" data-stab="instances">Engine Instances</button>
    </div>

    <div id="stab-general">
      <form class="card" id="general-form" style="max-width:640px">
        <span class="card-title-lg">Panel identity</span>
        <div class="field mt"><label for="s-panel-name">Panel name</label><input id="s-panel-name" value="${esc(s.panel_name || 'ZK-DB PANEL')}" /></div>
        <div class="field"><label for="s-tagline">Tagline</label><input id="s-tagline" value="${esc(s.panel_tagline || '')}" /></div>
        <div class="field"><label for="s-accent">Accent theme</label><select id="s-accent">${Object.keys(ACCENTS).map((a) => `<option value="${a}" ${(s.theme_accent || 'indigo') === a ? 'selected' : ''}>${a}</option>`).join('')}</select></div>
        <button type="submit" class="btn btn-primary">${icon('check', 14)} Save changes</button>
      </form>
    </div>

    <div id="stab-security" hidden>
      <form class="card" id="security-form" style="max-width:720px">
        <span class="card-title-lg">Security & data protection</span>
        <div class="divider"></div>
        <label class="check-row" style="justify-content:space-between;gap:20px;padding:10px 0;border-bottom:1px solid var(--border)">
          <span><b>Read-only mode for managers</b><br/><span class="muted" style="font-size:12px">When enabled, manager-role users cannot execute mutating SQL / MongoDB commands. Viewers are always read-only.</span></span>
          <span class="switch"><input type="checkbox" id="s-readonly" ${String(s.readonly_mode) === 'true' ? 'checked' : ''} /><span class="slider"></span></span>
        </label>
        <label class="check-row" style="justify-content:space-between;gap:20px;padding:10px 0;border-bottom:1px solid var(--border)">
          <span><b>Encrypt backups at rest</b><br/><span class="muted" style="font-size:12px">New backups are written with AES-256-GCM and decrypted transparently on download/restore.</span></span>
          <span class="switch"><input type="checkbox" id="s-backup-enc" ${String(s.backup_encryption) === 'true' ? 'checked' : ''} /><span class="slider"></span></span>
        </label>
        <div class="field" style="max-width:280px;margin-top:14px"><label for="s-retention">Default backup retention (count)</label><input id="s-retention" type="number" min="1" max="365" value="${esc(s.default_backup_retention || '7')}" /></div>
        <button type="submit" class="btn btn-primary mt">${icon('check', 14)} Save security settings</button>
      </form>
    </div>

    <div id="stab-instances" hidden>
      <div class="card">
        <div class="card-head">
          <div><span class="card-title">Engine instances (${instRes.instances.length})</span><div class="card-sub">Admin endpoints the panel uses to create/drop databases and users. Passwords are AES-256-GCM encrypted.</div></div>
          <button class="btn btn-primary" id="btn-add-instance">${icon('plus', 14)} Add instance</button>
        </div>
        <div class="table-wrap"><table class="table"><thead><tr><th>Name</th><th>Engine</th><th>Endpoint</th><th>Admin user</th><th>SSL</th><th>Last test</th><th></th></tr></thead><tbody id="instance-rows">${instanceRowsHTML(instRes.instances)}</tbody></table></div>
      </div>
    </div>`;

  $$('#settings-tabs .tab-btn').forEach((btn) => btn.addEventListener('click', () => {
    $$('#settings-tabs .tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
    $('#stab-general').hidden = btn.dataset.stab !== 'general';
    $('#stab-security').hidden = btn.dataset.stab !== 'security';
    $('#stab-instances').hidden = btn.dataset.stab !== 'instances';
  }));

  $('#general-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const accent = $('#s-accent').value;
    try {
      await api('/api/settings', { method: 'PUT', body: { panel_name: $('#s-panel-name').value.trim(), panel_tagline: $('#s-tagline').value.trim(), theme_accent: accent } });
      applyAccent(accent);
      toast('success', 'Saved', 'Panel identity updated');
    } catch (err) { toast('error', 'Failed', err.message); }
  });

  $('#security-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/settings', { method: 'PUT', body: { readonly_mode: $('#s-readonly').checked, backup_encryption: $('#s-backup-enc').checked, default_backup_retention: $('#s-retention').value } });
      toast('success', 'Saved', 'Security settings updated');
    } catch (err) { toast('error', 'Failed', err.message); }
  });

  const wireInstanceButtons = () => {
    $$('[data-test-inst]').forEach((btn) => btn.addEventListener('click', async () => {
      btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>';
      try {
        const r = await api(`/api/instances/${btn.dataset.testInst}/test`, { method: 'POST' });
        toast('success', 'Reachable', r.version || `latency ${r.latency_ms}ms`);
      } catch (e) { toast('error', 'Unreachable', e.message); }
      pageSettings();
    }));
    $$('[data-edit-inst]').forEach((btn) => btn.addEventListener('click', () => openInstanceModal(instRes.instances.find((i) => i.id === parseInt(btn.dataset.editInst, 10)))));
    $$('[data-del-inst]').forEach((btn) => btn.addEventListener('click', () => {
      confirmDialog({
        title: 'Delete instance', danger: true, confirmText: 'Delete instance',
        message: 'Remove this instance from the panel? Databases already registered keep their stored host/credentials.',
        onConfirm: async () => { await api(`/api/instances/${btn.dataset.delInst}`, { method: 'DELETE' }); toast('success', 'Deleted', 'Instance removed'); pageSettings(); },
      });
    }));
  };
  wireInstanceButtons();

  const openInstanceModal = (inst) => {
    const isEdit = !!inst;
    openModal({
      title: isEdit ? `Edit instance — ${inst.name}` : 'Add engine instance',
      body: `<div class="form-row">
          <div class="field"><label for="i-name">Name</label><input id="i-name" value="${isEdit ? esc(inst.name) : ''}" placeholder="Local MySQL" autocomplete="off" /></div>
          <div class="field"><label for="i-engine">Engine</label><select id="i-engine" ${isEdit ? 'disabled' : ''}>${['mysql', 'postgresql', 'mongodb'].map((e) => `<option value="${e}" ${isEdit && inst.engine === e ? 'selected' : ''}>${ENGINE_LABEL[e]}</option>`).join('')}</select></div>
        </div>
        <div class="form-row">
          <div class="field"><label for="i-host">Host</label><input id="i-host" value="${isEdit ? esc(inst.host) : '127.0.0.1'}" autocomplete="off" /></div>
          <div class="field"><label for="i-port">Port</label><input id="i-port" type="number" value="${isEdit ? inst.port : 3306}" /></div>
        </div>
        <div class="form-row">
          <div class="field"><label for="i-user">Admin user</label><input id="i-user" value="${isEdit ? esc(inst.admin_user) : ''}" placeholder="zkpanel" autocomplete="off" /></div>
          <div class="field"><label for="i-pass">Admin password</label><input id="i-pass" type="password" placeholder="${isEdit ? '•••••• (unchanged)' : 'password'}" autocomplete="new-password" /></div>
        </div>
        <label class="check-row"><input type="checkbox" id="i-ssl" ${isEdit && inst.ssl ? 'checked' : ''} /> Use SSL/TLS</label>`,
      footer: `<button class="btn btn-ghost" data-modal-close>Cancel</button><button class="btn btn-primary" id="i-save">${icon('check', 14)} ${isEdit ? 'Save' : 'Add instance'}</button>`,
    });
    $('#i-engine').addEventListener('change', (e) => { $('#i-port').value = { mysql: 3306, postgresql: 5432, mongodb: 27017 }[e.target.value] || 3306; });
    $('#i-save').addEventListener('click', async () => {
      const body = { name: $('#i-name').value.trim(), host: $('#i-host').value.trim(), port: parseInt($('#i-port').value, 10), admin_user: $('#i-user').value.trim(), ssl: $('#i-ssl').checked };
      if ($('#i-pass').value) body.admin_password = $('#i-pass').value;
      try {
        if (isEdit) await api(`/api/instances/${inst.id}`, { method: 'PUT', body });
        else await api('/api/instances', { method: 'POST', body: { ...body, engine: $('#i-engine').value } });
        toast('success', isEdit ? 'Instance updated' : 'Instance added', body.name);
        closeModal(); pageSettings();
      } catch (e) { toast('error', 'Failed', e.message); }
    });
  };
  $('#btn-add-instance').addEventListener('click', () => openInstanceModal(null));
}

function instanceRowsHTML(instances) {
  return instances.map((i) => `<tr>
    <td><b>${esc(i.name)}</b>${i.is_default ? ' <span class="badge badge-blue">default</span>' : ''}</td>
    <td><span class="badge badge-violet">${esc(ENGINE_LABEL[i.engine])}</span></td>
    <td class="mono">${esc(i.host)}:${i.port}</td>
    <td class="mono">${esc(i.admin_user || '—')}</td>
    <td>${i.ssl ? 'yes' : 'no'}</td>
    <td>${i.last_test_ok === null || i.last_test_at === null ? '<span class="muted">never</span>' : `<span class="badge ${i.last_test_ok ? 'badge-green' : 'badge-red'}">${i.last_test_ok ? 'ok' : 'failed'}</span> <span class="muted" style="font-size:10px">${timeAgo(i.last_test_at)}</span>`}</td>
    <td style="text-align:right;white-space:nowrap">
      <button class="icon-btn btn-icon-only" data-test-inst="${i.id}" title="Test connection">${icon('refresh', 14)}</button>
      <button class="icon-btn btn-icon-only" data-edit-inst="${i.id}" title="Edit">${icon('edit', 14)}</button>
      <button class="icon-btn btn-icon-only" data-del-inst="${i.id}" title="Delete">${icon('trash', 14)}</button>
    </td>
  </tr>`).join('') || '<tr><td colspan="7" class="muted">No instances yet — add Local MySQL/PostgreSQL/MongoDB.</td></tr>';
}

// ───────────────────────── System Info ─────────────────────────
async function pageSystemInfo() {
  $('#view').innerHTML = `<div class="loading-block"><div class="spinner"></div>Collecting system information…</div>`;
  const info = await api('/api/system/info');
  const kv = (k, v) => `<dl class="kv"><dt>${esc(k)}</dt><dd>${esc(v)}</dd></dl>`;
  const toolRow = (name, v) => `<div style="display:flex;justify-content:space-between;gap:12px;padding:7px 4px;border-bottom:1px solid var(--border);font-size:12px"><span class="muted">${esc(name)}</span><span class="mono" style="text-align:right">${v ? esc(v) : '<span style="color:var(--faint)">not found</span>'}</span></div>`;

  $('#view').innerHTML = `
    <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(320px,1fr));align-items:start">
      <div class="card">
        <span class="card-title">Panel</span>
        <div class="kv-grid mt" style="grid-template-columns:1fr 1fr">
          ${kv('Product', 'ZK-DB PANEL')}
          ${kv('Version', info.panel.version)}
          ${kv('Environment', info.panel.node_env)}
          ${kv('Panel uptime', fmtUptime(info.panel.uptime_seconds))}
          ${kv('Started', fmtDateTime(info.panel.started_at))}
          ${kv('Process PID', String(info.process.pid))}
        </div>
      </div>
      <div class="card">
        <span class="card-title">Operating system</span>
        <div class="kv-grid mt" style="grid-template-columns:1fr 1fr">
          ${kv('Hostname', info.system.hostname)}
          ${kv('Platform', `${info.system.platform} ${info.system.arch}`)}
          ${kv('Kernel', info.system.release)}
          ${kv('CPUs', `${info.system.cpus} × ${info.system.cpu_model.split('@')[0].trim().slice(0, 40)}`)}
          ${kv('Memory', `${fmtBytes(info.system.total_memory_bytes)} total`)}
          ${kv('Load average', info.system.load_avg.map((l) => l.toFixed(2)).join(' / '))}
          ${kv('OS uptime', fmtUptime(info.system.uptime_seconds))}
          ${kv('Node.js', info.tooling.nodejs)}
        </div>
      </div>
    </div>

    <div class="grid mt" style="grid-template-columns:repeat(auto-fit,minmax(320px,1fr));align-items:start">
      <div class="card">
        <span class="card-title">Backup tooling</span>
        <div class="mt">
          ${toolRow('mysqldump (native MySQL dumps)', info.tooling.mysqldump)}
          ${toolRow('mysql client (native restore)', info.tooling.mysql_client)}
          ${toolRow('pg_dump (native PostgreSQL dumps)', info.tooling.pg_dump)}
          ${toolRow('psql client (native restore)', info.tooling.psql)}
          ${toolRow('mongosh', info.tooling.mongosh)}
          ${toolRow('mongodump', info.tooling.mongodump)}
          ${toolRow('Panel metadata store', info.tooling.sqlite)}
        </div>
        <p class="muted" style="font-size:11px;margin-top:10px">When a native binary is unavailable, ZK-DB PANEL falls back to built-in logical dumps so backups keep working everywhere.</p>
      </div>
      <div class="card">
        <span class="card-title">Inventory</span>
        <div class="kv-grid mt" style="grid-template-columns:1fr 1fr">
          ${kv('Panel users', String(info.counts.users))}
          ${kv('Databases', String(info.counts.databases))}
          ${kv('Backups stored', String(info.counts.backups))}
          ${kv('Activity log entries', String(info.counts.logs))}
          ${kv('Active API keys', String(info.counts.api_keys))}
          ${kv('Managed storage', fmtBytes(info.engines.reduce((a, e) => a + Number(e.bytes || 0), 0)))}
        </div>
        <div class="divider"></div>
        <span class="card-title" style="font-size:10.5px">Databases per engine</span>
        <div class="mt">${info.engines.map((e) => `<div style="display:flex;justify-content:space-between;padding:6px 4px;border-bottom:1px solid var(--border);font-size:12px"><span>${esc(ENGINE_LABEL[e.engine])}</span><span class="mono">${e.c} db · ${fmtBytes(e.bytes)}</span></div>`).join('') || '<span class="muted">none yet</span>'}</div>
      </div>
    </div>

    <div class="card mt">
      <span class="card-title">Configured instances</span>
      <div class="table-wrap mt"><table class="table"><thead><tr><th>Name</th><th>Engine</th><th>Endpoint</th><th>Default</th><th>Last test</th></tr></thead><tbody>
        ${info.instances.map((i) => `<tr><td><b>${esc(i.name)}</b></td><td>${esc(ENGINE_LABEL[i.engine])}</td><td class="mono">${esc(i.host)}:${i.port}</td><td>${i.is_default ? 'yes' : 'no'}</td><td>${i.last_test_at ? `${i.last_test_ok ? '<span class="badge badge-green">ok</span>' : '<span class="badge badge-red">failed</span>'} <span class="muted" style="font-size:10px">${timeAgo(i.last_test_at)}</span>` : '<span class="muted">never</span>'}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No instances</td></tr>'}
      </tbody></table></div>
    </div>`;
}

// ───────────────────────── Profile ─────────────────────────
async function pageProfile() {
  const me = await api('/api/auth/me');
  S.user = me.user;
  setUserChip();
  const colors = ['#6366f1', '#8b5cf6', '#06b6d4', '#10b981', '#f59e0b', '#ef4444', '#ec4899', '#14b8a6'];
  $('#view').innerHTML = `
    <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(340px,1fr));align-items:start">
      <form class="card" id="profile-form">
        <span class="card-title-lg">Account</span>
        <div style="display:flex;align-items:center;gap:16px;margin:18px 0">
          <span class="avatar" id="profile-avatar" style="width:72px;height:72px;font-size:28px;border-radius:20px;background:${esc(S.user.avatar_color)}">${esc((S.user.name || '?').charAt(0).toUpperCase())}</span>
          <div><div style="font-size:17px;font-weight:800">${esc(S.user.name)}</div><div class="muted mono" style="font-size:11.5px">${esc(S.user.email)}</div><div style="margin-top:6px"><span class="badge badge-violet">${esc(S.user.role)}</span> ${S.user.status === 'active' ? '<span class="badge badge-green">active</span>' : '<span class="badge badge-red">suspended</span>'}</div></div>
        </div>
        <div class="field"><label for="p-name">Full name</label><input id="p-name" value="${esc(S.user.name)}" required /></div>
        <div class="field"><label for="p-email">Email</label><input id="p-email" type="email" value="${esc(S.user.email)}" required /></div>
        <div class="field"><label>Avatar color</label>
          <div id="p-colors" style="display:flex;gap:9px;flex-wrap:wrap;margin-top:4px">${colors.map((c) => `<button type="button" class="color-dot" data-color="${c}" style="width:30px;height:30px;border-radius:50%;background:${c};border:2px solid ${S.user.avatar_color === c ? '#fff' : 'transparent'};box-shadow:0 2px 8px rgba(0,0,0,.4)" aria-label="${c}"></button>`).join('')}</div>
        </div>
        <button type="submit" class="btn btn-primary">${icon('check', 14)} Save profile</button>
        <div class="divider"></div>
        <div class="muted" style="font-size:11px">Member since ${fmtDateTime(S.user.created_at)}${S.user.last_login ? ` · last login ${timeAgo(S.user.last_login)}` : ''}</div>
      </form>

      <form class="card" id="password-form">
        <span class="card-title-lg">Change password</span>
        <p class="muted" style="font-size:12px;margin:8px 0 14px">Use a strong, unique password. You will stay signed in on this device.</p>
        <div class="field"><label for="cur-pass">Current password</label><input id="cur-pass" type="password" autocomplete="current-password" required /></div>
        <div class="field"><label for="new-pass">New password</label><input id="new-pass" type="password" autocomplete="new-password" placeholder="min. 8 characters" required /></div>
        <div class="field"><label for="new-pass2">Confirm new password</label><input id="new-pass2" type="password" autocomplete="new-password" required /></div>
        <button type="submit" class="btn btn-primary">${icon('key', 14)} Update password</button>
        <div class="divider"></div>
        <button type="button" class="logout-btn" id="profile-logout" style="width:auto">${icon('logout', 16)} Sign out of ZK-DB PANEL</button>
      </form>
    </div>`;

  let chosenColor = S.user.avatar_color;
  $$('#p-colors .color-dot').forEach((btn) => btn.addEventListener('click', () => {
    chosenColor = btn.dataset.color;
    $$('#p-colors .color-dot').forEach((b) => b.style.borderColor = b === btn ? '#fff' : 'transparent');
    $('#profile-avatar').style.background = chosenColor;
  }));

  $('#profile-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/auth/profile', { method: 'PUT', body: { name: $('#p-name').value.trim(), email: $('#p-email').value.trim(), avatar_color: chosenColor } });
      S.user = res.user;
      setUserChip();
      toast('success', 'Profile saved', '');
    } catch (err) { toast('error', 'Failed', err.message); }
  });

  $('#password-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const cur = $('#cur-pass').value, np = $('#new-pass').value, np2 = $('#new-pass2').value;
    if (np.length < 8) { toast('error', 'Too short', 'New password must be at least 8 characters.'); return; }
    if (np !== np2) { toast('error', 'Mismatch', 'New passwords do not match.'); return; }
    try {
      await api('/api/auth/password', { method: 'PUT', body: { current_password: cur, new_password: np } });
      $('#cur-pass').value = $('#new-pass').value = $('#new-pass2').value = '';
      toast('success', 'Password updated', 'Your credentials were changed.');
    } catch (err) { toast('error', 'Failed', err.message); }
  });
  $('#profile-logout').addEventListener('click', logout);
}

// ───────────────────────── Restore (admin) ─────────────────────────
async function pageRestore() {
  $('#view').innerHTML = `<div class="loading-block"><div class="spinner"></div>Loading restore center…</div>`;
  const [completedRes, failedRes, dbsRes, logsRes] = await Promise.all([
    api('/api/backups?status=completed'),
    api('/api/backups?status=failed'),
    api('/api/databases'),
    api('/api/logs?search=restore&limit=10').catch(() => ({ logs: [] })),
  ]);
  const backups = completedRes.backups;
  const failed = failedRes.backups;
  const databases = dbsRes.databases;
  const restoreLogs = logsRes.logs || [];

  const backupOptions = backups.map((b) => `<option value="${b.id}" data-db="${esc(b.db_name)}">#${b.id} · ${esc(b.db_name)} · ${esc(b.filename)} · ${fmtBytes(b.size_bytes)} · ${esc((b.created_at || '').slice(0, 16))}${b.encrypted ? ' · enc' : ''}</option>`).join('');
  const dbOptions = databases.map((d) => `<option value="${d.id}" data-name="${esc(d.db_name)}">${esc(d.display_name)} — ${esc(ENGINE_LABEL[d.engine])} (${esc(d.db_name)})</option>`).join('');

  $('#view').innerHTML = `
  <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(340px,1fr));align-items:start">
    <div class="card">
      <div class="card-head"><span class="card-title">Restore a stored backup</span><a class="btn btn-sm btn-ghost" href="#/backups">Manage backups →</a></div>
      <p class="muted" style="font-size:12px;line-height:1.6;margin-bottom:12px">Overwrites the current contents of the target database with the backup. The target is taken from the backup record — this cannot be undone.</p>
      <div class="field"><label for="rs-backup">Backup (${backups.length} completed)</label><select id="rs-backup" ${backups.length ? '' : 'disabled'}>${backups.length ? backupOptions : '<option value="">No completed backups yet</option>'}</select></div>
      <div class="field"><label for="rs-backup-confirm">Type the database name to confirm</label><input id="rs-backup-confirm" class="mono" autocomplete="off" placeholder="database name" /></div>
      <button class="btn btn-danger" id="rs-backup-go" ${backups.length ? '' : 'disabled'}>${icon('restore', 15)} Restore this backup</button>
      ${failed.length ? `<div class="hint" style="margin-top:10px;font-size:11px;color:var(--faint)">${failed.length} failed backup(s) exist — they cannot be restored. See <a href="#/backups">Backups</a>.</div>` : ''}
    </div>

    <div class="card">
      <div class="card-head"><span class="card-title">Restore from an uploaded dump</span></div>
      <p class="muted" style="font-size:12px;line-height:1.6;margin-bottom:12px">Upload a <code>.sql</code> dump (MySQL/PostgreSQL) or <code>.json</code> EJSON dump (MongoDB) produced by this panel or your own tooling. The file is applied to the selected database and stored as a managed backup.</p>
      <div class="field"><label for="rs-db">Target database</label><select id="rs-db" ${databases.length ? '' : 'disabled'}>${databases.length ? dbOptions : '<option value="">No databases yet</option>'}</select></div>
      <div class="field"><label for="rs-file">Dump file</label><input type="file" id="rs-file" accept=".sql,.json,.dump,.backup" /></div>
      <div class="field"><label for="rs-upload-confirm">Type the database name to confirm</label><input id="rs-upload-confirm" class="mono" autocomplete="off" placeholder="database name" /></div>
      <button class="btn btn-danger" id="rs-upload-go" ${databases.length ? '' : 'disabled'}>${icon('upload', 15)} Upload & restore</button>
    </div>
  </div>

  <div class="card mt">
    <div class="card-head"><span class="card-title">Recent restore activity</span><a class="btn btn-sm btn-ghost" href="#/logs">Full audit log →</a></div>
    <div class="table-wrap"><table class="table"><thead><tr><th>When</th><th>User</th><th>Action</th><th>Details</th><th>Status</th></tr></thead><tbody>
      ${restoreLogs.map((l) => `<tr><td class="muted">${timeAgo(l.created_at)}</td><td class="mono">${esc(l.user_email || 'system')}</td><td class="mono">${esc(l.action)}</td><td>${esc(l.details || '')}</td><td>${l.status === 'success' ? '<span class="badge badge-green">success</span>' : '<span class="badge badge-red">failed</span>'}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No restore activity yet.</td></tr>'}
    </tbody></table></div>
  </div>

  <div class="card mt">
    <div class="card-head"><span class="card-title">How restore works</span></div>
    <ul class="muted" style="font-size:12.5px;line-height:1.9;padding-left:18px;margin:0">
      <li>Restore operations are <b>admin-only</b> and always recorded in the audit log with actor, IP and outcome.</li>
      <li>Stored backups keep their original engine: MySQL/PostgreSQL restores replay the SQL dump; MongoDB restores replay the EJSON documents.</li>
      <li>If <b>backup encryption</b> is enabled in Settings, files are stored as <code>*.enc</code> and decrypted transparently during download/restore.</li>
      <li>Restores are destructive — take a fresh backup first if you are unsure (Backups → New backup).</li>
      <li>Large restores run server-side; the page returns when the dump has been fully applied or the error is shown.</li>
    </ul>
  </div>`;

  $('#rs-backup-go').addEventListener('click', async () => {
    const sel = $('#rs-backup');
    if (!sel.value) return;
    const opt = sel.selectedOptions[0];
    const dbName = opt ? opt.dataset.db : '';
    const typed = $('#rs-backup-confirm').value.trim();
    if (typed !== dbName) { toast('error', 'Mismatch', 'Type the database name exactly.'); return; }
    const btn = $('#rs-backup-go'); btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Restoring…';
    try {
      await api(`/api/backups/${sel.value}/restore`, { method: 'POST', body: { confirm: typed } });
      toast('success', 'Restore complete', dbName);
      pageRestore();
    } catch (e) {
      toast('error', 'Restore failed', e.message);
      btn.disabled = false; btn.innerHTML = `${icon('restore', 15)} Restore this backup`;
    }
  });

  $('#rs-upload-go').addEventListener('click', async () => {
    const sel = $('#rs-db');
    const opt = sel.selectedOptions[0];
    const dbName = opt ? opt.dataset.name : '';
    const file = $('#rs-file').files[0];
    if (!file) { toast('error', 'No file', 'Choose a dump file first.'); return; }
    if ($('#rs-upload-confirm').value.trim() !== dbName) { toast('error', 'Mismatch', 'Type the database name exactly.'); return; }
    const btn = $('#rs-upload-go'); btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Restoring…';
    const fd = new FormData();
    fd.append('file', file);
    fd.append('database_id', sel.value);
    fd.append('confirm', dbName);
    try {
      await api('/api/backups/restore-upload', { method: 'POST', body: fd });
      toast('success', 'Restore complete', dbName);
      pageRestore();
    } catch (e) {
      toast('error', 'Restore failed', e.message);
      btn.disabled = false; btn.innerHTML = `${icon('upload', 15)} Upload & restore`;
    }
  });
}

// ───────────────────────── Admin Panel ─────────────────────────
async function pageAdmin() {
  $('#view').innerHTML = `<div class="loading-block"><div class="spinner"></div>Loading admin console…</div>`;
  const [dash, mon, settings, failedRes] = await Promise.all([
    api('/api/dashboard'),
    api('/api/monitoring/system'),
    api('/api/settings'),
    api('/api/backups?status=failed').catch(() => ({ backups: [] })),
  ]);
  const s = settings.settings || {};
  const t = dash.totals;
  const failed = (failedRes.backups || []).slice(0, 5);

  const toggle = (id, checked, label, hint) => `
    <label class="admin-toggle" for="${id}">
      <span class="switch"><input type="checkbox" id="${id}" ${checked ? 'checked' : ''} /><span class="slider"></span></span>
      <span class="admin-toggle-meta"><b>${esc(label)}</b><small>${esc(hint)}</small></span>
    </label>`;

  $('#view').innerHTML = `
  <div class="grid kpi-grid">
    ${statCard('Active users', String(t.users), 'panel accounts')}
    ${statCard('Databases managed', String(t.databases), `${t.online} online`)}
    ${statCard('Backups completed', String(t.backups_completed), `${fmtBytes(t.backup_bytes || 0)} stored`)}
    ${statCard('Failed backups', String(t.backups_failed), t.backups_failed > 0 ? 'needs attention' : 'all clear')}
  </div>

  <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(320px,1fr));align-items:start">
    <div class="card">
      <div class="card-head"><span class="card-title">System resources</span><a class="btn btn-sm btn-ghost" href="#/monitoring">Live charts →</a></div>
      <div class="admin-meter-row"><span>CPU</span><div class="meter"><div class="meter-fill" style="width:${Math.min(100, mon.cpu_percent || 0)}%"></div></div><b>${mon.cpu_percent ?? 0}%</b></div>
      <div class="admin-meter-row"><span>Memory</span><div class="meter"><div class="meter-fill" style="width:${mon.mem_percent || 0}%"></div></div><b>${mon.mem_percent || 0}%</b></div>
      <div class="admin-meter-row"><span>Disk</span><div class="meter"><div class="meter-fill" style="width:${mon.disk_percent || 0}%"></div></div><b>${mon.disk_percent || 0}%</b></div>
      <div class="kv-grid mt mb" style="margin-bottom:0">
        <dl class="kv"><dt>Load avg (1/5/15m)</dt><dd>${(mon.load_avg || [0, 0, 0]).map((n) => Number(n).toFixed(2)).join(' / ')}</dd></dl>
        <dl class="kv"><dt>System uptime</dt><dd>${fmtUptime(mon.uptime_seconds || 0)}</dd></dl>
        <dl class="kv"><dt>Panel uptime</dt><dd>${fmtUptime(mon.process ? mon.process.uptime_seconds : 0)}</dd></dl>
        <dl class="kv"><dt>Panel memory</dt><dd>${fmtBytes(mon.process ? mon.process.rss_bytes : 0)}</dd></dl>
      </div>
    </div>

    <div class="card">
      <div class="card-head"><span class="card-title">Security controls</span><a class="btn btn-sm btn-ghost" href="#/settings">All settings →</a></div>
      ${toggle('ap-registration', String(s.registration_enabled) === 'true', 'Public registration', 'Anyone with the link can create a viewer account')}
      ${toggle('ap-readonly', String(s.readonly_mode) === 'true', 'Manager read-only mode', 'Managers can only run read statements and read-only operations')}
      ${toggle('ap-backup-enc', String(s.backup_encryption) === 'true', 'Encrypt backups at rest', 'New backup files are stored as AES-256-GCM (*.enc)')}
      <div class="hint" style="font-size:11px;color:var(--faint);margin-top:10px">Toggles apply immediately and are recorded in the audit log.</div>
    </div>
  </div>

  <div class="card mt">
    <div class="card-head"><span class="card-title">Engine instances</span><button class="btn btn-sm btn-primary" id="ap-test-all">${icon('refresh', 13)} Test all</button></div>
    <div class="table-wrap"><table class="table"><thead><tr><th>Name</th><th>Engine</th><th>Host:Port</th><th>Last test</th><th></th></tr></thead><tbody>
      ${(dash.instances || []).map((i) => `<tr>
        <td><b>${esc(i.name)}</b></td>
        <td><span class="badge badge-violet">${esc(ENGINE_LABEL[i.engine] || i.engine)}</span></td>
        <td class="mono">${esc(i.host)}:${i.port}</td>
        <td>${i.last_test_ok === null || i.last_test_at === null ? '<span class="muted">never</span>' : `<span class="badge ${i.last_test_ok ? 'badge-green' : 'badge-red'}">${i.last_test_ok ? 'ok' : 'failed'}</span> <span class="muted" style="font-size:10px">${timeAgo(i.last_test_at)}</span>`}</td>
        <td style="text-align:right"><button class="btn btn-sm" data-ap-test="${i.id}">${icon('refresh', 12)} Test</button></td>
      </tr>`).join('') || '<tr><td colspan="5" class="muted">No engine instances.</td></tr>'}
    </tbody></table></div>
  </div>

  <div class="grid mt" style="grid-template-columns:repeat(auto-fit,minmax(320px,1fr));align-items:start">
    <div class="card">
      <div class="card-head"><span class="card-title">Failed backups</span><a class="btn btn-sm btn-ghost" href="#/backups">All backups →</a></div>
      ${failed.length ? failed.map((b) => `<div class="admin-fail-row"><div><b class="mono">${esc(b.filename)}</b><div class="muted" style="font-size:11px">${esc(b.db_name)} · ${esc((b.error || 'unknown error').slice(0, 140))}</div></div><span class="badge badge-red">failed</span></div>`).join('') : '<div class="muted" style="padding:8px 2px;font-size:13px">No failed backups. 🎉</div>'}
    </div>

    <div class="card">
      <div class="card-head"><span class="card-title">Quick actions</span></div>
      <div class="admin-actions">
        <button class="btn" id="ap-export-logs">${icon('download', 15)} Export activity log (CSV)</button>
        <a class="btn" href="#/users">${icon('users', 15)} Manage users & roles</a>
        <a class="btn" href="#/apikeys">${icon('key', 15)} Issue & revoke API keys</a>
        <a class="btn" href="#/system">${icon('info', 15)} System information</a>
        <a class="btn" href="#/restore">${icon('restore', 15)} Restore center</a>
        <a class="btn" href="#/settings">${icon('settings', 15)} Panel settings</a>
      </div>
      <p class="hint" style="font-size:11px;color:var(--faint);margin-top:10px">Every action above is a live operation against this panel — nothing on this page is decorative.</p>
    </div>
  </div>`;

  const wireToggle = (id, key) => {
    $('#' + id).addEventListener('change', async (e) => {
      try {
        await api('/api/settings', { method: 'PUT', body: { [key]: e.target.checked } });
        toast('success', 'Setting updated', `${key} → ${e.target.checked}`);
      } catch (err) { toast('error', 'Failed', err.message); e.target.checked = !e.target.checked; }
    });
  };
  wireToggle('ap-registration', 'registration_enabled');
  wireToggle('ap-readonly', 'readonly_mode');
  wireToggle('ap-backup-enc', 'backup_encryption');

  const testInstance = async (id, btn) => {
    if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span>'; }
    try {
      const r = await api(`/api/instances/${id}/test`, { method: 'POST' });
      toast('success', 'Instance OK', `${r.latency_ms}ms${r.version ? ' · ' + r.version : ''}`);
    } catch (e) { toast('error', 'Instance failed', e.message); }
    pageAdmin();
  };
  $$('[data-ap-test]').forEach((btn) => btn.addEventListener('click', () => testInstance(parseInt(btn.dataset.apTest, 10), btn)));
  $('#ap-test-all').addEventListener('click', async () => {
    const btn = $('#ap-test-all'); btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Testing…';
    for (const i of (dash.instances || [])) {
      try { await api(`/api/instances/${i.id}/test`, { method: 'POST' }); } catch { /* logged server-side */ }
    }
    pageAdmin();
  });
  $('#ap-export-logs').addEventListener('click', async () => {
    try { await apiDownload('/api/logs/export', 'zkdb-activity-logs.csv'); toast('success', 'Exported', 'Activity log CSV downloaded'); }
    catch (e) { toast('error', 'Export failed', e.message); }
  });
}
