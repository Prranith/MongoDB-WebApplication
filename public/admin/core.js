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
