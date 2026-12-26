/* admin.js */
(() => {
  'use strict';
  const S = { csrf: '', admin: null, view: 'overview', timer: null, filters: {} };
  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>'"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c]));
  const dash = (v) => (v === null || v === undefined || v === '' ? '—' : v);
  const num = (v, d = 0) => (v === null || v === undefined || Number.isNaN(Number(v)) ? '—' : Number(v).toLocaleString(undefined, { maximumFractionDigits: d }));
  const ms = (v) => (v === null || v === undefined ? '—' : `${num(v, v < 10 ? 1 : 0)} ms`);
  const bytes = (v) => { if (v === null || v === undefined) return '—'; const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; let n = Number(v); while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; } return `${n.toFixed(n < 10 && i ? 1 : 0)} ${u[i]}`; };
  const toDate = (v) => { if (v === null || v === undefined || v === '') return null; if (typeof v === 'number' || /^\d+(\.\d+)?$/.test(String(v))) { const n = Number(v); return new Date(n < 1e12 ? n * 1000 : n); } const s = String(v); const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`); return Number.isNaN(d.getTime()) ? null : d; };
  const when = (v) => { const d = toDate(v); return d ? d.toLocaleString() : '—'; };
  const ago = (v) => { const d = toDate(v); if (!d) return '—'; const s = Math.round((Date.now() - d.getTime()) / 1000); if (s < 60) return `${Math.max(0, s)}s ago`; if (s < 3600) return `${Math.round(s / 60)}m ago`; if (s < 86400) return `${Math.round(s / 3600)}h ago`; return `${Math.round(s / 86400)}d ago`; };
  const dur = (s) => { if (s === null || s === undefined) return '—'; s = Number(s); if (s < 60) return `${s}s`; if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`; return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`; };
  const pill = (text, tone = '') => `<span class="pill ${tone}">${esc(text)}</span>`;
  const tone = (status) => ({ live: 'good', running: 'good', started: 'good', done: 'good', healthy: 'good', active: 'good', open: 'good', ok: 'good', true: 'good',
    waiting: 'info', queued: 'info', superseded: 'warn', suspended: 'warn', ended: '', closed: '', failed: 'bad', down: 'bad', false: '' }[String(status).toLowerCase()] || '');
  const json = (v) => `<pre class="code">${esc(JSON.stringify(v, null, 2))}</pre>`;
  const toast = (msg, err = false) => { const n = document.createElement('div'); n.className = `toast${err ? ' err' : ''}`; n.textContent = msg; $('toasts').appendChild(n); setTimeout(() => n.remove(), 4500); };

  async function api(path, opts = {}) {
    const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    if (opts.method && opts.method !== 'GET') headers['X-CSRF-Token'] = S.csrf;
    const r = await fetch(path, { credentials: 'same-origin', ...opts, headers });
    const body = await r.json().catch(() => ({}));
    if (r.status === 401 && !path.endsWith('/login')) { showLogin(); throw new Error('Signed out'); }
    if (!r.ok) throw new Error(body.error || `Request failed (${r.status})`);
    return body;
  }

  // ── Shell ────────────────────────────────────────────────────────────────
  function showLogin() { stopTimer(); $('app').classList.add('hidden'); $('login').classList.remove('hidden'); }
  function showApp() { $('login').classList.add('hidden'); $('app').classList.remove('hidden'); $('who').textContent = `${S.admin.email} · ${S.admin.role}`; route(); }
  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault(); $('login-error').textContent = '';
    try {
      const d = await api('/api/admin/auth/login', { method: 'POST', body: JSON.stringify({ email: $('login-email').value, password: $('login-password').value }) });
      S.csrf = d.csrfToken; S.admin = d.admin; showApp();
    } catch (err) { $('login-error').textContent = err.message; }
  });
  $('logout').addEventListener('click', async () => { try { await api('/api/admin/auth/logout', { method: 'POST' }); } catch (_) {} showLogin(); });
  $('refresh').addEventListener('click', () => render(true));
  $('auto').addEventListener('change', () => schedule());
  $('drawer-close').addEventListener('click', closeDrawer);
  $('drawer').addEventListener('click', (e) => { if (e.target === $('drawer')) closeDrawer(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });
  window.addEventListener('hashchange', route);

  const TITLES = { overview: 'Overview', users: 'Users', exams: 'Exam rooms', meetings: 'Meeting rooms', queue: 'Execution queue', requests: 'Requests & failures', services: 'Services', audit: 'Audit log' };
  function route() {
    const v = (location.hash || '#overview').slice(1);
    S.view = TITLES[v] ? v : 'overview';
    document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.view === S.view));
    $('title').textContent = TITLES[S.view];
    $('view').innerHTML = '<div class="empty">Loading…</div>';
    render(true);
  }
  function stopTimer() { if (S.timer) clearTimeout(S.timer); S.timer = null; }
  function schedule() {
    stopTimer();
    if ($('auto').checked && ['overview', 'queue', 'requests', 'exams', 'meetings'].includes(S.view)) S.timer = setTimeout(() => render(false), 5000);
  }
  async function render(first) {
    stopTimer();
    try {
      await VIEWS[S.view](first);
      $('stamp').textContent = `Updated ${new Date().toLocaleTimeString()}`;
    } catch (err) {
      if (first) $('view').innerHTML = `<div class="card error">${esc(err.message)}</div>`;
      else toast(err.message, true);
    }
    schedule();
  }
  // Re-rendering during live refresh must not wipe what the admin is typing
  // or which rows are expanded, so tables are replaced only inside their slot.
  function slot(id, html) { const n = $(id); if (n) n.innerHTML = html; }

  // ── Charts: single-series line+area with crosshair tooltip ───────────────
  function lineChart(points, { key, label, color = 'var(--accent2)', fmt = (v) => num(v) }) {
    const W = 600, H = 150, P = { l: 36, r: 8, t: 8, b: 20 };
    const vals = points.map((p) => (p[key] === null || p[key] === undefined ? null : Number(p[key])));
    const max = Math.max(1, ...vals.filter((v) => v !== null));
    const x = (i) => P.l + (i * (W - P.l - P.r)) / Math.max(1, points.length - 1);
    const y = (v) => H - P.b - (v / max) * (H - P.t - P.b);
    let d = ''; let started = false;
    vals.forEach((v, i) => { if (v === null) { started = false; return; } d += `${started ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`; started = true; });
    const filled = vals.map((v) => v ?? 0);
    const area = `M${x(0)},${y(0)}` + filled.map((v, i) => `L${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('') + `L${x(filled.length - 1)},${y(0)}Z`;
    const ticks = [0, max / 2, max].map((t) => `<line class="axis" x1="${P.l}" x2="${W - P.r}" y1="${y(t)}" y2="${y(t)}" opacity=".5"/><text class="lbl" x="${P.l - 4}" y="${y(t) + 3}" text-anchor="end">${esc(fmt(t))}</text>`).join('');
    const tlab = (i) => { const t = points[i] && toDate(points[i].t); return t ? t.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''; };
    const id = `c${Math.random().toString(36).slice(2)}`;
    setTimeout(() => bindChart(id, points, vals, x, y, { label, fmt, W, H, P }), 0);
    return `<div class="chart" id="${id}"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${ticks}
      <path class="area" d="${area}" fill="${color}"/><path class="line" d="${d}" stroke="${color}"/>
      <text class="lbl" x="${P.l}" y="${H - 4}">${esc(tlab(0))}</text><text class="lbl" x="${W - P.r}" y="${H - 4}" text-anchor="end">${esc(tlab(points.length - 1))}</text>
      <line class="cross hidden" y1="${P.t}" y2="${H - P.b}"/><circle class="dot hidden" r="4" fill="${color}" stroke="var(--panel)" stroke-width="2"/></svg></div>`;
  }
  function bindChart(id, points, vals, x, y, o) {
    const root = $(id); if (!root) return;
    const svg = root.querySelector('svg'), cross = svg.querySelector('.cross'), dot = svg.querySelector('.dot'), tip = $('tip');
    svg.addEventListener('mousemove', (e) => {
      const r = svg.getBoundingClientRect();
      const fx = ((e.clientX - r.left) / r.width) * o.W;
      const i = Math.max(0, Math.min(points.length - 1, Math.round(((fx - o.P.l) / (o.W - o.P.l - o.P.r)) * (points.length - 1))));
      const v = vals[i];
      cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.classList.remove('hidden');
      if (v !== null) { dot.setAttribute('cx', x(i)); dot.setAttribute('cy', y(v)); dot.classList.remove('hidden'); } else dot.classList.add('hidden');
      const t = toDate(points[i].t);
      tip.innerHTML = `<div class="muted">${t ? t.toLocaleTimeString() : ''}</div><b>${esc(v === null ? '—' : o.fmt(v))}</b> ${esc(o.label)}`;
      tip.style.left = `${e.clientX + 12}px`; tip.style.top = `${e.clientY + 12}px`; tip.classList.remove('hidden');
    });
    svg.addEventListener('mouseleave', () => { cross.classList.add('hidden'); dot.classList.add('hidden'); tip.classList.add('hidden'); });
  }
  const kpi = (label, value, sub = '', cls = '') => `<div class="card kpi ${cls}"><div class="l">${esc(label)}</div><div class="v">${value}</div>${sub ? `<div class="s">${sub}</div>` : ''}</div>`;
  const bar = (frac, cls = '') => `<div class="bar ${cls}"><i style="width:${Math.max(0, Math.min(100, frac * 100)).toFixed(1)}%"></i></div>`;
  function table(cols, rows, { onClick, empty = 'Nothing here yet.' } = {}) {
    if (!rows.length) return `<div class="empty">${esc(empty)}</div>`;
    const head = cols.map((c) => `<th class="${c.num ? 'num' : ''}">${esc(c.h)}</th>`).join('');
    const body = rows.map((r, i) => `<tr ${onClick ? `class="click" data-row="${i}"` : ''}>${cols.map((c) => `<td class="${c.num ? 'num' : ''} ${c.wrap ? 'wrap' : ''}">${c.f(r)}</td>`).join('')}</tr>`).join('');
    return `<div class="table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
  }
  function bindRows(containerId, rows, fn) {
    const n = $(containerId); if (!n) return;
    n.querySelectorAll('tr[data-row]').forEach((tr) => tr.addEventListener('click', () => fn(rows[Number(tr.dataset.row)])));
  }
  function tabs(id, names, renderTab) {
    setTimeout(() => {
      const root = $(id); if (!root) return;
      const buttons = root.querySelectorAll('.tabs button');
      const show = (name) => { buttons.forEach((b) => b.classList.toggle('active', b.dataset.tab === name)); root.querySelector('.tab-body').innerHTML = renderTab(name); };
      buttons.forEach((b) => b.addEventListener('click', () => show(b.dataset.tab)));
      show(names[0][0]);
    }, 0);
    return `<div id="${id}"><div class="tabs">${names.map(([k, l]) => `<button data-tab="${k}">${esc(l)}</button>`).join('')}</div><div class="tab-body" style="padding-top:14px"></div></div>`;
  }

  // Cursor-paged lists: live refresh reloads only the first page; once the
  // admin has loaded older pages, the list is left alone until Refresh.
  const pages = {};
  async function pagedList(name, fetchPage, render, { reset = false } = {}) {
    const st = pages[name] || (pages[name] = { items: [], next: null, extended: false });
    if (reset) Object.assign(st, { items: [], next: null, extended: false });
    else if (st.extended) { render(st); return st; }
    const d = await fetchPage(null);
    Object.assign(st, { items: d.items, next: d.next });
    render(st);
    return st;
  }
  async function loadMore(name, fetchPage, render) {
    const st = pages[name];
    if (!st || !st.next) return;
    const d = await fetchPage(st.next);
    st.items = st.items.concat(d.items); st.next = d.next; st.extended = true;
    render(st);
  }
  const moreButton = (id, st) => (st.next ? `<div style="text-align:center;margin-top:10px"><button class="btn" id="${id}">Load older</button></div>` : '');

  // ── Drawer ───────────────────────────────────────────────────────────────
  function openDrawer(title, html) { $('drawer-title').textContent = title; $('drawer-body').innerHTML = html; $('drawer').classList.remove('hidden'); }
  function closeDrawer() { $('drawer').classList.add('hidden'); $('tip').classList.add('hidden'); }
  async function act(fn, ok) { try { await fn(); toast(ok); render(false); } catch (e) { toast(e.message, true); } }

  // ── Overview ─────────────────────────────────────────────────────────────
  async function overview(first) {
    const d = await api('/api/admin/live?window=30');
    const c = d.counts || {}, r = d.requests || {}, q = d.queue || {}, p = d.process || {};
    const errTone = r.errorRate > 5 ? 'bad' : r.errorRate > 1 ? 'warn' : '';
    const used = q.slots ? (q.runningNow || 0) / q.slots : 0;
    if (first || !$('ov-kpis')) {
      $('view').innerHTML = `<div id="ov-kpis" class="grid kpis"></div>
        <div class="grid three"><div class="card"><h3>Requests / minute</h3><div id="ov-c1"></div></div>
        <div class="card"><h3>Failed requests / minute</h3><div id="ov-c2"></div></div>
        <div class="card"><h3>p95 latency</h3><div id="ov-c3"></div></div></div>
        <div class="grid two"><div class="card"><h3>Execution queue <a href="#queue" class="small">Open</a></h3><div id="ov-queue"></div></div>
        <div class="card"><h3>This server instance</h3><div id="ov-proc"></div></div></div>
        <div class="card"><h3>Warm instances (last 10 min)</h3><div id="ov-inst"></div></div>
        <div class="card"><h3>Busiest endpoints (30 min)</h3><div id="ov-routes"></div></div>`;
    }
    slot('ov-kpis', [
      kpi('Online users', num(c.onlineUsers), `${num(c.activeSessions)} active sessions`),
      kpi('Registered users', num(c.users), `+${num(c.newUsers24h)} in 24h`),
      kpi('Live exams', num(c.liveExams), `${num(c.waitingExams)} waiting · ${num(c.examRooms)} total`),
      kpi('Exam students', num(c.examParticipants), 'across all rooms'),
      kpi('Open meetings', num(c.openMeetings), `${num(c.meetingParticipants)} participants`),
      kpi('Jobs running', `${num(q.runningNow)} / ${num(q.slots)}`, `${num(q.queued)} waiting`, used >= 1 ? 'warn' : ''),
      kpi('Oldest waiting job', dur(q.oldestWaitingSeconds), `${num(q.throughputPerMinute, 1)} jobs/min`, q.oldestWaitingSeconds > 60 ? 'warn' : ''),
      kpi('Requests / min', num(r.requestsPerMinute, 1), `${num(r.activeUsers)} users active`),
      kpi('Error rate', `${num(r.errorRate, 2)}%`, `${num(r.errors)} failed · ${num(r.serverErrors)} 5xx`, errTone),
      kpi('Latency p50 / p95', `${ms(r.p50Ms)}`, `p95 ${ms(r.p95Ms)} · p99 ${ms(r.p99Ms)}`),
    ].join(''));
    const tl = r.timeline || [];
    slot('ov-c1', r.available ? lineChart(tl, { key: 'requests', label: 'requests' }) : '<div class="empty">No telemetry</div>');
    slot('ov-c2', r.available ? lineChart(tl, { key: 'errors', label: 'failed', color: 'var(--bad)' }) : '');
    slot('ov-c3', r.available ? lineChart(tl, { key: 'p95', label: 'p95', color: 'var(--info)', fmt: (v) => `${Math.round(v)}ms` }) : '');
    const kinds = Object.entries(q.activeByKind || {});
    slot('ov-queue', `<div style="margin-bottom:10px">${bar(used, used >= 1 ? 'warn' : '')}<div class="small muted" style="margin-top:4px">${num(q.runningNow)} of ${num(q.slots)} slots busy</div></div>` +
      table([{ h: 'Kind', f: (x) => esc(x[0]) }, { h: 'Running', num: 1, f: (x) => num(x[1].running || 0) }, { h: 'Waiting', num: 1, f: (x) => num(x[1].queued || 0) }], kinds, { empty: 'Queue is idle.' }));
    slot('ov-proc', `<dl class="kv">
      <dt>Instance</dt><dd class="mono">${esc(p.instance)} · ${esc(p.region)}</dd><dt>Uptime</dt><dd>${dur(p.uptimeSeconds)}</dd>
      <dt>CPU</dt><dd>${p.cpuPercent === null ? '—' : `${num(p.cpuPercent, 1)}%`} · ${num(p.cpuCount)} cores · load ${p.loadAverage ? p.loadAverage.map((v) => v.toFixed(2)).join(' / ') : '—'}</dd>
      <dt>Memory (RSS)</dt><dd>${bytes(p.rssBytes)}${p.memoryLimitMb ? ` of ${p.memoryLimitMb} MB` : ''} · host free ${bytes(p.memoryAvailableBytes)} / ${bytes(p.memoryTotalBytes)}</dd>
      <dt>Served</dt><dd>${num(p.requestsServed)} requests · ${num(p.errorsServed)} errors · avg ${ms(p.avgMs)}</dd>
      <dt>Threads</dt><dd>${num(p.threads)}</dd><dt>Runtime</dt><dd class="small">Python ${esc(p.python)} · ${esc(p.platform)}</dd></dl>`);
    slot('ov-inst', table([
      { h: 'Instance', f: (i) => `<span class="mono">${esc(i._id || i.instance)}</span>` }, { h: 'Region', f: (i) => esc(i.region) },
      { h: 'Uptime', f: (i) => dur(i.uptimeSeconds) }, { h: 'CPU', num: 1, f: (i) => (i.cpuPercent === null ? '—' : `${num(i.cpuPercent, 1)}%`) },
      { h: 'Memory', num: 1, f: (i) => bytes(i.rssBytes) }, { h: 'Requests', num: 1, f: (i) => num(i.requestsServed) },
      { h: 'Errors', num: 1, f: (i) => num(i.errorsServed) }, { h: 'Avg', num: 1, f: (i) => ms(i.avgMs) }, { h: 'Last seen', f: (i) => ago(i.lastSeen) },
    ], d.instances || [], { empty: 'No instance heartbeats yet.' }));
    slot('ov-routes', routesTable(r.routes || []));
  }
  const routesTable = (rows) => table([
    { h: 'Endpoint', f: (x) => `<span class="mono">${esc(x.route)}</span>` }, { h: 'Requests', num: 1, f: (x) => num(x.count) },
    { h: 'Failed', num: 1, f: (x) => (x.errors ? `<span style="color:var(--bad)">${num(x.errors)}</span>` : '0') },
    { h: 'Avg', num: 1, f: (x) => ms(x.avgMs) }, { h: 'p95', num: 1, f: (x) => ms(x.p95Ms) }, { h: 'Max', num: 1, f: (x) => ms(x.maxMs) },
  ], rows, { empty: 'No requests in this window.' });

  // ── Users ────────────────────────────────────────────────────────────────
  async function users(first) {
    if (first || !$('u-list')) {
      $('view').innerHTML = `<div class="toolbar"><input id="u-q" class="grow" placeholder="Search name, email, college, phone" value="${esc(S.filters.uq || '')}">
        <select id="u-status"><option value="">All statuses</option><option value="active">Active</option><option value="suspended">Suspended</option></select>
        <span id="u-count" class="muted small"></span></div><div id="u-list"></div><div id="u-more" style="text-align:center"></div>`;
      let t; $('u-q').addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { S.filters.uq = $('u-q').value; users(true); }, 300); });
      $('u-status').value = S.filters.ustatus || '';
      $('u-status').addEventListener('change', () => { S.filters.ustatus = $('u-status').value; users(true); });
      S.users = []; S.userCursor = null;
    }
    const qs = new URLSearchParams({ limit: 100, q: S.filters.uq || '', status: S.filters.ustatus || '' });
    if (S.userCursor) qs.set('cursor', S.userCursor);
    const d = await api(`/api/admin/users?${qs}`);
    S.users = (S.users || []).concat(d.items || []);
    S.userCursor = d.meta && d.meta.nextCursor;
    $('u-count').textContent = `${num(S.users.length)} shown of ${num(d.meta && d.meta.total)}`;
    slot('u-list', table([
      { h: '', f: (u) => (u.avatar ? `<img class="avatar" src="${esc(u.avatar)}" alt="" loading="lazy">` : '<span class="avatar" style="display:inline-block"></span>') },
      { h: 'Name', f: (u) => `<b>${esc(dash(u.name))}</b><div class="small muted">${esc(u.email)}</div>` },
      { h: 'Status', f: (u) => `${pill(u.online ? 'online' : 'offline', u.online ? 'good' : '')} ${u.status && u.status !== 'active' ? pill(u.status, 'warn') : ''}` },
      { h: 'College', f: (u) => esc(dash(u.college)) }, { h: 'Provider', f: (u) => esc(dash(u.provider || u.authProvider)) },
      { h: 'Verified', f: (u) => (u.emailVerified ? pill('yes', 'good') : pill('no')) },
      { h: 'Sessions', num: 1, f: (u) => num(u.activeSessions) }, { h: 'Requests 7d', num: 1, f: (u) => num(u.requests7d) },
      { h: 'Failed 7d', num: 1, f: (u) => (u.failed7d ? `<span style="color:var(--bad)">${num(u.failed7d)}</span>` : '0') },
      { h: 'Last seen', f: (u) => ago(u.lastSeenAt || u.lastRequestAt) }, { h: 'Joined', f: (u) => when(u.createdAt) },
    ], S.users, { onClick: true, empty: 'No users match.' }));
    bindRows('u-list', S.users, (u) => openUser(u.id));
    slot('u-more', S.userCursor ? '<button id="u-load" class="btn">Load more</button>' : '');
    if (S.userCursor) $('u-load').addEventListener('click', () => users(false));
  }
  async function openUser(id) {
    openDrawer('User', '<div class="empty">Loading…</div>');
    const d = await api(`/api/admin/users/${encodeURIComponent(id)}`);
    const u = d.user || {}, a = d.activity || {};
    const profile = Object.entries(u).filter(([k]) => !['avatar', 'cover'].includes(k));
    $('drawer-title').textContent = u.name || u.email || 'User';
    $('drawer-body').innerHTML = `
      <div class="card" style="display:flex;gap:16px;align-items:center;flex-wrap:wrap">
        ${u.avatar ? `<img src="${esc(u.avatar)}" alt="" style="width:72px;height:72px;border-radius:50%;object-fit:cover">` : ''}
        <div style="flex:1;min-width:200px"><div style="font-size:18px;font-weight:600">${esc(u.name)}</div><div class="muted">${esc(u.email)}</div>
          <div class="small" style="margin-top:4px">${pill(u.status || 'active', tone(u.status || 'active'))} ${num(a.totals && a.totals.requests7d)} requests / 7d · ${num(a.totals && a.totals.failed7d)} failed</div></div>
        <div class="toolbar"><button class="btn small" id="ua-signout">Sign out everywhere</button>
          <button class="btn small" id="ua-status">${u.status === 'suspended' ? 'Reactivate' : 'Suspend'}</button>
          <button class="btn small danger" id="ua-delete">Delete user</button></div></div>
      ${tabs('user-tabs', [['profile', 'Profile'], ['exams', `Exams (${(d.examsHosted || []).length + (d.examsJoined || []).length})`], ['meetings', `Meetings (${(d.meetingsHosted || []).length})`],
        ['jobs', `Jobs (${(d.jobs || []).length})`], ['failed', `Failed requests (${(a.failed || []).length})`], ['requests', 'Recent requests'], ['sessions', `Sessions (${(d.sessions || []).length})`], ['auth', 'Auth events']], (t) => {
        if (t === 'profile') return `<dl class="kv">${profile.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${typeof v === 'object' && v !== null ? json(v) : esc(dash(v))}</dd>`).join('')}</dl>${(d.identities || []).length ? `<h4>Linked identities</h4>${json(d.identities)}` : ''}`;
        if (t === 'exams') return `<h4>Hosted</h4>${table([{ h: 'Room', f: (r) => `<a href="#" data-exam="${esc(r.id)}">${esc(r.id)}</a>` }, { h: 'Title', f: (r) => esc(r.title) }, { h: 'Status', f: (r) => pill(r.status, tone(r.status)) }, { h: 'Created', f: (r) => when(r.createdAt) }], d.examsHosted || [], { empty: 'None' })}
          <h4>Joined as student</h4>${table([{ h: 'Room', f: (r) => `<a href="#" data-exam="${esc(r.roomId)}">${esc(r.roomId)}</a>` }, { h: 'Name / Roll', f: (r) => `${esc(r.name)} · ${esc(r.rollNo)}` }, { h: 'Score', num: 1, f: (r) => esc(dash(r.score)) }, { h: 'Answered', num: 1, f: (r) => num(r.answered) }, { h: 'State', f: (r) => (r.kicked ? pill('removed', 'bad') : r.finished ? pill('finished') : pill('in exam', 'good')) }], d.examsJoined || [], { empty: 'None' })}`;
        if (t === 'meetings') return table([{ h: 'Room', f: (m) => esc(m.id) }, { h: 'Title', f: (m) => esc(m.title) }, { h: 'Open', f: (m) => pill(m.isOpen ? 'open' : 'closed', m.isOpen ? 'good' : '') }, { h: 'Created', f: (m) => when(m.createdAt) }], d.meetingsHosted || [], { empty: 'None' });
        if (t === 'jobs') return jobsTable(d.jobs || []);
        if (t === 'failed') return requestLog(a.failed || []);
        if (t === 'requests') return requestLog(a.recent || []);
        if (t === 'sessions') return table([{ h: 'Created', f: (s) => when(s.createdAt) }, { h: 'Last seen', f: (s) => ago(s.lastSeenAt) }, { h: 'Expires', f: (s) => when(s.expiresAt) }, { h: 'Details', wrap: 1, f: (s) => `<span class="small muted">${esc(s.userAgent || s.ip || '')}</span>` }], d.sessions || [], { empty: 'No sessions' });
        return table([{ h: 'When', f: (e) => when(e.createdAt) }, { h: 'Event', f: (e) => esc(e.type || e.event || e.action) }, { h: 'Outcome', f: (e) => esc(dash(e.outcome || e.status)) }, { h: 'Detail', wrap: 1, f: (e) => `<span class="small mono">${esc(JSON.stringify(e).slice(0, 300))}</span>` }], d.authEvents || [], { empty: 'No events' });
      })}`;
    $('drawer-body').onclick = (e) => { const a2 = e.target.closest('[data-exam]'); if (a2) { e.preventDefault(); openExam(a2.dataset.exam); } const j = e.target.closest('[data-job]'); if (j) { e.preventDefault(); openJob(j.dataset.job); } };
    $('ua-signout').onclick = () => act(() => api(`/api/admin/users/${id}/sign-out`, { method: 'POST' }), 'Signed out');
    $('ua-status').onclick = () => act(() => api(`/api/admin/users/${id}/status`, { method: 'POST', body: JSON.stringify({ status: u.status === 'suspended' ? 'active' : 'suspended' }) }), 'Status updated').then(() => openUser(id));
    $('ua-delete').onclick = () => { if (confirm(`Permanently delete ${u.email}?`)) act(() => api(`/api/admin/users/${id}`, { method: 'DELETE' }), 'User deleted').then(closeDrawer); };
  }
  const requestLog = (rows) => table([
    { h: 'When', f: (r) => when(r.at) }, { h: 'Status', f: (r) => pill(r.status, r.status >= 500 ? 'bad' : r.status >= 400 ? 'warn' : 'good') },
    { h: 'Request', f: (r) => `<span class="mono">${esc(r.method)} ${esc(r.path)}</span>` }, { h: 'Time', num: 1, f: (r) => ms(r.ms) },
    { h: 'User', f: (r) => (r.userId ? `<a href="#" data-user="${esc(r.userId)}">${esc(r.email || r.userId)}</a>` : `<span class="muted">anonymous · ${esc(r.ip)}</span>`) },
    { h: 'Error', wrap: 1, f: (r) => `<span class="small">${esc(r.error || '')}</span>` },
  ], rows, { empty: 'No requests.' });
  const jobsTable = (rows) => table([
    { h: 'Job', f: (j) => `<a href="#" data-job="${esc(j.id)}" class="mono">${esc(j.id.slice(0, 14))}</a>` }, { h: 'Kind', f: (j) => esc(j.kind) },
    { h: 'Status', f: (j) => pill(j.status, tone(j.status)) }, { h: 'Language', f: (j) => esc(dash((j.meta || {}).language)) },
    { h: 'Room', f: (j) => esc(dash((j.meta || {}).roomId)) }, { h: 'Owner', f: (j) => `<span class="small">${esc(j.owner)}</span>` },
    { h: 'Wait', num: 1, f: (j) => ms(j.waitMs) }, { h: 'Run', num: 1, f: (j) => ms(j.runMs) }, { h: 'Tries', num: 1, f: (j) => num(j.attempts) },
    { h: 'Created', f: (j) => ago(j.createdAt) }, { h: 'Error', wrap: 1, f: (j) => `<span class="small" style="color:var(--bad)">${esc(j.error || j.lastError || '')}</span>` },
  ], rows, { empty: 'No jobs.' });

  // ── Exams ────────────────────────────────────────────────────────────────
  async function exams(first) {
    if (first || !$('e-list')) {
      $('view').innerHTML = `<div class="toolbar"><select id="e-status"><option value="active">Active (live + waiting)</option><option value="live">Live</option><option value="waiting">Waiting</option><option value="ended">Ended</option><option value="">All</option></select><span id="e-count" class="muted small"></span></div><div id="e-list"></div>`;
      $('e-status').value = S.filters.estatus ?? 'active';
      $('e-status').addEventListener('change', () => { S.filters.estatus = $('e-status').value; exams(true); });
    }
    const fetchPage = async (before) => {
      const d = await api(`/api/admin/exams?status=${encodeURIComponent(S.filters.estatus ?? 'active')}&limit=50${before ? `&before=${encodeURIComponent(before)}` : ''}`);
      return { items: d.items || [], next: d.meta && d.meta.hasMore ? d.meta.nextBefore : null };
    };
    const render = (st) => {
    const rows = st.items;
    $('e-count').textContent = `${rows.length} rooms${st.next ? ' (more available)' : ''}`;
    slot('e-list', table([
      { h: 'Room', f: (r) => `<span class="mono">${esc(r.id)}</span>` }, { h: 'Title', f: (r) => `<b>${esc(r.title)}</b>` },
      { h: 'Status', f: (r) => pill(r.status, tone(r.status)) }, { h: 'Mentor', f: (r) => esc(r.mentor.name || r.mentor.email || r.mentorId) },
      { h: 'Students', num: 1, f: (r) => num(r.participantCount) }, { h: 'Answers', num: 1, f: (r) => num(r.submissions) },
      { h: 'Removed', num: 1, f: (r) => num(r.kicked) }, { h: 'Questions', f: (r) => `${num(r.questionCount)} <span class="small muted">${esc(r.questionTypes.join(', '))}</span>` },
      { h: 'Duration', num: 1, f: (r) => `${esc(dash(r.duration))} min` }, { h: 'Started', f: (r) => when(r.startedAt) }, { h: 'Created', f: (r) => when(r.createdAt) },
      { h: 'Proctoring', f: (r) => `${r.fullscreenMode ? pill('fullscreen', 'info') : ''} ${r.blockCopyPaste ? pill('no paste', 'info') : ''}` },
    ], rows, { onClick: true, empty: 'No exam rooms in this state.' }) + moreButton('e-more', st));
    bindRows('e-list', rows, (r) => openExam(r.id));
    if ($('e-more')) $('e-more').onclick = () => loadMore('exams', fetchPage, render).catch((e) => toast(e.message, true));
    };
    await pagedList('exams', fetchPage, render, { reset: first });
  }
  async function openExam(id, page = 1, q = '') {
    if (page === 1 && !q) openDrawer(`Exam ${id}`, '<div class="empty">Loading…</div>');
    const d = await api(`/api/admin/exams/${encodeURIComponent(id)}?page=${page}&limit=25&q=${encodeURIComponent(q)}`);
    const pg = d.participantPage || { page: 1, pages: 1, total: (d.participants || []).length };
    const r = d.room || {}, t = d.telemetry || {};
    $('drawer-title').textContent = `${r.title || 'Exam'} · ${id}`;
    const qmap = Object.fromEntries((d.questions || []).map((q) => [String(q.id), q]));
    $('drawer-body').innerHTML = `
      <div class="grid kpis">${[kpi('Status', pill(r.status, tone(r.status))), kpi('Students', num(t.participants), `${num(t.finished)} finished · ${num(t.kicked)} removed`),
        kpi('Submissions', num(t.submissionCount)), kpi('Average score', num(t.averageScore, 2)), kpi('Flagged', num(t.flagged), `${num(t.fullscreenExits)} fullscreen exits · ${num(t.copyPasteAttempts)} paste attempts`, t.flagged ? 'warn' : ''),
        kpi('Questions', num((d.questions || []).length)), kpi('Media files', num((d.media || []).length)), kpi('Jobs', num((d.jobs || []).length))].join('')}</div>
      <div class="toolbar"><span class="muted small">Mentor: ${esc(d.mentor.name || '')} ${esc(d.mentor.email || r.mentorId || '')}</span><span class="grow"></span>
        <button class="btn small" id="ex-end">End exam</button><button class="btn small danger" id="ex-del">Delete exam</button></div>
      ${tabs('exam-tabs', [['students', 'Students & code'], ['questions', 'Questions'], ['media', 'Media'], ['datasets', 'Datasets'], ['jobs', 'Execution jobs'], ['audit', 'Paper audit'], ['room', 'Room settings']], (tab) => {
        if (tab === 'students') {
          const pager = `<div class="toolbar" style="margin-bottom:8px"><input id="ex-q" placeholder="Search name or roll no" value="${esc(q)}">
            <span class="muted small grow">${num(pg.total)} students · page ${pg.page} of ${pg.pages}</span>
            <button class="btn small" id="ex-prev" ${pg.page <= 1 ? 'disabled' : ''}>‹ Prev</button><button class="btn small" id="ex-next" ${pg.page >= pg.pages ? 'disabled' : ''}>Next ›</button></div>`;
          setTimeout(() => {
            if ($('ex-prev')) $('ex-prev').onclick = () => openExam(id, pg.page - 1, q).catch((e) => toast(e.message, true));
            if ($('ex-next')) $('ex-next').onclick = () => openExam(id, pg.page + 1, q).catch((e) => toast(e.message, true));
            if ($('ex-q')) $('ex-q').onchange = () => openExam(id, 1, $('ex-q').value).catch((e) => toast(e.message, true));
          }, 0);
          if (!(d.participants || []).length) return pager + '<div class="empty">No students match.</div>';
          return pager + d.participants.map((p) => `<details><summary><b>${esc(p.name)}</b> <span class="muted">${esc(p.rollNo || '')} ${esc(p.branch || '')} ${esc(p.section || '')}</span>
              ${pill(`score ${dash(p.score)}`, 'info')} ${pill(`${num(p.submissionCount)} answers`)} ${p.kicked ? pill('removed', 'bad') : p.finished ? pill('finished') : pill('writing', 'good')}
              ${(p.fullscreenExits || p.copyPasteAttempts) ? pill(`${num(p.fullscreenExits || 0)} exits · ${num(p.copyPasteAttempts || 0)} pastes`, 'warn') : ''}</summary><div class="inner">
              <dl class="kv">${Object.entries(p).filter(([k]) => !['submissions'].includes(k)).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${typeof v === 'object' && v !== null ? esc(JSON.stringify(v)) : esc(dash(v))}</dd>`).join('')}</dl>
              ${(p.submissions || []).map((s) => `<details><summary>${esc(s.questionTitle)} ${pill(s.language || (qmap[s.questionId] || {}).type || 'answer', 'info')}
                ${pill(`${dash(s.score)} / ${dash((qmap[s.questionId] || {}).marks)}`, s.allPassed || s.correct ? 'good' : 'warn')}
                ${s.passedCount !== undefined ? pill(`${s.passedCount} passed`) : ''} <span class="small muted">${when(s.submittedAt)}</span></summary><div class="inner">
                ${s.code !== undefined ? `<pre class="code">${esc(s.code)}</pre>` : ''}${s.query !== undefined ? `<pre class="code">${esc(s.query)}</pre>` : ''}
                ${s.answer !== undefined ? `<pre class="code">${esc(typeof s.answer === 'string' ? s.answer : JSON.stringify(s.answer, null, 2))}</pre>` : ''}
                <details><summary class="small">Full record</summary><div class="inner">${json(s)}</div></details></div></details>`).join('') || '<div class="muted small">No answers yet.</div>'}
            </div></details>`).join('');
        }
        if (tab === 'questions') return (d.questions || []).map((q) => `<details><summary><b>${esc(q.title || q.name || q.id)}</b> ${pill(q.type, 'info')} ${pill(`${dash(q.marks)} marks`)} ${q.allowedLanguages ? `<span class="small muted">${esc(q.allowedLanguages.join(', '))}</span>` : ''}</summary><div class="inner">${json(q)}${d.frozenAnswers && d.frozenAnswers[q.id] ? `<h4>Frozen answer</h4>${json(d.frozenAnswers[q.id])}` : ''}</div></details>`).join('') || '<div class="empty">No questions.</div>';
        if (tab === 'media') return (d.media || []).length ? `<div class="media">${d.media.map((m) => `<figure>${String(m.contentType).startsWith('video/') ? `<video src="${esc(m.url)}" controls preload="metadata"></video>` : String(m.contentType).startsWith('image/') ? `<a href="${esc(m.url)}" target="_blank" rel="noopener"><img src="${esc(m.url)}" alt="" loading="lazy"></a>` : `<a href="${esc(m.url)}" target="_blank" rel="noopener">Open file</a>`}
            <figcaption><b>${esc(m.filename)}</b><div class="muted">${esc(m.questionTitle)} · ${bytes(m.size)} · ${esc(m.contentType)}</div></figcaption></figure>`).join('')}</div>` : '<div class="empty">No media uploaded.</div>';
        if (tab === 'datasets') return (d.datasets || []).map((ds) => `<details><summary><b>${esc(ds.name || ds.id)}</b> ${pill(`${num(ds.docCount)} documents`)}</summary><div class="inner">${json({ ...ds, sample: undefined })}<h4>First ${ds.sample.length} documents</h4>${json(ds.sample)}</div></details>`).join('') || '<div class="empty">No datasets.</div>';
        if (tab === 'jobs') return jobsTable(d.jobs || []);
        if (tab === 'audit') return (r.paperAudit || []).length ? json(r.paperAudit) : '<div class="empty">No paper changes recorded.</div>';
        return json({ ...r, paperAudit: undefined });
      })}`;
    $('drawer-body').onclick = (e) => { const j = e.target.closest('[data-job]'); if (j) { e.preventDefault(); openJob(j.dataset.job); } };
    $('ex-end').onclick = () => { if (confirm('End this exam for everyone now?')) act(() => api(`/api/admin/exams/${id}/complete`, { method: 'POST' }), 'Exam ended').then(() => openExam(id)); };
    $('ex-del').onclick = () => { if (confirm('Permanently delete this exam, its submissions and media?')) act(() => api(`/api/admin/exams/${id}`, { method: 'DELETE' }), 'Exam deleted').then(closeDrawer); };
  }

  // ── Meetings ─────────────────────────────────────────────────────────────
  async function meetings(first) {
    if (first || !$('m-list')) {
      $('view').innerHTML = `<div class="toolbar"><select id="m-status"><option value="open">Open</option><option value="closed">Closed</option><option value="">All</option></select><span id="m-count" class="muted small"></span></div><div id="m-list"></div>`;
      $('m-status').value = S.filters.mstatus ?? 'open';
      $('m-status').addEventListener('change', () => { S.filters.mstatus = $('m-status').value; meetings(true); });
    }
    const fetchPage = async (before) => {
      const d = await api(`/api/admin/meetings?status=${encodeURIComponent(S.filters.mstatus ?? 'open')}&limit=50${before ? `&before=${encodeURIComponent(before)}` : ''}`);
      return { items: d.items || [], next: d.meta && d.meta.hasMore ? d.meta.nextBefore : null };
    };
    const render = (st) => {
    const rows = st.items;
    $('m-count').textContent = `${rows.length} rooms${st.next ? ' (more available)' : ''}`;
    slot('m-list', table([
      { h: 'Room', f: (m) => `<span class="mono">${esc(m.id)}</span>` }, { h: 'Title', f: (m) => `<b>${esc(m.title)}</b>` },
      { h: 'State', f: (m) => pill(m.isOpen ? 'open' : 'closed', m.isOpen ? 'good' : '') }, { h: 'Host', f: (m) => esc(m.hostName || m.owner.name || m.owner.email || m.ownerAccountId) },
      { h: 'Participants', num: 1, f: (m) => num(m.participantCount) }, { h: 'Who', wrap: 1, f: (m) => `<span class="small">${esc(m.participants.map((p) => p.name || p.displayName || p.peerId).join(', '))}</span>` },
      { h: 'Last active', f: (m) => ago(m.activeAt) }, { h: 'Created', f: (m) => when(m.createdAt) },
    ], rows, { onClick: true, empty: 'No meeting rooms in this state.' }) + moreButton('m-more', st));
    bindRows('m-list', rows, (m) => openMeeting(m.id));
    if ($('m-more')) $('m-more').onclick = () => loadMore('meetings', fetchPage, render).catch((e) => toast(e.message, true));
    };
    await pagedList('meetings', fetchPage, render, { reset: first });
  }
  async function openMeeting(id) {
    openDrawer(`Meeting ${id}`, '<div class="empty">Loading…</div>');
    const d = await api(`/api/admin/meetings/${encodeURIComponent(id)}`);
    const r = d.room || {};
    $('drawer-title').textContent = `${r.roomTitle || 'Meeting'} · ${id}`;
    $('drawer-body').innerHTML = `<div class="grid kpis">${[kpi('State', pill(r.isOpen ? 'open' : 'closed', r.isOpen ? 'good' : '')), kpi('Participants', num((d.participants || []).length)), kpi('Events', num((d.events || []).length)), kpi('Created', `<span style="font-size:14px">${when(r.createdAt)}</span>`)].join('')}</div>
      <div class="toolbar"><span class="muted small">Owner: ${esc(d.owner.name || '')} ${esc(d.owner.email || r.ownerAccountId || '')}</span><span class="grow"></span><button class="btn small" id="mt-end">End meeting</button><button class="btn small danger" id="mt-del">Delete</button></div>
      ${tabs('meet-tabs', [['people', 'Participants'], ['events', 'Activity'], ['room', 'Room record']], (t) => {
        if (t === 'people') return table([{ h: 'Name', f: (p) => `<b>${esc(p.name || p.displayName || '')}</b>` }, { h: 'Account', f: (p) => esc(p.account.email || p.accountId || '—') }, { h: 'Role', f: (p) => (p.isHost ? pill('host', 'info') : 'guest') }, { h: 'Peer', f: (p) => `<span class="mono small">${esc(p.peerId)}</span>` }, { h: 'Joined', f: (p) => when(p.joinedAt) }, { h: 'Last seen', f: (p) => ago(p.lastSeen || p.lastSeenAt) }, { h: 'State', wrap: 1, f: (p) => `<span class="small mono">${esc(JSON.stringify(Object.fromEntries(Object.entries(p).filter(([k]) => !['name', 'displayName', 'account', 'peerId'].includes(k)))).slice(0, 220))}</span>` }], d.participants || [], { empty: 'Nobody in the room.' });
        if (t === 'events') return table([{ h: 'When', f: (e) => when(e.at || e.createdAt || e.ts) }, { h: 'Type', f: (e) => esc(e.type || e.event) }, { h: 'Peer', f: (e) => `<span class="mono small">${esc(e.peerId || '')}</span>` }, { h: 'Payload', wrap: 1, f: (e) => `<span class="small mono">${esc(JSON.stringify(e.payload || e).slice(0, 300))}</span>` }], [...(d.events || [])].reverse(), { empty: 'No activity recorded.' });
        return json(r);
      })}`;
    $('mt-end').onclick = () => act(() => api(`/api/admin/meetings/${id}/complete`, { method: 'POST' }), 'Meeting ended').then(() => openMeeting(id));
    $('mt-del').onclick = () => { if (confirm('Delete this meeting room?')) act(() => api(`/api/admin/meetings/${id}`, { method: 'DELETE' }), 'Meeting deleted').then(closeDrawer); };
  }

  // ── Queue ────────────────────────────────────────────────────────────────
  async function queue(first) {
    if (first || !$('q-jobs')) {
      $('view').innerHTML = `<div class="card"><h3>Live queue settings <span class="small" id="qs-source"></span></h3>
        <form id="qs-form" class="toolbar">
          <label class="small muted">Slots (jobs at once) <input id="qs-slots" type="number" min="1" max="200" style="width:90px"></label>
          <label class="small muted">Lease seconds <input id="qs-lease" type="number" min="30" max="600" style="width:90px"></label>
          <label class="small muted">Max tries <input id="qs-tries" type="number" min="1" max="10" style="width:70px"></label>
          <label class="toggle small"><input id="qs-enabled" type="checkbox"> Queue on</label>
          <button class="btn primary small" type="submit">Apply</button><button class="btn small" type="button" id="qs-reset">Reset to defaults</button>
          <span class="small muted grow">Applies to every server instance within ~10 seconds. No redeploy.</span></form></div>
        <div class="card"><h3>Rate limits (token bucket) <span class="small" id="rl-source"></span></h3>
          <p class="small muted" style="margin-top:0">Each user (workspace) or each exam student gets a bucket of <b>burst</b> requests that refills one token every <b>refill</b> seconds. When empty, the request is refused with a countdown. Changes apply everywhere within ~10 seconds.</p>
          <form id="rl-form"><div id="rl-rules"></div>
          <div class="toolbar" style="margin-top:10px"><label class="toggle small"><input id="rl-enabled" type="checkbox"> Rate limiting on</label>
          <button class="btn primary small" type="submit">Apply limits</button><button class="btn small" type="button" id="rl-reset">Reset to defaults</button></div></form>
          <h3 style="margin-top:16px">Blocked in the last hour</h3><div id="rl-blocked"></div></div>
        <div id="q-kpis" class="grid kpis"></div><div class="grid two"><div class="card"><h3>Waiting and running, by kind</h3><div id="q-kinds"></div></div><div class="card"><h3>Finished in the last hour</h3><div id="q-recent"></div></div></div>
        <div class="toolbar"><select id="q-status"><option value="">All jobs</option><option value="queued">Waiting</option><option value="running">Running</option><option value="done">Done</option><option value="failed">Failed</option><option value="superseded">Superseded</option></select>
        <span class="grow"></span><button id="q-drain" class="btn small">Run waiting jobs now</button></div><div id="q-jobs"></div>`;
      $('q-status').value = S.filters.qstatus || '';
      $('q-status').addEventListener('change', () => { S.filters.qstatus = $('q-status').value; queue(true); });
      const loadSettings = async () => {
        const qs = (await api('/api/admin/queue/settings')).settings;
        $('qs-slots').value = qs.slots; $('qs-lease').value = qs.leaseSeconds; $('qs-tries').value = qs.maxAttempts; $('qs-enabled').checked = qs.enabled;
        $('qs-source').textContent = qs.updatedBy ? `last changed by ${qs.updatedBy} ${ago(qs.updatedAt)}` : 'using deployment defaults';
      };
      loadSettings().catch((e) => toast(e.message, true));
      const RULE_NAMES = { 'workspace.run': 'Workspace · Run code', 'workspace.query': 'Workspace · MongoDB / SQL query', 'exam.run': 'Exam · Run / custom check / dry run', 'exam.query': 'Exam · MongoDB / SQL query', 'exam.submit': 'Exam · graded Submit' };
      const loadLimits = async () => {
        const rl = await api('/api/admin/rate-limits');
        $('rl-enabled').checked = rl.enabled;
        $('rl-source').textContent = rl.updatedBy ? `last changed by ${rl.updatedBy} ${ago(rl.updatedAt)}` : 'using defaults';
        $('rl-rules').innerHTML = table([
          { h: 'Action', f: ([k]) => `${esc(RULE_NAMES[k] || k)} <span class="small muted mono">${esc(k)}</span>` },
          { h: 'Burst', f: ([k, r]) => `<input type="number" min="1" max="100" data-rule="${esc(k)}" data-field="burst" value="${r.burst}" style="width:80px">` },
          { h: 'Refill (s per token)', f: ([k, r]) => `<input type="number" min="0.5" max="600" step="0.5" data-rule="${esc(k)}" data-field="every" value="${r.every}" style="width:90px">` },
          { h: 'Sustained rate', f: ([, r]) => `${num(60 / r.every, 1)} / min` },
          { h: '', f: ([, r]) => (r.custom ? pill('custom', 'info') : '') },
        ], Object.entries(rl.rules || {}));
        $('rl-blocked').innerHTML = table([
          { h: 'User', f: (b) => (b.userId ? `<a href="#" data-user="${esc(b.userId)}">${esc(b.email || b.userId)}</a>` : '<span class="muted">anonymous</span>') },
          { h: 'Endpoint', f: (b) => `<span class="mono">${esc(b.route)}</span>` }, { h: 'Blocked', num: 1, f: (b) => num(b.count) }, { h: 'Last', f: (b) => ago(b.last) },
        ], rl.blockedLastHour || [], { empty: 'Nobody was rate-limited in the last hour.' });
      };
      loadLimits().catch((e) => toast(e.message, true));
      $('rl-form').addEventListener('submit', (e) => {
        e.preventDefault();
        const rules = {};
        $('rl-rules').querySelectorAll('input[data-rule]').forEach((i) => { (rules[i.dataset.rule] = rules[i.dataset.rule] || {})[i.dataset.field] = Number(i.value); });
        act(() => api('/api/admin/rate-limits', { method: 'POST', body: JSON.stringify({ enabled: $('rl-enabled').checked, rules }) }), 'Rate limits applied').then(loadLimits);
      });
      $('rl-reset').onclick = () => act(() => api('/api/admin/rate-limits', { method: 'POST', body: JSON.stringify({ enabled: true, rules: Object.fromEntries(Object.keys(RULE_NAMES).map((k) => [k, null])) }) }), 'Back to defaults').then(loadLimits);
      $('view').addEventListener('click', (e) => { const u = e.target.closest('[data-user]'); if (u && u.dataset.user) { e.preventDefault(); openUser(u.dataset.user); } });
      $('qs-form').addEventListener('submit', (e) => {
        e.preventDefault();
        const body = { slots: Number($('qs-slots').value), leaseSeconds: Number($('qs-lease').value), maxAttempts: Number($('qs-tries').value), enabled: $('qs-enabled').checked };
        if (!body.enabled && !confirm('Turn the queue off? Every run will execute immediately with no limit.')) return;
        act(() => api('/api/admin/queue/settings', { method: 'POST', body: JSON.stringify(body) }), 'Queue settings applied').then(loadSettings);
      });
      $('qs-reset').onclick = () => act(() => api('/api/admin/queue/settings', { method: 'POST', body: JSON.stringify({ slots: null, leaseSeconds: null, maxAttempts: null, enabled: null }) }), 'Back to defaults').then(loadSettings);
      $('q-drain').onclick = () => act(() => api('/api/admin/queue/drain', { method: 'POST' }), 'Drain started');
      $('q-jobs').addEventListener('click', (e) => { const j = e.target.closest('[data-job]'); if (j) { e.preventDefault(); openJob(j.dataset.job); } });
    }
    const d = await api(`/api/admin/queue?window=60&limit=50&status=${encodeURIComponent(S.filters.qstatus || '')}`);
    const s = d.stats || {}, bs = s.byStatus || {};
    slot('q-kpis', [kpi('Slots busy', `${num(s.runningNow)} / ${num(s.slots)}`, bar((s.runningNow || 0) / Math.max(1, s.slots || 1))), kpi('Waiting', num(s.queued), `oldest ${dur(s.oldestWaitingSeconds)}`, s.queued > 50 ? 'warn' : ''),
      kpi('Throughput', `${num(s.throughputPerMinute, 1)}/min`, `${num(s.finishedInWindow)} in ${s.windowMinutes} min`), kpi('Done (kept 3 days)', num(bs.done)), kpi('Failed', num(bs.failed), '', bs.failed ? 'bad' : ''), kpi('Superseded', num(bs.superseded)),
      kpi('Queue', d.enabled ? pill('enabled', 'good') : pill('disabled', 'warn'), `lease ${s.settings && s.settings.leaseSeconds}s · ${s.settings && s.settings.maxAttempts} tries`)].join(''));
    slot('q-kinds', table([{ h: 'Kind', f: (x) => esc(x[0]) }, { h: 'Running', num: 1, f: (x) => num(x[1].running || 0) }, { h: 'Waiting', num: 1, f: (x) => num(x[1].queued || 0) }], Object.entries(s.activeByKind || {}), { empty: 'Queue is idle.' }));
    slot('q-recent', table([{ h: 'Kind', f: (x) => esc(x.kind) }, { h: 'Status', f: (x) => pill(x.status, tone(x.status)) }, { h: 'Count', num: 1, f: (x) => num(x.count) }, { h: 'Avg wait', num: 1, f: (x) => ms(x.avgWaitMs) }, { h: 'Max wait', num: 1, f: (x) => ms(x.maxWaitMs) }, { h: 'Avg run', num: 1, f: (x) => ms(x.avgRunMs) }, { h: 'Max run', num: 1, f: (x) => ms(x.maxRunMs) }], s.recent || [], { empty: 'Nothing finished in this window.' }));
    const fetchJobs = async (before) => {
      if (!before) return { items: d.jobs || [], next: d.hasMore ? d.nextBefore : null };
      const more = await api(`/api/admin/queue?window=60&limit=50&status=${encodeURIComponent(S.filters.qstatus || '')}&before=${encodeURIComponent(before)}`);
      return { items: more.jobs || [], next: more.hasMore ? more.nextBefore : null };
    };
    const renderJobs = (st) => {
      slot('q-jobs', jobsTable(st.items) + moreButton('q-more', st));
      if ($('q-more')) $('q-more').onclick = () => loadMore('jobs', fetchJobs, renderJobs).catch((e) => toast(e.message, true));
    };
    await pagedList('jobs', fetchJobs, renderJobs, { reset: first });
  }
  async function openJob(id) {
    openDrawer(`Job ${id}`, '<div class="empty">Loading…</div>');
    const d = await api(`/api/admin/jobs/${encodeURIComponent(id)}`);
    const j = d.job || {}, p = j.payload || {};
    const code = p.code || p.query || (p.body && (p.body.code || p.body.query));
    $('drawer-body').innerHTML = `<div class="grid kpis">${[kpi('Status', pill(j.status, tone(j.status))), kpi('Kind', esc(j.kind)), kpi('Wait', ms(j.waitMs)), kpi('Run', ms(j.runMs)), kpi('Attempts', num(j.attempts))].join('')}</div>
      <div class="toolbar"><span class="muted small">Owner ${esc(j.owner)} · serial ${esc(j.serial)} · created ${when(j.createdAt)}</span><span class="grow"></span>${['failed', 'superseded'].includes(j.status) ? '<button id="jb-retry" class="btn small">Retry</button>' : ''}</div>
      ${j.error || j.lastError ? `<div class="card" style="border-color:#5a2421"><h3>Error</h3><pre class="code">${esc(j.error || j.lastError)}</pre></div>` : ''}
      ${code ? `<div class="card"><h3>Program / query ${esc(p.language || (p.body || {}).language || '')}</h3><pre class="code">${esc(code)}</pre></div>` : ''}
      ${p.stdin || (p.stdins && p.stdins.length) ? `<div class="card"><h3>Input</h3><pre class="code">${esc(p.stdin || JSON.stringify(p.stdins, null, 2))}</pre></div>` : ''}
      <div class="card"><h3>Result</h3>${d.result ? json(d.result) : '<div class="muted">No stored result.</div>'}</div>
      <div class="card"><h3>Job record</h3>${json(j)}</div>`;
    const retry = $('jb-retry'); if (retry) retry.onclick = () => act(() => api(`/api/admin/jobs/${id}/retry`, { method: 'POST' }), 'Job re-queued').then(() => openJob(id));
  }

  // ── Requests ─────────────────────────────────────────────────────────────
  async function requests(first) {
    if (first || !$('r-log')) {
      $('view').innerHTML = `<div id="r-kpis" class="grid kpis"></div><div class="grid three"><div class="card"><h3>Requests / minute (60 min)</h3><div id="r-c1"></div></div><div class="card"><h3>Failed / minute</h3><div id="r-c2"></div></div><div class="card"><h3>Average latency</h3><div id="r-c3"></div></div></div>
        <div class="grid two"><div class="card"><h3>Failed requests by user (24h)</h3><div id="r-users"></div></div><div class="card"><h3>Failed requests by endpoint (24h)</h3><div id="r-routes"></div></div></div>
        <div class="card"><h3>Slowest endpoints (p95)</h3><div id="r-slow"></div></div>
        <div class="toolbar"><select id="r-status"><option value="">All failures</option><option value="5xx">Server errors (5xx)</option><option value="4xx">Client errors (4xx)</option></select>
          <input id="r-path" placeholder="Path contains…"><input id="r-user" placeholder="User id"><select id="r-hours"><option value="1">1 hour</option><option value="24" selected>24 hours</option><option value="168">7 days</option></select></div><div id="r-log"></div>`;
      ['r-status', 'r-path', 'r-user', 'r-hours'].forEach((k) => { const n = $(k); if (S.filters[k]) n.value = S.filters[k]; n.addEventListener('change', () => { S.filters[k] = n.value; requests(true); }); });
      $('view').addEventListener('click', (e) => { const u = e.target.closest('[data-user]'); if (u && u.dataset.user) { e.preventDefault(); openUser(u.dataset.user); } });
    }
    const qs = new URLSearchParams({ window: 60, status: S.filters['r-status'] || '', path: S.filters['r-path'] || '', userId: S.filters['r-user'] || '', hours: S.filters['r-hours'] || 24 });
    const d = await api(`/api/admin/requests?${qs}`);
    const s = d.summary || {}, f = d.failures || {};
    slot('r-kpis', [kpi('Requests (60 min)', num(s.requests)), kpi('Per minute', num(s.requestsPerMinute, 1)), kpi('Failed', num(s.errors), `${num(s.serverErrors)} server errors`, s.serverErrors ? 'bad' : ''), kpi('Error rate', `${num(s.errorRate, 2)}%`, '', s.errorRate > 5 ? 'bad' : ''),
      kpi('Avg / p50', ms(s.avgMs), `p50 ${ms(s.p50Ms)}`), kpi('p95 / p99', ms(s.p95Ms), `p99 ${ms(s.p99Ms)}`), kpi('Users active', num(s.activeUsers)),
      kpi('Status codes', `<span style="font-size:13px">${Object.entries(s.statuses || {}).sort().map(([k, v]) => `${esc(k)}: ${num(v)}`).join(' · ') || '—'}</span>`)].join(''));
    const tl = s.timeline || [];
    slot('r-c1', lineChart(tl, { key: 'requests', label: 'requests' }));
    slot('r-c2', lineChart(tl, { key: 'errors', label: 'failed', color: 'var(--bad)' }));
    slot('r-c3', lineChart(tl, { key: 'avg', label: 'avg', color: 'var(--info)', fmt: (v) => `${Math.round(v)}ms` }));
    slot('r-users', table([{ h: 'User', f: (u) => (u.userId ? `<a href="#" data-user="${esc(u.userId)}">${esc(u.name || u.email || u.userId)}</a><div class="small muted">${esc(u.email)}</div>` : '<span class="muted">anonymous</span>') }, { h: 'Failed', num: 1, f: (u) => num(u.count) }, { h: '5xx', num: 1, f: (u) => num(u.serverErrors) }, { h: 'Last', f: (u) => ago(u.last) }], f.byUser || [], { empty: 'No failed requests.' }));
    slot('r-routes', table([{ h: 'Endpoint', f: (x) => `<span class="mono">${esc(x.route)}</span>` }, { h: 'Status', f: (x) => pill(x.status, x.status >= 500 ? 'bad' : 'warn') }, { h: 'Count', num: 1, f: (x) => num(x.count) }, { h: 'Last', f: (x) => ago(x.last) }], f.byRoute || [], { empty: 'No failed requests.' }));
    slot('r-slow', routesTable(s.slowest || []));
    const fetchLog = async (before) => {
      if (!before) return { items: f.items || [], next: f.nextBefore || null };
      const more = await api(`/api/admin/requests?${qs}&before=${encodeURIComponent(before)}`);
      return { items: (more.failures || {}).items || [], next: (more.failures || {}).nextBefore || null };
    };
    const renderLog = (st) => {
      slot('r-log', requestLog(st.items) + moreButton('r-more', st));
      if ($('r-more')) $('r-more').onclick = () => loadMore('failures', fetchLog, renderLog).catch((e) => toast(e.message, true));
    };
    await pagedList('failures', fetchLog, renderLog, { reset: first });
  }

  // ── Services ─────────────────────────────────────────────────────────────
  async function services() {
    const d = await api('/api/admin/services');
    const m = d.mongo || {}, rd = d.redis || {}, v = d.vercel || {}, c = d.cache || {}, rt = d.runtimes || {}, ss = m.serverStatus || {};
    $('view').innerHTML = `
      <div class="grid kpis">${[kpi('MongoDB', pill(m.status || 'unknown', tone(m.status)), `ping ${ms(m.pingMs)} · v${esc((m.server || {}).version || '?')}`),
        kpi('Connections', num(ss.connections && ss.connections.current), ss.connections ? `${num(ss.connections.available)} available` : 'serverStatus not permitted on this tier'),
        kpi('Vercel', esc(v.environment || '—'), `${esc(v.region || '')} · ${esc(v.commit || '')}`), kpi('Cache', esc(String(c.backend || '—').replace(/CacheBackend$|Backend$/, '') || '—'), `${num(c.entries)} entries · ${esc(c.scope || '')}`),
        kpi('Redis', rd.realRedisConfigured ? pill('external', 'good') : pill('Mongo-backed', 'info'), 'Redis-compatible API')].join('')}</div>
      ${(m.databases || []).map((db) => `<div class="card"><h3>MongoDB · ${esc(db.name)} <span class="small">${num(db.objects)} docs · data ${bytes(db.dataSize)} · storage ${bytes(db.storageSize)} · indexes ${bytes(db.indexSize)}</span></h3>
        ${table([{ h: 'Collection', f: (x) => `<span class="mono">${esc(x.name)}</span>` }, { h: 'Documents', num: 1, f: (x) => num(x.count) }, { h: 'Data', num: 1, f: (x) => bytes(x.size) }, { h: 'Storage', num: 1, f: (x) => bytes(x.storageSize) }, { h: 'Avg doc', num: 1, f: (x) => bytes(x.avgObjSize) }, { h: 'Indexes', num: 1, f: (x) => num(x.indexes) }, { h: 'Index size', num: 1, f: (x) => bytes(x.indexSize) }], (db.collectionStats || []).sort((a, b) => (b.size || b.count || 0) - (a.size || a.count || 0)))}</div>`).join('')}
      ${ss.opcounters ? `<div class="card"><h3>MongoDB operations since server start</h3><dl class="kv">${Object.entries(ss.opcounters).map(([k, val]) => `<dt>${esc(k)}</dt><dd>${num(val)}</dd>`).join('')}<dt>network in / out</dt><dd>${bytes(ss.network.bytesIn)} / ${bytes(ss.network.bytesOut)}</dd><dt>uptime</dt><dd>${dur(ss.uptimeSeconds)}</dd></dl></div>` : ''}
      <div class="grid two"><div class="card"><h3>Redis layer</h3><p class="small muted">${esc(rd.mode || '')}</p>${table([{ h: 'Keyspace', f: (x) => esc(x.name) }, { h: 'Collection', f: (x) => `<span class="mono">${esc(x.collection)}</span>` }, { h: 'Keys', num: 1, f: (x) => num(x.keys) }], rd.keyspaces || [])}${rd.upstashInfo ? `<pre class="code">${esc(rd.upstashInfo)}</pre>` : ''}</div>
      <div class="card"><h3>Vercel deployment</h3><dl class="kv"><dt>Environment</dt><dd>${esc(dash(v.environment))}</dd><dt>Region</dt><dd>${esc(dash(v.region))}</dd><dt>URL</dt><dd>${esc(dash(v.url))}</dd><dt>Deployment</dt><dd class="mono">${esc(dash(v.deploymentId))}</dd><dt>Commit</dt><dd class="mono">${esc(dash(v.commit))} ${esc(v.branch || '')}</dd><dt>Message</dt><dd>${esc(dash(v.commitMessage))}</dd></dl>
        ${v.apiConfigured ? table([{ h: 'Deployment', f: (x) => `<span class="mono small">${esc(x.url)}</span>` }, { h: 'State', f: (x) => pill(x.state, x.state === 'READY' ? 'good' : x.state === 'ERROR' ? 'bad' : 'info') }, { h: 'Target', f: (x) => esc(dash(x.target)) }, { h: 'Commit', f: (x) => `<span class="mono">${esc(x.commit)}</span> <span class="small">${esc(x.message.slice(0, 60))}</span>` }, { h: 'Created', f: (x) => ago(x.createdAt) }], v.deployments || []) : '<p class="small muted">Set VERCEL_API_TOKEN and VERCEL_PROJECT_ID (server env) to list deployments here.</p>'}</div></div>
      <div class="grid two"><div class="card"><h3>Integrations</h3>${table([{ h: 'Service', f: (x) => esc(x.name) }, { h: 'Configured', f: (x) => pill(x.configured ? 'yes' : 'no', x.configured ? 'good' : '') }, { h: 'Used for', wrap: 1, f: (x) => `<span class="small">${esc(x.use)}</span>` }], d.integrations || [])}</div>
      <div class="card"><h3>Execution runtimes</h3><dl class="kv"><dt>WebAssembly runtimes</dt><dd>${esc((rt.wasmRuntimes || []).join(', ') || '—')}</dd><dt>JDK</dt><dd class="mono small">${esc(dash(rt.jdk))}</dd><dt>java on PATH</dt><dd>${rt.javaOnPath ? 'yes' : 'no'}</dd><dt>QuickJS</dt><dd>${rt.quickjs ? 'available' : 'missing'}</dd><dt>MongoDB pool</dt><dd>${num((m.pool || {}).maxPoolSize)} max connections per instance</dd></dl></div></div>`;
  }

  // ── Audit ────────────────────────────────────────────────────────────────
  async function audit() {
    const d = await api('/api/admin/audit');
    $('view').innerHTML = `<div class="card"><h3>Administrator actions</h3>${table([{ h: 'When', f: (e) => when(e.createdAt) }, { h: 'Admin', f: (e) => esc(e.adminEmail) }, { h: 'Action', f: (e) => esc(e.action) }, { h: 'Target', f: (e) => `<span class="mono">${esc(e.target)}</span>` }, { h: 'Outcome', f: (e) => pill(e.outcome, e.outcome === 'success' ? 'good' : 'bad') }, { h: 'Details', wrap: 1, f: (e) => `<span class="small mono">${esc(JSON.stringify(e.metadata || {}))}</span>` }], d.admin || [], { empty: 'No admin actions yet.' })}</div>
      <div class="card"><h3>Sign-in and account events</h3>${table([{ h: 'When', f: (e) => when(e.createdAt) }, { h: 'Email', f: (e) => esc(e.email) }, { h: 'Event', f: (e) => esc(e.type || e.event || e.action) }, { h: 'Details', wrap: 1, f: (e) => `<span class="small mono">${esc(JSON.stringify(e).slice(0, 300))}</span>` }], d.auth || [], { empty: 'No events.' })}</div>`;
  }

  const VIEWS = { overview, users, exams, meetings, queue, requests, services, audit };
  document.addEventListener('click', (e) => { const u = e.target.closest('#drawer [data-user]'); if (u) { e.preventDefault(); openUser(u.dataset.user); } });

  (async () => {
    try { const d = await api('/api/admin/auth/me'); S.csrf = d.csrfToken; S.admin = d.admin; showApp(); } catch (_) { showLogin(); }
  })();
})();

;
