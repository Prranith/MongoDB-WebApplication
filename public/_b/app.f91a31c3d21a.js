/* admin/core.js */
// ═══════════════════════════════════════════════════════════════════
// ADMIN CONSOLE: core
// ═══════════════════════════════════════════════════════════════════
// DOM building and patching, the API client, formats, permissions and saved preferences.
// The console's scripts (web/admin/*.js, loaded in the order admin.html lists them) share one object, Adm.
//
// Everything the server sends is untrusted text. Elements are built with h(), which only ever makes text
// nodes and attributes. The single use of innerHTML is icon(), for the fixed drawings in ui.js.
//
// Views are plain functions of their data: they return elements, and paint() patches the page to match.
// Nodes that did not change stay, so a refresh keeps focus, selection, scroll and half-typed input.
window.Adm = (() => {
  const Adm = { me: null, role: '', csrf: '', pulse: null };

  // ── Elements ─────────────────────────────────────────────────────
  function dispatch(event) {
    const handler = this._on && this._on[event.type];
    if (handler) handler.call(this, event);
  }

  // h('button.ide-btn', { onclick, disabled: true, key: 'id' }, 'Save', [more])
  function h(spec, props, ...children) {
    const [tag, ...classes] = spec.split('.');
    const el = document.createElement(tag || 'div');
    if (classes.length) el.className = classes.join(' ');
    if (props !== null && props !== undefined && (typeof props !== 'object' || props.nodeType || Array.isArray(props))) {
      children.unshift(props);
      props = null;
    }
    append(el, children);
    for (const [name, value] of Object.entries(props || {})) {
      if (value === null || value === undefined || value === false) continue;
      if (name === 'key') el._key = String(value);
      else if (name === 'class') el.className = `${el.className} ${value}`.trim();
      else if (name === 'value' || name === 'checked' || name === 'indeterminate') el[name] = value;
      else if (name.startsWith('on')) { (el._on || (el._on = {}))[name.slice(2)] = value; el.addEventListener(name.slice(2), dispatch); }
      else el.setAttribute(name, value === true ? '' : String(value));
    }
    return el;
  }
  function append(el, children) {
    for (const child of children) {
      if (child === null || child === undefined || child === false || child === '') continue;
      if (Array.isArray(child)) append(el, child);
      else el.appendChild(child.nodeType ? child : document.createTextNode(String(child)));
    }
  }

  const FORM_TAGS = new Set(['INPUT', 'SELECT', 'TEXTAREA']);
  const alike = (a, b) => a.nodeType === b.nodeType && a.nodeName === b.nodeName && a._key === b._key
    && (a.nodeName !== 'INPUT' || a.type === b.type);

  function patchNode(old, next) {
    if (old.nodeType === 3) { if (old.data !== next.data) old.data = next.data; return; }
    if (old.nodeType !== 1) return;
    for (const { name, value } of [...next.attributes]) if (old.getAttribute(name) !== value) old.setAttribute(name, value);
    for (const { name } of [...old.attributes]) if (!next.hasAttribute(name)) old.removeAttribute(name);
    for (const type of Object.keys(next._on || {})) if (!old._on || !old._on[type]) old.addEventListener(type, dispatch);
    old._on = next._on;
    if (old.nodeName !== 'TEXTAREA') patchChildren(old, [...next.childNodes]);
    if (FORM_TAGS.has(old.nodeName)) {
      // While a number is typed ("0.50" on the way to "0.505") its own spelling stays.
      const typing = old === document.activeElement && old.type === 'number' && Number(old.value) === Number(next.value);
      if (old.value !== next.value && !typing) old.value = next.value;
      if (old.checked !== next.checked) old.checked = next.checked;
      if (old.indeterminate !== next.indeterminate) old.indeterminate = next.indeterminate;
    }
  }
  function patchChildren(parent, next) {
    const kept = new Set(next.filter((n) => n._key !== undefined).map((n) => n._key));
    const keyed = new Map();
    for (const node of [...parent.childNodes]) {
      if (node._key === undefined) continue;
      if (kept.has(node._key)) keyed.set(node._key, node); else node.remove();
    }
    let old = parent.firstChild;
    for (const node of next) {
      const match = node._key !== undefined ? keyed.get(node._key) : (old && old._key === undefined ? old : null);
      if (match && alike(match, node)) {
        if (match === old) old = old.nextSibling; else parent.insertBefore(match, old);
        patchNode(match, node);
      } else {
        parent.insertBefore(node, old);
        if (match) { if (match === old) old = old.nextSibling; match.remove(); }
      }
    }
    while (old) { const gone = old; old = old.nextSibling; gone.remove(); }
  }
  // Make root's children equal to nodes, touching only what differs.
  function paint(root, ...nodes) {
    const holder = document.createDocumentFragment();
    append(holder, nodes);
    const active = root.contains(document.activeElement) ? document.activeElement : null;
    patchChildren(root, [...holder.childNodes]);
    if (active && active.isConnected && document.activeElement !== active) active.focus({ preventScroll: true });
  }

  // ── Formats ──────────────────────────────────────────────────────
  const isBlank = (v) => v === null || v === undefined || v === '' || (typeof v === 'number' && Number.isNaN(v));
  const NONE = '–';
  const num = (v, digits = 0) => (isBlank(v) ? NONE : Number(v).toLocaleString('en-IN', { maximumFractionDigits: digits }));
  const ms = (v) => (isBlank(v) ? NONE : v >= 10000 ? `${num(v / 1000, 1)} s` : `${num(v, v < 10 ? 1 : 0)} ms`);
  const percent = (v, digits = 1) => (isBlank(v) ? NONE : `${num(v, digits)}%`);
  function bytes(v) {
    if (isBlank(v)) return NONE;
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let n = Number(v), i = 0;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i += 1; }
    return `${n.toFixed(n < 10 && i ? 1 : 0)} ${units[i]}`;
  }
  function span(seconds) {
    if (isBlank(seconds)) return NONE;
    const s = Math.max(0, Math.round(Number(seconds)));
    if (s < 60) return `${s} s`;
    if (s < 3600) return `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
    return `${Math.floor(s / 86400)} d ${Math.floor((s % 86400) / 3600)} h`;
  }
  function toDate(v) {
    if (isBlank(v)) return null;
    if (typeof v === 'number' || /^\d+(\.\d+)?$/.test(String(v))) return new Date(Number(v) < 1e12 ? Number(v) * 1000 : Number(v));
    const text = String(v), date = new Date(/[zZ]$|[+-]\d\d:?\d\d$/.test(text) ? text : `${text}Z`);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const exact = (v) => { const d = toDate(v); return d ? d.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'medium' }) : NONE; };
  function ago(v) {
    const d = toDate(v);
    if (!d) return NONE;
    const s = Math.round((Date.now() - d.getTime()) / 1000), after = s < -5, n = Math.abs(s);
    const text = n < 5 ? 'now' : n < 60 ? `${n} s` : n < 3600 ? `${Math.round(n / 60)} min` : n < 86400 ? `${Math.round(n / 3600)} h` : n < 86400 * 60 ? `${Math.round(n / 86400)} d` : d.toLocaleDateString('en-IN', { dateStyle: 'medium' });
    return text === 'now' || n >= 86400 * 60 ? text : after ? `in ${text}` : `${text} ago`;
  }
  // A relative time with the exact one on hover.
  const time = (v) => (toDate(v) ? h('time', { datetime: toDate(v).toISOString(), title: exact(v) }, ago(v)) : NONE);
  const clock = (v) => { const d = toDate(v); return d ? h('time', { datetime: d.toISOString(), title: exact(v) }, d.toLocaleTimeString('en-GB')) : NONE; };
  const plural = (n, one, many = `${one}s`) => `${num(n)} ${Number(n) === 1 ? one : many}`;
  const ROLES = { super_admin: 'Super admin', operations_admin: 'Operations admin', support_admin: 'Support admin', auditor: 'Auditor' };

  // ── Preferences (this browser only) ──────────────────────────────
  const PREFS_KEY = 'codeleaf_admin_console';
  const DEFAULTS = { side: 236, sideOpen: true, panel: 190, panelOpen: window.innerWidth > 900, panelTab: 'events', refresh: 5, saved: [], recent: [], tabs: [], collapsed: [], split: 340 };
  const prefs = { ...DEFAULTS };
  try { Object.assign(prefs, JSON.parse(window.localStorage.getItem(PREFS_KEY) || '{}')); } catch (_) { /* start fresh */ }
  let writing = 0;
  function savePrefs(changes) {
    Object.assign(prefs, changes);
    clearTimeout(writing);
    writing = setTimeout(() => { try { window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (_) { /* private mode */ } }, 150);
  }
  const resetPrefs = () => { const keep = { saved: prefs.saved, recent: prefs.recent, tabs: prefs.tabs }; savePrefs({ ...DEFAULTS, ...keep }); };

  // ── API ──────────────────────────────────────────────────────────
  class ApiError extends Error {
    constructor(message, status, body) {
      super(message);
      this.status = status;
      this.code = (body && body.code) || '';
      this.details = (body && body.details) || {};
    }
  }
  const TIMEOUT_MS = 30000;
  const link = { ok: true, at: 0, error: '' };       // the last answer, for the status bar
  let askingToSignIn = null;                          // one shared promise while the sign-in window is open

  async function send(path, { method = 'GET', body, signal } = {}) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET') headers['X-CSRF-Token'] = Adm.csrf;
    const stop = new AbortController(), timer = setTimeout(() => stop.abort('timeout'), TIMEOUT_MS);
    if (signal) signal.addEventListener('abort', () => stop.abort(), { once: true });
    try {
      return await fetch(`/api/admin${path}`, { method, headers, credentials: 'same-origin', signal: stop.signal, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (error) {
      if (signal && signal.aborted) throw error;
      const message = stop.signal.aborted ? 'The server took too long to answer.' : 'The server could not be reached. Check your connection.';
      Object.assign(link, { ok: false, error: message });
      throw new ApiError(message, 0, { code: 'OFFLINE' });
    } finally { clearTimeout(timer); }
  }
  // Send a request; when the session ended, ask to sign in over the page and send it again.
  async function answer(path, options = {}) {
    for (let attempt = 0; ; attempt += 1) {
      const response = await send(path, options);
      if (response.ok) { Object.assign(link, { ok: true, at: Date.now(), error: '' }); return response; }
      const body = await response.json().catch(() => ({}));
      if (response.status === 401 && !options.signingIn && attempt < 3) { await signInAgain(); continue; }
      if (body.code === 'ADMIN_CSRF_FAILED' && attempt === 0 && await renewToken()) continue;
      if (response.status < 500) Object.assign(link, { ok: true, at: Date.now(), error: '' });
      throw new ApiError(messageOf(response, body), response.status, body);
    }
  }
  function messageOf(response, body) {
    if (body && typeof body.error === 'string' && body.error) return body.error;
    if (response.status >= 500) return `The server had a problem (${response.status}). Try again.`;
    return `The request was refused (${response.status}).`;
  }
  const api = async (path, options) => (await answer(path, options)).json().catch(() => ({}));
  const adopt = (session) => { Adm.csrf = session.csrfToken; Adm.me = session.admin; Adm.role = session.admin.role; };
  async function renewToken() {
    const response = await send('/auth/me');
    if (!response.ok) return false;
    adopt(await response.json());
    return true;
  }
  function signInAgain() {
    if (!askingToSignIn) askingToSignIn = Adm.askSignIn({ expired: true }).finally(() => { askingToSignIn = null; });
    return askingToSignIn;
  }
  const query = (params) => {
    const text = new URLSearchParams(Object.entries(params).filter(([, v]) => !isBlank(v) && v !== false).map(([k, v]) => [k, String(v)])).toString();
    return text ? `?${text}` : '';
  };
  // The address of a view or record: address('users', { params: { status: 'suspended' } }), address('exam', { id, section: 'students' })
  const address = (kind, { id = '', section = '', params = {} } = {}) => `#/${[kind, id, section].filter(Boolean).map(encodeURIComponent).join('/')}${query(params)}`;
  // Save a CSV export and say how many rows it holds.
  async function download(path, params = {}) {
    const response = await answer(`${path}${query(params)}`);
    const name = /filename="?([^";]+)/.exec(response.headers.get('content-disposition') || '');
    const url = URL.createObjectURL(await response.blob());
    const anchor = h('a', { href: url, download: name ? name[1] : path.split('/').pop() });
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    const rows = plural(Number(response.headers.get('x-row-count') || 0), 'row');
    return response.headers.get('x-truncated') === 'true' ? `Saved the first ${rows}. Narrow the filters to get the rest.` : `Saved ${rows}.`;
  }

  // ── What the signed-in role may do ───────────────────────────────
  const GRANTS = { super_admin: ['operate', 'administer'], operations_admin: ['operate'] };
  const can = (need) => !need || (GRANTS[Adm.role] || []).includes(need);
  const refusal = (need) => (can(need) ? '' : need === 'administer' ? 'Only a super admin can do this' : `Your role (${(ROLES[Adm.role] || 'viewer').toLowerCase()}) can look but not change`);

  // ── People seen so far: id -> name and e-mail, to name rows that only carry an id ──
  const people = new Map();
  const meet = (id, person) => { if (id && person && (person.name || person.email)) people.set(id, { name: person.name || '', email: person.email || '' }); };

  Object.assign(Adm, { h, paint, api, address, download, query, ApiError, link, adopt, isBlank, NONE, num, ms, percent, bytes, span, toDate, exact, ago, time, clock, plural, ROLES, savePrefs, resetPrefs, can, refusal, people, meet, prefs });
  Object.defineProperty(Adm, 'signingIn', { get: () => !!askingToSignIn });
  return Adm;
})();

;
/* admin/ui.js */
// ═══════════════════════════════════════════════════════════════════
// ADMIN CONSOLE: controls
// ═══════════════════════════════════════════════════════════════════
// Icons, buttons, context menus, dialogs, results, the property grid (Form), tables (Grid) and line charts.
(() => {
  const { h, paint, can, refusal, exact, num, NONE, isBlank, toDate } = Adm;

  // ── Icons: 16px strokes ──────────────────────────────────────────
  const DRAWINGS = {
    overview: '<path d="M1.5 8.5h3l2-5 3 9 2-4h3"/>',
    users: '<circle cx="6" cy="5.5" r="2.5"/><path d="M1.5 13.5c0-2.5 2-4 4.5-4s4.5 1.5 4.5 4M10.5 3.2a2.5 2.5 0 0 1 0 4.6M12.2 9.9c1.4.6 2.3 1.8 2.3 3.6"/>',
    user: '<circle cx="8" cy="5.2" r="2.7"/><path d="M2.8 13.8c0-2.7 2.3-4.3 5.2-4.3s5.2 1.6 5.2 4.3"/>',
    exam: '<rect x="3" y="2.5" width="10" height="11.5" rx="1"/><path d="M6 2.5V1.6h4v.9M5.6 8.3l1.6 1.6 3.2-3.4"/>',
    meeting: '<rect x="1.5" y="4" width="8.5" height="8" rx="1"/><path d="m10 7 4.5-2.2v6.4L10 9"/>',
    queue: '<path d="M2 4h12M2 8h12M2 12h7"/><path d="m11.5 10.5 3 1.5-3 1.5z"/>',
    requests: '<path d="M4.5 13V3M2 5.5 4.5 3 7 5.5M11.5 3v10M9 10.5l2.5 2.5 2.5-2.5"/>',
    limits: '<path d="M2 11.5a6 6 0 1 1 12 0"/><path d="m8 11 2.6-3.8"/><circle cx="8" cy="11.3" r=".8"/>',
    features: '<rect x="1.5" y="3" width="13" height="4.4" rx="2.2"/><circle cx="4" cy="5.2" r="1"/><rect x="1.5" y="9" width="13" height="4.4" rx="2.2"/><circle cx="12" cy="11.2" r="1"/>',
    services: '<rect x="2" y="2.5" width="12" height="4.5" rx="1"/><rect x="2" y="9" width="12" height="4.5" rx="1"/><path d="M4.5 4.8h.1M4.5 11.3h.1M7 4.8h4.5M7 11.3h4.5"/>',
    database: '<ellipse cx="8" cy="3.8" rx="5" ry="2"/><path d="M3 3.8v8.4c0 1.1 2.2 2 5 2s5-.9 5-2V3.8M3 8c0 1.1 2.2 2 5 2s5-.9 5-2"/>',
    events: '<path d="M2.2 8a5.8 5.8 0 1 0 1.7-4.1L2.2 5.6M2.2 2.4v3.2h3.2"/><path d="M8 5v3.2l2.2 1.3"/>',
    settings: '<circle cx="8" cy="8" r="2"/><path d="M8 1.8v1.7M8 12.5v1.7M1.8 8h1.7M12.5 8h1.7M3.6 3.6l1.2 1.2M11.2 11.2l1.2 1.2M12.4 3.6l-1.2 1.2M4.8 11.2l-1.2 1.2"/>',
    search: '<circle cx="7" cy="7" r="4.3"/><path d="m10.2 10.2 3.8 3.8"/>',
    refresh: '<path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9l1.6 1.5M13.5 2.4v3.2h-3.2"/>',
    pause: '<path d="M5.5 3.5v9M10.5 3.5v9"/>', play: '<path d="M4.5 3v10l8-5z"/>',
    close: '<path d="m4 4 8 8M12 4l-8 8"/>', more: '<path d="M3.5 8h.1M8 8h.1M12.5 8h.1" stroke-width="2"/>',
    right: '<path d="m6 3.5 4.5 4.5L6 12.5"/>', down: '<path d="M3.5 6 8 10.5 12.5 6"/>', up: '<path d="M3.5 10 8 5.5l4.5 4.5"/>',
    check: '<path d="m3 8.5 3.2 3.2L13 5"/>', plus: '<path d="M8 3v10M3 8h10"/>',
    info: '<circle cx="8" cy="8" r="6"/><path d="M8 7.3v3.5M8 5.1v.1"/>',
    warn: '<path d="M8 2.2 14.3 13.2H1.7z"/><path d="M8 6.6v3M8 11.3v.1"/>',
    error: '<circle cx="8" cy="8" r="6"/><path d="M8 4.9v3.7M8 10.9v.1"/>',
    lock: '<rect x="3" y="7" width="10" height="7" rx="1"/><path d="M5.2 7V5a2.8 2.8 0 0 1 5.6 0v2"/>',
    unlock: '<rect x="3" y="7" width="10" height="7" rx="1"/><path d="M5.2 7V5a2.8 2.8 0 0 1 5.4-1"/>',
    trash: '<path d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4M6.7 6.5v4.5M9.3 6.5v4.5"/>',
    key: '<circle cx="5" cy="11" r="2.8"/><path d="m7 9 6-6M10.8 5.2l2 2"/>',
    download: '<path d="M8 2.5v7.8M4.8 7.3 8 10.5l3.2-3.2M2.5 13.5h11"/>',
    signout: '<path d="M6.5 13.5h-4v-11h4M6.5 8h7.5M11 5l3 3-3 3"/>',
    mail: '<rect x="1.8" y="3.5" width="12.4" height="9" rx="1"/><path d="m2 4.3 6 4.6 6-4.6"/>',
    stop: '<rect x="3.8" y="3.8" width="8.4" height="8.4" rx="1"/>', clock: '<circle cx="8" cy="8" r="6"/><path d="M8 4.6V8l2.4 1.5"/>',
    edit: '<path d="m3 10.6-.5 2.9 2.9-.5 7.8-7.8-2.4-2.4z"/>', copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1"/><path d="M10.5 5.5v-3h-8v8h3"/>',
    open: '<path d="M9.5 2.5h4v4M13.5 2.5 8 8M11.5 9.5v4h-9v-9h4"/>', megaphone: '<path d="M2.5 6.2v3.6h2.4l6.6 3.2V3L4.9 6.2zM13.5 6.5v3M5 9.8l.8 3.7h1.7L7 10.8"/>',
    side: '<rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1"/><path d="M6 2.8v10.4"/>',
    panel: '<rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1"/><path d="M1.8 9.3h12.4"/>',
    file: '<path d="M4 1.8h5.3L12.5 5v9.2H4zM9.2 1.8V5h3.3"/>', star: '<path d="m8 2 1.8 3.8 4.2.5-3.1 2.9.8 4.1L8 11.3l-3.7 2 .8-4.1L2 6.3l4.2-.5z"/>',
  };
  function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('class', 'ico');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = DRAWINGS[name] || DRAWINGS.info;
    return svg;
  }

  // ── Small pieces ─────────────────────────────────────────────────
  // btn('Suspend', { icon, need: 'operate', off: 'why not', kind: 'primary'|'danger'|'quiet', onclick })
  // A refused button stays focusable so its reason can be read.
  function btn(label, { icon: name, need, off, kind = '', onclick, busy, iconOnly, class: extra, ...rest } = {}) {
    const why = refusal(need) || off || '';
    return h(`button.ide-btn${kind ? `.ide-btn-${kind}` : ''}${iconOnly ? '.ide-btn-icon' : ''}`, {
      type: 'button', class: extra, title: why || (iconOnly ? label : null), 'aria-label': iconOnly ? label : null,
      'aria-disabled': why || busy ? 'true' : null, 'aria-busy': busy ? 'true' : null,
      onclick: (event) => { if (!why && !busy && onclick) onclick(event); }, ...rest,
    }, name && icon(name), !iconOnly && label);
  }
  // A state: a coloured dot and the word for it.
  const TONES = { live: 'good', running: 'good', active: 'good', open: 'good', healthy: 'good', success: 'good', online: 'good', done: 'good', waiting: 'info', queued: 'info', scheduled: 'info', degraded: 'warn', suspended: 'warn', superseded: 'warn', denied: 'warn', failed: 'bad', down: 'bad', critical: 'bad' };
  const state = (label, tone) => h('span.st', { class: `st-${tone || TONES[String(label).toLowerCase()] || 'off'}` }, h('i'), String(label).charAt(0).toUpperCase() + String(label).slice(1));
  const toLink = (hash, ...children) => h('a.lnk', { href: hash }, ...children);
  const code = (text) => h('span.mono', String(text));
  const copyable = (text) => h('span.copy', h('span.mono', String(text)), h('button.copy-btn', { type: 'button', 'aria-label': `Copy ${text}`, title: 'Copy', onclick: (e) => { e.stopPropagation(); copy(text); } }, icon('copy')));
  async function copy(text) {
    try { await navigator.clipboard.writeText(String(text)); notify('Copied.'); } catch (_) { notify('The browser did not allow copying.', 'bad'); }
  }
  const meter = (fraction, tone = '') => h('span.meter', { class: tone && `meter-${tone}`, 'aria-hidden': 'true' }, h('i', { style: `width:${Math.max(0, Math.min(100, fraction * 100)).toFixed(1)}%` }));
  const note = (name, tone, ...children) => h('div.note', { class: `note-${tone}`, role: tone === 'bad' ? 'alert' : null }, icon(name), h('div', ...children));
  const empty = (title, hint, action) => h('div.empty', h('p', title), hint && h('p.dim', hint), action);
  const skeleton = (rows = 8) => h('div.skeleton', { 'aria-label': 'Loading' }, Array.from({ length: rows }, (_, i) => h('i', { style: `width:${[62, 84, 48, 73, 90, 55][i % 6]}%` })));

  // ── Results: short messages above the status bar ─────────────────
  function notify(text, tone = 'good', action) {
    const box = document.getElementById('notices');
    const node = h('div.notice', { class: `notice-${tone}`, role: tone === 'bad' ? 'alert' : 'status' }, icon(tone === 'bad' ? 'error' : tone === 'warn' ? 'warn' : 'check'), h('span', text),
      action && h('button.lnk', { type: 'button', onclick: () => { node.remove(); action.run(); } }, action.label),
      h('button.notice-x', { type: 'button', 'aria-label': 'Dismiss', onclick: () => node.remove() }, icon('close')));
    while (box.children.length > 3) box.firstChild.remove();
    box.append(node);
    if (tone !== 'bad') setTimeout(() => node.remove(), 5000);
  }

  // ── Context menu ─────────────────────────────────────────────────
  // items: [{ label, icon, run, need, off, danger, hint } | null (a divider)]
  let openMenu = null;
  function menu(items, at) {
    closeMenu();
    const origin = document.activeElement;
    items = items.filter((item, i, all) => item !== undefined && item !== false && !(item === null && (i === 0 || i === all.length - 1 || all[i - 1] === null)));
    const choose = (item) => { closeMenu(); item.run(); };
    const node = h('div.menu', { role: 'menu' }, items.map((item) => {
      if (!item) return h('div.menu-line', { role: 'separator' });
      const why = refusal(item.need) || item.off || '';
      return h('button.menu-item', { type: 'button', role: 'menuitem', tabindex: '-1', class: item.danger && 'menu-danger', 'aria-disabled': why ? 'true' : null, onclick: () => { if (!why) choose(item); } },
        item.icon ? icon(item.icon) : h('span.ico'), h('span', item.label, why && h('small', why)), item.hint && h('span.ide-kbd', item.hint));
    }));
    document.body.append(node);
    const box = at.getBoundingClientRect ? at.getBoundingClientRect() : { left: at.x, right: at.x, top: at.y, bottom: at.y };
    const { offsetWidth: w, offsetHeight: height } = node;
    node.style.left = `${Math.max(4, Math.min(at.getBoundingClientRect ? box.right - w : box.left, window.innerWidth - w - 4))}px`;
    node.style.top = `${Math.max(4, box.bottom + height + 4 > window.innerHeight ? box.top - height : box.bottom + 2)}px`;
    const buttons = [...node.querySelectorAll('.menu-item')];
    const step = (by) => { const i = buttons.indexOf(document.activeElement); buttons[(i + by + buttons.length) % buttons.length].focus(); };
    node.addEventListener('keydown', (e) => {
      const moves = { ArrowDown: () => step(1), ArrowUp: () => step(-1), Home: () => buttons[0].focus(), End: () => buttons[buttons.length - 1].focus(), Escape: () => closeMenu(), Tab: () => closeMenu() };
      if (moves[e.key]) { e.preventDefault(); e.stopPropagation(); moves[e.key](); }
    });
    openMenu = { node, origin };
    buttons[0].focus();
  }
  function closeMenu() {
    if (!openMenu) return;
    const { node, origin } = openMenu, inside = node.contains(document.activeElement);
    openMenu = null;
    node.remove();
    if (inside && origin && origin.isConnected) origin.focus({ preventScroll: true });
  }
  document.addEventListener('pointerdown', (e) => { if (openMenu && !openMenu.node.contains(e.target)) closeMenu(); }, true);
  window.addEventListener('resize', closeMenu);

  // ── Dialogs ──────────────────────────────────────────────────────
  // ask({ title, text, fields, confirm, danger, type, run }) -> what run returned, or null when closed.
  // type: the word that has to be typed first, for what cannot be undone. An error of run stays in the dialog.
  function ask({ title, text, fields = [], confirm = 'OK', danger = false, type = '', run = async (v) => v, wide = false, body }) {
    return new Promise((resolve) => {
      const origin = document.activeElement;
      const form = fields.length ? new Form() : null;
      if (form) form.sync(Object.fromEntries(fields.map((f) => [f.key, f.value ?? (f.kind === 'bool' ? false : '')])));
      let busy = false, error = '', typed = '';
      const dialog = h('dialog.dlg', { 'aria-labelledby': 'dlg-title', class: wide && 'dlg-wide' });
      const close = (result) => { dialog.close(); dialog.remove(); if (origin && origin.isConnected) origin.focus({ preventScroll: true }); resolve(result); };
      const submit = async () => {
        if (busy || (type && typed.trim() !== type)) return;
        if (form && !form.check(fields)) { draw(); return; }
        busy = true; error = ''; draw();
        try { close(await run(form ? form.values() : {})); } catch (e) {
          busy = false; error = e.message;
          if (form) { form.refuse(e); error = form.failure; }
          draw();
        }
      };
      const draw = () => paint(dialog, h('form', { method: 'dialog', novalidate: true, onsubmit: (e) => { e.preventDefault(); submit(); } },
        h('header', h('h2', { id: 'dlg-title' }, title), h('button.ide-btn.ide-btn-icon', { type: 'button', 'aria-label': 'Close', onclick: () => !busy && close(null) }, icon('close'))),
        h('div.dlg-body',
          (Array.isArray(text) ? text : [text]).filter(Boolean).map((line) => (line.nodeType ? line.cloneNode(true) : h('p', line))),
          body && body(form ? form.values() : {}),
          form && form.view(fields.map((f) => (typeof f.show === 'function' && !f.show(form.values()) ? null : f)).filter(Boolean), { stacked: true, onchange: draw }),
          type && h('label.dlg-type', h('span', 'Type ', h('b.mono', type), ' to confirm'), h('input.ide-input.mono', { value: typed, autocomplete: 'off', spellcheck: 'false', 'data-first': true, oninput: (e) => { typed = e.target.value; draw(); } })),
          error && note('error', 'bad', error)),
        h('footer', h('button.ide-btn', { type: 'button', onclick: () => !busy && close(null) }, 'Cancel'),
          h(`button.ide-btn.${danger ? 'ide-btn-danger' : 'ide-btn-primary'}`, { type: 'submit', disabled: busy || (!!type && typed.trim() !== type), 'aria-busy': busy ? 'true' : null }, busy ? 'Working…' : confirm))));
      draw();
      dialog.addEventListener('cancel', (e) => { e.preventDefault(); if (!busy) close(null); });
      document.body.append(dialog);
      dialog.showModal();
      const first = dialog.querySelector('[data-first], .prop input, .prop textarea, .prop select') || dialog.querySelector('footer button');
      first.focus();
      if (first.select) first.select();
    });
  }

  // ── Property grid ────────────────────────────────────────────────
  // Holds the server's values and the unsaved changes on top of them. A refresh calls sync(), which never
  // touches a change that was not saved.
  // field: { key, label, kind: text|number|bool|select|area|moment|fixed, help, unit, min, max, step, options, off, need,
  //          required, max length as maxlength, check: (value, all) => 'what is wrong' }
  class Form {
    constructor() { this.base = {}; this.draft = {}; this.errors = {}; this.busy = false; this.savedAt = 0; this.failure = ''; }
    sync(values) {
      this.base = { ...values };
      for (const key of Object.keys(this.draft)) if (this.same(this.draft[key], values[key])) delete this.draft[key];
    }
    same(a, b) { return String(a ?? '') === String(b ?? ''); }
    get(key) { return key in this.draft ? this.draft[key] : this.base[key]; }
    set(key, value) {
      if (this.same(value, this.base[key])) delete this.draft[key]; else this.draft[key] = value;
      delete this.errors[key];
      this.failure = '';
    }
    get dirty() { return Object.keys(this.draft).length > 0; }
    values() { return { ...this.base, ...this.draft }; }
    discard() { this.draft = {}; this.errors = {}; this.failure = ''; }
    check(fields) {
      this.errors = {};
      const all = this.values();
      for (const f of fields) {
        const value = all[f.key], blank = isBlank(value) || (typeof value === 'string' && !value.trim());
        let wrong = '';
        if (f.kind === 'fixed' || (typeof f.show === 'function' && !f.show(all))) continue;
        if (blank && f.kind !== 'bool') wrong = f.required || f.kind === 'number' ? `${f.kind === 'number' ? 'Enter a number' : 'This is needed'}` : '';
        else if (f.kind === 'number') {
          const n = Number(value);
          if (Number.isNaN(n)) wrong = 'Enter a number';
          else if ((f.min !== undefined && n < f.min) || (f.max !== undefined && n > f.max)) wrong = `Between ${num(f.min, 2)} and ${num(f.max, 2)}`;
          else if ((f.step === undefined || f.step === 1) && !Number.isInteger(n)) wrong = 'A whole number';
        }
        if (!wrong && f.check) wrong = f.check(value, all) || '';
        if (wrong) this.errors[f.key] = wrong;
      }
      return !Object.keys(this.errors).length;
    }
    // Put a server refusal next to the fields it names.
    refuse(error) {
      const named = [].concat((error.details && (error.details.fields || error.details.field)) || []);
      for (const item of named) {
        const key = typeof item === 'string' ? item : (item && (item.field || item.name)) || '';
        const known = Object.keys(this.base).find((k) => key === k || key.endsWith(`.${k}`));
        if (known) this.errors[known] = (item && item.message) || error.message;
      }
      this.failure = Object.keys(this.errors).length ? '' : error.message;
    }
    async save(fields, run, onchange) {
      if (this.busy) return;
      if (!this.check(fields)) { onchange(); return; }
      this.busy = true; this.failure = ''; onchange();
      try { await run({ ...this.draft }, this.values()); this.discard(); this.savedAt = Date.now(); } catch (error) { this.refuse(error); } finally { this.busy = false; onchange(); }
    }
    // The rows; with save, also the bar that appears once something changed.
    view(fields, { stacked = false, onchange, save, need = '', confirm = 'Save' } = {}) {
      const change = (key, value) => { this.set(key, value); onchange(); };
      const rows = fields.map((f) => this.row(f, change, need));
      if (!save) return h('div.props', { class: stacked && 'props-stacked' }, rows);
      const count = Object.keys(this.draft).length, submit = () => this.save(fields, save, onchange);
      return h('form.props', { novalidate: true, onsubmit: (e) => { e.preventDefault(); submit(); }, 'data-dirty': count ? 'true' : null }, rows, refusal(need) && h('p.dim', `${refusal(need)}.`),
        (count || this.failure || Date.now() - this.savedAt < 6000) && h('div.savebar', { 'aria-live': 'polite' },
          this.failure ? note('error', 'bad', this.failure) : h('span', count ? `${num(count)} unsaved ${count === 1 ? 'change' : 'changes'}` : 'Saved'),
          count > 0 && h('span.savebar-actions',
            h('button.ide-btn', { type: 'button', disabled: this.busy, onclick: () => { this.discard(); onchange(); } }, 'Discard'),
            h('button.ide-btn.ide-btn-primary', { type: 'submit', disabled: this.busy, 'aria-busy': this.busy ? 'true' : null }, this.busy ? 'Saving…' : confirm))));
    }
    row(f, change, need) {
      const id = `f-${f.key.replace(/[^\w-]/g, '-')}`, why = refusal(f.need || need) || f.off || '', error = this.errors[f.key], changed = f.key in this.draft;
      return h('div.prop', { key: f.key, class: changed && 'is-changed' },
        h(f.kind === 'fixed' ? 'span.prop-name' : 'label.prop-name', { for: f.kind === 'fixed' ? null : id }, f.label),
        h('div.prop-value', this.control(f, id, why, error, change), f.unit && h('span.dim', f.unit)),
        h('div.prop-help', { id: `${id}-help` }, error ? h('span.bad', error) : f.off && f.kind !== 'fixed' && !f.offSaid && !refusal(f.need || need) ? [f.help && `${f.help} `, `${why}.`] : f.help));
    }
    control(f, id, why, error, change) {
      const value = this.get(f.key), common = { id, name: f.key, disabled: !!why || this.busy, 'aria-invalid': error ? 'true' : null, 'aria-describedby': `${id}-help` };
      if (f.kind === 'fixed') return h('span.prop-fixed', f.view ? f.view(value) : isBlank(value) ? NONE : String(value));
      if (f.kind === 'bool') return h('label.switch', h('input', { ...common, type: 'checkbox', role: 'switch', checked: !!value, onchange: (e) => change(f.key, e.target.checked) }), h('i'), h('span', value ? f.on || 'On' : f.offLabel || 'Off'));
      if (f.kind === 'select') return h('select.ide-input', { ...common, value: value ?? '', onchange: (e) => change(f.key, e.target.value) }, f.options.map(([v, label]) => h('option', { value: v }, label)));
      if (f.kind === 'area') return h('textarea.ide-input', { ...common, rows: f.rows || 2, maxlength: f.maxlength, placeholder: f.placeholder, value: value ?? '', oninput: (e) => change(f.key, e.target.value) });
      if (f.kind === 'moment') return h('input.ide-input', { ...common, type: 'datetime-local', value: value ?? '', oninput: (e) => change(f.key, e.target.value) });
      const type = f.kind === 'number' ? 'number' : f.input || 'text';
      return h('input.ide-input', { ...common, type, class: f.kind === 'number' && 'in-num', min: f.min, max: f.max, step: f.kind === 'number' ? f.step || 1 : null, maxlength: f.maxlength, placeholder: f.placeholder, autocomplete: 'off', value: value ?? '', oninput: (e) => change(f.key, f.kind === 'number' && e.target.value !== '' ? Number(e.target.value) : e.target.value) });
    }
  }
  // Facts that cannot be edited, in the same grid.
  const facts = (rows) => h('dl.facts', rows.filter(Boolean).map(([name, value, help]) => [h('dt', name), h('dd', isBlank(value) ? NONE : value, help && h('span.dim', help))]));
  // datetime-local text <-> ISO, in this browser's time zone
  const toLocalInput = (iso) => { const d = toDate(iso); return d ? new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16) : ''; };
  const fromLocalInput = (text) => (text ? new Date(text).toISOString() : null);

  // ── Tables ───────────────────────────────────────────────────────
  // columns: [{ key, label, cell: (row) => node, num, sort: (row) => value, server: 'name', low (hidden on a phone), rest (gets the space the others leave), width }]
  // Keyboard: arrows, Home, End and Page keys move, Enter opens, Space selects, Shift+F10 opens the menu, Esc clears.
  class Grid {
    constructor({ label, columns, id = (row) => row.id, onopen, menu: actions, bulk, onchange, sort = null, dense = false, active }) {
      Object.assign(this, { label, columns, id, onopen, actions, bulk, onchange, sort, dense, current: null, active });
      this.selected = new Set();
      this.rows = [];
    }
    sorted(rows) {
      const column = this.sort && this.columns.find((c) => c.key === this.sort.key);
      if (!column || !column.sort) return rows;
      const flip = this.sort.dir === 'desc' ? -1 : 1;
      const value = (row) => { const v = column.sort(row); return typeof v === 'string' ? v.toLowerCase() : v; };
      return [...rows].sort((a, b) => { const x = value(a), y = value(b); if (isBlank(x) || isBlank(y)) return isBlank(x) - isBlank(y); return x < y ? -flip : x > y ? flip : 0; });
    }
    clear() { this.selected.clear(); }
    chosen() { return this.rows.filter((row) => this.selected.has(this.id(row))); }
    view({ rows, loading = false, none = 'Nothing here yet', hint, foot, fill = false }) {
      if (!rows && loading) return skeleton();
      this.rows = this.sorted(rows || []);
      const known = new Set(this.rows.map(this.id));
      for (const id of [...this.selected]) if (!known.has(id)) this.selected.delete(id);
      if (!known.has(this.current)) this.current = null;
      const tools = this.actions ? 1 : 0;
      return h('div.grid', { class: `${fill ? 'grid-fill' : ''} ${this.dense ? 'grid-dense' : ''}` },
        this.rows.length ? h('div.grid-scroll', { key: 'rows', onkeydown: (e) => this.key(e) },
          h('table', { role: 'grid', 'aria-label': this.label, 'aria-rowcount': this.rows.length, 'aria-multiselectable': this.bulk ? 'true' : null },
            h('thead', h('tr', this.bulk && h('th.col-check', { scope: 'col' }, h('input', { type: 'checkbox', 'aria-label': 'Select all rows', checked: this.selected.size === this.rows.length, indeterminate: this.selected.size > 0 && this.selected.size < this.rows.length, onchange: (e) => { this.rows.forEach((r) => (e.target.checked ? this.selected.add(this.id(r)) : this.selected.delete(this.id(r)))); this.onchange(); } })),
              this.columns.map((c) => this.head(c)), tools > 0 && h('th.col-more', { scope: 'col' }, h('span.sr', 'Actions')))),
            h('tbody', this.rows.map((row, i) => this.line(row, i)))))
          : h('div.grid-none', { key: 'none' }, loading ? skeleton() : empty(none, hint)),
        foot);
    }
    head(c) {
      const on = this.sort && this.sort.key === c.key, dir = on ? this.sort.dir : '';
      if (!c.sort && !c.server) return h('th', { scope: 'col', class: `${c.num ? 'num' : ''} ${c.low ? 'low' : ''}`, style: c.width && `width:${c.width}` }, c.label);
      return h('th', { scope: 'col', class: `${c.num ? 'num' : ''} ${c.low ? 'low' : ''}`, style: c.width && `width:${c.width}`, 'aria-sort': on ? (dir === 'asc' ? 'ascending' : 'descending') : null },
        h('button', { type: 'button', onclick: () => { this.sort = { key: c.key, dir: on ? (dir === 'asc' ? 'desc' : 'asc') : c.first || (c.num ? 'desc' : 'asc') }; if (c.server) c.server(this.sort.dir); this.onchange(); } }, c.label, on && icon(dir === 'asc' ? 'up' : 'down')));
    }
    line(row, i) {
      const id = this.id(row), focusable = this.current ? this.current === id : i === 0, picked = this.selected.has(id);
      return h('tr', { key: id, tabindex: focusable ? '0' : '-1', 'data-id': id, class: `${this.onopen ? 'can-open' : ''} ${this.active && this.active() === id ? 'is-open' : ''}`, 'aria-selected': this.bulk ? String(picked) : null,
        onfocus: () => { this.current = id; }, onclick: (e) => { if (this.onopen && !e.target.closest('a, button, input, label') && !String(window.getSelection())) this.onopen(row); },
        oncontextmenu: (e) => { if (!this.actions || e.target.closest('a[href]')) return; e.preventDefault(); this.current = id; e.currentTarget.focus({ preventScroll: true }); menu(this.actions(row), { x: e.clientX, y: e.clientY }); } },
        this.bulk && h('td.col-check', h('input', { type: 'checkbox', tabindex: '-1', 'aria-label': 'Select row', checked: picked, onclick: (e) => this.toggle(id, e.shiftKey) })),
        this.columns.map((c) => h('td', { class: `${c.num ? 'num' : ''} ${c.low ? 'low' : ''} ${c.wrap ? 'wrap' : ''} ${c.rest ? 'rest' : ''}` }, c.cell(row))),
        this.actions && h('td.col-more', h('button.row-more', { type: 'button', tabindex: '-1', 'aria-label': 'Actions', onclick: (e) => menu(this.actions(row), e.currentTarget) }, icon('more'))));
    }
    toggle(id, range) {
      const on = !this.selected.has(id);
      if (range && this.anchor) {
        const ids = this.rows.map(this.id), [a, b] = [ids.indexOf(this.anchor), ids.indexOf(id)].sort((x, y) => x - y);
        if (a >= 0) ids.slice(a, b + 1).forEach((one) => (on ? this.selected.add(one) : this.selected.delete(one)));
      }
      if (on) this.selected.add(id); else this.selected.delete(id);
      this.anchor = id;
      this.onchange();
    }
    key(e) {
      const line = e.target.closest('tr[data-id]');
      if (!line || e.target !== line) return;
      const lines = [...line.parentNode.children], at = lines.indexOf(line), page = 12;
      const go = (i) => { const next = lines[Math.max(0, Math.min(lines.length - 1, i))]; line.tabIndex = -1; next.tabIndex = 0; next.focus(); next.scrollIntoView({ block: 'nearest' }); };
      const row = this.rows[at];
      const keys = {
        ArrowDown: () => go(at + 1), ArrowUp: () => go(at - 1), Home: () => go(0), End: () => go(lines.length - 1), PageDown: () => go(at + page), PageUp: () => go(at - page),
        Enter: () => this.onopen && this.onopen(row), ' ': () => this.bulk && this.toggle(this.id(row), e.shiftKey),
        Escape: () => { if (this.selected.size) { this.clear(); this.onchange(); } else if (this.onescape) this.onescape(); },
        ContextMenu: () => this.actions && menu(this.actions(row), line.querySelector('.row-more')), F10: () => e.shiftKey && this.actions && menu(this.actions(row), line.querySelector('.row-more')),
      };
      if (e.ctrlKey && e.key.toLowerCase() === 'a' && this.bulk) { e.preventDefault(); this.rows.forEach((r) => this.selected.add(this.id(r))); this.onchange(); return; }
      if (keys[e.key] && !e.ctrlKey && !e.altKey && !e.metaKey) { e.preventDefault(); keys[e.key](); }
    }
  }

  // ── Line chart: one series, a crosshair that reads the nearest minute ──
  const PLOT_H = 72;
  function chart(points, { key, label, tone = 'plain', format = (v) => num(v) }) {
    const values = points.map((p) => (isBlank(p[key]) ? null : Number(p[key]))), top = Math.max(1, ...values.filter((v) => v !== null));
    const last = [...values].reverse().find((v) => v !== null), x = (i) => (i * 100) / Math.max(1, points.length - 1), y = (v) => PLOT_H - (v / top) * (PLOT_H - 6);
    let line = '', pen = false;
    values.forEach((v, i) => { if (v === null) { pen = false; return; } line += `${pen ? 'L' : 'M'}${x(i).toFixed(2)},${y(v).toFixed(2)}`; pen = true; });
    const alone = values.map((v, i) => (v !== null && isBlank(values[i - 1]) && isBlank(values[i + 1]) ? `M${x(i).toFixed(2)},${y(v).toFixed(2)}h.01` : '')).join('');
    const svg = svgNode('svg', { viewBox: `0 0 100 ${PLOT_H}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' },
      svgNode('path', { class: 'chart-line', d: line + alone, 'vector-effect': 'non-scaling-stroke' }));
    const hour = (p) => { const d = p && toDate(p.t); return d ? d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : ''; };
    const read = (e) => {
      const plot = e.currentTarget, box = plot.getBoundingClientRect(), i = Math.max(0, Math.min(points.length - 1, Math.round(((e.clientX - box.left) / box.width) * (points.length - 1))));
      const cursor = plot.querySelector('.chart-cursor'), tip = plot.querySelector('.chart-tip');
      cursor.hidden = tip.hidden = false;
      cursor.style.left = `${x(i)}%`;
      tip.textContent = `${hour(points[i])}  ${values[i] === null ? 'no data' : format(values[i])}`;
      tip.style.left = `${x(i)}%`;
      tip.dataset.edge = x(i) > 70 ? 'right' : 'left';
    };
    const leave = (e) => { e.currentTarget.querySelectorAll('.chart-cursor, .chart-tip').forEach((n) => { n.hidden = true; }); };
    return h('figure.chart', { class: `chart-${tone}`, role: 'img', 'aria-label': `${label}. Latest ${isBlank(last) ? 'none' : format(last)}, highest ${format(top)}.` },
      h('figcaption', label, h('b', isBlank(last) ? NONE : format(last))),
      h('div.chart-plot', { onpointermove: read, onpointerleave: leave }, svg, h('span.chart-top', format(top)), h('i.chart-cursor', { hidden: true }), h('span.chart-tip', { hidden: true })),
      h('div.chart-axis', h('span', hour(points[0])), h('span', hour(points[points.length - 1]))));
  }
  function svgNode(name, attributes, ...children) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [k, v] of Object.entries(attributes)) node.setAttribute(k, v);
    node.append(...children);
    return node;
  }

  Object.assign(Adm, { icon, btn, state, toLink, code, copyable, copy, meter, note, empty, skeleton, notify, menu, closeMenu, ask, Form, facts, toLocalInput, fromLocalInput, Grid, chart });
})();

;
/* admin/parts.js */
// ═══════════════════════════════════════════════════════════════════
// ADMIN CONSOLE: pieces shared by the views
// ═══════════════════════════════════════════════════════════════════
// Links between records, the record header, filter bars, the inspector, and the event, request and job columns.
(() => {
  const { h, api, icon, btn, state, toLink, code, copyable, clock, time, exact, ms, num, plural, isBlank, NONE, people, meet, facts, address } = Adm;

  // ── Links ────────────────────────────────────────────────────────
  const short = (id) => (String(id).length > 14 ? `${String(id).slice(0, 12)}…` : String(id));
  // A person by id, with their name when it is known.
  function person(id, known) {
    if (!id) return h('span.dim', 'Not signed in');
    meet(id, known);
    const who = people.get(id);
    return h('a.lnk', { href: address('user', { id }), title: who ? `${who.name || ''} ${who.email}`.trim() : id }, who ? who.name || who.email : short(id));
  }
  const examLink = (id, title) => toLink(address('exam', { id }), title || h('span.mono', id));
  const ownerOf = (job) => { const id = String(job.owner || '').startsWith('user:') ? job.owner.slice(5) : ''; return id ? person(id, job.user) : h('span.dim', job.owner || 'System'); };

  // ── Events ───────────────────────────────────────────────────────
  const ACTIONS = {
    'admin.sign_in': 'Administrator signed in', 'admin.sign_out': 'Administrator signed out', 'access.denied': 'Refused: the role does not allow it',
    'platform.feature': 'Switched a feature', 'platform.maintenance': 'Changed maintenance', 'platform.announcement': 'Published an announcement', 'platform.announcement_clear': 'Removed the announcement',
    'user.update': 'Edited an account', 'user.create': 'Created an account', 'user.password_reset': 'Sent a reset link', 'user.revoke_session': 'Ended a session', 'user.revoke_sessions': 'Signed a person out', 'user.set_status': 'Changed an account status', 'user.delete': 'Deleted an account',
    'exam.update': 'Edited an exam', 'exam.schedule': 'Changed the schedule', 'exam.start': 'Started an exam', 'exam.extend': 'Added time', 'exam.lock': 'Closed an exam to new students', 'exam.unlock': 'Opened an exam to new students', 'exam.remove_participant': 'Removed a student', 'exam.reinstate_participant': 'Let a student back in', 'exam.submit_for_participant': 'Submitted for a student', 'exam.end': 'Ended an exam', 'exam.purge': 'Deleted an exam',
    'meeting.remove_participant': 'Removed someone from a meeting', 'meeting.close': 'Ended a meeting', 'meeting.delete': 'Deleted a meeting',
    'job.retry': 'Ran a job again', 'job.cancel': 'Cancelled a job', 'queue.retry_all': 'Ran failed jobs again', 'queue.cancel_all': 'Cancelled waiting jobs', 'queue.purge': 'Deleted finished jobs', 'queue.drain': 'Ran waiting jobs now', 'queue.update_settings': 'Changed queue settings', 'rate_limits.update': 'Changed rate limits',
    'auth.signup': 'Signed up', 'auth.login': 'Signed in', 'auth.logout': 'Signed out', 'auth.password_reset': 'Reset the password', 'auth.password_change': 'Changed the password', 'auth.account_deleted': 'Account deleted',
    'account.registered': 'Account registered', 'account.deleted': 'Account deleted', 'exam.scheduled': 'Exam scheduled', 'exam.started': 'Exam started', 'exam.ended': 'Exam ended', 'exam.purged': 'Exam removed', 'exam.participant_reinstated': 'Student let back in', 'exam.violation_limit': 'Student reached a rule limit', 'meeting.closed': 'Meeting closed',
  };
  const words = (key) => { if (key === 'ip') return 'IP address'; const text = String(key).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[._]/g, ' ').toLowerCase(); return text.charAt(0).toUpperCase() + text.slice(1); };
  const actionName = (action) => ACTIONS[action] || (String(action).startsWith('export.') ? `Exported ${words(action.slice(7)).toLowerCase()}` : words(action));
  function target(event) {
    const id = event.target, group = String(event.action).split('.')[0];
    if (!id) return '';
    if (group === 'exam') return h('a.lnk.mono', { href: address('exam', { id }) }, id);
    if (group === 'meeting') return h('a.lnk.mono', { href: address('meeting', { id }) }, id);
    if (group === 'job') return h('a.lnk.mono', { href: address('job', { id }), title: id }, short(id));
    if (group === 'user' || group === 'account' || group === 'auth') return id.includes('@') ? id : person(id, event.targetUser);
    if (group === 'export') return /^\d{11}$/.test(id) ? examLink(id) : '';
    if (group === 'platform') return toLink(address('features'), words(id));
    if (group === 'rate_limits') return toLink(address('limits'), 'Rate limits');
    return h('span', { title: id }, id === 'queue' ? '' : id);
  }
  const nothing = (value) => isBlank(value) || (typeof value === 'object' && !Object.keys(value).length);
  // What is off, without the parts that are only off with their whole.
  const switchedOff = (platform) => platform.disabledFeatures.filter((k) => !platform.disabledFeatures.some((o) => k.startsWith(`${o}_`)))
    .map((k) => (/^code_runs_/.test(k) ? `${LANGUAGES[k.slice(10)] || words(k.slice(10))} runs` : words(k)));
  // Any recorded value as words: a list by commas, an object as "name value".
  const plain = (value) => (nothing(value) ? 'empty' : typeof value === 'boolean' ? (value ? 'on' : 'off') : Array.isArray(value) ? value.map(plain).join(', ')
    : typeof value === 'object' ? Object.entries(value).map(([k, v]) => `${words(k).toLowerCase()} ${plain(v)}`).join(', ') : /^\d{4}-\d\d-\d\dT/.test(value) ? exact(value) : /^[a-z]+(_[a-z]+)+$/i.test(value) ? value.replace(/_/g, ' ').toLowerCase() : String(value));
  function gist(event) {
    const { before, after, correlationId, ...rest } = event.details || {};
    const changed = Object.keys(after || {}).filter((k) => !nothing(after[k]) || (before && !nothing(before[k]))).map((k) => (before && k in before ? `${words(k)}: ${plain(before[k])} → ${plain(after[k])}` : `${words(k)}: ${plain(after[k])}`));
    const text = [...changed, ...Object.entries(rest).filter(([k, v]) => !nothing(v) && k !== 'userAgent' && !(k === 'fields' && after)).map(([k, v]) => `${words(k)}: ${plain(v)}`)].join(', ');
    return /^(rate_limits|queue)\.update/.test(event.action) ? text.replace(/ empty\b/g, ' default') : text;
  }
  const actor = ({ actor: a }) => (a.kind === 'user' ? person(a.id, a) : a.kind === 'admin' ? a.email : h('span.dim', 'System'));
  const SOURCES = { admin: 'Administrator', auth: 'Sign-in', platform: 'Platform' };
  const eventColumns = (dense) => [
    { key: 'at', label: 'Time', cell: (e) => (dense ? clock(e.at) : time(e.at)), width: dense ? '72px' : '92px' },
    { key: 'action', label: 'What happened', cell: (e) => h('span', { class: e.outcome !== 'success' && 'bad', title: e.action }, actionName(e.action), e.outcome === 'failed' ? ' (failed)' : '') },
    { key: 'target', label: 'On', cell: target },
    { key: 'actor', label: 'By', cell: actor },
    { key: 'source', label: 'Source', low: true, cell: (e) => h('span.dim', SOURCES[e.source] || e.source) },
    { key: 'details', label: 'Details', wrap: !dense, low: true, cell: (e) => h('span.cut.dim', { title: gist(e) }, gist(e)) },
  ];
  function eventDetail(event) {
    const { before = {}, after, correlationId, ...rest } = event.details || {};
    return [facts([['When', exact(event.at)], ['Action', code(event.action)], ['Result', state(event.outcome)], ['Done by', actor(event), event.actor.kind === 'user' ? event.actor.email : ''], event.actor.kind === 'admin' && ['Role', Adm.ROLES[event.actor.name] || event.actor.name], ['On', target(event)],
      ...Object.entries(rest).map(([k, v]) => [words(k), plain(v)]), correlationId && ['Request', copyable(correlationId)]]),
    after && Object.keys(after).length > 0 && h('table.diff', h('thead', h('tr', h('th', 'Changed'), h('th', 'Before'), h('th', 'After'))), h('tbody', Object.keys(after).map((k) => h('tr', h('td', words(k)), h('td', h('del', plain(before[k]))), h('td', h('ins', plain(after[k])))))))];
  }

  // ── Requests ─────────────────────────────────────────────────────
  const statusTone = (status) => (status >= 500 ? 'bad' : status >= 400 ? 'warn' : 'good');
  const httpStatus = (status) => h('span.num-tag', { class: `tag-${statusTone(status)}` }, String(status));
  const requestColumns = (dense) => [
    { key: 'at', label: 'Time', cell: (r) => (dense ? clock(r.at) : time(r.at)), width: dense ? '72px' : '92px' },
    { key: 'status', label: 'Status', cell: (r) => httpStatus(r.status), width: '56px' },
    { key: 'path', label: 'Request', cell: (r) => h('span.mono.cut', { title: `${r.method} ${r.path}` }, h('span.dim', r.method), ` ${r.path}`) },
    { key: 'ms', label: 'Took', num: true, cell: (r) => ms(r.ms), width: '76px' },
    { key: 'who', label: 'Who', cell: (r) => (r.userId ? person(r.userId, r) : h('span.dim', r.ip || 'Not signed in')) },
    { key: 'error', label: 'Answer', low: true, cell: (r) => h('span.cut', { title: r.error || null, class: 'dim' }, r.error || '') },
  ];
  const requestDetail = (r) => [facts([['When', exact(r.at)], ['Status', httpStatus(r.status)], ['Request', h('span.mono.break', `${r.method} ${r.path}`)], ['Route', h('span.mono.break', r.route)], ['Took', ms(r.ms)], ['Who', r.userId ? person(r.userId, r) : 'Not signed in', r.email], ['Address', r.ip], ['Server', code(r.instance || NONE)], ['Request ID', r.correlationId ? copyable(r.correlationId) : '']]),
    r.error && h('div.inspect-text', h('h4', 'Answer'), h('p', r.error)),
    r.userId && h('div.row', btn('Everything from this person', { onclick: () => Adm.go(address('requests', { section: 'all', params: { userId: r.userId } })) }))];

  // ── Jobs ─────────────────────────────────────────────────────────
  const KIND_NAMES = { 'execution.run': 'Workspace run', 'exam.run': 'Exam run', 'exam.grade': 'Exam submission' };
  const LANGUAGES = { python: 'Python', c: 'C', cpp: 'C++', java: 'Java', javascript: 'JavaScript', sql: 'SQL', mongodb: 'MongoDB', mongo: 'MongoDB', mcq: 'Multiple choice', query: 'MongoDB' };
  const jobKind = (kind) => KIND_NAMES[kind] || kind;
  const WAITING = { queued: 'Waiting', superseded: 'Replaced' };
  const jobState = (status) => state(WAITING[status] || status, { queued: 'info', superseded: 'off' }[status]);
  const jobColumns = () => [
    { key: 'status', label: 'State', cell: (j) => jobState(j.status), sort: (j) => j.status },
    { key: 'kind', label: 'Work', cell: (j) => jobKind(j.kind), sort: (j) => jobKind(j.kind) },
    { key: 'language', label: 'Language', cell: (j) => { const { language, type } = j.meta || {}; return LANGUAGES[language || type] || language || type || NONE; }, sort: (j) => (j.meta || {}).language || (j.meta || {}).type || '' },
    { key: 'owner', label: 'For', cell: ownerOf },
    { key: 'room', label: 'Exam', low: true, cell: (j) => ((j.meta || {}).roomId ? examLink(j.meta.roomId) : '') },
    { key: 'wait', label: 'Waited', num: true, cell: (j) => ms(j.waitMs), sort: (j) => j.waitMs },
    { key: 'run', label: 'Ran', num: true, cell: (j) => ms(j.runMs), sort: (j) => j.runMs },
    { key: 'attempts', label: 'Tries', num: true, low: true, cell: (j) => num(j.attempts), sort: (j) => j.attempts },
    { key: 'created', label: 'Asked for', cell: (j) => time(j.createdAt), sort: (j) => Date.parse(j.createdAt) },
    { key: 'error', label: 'Problem', low: true, cell: (j) => h('span.cut.bad', { title: j.error || j.lastError || null }, j.error || j.lastError || '') },
  ];
  const jobPath = (id) => `/jobs/${encodeURIComponent(id)}`;
  const retryJob = (job) => Adm.act(() => api(`${jobPath(job.id)}/retry`, { method: 'POST' }), 'The job is waiting to run again.');
  const cancelJob = (job) => Adm.act(() => api(`${jobPath(job.id)}/cancel`, { method: 'POST' }), 'The job was cancelled.');
  const jobMenu = (job) => [
    { label: 'Open', icon: 'open', run: () => Adm.go(address('job', { id: job.id })), hint: 'Enter' }, null,
    { label: 'Run again', icon: 'refresh', need: 'operate', off: !['failed', 'superseded'].includes(job.status) && 'Only for a failed or replaced job', run: () => retryJob(job) },
    { label: 'Cancel', icon: 'stop', need: 'operate', off: job.status !== 'queued' && 'Only while it waits', run: () => cancelJob(job) }, null,
    { label: 'Copy job ID', icon: 'copy', run: () => Adm.copy(job.id) },
  ];
  const openJob = (job) => Adm.go(address('job', { id: job.id }));

  // ── Layout pieces ────────────────────────────────────────────────
  // The top of a record: what it is, its state, what can be done; then its sections.
  function record({ title, sub, status, actions, sections, section, tab }, ...content) {
    return [h('header.rec', { key: 'rec' }, h('div.rec-title', h('h1', title), status, sub && h('span.dim', sub)), h('div.rec-actions', actions)),
      sections && sectionBar(tab, sections, section), h('div.rec-body', { key: `sec-${section}` }, ...content)];
  }
  const sectionBar = (tab, sections, section) => h('nav.sections', { key: 'sections', 'aria-label': 'Sections' }, sections.map(([key, label, count]) => h('a', { key, href: address(tab.kind.name, { id: tab.id, section: key }), class: key === section && 'is-active', 'aria-current': key === section ? 'page' : null }, label, count !== undefined && h('span.count', num(count)))));
  // A part of a page: a heading, what it means, and its controls on the right.
  const part = (title, { hint, tools, id, key } = {}, ...content) => h('section.part', { id, key: key || title }, h('header', h('h2', title), hint && h('p.dim', hint), tools && h('div.part-tools', tools)), ...content);
  const searchBox = (label, value, onchange) => h('label.find', icon('search'), h('input.ide-input', { type: 'search', placeholder: label, 'aria-label': label, value, oninput: (e) => onchange(e.target.value) }));
  const choice = (label, value, options, onchange) => h('label.pick', h('span', label), h('select.ide-input', { value: value || '', onchange: (e) => onchange(e.target.value) }, options.map(([v, name]) => h('option', { value: v }, name))));
  const loadMore = (shown, total, more, busy, what) => h('footer.grid-foot', h('span', total > shown ? `${num(shown)} of ${plural(total, what)}` : `${plural(shown, what)}${more ? ' loaded' : ''}`), more && btn('Load more', { kind: 'quiet', onclick: more, busy }));
  // Beside a table: the selected row in full.
  const inspector = (title, onclose, ...content) => h('aside.inspect', { key: 'inspect', 'aria-label': title, onkeydown: (e) => { if (e.key === 'Escape') onclose(); } }, h('header', h('h2', title), btn('Close details', { icon: 'close', iconOnly: true, onclick: onclose })), h('div.inspect-body', ...content));
  const codeBlock = (text) => h('pre.source', { tabindex: '0' }, String(text));
  const jsonBlock = (value) => codeBlock(JSON.stringify(value, null, 2));

  // ── Lists that page by cursor ────────────────────────────────────
  // A refresh asks again for as many rows as are loaded, so nothing jumps; past the most one answer can hold,
  // the first rows are renewed and the older ones stay below them.
  const MOST_ARRIVED = 1000;      // a long list left open while rows pour in starts again from the newest
  class Pages {
    constructor(read, { size = 50, most = 200, id = (row) => row.id } = {}) { Object.assign(this, { read, size, most, id, rows: null, next: null, more: false, loaded: 0, meta: {} }); }
    reset() { this.stale = true; }
    async refresh() {
      const { rows } = this, held = this.stale || !rows ? 0 : rows.length, answer = await this.read(Math.min(this.most, Math.max(this.size, held)), null);
      return () => {
        this.meta = answer.meta || {};
        // More were loaded meanwhile, and this answer ends before them: the next refresh covers them.
        if (held && (this.more || rows !== this.rows)) return;
        const older = held > this.most && answer.next ? this.below(answer.items) : [], fits = answer.items.length + older.length <= this.loaded + MOST_ARRIVED;
        this.rows = fits ? [...answer.items, ...older] : answer.items;
        if (!older.length || !fits) this.next = answer.next;
        this.stale = false;
      };
    }
    // The held rows that follow an answer. New rows push others out of it, so it ends anywhere among them.
    below(items) {
      const at = new Map(this.rows.map((row, i) => [this.id(row), i])), seen = items.map(this.id).filter((id) => at.has(id));
      return seen.length ? this.rows.slice(at.get(seen[seen.length - 1]) + 1).filter((row) => !seen.includes(this.id(row))) : [];
    }
    async grow(repaint) {
      if (!this.next || this.more) return;
      this.more = true; repaint();
      const { rows } = this;
      try {
        const answer = await this.read(this.size, this.next), seen = new Set(rows.map(this.id));
        if (rows === this.rows) { this.rows = [...rows, ...answer.items.filter((row) => !seen.has(this.id(row)))]; this.next = answer.next; this.loaded = this.rows.length; }
      } catch (error) { Adm.notify(error.message, 'bad'); }
      this.more = false; repaint();
    }
  }

  // ── Saved filters of a list ──────────────────────────────────────
  const saved = (kind) => Adm.prefs.saved.filter((s) => s.kind === kind);
  async function saveFilter(kind, hash) {
    await Adm.ask({ title: 'Save this filter', text: 'It is added to the explorer, in this browser only.', confirm: 'Save', fields: [{ key: 'name', label: 'Name', required: true, maxlength: 40 }],
      run: async ({ name }) => { Adm.savePrefs({ saved: [...Adm.prefs.saved.filter((s) => s.hash !== hash), { kind, hash, name: name.trim() }] }); } });
    Adm.refreshSide();
  }
  // The live rooms of the pulse in the explorer. The pulse lists the first few and counts them all.
  const roomGroup = (title, kind, part, rows, none) => {
    const list = (part && part[rows]) || [], total = part && part.counts ? part.counts[rows] : list.length;
    return { title, count: total, none, items: [...list.map((r) => ({ label: r.title || r.roomId, hash: address(kind, { id: r.roomId }), tone: 'good', count: r.participantCount })),
      ...(total > list.length && list.length ? [{ label: `${num(total - list.length)} more`, hash: address(`${kind}s`, { params: kind === 'exam' ? { status: 'live' } : {} }), icon: 'more', on: false }] : [])] };
  };
  const savedGroup = (kind) => (saved(kind).length ? { title: 'Saved filters', items: saved(kind).map((s) => ({ label: s.name, hash: s.hash, icon: 'star', menu: [{ label: 'Remove', icon: 'trash', run: () => { Adm.savePrefs({ saved: Adm.prefs.saved.filter((o) => o !== s) }); Adm.refreshSide(); } }] })) } : null);

  Object.assign(Adm, { person, examLink, switchedOff, ownerOf, short, words, plain, actionName, ACTIONS, SOURCES, eventColumns, eventDetail, requestColumns, requestDetail, httpStatus, jobKind, jobState, jobColumns, jobMenu, openJob, retryJob, cancelJob, LANGUAGES, record, sectionBar, part, searchBox, choice, loadMore, inspector, codeBlock, jsonBlock, Pages, saveFilter, savedGroup, roomGroup });
})();

;
/* admin/shell.js */
// ═══════════════════════════════════════════════════════════════════
// ADMIN CONSOLE: the window
// ═══════════════════════════════════════════════════════════════════
// Activity bar, explorer, editor tabs, bottom panel, status bar, command palette, sign-in and live refresh.
//
// An area is a place in the activity bar; a kind is something that opens in a tab. Both register here
// (Adm.area, Adm.kind) from views-*.js. An address is #/kind[/id][/section][?filters], so every tab, record
// and filter can be linked, and the browser's Back and Forward move between them.
(() => {
  const { h, paint, api, address, icon, btn, num, plural, prefs, savePrefs, menu, notify, ask, ROLES, link } = Adm;
  const $ = (id) => document.getElementById(id);

  const areas = [], kinds = {}, commands = [];
  Adm.area = (definition) => areas.push(definition);
  Adm.kind = (name, definition) => { kinds[name] = { name, ...definition }; };
  Adm.command = (definition) => commands.push(definition);

  // ── Addresses ────────────────────────────────────────────────────
  function parse(hash) {
    const [path, search = ''] = String(hash || '').replace(/^#\/?/, '').split('?');
    const parts = path.split('/').filter(Boolean).map((p) => { try { return decodeURIComponent(p); } catch (_) { return p; } });
    const old = { audit: 'events' }[parts[0]];
    const kind = kinds[old || parts[0]] || kinds.overview, single = kind.single;
    const id = single ? '' : parts[1] || '';
    if (!single && !id) return parse(`#/${kind.area}`);
    return { kind, id, key: single ? kind.name : `${kind.name}:${id}`, section: parts[single ? 1 : 2] || '', params: Object.fromEntries(new URLSearchParams(search)) };
  }
  function go(hash, { replace = false } = {}) {
    if (hash === window.location.hash) { route(); return; }
    if (replace) { window.history.replaceState(null, '', hash); route(); } else window.location.hash = hash;
  }
  Adm.go = go;

  // ── Tabs ─────────────────────────────────────────────────────────
  const tabs = [];
  let active = null;

  class Tab {
    constructor(at, hash, title) {
      Object.assign(this, { key: at.key, kind: at.kind, id: at.id, hash, known: title || '', at: 0, loading: false, loaded: false, error: null, turn: 0 });
      this.view = at.kind.create(this);
      this.el = h('section.pane', { hidden: true, tabindex: '-1', 'data-kind': at.kind.name });
      $('panes').append(this.el);
    }
    get title() { return (this.loaded && this.view.title) || this.known || this.kind.label; }
    get dirty() { return !!this.view.dirty; }
    go(section, params, options) { go(address(this.kind.name, { id: this.id, section, params }), options); }
    async refresh(quiet = false) {
      if (quiet && this.loading) return;
      const turn = this.turn += 1;
      this.loading = true; this.quiet = quiet;
      if (!quiet) this.paint();
      try {
        const data = await this.view.load(quiet);
        if (turn !== this.turn) return;
        this.view.data = data;
        if (this.view.arrived) this.view.arrived(data);
        this.loaded = true; this.error = null; this.at = Date.now();
      } catch (error) {
        if (turn !== this.turn) return;
        this.error = error; this.at = Date.now();
      }
      this.loading = false;
      this.paint();
      if (this.loaded && this.title !== this.known) { this.known = this.title; remember(this); drawTabs(); rememberTabs(); }
    }
    paint() {
      if (this.el.hidden && this !== active) return;
      paint(this.el,
        this.loading && !this.quiet && this.loaded && h('div.progress', { key: 'progress', role: 'progressbar', 'aria-label': 'Loading' }),
        this.error && this.loaded && h('div.banner', { key: 'stale' }, icon('warn'), `Not refreshed: ${this.error.message} What you see is from ${new Date(this.seen || this.at).toLocaleTimeString('en-GB')}.`, btn('Try again', { kind: 'quiet', onclick: () => this.refresh() })),
        this.loaded ? this.view.render() : this.error ? this.failed() : Adm.skeleton(12));
      if (!this.error) this.seen = this.at;
      const on = this.el.querySelector('.sections .is-active');
      if (on && on !== this.shown) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      this.shown = on;
      if (this.dirty !== this.wasDirty) { this.wasDirty = this.dirty; drawTabs(); }
    }
    failed() {
      const gone = this.error.status === 404;
      return Adm.empty(gone ? `This ${this.kind.label.toLowerCase()} no longer exists` : 'This could not be loaded', gone ? 'It was deleted or has expired.' : this.error.message,
        h('div.row', !gone && btn('Try again', { onclick: () => this.refresh() }), !this.kind.single && btn('Close tab', { onclick: () => closeTab(this) })));
    }
  }
  const remember = (tab) => {
    if (tab.kind.single || !tab.kind.recent) return;
    const item = { hash: address(tab.kind.name, { id: tab.id }), title: tab.title, kind: tab.kind.name };
    savePrefs({ recent: [item, ...prefs.recent.filter((r) => r.hash !== item.hash)].slice(0, 12) });
    drawSide();
  };
  const rememberTabs = () => savePrefs({ tabs: tabs.map((t) => ({ hash: t.hash, title: t.known })) });

  function route() {
    if (!Adm.me) return;
    const at = parse(window.location.hash);
    let tab = tabs.find((t) => t.key === at.key);
    if (!tab) { tab = new Tab(at, window.location.hash); tabs.splice(active ? tabs.indexOf(active) + 1 : tabs.length, 0, tab); }
    tab.hash = window.location.hash || address('overview');
    const reload = tab.view.route ? tab.view.route(at.section, at.params) : false, changed = tab !== active;
    active = tab;
    tabs.forEach((t) => { t.el.hidden = t !== tab; });
    if (!tab.loaded || reload) tab.refresh(); else { tab.paint(); if (changed && Date.now() - tab.at > 5000) tab.refresh(true); }
    if (changed) document.body.classList.remove('side-over');
    rememberTabs();
    drawTabs(); drawRail(); drawSide();
    document.title = `${tab.title} · CodeLeaf admin`;
  }
  async function closeTab(tab, force = false) {
    if (!force && tab.dirty && !(await ask({ title: `Close ${tab.title}?`, text: 'It has changes that were not saved.', confirm: 'Discard changes', danger: true, run: async () => true }))) return;
    const at = tabs.indexOf(tab);
    if (at < 0) return;
    tabs.splice(at, 1);
    tab.el.remove();
    if (tab === active) { active = null; const next = tabs[at] || tabs[at - 1]; go(next ? next.hash : address('overview')); }
    rememberTabs(); drawTabs();
  }
  Adm.closeTab = (key) => { const tab = tabs.find((t) => t.key === key); if (tab) closeTab(tab, true); };      // its record is gone
  Adm.repaint = () => { if (active) active.paint(); };
  Adm.isActive = (tab) => tab === active;

  function drawTabs() {
    paint($('tabs'), tabs.map((tab) => h('div.tab', { key: tab.key, class: tab === active && 'is-active', role: 'presentation', onauxclick: (e) => { if (e.button === 1) { e.preventDefault(); closeTab(tab); } }, oncontextmenu: (e) => { e.preventDefault(); menu([
      { label: 'Close', icon: 'close', run: () => closeTab(tab), hint: 'Alt+W' }, { label: 'Close others', run: async () => { for (const t of tabs.filter((o) => o !== tab)) await closeTab(t); } },
      { label: 'Close all', run: async () => { for (const t of [...tabs]) await closeTab(t); } }, null, { label: 'Copy link', icon: 'copy', run: () => Adm.copy(window.location.href.split('#')[0] + tab.hash) }], { x: e.clientX, y: e.clientY }); } },
    h('button.tab-open', { type: 'button', role: 'tab', 'aria-selected': String(tab === active), tabindex: tab === active ? '0' : '-1', title: tab.title, onclick: () => go(tab.hash),
      onkeydown: (e) => { const by = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (by) { e.preventDefault(); stepTab(by); setTimeout(() => { const on = $('tabs').querySelector('[aria-selected="true"]'); if (on) on.focus(); }); } else if (e.key === 'Delete') closeTab(tab); } },
    icon(tab.kind.icon), h('span', tab.title), tab.dirty && h('i.tab-dirty', { title: 'Unsaved changes' })),
    h('button.tab-close', { type: 'button', tabindex: '-1', 'aria-label': `Close ${tab.title}`, onclick: () => closeTab(tab) }, icon('close')))));
    const on = $('tabs').querySelector('.is-active');
    if (on && (on !== drawTabs.shown || active.title !== drawTabs.title)) { drawTabs.shown = on; drawTabs.title = active.title; on.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
  }
  const stepTab = (by) => { if (tabs.length) go(tabs[(tabs.indexOf(active) + by + tabs.length) % tabs.length].hash); };

  // ── Activity bar and explorer ────────────────────────────────────
  const areaOf = (tab) => areas.find((a) => a.key === (tab && tab.kind.area)) || areas[0];
  function drawRail() {
    const here = areaOf(active), draw = (a) => {
      const flag = a.flag && a.flag();
      return h('a.rail-item', { key: a.key, href: address(a.key), class: a === here && 'is-active', 'aria-current': a === here ? 'page' : null, 'aria-label': flag ? `${a.label}, ${flag.text}` : a.label, 'data-tip': a.label,
        onclick: (e) => {
          const narrow = window.matchMedia('(max-width: 900px)').matches;
          if (a !== here) { const kept = tabs.find((t) => t.key === a.key); if (kept) { e.preventDefault(); go(kept.hash); } return; }
          e.preventDefault();
          if (active.key !== a.key) { const kept = tabs.find((t) => t.key === a.key); go(kept ? kept.hash : address(a.key)); } else if (narrow) document.body.classList.toggle('side-over'); else toggleSide();
        } }, icon(a.icon), flag && h('i.rail-flag', { class: `flag-${flag.tone}` }));
    };
    paint($('rail'), h('div.rail-group', areas.filter((a) => !a.foot).map(draw)), h('div.rail-group', areas.filter((a) => a.foot).map(draw)));
    if (here !== drawRail.shown) { drawRail.shown = here; const on = $('rail').querySelector('.is-active'); if (on) on.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
  }
  // An area's explorer() returns groups: { title, items: [{ label, hash, icon, count, tone, on, menu }], none, tools }
  function drawSide() {
    if (!active) return;
    const area = areaOf(active), groups = area.explorer().filter(Boolean);
    const recent = prefs.recent.filter((r) => kinds[r.kind] && kinds[r.kind].area === area.key);
    if (recent.length) groups.push({ title: 'Recently opened', items: recent.slice(0, 6).map((r) => ({ label: r.title, hash: r.hash, icon: kinds[r.kind].icon })) });
    const here = window.location.hash || address('overview');
    paint($('side'), h('header.side-head', { key: 'head' }, h('h2', area.label), area.tools && area.tools(), btn('Hide the explorer', { icon: 'side', iconOnly: true, onclick: () => { document.body.classList.remove('side-over'); if (!window.matchMedia('(max-width: 900px)').matches) toggleSide(false); } })),
      h('div.side-body', { key: `body-${area.key}`, onkeydown: sideKey }, groups.map((group) => {
        const name = `${area.key}/${group.title}`, shut = prefs.collapsed.includes(name);
        return h('section.group', { key: name },
          h('h3', h('button', { type: 'button', 'aria-expanded': String(!shut), onclick: () => { savePrefs({ collapsed: shut ? prefs.collapsed.filter((c) => c !== name) : [...prefs.collapsed, name] }); drawSide(); } }, icon(shut ? 'right' : 'down'), group.title), group.count !== undefined && h('span.count', num(group.count))),
          !shut && (group.items.length ? group.items.map((item) => h('a.leaf', { key: item.hash + item.label, href: item.hash, class: (item.on !== undefined ? item.on : item.hash === here) && 'is-active', 'aria-current': (item.on !== undefined ? item.on : item.hash === here) ? 'true' : null, title: item.title || item.label,
            onclick: () => document.body.classList.remove('side-over'), oncontextmenu: item.menu && ((e) => { e.preventDefault(); menu(item.menu, { x: e.clientX, y: e.clientY }); }) },
          item.tone ? h('i.dot', { class: `dot-${item.tone}` }) : icon(item.icon || 'file'), h('span', item.label), item.count !== undefined && h('span.count', typeof item.count === 'number' ? num(item.count) : item.count)))
            : h('p.side-none', group.none || 'None')));
      })));
  }
  function sideKey(e) {
    const by = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!by) return;
    const all = [...e.currentTarget.querySelectorAll('a.leaf, h3 button')], next = all[all.indexOf(document.activeElement) + by];
    e.preventDefault();
    if (next) next.focus();
  }
  function toggleSide(open = !prefs.sideOpen) { savePrefs({ sideOpen: open }); layout(); }
  function togglePanel(open = !prefs.panelOpen) { savePrefs({ panelOpen: open }); layout(); drawPanel(); if (open) readPanel(); }
  Adm.layout = layout;
  Adm.refreshSide = drawSide;
  function layout() {
    const root = $('app');
    root.classList.toggle('no-side', !prefs.sideOpen);
    root.classList.toggle('no-panel', !prefs.panelOpen);
    root.style.setProperty('--side', `${prefs.side}px`);
    root.style.setProperty('--panel', `${prefs.panel}px`);
    $('side-grip').setAttribute('aria-valuenow', prefs.side);
    $('panel-grip').setAttribute('aria-valuenow', prefs.panel);
  }
  // Drag, or arrows when focused.
  function grip(node, name, low, high, size) {
    const set = (value) => { savePrefs({ [name]: Math.round(Math.max(low, Math.min(high(), value))) }); layout(); };
    node.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      node.setPointerCapture(e.pointerId);
      const start = size(e), from = prefs[name], move = (m) => set(from + size(m) - start);
      node.classList.add('is-moving');
      node.addEventListener('pointermove', move);
      node.addEventListener('pointerup', () => { node.classList.remove('is-moving'); node.removeEventListener('pointermove', move); }, { once: true });
    });
    node.addEventListener('keydown', (e) => { const by = { ArrowRight: 16, ArrowLeft: -16, ArrowUp: 16, ArrowDown: -16 }[e.key]; if (by) { e.preventDefault(); set(prefs[name] + by); } });
    node.addEventListener('dblclick', () => set(name === 'side' ? 236 : 190));
  }

  // ── Bottom panel ─────────────────────────────────────────────────
  const PANELS = {
    events: { label: 'Events', load: () => api('/events?limit=60'), none: 'No events yet' },
    requests: { label: 'Requests', load: () => api('/requests/log?limit=60'), none: 'No requests recorded yet' },
    failures: { label: 'Failures', load: () => api('/requests/log?limit=60&minStatus=400'), none: 'No failed requests' },
  };
  const panel = { data: {}, error: '', loading: false, at: 0, find: '', grids: {} };
  function panelGrid(name) {
    if (!panel.grids[name]) panel.grids[name] = name === 'events'
      ? new Adm.Grid({ label: 'Latest events', dense: true, onchange: drawPanel, columns: Adm.eventColumns(true), onopen: (e) => go(address('events', { params: { target: e.target, ...(e.target ? {} : { source: e.source }) } })) })
      : new Adm.Grid({ label: name === 'requests' ? 'Latest requests' : 'Latest failed requests', dense: true, onchange: drawPanel, columns: Adm.requestColumns(true), onopen: (r) => go(address('requests', { section: name === 'requests' ? 'all' : 'failed', params: r.userId ? { userId: r.userId } : {} })) });
    return panel.grids[name];
  }
  async function readPanel(quiet = false) {
    if (!prefs.panelOpen || (quiet && panel.loading)) return;
    const name = PANELS[prefs.panelTab] ? prefs.panelTab : 'events';
    panel.loading = true;
    try {
      const { items } = await PANELS[name].load();
      items.forEach((item) => (item.actor ? item.actor.kind === 'user' && Adm.meet(item.actor.id, item.actor) : Adm.meet(item.userId, item)));
      panel.data[name] = items; panel.error = '';
    } catch (error) { panel.error = error.message; }
    panel.loading = false; panel.at = Date.now();
    drawPanel();
  }
  function drawPanel() {
    if (!prefs.panelOpen) { paint($('panel')); return; }
    const name = PANELS[prefs.panelTab] ? prefs.panelTab : 'events', all = panel.data[name], find = panel.find.trim().toLowerCase();
    const rows = all && find ? all.filter((row) => JSON.stringify(row).toLowerCase().includes(find)) : all;
    paint($('panel'), h('header.panel-head', { key: 'head' },
      h('div.panel-tabs', { role: 'tablist' }, Object.entries(PANELS).map(([key, p]) => h('button.panel-tab', { key, type: 'button', role: 'tab', 'aria-selected': String(key === name), class: key === name && 'is-active', onclick: () => { savePrefs({ panelTab: key }); drawPanel(); readPanel(); } }, p.label))),
      panel.error && h('span.bad', { title: panel.error }, 'Not refreshed'),
      h('input.ide-input', { type: 'search', placeholder: 'Filter these rows', 'aria-label': 'Filter the panel', value: panel.find, oninput: (e) => { panel.find = e.target.value; drawPanel(); } }),
      btn('Hide the panel', { icon: 'close', iconOnly: true, onclick: () => togglePanel(false) })),
    h('div.panel-body', { key: `body-${name}` }, panelGrid(name).view({ rows, loading: !all && !panel.error, none: find ? 'No row matches' : PANELS[name].none })));
  }

  // ── Status bar ───────────────────────────────────────────────────
  const slow = { live: null, limits: null, at: 0 };       // read every 30 s: the last 15 minutes and the load
  Adm.slow = slow;
  const LEVELS = { quiet: 'quiet', normal: 'normal', busy: 'busy', very_busy: 'very busy' };
  function drawStatus() {
    const { pulse } = Adm, q = pulse && pulse.queue, on = pulse && pulse.platform, r = slow.live && slow.live.requests, load = slow.limits && slow.limits.load;
    const item = (label, hash, tone, title) => h('a.stat', { href: hash, class: tone && `stat-${tone}`, title }, label);
    paint($('status'),
      h('button.stat', { type: 'button', class: link.ok ? '' : 'stat-bad', title: prefs.refresh ? 'Pause the live refresh' : 'Resume the live refresh', onclick: () => setRefresh(prefs.refresh ? 0 : 5) },
        h('i.dot', { class: !link.ok ? 'dot-bad' : prefs.refresh ? 'dot-good' : 'dot-off' }), !link.ok ? 'Not connected, retrying' : !prefs.refresh ? 'Paused' : `Live, every ${prefs.refresh} s`),
      load && load.available && item(`Load ${LEVELS[load.level] || load.level}`, address('limits'), load.level === 'busy' ? 'warn' : load.level === 'very_busy' ? 'bad' : '', 'How busy the platform is right now'),
      q && item(q.enabled ? `Queue ${num(q.queued)} waiting, ${num(q.running)} of ${num(q.slots)} running` : 'Queue off', address('queue'), !q.enabled || q.oldestWaitingSeconds > 30 ? 'warn' : ''),
      r && item(`${plural(r.serverErrors || 0, 'server error')} in 15 min`, address('requests', { section: 'failed', params: { status: '5xx' } }), r.serverErrors ? 'bad' : '', `${num(r.errors)} of ${num(r.requests)} requests failed or were refused`),
      on && (on.maintenance ? item('Maintenance is on', address('features'), 'bad') : on.disabledFeatures.length ? item(`${plural(Adm.switchedOff(on).length, 'feature')} off`, address('features'), 'warn') : item('All features on', address('features'))),
      h('span.stat-gap'),
      h('a.stat', { href: address('settings') }, icon('user'), `${Adm.me.email}, ${(ROLES[Adm.role] || Adm.role).toLowerCase()}`),
      h('button.stat', { type: 'button', 'aria-pressed': String(prefs.panelOpen), title: 'Events, requests and failures (Ctrl+J)', onclick: () => togglePanel() }, icon('panel'), h('span.wide', 'Panel')));
  }
  function setRefresh(seconds) { savePrefs({ refresh: seconds }); drawStatus(); drawBar(); if (seconds) tick(); Adm.repaint(); }
  Adm.setRefresh = setRefresh;

  // ── Title bar ────────────────────────────────────────────────────
  function drawBar() {
    paint($('bar'), h('button.bar-menu.ide-btn.ide-btn-icon', { type: 'button', 'aria-label': 'Show the explorer', onclick: () => document.body.classList.toggle('side-over') }, icon('side')),
      h('span.bar-name', h('img', { src: $('emblem').src, alt: '', width: '16', height: '16' }), 'CodeLeaf admin'),
      h('button.bar-find', { type: 'button', onclick: () => palette() }, icon('search'), h('span', 'Search or run a command'), h('kbd.ide-kbd', 'Ctrl K')),
      h('span.bar-tools', btn(prefs.refresh ? 'Pause the live refresh' : 'Resume the live refresh', { icon: prefs.refresh ? 'pause' : 'play', iconOnly: true, onclick: () => setRefresh(prefs.refresh ? 0 : 5) }), btn('Refresh now (Alt+R)', { icon: 'refresh', iconOnly: true, onclick: () => Adm.refreshAll() })));
  }

  // ── Live refresh ─────────────────────────────────────────────────
  // Only what can be seen is read: the open tab, the panel when it is open, and the status bar. Nothing is
  // read while the browser tab is hidden, while paused, or while the sign-in window waits.
  let pulseAt = 0, pulsing = false;
  async function readPulse() {
    if (pulsing) return;
    pulsing = true;
    try {
      const pulse = await api('/pulse');
      Adm.pulse = pulse;
      ((pulse.exams && pulse.exams.live) || []).forEach((e) => Adm.meet(e.mentorId, e.mentor));
      ((pulse.meetings && pulse.meetings.open) || []).forEach((m) => Adm.meet(m.ownerAccountId, m.owner));
    } catch (_) { /* the status bar says so */ }
    pulsing = false; pulseAt = Date.now();
    drawStatus(); drawRail(); drawSide();
    if (active && active.view.pulse) active.paint();
  }
  async function readSlow() {
    slow.at = Date.now();
    const [live, limits] = await Promise.allSettled([api('/live?window=15'), api('/rate-limits')]);
    if (live.status === 'fulfilled') slow.live = live.value;
    if (limits.status === 'fulfilled') slow.limits = limits.value;
    drawStatus();
  }
  function tick() {
    if (!Adm.me || document.hidden || Adm.signingIn || !prefs.refresh) return;
    const now = Date.now() + 500, step = prefs.refresh * 1000;      // the clock below ticks once a second
    if (now - pulseAt >= step) readPulse();
    if (now - slow.at >= Math.max(30000, step)) readSlow();
    if (prefs.panelOpen && now - panel.at >= step) readPanel(true);
    if (active && active.view.every && now - active.at >= Math.max(step, active.view.every * 1000)) active.refresh(true);
  }
  Adm.refreshAll = () => { if (active) active.refresh(); readPulse(); readPanel(); };

  // Run a change, say how it went, and show its effect at once. Returns the answer, or undefined when it failed.
  Adm.act = async (run, done) => {
    try {
      const result = await run();
      const text = typeof done === 'function' ? done(result) : done;
      if (text) notify(text);
      Adm.refreshAll();
      return result;
    } catch (error) { notify(error.message, 'bad'); return undefined; }
  };

  Adm.done = (text) => { notify(text); Adm.refreshAll(); };

  // ── Command palette ──────────────────────────────────────────────
  // Views, saved filters and actions at once; users from the server; running exams, open meetings and
  // recent records from what is loaded; an exam, meeting or job number opens directly.
  const rooms = { exams: [], meetings: [], at: 0 };
  async function readRooms() {
    if (Date.now() - rooms.at < 15000) return;
    rooms.at = Date.now();
    const [exams, meetings] = await Promise.allSettled([api('/exams?status=&limit=100'), api('/meetings?status=open&limit=50')]);
    if (exams.status === 'fulfilled') rooms.exams = exams.value.items;
    if (meetings.status === 'fulfilled') rooms.meetings = meetings.value.items;
  }
  function palette(start = '') {
    if (document.querySelector('.palette')) return;
    const origin = document.activeElement;
    let text = start, at = 0, found = [], people = [], turn = 0, waiting = 0, searching = false;
    const box = h('dialog.palette', { 'aria-label': 'Search or run a command' });
    const close = (run) => { clearTimeout(waiting); box.close(); box.remove(); if (run) run(); else if (origin && origin.isConnected) origin.focus({ preventScroll: true }); };
    const words = () => text.replace(/^>/, '').trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matches = (label) => { const l = label.toLowerCase(); return words().every((w) => l.includes(w)); };
    const list = () => {
      const only = text.startsWith('>'), term = text.trim(), out = [];
      const add = (group, items) => items.forEach((item, i) => out.push({ ...item, group: i ? '' : group }));
      if (!only && /^\d{11}$/.test(term.replace(/\s/g, ''))) { const id = term.replace(/\s/g, ''); add('Open by number', [{ label: `Exam ${id}`, icon: 'exam', run: () => go(address('exam', { id })) }, { label: `Meeting ${id}`, icon: 'meeting', run: () => go(address('meeting', { id })) }]); }
      if (!only && /^job_\w+$/.test(term)) add('Open by number', [{ label: `Job ${term}`, icon: 'queue', run: () => go(address('job', { id: term })) }]);
      if (!only && !term) add('Recently opened', prefs.recent.slice(0, 5).map((r) => ({ label: r.title, note: kinds[r.kind] && kinds[r.kind].label, icon: (kinds[r.kind] || {}).icon, run: () => go(r.hash) })));
      if (!only && term) {
        add('People', people.map((u) => ({ label: u.name || u.email, note: u.email, icon: 'user', run: () => go(address('user', { id: u.id })) })));
        add('Exams', rooms.exams.filter((e) => matches(`${e.title} ${e.id} ${e.mentor.name || ''} ${e.mentor.email || ''}`)).slice(0, 6).map((e) => ({ label: e.title, note: `${e.status}, ${e.id}`, icon: 'exam', run: () => go(address('exam', { id: e.id })) })));
        add('Meetings', rooms.meetings.filter((m) => matches(`${m.title} ${m.id} ${m.hostName || ''}`)).slice(0, 6).map((m) => ({ label: m.title, note: m.id, icon: 'meeting', run: () => go(address('meeting', { id: m.id })) })));
      }
      if (!only) add('Go to', [...areas.map((a) => ({ label: a.label, icon: a.icon, run: () => go(address(a.key)) })), ...areas.flatMap((a) => (a.places ? a.places().map((p) => ({ label: `${a.label}: ${p.label}`, icon: a.icon, run: () => go(p.hash) })) : []))].filter((c) => matches(c.label) && (term || !c.label.includes(':'))));
      add('Commands', commands.filter((c) => matches(c.label)).map((c) => ({ ...c, off: Adm.refusal(c.need) })));
      return out;
    };
    const search = () => {
      clearTimeout(waiting);
      const term = text.trim(), mine = turn += 1;
      if (term.length < 2 || term.startsWith('>')) { people = []; searching = false; return; }
      searching = true;
      waiting = setTimeout(async () => {
        // People as soon as they are found; rooms whenever their lists arrive.
        readRooms().then(() => mine === turn && box.isConnected && draw());
        const [reply] = await Promise.allSettled([api(`/users${Adm.query({ q: term, limit: 8 })}`)]);
        if (mine !== turn || !box.isConnected) return;
        people = reply.status === 'fulfilled' ? reply.value.items : [];
        searching = false;
        draw();
      }, 180);
    };
    const run = (item) => { if (item && !item.off) close(item.run); };
    const draw = () => {
      found = list();
      at = Math.max(0, Math.min(at, found.length - 1));
      paint(box, h('div.palette-in', icon('search'), h('input', { type: 'text', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'palette-list', 'aria-activedescendant': found.length ? `pal-${at}` : null, 'aria-label': 'Search or run a command', placeholder: 'A name, e-mail, exam, meeting, job or command', autocomplete: 'off', spellcheck: 'false', value: text,
        oninput: (e) => { text = e.target.value; at = 0; search(); draw(); },
        onkeydown: (e) => {
          const moves = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 };
          if (moves[e.key]) { e.preventDefault(); at = Math.max(0, Math.min(found.length - 1, at + moves[e.key])); draw(); const on = box.querySelector('.is-on'); if (on) on.scrollIntoView({ block: 'nearest' }); } else if (e.key === 'Enter') { e.preventDefault(); run(found[at]); }
        } }), searching && h('span.dim', 'Searching…')),
      h('div.palette-list', { id: 'palette-list', role: 'listbox' }, found.length ? found.map((item, i) => [item.group && h('div.palette-group', item.group),
        h('div.palette-item', { id: `pal-${i}`, role: 'option', 'aria-selected': String(i === at), 'aria-disabled': item.off ? 'true' : null, class: i === at && 'is-on', onclick: () => run(item), onpointermove: () => { if (at !== i) { at = i; draw(); } } }, icon(item.icon || 'right'), h('span', item.label), h('small', item.off || item.note), item.keys && h('kbd.ide-kbd', item.keys))]) : h('p.side-none', searching ? 'Searching…' : 'Nothing found')));
    };
    box.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
    box.addEventListener('pointerdown', (e) => { if (e.target === box) close(); });
    document.body.append(box);
    draw();
    readRooms().then(() => box.isConnected && draw());
    box.showModal();
    const input = box.querySelector('input');
    input.focus();
    input.setSelectionRange(text.length, text.length);
  }
  Adm.palette = palette;

  // ── Sign-in ──────────────────────────────────────────────────────
  // The same window opens at the start and over the page when the session ends; the page behind it stays.
  Adm.askSignIn = ({ expired = false } = {}) => new Promise((resolve) => {
    let email = (Adm.me && Adm.me.email) || '', password = '', shown = false, busy = false, error = '', caps = false;
    const box = h('dialog.signin', { 'aria-labelledby': 'signin-title', class: expired && 'signin-over' });
    const submit = async () => {
      if (busy) return;
      if (!email.trim() || !password) { error = 'Enter your e-mail address and password.'; draw(); return; }
      busy = true; error = ''; draw();
      try {
        const session = await api('/auth/login', { method: 'POST', signingIn: true, body: { email: email.trim(), password } });
        Adm.adopt(session);
        box.close(); box.remove();
        if (expired) { drawStatus(); drawTabs(); Adm.repaint(); notify('Signed in again.'); }
        resolve();
      } catch (e) {
        busy = false; password = ''; error = e.message.replace('Invalid administrator credentials.', 'The e-mail address or password is wrong.');
        draw();
        box.querySelector('#signin-password').focus();
      }
    };
    const draw = () => paint(box, h('div.win',
      h('header.win-bar', h('img', { src: $('emblem').src, alt: '', width: '15', height: '15' }), 'CodeLeaf admin'),
      h('aside.win-side', h('h2', 'In this console'), [['overview', 'Control room', 'Servers, databases, exams and meetings as they are now'], ['users', 'People and rooms', 'Edit, stop or remove any account, exam or meeting'], ['features', 'Features and limits', 'Switch parts of CodeLeaf on or off, and set how fast people may work'], ['events', 'Audit', 'Every change made here is recorded with your name']].map(([name, title, text]) => h('div.win-item', icon(name), h('div', h('strong', title), h('span', text))))),
      h('div.win-tabs', h('span.ide-tab.is-active', 'Sign in')),
      h('form.win-form', { novalidate: true, onsubmit: (e) => { e.preventDefault(); submit(); } },
        h('h1', { id: 'signin-title' }, expired ? 'Your session ended' : 'Administrator sign-in'),
        h('p.dim', expired ? 'Sign in again to go on. Your open tabs and unsaved changes are still here.' : 'This account is separate from the ones students and mentors use.'),
        h('div.win-row', h('label', { for: 'signin-email' }, 'Email'), h('input.ide-input', { id: 'signin-email', type: 'email', autocomplete: 'username', value: email, disabled: busy, 'aria-invalid': error ? 'true' : null, oninput: (e) => { email = e.target.value; } })),
        h('div.win-row', h('label', { for: 'signin-password' }, 'Password'), h('span.win-pass', h('input.ide-input', { id: 'signin-password', type: shown ? 'text' : 'password', key: 'pw', autocomplete: 'current-password', value: password, disabled: busy, 'aria-invalid': error ? 'true' : null, 'aria-describedby': 'signin-error',
          oninput: (e) => { password = e.target.value; }, onkeyup: (e) => { const on = e.getModifierState && e.getModifierState('CapsLock'); if (on !== caps) { caps = on; draw(); } } }), h('button.lnk', { type: 'button', 'aria-pressed': String(shown), onclick: () => { shown = !shown; draw(); box.querySelector('#signin-password').focus(); } }, shown ? 'Hide' : 'Show'))),
        h('div.win-row', h('span'), h('div', h('p.bad', { id: 'signin-error', role: 'alert' }, error), caps && !error && h('p.dim', 'Caps Lock is on'),
          h('button.ide-btn.ide-btn-primary', { type: 'submit', disabled: busy, 'aria-busy': busy ? 'true' : null }, busy ? 'Signing in…' : 'Sign in')))),
      h('footer.win-foot', h('span', window.location.host), h('span', h('kbd.ide-kbd', 'Enter'), ' Sign in'))));
    draw();
    box.addEventListener('cancel', (e) => e.preventDefault());
    document.body.append(box);
    box.showModal();
    box.querySelector(email ? '#signin-password' : '#signin-email').focus();
  });
  Adm.signOut = async () => {
    if (tabs.some((t) => t.dirty) && !(await ask({ title: 'Sign out?', text: 'Some tabs have changes that were not saved.', confirm: 'Sign out', danger: true, run: async () => true }))) return;
    try { await api('/auth/logout', { method: 'POST', signingIn: true }); } catch (_) { /* the session may have ended already */ }
    Adm.leaving = true;
    window.location.reload();
  };

  // ── Keyboard ─────────────────────────────────────────────────────
  document.addEventListener('keydown', (e) => {
    if (!Adm.me || Adm.signingIn) return;
    const ctrl = e.ctrlKey || e.metaKey, name = e.key.toLowerCase(), modal = document.querySelector('dialog[open]');
    const stop = (run) => { e.preventDefault(); run(); };
    if (ctrl && e.shiftKey && name === 'p') { if (!modal) stop(() => palette('>')); else e.preventDefault(); return; }
    if (ctrl && name === 'k') { if (!modal) stop(() => palette()); else e.preventDefault(); return; }
    if (modal) return;
    if (ctrl && name === 'b') stop(() => (window.matchMedia('(max-width: 900px)').matches ? document.body.classList.toggle('side-over') : toggleSide()));
    else if (ctrl && (name === 'j' || name === '`')) stop(() => togglePanel());
    else if (ctrl && name === 's') stop(() => { const forms = [...active.el.querySelectorAll('form.props[data-dirty]')], mine = forms.find((f) => f.contains(document.activeElement)) || forms[0]; if (mine) mine.requestSubmit(); });
    else if (e.altKey && name === 'w') stop(() => active && closeTab(active));
    else if (e.altKey && name === 'r') stop(() => Adm.refreshAll());
    else if (e.altKey && (name === 'pagedown' || name === 'pageup')) stop(() => stepTab(name === 'pagedown' ? 1 : -1));
    else if (name === 'escape' && document.body.classList.contains('side-over')) document.body.classList.remove('side-over');
    else if (name === '/' && !e.target.closest('input, textarea, select')) { const find = active && active.el.querySelector('input[type="search"]'); if (find) stop(() => { find.focus(); find.select(); }); }
  });

  // ── Start ────────────────────────────────────────────────────────
  Adm.start = async () => {
    try { Adm.adopt(await api('/auth/me', { signingIn: true })); } catch (error) { await Adm.askSignIn(); }
    $('app').hidden = false;
    layout();
    grip($('side-grip'), 'side', 170, () => Math.min(480, window.innerWidth * 0.4), (e) => e.clientX);
    grip($('panel-grip'), 'panel', 90, () => window.innerHeight * 0.65, (e) => -e.clientY);
    for (const kept of prefs.tabs) { const at = parse(kept.hash); if (!tabs.some((t) => t.key === at.key)) tabs.push(new Tab(at, kept.hash, kept.title)); }
    if (!window.location.hash) window.history.replaceState(null, '', address('overview'));
    window.addEventListener('hashchange', route);
    window.addEventListener('beforeunload', (e) => { if (!Adm.leaving && tabs.some((t) => t.dirty)) e.preventDefault(); });
    document.addEventListener('visibilitychange', tick);
    $('scrim').addEventListener('click', () => document.body.classList.remove('side-over'));
    drawBar(); drawStatus(); route(); drawPanel();
    readPulse(); readSlow(); readPanel();
    setInterval(tick, 1000);
  };
})();

;
/* admin/views-overview.js */
// ═══════════════════════════════════════════════════════════════════
// ADMIN CONSOLE: overview
// ═══════════════════════════════════════════════════════════════════
// The control room: what needs attention first, then traffic, servers, databases, rooms and runs.
// Fed by GET /pulse (shared with the status bar) and GET /live (the last hour of traffic).
(() => {
  const { h, api, state, toLink, code, num, ms, percent, bytes, span, time, plural, meter, chart, address, examLink, person, part, facts, icon, jobKind, NONE } = Adm;

  const PROJECTS = { core: 'Core: accounts, admin', exam: 'Exams', engine: 'Code runs and grading', collab: 'Meetings', app: 'CodeLeaf server' };
  const minutesLeft = (e) => (e.timed && e.durationMinutes && e.startedAt ? Math.round((Date.parse(e.startedAt) + e.durationMinutes * 60000 - Date.now()) / 60000) : null);

  // Each problem: what is wrong, what it means, where to act.
  function problems(p, slow) {
    const out = [], add = (tone, text, hint, hash, action) => out.push({ tone, text, hint, hash, action });
    const limits = slow.limits && slow.limits.load;
    if (p.platform) {
      if (p.platform.maintenance) add('bad', 'Maintenance is on', 'Students and mentors see the maintenance message.', address('features'), 'Features');
      if (p.platform.disabledFeatures.length) add('warn', `Switched off: ${Adm.switchedOff(p.platform).join(', ')}`, 'People who use these are told they are paused.', address('features'), 'Features');
    }
    (p.clusters || []).filter((c) => c.status === 'down').forEach((c) => add('bad', `Database cluster ${c.name} does not answer`, c.detail || 'Whatever keeps its data there cannot work.', address('services'), 'Services'));
    (p.clusters || []).filter((c) => c.usedPercent >= 80).forEach((c) => add(c.usedPercent >= 95 ? 'bad' : 'warn', `Database cluster ${c.name} is ${percent(c.usedPercent, 0)} full`, `${bytes(c.usedBytes)} of ${bytes(c.limitBytes)}. Writes stop when it is full.`, address('services', { section: 'data' }), 'Storage'));
    (p.projects || []).filter((s) => s.status === 'degraded').forEach((s) => add('bad', `${PROJECTS[s.project] || s.project} is failing`, `${percent(s.serverErrorPercent)} of its answers in the last 5 minutes were server errors.`, address('requests', { section: 'failed', params: { status: '5xx' } }), 'Failures'));
    if (p.traffic && p.traffic.serverErrors) add('bad', `${plural(p.traffic.serverErrors, 'server error')} in the last 5 minutes`, `Of ${plural(p.traffic.requests, 'request')}.`, address('requests', { section: 'failed', params: { status: '5xx' } }), 'Failures');
    if (p.traffic && p.traffic.requests >= 20 && p.traffic.failurePercent >= 25) add('warn', `${percent(p.traffic.failurePercent, 0)} of requests were refused or failed in the last 5 minutes`, 'Wrong passwords, missing rooms, rate limits and paused features count as well.', address('requests', { section: 'failed' }), 'Failures');
    if (p.queue && !p.queue.enabled) add('warn', 'The run queue is off', 'Every run starts at once, with no limit.', address('queue', { section: 'settings' }), 'Queue settings');
    if (p.queue && p.queue.oldestWaitingSeconds > 30) add(p.queue.oldestWaitingSeconds > 120 ? 'bad' : 'warn', `A run has waited ${span(p.queue.oldestWaitingSeconds)}`, `${num(p.queue.queued)} are waiting for ${plural(p.queue.slots, 'slot')}.`, address('queue'), 'Queue');
    if (p.traffic && p.traffic.rateLimited) add('info', `${plural(p.traffic.rateLimited, 'request')} rate-limited in the last 5 minutes`, limits && limits.multiplier < 1 ? 'Limits are tighter than set because the platform is busy.' : 'Someone is going faster than the limits allow.', address('limits', { section: 'blocked' }), 'Rate limits');
    ['projects', 'clusters', 'exams', 'meetings', 'traffic', 'queue'].filter((k) => p[k] === null).forEach((k) => add('warn', `The state of the ${k === 'projects' ? 'servers' : k} could not be read`, 'It is tried again in a few seconds.'));
    return out.sort((a, b) => ['bad', 'warn', 'info'].indexOf(a.tone) - ['bad', 'warn', 'info'].indexOf(b.tone));
  }

  Adm.kind('overview', { single: true, area: 'overview', label: 'Overview', icon: 'overview', create(tab) {
    const grid = (options) => new Adm.Grid({ onchange: () => tab.paint(), ...options });
    const servers = grid({ label: 'Servers', id: (r) => r.project, onopen: () => Adm.go(address('services')), columns: [
      { key: 'name', label: 'Server', cell: (s) => PROJECTS[s.project] || s.project },
      { key: 'state', label: 'State', cell: (s) => state(s.status, s.status === 'idle' ? 'off' : undefined) },
      { key: 'instances', label: 'Running', num: true, cell: (s) => num(s.instances) },
      { key: 'served', label: 'Answered', num: true, cell: (s) => num(s.requestsServed) },
      { key: 'errors', label: 'Errors', num: true, cell: (s) => h('span', { class: s.serverErrors && 'bad' }, num(s.serverErrors)) },
      { key: 'avg', label: 'Average', num: true, cell: (s) => ms(s.avgMs) },
      { key: 'memory', label: 'Memory', num: true, low: true, cell: (s) => bytes(s.maxMemoryBytes) },
      { key: 'cpu', label: 'CPU', num: true, low: true, cell: (s) => percent(s.maxCpuPercent, 0) },
      { key: 'seen', label: 'Last seen', low: true, cell: (s) => time(s.lastSeenAt) }] });
    const clusters = grid({ label: 'Database clusters', id: (r) => r.name, onopen: () => Adm.go(address('services', { section: 'data' })), columns: [
      { key: 'name', label: 'Cluster', cell: (c) => c.name },
      { key: 'state', label: 'State', cell: (c) => (c.status === 'memory' ? state('In memory', 'info') : state(c.status)) },
      { key: 'ping', label: 'Answers in', num: true, cell: (c) => ms(c.pingMs) },
      { key: 'used', label: 'Used', cell: (c) => (c.usedPercent === null ? h('span.dim', c.usedBytes === null ? 'Not measured' : bytes(c.usedBytes)) : h('span.used', meter(c.usedPercent / 100, c.usedPercent >= 95 ? 'bad' : c.usedPercent >= 80 ? 'warn' : ''), `${bytes(c.usedBytes)} of ${bytes(c.limitBytes)}`)) },
      { key: 'data', label: 'Databases', low: true, cell: (c) => h('span.cut.dim', (c.databases || []).map((d) => d.name.replace('codeleaf_', '')).join(', ') || NONE) }] });
    const exams = grid({ label: 'Live exams', id: (r) => r.roomId, onopen: (e) => Adm.go(address('exam', { id: e.roomId })), columns: [
      { key: 'title', label: 'Exam', cell: (e) => examLink(e.roomId, e.title) }, { key: 'mentor', label: 'Mentor', cell: (e) => person(e.mentorId, e.mentor) },
      { key: 'people', label: 'Students', num: true, cell: (e) => num(e.participantCount) }, { key: 'started', label: 'Started', cell: (e) => time(e.startedAt) },
      { key: 'left', label: 'Time left', num: true, cell: (e) => { const left = minutesLeft(e); return left === null ? h('span.dim', 'No limit') : left <= 0 ? 'Ending' : `${num(left)} min`; } }] });
    const meetings = grid({ label: 'Open meetings', id: (r) => r.roomId, onopen: (m) => Adm.go(address('meeting', { id: m.roomId })), columns: [
      { key: 'title', label: 'Meeting', cell: (m) => toLink(address('meeting', { id: m.roomId }), m.title || m.roomId) }, { key: 'owner', label: 'Owner', cell: (m) => person(m.ownerAccountId, m.owner) },
      { key: 'people', label: 'People', num: true, cell: (m) => num(m.participantCount) }, { key: 'opened', label: 'Opened', cell: (m) => time(m.createdAt) }, { key: 'active', label: 'Last activity', low: true, cell: (m) => time(m.activeAt) }] });
    const routes = grid({ label: 'Busiest requests', id: (r) => r.route, columns: Adm.routeColumns, sort: { key: 'count', dir: 'desc' } });
    const workGrid = grid({ label: 'Work by kind', onopen: () => Adm.go(address('queue')), columns: Adm.workColumns });

    return { every: 5, pulse: true, load: () => api('/live?window=60'), render() {
      const live = this.data, p = Adm.pulse, r = live.requests, c = live.counts, q = live.queue, tl = r.timeline || [];
      if (!p) return Adm.skeleton(12);
      const found = problems(p, Adm.slow);
      return h('div.page', { key: 'page' },
        part('Needs attention', { key: 'attention', tools: found.length > 0 && h('span.dim', plural(found.length, 'item')) }, found.length ? h('ul.issues', found.map((f) => h('li', { key: f.text, class: `issue-${f.tone}` }, icon(f.tone === 'bad' ? 'error' : f.tone === 'warn' ? 'warn' : 'info'), h('span', h('b', f.text), ' ', h('span.dim', f.hint)), f.hash && toLink(f.hash, f.action)))) : h('p.fine', icon('check'), 'Everything answers normally.')),
        h('div.now', { key: 'now' },
          part('Traffic, last hour', { key: 'traffic', tools: toLink(address('requests', { section: 'traffic' }), 'Details') }, r.available ? h('div.charts',
            chart(tl, { key: 'requests', label: 'Requests per minute' }), chart(tl, { key: 'errors', label: 'Refused or failed', tone: 'warn' }), chart(tl, { key: 'p95', label: 'Slowest 5% take', format: ms })) : Adm.empty('No requests recorded yet')),
          part('Right now', { key: 'now' }, facts([
            ['People online', toLink(address('users', { params: { online: 'true' } }), num(c.onlineUsers)), `${plural(c.activeSessions || 0, 'session')} open`],
            ['Accounts', toLink(address('users'), num(c.users)), `${num(c.newUsers24h)} new in 24 h`],
            ['Live exams', toLink(address('exams', { params: { status: 'live' } }), num(c.liveExams)), `${num(c.waitingExams)} waiting, ${num(c.examRooms)} in all`],
            ['Open meetings', toLink(address('meetings'), num(c.openMeetings)), `${plural(c.meetingParticipants || 0, 'person', 'people')} in them`],
            ['Runs', toLink(address('queue'), `${num(q.runningNow)} of ${num(q.slots)} slots`), `${num(q.queued)} waiting`],
            ['Runs finished', num(q.finishedInWindow), 'in the last hour'],
            ['Failed or refused', toLink(address('requests', { section: 'failed' }), percent(r.errorRate)), `${num(r.errors)} of ${num(r.requests)}, ${num(r.serverErrors)} by the server`],
            ['Half of answers in', ms(r.p50Ms), `99% in ${ms(r.p99Ms)}`]]))),
        h('div.halves', { key: 'rooms' },
          part('Live exams', { key: 'exams', tools: toLink(address('exams'), 'All exams') }, exams.view({ rows: p.exams && p.exams.live, none: p.exams ? 'No exam is running' : 'Could not be read' })),
          part('Open meetings', { key: 'meetings', tools: toLink(address('meetings'), 'All meetings') }, meetings.view({ rows: p.meetings && p.meetings.open, none: p.meetings ? 'No meeting is open' : 'Could not be read' }))),
        h('div.halves', { key: 'machines' },
          part('Servers', { key: 'servers', tools: toLink(address('services'), 'Services') }, servers.view({ rows: p.projects, none: 'No server has reported yet' })),
          part('Database clusters', { key: 'clusters', tools: toLink(address('services', { section: 'data' }), 'Storage') }, clusters.view({ rows: p.clusters, none: 'Could not be read' }))),
        h('div.halves', { key: 'work' },
          part('Busiest requests, last hour', { key: 'routes' }, routes.view({ rows: (r.routes || []).slice(0, 8), none: 'No requests in this hour' })),
          part('Work in the queue, last hour', { key: 'queue', tools: toLink(address('queue', { section: 'numbers' }), 'Queue') }, workGrid.view({ rows: Adm.workRows(q), none: 'Nothing ran in this hour' }))));
    } };
  } });

  // Shared with the Requests and Queue views.
  Adm.routeColumns = [
    { key: 'route', label: 'Request', cell: (r) => h('span.mono.cut', { title: r.route }, r.route), sort: (r) => r.route },
    { key: 'count', label: 'Count', num: true, cell: (r) => num(r.count), sort: (r) => r.count },
    { key: 'errors', label: 'Failed', num: true, cell: (r) => h('span', { class: r.errors && 'warn' }, num(r.errors)), sort: (r) => r.errors },
    { key: 'avg', label: 'Average', num: true, cell: (r) => ms(r.avgMs), sort: (r) => r.avgMs },
    { key: 'p95', label: 'Slowest 5%', num: true, low: true, cell: (r) => ms(r.p95Ms), sort: (r) => r.p95Ms },
    { key: 'max', label: 'Longest', num: true, low: true, cell: (r) => ms(r.maxMs), sort: (r) => r.maxMs }];
  // One row per kind of work: waiting and running now, and what finished in the window.
  Adm.workRows = (q) => {
    const kinds = new Map(), of = (kind) => kinds.get(kind) || kinds.set(kind, { id: kind, waiting: 0, running: 0, done: 0, failed: 0, waitMs: null, runMs: null, maxRunMs: null }).get(kind);
    Object.entries(q.activeByKind || {}).forEach(([kind, n]) => Object.assign(of(kind), { waiting: n.queued || 0, running: n.running || 0 }));
    (q.recent || []).forEach((r) => { const row = of(r.kind); if (r.status === 'done') Object.assign(row, { done: r.count, waitMs: r.avgWaitMs, runMs: r.avgRunMs, maxRunMs: r.maxRunMs }); else if (r.status === 'failed') row.failed = r.count; });
    return [...kinds.values()];
  };
  Adm.workColumns = [
    { key: 'kind', label: 'Work', cell: (w) => jobKind(w.id) }, { key: 'waiting', label: 'Waiting', num: true, cell: (w) => num(w.waiting) }, { key: 'running', label: 'Running', num: true, cell: (w) => num(w.running) },
    { key: 'done', label: 'Done', num: true, cell: (w) => num(w.done) }, { key: 'failed', label: 'Failed', num: true, cell: (w) => h('span', { class: w.failed && 'bad' }, num(w.failed)) },
    { key: 'wait', label: 'Average wait', num: true, low: true, cell: (w) => ms(w.waitMs) }, { key: 'run', label: 'Average run', num: true, cell: (w) => ms(w.runMs) }, { key: 'max', label: 'Longest run', num: true, low: true, cell: (w) => ms(w.maxRunMs) }];

  Adm.area({ key: 'overview', label: 'Overview', icon: 'overview', flag: () => {
    const p = Adm.pulse, down = p && ((p.clusters || []).some((c) => c.status === 'down') || (p.platform && p.platform.maintenance));
    return down ? { tone: 'bad', text: 'needs attention' } : null;
  }, explorer: () => {
    const p = Adm.pulse || {};
    return [
      Adm.roomGroup('Live exams', 'exam', p.exams, 'live', 'No exam is running'),
      Adm.roomGroup('Open meetings', 'meeting', p.meetings, 'open', 'No meeting is open'),
      { title: 'Servers', none: 'Not reported yet', items: (p.projects || []).map((s) => ({ label: PROJECTS[s.project] || s.project, hash: address('services'), on: false, tone: { healthy: 'good', degraded: 'bad' }[s.status] || 'off' })) },
      { title: 'Database clusters', none: 'Not measured yet', items: (p.clusters || []).map((c) => ({ label: c.name, hash: address('services', { section: 'data' }), on: false, tone: { healthy: 'good', down: 'bad', memory: 'info' }[c.status] || 'off', count: c.usedPercent === null ? undefined : percent(c.usedPercent, 0) })) },
    ];
  } });
  Adm.PROJECTS = PROJECTS;
  Adm.minutesLeft = minutesLeft;
})();

;
/* admin/views-people.js */
// ═══════════════════════════════════════════════════════════════════
// ADMIN CONSOLE: users
// ═══════════════════════════════════════════════════════════════════
// The list (server-side search, filters, sort and paging, changes to several at once) and one account.
(() => {
  const { h, api, btn, state, num, time, exact, plural, address, part, facts, copyable, toLink, examLink, Grid, Pages, Form, ask, act } = Adm;
  const at = (id, rest = '') => `/users/${encodeURIComponent(id)}${rest}`;
  const PROVIDERS = { password: 'Password', google: 'Google', github: 'GitHub' };
  const accountState = (u) => (u.status === 'suspended' ? state('Suspended') : u.emailVerified === false ? state('Not verified', 'warn') : u.online ? state('Online') : state('Active', 'off'));

  // ── Changes ──────────────────────────────────────────────────────
  const who = (u) => u.name || u.email;
  const suspend = (u) => ask({ title: `Suspend ${who(u)}?`, text: `${u.email} is signed out everywhere and cannot sign in until you activate the account again. Exams and meetings they made stay.`, confirm: 'Suspend', danger: true, run: async () => { await api(at(u.id, '/status'), { method: 'POST', body: { status: 'suspended' } }); return true; } }).then((ok) => ok && Adm.done('The account is suspended.'));
  const activate = (u) => act(() => api(at(u.id, '/status'), { method: 'POST', body: { status: 'active' } }), 'The account is active again.');
  const signOut = (u) => ask({ title: `Sign ${who(u)} out everywhere?`, text: 'Every browser they use has to sign in again. A running exam asks them to sign in before they can go on.', confirm: 'Sign out', run: async () => api(at(u.id, '/sign-out'), { method: 'POST' }) }).then((done) => done && Adm.done(`Signed out of ${plural(done.sessions, 'session')}.`));
  const sendReset = (u) => act(() => api(at(u.id, '/password-reset'), { method: 'POST' }), (r) => `A reset link was sent to ${r.sentTo}.`);
  const remove = (u) => ask({ title: `Delete ${who(u)}?`, text: ['The account, its profile and its sessions are erased. This cannot be undone.', 'To only keep them out, suspend the account instead.'], confirm: 'Delete account', danger: true, type: u.email, run: async () => { await api(at(u.id), { method: 'DELETE' }); return true; } }).then((ok) => { if (ok) { Adm.closeTab(`user:${u.id}`); Adm.done(`${u.email} was deleted.`); } });
  async function create() {
    const made = await ask({ title: 'Add a user', confirm: 'Add user', fields: [
      { key: 'name', label: 'Full name', required: true, maxlength: 200 }, { key: 'email', label: 'E-mail address', input: 'email', required: true, maxlength: 254, check: (v) => (/^\S+@\S+\.\S+$/.test(v) ? '' : 'Not an e-mail address') }, { key: 'college', label: 'College', required: true, maxlength: 300 },
      { key: 'invite', label: 'Invitation', kind: 'bool', value: true, on: 'E-mail a link to choose a password', offLabel: 'Do not e-mail now', help: 'The link works for 3 days. You can send another later.' }],
      run: (v) => api('/users', { method: 'POST', body: { name: v.name.trim(), email: v.email.trim(), college: v.college.trim(), invite: !!v.invite } }) });
    if (!made) return;
    Adm.done(made.invited ? `${made.user.email} was added and invited.` : `${made.user.email} was added. No invitation was sent.`);
    Adm.go(address('user', { id: made.user.id }));
  }
  Adm.command({ label: 'Add a user', icon: 'plus', need: 'operate', run: create });

  const actionsOf = (u) => [
    { label: 'Send a reset link', icon: 'mail', need: 'operate', off: u.status === 'suspended' && 'The account is suspended', run: () => sendReset(u) },
    { label: 'Sign out everywhere', icon: 'signout', need: 'operate', off: u.activeSessions === 0 && 'Not signed in anywhere', run: () => signOut(u) },
    u.status === 'suspended' ? { label: 'Activate', icon: 'check', need: 'operate', run: () => activate(u) } : { label: 'Suspend', icon: 'stop', need: 'operate', run: () => suspend(u) }, null,
    { label: 'Their requests', icon: 'requests', run: () => Adm.go(address('requests', { section: 'all', params: { userId: u.id } })) },
    { label: 'Their events', icon: 'events', run: () => Adm.go(address('events', { params: { target: u.id } })) },
    { label: 'Copy e-mail address', icon: 'copy', run: () => Adm.copy(u.email) }, null,
    { label: 'Delete…', icon: 'trash', danger: true, need: 'operate', run: () => remove(u) }];

  // ── The list ─────────────────────────────────────────────────────
  const FILTERS = ['q', 'status', 'verified', 'online', 'college', 'createdAfter', 'createdBefore', 'sort'];
  const daysAgo = (days) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - days); return d.toISOString(); };
  const day = (iso) => (iso ? new Date(iso).toLocaleDateString('en-CA') : '');

  Adm.kind('users', { single: true, area: 'users', label: 'Users', icon: 'users', create(tab) {
    let filters = {}, typing = 0;
    const read = async (limit, cursor) => { const d = await api(`/users${Adm.query({ ...filters, limit, cursor })}`); d.items.forEach((u) => Adm.meet(u.id, u)); return { items: d.items, next: d.meta.nextCursor, meta: d.meta }; };
    const pages = new Pages(read, { size: 100, most: 200 });
    const set = (changes) => tab.go('', { ...filters, ...changes }, { replace: true });
    const later = (changes) => { Object.assign(filters, changes); tab.paint(); clearTimeout(typing); typing = setTimeout(() => set({}), 250); };
    const sorts = { newest: ['joined', 'desc'], oldest: ['joined', 'asc'], name: ['name', 'asc'], email: ['email', 'asc'] };
    const grid = new Grid({ label: 'Users', bulk: true, onchange: () => tab.paint(), onopen: (u) => Adm.go(address('user', { id: u.id })), menu: (u) => [{ label: 'Open', icon: 'open', hint: 'Enter', run: () => Adm.go(address('user', { id: u.id })) }, null, ...actionsOf(u)], columns: [
      { key: 'name', label: 'Name', cell: (u) => toLink(address('user', { id: u.id }), u.name || 'No name'), server: () => set({ sort: 'name' }) },
      { key: 'email', label: 'E-mail', cell: (u) => u.email, server: () => set({ sort: 'email' }) },
      { key: 'state', label: 'State', cell: accountState },
      { key: 'college', label: 'College', low: true, cell: (u) => h('span.cut', { title: u.college || null }, u.college || '') },
      { key: 'sessions', label: 'Sessions', num: true, cell: (u) => num(u.activeSessions) },
      { key: 'requests', label: 'Requests, 7 d (no polling)', num: true, low: true, cell: (u) => num(u.requests7d) },
      { key: 'failed', label: 'Failed, 7 d', num: true, low: true, cell: (u) => h('span', { class: u.failed7d && 'warn' }, num(u.failed7d)) },
      { key: 'seen', label: 'Last seen', cell: (u) => time(u.lastSeenAt || u.lastRequestAt) },
      { key: 'joined', label: 'Joined', cell: (u) => time(u.createdAt), first: 'desc', server: (dir) => set({ sort: dir === 'asc' ? 'oldest' : '' }) }] });
    async function many(action, verb, text) {
      const chosen = grid.chosen(), ids = chosen.map((u) => u.id);
      if (ids.length > 100) { Adm.notify('Select at most 100 accounts at a time.', 'warn'); return; }
      const result = await ask({ title: `${verb} ${plural(ids.length, 'account')}?`, text: [text, h('p.dim', chosen.slice(0, 6).map((u) => u.email).join(', ') + (chosen.length > 6 ? ` and ${chosen.length - 6} more` : ''))], confirm: verb, danger: action === 'suspend', run: () => api('/users/bulk', { method: 'POST', body: { action, userIds: ids } }) });
      if (!result) return;
      grid.clear();
      if (result.done.length) Adm.done(`${plural(result.done.length, 'account')} ${{ suspend: 'suspended', activate: 'activated', sign_out: 'signed out' }[action]}.`); else Adm.refreshAll();
      if (result.failed.length) Adm.notify(`Not done for ${plural(result.failed.length, 'account')}: ${result.failed[0].message}`, 'bad');
    }
    return { every: 15,
      route(section, params) {
        const next = Object.fromEntries(FILTERS.filter((k) => params[k]).map((k) => [k, params[k]])), same = JSON.stringify(next) === JSON.stringify(this.asked);
        this.asked = next; filters = { ...next };
        const [key, dir] = sorts[filters.sort || 'newest'] || sorts.newest;
        grid.sort = { key, dir };
        if (!same) { pages.reset(); grid.clear(); }
        return !same;
      },
      load: () => pages.refresh(), arrived: (commit) => commit(),
      render() {
        const { total, matched } = pages.meta, filtered = FILTERS.some((k) => k !== 'sort' && filters[k]), count = grid.selected.size;
        return h('div.fill', { key: 'list' },
          h('div.tools', { key: 'tools' }, Adm.searchBox('Name, e-mail or college', filters.q || '', (q) => later({ q })),
            Adm.choice('State', filters.status || { true: 'verified', false: 'unverified' }[filters.verified], [['', 'Any'], ['active', 'Active'], ['suspended', 'Suspended'], ['verified', 'Verified'], ['unverified', 'Not verified']], (to) => { const verified = { verified: 'true', unverified: 'false' }[to] || ''; set({ status: verified ? '' : to, verified }); }),
            h('label.check', h('input', { type: 'checkbox', checked: filters.online === 'true', onchange: (e) => set({ online: e.target.checked ? 'true' : '' }) }), 'Online now'),
            h('label.pick', h('span', 'Joined'), h('input.ide-input', { type: 'date', value: day(filters.createdAfter), onchange: (e) => set({ createdAfter: e.target.value ? new Date(`${e.target.value}T00:00`).toISOString() : '' }) })),
            h('label.pick', h('span', 'to'), h('input.ide-input', { type: 'date', value: day(filters.createdBefore), onchange: (e) => set({ createdBefore: e.target.value ? new Date(`${e.target.value}T23:59:59`).toISOString() : '' }) })),
            filters.college && btn(`College: ${filters.college}`, { icon: 'close', kind: 'quiet', title: 'Remove this filter', onclick: () => set({ college: '' }) }),
            filtered && btn('Clear', { kind: 'quiet', onclick: () => tab.go('', {}, { replace: true }) }), filtered && btn('Save this filter', { icon: 'star', iconOnly: true, onclick: () => Adm.saveFilter('users', window.location.hash) }),
            h('span.tools-gap'), btn('Save these users as a CSV file', { icon: 'download', iconOnly: true, need: 'operate', onclick: () => act(() => Adm.download('/exports/users.csv', filters), (t) => t) }), btn('Add user', { icon: 'plus', need: 'operate', onclick: create })),
          count > 0 && h('div.picked', { key: 'picked' }, h('b', `${num(count)} selected`),
            btn('Sign out', { need: 'operate', onclick: () => many('sign_out', 'Sign out', 'Every browser they use has to sign in again.') }), btn('Suspend', { need: 'operate', onclick: () => many('suspend', 'Suspend', 'They are signed out and cannot sign in until you activate them again.') }), btn('Activate', { need: 'operate', onclick: () => many('activate', 'Activate', 'Suspended accounts can sign in again.') }), btn('Clear selection', { kind: 'quiet', onclick: () => { grid.clear(); tab.paint(); } })),
          grid.view({ fill: true, rows: pages.rows, loading: tab.loading, none: 'No user matches', hint: filtered && 'Try fewer filters.', foot: pages.rows && Adm.loadMore(pages.rows.length, matched ?? total, pages.next && (() => pages.grow(() => tab.paint())), pages.more, 'user') }));
      } };
  } });

  // ── One account ──────────────────────────────────────────────────
  Adm.kind('user', { area: 'users', label: 'User', icon: 'user', recent: true, create(tab) {
    let section = 'profile';
    const form = new Form(), id = tab.id, table = (options) => new Grid({ onchange: () => tab.paint(), ...options });
    const sessions = table({ label: 'Sessions', columns: [
      { key: 'seen', label: 'Last seen', cell: (s) => time(s.lastSeenAt) }, { key: 'device', label: 'Browser', wrap: true, cell: (s) => h('span', { title: s.userAgent }, browser(s.userAgent)) }, { key: 'ip', label: 'Address', cell: (s) => h('span.mono', s.ip || '') }, { key: 'from', label: 'Signed in', cell: (s) => time(s.createdAt) }, { key: 'to', label: 'Ends', low: true, cell: (s) => time(s.expiresAt) },
      { key: 'end', label: '', cell: (s) => btn('End', { need: 'operate', kind: 'quiet', onclick: () => act(() => api(at(id, `/sessions/${encodeURIComponent(s.id)}`), { method: 'DELETE' }), 'The session was ended.') }) }] });
    const hosted = table({ label: 'Exams they made', onopen: (e) => Adm.go(address('exam', { id: e.id })), columns: [{ key: 'title', label: 'Exam', cell: (e) => examLink(e.id, e.title) }, { key: 'id', label: 'Room', low: true, cell: (e) => h('span.mono', e.id) }, { key: 'status', label: 'State', cell: (e) => state(e.status) }, { key: 'made', label: 'Created', cell: (e) => time(e.createdAt) }] });
    const joined = table({ label: 'Exams they took', id: (e) => `${e.roomId}/${e.studentId}`, onopen: (e) => Adm.go(address('student', { id: `${e.roomId}~${e.studentId}` })), columns: [
      { key: 'room', label: 'Exam', cell: (e) => examLink(e.roomId) }, { key: 'name', label: 'Wrote as', cell: (e) => toLink(address('student', { id: `${e.roomId}~${e.studentId}` }), `${e.name}, ${e.rollNo}`) }, { key: 'score', label: 'Score', num: true, cell: (e) => num(e.score, 2) }, { key: 'answered', label: 'Answered', num: true, cell: (e) => num(e.answered) }, { key: 'state', label: 'State', cell: (e) => (e.kicked ? state('Removed', 'bad') : e.finished ? state('Submitted', 'off') : state('Not submitted', 'info')) }, { key: 'at', label: 'Joined', cell: (e) => time(e.joinedAt) }] });
    const meetings = table({ label: 'Meetings', onopen: (m) => Adm.go(address('meeting', { id: m.id })), columns: [{ key: 'title', label: 'Meeting', cell: (m) => toLink(address('meeting', { id: m.id }), m.title || m.id) }, { key: 'id', label: 'Room', cell: (m) => h('span.mono', m.id) }, { key: 'state', label: 'State', cell: (m) => (m.isOpen ? state('Open') : state('Closed')) }, { key: 'made', label: 'Created', cell: (m) => time(m.createdAt) }] });
    const jobs = table({ label: 'Runs', onopen: Adm.openJob, menu: Adm.jobMenu, columns: Adm.jobColumns().filter((c) => c.key !== 'owner') });
    const requests = table({ label: 'Requests', id: (r) => r.correlationId + r.at, columns: Adm.requestColumns().filter((c) => c.key !== 'who') });
    const signins = table({ label: 'Sign-ins', columns: [{ key: 'at', label: 'Time', cell: (e) => time(e.createdAt) }, { key: 'kind', label: 'What', cell: (e) => Adm.actionName(`auth.${e.kind}`) }, { key: 'ok', label: 'Result', cell: (e) => state(e.success ? 'Success' : 'Failed') }, { key: 'ip', label: 'Address', cell: (e) => h('span.mono', e.ip || '') }, { key: 'browser', label: 'Browser', low: true, cell: (e) => h('span', { title: e.userAgent }, browser(e.userAgent)) }, { key: 'why', label: 'Reason', low: true, cell: (e) => (e.reason ? Adm.plain(e.reason) : '') }] });
    const events = table({ label: 'Events', columns: Adm.eventColumns() });
    const save = async (draft) => { const body = {}; if ('name' in draft) body.name = draft.name.trim(); if ('college' in draft) body.college = draft.college.trim(); if ('emailVerified' in draft) body.emailVerified = !!draft.emailVerified; await api(at(id), { method: 'PATCH', body }); Adm.done('The account was saved.'); };

    return { every: 10, form, get title() { return this.data && (this.data.user.name || this.data.user.email); }, get dirty() { return form.dirty; },
      route(next) { const before = section; section = next || 'profile'; return section === 'events' && before !== section; },
      async load() {
        const [detail, log] = await Promise.all([api(at(id)), section === 'events' ? api(`/events${Adm.query({ target: id, limit: 100 })}`) : null]);
        return { ...detail, log: log ? log.items : this.data && this.data.log };
      },
      arrived(d) { Adm.meet(id, d.user); form.sync({ name: d.user.name || '', college: d.user.college || '', emailVerified: !!d.user.emailVerified }); },
      render() {
        const d = this.data, u = { ...d.user, id, activeSessions: d.activeSessions }, a = d.activity;
        const more = Object.entries(d.user).filter(([k, v]) => !['_id', 'name', 'email', 'college', 'emailVerified', 'status', 'createdAt', 'updatedAt', 'providers', 'avatar', 'cover'].includes(k) && !Adm.isBlank(v));
        const body = {
          profile: () => [
            part('Account', { key: 'edit' }, form.view([
              { key: 'name', label: 'Full name', required: true, maxlength: 200, help: 'Shown to everyone they meet or write an exam for.' }, { key: 'college', label: 'College', required: true, maxlength: 300 },
              { key: 'emailVerified', label: 'E-mail verified', kind: 'bool', on: 'Verified', offLabel: 'Not verified', help: 'An unverified person cannot sign in. Switching this off signs them out everywhere.' }], { need: 'operate', save, onchange: () => tab.paint() })),
            part('Details', { key: 'facts' }, facts([['E-mail', copyable(u.email)], ['Account ID', copyable(id)], ['State', accountState(u)], ['Joined', exact(u.createdAt)], ['Last changed', exact(u.updatedAt)], ['Signs in with', (u.providers || []).map((p) => PROVIDERS[p] || p).join(', ')], ['Open sessions', num(d.activeSessions)], ['Requests, 7 days', num(a.totals.requests7d), `${num(a.totals.failed7d)} failed. Pages refreshing by themselves are not counted.`],
              ...more.map(([k, v]) => [Adm.words(k), typeof v === 'object' ? h('span.mono.break', JSON.stringify(v)) : String(v)])]))],
          sessions: () => part('Sessions', { hint: 'Browsers where this person is signed in.', tools: btn('End all', { need: 'operate', off: !d.sessions.length && 'No session is open', onclick: () => signOut(u) }) }, sessions.view({ rows: d.sessions, none: 'Not signed in anywhere' })),
          exams: () => [part('Made as mentor', {}, hosted.view({ rows: d.examsHosted, none: 'No exam made' })), part('Taken as student', {}, joined.view({ rows: d.examsJoined, none: 'No exam taken' }))],
          meetings: () => part('Meetings they own', {}, meetings.view({ rows: d.meetingsHosted, none: 'No meeting' })),
          runs: () => part('Latest runs', {}, jobs.view({ rows: d.jobs, none: 'No runs' })),
          requests: () => part('Latest requests', { tools: toLink(address('requests', { section: 'all', params: { userId: id } }), 'Open in Requests') }, requests.view({ rows: a.recent, none: 'No requests' })),
          signins: () => part('Sign-ins and password changes', {}, signins.view({ rows: d.authEvents, none: 'No sign-ins recorded' })),
          events: () => part('Changes and events about this account', {}, events.view({ rows: d.log, loading: !d.log, none: 'No events' })),
        };
        return Adm.record({ tab, title: u.name || u.email, sub: u.email, status: accountState(u), section, sections: [['profile', 'Profile'], ['sessions', 'Sessions', d.sessions.length], ['exams', 'Exams', d.examsHosted.length + d.examsJoined.length], ['meetings', 'Meetings', d.meetingsHosted.length], ['runs', 'Runs', d.jobs.length], ['requests', 'Requests'], ['signins', 'Sign-ins'], ['events', 'Events']],
          actions: [btn('Send reset link', { icon: 'mail', need: 'operate', off: u.status === 'suspended' && 'The account is suspended', onclick: () => sendReset(u) }), u.status === 'suspended' ? btn('Activate', { icon: 'check', need: 'operate', onclick: () => activate(u) }) : btn('Suspend', { icon: 'stop', need: 'operate', onclick: () => suspend(u) }), btn('More actions', { icon: 'more', iconOnly: true, onclick: (e) => Adm.menu(actionsOf(u), e.currentTarget) })] }, (body[section] || body.profile)());
      } };
  } });
  // "Chrome 131 on Windows" out of a user agent
  function browser(agent) {
    const text = String(agent || ''), name = /(Edg|OPR|Firefox|Chrome|Version)\/(\d+)/.exec(text), system = /Windows|Android|iPhone|iPad|Mac OS X|CrOS|Linux/.exec(text);
    if (!name) return text || 'Unknown';
    return `${{ Edg: 'Edge', OPR: 'Opera', Version: 'Safari' }[name[1]] || name[1]} ${name[2]}${system ? ` on ${{ 'Mac OS X': 'macOS', CrOS: 'ChromeOS' }[system[0]] || system[0]}` : ''}`;
  }

  const places = () => [{ label: 'Everyone', hash: address('users'), icon: 'users' }, { label: 'Online now', hash: address('users', { params: { online: 'true' } }), icon: 'user' }, { label: 'Suspended', hash: address('users', { params: { status: 'suspended' } }), icon: 'lock' }, { label: 'Not verified', hash: address('users', { params: { verified: 'false' } }), icon: 'mail' }, { label: 'Joined today', hash: address('users', { params: { createdAfter: daysAgo(0) } }), icon: 'plus' }, { label: 'Joined in 7 days', hash: address('users', { params: { createdAfter: daysAgo(7) } }), icon: 'clock' }];
  Adm.area({ key: 'users', label: 'Users', icon: 'users', places, tools: () => btn('Add a user', { icon: 'plus', iconOnly: true, need: 'operate', onclick: create }), explorer: () => [{ title: 'Filters', items: places() }, Adm.savedGroup('users')] });
})();

;
/* admin/views-rooms.js */
// ═══════════════════════════════════════════════════════════════════
// ADMIN CONSOLE: exams, students and meetings
// ═══════════════════════════════════════════════════════════════════
(() => {
  const { h, api, btn, state, num, time, exact, plural, address, part, facts, copyable, toLink, examLink, person, Grid, Pages, Form, ask, act, bytes, NONE, toLocalInput, fromLocalInput } = Adm;
  const examPath = (id, rest = '') => `/exams/${encodeURIComponent(id)}${rest}`;
  const TYPES = { coding: 'Coding', mcq: 'Multiple choice', query: 'MongoDB', sql: 'SQL', mongodb: 'MongoDB' };
  const typeName = (t) => TYPES[t] || t;
  const examState = (status) => state(status, { live: 'good', waiting: 'info', ended: 'off' }[status]);
  const settle = (promise, text) => promise.then((result) => { if (result) Adm.done(typeof text === 'function' ? text(result) : text); return result; });

  // ── Exam changes ─────────────────────────────────────────────────
  const startExam = (e) => settle(ask({ title: `Start ${e.title}?`, text: [`The clock starts for ${plural(e.participantCount || 0, 'student')} waiting in the room, and new students can go straight in.`, e.schedule && 'This replaces the scheduled start.'], confirm: 'Start exam', run: () => api(examPath(e.id, '/start'), { method: 'POST' }) }), (r) => (r.alreadyLive ? 'The exam was already running.' : 'The exam is running.'));
  const extendExam = (e) => settle(ask({ title: `Add time to ${e.title}`, text: 'Every student gets the extra minutes. The countdown on their page follows within half a minute.', confirm: 'Add time', fields: [{ key: 'minutes', label: 'Minutes', kind: 'number', min: 1, max: 300, value: 10, help: 'An exam can last 300 minutes in all.' }], run: ({ minutes }) => api(examPath(e.id, '/extend'), { method: 'POST', body: { minutes: Number(minutes) } }) }), (r) => `The exam now lasts ${plural(r.settings.durationMinutes, 'minute')}.`);
  const lockExam = (e, locked) => act(() => api(examPath(e.id, '/lock'), { method: 'PUT', body: { locked } }), locked ? 'New students can no longer join. Those inside go on.' : 'New students can join again.');
  const endExam = (e) => settle(ask({ title: `End ${e.title}?`, text: 'Writing stops for everybody. The answers submitted so far count, and results become final. An ended exam cannot be started again.', confirm: 'End exam', danger: true, type: e.status === 'live' && e.participantCount ? 'END' : '', run: () => api(examPath(e.id, '/complete'), { method: 'POST' }) }), 'The exam has ended.');
  const deleteExam = (e) => ask({ title: `Delete ${e.title}?`, text: `The room ${e.id}, its questions, files, ${plural(e.participantCount || 0, 'student')} and all answers are erased. This cannot be undone. Export the results first if you need them.`, confirm: 'Delete exam', danger: true, type: e.id, run: async () => { await api(examPath(e.id), { method: 'DELETE' }); return true; } }).then((ok) => { if (ok) { Adm.closeTab(`exam:${e.id}`); Adm.done(`${e.title} was deleted.`); } });
  const exportResults = (e) => act(() => Adm.download(`/exports/exams/${encodeURIComponent(e.id)}/results.csv`), (t) => t);
  const over = 'The exam has ended';
  const examActions = (e) => [
    { label: 'Start now', icon: 'play', need: 'operate', off: e.status === 'live' ? 'It is running' : e.status === 'ended' && over, run: () => startExam(e) },
    { label: 'Add time', icon: 'clock', need: 'operate', off: e.status !== 'live' ? 'Only while it runs' : e.timed === false && 'It has no time limit', run: () => extendExam(e) },
    e.lockedByMentor ? { label: 'Open to new students', icon: 'unlock', need: 'operate', off: e.status === 'ended' && over, run: () => lockExam(e, false) } : { label: 'Close to new students', icon: 'lock', need: 'operate', off: e.status === 'ended' && over, run: () => lockExam(e, true) }, null,
    { label: 'Export results', icon: 'download', need: 'operate', run: () => exportResults(e) },
    { label: 'Events', icon: 'events', run: () => Adm.go(address('events', { params: { target: e.id } })) }, { label: 'Copy room number', icon: 'copy', run: () => Adm.copy(e.id) }, null,
    { label: 'End exam…', icon: 'stop', danger: true, need: 'operate', off: e.status === 'ended' && over, run: () => endExam(e) }, { label: 'Delete…', icon: 'trash', danger: true, need: 'operate', run: () => deleteExam(e) }];

  // ── Exam list ────────────────────────────────────────────────────
  const statusChoices = [['active', 'Running and waiting'], ['live', 'Running'], ['waiting', 'Waiting'], ['ended', 'Ended'], ['all', 'All']];
  // Exams and meetings are found by title among the loaded rows; the server pages them by date only.
  function roomList(tab, { what, columns, read, onopen, menu, choices, first, exportTo, find }) {
    let status = first, text = '';
    const pages = new Pages((limit, before) => read(status, limit, before).then((d) => ({ items: d.items, next: d.meta.nextBefore, meta: d.meta })), { size: 50, most: 200 });
    const grid = new Grid({ label: what, onchange: () => tab.paint(), onopen, menu, columns });
    return { every: 15,
      route(section, params) { const next = params.status || first, same = this.asked === next; this.asked = status = next; if (!same) pages.reset(); return !same; },
      load: () => pages.refresh(), arrived: (commit) => commit(),
      render() {
        const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean), all = pages.rows, rows = all && all.filter((r) => { const line = find(r).toLowerCase(); return words.every((w) => line.includes(w)); });
        const number = /^\d{11}$/.test(text.replace(/\s/g, '')) && text.replace(/\s/g, '');
        return h('div.fill', { key: 'list' }, h('div.tools', { key: 'tools' }, Adm.searchBox('Title, person or room number', text, (v) => { text = v; tab.paint(); }),
          Adm.choice('Show', status, choices, (v) => tab.go('', v === first ? {} : { status: v }, { replace: true })), number && !rows.length && btn(`Open ${number}`, { icon: 'open', onclick: () => onopen({ id: number }) }),
          h('span.tools-gap'), exportTo && btn('Export', { icon: 'download', kind: 'quiet', need: 'operate', title: 'Save this list as a CSV file', onclick: () => act(() => Adm.download(exportTo, { status: status === 'all' ? '' : status === 'active' ? 'live,waiting' : status }), (t) => t) })),
        grid.view({ fill: true, rows, loading: tab.loading, none: words.length ? 'No loaded room matches' : `No ${what.toLowerCase()} here`, hint: words.length && pages.next ? 'Only the loaded rooms are searched. Load more below, or type a full room number.' : '',
          foot: rows && Adm.loadMore(rows.length, null, pages.next && (() => pages.grow(() => tab.paint())), pages.more, what === 'Exams' ? 'exam' : 'meeting') }));
      } };
  }
  Adm.kind('exams', { single: true, area: 'exams', label: 'Exams', icon: 'exam', create: (tab) => roomList(tab, { what: 'Exams', first: 'active', choices: statusChoices, exportTo: '/exports/exams.csv', onopen: (e) => Adm.go(address('exam', { id: e.id })), find: (e) => `${e.title} ${e.id} ${e.mentor.name || ''} ${e.mentor.email || ''}`,
    menu: (e) => [{ label: 'Open', icon: 'open', hint: 'Enter', run: () => Adm.go(address('exam', { id: e.id })) }, null, ...examActions(e).filter((a) => !a || !/new students/.test(a.label))],
    read: (status, limit, before) => api(`/exams${Adm.query({ status: status === 'all' ? '' : status, limit, before })}`).then((d) => { d.items.forEach((e) => Adm.meet(e.mentorId, e.mentor)); return d; }), columns: [
      { key: 'title', label: 'Exam', cell: (e) => examLink(e.id, e.title), sort: (e) => e.title }, { key: 'status', label: 'State', cell: (e) => examState(e.status), sort: (e) => e.status }, { key: 'id', label: 'Room', cell: (e) => h('span.mono', e.id) },
      { key: 'mentor', label: 'Mentor', cell: (e) => person(e.mentorId, e.mentor), sort: (e) => e.mentor.name || '' }, { key: 'students', label: 'Students', num: true, cell: (e) => num(e.participantCount), sort: (e) => e.participantCount }, { key: 'answers', label: 'Answers', num: true, low: true, cell: (e) => num(e.submissions), sort: (e) => e.submissions },
      { key: 'removed', label: 'Removed', num: true, low: true, cell: (e) => h('span', { class: e.kicked && 'warn' }, num(e.kicked)), sort: (e) => e.kicked }, { key: 'questions', label: 'Questions', num: true, low: true, cell: (e) => h('span', { title: e.questionTypes.map(typeName).join(', ') || null }, num(e.questionCount)), sort: (e) => e.questionCount },
      { key: 'minutes', label: 'Minutes', num: true, cell: (e) => (e.duration ? num(e.duration) : NONE), sort: (e) => e.duration }, { key: 'start', label: 'Start', cell: (e) => (e.startedAt ? time(e.startedAt) : e.scheduledStart ? h('span', { title: exact(e.scheduledStart) }, 'Planned ', time(e.scheduledStart)) : h('span.dim', 'By the mentor')), sort: (e) => Date.parse(e.startedAt || e.scheduledStart || '') || null },
      { key: 'created', label: 'Created', low: true, cell: (e) => time(e.createdAt), sort: (e) => Date.parse(e.createdAt) }] }) });

  // ── Students of an exam ──────────────────────────────────────────
  const studentPath = (room, id, rest = '') => examPath(room, `/participants/${encodeURIComponent(id)}${rest}`);
  const studentState = (p, ended) => (p.removed ? state('Removed', 'bad') : p.finished ? state('Submitted', 'off') : ended ? state('Not submitted', 'off') : state('Writing', 'good'));
  const strikes = (p) => { const v = p.violations || {}; return [v.fullscreenExits && plural(v.fullscreenExits, 'full-screen exit'), v.copyPasteAttempts && plural(v.copyPasteAttempts, 'paste')].filter(Boolean).join(', '); };
  const ENDED = { admin: 'by an administrator', timer: 'when the time was up', mentor: 'by the mentor' };
  const BY = { mentor: 'the mentor', proctoring: 'the exam rules', self: 'themselves', admin: 'an administrator' };
  const removeStudent = (room, p) => settle(ask({ title: `Remove ${p.name}?`, text: `${p.rollNo}. Their exam page closes and they cannot come back unless you let them in again.`, confirm: 'Remove', danger: true, fields: [{ key: 'reason', label: 'Reason', maxlength: 200, help: 'The student sees this.' }, { key: 'keepScore', label: 'Score', kind: 'bool', value: true, on: 'Keep the score', offLabel: 'Do not count it' }], run: (v) => api(studentPath(room, p.studentId, '/remove'), { method: 'POST', body: { reason: v.reason.trim(), keepScore: !!v.keepScore } }) }), `${p.name} was removed.`);
  const readmit = (room, p) => settle(ask({ title: `Let ${p.name} back in?`, text: 'They go on with the answers they had. They have to reload the exam page.', confirm: 'Let back in', run: () => api(studentPath(room, p.studentId, '/reinstate'), { method: 'POST' }) }), `${p.name} can go on writing.`);
  const submitFor = (room, p) => settle(ask({ title: `Submit for ${p.name}?`, text: 'Their exam page closes. The answers they submitted so far count.', confirm: 'Submit', run: () => api(studentPath(room, p.studentId, '/submit'), { method: 'POST' }) }), `The exam of ${p.name} was submitted.`);
  const studentActions = (room, p, ended) => [
    p.accountId && { label: 'Open the account', icon: 'user', run: () => Adm.go(address('user', { id: p.accountId })) }, null,
    { label: 'Submit for them', icon: 'check', need: 'operate', off: ended ? over : p.removed ? 'They were removed' : p.finished && 'Already submitted', run: () => submitFor(room, p) },
    { label: 'Let back in', icon: 'unlock', need: 'operate', off: ended ? over : !p.removed && !p.finished && 'They are still writing', run: () => readmit(room, p) },
    { label: 'Remove…', icon: 'stop', danger: true, need: 'operate', off: p.removed && 'Already removed', run: () => removeStudent(room, p) }];
  const openStudent = (room, p) => Adm.go(address('student', { id: `${room}~${p.studentId}` }));

  // ── One exam ─────────────────────────────────────────────────────
  Adm.kind('exam', { area: 'exams', label: 'Exam', icon: 'exam', recent: true, create(tab) {
    const id = tab.id, form = new Form(), plan = new Form(), table = (options) => new Grid({ onchange: () => tab.paint(), ...options });
    const SIZE = 100, isOver = () => !!tab.view.data && tab.view.data.exam.status === 'ended';
    let section = 'settings', filter = { state: '', q: '', page: 1, sort: 'score' }, typing = 0;
    const roster = table({ label: 'Students', id: (p) => p.studentId, onopen: (p) => openStudent(id, p), menu: (p) => [{ label: 'Open answers', icon: 'open', hint: 'Enter', run: () => openStudent(id, p) }, ...studentActions(id, p, isOver())], sort: { key: 'score', dir: 'desc' }, columns: [
      { key: 'name', label: 'Student', cell: (p) => toLink(address('student', { id: `${id}~${p.studentId}` }), p.name), server: () => page({ sort: 'name' }) }, { key: 'roll', label: 'Roll no.', cell: (p) => h('span.mono', p.rollNo || ''), server: () => page({ sort: 'roll' }) }, { key: 'class', label: 'Class', low: true, cell: (p) => [p.branch, p.section].filter(Boolean).join(' ') },
      { key: 'state', label: 'State', cell: (p) => studentState(p, isOver()) }, { key: 'score', label: 'Score', num: true, cell: (p) => num(p.score, 2), server: () => page({ sort: 'score' }), first: 'desc' }, { key: 'answered', label: 'Answered', num: true, cell: (p) => num(p.answered) },
      { key: 'rules', label: 'Broken rules', cell: (p) => h('span', { class: strikes(p) ? 'warn' : 'dim' }, strikes(p) || 'None') }, { key: 'last', label: 'Last answer', low: true, cell: (p) => time(p.lastSubmissionAt) }, { key: 'joined', label: 'Joined', cell: (p) => time(p.joinedAt), server: () => page({ sort: 'joined' }) }] });
    // The server sorts each column one way only.
    const page = (changes) => { filter = { ...filter, page: 1, ...changes }; if (changes.sort) roster.sort = { key: changes.sort, dir: changes.sort === 'score' ? 'desc' : 'asc' }; tab.refresh(); };
    const results = table({ label: 'Results', id: (r) => r.studentId, onopen: (r) => openStudent(id, r), sort: { key: 'rank', dir: 'asc' }, columns: [
      { key: 'rank', label: 'Rank', num: true, cell: (r) => num(r.rank), sort: (r) => r.rank, first: 'asc' }, { key: 'name', label: 'Student', cell: (r) => toLink(address('student', { id: `${id}~${r.studentId}` }), r.name), sort: (r) => r.name }, { key: 'roll', label: 'Roll no.', cell: (r) => h('span.mono', r.rollNo || ''), sort: (r) => r.rollNo }, { key: 'class', label: 'Class', low: true, cell: (r) => [r.branch, r.section].filter(Boolean).join(' '), sort: (r) => `${r.branch} ${r.section}` },
      { key: 'score', label: 'Score', num: true, cell: (r) => num(r.score, 2), sort: (r) => r.score }, { key: 'correct', label: 'Correct', num: true, cell: (r) => num(r.correct), sort: (r) => r.correct }, { key: 'answered', label: 'Answered', num: true, cell: (r) => num(r.answered), sort: (r) => r.answered }, { key: 'state', label: 'State', cell: (r) => studentState(r, isOver()) }, { key: 'why', label: 'Removed because', low: true, cell: (r) => r.removedReason || '' }] });
    const jobs = table({ label: 'Runs', onopen: Adm.openJob, menu: Adm.jobMenu, columns: Adm.jobColumns().filter((c) => c.key !== 'room') });
    const events = table({ label: 'Events', columns: Adm.eventColumns() });
    const media = table({ label: 'Files', columns: [{ key: 'name', label: 'File', cell: (m) => h('a.lnk', { href: m.url, target: '_blank', rel: 'noopener' }, m.filename || m.id) }, { key: 'question', label: 'Used in', cell: (m) => m.questionTitle || 'No question' }, { key: 'type', label: 'Type', cell: (m) => m.contentType }, { key: 'size', label: 'Size', num: true, cell: (m) => bytes(m.size) }, { key: 'at', label: 'Added', cell: (m) => time(m.createdAt) }] });
    const paper = table({ label: 'Changes to the paper', id: (p) => p.at + p.paperVersion, columns: [{ key: 'at', label: 'Time', cell: (p) => time(p.at) }, { key: 'by', label: 'By', cell: (p) => person(p.by) }, { key: 'n', label: 'Questions', num: true, cell: (p) => num(p.questionCount) }, { key: 'changed', label: 'Changed', cell: (p) => (p.changedQuestionIds || []).join(', ') || 'None' }, { key: 'gone', label: 'Removed', cell: (p) => (p.removedQuestionIds || []).join(', ') || 'None' }] });
    const open = new Set();

    const saveSettings = async (draft) => {
      const { title, ...settings } = draft, body = {};
      if (title !== undefined) body.title = title.trim();
      Object.entries(settings).forEach(([k, v]) => { (body.settings || (body.settings = {}))[k] = ['maxFullscreenExits', 'maxCopyPasteAttempts', 'durationMinutes'].includes(k) ? Number(v) : v; });
      await api(examPath(id), { method: 'PATCH', body });
      Adm.done('The exam was saved.');
    };
    const setPlan = async (startAt, confirmed) => {
      const zone = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' }).formatToParts(startAt ? new Date(startAt) : new Date()).find((p) => p.type === 'timeZoneName');
      await api(examPath(id, '/schedule'), { method: 'PUT', body: { startAt, confirmed, tzOffsetMinutes: -(startAt ? new Date(startAt) : new Date()).getTimezoneOffset(), tzLabel: zone ? zone.value : 'UTC' } });
      Adm.done(startAt ? 'The schedule was saved.' : 'The schedule was removed.');
    };
    return { every: 5, form, get title() { return this.data && this.data.exam.title; }, get dirty() { return form.dirty || plan.dirty; },
      route(next, params) { const to = next || 'settings', changed = to !== section; section = to; if (params.state !== undefined) filter = { ...filter, state: params.state, page: 1 }; return changed || params.state !== undefined; },
      async load() {
        const need = { students: () => api(examPath(id, `/participants${Adm.query({ ...filter, limit: SIZE })}`)), results: () => api(examPath(id, '/results')), events: () => api(`/events${Adm.query({ target: id, limit: 100 })}`),
          questions: () => api(examPath(id, '?limit=1')), files: () => api(examPath(id, '?limit=1')), runs: () => api(examPath(id, '?limit=1')) }[section];
        // The paper does not move while it is read: once loaded it is kept.
        const kept = this.data && this.data.at === section && ['questions', 'files'].includes(section) && tab.quiet ? this.data.more : null;
        const [exam, totals, more] = await Promise.all([api(examPath(id, '/control')), section === 'settings' ? api(examPath(id, '/participants?limit=1')) : null, kept || (need ? need() : null)]);
        return { exam: { ...exam, id }, totals: totals ? totals.totals : this.data && this.data.totals, more, at: section };
      },
      arrived({ exam }) { form.sync({ title: exam.title || '', ...exam.settings }); plan.sync({ startAt: toLocalInput(exam.schedule && exam.schedule.startAt), confirmed: !!(exam.schedule && exam.schedule.confirmed) }); },
      render() {
        const { exam: e, totals: t, more, at } = this.data, ready = at === section && more, ended = e.status === 'ended', live = e.status === 'live', fixed = ended ? over : live ? 'Fixed once the exam has started' : '', left = Adm.minutesLeft({ ...e, timed: e.settings.timed, durationMinutes: e.settings.durationMinutes });
        const mentor = person(e.mentorId), repaint = () => tab.paint(), timed = !!form.get('timed');
        const body = {
          settings: () => [
            part('Settings', { key: 'edit', hint: ended ? 'The exam has ended, so nothing here can change.' : live ? 'While the exam runs, only the limits for broken rules can change. To change the time, add minutes.' : '' }, form.view([
              { key: 'title', label: 'Title', required: true, maxlength: 120, off: fixed, offSaid: !!fixed }, { key: 'timed', label: 'Time limit', kind: 'bool', off: fixed, offSaid: !!fixed, help: 'Without one the exam runs until it is ended.' },
              { key: 'durationMinutes', label: 'Length', kind: 'number', unit: 'min', min: 1, max: 300, offSaid: !!fixed, off: fixed || (!timed && 'The exam has no time limit') }, { key: 'fullscreenRequired', label: 'Full screen', kind: 'bool', on: 'Required', offLabel: 'Not required', off: fixed, offSaid: !!fixed, help: 'Leaving full screen counts as a broken rule.' },
              { key: 'maxFullscreenExits', label: 'Full-screen exit limit', kind: 'number', min: 1, max: 20, off: ended && over, offSaid: ended, help: 'The student is removed on reaching it.' }, { key: 'blockCopyPaste', label: 'Copy and paste', kind: 'bool', on: 'Blocked', offLabel: 'Allowed', off: fixed, offSaid: !!fixed },
              { key: 'maxCopyPasteAttempts', label: 'Paste attempt limit', kind: 'number', min: 1, max: 50, off: ended && over, offSaid: ended, help: 'The student is removed on reaching it.' }, { key: 'revealHiddenFailures', label: 'Hidden test cases', kind: 'bool', on: 'Show what failed', offLabel: 'Keep secret', off: ended && over, offSaid: ended, help: 'Whether a student sees the input of a hidden case they failed.' }], { need: 'operate', save: saveSettings, onchange: repaint })),
            !live && !ended && part('Planned start', { key: 'plan', hint: 'Your local time. A confirmed exam starts by itself.', tools: e.schedule && btn('Remove the plan', { need: 'operate', kind: 'quiet', onclick: () => { plan.discard(); act(() => setPlan(null, false)); } }) }, plan.view([
              { key: 'startAt', label: 'Start', kind: 'moment', required: true, check: (v) => (new Date(v) > new Date() ? '' : 'Choose a time in the future') }, { key: 'confirmed', label: 'Confirmed', kind: 'bool', on: 'Starts by itself', offLabel: 'Only a proposal' }], { need: 'operate', onchange: repaint, save: (draft, all) => setPlan(fromLocalInput(all.startAt), !!all.confirmed) })),
            part('Details', { key: 'facts' }, facts([['Room number', copyable(id)], ['State', examState(e.status), left !== null && live ? (left > 0 ? `${left} min left` : 'Time is up') : e.endReason ? ENDED[e.endReason] || Adm.words(e.endReason) : ''], ['Mentor', mentor], ['New students', e.lockedByMentor ? 'Closed' : ended ? 'Closed, the exam has ended' : 'Can join'], ['Questions', num(e.questionCount), `${num(e.totalMarks, 1)} marks. ${e.questionTypes.map(typeName).join(', ')}`], e.languages.length && ['Languages', e.languages.map((l) => Adm.LANGUAGES[l] || l).join(', ')], ['Created', exact(e.createdAt)], ['Started', exact(e.startedAt)], ['Ended', exact(e.endedAt)],
              t && ['Students', toLink(address('exam', { id, section: 'students' }), num(t.participants)), `${num(t.finished)} submitted, ${num(t.removed)} removed`], t && ['Answers', num(t.answered), t.averageScore === null || t.averageScore === undefined ? '' : `average score ${num(t.averageScore, 2)}`], t && ['Broken rules', toLink(address('exam', { id, section: 'students' }), `${plural(t.flagged, 'student')}`), `${plural(t.fullscreenExits, 'full-screen exit')}, ${plural(t.copyPasteAttempts, 'paste')}`]]))],
          students: () => { const pagesOf = ready ? Math.max(1, Math.ceil(more.total / SIZE)) : 1; return h('div.fill.fill-in', h('div.tools', Adm.searchBox('Name or roll number', filter.q, (q) => { filter = { ...filter, q, page: 1 }; tab.paint(); clearTimeout(typing); typing = setTimeout(() => tab.refresh(), 250); }), Adm.choice('Show', filter.state, [['', 'All students'], ['active', 'Writing'], ['finished', 'Submitted'], ['removed', 'Removed'], ['flagged', 'Broke a rule']], (v) => page({ state: v })), h('span.tools-gap'), ready && h('span.dim', plural(more.total, 'student')), btn('Previous page', { icon: 'up', iconOnly: true, off: filter.page <= 1 && 'This is the first page', onclick: () => page({ page: filter.page - 1 }) }), pagesOf > 1 && h('span.dim', `${filter.page} of ${pagesOf}`), btn('Next page', { icon: 'down', iconOnly: true, off: filter.page >= pagesOf && 'This is the last page', onclick: () => page({ page: filter.page + 1 }) })),
            roster.view({ fill: true, rows: ready ? more.items : null, loading: !ready, none: filter.q || filter.state ? 'No student matches' : 'Nobody has joined yet' })); },
          results: () => part('Ranking', { hint: ready ? `Out of ${num(more.maxScore, 2)} marks for ${plural(more.questionCount, 'question')}.` : '', tools: btn('Export', { icon: 'download', need: 'operate', onclick: () => exportResults(e) }) }, results.view({ rows: ready ? more.items : null, loading: !ready, none: 'No results yet' })),
          questions: () => (ready ? [part(`Questions`, { key: 'q' }, more.questions.length ? more.questions.map((q, i) => foldout(`q${q.id}`, `${i + 1}. ${q.title || q.name || q.id}`, `${typeName(q.type)}, ${num(q.marks, 1)} marks`, () => question(q, more.frozenAnswers[q.id]))) : Adm.empty('No questions yet')),
            more.datasets.length > 0 && part('Data sets', { key: 'd' }, more.datasets.map((d) => foldout(`d${d.id}`, d.name || d.id, plural(d.docCount, 'document'), () => Adm.jsonBlock(d.sample)))),
            part('Changes to the paper', { key: 'p' }, paper.view({ rows: more.room.paperAudit || [], none: 'No changes recorded' }))] : Adm.skeleton()),
          files: () => part('Files in the questions', {}, media.view({ rows: ready ? more.media : null, loading: !ready, none: 'No files' })),
          runs: () => part('Latest runs and submissions', {}, jobs.view({ rows: ready ? more.jobs : null, loading: !ready, none: 'Nothing has run' })),
          events: () => part('Changes and events of this exam', {}, events.view({ rows: ready ? more.items : null, loading: !ready, none: 'No events' })),
        };
        const foldout = (key, title, sub, inside) => h('div.fold', { key }, h('button', { type: 'button', 'aria-expanded': String(open.has(key)), onclick: () => { if (open.has(key)) open.delete(key); else open.add(key); tab.paint(); } }, Adm.icon(open.has(key) ? 'down' : 'right'), h('b', title), h('span.dim', sub)), open.has(key) && h('div.fold-body', inside()));
        return Adm.record({ tab, title: e.title, sub: `Room ${id}`, status: [examState(e.status), e.lockedByMentor && !ended && h('span.dim', 'Closed to new students')], section, sections: [['settings', 'Settings'], ['students', 'Students', e.participantCount], ['results', 'Results'], ['questions', 'Questions', e.questionCount], ['files', 'Files'], ['runs', 'Runs'], ['events', 'Events']],
          actions: [e.status === 'waiting' && btn('Start now', { icon: 'play', need: 'operate', onclick: () => startExam(e) }), live && btn('Add time', { icon: 'clock', need: 'operate', off: !e.settings.timed && 'It has no time limit', onclick: () => extendExam(e) }), !ended && btn(e.lockedByMentor ? 'Open to new students' : 'Close to new students', { icon: e.lockedByMentor ? 'unlock' : 'lock', need: 'operate', onclick: () => lockExam(e, !e.lockedByMentor) }), !ended && btn('End exam', { icon: 'stop', kind: 'danger', need: 'operate', onclick: () => endExam(e) }), btn('More actions', { icon: 'more', iconOnly: true, onclick: (ev) => Adm.menu(examActions({ ...e, timed: e.settings.timed }), ev.currentTarget) })] }, (body[section] || body.settings)());
      } };
  } });
  function question(q, frozen) {
    const known = ['id', 'type', 'title', 'name', 'text', 'marks', 'options', 'correctOption', 'correctOptions', 'testCases', 'expectedQuery', 'starterCode', 'media', 'allowedLanguages', 'language'], right = new Set([].concat(q.correctOptions || q.correctOption || (q.correctOption === 0 ? 0 : [])));
    const rest = Object.entries(q).filter(([k, v]) => !known.includes(k) && !Adm.isBlank(v) && !(Array.isArray(v) && !v.length));
    return [q.text && h('p.prose', q.text), q.options && q.options.length > 0 && h('ol.options', q.options.map((o, i) => h('li', { class: right.has(i) && 'is-right' }, String(o), right.has(i) && h('span.dim', 'Correct')))),
      q.expectedQuery && [h('h4', 'Expected query'), Adm.codeBlock(q.expectedQuery)], q.starterCode && [h('h4', 'Starter code'), Adm.codeBlock(q.starterCode)],
      q.testCases && q.testCases.length > 0 && [h('h4', 'Test cases'), h('table.cases', h('thead', h('tr', h('th', 'Input'), h('th', 'Expected output'), h('th', 'Shown to students'))), h('tbody', q.testCases.map((c) => h('tr', h('td', h('pre', c.input ?? c.stdin ?? '')), h('td', h('pre', c.expectedOutput ?? c.expected ?? c.output ?? '')), h('td', c.hidden || c.isHidden ? 'No' : 'Yes')))))],
      frozen && [h('h4', 'Fixed answer'), Adm.codeBlock(frozen)], facts([q.allowedLanguages && ['Languages', q.allowedLanguages.map((l) => Adm.LANGUAGES[l] || l).join(', ')], ...rest.map(([k, v]) => [Adm.words(k), Adm.plain(v)])])];
  }

  // ── One student in an exam ───────────────────────────────────────
  const VERDICTS = { accepted: 'Correct', wrong_answer: 'Wrong', partial: 'Partly correct', runtime_error: 'Crashed', compile_error: 'Did not compile', time_limit: 'Too slow' };
  Adm.kind('student', { area: 'exams', label: 'Student', icon: 'user', recent: true, create(tab) {
    const [room, id] = tab.id.split('~');
    return { every: 10, get title() { return this.data && this.data.participant.name; },
      load: async () => { const [work, exam] = await Promise.all([api(studentPath(room, id, '/submissions')), api(examPath(room, '/control'))]); return { ...work, exam }; },
      render() {
        const { participant: p, items, exam } = this.data, v = p.violations || {};
        return Adm.record({ tab, title: p.name, sub: p.rollNo, status: studentState(p, exam.status === 'ended'), actions: [p.finished || p.removed ? btn('Let back in', { icon: 'unlock', need: 'operate', off: exam.status === 'ended' && over, onclick: () => readmit(room, p) }) : btn('Submit for them', { icon: 'check', need: 'operate', off: exam.status === 'ended' && over, onclick: () => submitFor(room, p) }), !p.removed && btn('Remove', { icon: 'stop', kind: 'danger', need: 'operate', onclick: () => removeStudent(room, p) }), btn('More actions', { icon: 'more', iconOnly: true, onclick: (e) => Adm.menu(studentActions(room, p, exam.status === 'ended'), e.currentTarget) })] },
          part('Details', { key: 'facts' }, facts([['Exam', examLink(room, exam.title), `Room ${room}`], ['Account', person(p.accountId, p.account), p.account && p.account.email], ['Class', [p.branch, p.section].filter(Boolean).join(', section ')], ['Score', `${num(p.score, 2)} of ${num(exam.totalMarks, 2)}`, `${num(p.answered)} answered, ${num(p.correct)} correct`], ['Joined', exact(p.joinedAt)], ['Last answer', exact(p.lastSubmissionAt)], ['Submitted', p.finished ? exact(p.finishedAt) : 'Not yet'],
            ['Full-screen exits', `${num(v.fullscreenExits || 0)} of ${num(exam.settings.maxFullscreenExits)}`, v.lastFullscreenExitAt ? `last ${exact(v.lastFullscreenExitAt)}` : ''], ['Paste attempts', `${num(v.copyPasteAttempts || 0)} of ${num(exam.settings.maxCopyPasteAttempts)}`, v.lastCopyPasteAt ? `last ${exact(v.lastCopyPasteAt)}` : ''],
            p.removed && ['Removed', `${exact(p.removed.at)} by ${BY[p.removed.by] || p.removed.by}`, `${p.removed.reason || 'No reason given'}. ${p.removed.keepScore ? 'The score counts.' : 'The score does not count.'}`]])),
          part('Answers', { key: 'answers' }, items.length ? items.map((s) => {
            const g = s.graded || {}, a = s.answer || {}, text = a.code || a.query;
            return h('article.answer', { key: s.questionId }, h('header', h('b', s.questionTitle || s.questionId), g.verdict && state(VERDICTS[g.verdict] || Adm.words(g.verdict), g.correct ? 'good' : g.score > 0 ? 'warn' : 'bad'), h('span.dim', `${num(g.score, 2)} of ${num(g.maxScore, 2)}${g.total ? `, ${num(g.passed)} of ${num(g.total)} cases` : ''}${a.language ? `, ${Adm.LANGUAGES[a.language] || a.language}` : ''}`), h('span.dim', s.submittedAt ? time(s.submittedAt) : 'Draft only')),
              text ? Adm.codeBlock(text) : (a.selectedOptions || []).length ? h('p.prose', `Chose option ${a.selectedOptions.map((o) => o + 1).join(', ')}`) : h('p.dim', 'No answer saved'), g.error && Adm.note('error', 'bad', g.error));
          }) : Adm.empty('No answers yet')));
      } };
  } });

  // ── Meetings ─────────────────────────────────────────────────────
  const meetingPath = (id, rest = '') => `/meetings/${encodeURIComponent(id)}${rest}`;
  const endMeeting = (m) => settle(ask({ title: `End ${m.title}?`, text: `The call stops for ${plural(m.participantCount || 0, 'person', 'people')}, and nobody can join again.`, confirm: 'End meeting', danger: true, run: () => api(meetingPath(m.id, '/complete'), { method: 'POST' }) }), 'The meeting has ended.');
  const deleteMeeting = (m) => ask({ title: `Delete ${m.title}?`, text: `The room ${m.id}, its people and its chat are erased. This cannot be undone.`, confirm: 'Delete meeting', danger: true, type: m.id, run: async () => { await api(meetingPath(m.id), { method: 'DELETE' }); return true; } }).then((ok) => { if (ok) { Adm.closeTab(`meeting:${m.id}`); Adm.done(`${m.title} was deleted.`); } });
  const meetingActions = (m) => [{ label: 'Events', icon: 'events', run: () => Adm.go(address('events', { params: { target: m.id } })) }, { label: 'Copy room number', icon: 'copy', run: () => Adm.copy(m.id) }, null, { label: 'End meeting…', icon: 'stop', danger: true, need: 'operate', off: !m.isOpen && 'It is closed', run: () => endMeeting(m) }, { label: 'Delete…', icon: 'trash', danger: true, need: 'operate', run: () => deleteMeeting(m) }];
  const meetingState = (m) => state(m.isOpen ? 'Open' : 'Closed');

  Adm.kind('meetings', { single: true, area: 'meetings', label: 'Meetings', icon: 'meeting', create: (tab) => roomList(tab, { what: 'Meetings', first: 'open', choices: [['open', 'Open'], ['closed', 'Closed'], ['all', 'All']], onopen: (m) => Adm.go(address('meeting', { id: m.id })), find: (m) => `${m.title} ${m.id} ${m.hostName || ''} ${m.owner.email || ''}`,
    menu: (m) => [{ label: 'Open', icon: 'open', hint: 'Enter', run: () => Adm.go(address('meeting', { id: m.id })) }, null, ...meetingActions(m)],
    read: (status, limit, before) => api(`/meetings${Adm.query({ status: status === 'all' ? '' : status, limit, before })}`).then((d) => { d.items.forEach((m) => Adm.meet(m.ownerAccountId, m.owner)); return d; }), columns: [
      { key: 'title', label: 'Meeting', cell: (m) => toLink(address('meeting', { id: m.id }), m.title), sort: (m) => m.title }, { key: 'state', label: 'State', cell: meetingState, sort: (m) => (m.isOpen ? 0 : 1) }, { key: 'id', label: 'Room', cell: (m) => h('span.mono', m.id) }, { key: 'owner', label: 'Owner', cell: (m) => person(m.ownerAccountId, m.owner), sort: (m) => m.owner.name || '' },
      { key: 'people', label: 'People', num: true, cell: (m) => num(m.participantCount), sort: (m) => m.participantCount }, { key: 'who', label: 'In the call', low: true, cell: (m) => { const names = m.participants.map((p) => p.name).join(', '); return h('span.cut.dim', { title: names || null }, names); } }, { key: 'active', label: 'Last activity', cell: (m) => time(m.activeAt), sort: (m) => Date.parse(m.activeAt) }, { key: 'created', label: 'Created', low: true, cell: (m) => time(m.createdAt), sort: (m) => Date.parse(m.createdAt) }] }) });

  const MEETING_EVENTS = { chat: 'Chat message', reaction: 'Reaction', activity: 'Activity' };
  Adm.kind('meeting', { area: 'meetings', label: 'Meeting', icon: 'meeting', recent: true, create(tab) {
    const id = tab.id;
    let section = 'people', kind = '';
    const remove = (p) => settle(ask({ title: `Remove ${p.name || 'this person'}?`, text: 'Their call ends at once and this browser cannot join again.', confirm: 'Remove', danger: true, fields: [{ key: 'barAccount', label: 'Their account', kind: 'bool', value: false, on: 'Cannot join either', offLabel: 'May join from another browser' }], run: (v) => api(meetingPath(id, `/participants/${encodeURIComponent(p.peerId)}/remove`), { method: 'POST', body: { barAccount: !!v.barAccount } }) }), `${p.name || 'The person'} was removed.`);
    const people = new Grid({ label: 'People in the call', id: (p) => p.peerId, onchange: () => tab.paint(), menu: (p) => [p.accountId && { label: 'Open the account', icon: 'user', run: () => Adm.go(address('user', { id: p.accountId })) }, { label: 'Remove…', icon: 'stop', danger: true, need: 'operate', run: () => remove(p) }], columns: [
      { key: 'name', label: 'Name', cell: (p) => p.name || 'No name' }, { key: 'role', label: 'Role', cell: (p) => (p.isHost ? 'Host' : p.isCreator ? 'Creator' : 'Guest') }, { key: 'account', label: 'Account', cell: (p) => (p.accountId ? toLink(address('user', { id: p.accountId }), p.account.email || Adm.short(p.accountId)) : h('span.dim', 'None')) },
      { key: 'joined', label: 'Joined', cell: (p) => time(p.joinedAt) }, { key: 'seen', label: 'Last seen', cell: (p) => time(p.lastSeen) }, { key: 'peer', label: 'Browser ID', low: true, cell: (p) => h('span.mono.dim', p.peerId) }] });
    const log = new Grid({ label: 'What happened in the call', onchange: () => tab.paint(), columns: [{ key: 'at', label: 'Time', cell: (e) => time(e.createdAt) }, { key: 'kind', label: 'What', cell: (e) => MEETING_EVENTS[e.kind] || Adm.words(e.kind) }, { key: 'who', label: 'By', cell: (e) => e.senderName || Adm.short(e.peerId || '') }, { key: 'text', label: 'Content', wrap: true, cell: (e) => { const p = e.payload || {}; return p.message || p.text || p.emoji || Object.entries(p).map(([k, v]) => `${Adm.words(k)}: ${Adm.plain(v)}`).join(', '); } }] });
    return { every: 10, get title() { return this.data && (this.data.room.roomTitle || id); },
      route(next) { const to = next || 'people', changed = to !== section; section = to; return changed; },
      async load() { const [detail, events] = await Promise.all([api(meetingPath(id)), section === 'activity' ? api(meetingPath(id, `/events${Adm.query({ kind, limit: 200 })}`)) : null]); detail.participants.forEach((p) => Adm.meet(p.accountId, p.account)); return { ...detail, log: events || (this.data && this.data.log) }; },
      render() {
        const { room: r, owner, participants: inside, log: events } = this.data, m = { id, title: r.roomTitle || id, isOpen: r.isOpen, participantCount: inside.length };
        const body = {
          people: () => part('In the call now', { hint: r.isOpen ? '' : 'The meeting is closed.' }, people.view({ rows: inside, none: 'Nobody is in the call' })),
          activity: () => part('Chat and activity', { tools: events && Adm.choice('Show', kind, [['', 'Everything'], ...Object.entries(events.counts).map(([k, n]) => [k, `${MEETING_EVENTS[k] || Adm.words(k)} (${num(n)})`])], (v) => { kind = v; tab.refresh(); }) }, log.view({ rows: events && events.items, loading: !events, none: 'Nothing recorded' })),
          details: () => part('Details', {}, facts([['Room number', copyable(id)], ['State', meetingState(m)], ['Owner', person(r.ownerAccountId, owner), owner.email], ['Created', exact(r.createdAt)], ['Last activity', exact(r.activeAt)], ['Ended', exact(r.endedAt)], ['Host browser', r.hostPeerId ? h('span.mono', r.hostPeerId) : '']])),
        };
        return Adm.record({ tab, title: m.title, sub: `Room ${id}`, status: meetingState(m), section, sections: [['people', 'People', inside.length], ['activity', 'Activity'], ['details', 'Details']], actions: [r.isOpen && btn('End meeting', { icon: 'stop', kind: 'danger', need: 'operate', onclick: () => endMeeting(m) }), btn('More actions', { icon: 'more', iconOnly: true, onclick: (e) => Adm.menu(meetingActions(m), e.currentTarget) })] }, (body[section] || body.people)());
      } };
  } });

  // ── Explorer ─────────────────────────────────────────────────────
  const examPlaces = () => statusChoices.map(([v, label]) => ({ label, hash: address('exams', { params: v === 'active' ? {} : { status: v } }), icon: { live: 'play', waiting: 'clock', ended: 'check' }[v] || 'exam' }));
  Adm.area({ key: 'exams', label: 'Exams', icon: 'exam', places: examPlaces, explorer: () => [{ title: 'Show', items: examPlaces() }, Adm.roomGroup('Running now', 'exam', (Adm.pulse || {}).exams, 'live', 'No exam is running')] });
  const meetingPlaces = () => [['open', 'Open', 'meeting'], ['closed', 'Closed', 'check'], ['all', 'All', 'clock']].map(([v, label, icon]) => ({ label, icon, hash: address('meetings', { params: v === 'open' ? {} : { status: v } }) }));
  Adm.area({ key: 'meetings', label: 'Meetings', icon: 'meeting', places: meetingPlaces, explorer: () => [{ title: 'Show', items: meetingPlaces() }, Adm.roomGroup('Open now', 'meeting', (Adm.pulse || {}).meetings, 'open', 'No meeting is open')] });
})();

;
/* admin/views-work.js */
// ═══════════════════════════════════════════════════════════════════
// ADMIN CONSOLE: queue, jobs and requests
// ═══════════════════════════════════════════════════════════════════
(() => {
  const { h, api, btn, num, time, exact, ms, percent, span, plural, address, part, facts, copyable, examLink, ownerOf, jobKind, jobState, Grid, Pages, Form, ask, act, chart, meter, toLink } = Adm;

  // ── Queue ────────────────────────────────────────────────────────
  const KINDS = [['', 'Every kind'], ['execution.run', 'Workspace runs'], ['exam.run', 'Exam runs'], ['exam.grade', 'Exam submissions']];
  const STATES = [['', 'All'], ['queued', 'Waiting'], ['running', 'Running'], ['failed', 'Failed'], ['done', 'Done'], ['superseded', 'Replaced']];
  const drain = () => act(() => api('/queue/drain', { method: 'POST' }), (r) => (r.ran ? `Ran ${plural(r.ran, 'waiting job')}.` : 'No job was waiting.'));
  const everyJob = async (action) => {
    const retry = action === 'retry';
    const r = await ask({ title: retry ? 'Run failed jobs again?' : 'Cancel waiting jobs?', text: retry ? 'Failed jobs join the end of the queue. Exam submissions are graded again, but never replace an answer the student handed in later.' : 'Jobs that have not started are dropped. The person who asked sees an error and has to run again.', confirm: retry ? 'Run again' : 'Cancel jobs', danger: !retry, fields: [{ key: 'kind', label: 'Which', kind: 'select', options: KINDS, value: '' }, { key: 'limit', label: 'At most', kind: 'number', unit: 'jobs', min: 1, max: 500, value: 100 }],
      run: (v) => api('/jobs/bulk', { method: 'POST', body: { action, kind: v.kind, limit: Number(v.limit) } }) });
    if (r) Adm.done(r.count ? `${plural(r.count, 'job')} ${retry ? 'will run again' : 'cancelled'}.` : retry ? 'No failed job was found.' : 'No job was waiting.');
  };
  const purge = async () => {
    const r = await ask({ title: 'Delete finished jobs', text: 'Their programs, output and timings are erased. Exam answers and scores stay. This cannot be undone.', confirm: 'Delete jobs', danger: true, fields: [{ key: 'hours', label: 'Finished more than', kind: 'number', unit: 'hours ago', min: 0, max: 8760, value: 24 }, { key: 'done', label: 'Done jobs', kind: 'bool', value: true, on: 'Delete', offLabel: 'Keep' }, { key: 'superseded', label: 'Replaced jobs', kind: 'bool', value: true, on: 'Delete', offLabel: 'Keep' }, { key: 'failed', label: 'Failed jobs', kind: 'bool', value: false, on: 'Delete', offLabel: 'Keep' }],
      run: (v) => { const states = ['done', 'superseded', 'failed'].filter((s) => v[s]); if (!states.length) throw new Error('Choose at least one kind of job to delete.'); return api('/jobs/purge', { method: 'POST', body: { olderThanHours: Number(v.hours), states } }); } });
    if (r) Adm.done(r.purged ? `${plural(r.purged, 'job')} deleted.` : 'No finished job was old enough.');
  };
  Adm.command({ label: 'Run waiting jobs now', icon: 'play', need: 'operate', run: drain });
  Adm.command({ label: 'Run failed jobs again', icon: 'refresh', need: 'operate', run: () => everyJob('retry') });
  Adm.command({ label: 'Cancel waiting jobs', icon: 'stop', need: 'operate', run: () => everyJob('cancel') });
  Adm.command({ label: 'Delete finished jobs', icon: 'trash', need: 'administer', run: purge });

  Adm.kind('queue', { single: true, area: 'queue', label: 'Queue', icon: 'queue', create(tab) {
    let section = 'jobs', status = '';
    const form = new Form(), pages = new Pages(async (limit, before) => { const d = await api(`/queue${Adm.query({ status, limit, before, window: 60 })}`); d.jobs.forEach((j) => String(j.owner).startsWith('user:') && Adm.meet(j.owner.slice(5), j.user)); return { items: d.jobs, next: d.hasMore ? d.nextBefore : null, meta: d }; }, { size: 50, most: 200 });
    const grid = new Grid({ label: 'Jobs', bulk: true, onchange: () => tab.paint(), onopen: Adm.openJob, menu: Adm.jobMenu, columns: Adm.jobColumns() }), work = new Grid({ label: 'Work by kind', onchange: () => tab.paint(), columns: Adm.workColumns });
    const many = async (action) => {
      const ids = grid.chosen().map((j) => j.id);
      if (ids.length > 100) { Adm.notify('Select at most 100 jobs at a time.', 'warn'); return; }
      const r = await act(() => api('/jobs/bulk', { method: 'POST', body: { action, ids } }), (x) => x.done.length > 0 && `${plural(x.done.length, 'job')} ${action === 'retry' ? 'will run again' : 'cancelled'}.`);
      if (r && r.failed.length) Adm.notify(`${plural(r.failed.length, 'job')} not changed: ${r.failed[0].message}`, 'warn');
      grid.clear(); tab.paint();
    };
    const save = async (draft) => {
      const body = Object.fromEntries(Object.entries(draft).map(([k, v]) => [k, k === 'enabled' ? !!v : Number(v)]));
      if (body.enabled === false && !(await ask({ title: 'Turn the queue off?', text: 'Every run starts at once, with no limit on how many run together. A busy exam can then overload the servers.', confirm: 'Turn off', danger: true, run: async () => true }))) throw new Error('The queue was left on.');
      await api('/queue/settings', { method: 'POST', body });
      Adm.done('The queue settings were saved. Every server follows within 10 seconds.');
    };
    return { every: 5, form, get dirty() { return form.dirty; },
      route(next, params) { const to = next || 'jobs', wanted = params.status || '', moved = wanted !== status; section = to; status = wanted; if (moved) { pages.reset(); grid.clear(); } return moved; },
      async load() { const [commit, settings] = await Promise.all([pages.refresh(), section === 'settings' || !this.data ? api('/queue/settings') : null]); return { commit, settings: settings || this.data.settings }; },
      arrived(d) { d.commit(); const s = d.settings.settings; form.sync({ slots: s.slots, leaseSeconds: s.leaseSeconds, maxAttempts: s.maxAttempts, enabled: s.enabled }); },
      render() {
        const q = pages.meta.stats || {}, { settings: s, limits } = this.data.settings, bound = (k) => ({ min: limits[k][0], max: limits[k][1] }), count = grid.selected.size, waiting = q.queued || 0, set = (k) => s.source && s.source[k] !== 'default';
        const line = h('div.facts-line', { key: 'line' }, h('span', h('b', `${num(q.runningNow)} of ${num(q.slots)}`), ' slots busy ', meter(q.slots ? q.runningNow / q.slots : 0, q.runningNow >= q.slots && waiting ? 'warn' : '')), h('span', h('b', num(waiting)), ' waiting', q.oldestWaitingSeconds ? `, the oldest for ${span(q.oldestWaitingSeconds)}` : ''), h('span', h('b', num(q.finishedInWindow)), ' finished in the last hour'), h('span', h('b', num((q.byStatus || {}).failed || 0)), ' failed and kept'), !s.enabled && h('span.warn', 'The queue is off'));
        const body = {
          jobs: () => h('div.fill.fill-in', h('div.tools', Adm.choice('Show', status, STATES, (v) => tab.go('jobs', { status: v }, { replace: true })), h('span.tools-gap'), btn('Run waiting now', { icon: 'play', need: 'operate', onclick: drain }), btn('More', { icon: 'more', iconOnly: true, onclick: (e) => Adm.menu([{ label: 'Run failed jobs again…', icon: 'refresh', need: 'operate', run: () => everyJob('retry') }, { label: 'Cancel waiting jobs…', icon: 'stop', danger: true, need: 'operate', run: () => everyJob('cancel') }, null, { label: 'Delete finished jobs…', icon: 'trash', danger: true, need: 'administer', run: purge }], e.currentTarget) })),
            count > 0 && h('div.picked', { key: 'picked' }, h('b', `${num(count)} selected`), btn('Run again', { need: 'operate', onclick: () => many('retry') }), btn('Cancel', { need: 'operate', onclick: () => many('cancel') }), btn('Clear selection', { kind: 'quiet', onclick: () => { grid.clear(); tab.paint(); } })),
            grid.view({ fill: true, rows: pages.rows, loading: tab.loading, none: status ? 'No job in this state' : 'Nothing has run yet', hint: 'Finished jobs are kept for 3 days.', foot: pages.rows && Adm.loadMore(pages.rows.length, null, pages.next && (() => pages.grow(() => tab.paint())), pages.more, 'job') })),
          numbers: () => part('By kind of work', { hint: 'Waiting and running now, and what finished in the last hour.' }, work.view({ rows: Adm.workRows(q), none: 'Nothing ran in the last hour' })),
          settings: () => part('Queue settings', { hint: 'Every server follows within 10 seconds.', tools: btn('Back to defaults', { need: 'operate', off: !['slots', 'leaseSeconds', 'maxAttempts', 'enabled'].some(set) && 'These are the defaults', onclick: async () => { const ok = await ask({ title: 'Use the default queue settings?', text: 'Slots, time per try, tries and the switch go back to what the deployment sets.', confirm: 'Use defaults', run: async () => { await api('/queue/settings', { method: 'POST', body: { slots: null, leaseSeconds: null, maxAttempts: null, enabled: null } }); return true; } }); if (ok) { form.discard(); Adm.done('The queue uses the defaults.'); } } }) }, form.view([
            { key: 'slots', label: 'Runs at once', kind: 'number', ...bound('slots'), help: `Across all servers. More slots shorten the wait but share the same machines.${set('slots') ? '' : ' Default.'}` }, { key: 'leaseSeconds', label: 'Time per try', kind: 'number', unit: 's', ...bound('leaseSeconds'), help: `A run that says nothing for this long is taken over by another server.${set('leaseSeconds') ? '' : ' Default.'}` },
            { key: 'maxAttempts', label: 'Tries', kind: 'number', ...bound('maxAttempts'), help: `After this many the job fails.${set('maxAttempts') ? '' : ' Default.'}` }, { key: 'enabled', label: 'Queue', kind: 'bool', help: 'Off: every run starts at once, with no limit.' }], { need: 'operate', save, onchange: () => tab.paint() }), s.updatedBy && h('p.dim', 'Last changed by ', s.updatedBy, ' ', time(s.updatedAt), '.')),
        };
        return h('div.fill', { key: 'queue' }, line, Adm.sectionBar(tab, [['jobs', 'Jobs'], ['numbers', 'By kind'], ['settings', 'Settings']], section), h('div.rec-body', { key: section }, (body[section] || body.jobs)()));
      } };
  } });

  Adm.kind('job', { area: 'queue', label: 'Job', icon: 'queue', recent: true, create(tab) {
    return { every: 5, get title() { const j = this.data && this.data.job; return j && `${jobKind(j.kind)} ${j.id.slice(-6)}`; }, load: () => api(`/jobs/${encodeURIComponent(tab.id)}`), render() {
      const { job: j, result: r } = this.data, p = j.payload || {}, inner = p.body || {}, program = p.source || p.code || p.query || inner.source || inner.code || inner.query, input = p.stdin || inner.stdin || (p.stdins || []).join('\n'), language = (j.meta || {}).language || p.language || inner.language;
      const output = r && [r.stdout, r.output].find((t) => t), wrong = j.error || j.lastError || (r && r.stderr);
      return Adm.record({ tab, title: `${jobKind(j.kind)}${language ? ` in ${Adm.LANGUAGES[language] || language}` : ''}`, sub: h('span.mono', j.id), status: jobState(j.status), actions: [btn('Run again', { icon: 'refresh', need: 'operate', off: !['failed', 'superseded'].includes(j.status) && 'Only for a failed or replaced job', onclick: () => Adm.retryJob(j) }), btn('Cancel', { icon: 'stop', need: 'operate', off: j.status !== 'queued' && 'Only while it waits', onclick: () => Adm.cancelJob(j) })] },
        part('Details', { key: 'facts' }, facts([['For', ownerOf(j), j.user && j.user.email], (j.meta || {}).roomId && ['Exam', examLink(j.meta.roomId), j.meta.studentId && h('a.lnk', { href: address('student', { id: `${j.meta.roomId}~${j.meta.studentId}` }) }, 'The student')], ['Asked for', exact(j.createdAt)], ['Waited', ms(j.waitMs)], ['Ran', ms(j.runMs), j.startedAt ? `from ${exact(j.startedAt)}` : ''], ['Finished', exact(j.finishedAt)], ['Tries', num(j.attempts)], j.supersededBy && ['Replaced by', toLink(address('job', { id: j.supersededBy }), j.supersededBy)], ['Server', j.worker && h('span.mono', j.worker)], ['Kept until', exact(j.expireAt)]])),
        wrong && part('Problem', { key: 'problem' }, Adm.codeBlock(wrong)), program && part('Program', { key: 'program' }, Adm.codeBlock(program)), input && part('Input', { key: 'input' }, Adm.codeBlock(input)), output && output !== wrong && part('Output', { key: 'output' }, Adm.codeBlock(output)),
        r && part('Stored result', { key: 'result' }, Adm.jsonBlock(r)), !program && Object.keys(p).length > 0 && part('Request', { key: 'payload' }, Adm.jsonBlock(p)));
    } };
  } });

  // ── Requests and failures ────────────────────────────────────────
  Adm.kind('requests', { single: true, area: 'requests', label: 'Requests', icon: 'requests', create(tab) {
    let section = 'failed', f = {}, open = null, typing = 0;
    const query = () => ({ status: f.status, path: f.path, userId: f.userId, hours: f.hours || 24, window: 60 });
    const failed = new Pages(async (limit, before) => { const d = await api(`/requests${Adm.query({ ...query(), limit, before })}`); d.failures.items.forEach((r) => Adm.meet(r.userId, r)); return { items: d.failures.items, next: d.failures.nextBefore, meta: d }; }, { size: 100, most: 500, id: (r) => `${r.correlationId}${r.at}${r.path}` });
    const all = new Pages(async (limit, before) => { const d = await api(`/requests/log${Adm.query({ userId: f.userId, minStatus: { '4xx': 400, '5xx': 500 }[f.status], limit, before })}`); d.items.forEach((r) => Adm.meet(r.userId, r)); return { items: d.items, next: d.nextBefore }; }, { size: 100, most: 500 });
    const pick = (r) => { open = r; tab.paint(); }, shut = () => { open = null; tab.paint(); };
    const log = new Grid({ label: 'Requests', id: (r) => `${r.correlationId}${r.at}${r.path}`, onchange: () => tab.paint(), onopen: pick, columns: Adm.requestColumns(), active: () => open && `${open.correlationId}${open.at}${open.path}` });
    log.onescape = shut;
    const make = (label, columns, more) => new Grid({ label, columns, onchange: () => tab.paint(), ...more });
    const byUser = make('Failed requests by person', [{ key: 'who', label: 'Who', cell: (u) => (u.userId ? Adm.person(u.userId, u) : h('span.dim', 'Not signed in')) }, { key: 'email', label: 'E-mail', low: true, rest: true, cell: (u) => h('span', { title: u.email }, u.email) }, { key: 'n', label: 'Failed', num: true, cell: (u) => num(u.count), sort: (u) => u.count }, { key: 's', label: 'By the server', num: true, cell: (u) => h('span', { class: u.serverErrors && 'bad' }, num(u.serverErrors)), sort: (u) => u.serverErrors }, { key: 'last', label: 'Last', cell: (u) => time(u.last), sort: (u) => Date.parse(u.last) }], { id: (u) => u.userId || 'nobody', onopen: (u) => u.userId && Adm.go(address('requests', { section: 'failed', params: { userId: u.userId } })) });
    // 503 is also the answer of a switched-off feature, which the list of server errors leaves out.
    const byRoute = make('Failed requests by address', [{ key: 'route', label: 'Request', rest: true, cell: (r) => h('span.mono.cut', { title: r.route }, r.route), sort: (r) => r.route }, { key: 'status', label: 'Status', cell: (r) => Adm.httpStatus(r.status), sort: (r) => r.status }, { key: 'n', label: 'Count', num: true, cell: (r) => num(r.count), sort: (r) => r.count }, { key: 'last', label: 'Last', cell: (r) => time(r.last), sort: (r) => Date.parse(r.last) }], { id: (r) => `${r.status} ${r.route}`, onopen: (r) => Adm.go(address('requests', { section: 'failed', params: { path: r.route.split('<')[0], status: r.status === 503 ? '' : r.status >= 500 ? '5xx' : '4xx' } })) });
    const busiest = make('Busiest requests', Adm.routeColumns, { id: (r) => r.route, sort: { key: 'count', dir: 'desc' } }), slowest = make('Slowest requests', Adm.routeColumns, { id: (r) => r.route, sort: { key: 'p95', dir: 'desc' } });
    const set = (changes) => tab.go(section, { ...f, ...changes }, { replace: true });
    return { every: 5,
      route(next, params) { const to = next || 'failed', key = JSON.stringify([to === 'all', params]), moved = key !== this.asked; this.asked = key; if (to !== section || moved) open = null; section = to; f = { ...params }; if (moved) { failed.reset(); all.reset(); } return moved; },
      async load() { return Promise.all([section === 'all' ? all.refresh() : failed.refresh()]); }, arrived: ([commit]) => commit(),
      render() {
        const list = section === 'all' ? all : failed, d = failed.meta, s = d.summary || {}, reported = d.failures || {}, tl = s.timeline || [], who = f.userId && (Adm.people.get(f.userId) || { name: f.userId });
        const table = () => h('div.split', { class: open && 'has-side' }, h('div.fill.fill-in', h('div.tools', section === 'failed' && Adm.choice('In the last', f.hours || '24', [['1', 'Hour'], ['6', '6 hours'], ['24', '24 hours'], ['72', '3 days'], ['168', '7 days']], (hours) => set({ hours: hours === '24' ? '' : hours })),
          Adm.choice('Status', f.status, [['', section === 'all' ? 'Any' : 'Any failure'], ['4xx', section === 'all' ? 'Failed (400 and up)' : 'Refused (4xx)'], ['5xx', 'Server error (5xx)']], (status) => set({ status })), section === 'failed' && Adm.searchBox('Address contains', f.path || '', (path) => { f.path = path; tab.paint(); clearTimeout(typing); typing = setTimeout(() => set({}), 300); }),
          who && btn(`Person: ${who.name || who.email}`, { icon: 'close', kind: 'quiet', title: 'Remove this filter', onclick: () => set({ userId: '' }) }), h('span.tools-gap'),
          btn('Export', { icon: 'download', kind: 'quiet', need: 'operate', title: 'Save as a CSV file, up to 10,000 rows. The period is not applied.', onclick: () => act(() => Adm.download('/exports/requests.csv', { subject: f.userId ? `user:${f.userId}` : '', path: section === 'failed' ? f.path : '', minStatus: { '4xx': 400, '5xx': 500 }[f.status] || (section === 'failed' ? 400 : '') }), (t) => t) })),
        log.view({ fill: true, rows: list.rows, loading: tab.loading, none: section === 'all' ? 'No requests recorded' : 'No failed requests here', foot: list.rows && Adm.loadMore(list.rows.length, null, list.next && (() => list.grow(() => tab.paint())), list.more, 'request') })), open && Adm.inspector('Request', shut, Adm.requestDetail(open)));
        const body = { failed: table, all: table,
          groups: () => h('div.halves', part('By person', { hint: 'Last 24 hours.' }, byUser.view({ rows: reported.byUser, loading: !d.failures, none: 'Nobody had a failed request' })), part('By address', { hint: 'Last 24 hours.' }, byRoute.view({ rows: reported.byRoute, loading: !d.failures, none: 'No failed requests' }))),
          traffic: () => (d.summary ? [part('Last hour', { key: 'traffic' }, s.available === false ? Adm.empty('No requests recorded yet') : [h('div.charts', chart(tl, { key: 'requests', label: 'Requests per minute' }), chart(tl, { key: 'errors', label: 'Refused or failed', tone: 'warn' }), chart(tl, { key: 'avg', label: 'Average answer', format: ms }), chart(tl, { key: 'p95', label: 'Slowest 5% take', format: ms })),
            facts([['Requests', num(s.requests), `${num(s.requestsPerMinute, 1)} per minute`], ['People', num(s.activeUsers)], ['Failed or refused', percent(s.errorRate), `${num(s.errors)}, of which ${num(s.serverErrors)} by the server`], ['Answer time', ms(s.avgMs), `half within ${ms(s.p50Ms)}, 95% within ${ms(s.p95Ms)}, 99% within ${ms(s.p99Ms)}`], ['Status codes', h('span.codes', Object.entries(s.statuses || {}).sort().map(([c, n]) => h('span', Adm.httpStatus(Number(c) || 0), ` ${num(n)}`)))]])]),
          part('Busiest', { key: 'busy' }, busiest.view({ rows: s.routes, none: 'No requests' })), part('Slowest', { key: 'slow' }, slowest.view({ rows: s.slowest, none: 'No requests' }))] : Adm.skeleton()) };
        return h('div.fill', { key: 'requests' }, Adm.sectionBar(tab, [['failed', 'Failed'], ['all', 'All'], ['groups', 'Who and where'], ['traffic', 'Traffic']], section), h('div.rec-body', { key: section }, (body[section] || body.failed)()));
      } };
  } });

  const queuePlaces = () => [...STATES.map(([v, label]) => ({ label: v ? label : 'All jobs', icon: { queued: 'clock', running: 'play', failed: 'error', done: 'check', superseded: 'refresh' }[v] || 'queue', hash: address('queue', { section: v ? 'jobs' : '', params: { status: v } }) })), { label: 'By kind', icon: 'overview', hash: address('queue', { section: 'numbers' }) }, { label: 'Settings', icon: 'settings', hash: address('queue', { section: 'settings' }) }];
  Adm.area({ key: 'queue', label: 'Queue', icon: 'queue', places: queuePlaces, flag: () => { const q = Adm.pulse && Adm.pulse.queue; return q && (!q.enabled || q.oldestWaitingSeconds > 30) ? { tone: 'warn', text: q.enabled ? 'runs are waiting' : 'off' } : null; }, explorer: () => { const places = queuePlaces(); return [{ title: 'Jobs', items: places.slice(0, 6) }, { title: 'Queue', items: places.slice(6) }]; } });
  const requestPlaces = () => [['Failed, 24 hours', 'failed', {}, 'warn'], ['Server errors', 'failed', { status: '5xx' }, 'error'], ['Failed, last hour', 'failed', { hours: 1 }, 'clock'], ['Rate-limited or refused', 'failed', { status: '4xx' }, 'limits'], ['All requests', 'all', {}, 'requests'], ['Who and where', 'groups', {}, 'users'], ['Traffic', 'traffic', {}, 'overview']].map(([label, section, params, icon]) => ({ label, icon, hash: address('requests', { section, params }) }));
  Adm.area({ key: 'requests', label: 'Requests', icon: 'requests', places: requestPlaces, flag: () => { const live = Adm.slow.live; return live && live.requests && live.requests.serverErrors ? { tone: 'bad', text: 'server errors' } : null; }, explorer: () => { const p = requestPlaces(); return [{ title: 'Failures', items: p.slice(0, 4) }, { title: 'Traffic', items: p.slice(4) }]; } });
})();

;
/* admin/views-platform.js */
// ═══════════════════════════════════════════════════════════════════
// ADMIN CONSOLE: rate limits, features and services
// ═══════════════════════════════════════════════════════════════════
(() => {
  const { h, api, btn, icon, state, num, time, exact, ms, percent, bytes, span, plural, address, part, facts, copyable, Grid, Form, ask, act, meter, NONE, toLocalInput, fromLocalInput } = Adm;

  // ── Rate limits ──────────────────────────────────────────────────
  const RULES = { 'workspace.run': ['Run code', 'Each signed-in person in the workspace'], 'workspace.query': ['Run a SQL or MongoDB query', 'Each signed-in person in the workspace'], 'exam.run': ['Run code in an exam', 'Each student in each exam'], 'exam.query': ['Run a query in an exam', 'Each student in each exam'], 'exam.submit': ['Submit an answer', 'Each student in each exam'] };
  const LEVEL = { quiet: ['Quiet', 'good'], normal: ['Normal', 'good'], busy: ['Busy', 'warn'], very_busy: ['Very busy', 'bad'] };
  const plainRule = (r) => `${plural(r.burst, 'time')} at once, then every ${num(r.every, 1)} s`;
  const ADAPTIVE = [
    { key: 'enabled', label: 'Follow the load', kind: 'bool', help: 'Quiet: people may go faster than the limits set above. Busy: slower, so everyone gets a turn. Off: the limits stay as set.' },
    { key: 'ceiling', label: 'When quiet, limits times', kind: 'number', step: 0.05, help: 'The most the limits grow.' }, { key: 'floor', label: 'When very busy, limits times', kind: 'number', step: 0.05, help: 'The least they shrink to.' },
    { key: 'quietBelow', label: 'Quiet below', kind: 'number', step: 0.05, unit: 'load', help: 'Load is the larger of queue wait and requests per minute, each measured against its full-load value below. 1 is full.' }, { key: 'busyAbove', label: 'Busy above', kind: 'number', step: 0.05, unit: 'load', help: 'From here the limits shrink.', check: (v, all) => (Number(v) > Number(all.quietBelow) ? '' : 'Must be more than “Quiet below”') }, { key: 'veryBusyAbove', label: 'Very busy above', kind: 'number', step: 0.05, unit: 'load', help: 'Here they reach the least.', check: (v, all) => (Number(v) > Number(all.busyAbove) ? '' : 'Must be more than “Busy above”') },
    { key: 'queueWaitSeconds', label: 'Full load: queue wait', kind: 'number', step: 0.5, unit: 's', help: 'A wait this long for a free run slot counts as load 1.' }, { key: 'requestsPerMinute', label: 'Full load: requests', kind: 'number', unit: 'per min', help: 'This many counts as load 1.' }, { key: 'maxWaitSeconds', label: 'Longest wait', kind: 'number', unit: 's', help: 'Nobody is told to wait longer than this between runs.' }];

  Adm.kind('limits', { single: true, area: 'limits', label: 'Rate limits', icon: 'limits', create(tab) {
    const rules = new Form(), adaptive = new Form(), repaint = () => tab.paint();
    const blocked = new Grid({ label: 'Slowed down in the last hour', id: (b) => `${b.userId}${b.route}`, onchange: repaint, sort: { key: 'n', dir: 'desc' }, onopen: (b) => b.userId && Adm.go(address('user', { id: b.userId })), columns: [{ key: 'who', label: 'Who', cell: (b) => (b.userId ? Adm.person(b.userId, b.email ? b : undefined) : h('span.dim', 'Not signed in')) }, { key: 'route', label: 'Doing', cell: (b) => h('span.mono.cut', { title: b.route }, b.route) }, { key: 'n', label: 'Times', num: true, cell: (b) => num(b.count), sort: (b) => b.count }, { key: 'last', label: 'Last', cell: (b) => time(b.last), sort: (b) => Date.parse(b.last) }] });
    let section = '';
    const post = async (body, text) => { await api('/rate-limits', { method: 'POST', body }); Adm.done(text); };
    const saveRules = async (draft) => {
      const body = {};
      if ('enabled' in draft) body.enabled = !!draft.enabled;
      if (body.enabled === false && !(await ask({ title: 'Turn rate limits off?', text: 'Anyone can run code as fast as they like. One person can fill the queue for everybody. Limits on sign-in attempts are switched off too.', confirm: 'Turn off', danger: true, run: async () => true }))) throw new Error('The limits were left on.');
      Object.entries(draft).filter(([k]) => k !== 'enabled').forEach(([k, v]) => { const at = k.lastIndexOf('.'); body.rules = body.rules || {}; (body.rules[k.slice(0, at)] = body.rules[k.slice(0, at)] || {})[k.slice(at + 1)] = Number(v); });
      await post(body, 'The limits were saved. Every server follows within 10 seconds.');
    };
    const saveAdaptive = (draft) => post({ adaptive: Object.fromEntries(Object.entries(draft).map(([k, v]) => [k, k === 'enabled' ? !!v : Number(v)])) }, 'The load settings were saved.');
    return { every: 5, get dirty() { return rules.dirty || adaptive.dirty; }, route(next) { if (next && next !== section) setTimeout(() => { const el = document.getElementById(`limits-${next}`); if (el) el.scrollIntoView({ block: 'start' }); }, 50); section = next; return false; },
      load: () => api('/rate-limits'),
      arrived(d) {
        Adm.slow.limits = d;      // the explorer and the status bar show what this page just read
        Adm.refreshSide();
        const base = { enabled: d.enabled };
        Object.entries(d.rules).forEach(([k, r]) => { base[`${k}.burst`] = r.burst; base[`${k}.every`] = r.every; });
        rules.sync(base);
        adaptive.sync(Object.fromEntries(ADAPTIVE.map((f) => [f.key, d.adaptive[f.key]])));
      },
      render() {
        const d = this.data, load = d.load || {}, sig = load.signals || {}, a = d.adaptive, on = d.enabled && a.enabled, [level, tone] = LEVEL[load.level] || ['Not known', 'off'], names = Object.keys(d.rules);
        const fields = [{ key: 'enabled', kind: 'bool' }, ...names.flatMap((n) => [{ key: `${n}.burst`, kind: 'number', min: d.limits.burst[0], max: d.limits.burst[1] }, { key: `${n}.every`, kind: 'number', step: 0.5, min: d.limits.every[0], max: d.limits.every[1] }])];
        const why = Adm.refusal('operate'), cell = (key, step, label) => h('td.num', h('input.ide-input.in-num', { type: 'number', step, 'aria-label': label, disabled: !!why || rules.busy, 'aria-invalid': rules.errors[key] ? 'true' : null, title: rules.errors[key] || why || null, class: key in rules.draft && 'is-changed', value: rules.get(key), oninput: (e) => { rules.set(key, e.target.value === '' ? '' : Number(e.target.value)); repaint(); } }), rules.errors[key] && h('small.bad', rules.errors[key]));
        const words = !d.enabled ? 'Rate limits are off. Nobody is slowed down.' : !on ? 'The limits stay as set, whatever the load.' : !load.available ? 'The load cannot be read, so the limits apply as set.' : load.multiplier > 1.01 ? `The platform is ${level.toLowerCase()}, so people may go ${num(load.multiplier, 2)} times as fast as set.` : load.multiplier < 0.99 ? `The platform is ${level.toLowerCase()}, so people may go only ${num(load.multiplier, 2)} times as fast as set. ${load.cause === 'queue' ? 'The queue is long.' : 'There are many requests.'}` : `The load is ${level.toLowerCase()}, so the limits apply as set.`;
        const count = Object.keys(rules.draft).length, preset = !d.enabled || names.some((n) => d.rules[n].custom);
        return h('div.page', { key: 'limits' },
          part('Now', { key: 'now' }, h('p.lead', words), facts([['Load', state(level, tone), load.available ? `${num(load.pressure, 2)} of 1${load.cause && load.pressure > 0 ? `, set by ${load.cause === 'queue' ? 'the queue' : 'the number of requests'}` : ''}` : ''], ['Time to clear the queue', span(sig.expectedWaitSeconds), `${num(sig.queued)} waiting, ${num(sig.running)} of ${num(sig.slots)} slots busy`], ['Requests per minute', num(sig.requestsPerMinute), `${plural(sig.activeCallers || 0, 'person', 'people')} active`], ['Measured', time(load.measuredAt)]])),
          h('form.part', { key: 'rules', id: 'limits-rules', novalidate: true, 'data-dirty': count ? 'true' : null, class: 'props', onsubmit: (e) => { e.preventDefault(); rules.save(fields, saveRules, repaint); } },
            h('header', h('h2', 'What each person may do'), h('p.dim', 'Everyone has a small reserve. Each run takes one from it, and it refills steadily.'), h('div.part-tools', h('label.switch', h('input', { type: 'checkbox', role: 'switch', 'aria-label': 'Rate limits', disabled: !!why || rules.busy, checked: !!rules.get('enabled'), onchange: (e) => { rules.set('enabled', e.target.checked); repaint(); } }), h('i'), h('span', rules.get('enabled') ? 'Limits on' : 'Limits off')),
              btn('Back to defaults', { need: 'operate', off: !preset && 'These are the defaults', onclick: async () => { const ok = await ask({ title: 'Use the default limits?', text: 'All five limits go back to their defaults and rate limiting is switched on.', confirm: 'Use defaults', run: async () => { await api('/rate-limits', { method: 'POST', body: { enabled: true, rules: Object.fromEntries(names.map((n) => [n, null])) } }); return true; } }); if (ok) { rules.discard(); Adm.done('The limits are back to the defaults.'); } } }))),
            h('div.grid-scroll.grid', h('table', h('thead', h('tr', h('th', 'Action'), h('th', 'Right now each gets'), h('th.num', 'At once'), h('th.num', 'Then every (s)'), h('th.num.low', 'Per minute'), h('th.col-more', h('span.sr', 'Reset')))), h('tbody', names.map((n) => { const r = d.rules[n], eff = (d.effective || {})[n] || r, every = Number(rules.get(`${n}.every`));
              return h('tr', { key: n }, h('td', h('b', (RULES[n] || [n])[0]), h('div.dim', (RULES[n] || [])[1])), h('td', d.enabled ? plainRule(eff) : 'No limit', d.enabled && (eff.burst !== r.burst || eff.every !== r.every) && h('div.dim', `Set to ${plainRule(r)}`)), cell(`${n}.burst`, 1, `${RULES[n][0]}: at once`), cell(`${n}.every`, 0.5, `${RULES[n][0]}: then every, seconds`), h('td.num.low', every ? num(60 / every, 1) : NONE), h('td.col-more', r.custom && btn('Reset to the default', { icon: 'refresh', iconOnly: true, need: 'operate', onclick: () => act(() => api('/rate-limits', { method: 'POST', body: { rules: { [n]: null } } }), `${RULES[n][0]} is back to the default.`) }))); })))),
            (count > 0 || rules.failure) && h('div.savebar', rules.failure ? Adm.note('error', 'bad', rules.failure) : h('span', `${num(count)} unsaved ${count === 1 ? 'change' : 'changes'}`), h('span.savebar-actions', h('button.ide-btn', { type: 'button', onclick: () => { rules.discard(); repaint(); } }, 'Discard'), h('button.ide-btn.ide-btn-primary', { type: 'submit', disabled: rules.busy }, rules.busy ? 'Saving…' : 'Save')))),
          part('How limits follow the load', { key: 'load', id: 'limits-load', tools: btn('Back to defaults', { need: 'operate', off: ADAPTIVE.every((f) => a[f.key] === a.defaults[f.key]) && 'These are the defaults', onclick: () => { adaptive.discard(); act(() => api('/rate-limits', { method: 'POST', body: { adaptive: null } }), 'The load settings are back to the defaults.'); } }) }, adaptive.view(ADAPTIVE.map((f) => ({ ...f, ...(a.limits[f.key] || {}), off: f.key !== 'enabled' && !adaptive.get('enabled') && 'Only used when the limits follow the load' })), { need: 'operate', save: saveAdaptive, onchange: repaint })),
          part('Slowed down in the last hour', { key: 'blocked', id: 'limits-blocked' }, blocked.view({ rows: d.blockedLastHour, none: 'Nobody was slowed down' })), d.updatedBy && h('p.dim.part', { key: 'by' }, 'Last changed by ', d.updatedBy, ' ', time(d.updatedAt), '.'));
      } };
  } });

  // ── Features, maintenance and the announcement ───────────────────
  const LEVELS = [['info', 'Information'], ['warning', 'Warning'], ['critical', 'Urgent']];
  let askMaintenance = null;      // set once the view exists
  Adm.command({ label: 'Start or change maintenance', icon: 'warn', need: 'administer', run: async () => { Adm.go(address('features')); try { const p = await api('/platform'); askMaintenance(p.maintenance); } catch (error) { Adm.notify(error.message, 'bad'); } } });
  Adm.kind('features', { single: true, area: 'features', label: 'Features', icon: 'features', create(tab) {
    const words = new Form(), repaint = () => tab.paint();
    let section = '';
    const put = (path, body) => api(`/platform${path}`, { method: 'PUT', body });
    const settle = (promise, text) => promise.then((panel) => { if (panel) { tab.view.data = panel; Adm.done(text); } });
    const switchOff = (f) => settle(ask({ title: `Switch off ${f.label.toLowerCase()}?`, text: f.description, confirm: 'Switch off', danger: true, fields: [{ key: 'message', label: 'What people are told', kind: 'area', rows: 3, maxlength: 300, value: f.message, placeholder: f.defaultMessage, help: 'Leave it empty for the standard message.' }], run: ({ message }) => put(`/features/${f.key}`, { enabled: false, message: message.trim() }) }), `${f.label}: switched off.`);
    const switchOn = (f) => settle(act(() => put(`/features/${f.key}`, { enabled: true, message: f.message || '' })), `${f.label}: switched on.`);
    const editMessage = (f) => settle(ask({ title: `Message for ${f.label.toLowerCase()}`, text: 'Shown to people who meet it while it is off.', confirm: 'Save', fields: [{ key: 'message', label: 'Message', kind: 'area', rows: 3, maxlength: 300, value: f.message, placeholder: f.defaultMessage, help: 'Leave it empty for the standard message.' }], run: ({ message }) => put(`/features/${f.key}`, { enabled: f.enabled, message: message.trim() }) }), 'The message was saved.');
    // A new maintenance never takes over “Stop them too” from the last one.
    const maintain = (m) => settle(ask({ title: m.enabled ? 'Change maintenance' : 'Start maintenance?', text: m.enabled ? '' : 'CodeLeaf closes for students and mentors: nobody can run code in the workspace, or start or join an exam or a meeting. Below you choose what happens to exams and calls that are already running. Administrators can still use this console.', confirm: m.enabled ? 'Save' : 'Start maintenance', danger: !m.enabled, type: m.enabled ? '' : 'MAINTENANCE', fields: [{ key: 'message', label: 'What people are told', kind: 'area', rows: 3, maxlength: 300, value: m.message, placeholder: m.defaultMessage, help: 'Leave it empty for the standard message.' }, { key: 'includeRunning', label: 'Running exams and calls', kind: 'bool', value: m.enabled && m.includeRunning, on: 'Stop them too', offLabel: 'Let them finish', help: 'Stopping a running exam costs students their time. If you let them finish, signing in stays open, so that a student whose browser closed can come back.' }], run: (v) => put('/maintenance', { enabled: true, message: v.message.trim(), includeRunning: !!v.includeRunning }) }), 'Maintenance is on.');
    const resume = (m) => settle(act(() => put('/maintenance', { enabled: false, message: m.message || '', includeRunning: !!m.includeRunning })), 'Maintenance is over. CodeLeaf is open again.');
    askMaintenance = maintain;
    const publish = async (draft, all) => { tab.view.data = await put('/announcement', { text: all.text.trim(), level: all.level, startsAt: fromLocalInput(all.startsAt), endsAt: fromLocalInput(all.endsAt) }); Adm.done('The announcement is published. People see it within a few minutes.'); };
    return { every: 10, get dirty() { return words.dirty; }, route(next) { if (next && next !== section) setTimeout(() => { const el = document.getElementById(`features-${next}`); if (el) el.scrollIntoView({ block: 'start' }); }, 50); section = next; return false; },
      load: () => api('/platform'), arrived(p) { const a = p.announcement; words.sync({ text: a ? a.text : '', level: a ? a.level : 'info', startsAt: toLocalInput(a && a.startsAt), endsAt: toLocalInput(a && a.endsAt) }); },
      render() {
        const { groups, features, maintenance: m, announcement: a, limits } = this.data, w = words.values(), by = (x) => (x.updatedBy ? h('span.dim', { title: x.updatedBy }, `${x.updatedBy}, `, time(x.updatedAt)) : ''), blank = !String(w.text).trim();
        const why = Adm.refusal('administer');
        return h('div.page', { key: 'features' },
          part('Maintenance', { key: 'maintenance', id: 'features-maintenance', hint: 'Closes CodeLeaf for students and mentors while you work on it.', tools: m.enabled ? [btn('Change', { need: 'administer', onclick: () => maintain(m) }), btn('End maintenance', { need: 'administer', kind: 'primary', onclick: () => resume(m) })] : btn('Start maintenance', { icon: 'warn', kind: 'danger', need: 'administer', onclick: () => maintain(m) }) },
            m.enabled ? Adm.note('warn', 'bad', h('b', 'Maintenance is on. '), `People are told: “${m.message || m.defaultMessage}” `, m.includeRunning ? 'Running exams and calls are stopped too.' : 'Running exams and calls go on.', ' ', by(m)) : h('p.fine', icon('check'), 'CodeLeaf is open.')),
          part('Announcement', { key: 'announcement', id: 'features-announcement', hint: 'A line at the top of every page.', tools: a && [state({ active: 'Showing now', scheduled: 'Scheduled', ended: 'Over' }[a.state] || a.state, { active: 'good', scheduled: 'info' }[a.state]), by(a), btn('Remove', { icon: 'trash', need: 'operate', onclick: () => ask({ title: 'Remove the announcement?', text: `“${a.text}” disappears from every page within a few minutes.`, confirm: 'Remove', run: () => api('/platform/announcement', { method: 'DELETE' }) }).then((p) => { if (p) { words.discard(); tab.view.data = p; Adm.done('The announcement was removed.'); } }) })] },
            words.view([{ key: 'text', label: 'Text', kind: 'area', rows: 2, required: true, maxlength: limits.announcement, help: `${num(String(w.text).length)} of ${num(limits.announcement)} characters.` }, { key: 'level', label: 'Kind', kind: 'select', options: LEVELS }, { key: 'startsAt', label: 'Show from', kind: 'moment', help: 'Empty: at once. Times are in your time zone.' }, { key: 'endsAt', label: 'Show until', kind: 'moment', help: 'Empty: until you remove it.', check: (v, all) => (new Date(v) <= new Date() ? 'This is in the past' : all.startsAt && new Date(v) <= new Date(all.startsAt) ? 'Must be after the start' : '') }], { need: 'operate', save: publish, confirm: 'Publish', onchange: repaint }),
            !blank && h('figure.preview', h('figcaption.dim', 'What people see'), h('div.preview-bar', { class: `preview-${w.level}` }, icon({ warning: 'warn', critical: 'error' }[w.level] || 'info'), h('span', w.text)))),
          groups.map((g, i) => part(g.label, { key: g.key, id: `features-${g.key}`, hint: i ? '' : 'Each line says what switching it off does.' }, h('div.switches', features.filter((f) => f.group === g.key).map((f) => {
            const parent = f.parent && features.find((o) => o.key === f.parent), held = parent && !parent.enabled;
            return h('div.feature', { key: f.key, class: `${f.parent ? 'is-child' : ''} ${f.effective ? '' : 'is-off'}` },
              h('label.switch', { title: why || null }, h('input', { type: 'checkbox', role: 'switch', 'aria-label': f.label, disabled: !!why, checked: f.enabled, onclick: (e) => { e.preventDefault(); if (f.enabled) switchOff(f); else switchOn(f); } }), h('i')),
              h('div.feature-text', h('b', f.label), h('span.dim', f.description), !f.effective && h('span.told', held && f.enabled ? `Off because ${parent.label.toLowerCase()} are off.` : `People are told: “${f.message || f.defaultMessage}”`)), h('div.feature-side', by(f), btn('Message', { icon: 'edit', kind: 'quiet', need: 'administer', onclick: () => editMessage(f) })));
          })))), why && h('p.dim.part', { key: 'why' }, `${why}. You can look at every switch.`));
      } };
  } });

  // ── Services and storage ─────────────────────────────────────────
  Adm.kind('services', { single: true, area: 'services', label: 'Services', icon: 'services', create(tab) {
    let section = 'servers';
    const make = (label, columns, more) => new Grid({ label, columns, onchange: () => tab.paint(), ...more });
    const instances = make('Running servers', [{ key: 'id', label: 'Instance', cell: (i) => h('span.mono', i.instance || i._id) }, { key: 'region', label: 'Region', cell: (i) => i.region || '' }, { key: 'up', label: 'Running for', num: true, cell: (i) => span(i.uptimeSeconds) }, { key: 'cpu', label: 'CPU', num: true, cell: (i) => percent(i.cpuPercent, 0) }, { key: 'mem', label: 'Memory', num: true, cell: (i) => bytes(i.rssBytes) + (i.memoryLimitMb ? ` of ${num(i.memoryLimitMb)} MB` : '') }, { key: 'req', label: 'Answered', num: true, cell: (i) => num(i.requestsServed) }, { key: 'err', label: 'Server errors', num: true, cell: (i) => h('span', { class: i.serverErrorsServed && 'bad' }, num(i.serverErrorsServed)) }, { key: 'avg', label: 'Average', num: true, cell: (i) => ms(i.avgMs) }, { key: 'threads', label: 'Threads', num: true, low: true, cell: (i) => num(i.threads) }, { key: 'py', label: 'Python', low: true, cell: (i) => i.python || '' }, { key: 'seen', label: 'Last seen', cell: (i) => time(i.lastSeen) }], { id: (i) => i._id || i.instance });
    const clusters = make('Database clusters', [{ key: 'name', label: 'Cluster', cell: (c) => c.name }, { key: 'state', label: 'State', cell: (c) => (c.status === 'memory' ? state('In memory', 'info') : state(c.status)) }, { key: 'ping', label: 'Answers in', num: true, cell: (c) => ms(c.pingMs) }, { key: 'used', label: 'Used', cell: (c) => (c.usedPercent === null || c.usedPercent === undefined ? h('span.dim', 'Not measured') : h('span.used', meter(c.usedPercent / 100, c.usedPercent >= 95 ? 'bad' : c.usedPercent >= 80 ? 'warn' : ''), `${bytes(c.usedBytes)} of ${bytes(c.limitBytes)} (${percent(c.usedPercent, 0)})`)) }, { key: 'dbs', label: 'Databases', num: true, cell: (c) => num((c.databases || []).length) }, { key: 'at', label: 'Measured', cell: (c) => time(c.measuredAt) }], { id: (c) => c.name });
    const databases = make('Databases', [{ key: 'name', label: 'Database', cell: (d) => h('span.mono', d.name), sort: (d) => d.name }, { key: 'cluster', label: 'Cluster', low: true, cell: (d) => d.cluster || NONE, sort: (d) => d.cluster || '' }, { key: 'collections', label: 'Collections', num: true, cell: (d) => num((d.collectionStats || []).length), sort: (d) => (d.collectionStats || []).length }, { key: 'docs', label: 'Documents', num: true, cell: (d) => num(d.docs), sort: (d) => d.docs }, { key: 'data', label: 'Data', num: true, cell: (d) => bytes(d.dataSize), sort: (d) => d.dataSize }, { key: 'storage', label: 'On disk', num: true, low: true, cell: (d) => bytes(d.storageSize), sort: (d) => d.storageSize }, { key: 'index', label: 'Indexes', num: true, cell: (d) => bytes(d.indexSize), sort: (d) => d.indexSize }], { id: (d) => d.name, onopen: (d) => { picked = picked === d.name ? '' : d.name; tab.paint(); }, active: () => picked });
    const collections = make('Collections', [{ key: 'db', label: 'Database', cell: (c) => h('span.mono.dim', c.db.replace('codeleaf_', '')), sort: (c) => c.db }, { key: 'name', label: 'Collection', cell: (c) => h('span.mono', c.name), sort: (c) => c.name }, { key: 'count', label: 'Documents', num: true, cell: (c) => num(c.count), sort: (c) => c.count }, { key: 'size', label: 'Data', num: true, cell: (c) => bytes(c.size), sort: (c) => c.size }, { key: 'avg', label: 'Average document', num: true, low: true, cell: (c) => bytes(c.avgObjSize), sort: (c) => c.avgObjSize }, { key: 'indexes', label: 'Indexes', num: true, low: true, cell: (c) => num(c.indexes), sort: (c) => c.indexes }, { key: 'isize', label: 'Index size', num: true, cell: (c) => bytes(c.indexSize), sort: (c) => c.indexSize }], { id: (c) => `${c.db}.${c.name}`, sort: { key: 'count', dir: 'desc' } });
    const integrations = make('Outside services', [{ key: 'name', label: 'Service', cell: (i) => i.name }, { key: 'set', label: 'Set up', cell: (i) => state(i.configured ? 'Yes' : 'No', i.configured ? 'good' : 'off') }, { key: 'use', label: 'Used for', wrap: true, cell: (i) => i.use }], { id: (i) => i.name });
    const deployments = make('Deployments', [{ key: 'url', label: 'Deployment', cell: (d) => h('span.mono.cut', d.url || '') }, { key: 'state', label: 'State', cell: (d) => state(String(d.state || '').toLowerCase(), { READY: 'good', ERROR: 'bad' }[d.state] || 'info') }, { key: 'target', label: 'For', cell: (d) => d.target || 'Preview' }, { key: 'commit', label: 'Commit', cell: (d) => h('span.cut', h('span.mono', d.commit || ''), ' ', d.message || '') }, { key: 'at', label: 'Created', cell: (d) => time(d.createdAt) }], { id: (d) => d.url + d.createdAt });
    let picked = '';
    return { every: 15, pulse: true, route(next) { const to = next || 'servers', moved = to !== section; section = to; return moved; },
      async load() { const [services, live] = await Promise.all([section === 'servers' && this.data ? this.data.services : api('/services'), section === 'servers' || !this.data ? api('/live?window=15') : this.data.live]); return { services, live }; },
      render() {
        const { services: s, live } = this.data, mongo = s.mongo || {}, v = s.vercel || {}, rt = s.runtimes || {}, cache = s.cache || {}, server = mongo.serverStatus, p = Adm.pulse || {}, home = Object.fromEntries((p.clusters || []).flatMap((c) => (c.databases || []).map((d) => [d.name, c.name])));
        const dbs = (mongo.databases || []).map((d) => ({ ...d, cluster: home[d.name], docs: d.objects ?? (d.collectionStats || []).reduce((sum, c) => sum + (c.count || 0), 0) })), rows = dbs.filter((d) => !picked || d.name === picked).flatMap((d) => (d.collectionStats || []).map((c) => ({ ...c, db: d.name })));
        const body = {
          servers: () => [part('Projects', { key: 'projects', hint: 'Counted since each server started.' }, h('div.facts-line', (p.projects || []).map((x) => h('span', { key: x.project }, state(Adm.PROJECTS[x.project] || x.project, { healthy: 'good', degraded: 'bad' }[x.status] || 'off'), ` ${plural(x.instances, 'server')}${x.regions.length ? ` in ${x.regions.join(', ')}` : ''}, ${plural(x.serverErrors, 'error')}`)))), part('Running servers', { key: 'instances', hint: 'Seen in the last 10 minutes.' }, instances.view({ rows: live.instances, none: 'No server has reported yet' })), part('This server', { key: 'this' }, facts([['Instance', h('span.mono', live.process.instance)], ['Started', exact(live.process.startedAt)], ['Processor', `${num(live.process.cpuCount)} cores`, live.process.cpuPercent === null ? '' : `${percent(live.process.cpuPercent, 0)} busy`], ['Memory', bytes(live.process.rssBytes), `${bytes(live.process.memoryAvailableBytes)} of ${bytes(live.process.memoryTotalBytes)} free on the host`], ['Python', live.process.python, live.process.platform]]))],
          data: () => [part('Clusters', { key: 'clusters', hint: 'Measured once a minute.' }, clusters.view({ rows: p.clusters, none: 'Not measured yet' })), part('Databases', { key: 'dbs', hint: 'Choose one to see only its collections.' }, databases.view({ rows: dbs, none: 'No databases' })), part(picked ? `Collections of ${picked}` : 'Collections', { key: 'collections', tools: picked && btn('Show all', { kind: 'quiet', onclick: () => { picked = ''; tab.paint(); } }) }, collections.view({ rows, none: 'No collections' })),
            part('Server', { key: 'server' }, facts([['State', state(mongo.status || 'unknown')], ['Version', (mongo.server || {}).version], ['Answers in', ms(mongo.pingMs)], ['Connections per server', num((mongo.pool || {}).maxPoolSize)], ...(server ? [server.connections && ['Connections', num(server.connections.current), `${num(server.connections.available)} free`], server.network && ['Traffic', `${bytes(server.network.bytesIn)} in`, `${bytes(server.network.bytesOut)} out`], ['Running for', span(server.uptimeSeconds)], ...Object.entries(server.opcounters || {}).map(([k, n]) => [`${Adm.words(k)} operations`, num(n)])] : [])]))],
          connections: () => [part('Outside services', { key: 'integrations' }, integrations.view({ rows: s.integrations, none: 'None' })), part('Programs that run code', { key: 'runtimes' }, facts([['WebAssembly', (rt.wasmRuntimes || []).join(', ')], ['JavaScript', rt.quickjs ? 'QuickJS is ready' : 'QuickJS is missing'], ['Java', rt.jdk ? h('span.mono.break', rt.jdk) : rt.javaOnPath ? 'On the path' : 'Not found']])), part('Cache', { key: 'cache' }, facts([['Kept in', String(cache.backend || '').replace(/CacheBackend$|Backend$/, ''), cache.scope], ['Entries', num(cache.entries)]]))],
          deployment: () => [part('This deployment', { key: 'deployment' }, facts([['Environment', v.environment], ['Region', v.region], ['Address', v.url && h('span.mono', v.url)], ['Deployment', v.deploymentId && copyable(v.deploymentId)], ['Commit', v.commit && copyable(v.commit), v.branch], ['Message', v.commitMessage]])), part('History', { key: 'history' }, v.apiConfigured ? deployments.view({ rows: v.deployments, none: 'No deployments' }) : h('p.dim', 'To list deployments here, set VERCEL_API_TOKEN and VERCEL_PROJECT_ID on the server.'))],
        };
        return h('div.fill', { key: 'services' }, Adm.sectionBar(tab, [['servers', 'Servers'], ['data', 'Databases'], ['connections', 'Connections'], ['deployment', 'Deployment']], section), h('div.rec-body', { key: section }, (body[section] || body.servers)()));
      } };
  } });

  // ── Explorer ─────────────────────────────────────────────────────
  Adm.area({ key: 'limits', label: 'Rate limits', icon: 'limits', flag: () => { const load = Adm.slow.limits && Adm.slow.limits.load; return load && ['busy', 'very_busy'].includes(load.level) ? { tone: 'warn', text: 'the platform is busy' } : null; }, explorer: () => { const d = Adm.slow.limits; return [{ title: 'Settings', items: [{ label: 'Limits', icon: 'limits', hash: address('limits', { section: 'rules' }) }, { label: 'Following the load', icon: 'overview', hash: address('limits', { section: 'load' }) }, { label: 'Slowed down lately', icon: 'users', hash: address('limits', { section: 'blocked' }), count: d ? d.blockedLastHour.length : undefined }] }, { title: 'Right now each gets', none: 'Not read yet', items: d ? Object.entries(d.effective || {}).map(([n, r]) => ({ label: (RULES[n] || [n])[0], title: d.enabled ? plainRule(r) : 'No limit', on: false, hash: address('limits', { section: 'rules' }), icon: 'clock', count: d.enabled ? `${num(60 / r.every, 0)}/min` : 'no limit' })) : [] }]; } });
  Adm.area({ key: 'features', label: 'Features', icon: 'features', places: () => [{ label: 'Maintenance', hash: address('features', { section: 'maintenance' }) }, { label: 'Announcement', hash: address('features', { section: 'announcement' }) }], flag: () => { const on = Adm.pulse && Adm.pulse.platform; return on && (on.maintenance ? { tone: 'bad', text: 'maintenance is on' } : on.disabledFeatures.length ? { tone: 'warn', text: 'something is switched off' } : null); }, explorer: () => { const on = (Adm.pulse && Adm.pulse.platform) || { disabledFeatures: [] }; return [{ title: 'Everything', items: [{ label: 'Maintenance', hash: address('features', { section: 'maintenance' }), icon: 'warn', count: on.maintenance ? 'on' : 'off' }, { label: 'Announcement', hash: address('features', { section: 'announcement' }), icon: 'megaphone', count: on.announcement ? 'showing' : undefined }] }, { title: 'Features', items: [['accounts', 'Accounts', 'users'], ['code', 'Code and data', 'play'], ['assistant', 'AI assistant', 'star'], ['exams', 'Exams', 'exam'], ['meetings', 'Meetings', 'meeting']].map(([k, label, name]) => ({ label, icon: name, hash: address('features', { section: k }) })) }, { title: 'Switched off', count: Adm.switchedOff(on).length, none: 'Everything is on', items: Adm.switchedOff(on).map((label) => ({ label, tone: 'warn', on: false, hash: address('features') })) }]; } });
  Adm.area({ key: 'services', label: 'Services', icon: 'services', flag: () => { const down = ((Adm.pulse && Adm.pulse.clusters) || []).some((c) => c.status === 'down' || c.usedPercent >= 80); return down ? { tone: 'bad', text: 'a database needs attention' } : null; }, places: () => [['data', 'Databases'], ['connections', 'Connections'], ['deployment', 'Deployment']].map(([k, label]) => ({ label, hash: address('services', { section: k }) })), explorer: () => { const p = Adm.pulse || {}; return [{ title: 'Look at', items: [['', 'Servers', 'services'], ['data', 'Databases', 'database'], ['connections', 'Connections', 'open'], ['deployment', 'Deployment', 'up']].map(([k, label, name]) => ({ label, icon: name, hash: address('services', { section: k }) })) }, { title: 'Database clusters', none: 'Not measured yet', items: (p.clusters || []).map((c) => ({ label: c.name, on: false, hash: address('services', { section: 'data' }), tone: { healthy: 'good', down: 'bad', memory: 'info' }[c.status] || 'off', count: c.usedPercent === null ? undefined : percent(c.usedPercent, 0) })) }]; } });
})();

;
/* admin/views-events.js */
// ═══════════════════════════════════════════════════════════════════
// ADMIN CONSOLE: events and settings
// ═══════════════════════════════════════════════════════════════════
(() => {
  const { h, api, btn, num, address, part, facts, Grid, Pages, act, prefs, savePrefs, ROLES } = Adm;

  // ── Events and audit ─────────────────────────────────────────────
  const FILTERS = ['source', 'action', 'actor', 'target', 'outcome', 'since', 'until'];
  const GROUPS = [['', 'Anything'], ['user.', 'Changes to accounts'], ['auth.', 'Sign-ins and passwords'], ['account.', 'Accounts made and deleted'], ['exam.', 'Exams'], ['meeting.', 'Meetings'], ['job.', 'Single jobs'], ['queue.', 'The queue'], ['platform.', 'Features and maintenance'], ['rate_limits.', 'Rate limits'], ['export.', 'Exports'], ['admin.', 'Administrator sign-ins'], ['access.', 'Refused by role']];
  Adm.kind('events', { single: true, area: 'events', label: 'Events', icon: 'events', create(tab) {
    let f = {}, open = null, typing = 0;
    const pages = new Pages(async (limit, cursor) => { const d = await api(`/events${Adm.query({ ...f, limit, cursor })}`); d.items.forEach((e) => e.actor.kind === 'user' && Adm.meet(e.actor.id, e.actor)); return { items: d.items, next: d.nextCursor }; }, { size: 100, most: 200 });
    const shut = () => { open = null; tab.paint(); }, set = (changes) => tab.go('', { ...f, ...changes }, { replace: true });
    const later = (changes) => { Object.assign(f, changes); tab.paint(); clearTimeout(typing); typing = setTimeout(() => set({}), 350); };
    const grid = new Grid({ label: 'Events', onchange: () => tab.paint(), onopen: (e) => { open = e; tab.paint(); }, columns: Adm.eventColumns(), active: () => open && open.id });
    grid.onescape = shut;
    const local = (iso) => Adm.toLocalInput(iso);
    return { every: 5,
      route(section, params) { const next = Object.fromEntries(FILTERS.filter((k) => params[k]).map((k) => [k, params[k]])), key = JSON.stringify(next), moved = key !== this.asked; this.asked = key; f = next; if (moved) { pages.reset(); open = null; } return moved; },
      load: () => pages.refresh(), arrived: (commit) => commit(),
      render() {
        const some = FILTERS.some((k) => f[k]), known = Object.keys(Adm.ACTIONS), exactAction = f.action && !GROUPS.some(([v]) => v === f.action);
        return h('div.split', { key: 'events', class: open && 'has-side' }, h('div.fill.fill-in',
          h('div.tools', Adm.choice('Source', f.source, [['', 'Any'], ['admin', 'Administrators'], ['auth', 'Sign-ins'], ['platform', 'The platform']], (source) => set({ source })),
            Adm.choice('Result', f.outcome, [['', 'Any'], ['success', 'Success'], ['failed', 'Failed'], ['denied', 'Refused']], (outcome) => set({ outcome })), Adm.choice('What', f.action, [...GROUPS, ...(exactAction ? [[f.action, Adm.actionName(f.action)]] : []), ...known.map((a) => [a, `  ${Adm.actionName(a)}`])].filter(([v], i, all) => all.findIndex(([o]) => o === v) === i), (action) => set({ action })),
            Adm.searchBox('Done by: e-mail or ID', f.actor || '', (actor) => later({ actor: actor.trim() })), Adm.searchBox('On: account, room or job ID', f.target || '', (target) => later({ target: target.trim() })),
            h('label.pick', h('span', 'Between'), h('input.ide-input', { type: 'datetime-local', value: local(f.since), onchange: (e) => set({ since: Adm.fromLocalInput(e.target.value) }) })), h('label.pick', h('span', 'and'), h('input.ide-input', { type: 'datetime-local', value: local(f.until), onchange: (e) => set({ until: Adm.fromLocalInput(e.target.value) }) })),
            some && btn('Clear', { kind: 'quiet', onclick: () => tab.go('', {}, { replace: true }) }), some && btn('Save this filter', { icon: 'star', iconOnly: true, onclick: () => Adm.saveFilter('events', window.location.hash) }), h('span.tools-gap'), btn('Export', { icon: 'download', kind: 'quiet', need: 'operate', title: 'Save these events as a CSV file, up to 5,000 rows', onclick: () => act(() => Adm.download('/exports/events.csv', f), (t) => t) })),
          grid.view({ fill: true, rows: pages.rows, loading: tab.loading, none: 'No event matches', hint: some ? 'Try fewer filters.' : '', foot: pages.rows && Adm.loadMore(pages.rows.length, null, pages.next && (() => pages.grow(() => tab.paint())), pages.more, 'event') })),
        open && Adm.inspector(Adm.actionName(open.action), shut, Adm.eventDetail(open)));
      } };
  } });
  const eventPlaces = () => [['Everything', {}, 'events'], ['Done by administrators', { source: 'admin' }, 'key'], ['Sign-ins', { source: 'auth' }, 'user'], ['Failed sign-ins', { source: 'auth', outcome: 'failed' }, 'error'], ['The platform', { source: 'platform' }, 'services'], ['Refused by role', { outcome: 'denied' }, 'lock'], ['Exports', { action: 'export.' }, 'download']].map(([label, params, icon]) => ({ label, icon, hash: address('events', { params }) }));
  Adm.area({ key: 'events', label: 'Events', icon: 'events', places: eventPlaces, explorer: () => [{ title: 'Show', items: eventPlaces() }, Adm.savedGroup('events')] });

  // ── Settings ─────────────────────────────────────────────────────
  const KEYS = [['Ctrl K', 'Search or run a command'], ['Ctrl Shift P', 'Commands only'], ['Ctrl S', 'Save the open form'], ['Ctrl B', 'Show or hide the explorer'], ['Ctrl J', 'Show or hide the panel'], ['Alt W', 'Close the tab'], ['Alt PageUp, Alt PageDown', 'Previous or next tab'], ['Alt R', 'Refresh now'], ['/', 'Go to the search field'], ['Arrows, Enter', 'Move in a table, open the row'], ['Space, Ctrl A', 'Select a row, select all'], ['Shift F10', 'Actions of the row'], ['Esc', 'Clear the selection or close the details']];
  Adm.kind('settings', { single: true, area: 'settings', label: 'Settings', icon: 'settings', create(tab) {
    return { every: 60, load: () => api('/settings'), render() {
      const s = this.data.settings;
      const may = Adm.can('administer') ? 'Look at and change everything' : Adm.can('operate') ? 'Change accounts, exams, meetings, the queue, rate limits and the announcement, and export. Not features or maintenance, and not delete finished jobs.' : 'Look at every view, and change nothing';
      const pick = Adm.choice('', String(prefs.refresh), [['5', 'Every 5 seconds'], ['10', 'Every 10 seconds'], ['30', 'Every 30 seconds'], ['0', 'Paused']], (v) => { Adm.setRefresh(Number(v)); tab.paint(); });
      return h('div.page', { key: 'settings' },
        part('Your account', { tools: btn('Sign out', { icon: 'signout', onclick: Adm.signOut }) }, facts([['Signed in as', Adm.me.email], ['Role', ROLES[Adm.role] || Adm.role], ['May', may]]), h('p.dim', 'The address, password and role are set on the server (ADMIN_EMAIL, ADMIN_PASSWORD_HASH and ADMIN_ROLE).')),
        part('This console', { hint: 'Kept in this browser.' }, facts([['Live refresh', pick], ['Layout', btn('Reset the layout', { onclick: () => { Adm.resetPrefs(); Adm.layout(); Adm.setRefresh(prefs.refresh); Adm.refreshSide(); Adm.notify('The layout is back to the start.'); } })], ['Saved filters', num(prefs.saved.length), prefs.saved.map((f) => f.name).join(', ')], ['Recently opened', btn('Forget them', { off: !prefs.recent.length && 'There are none', onclick: () => { savePrefs({ recent: [] }); Adm.refreshSide(); tab.paint(); } })]])),
        part('Server', {}, facts([['Environment', s.environment], ['Signing in', s.authRequired ? 'Needed to run code' : 'Not needed to run code'], ['Request log', s.requestMetrics === '0' ? 'Off' : 'On']])),
        part('Keyboard', {}, h('dl.keys', KEYS.map(([k, what]) => [h('dt', k.split(', ').map((one, i) => [i > 0 && ', ', one.split(' ').map((part_, j) => [j > 0 && ' ', h('kbd.ide-kbd', part_)])])), h('dd', what)]))));
    } };
  } });
  Adm.area({ key: 'settings', label: 'Settings', icon: 'settings', foot: true, explorer: () => [{ title: 'Settings', items: [{ label: 'Account and console', icon: 'user', hash: address('settings') }] }, Adm.savedGroup('users'), Adm.savedGroup('events')] });
})();

;
/* admin.js */
// ═══════════════════════════════════════════════════════════════════
// ADMIN CONSOLE: start
// ═══════════════════════════════════════════════════════════════════
// Loaded last: the commands every view shares, then the console opens. The rest is in web/admin/:
// core.js (elements, API), ui.js (controls), shell.js (the window), parts.js and views-*.js.
(() => {
  const { act, address, prefs } = Adm;
  Adm.command({ label: 'Refresh now', icon: 'refresh', keys: 'Alt R', run: () => Adm.refreshAll() });
  Adm.command({ label: 'Pause or resume the live refresh', icon: 'pause', run: () => Adm.setRefresh(prefs.refresh ? 0 : 5) });
  Adm.command({ label: 'Write an announcement', icon: 'megaphone', need: 'operate', run: () => Adm.go(address('features', { section: 'announcement' })) });
  Adm.command({ label: 'Export users', icon: 'download', need: 'operate', run: () => act(() => Adm.download('/exports/users.csv'), (t) => t) });
  Adm.command({ label: 'Export exams', icon: 'download', need: 'operate', run: () => act(() => Adm.download('/exports/exams.csv'), (t) => t) });
  Adm.command({ label: 'Export the audit trail', icon: 'download', need: 'operate', run: () => act(() => Adm.download('/exports/events.csv', { source: 'admin' }), (t) => t) });
  Adm.command({ label: 'Sign out', icon: 'signout', run: () => Adm.signOut() });

  Adm.start();
})();

;
