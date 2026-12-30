/* js/ui/dialogs.js */
// Unified in-app alert surface. This keeps informational errors and notices
// inside CodeLeaf instead of opening browser-native alert dialogs.
(function () {
  'use strict';

  const overlay = () => document.getElementById('app-alert-overlay');
  const title = () => document.getElementById('app-alert-title');
  const message = () => document.getElementById('app-alert-message');
  const ok = () => document.getElementById('app-alert-ok');

  function showAppAlert(text, heading) {
    const root = overlay();
    if (!root) return;
    if (title()) title().textContent = heading || 'CodeLeaf';
    if (message()) message().textContent = String(text || '');
    root.hidden = false;
    document.body.classList.add('app-alert-open');
    const close = () => {
      root.hidden = true;
      document.body.classList.remove('app-alert-open');
    };
    if (ok()) {
      ok().onclick = close;
      ok().focus();
    }
    root.onclick = (event) => {
      if (event.target === root) close();
    };
  }

  window.showAppAlert = showAppAlert;
  window.alert = showAppAlert;

  document.addEventListener('keydown', (event) => {
    const root = overlay();
    if (!root || root.hidden) return;
    if (event.key === 'Escape' || event.key === 'Enter') {
      event.preventDefault();
      if (ok()) ok().click();
    }
  });
})();

;
/* js/core/state.js */
// ═══════════════════════════════════════════════════════════════════
// CONSTANTS & CONFIGS
// ═══════════════════════════════════════════════════════════════════
const _TYPE_ICONS = {
  "object":   "<span style='color:#c084fc;font-weight:700'>{}</span>",
  "array":    "<span style='color:#c084fc;font-weight:700'>[]</span>",
  "string":   "<span style='color:#c084fc;font-weight:700'>\"a\"</span>",
  "number":   "<span style='color:#c084fc;font-weight:700'>123</span>",
  "boolean":  "<span style='color:#c084fc;font-weight:700'>T/F</span>",
  "null":     "<span style='color:#a1a1aa;font-weight:700'>nil</span>",
  "date":     "<span style='background:#6b21a8;color:#ffffff;padding:1px 5px;border-radius:2px;font-size:10px;font-weight:700'>D</span>",
  "objectid": "<span style='background:#6b21a8;color:#ffffff;padding:1px 5px;border-radius:2px;font-size:10px;font-weight:700'>D</span>",
  "unknown":  "<span style='color:#a1a1aa'>?</span>",
};

const _TYPE_COLORS = {
  "string":   "#ce9178",
  "number":   "#b5cea8",
  "boolean":  "#569cd6",
  "null":     "#858585",
  "date":     "#4ec9b0",
  "objectid": "#4ec9b0",
  "object":   "#858585",
  "array":    "#c586c0",
};

const COLL_ICONS = {
  users: '👤',
  orders: '📦',
  inventory: '🏭',
  shipments: '🚚',
  elite: '⭐'
};

const RELATIONS = {
  orders: [
    { field: "userId", type: "Many-to-One", to: "users.userId", desc: "Links the order to the customer profile who placed it." },
    { field: "items[].sku", type: "Many-to-One", to: "inventory.sku", desc: "Links each ordered item to its inventory stock profile." }
  ],
  shipments: [
    { field: "orderId", type: "One-to-One", to: "orders.orderId", desc: "Links the shipment details to the specific order being delivered." }
  ],
  users: [
    { field: "userId", type: "One-to-Many", to: "orders.userId", desc: "Bridges customer profiles to all orders they have placed." }
  ],
  inventory: [
    { field: "sku", type: "One-to-Many", to: "orders.items.sku", desc: "Maps product sku to line items ordered across the system." }
  ],
  elite: [
    { field: "userId", type: "Many-to-One", to: "users.userId", desc: "Links elite transaction to customer profile." }
  ]
};

// ═══════════════════════════════════════════════════════════════════
// GLOBAL STATE
// ═══════════════════════════════════════════════════════════════════
const S = {
  view: 'intro',
  sidePanel: 'explorer',
  sidebarOpen: false,
  inspectorOpen: true,
  activeCollection: 'users',
  collections: [],
  snippets: {},
  conTab: 'output',
  resultView: 'tree',
  lastData: null,
  lastRaw: '',
  files: [], // { name, path, content, type: 'file'/'folder' }
  activeFile: null, // path of currently open file
  activeFolder: null, // selected in the Explorer ('' is the root); null: the open file is the selected item
  tabs: [], // paths of open files
  history: [], // query runs
  dbRootOpen: true,
  filesOpen: true,
  outlineOpen: false,
  timelineOpen: false,
  settings: {},
};

let editor;

;
/* js/core/api.js */
// ═══════════════════════════════════════════════════════════════════
// API CORE
// ═══════════════════════════════════════════════════════════════════
// Idempotency: every write to /api/ carries an Idempotency-Key. The same key
// is reused when the browser retries after a network failure or while the
// server says the first copy is still running (409), so the action happens
// once. Double-clicks send the same body within a few seconds; those share a
// key too (derived from method, URL, body and a 5-second window), except for
// code runs, where every click is a fresh run.
(() => {
  if (window.__codeleafIdempotentFetch) return;
  window.__codeleafIdempotentFetch = true;
  const nativeFetch = window.fetch.bind(window);
  const WRITE = /^(POST|PUT|PATCH|DELETE)$/i;
  const FRESH_EACH_CLICK = /\/(run|custom-verify|generate_test_cases)$|\/api\/(sandbox\/run|query|sql\/run)$|\/media\/chunk$|\/api\/admin\//;
  const uuid = () => (window.crypto && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  async function contentKey(method, url, body) {
    try {
      const bucket = Math.floor(Date.now() / 5000);
      const data = new TextEncoder().encode(`${method}|${url}|${body}|${bucket}`);
      const hash = await crypto.subtle.digest('SHA-256', data);
      return Array.from(new Uint8Array(hash)).slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
    } catch (_) { return uuid(); }
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  window.fetch = async function (input, init = {}) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    const method = String(init.method || (input && input.method) || 'GET').toUpperCase();
    const sameOrigin = url.startsWith('/') || url.startsWith(location.origin);
    if (!WRITE.test(method) || !sameOrigin || !/\/api\//.test(url)) return nativeFetch(input, init);
    const headers = new Headers(init.headers || (input && input.headers) || {});
    if (!headers.has('Idempotency-Key') && !headers.has('X-Idempotency-Key')) {
      const path = url.replace(location.origin, '').split('?')[0];
      const key = FRESH_EACH_CLICK.test(path) || typeof init.body !== 'string' ? uuid() : await contentKey(method, url, init.body);
      headers.set('Idempotency-Key', key);
    }
    const options = { ...init, headers };
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await nativeFetch(input, options);
        if (res.status === 409 && attempt < 5 && res.headers.get('Content-Type') && res.headers.get('Content-Type').includes('json')) {
          const peek = await res.clone().json().catch(() => ({}));
          if (peek && peek.code === 'IDEMPOTENCY_IN_PROGRESS') { await sleep(800 * (attempt + 1)); continue; }
        }
        return res;
      } catch (err) {
        // Network failure: the server may or may not have done it; retrying
        // with the same key is safe either way.
        if ((err && err.name === 'AbortError') || attempt >= 2 || typeof init.body !== 'string') throw err;
        await sleep(600 * (attempt + 1));
      }
    }
  };
})();

// Small notifications above the console (bottom right where there is none), so
// they never cover Run, the tabs or the output. Shared by the two kinds of
// waiting below. `card` returns one card's element and how to close it.
const WaitDock = (() => {
  const GAP = 8, STATUS_BAR = 30;
  let dock = null;
  const consoles = ['student-console-panel', 'console'];
  const actions = ['student-submit-mcq-btn', 'btn-student-submit-exam'];   // buttons in the corner of the exam page
  function place() {
    if (!dock || !dock.childElementCount) return;
    const open = consoles.map((id) => document.getElementById(id)).find((el) => el && el.offsetParent && el.offsetHeight > 40);
    const box = open && open.getBoundingClientRect();
    // A console that fills the screen leaves no room above it: use its lower corner then.
    const above = box && box.top > dock.offsetHeight + 110;
    const button = actions.map((id) => document.getElementById(id)).find((el) => el && el.offsetParent);
    const floor = button ? window.innerHeight - button.getBoundingClientRect().top + GAP : STATUS_BAR;
    dock.style.bottom = `${above ? window.innerHeight - box.top + GAP : Math.max(STATUS_BAR, floor)}px`;
    dock.style.right = `${box ? Math.max(GAP, window.innerWidth - box.right + GAP) : GAP + 4}px`;
  }
  function card() {
    if (!dock) {
      dock = document.createElement('div');
      dock.className = 'rl-dock';
      document.body.appendChild(dock);
      window.addEventListener('resize', place);
    }
    const el = document.createElement('section');
    el.className = 'rl-card';
    dock.appendChild(el);
    return { el, close() { el.remove(); } };
  }
  return { card, place };
})();

// Rate limits: the server answers {code:'RATE_LIMITED', retryAfter, level,
// tightened, limit:{rule, burst, every}}. The limits follow how busy the
// platform is, so the card says which limit was reached, why, and counts down.
// It can press the same button again when the time is up. The buttons the limit
// applies to show the remaining seconds; other actions stay available.
const RateLimitNotice = (() => {
  const RUN_BUTTON = '.tbtn-run:not(#student-run-btn):not(#student-submit-query-btn)';
  const isQueryFile = () => typeof getWorkspaceLanguage === 'function' && /^(sql|mongodb)$/.test(getWorkspaceLanguage());
  // `again` names the action in "Run again in 8 s"; `once` marks what must not be repeated on its own.
  const ACTIONS = {
    'execution.run': { again: 'Run', noun: 'runs', buttons: RUN_BUTTON, applies: () => !isQueryFile() },
    'playground.query': { again: 'Run', noun: 'queries', buttons: `${RUN_BUTTON}, .sql-notebook-icon[aria-label="Run cell"]`, applies: isQueryFile },
    'exam.run': { again: 'Run', noun: 'runs', buttons: '#student-run-btn' },
    'exam.query': { again: 'Run', noun: 'queries', buttons: '#student-run-btn' },
    'exam.submit': { again: 'Submit', noun: 'submissions', buttons: '#student-submit-query-btn, #student-submit-mcq-btn', once: true },
  };
  const OTHER = { again: 'Try', noun: 'requests', buttons: '', once: true };
  const LEVELS = { busy: 'busy', very_busy: 'very busy' };
  const SPARE_MS = 250;      // the server's clock decides; arrive just after it

  const waits = new Map();   // rule -> { action, data, until, card, dismissed, armed, place, repeat }
  let timer = null;
  let pressed = null;        // how to press the last run button again

  // The file or question on screen: an automatic run must not start for another one.
  const place = () => {
    const question = document.getElementById('student-q-text');
    return `${typeof S !== 'undefined' && S ? S.activeFile || '' : ''}\n${question && question.offsetParent ? question.textContent : ''}`;
  };
  const visible = (el) => Boolean(el && el.isConnected && el.offsetParent);
  const cellButton = (cell) => {
    const index = cell.dataset.cellIndex;
    return () => document.querySelector(`.sql-notebook-cell[data-cell-index="${index}"] [aria-label="Run cell"]`);
  };

  function repeatFor(action) {
    if (action.once) return null;
    const cell = document.activeElement && document.activeElement.closest('.sql-notebook-cell');   // Ctrl+Enter in a cell
    const find = (pressed && Date.now() - pressed.at < 60000 && pressed.find)
      || (cell && cellButton(cell))
      || (() => [...document.querySelectorAll(action.buttons)].find(visible));
    return find !== pressed?.none && visible(find()) ? find : null;
  }

  function reason(data, action) {
    const every = Number(data.limit && data.limit.every), burst = Number(data.limit && data.limit.burst);
    const pace = every >= 1 ? `one every ${Math.round(every)} seconds` : '';
    if (!pace) return `Too many ${action.noun} in a short time.`;
    if (data.tightened) return `CodeLeaf is ${LEVELS[data.level] || 'busy'} right now, so ${action.noun} are limited to ${pace}.`;
    return `You can make ${burst} ${action.noun} in a row, then ${pace}.`;
  }

  const secondsLeft = (wait) => Math.max(0, Math.ceil((wait.until - Date.now()) / 1000));

  function show(data) {
    const rule = (data && data.limit && data.limit.rule) || '';
    const action = ACTIONS[rule] || OTHER;
    const before = waits.get(rule);
    if (before && before.card) before.card.close();
    const wait = { action, data, until: Date.now() + Math.max(1, Number(data && data.retryAfter) || 1) * 1000, armed: false,
      card: null, dismissed: false, place: place(), repeat: repeatFor(action) };
    waits.set(rule, wait);
    if (!timer) timer = setInterval(tick, 250);
    tick();
  }

  // Dismissed cards stay away, and a limit says nothing where it does not apply (another kind of file).
  const wanted = ({ dismissed, action }) => !dismissed && (!action.applies || action.applies());

  function open(wait) {
    const card = wait.card = WaitDock.card();
    card.el.setAttribute('role', 'status');
    card.el.innerHTML = `
      <div class="rl-head">
        <svg class="rl-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M8 4.8V8l2.2 1.6"/></svg>
        <b class="rl-title"><span class="rl-again"></span> <span class="rl-left" aria-hidden="true"></span><span class="rl-spoken"></span></b>
        <button type="button" class="ide-btn ide-btn-icon rl-close" aria-label="Dismiss" title="Dismiss"><svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" aria-hidden="true"><path d="m4.5 4.5 7 7m0-7-7 7"/></svg></button>
      </div>
      <p class="rl-why"></p>
      <div class="rl-actions" hidden><button type="button" class="ide-btn rl-auto"></button></div>`;
    card.el.querySelector('.rl-why').textContent = reason(wait.data, wait.action);
    card.el.querySelector('.rl-spoken').textContent = `${secondsLeft(wait)} second${secondsLeft(wait) === 1 ? '' : 's'}`;
    card.el.querySelector('.rl-close').addEventListener('click', () => { wait.armed = false; wait.dismissed = true; close(wait); });
    card.el.querySelector('.rl-auto').addEventListener('click', () => { wait.armed = !wait.armed; paint(wait); });
  }

  function close(wait) {
    if (wait.card) wait.card.close();
    wait.card = null;
  }

  function paint(wait) {
    if (!wanted(wait)) { close(wait); return; }
    if (!wait.card) open(wait);
    const el = wait.card.el;
    const set = (selector, text) => { const node = el.querySelector(selector); if (node.textContent !== text) node.textContent = text; };
    const { again } = wait.action;
    set('.rl-again', wait.armed ? `${again}s by itself in` : `${again} again in`);
    set('.rl-left', `${secondsLeft(wait)} s`);
    set('.rl-auto', wait.armed ? 'Cancel' : 'Run when ready');
    el.querySelector('.rl-actions').hidden = !wait.repeat || wait.place !== place();
    WaitDock.place();
  }

  function mark() {
    const marked = new Set();
    waits.forEach((wait) => {
      const { buttons, applies } = wait.action;
      if (!buttons || (applies && !applies())) return;
      document.querySelectorAll(buttons).forEach((button) => {
        if (button.classList.contains('running')) return;    // it is a Stop button now
        marked.add(button);
        button.classList.add('rl-waiting');
        button.setAttribute('aria-disabled', 'true');
        button.dataset.rlLeft = `${secondsLeft(wait)} s`;
      });
    });
    document.querySelectorAll('.rl-waiting').forEach((button) => {
      if (marked.has(button)) return;
      button.classList.remove('rl-waiting');
      button.removeAttribute('aria-disabled');
      delete button.dataset.rlLeft;
    });
  }

  function tick() {
    const due = [];
    waits.forEach((wait, rule) => {
      if (wait.armed && wait.place !== place()) wait.armed = false;
      if (Date.now() >= wait.until + (wait.armed ? SPARE_MS : 0)) { waits.delete(rule); close(wait); due.push(wait); } else paint(wait);
    });
    mark();
    if (!waits.size) { clearInterval(timer); timer = null; }
    due.filter((wait) => wait.armed).forEach((wait) => {
      const button = wait.repeat();
      if (visible(button) && !button.disabled && !button.classList.contains('running')) button.click();
    });
  }

  document.addEventListener('visibilitychange', () => { if (!document.hidden && waits.size) tick(); });   // timers sleep in hidden tabs
  document.addEventListener('click', (event) => {
    const button = event.target.closest && event.target.closest('button');
    if (!button) return;
    if (button.classList.contains('rl-waiting')) {       // too early: say why instead of asking the server again
      event.preventDefault();
      event.stopImmediatePropagation();
      waits.forEach((wait) => { if (wait.action.buttons && button.matches(wait.action.buttons)) wait.dismissed = false; });
      tick();
      return;
    }
    const cell = button.matches('[aria-label="Run cell"]') && button.closest('.sql-notebook-cell');
    const none = () => null;
    if (cell) pressed = { at: Date.now(), find: cellButton(cell) };
    else if (button.matches('.sql-notebook-action')) pressed = { at: Date.now(), find: none, none };   // "Run all" stops midway
    else if (button.matches(`${RUN_BUTTON}, #student-run-btn`)) pressed = { at: Date.now(), find: () => button };
  }, true);

  const hide = () => { waits.forEach(close); waits.clear(); mark(); clearInterval(timer); timer = null; };
  const check = (data) => { if (data && data.code === 'RATE_LIMITED') show(data); return data; };
  return { show, hide, check };
})();
window.RateLimitNotice = RateLimitNotice;

// Every program run, query and graded submission is a job in the server's
// execution queue. When all slots are busy the server answers {status:'queued',
// jobId, position, estimatedWaitSeconds}; this follows the job (each check also
// lets the server run waiting jobs) until it has a result. The place in the queue
// goes to `onProgress`; callers without a progress line get a card.
const JOB_DELAYS = [700, 1000, 1500, 2200, 3200, 4500, 6000, 8000];

function queuePlace(res) {
  if (res.job === 'running') return { running: true, text: 'Running on the server' };
  const ahead = Number(res.position) || 0, wait = Number(res.estimatedWaitSeconds) || 0;
  return { ahead, wait, text: `Queued: ${ahead ? `${ahead} job${ahead === 1 ? '' : 's'} ahead of yours` : 'first in line'}`, detail: wait ? `about ${wait} s` : '' };
}

// The card for a queued job: its place, and the estimate counting down between checks.
function queueCard() {
  let card = null, timer = null, startsAt = 0, place = {};
  function paint() {
    const left = Math.ceil((startsAt - Date.now()) / 1000);
    const next = place.ahead ? `${place.ahead} job${place.ahead === 1 ? '' : 's'} ahead of yours.` : 'First in line.';
    const when = !place.wait ? '' : left > 0 ? ` Starts in about ${left} s.` : ' Starting shortly.';
    card.el.querySelector('.rl-title').textContent = place.running ? 'Running on the server' : 'Waiting in the queue';
    card.el.querySelector('.rl-why').textContent = place.running ? 'The result appears here as soon as it is ready.' : next + when;
    WaitDock.place();
  }
  return {
    update(res) {
      place = queuePlace(res);
      startsAt = Date.now() + (place.wait || 0) * 1000;
      if (!card) {
        card = WaitDock.card();
        card.el.setAttribute('role', 'status');
        card.el.innerHTML = '<div class="rl-head"><span class="rl-spin" aria-hidden="true"></span><b class="rl-title"></b></div><p class="rl-why"></p>';
        timer = setInterval(paint, 1000);
      }
      paint();
    },
    close() { clearInterval(timer); if (card) card.close(); card = null; },
  };
}

async function followJob(data, options = {}) {
  const card = options.onProgress ? null : queueCard();
  try {
    return await waitForJob(data, options, card);
  } finally {
    if (card) card.close();
  }
}

async function waitForJob(data, options, card) {
  let res = data, shown = '';
  const started = Date.now();
  const limit = options.timeoutMs || 15 * 60 * 1000;
  const pause = (ms) => new Promise((resolve, reject) => {
    const stop = () => { clearTimeout(t); reject(new DOMException('Aborted', 'AbortError')); };
    const t = setTimeout(() => { if (options.signal) options.signal.removeEventListener('abort', stop); resolve(); }, ms);
    if (options.signal) options.signal.addEventListener('abort', stop, { once: true });
  });
  for (let attempt = 0; res && res.status === 'queued' && res.jobId && Date.now() - started < limit; attempt++) {
    const place = queuePlace(res);
    if (card) card.update(res);
    else if (place.text + place.detail !== shown) {
      shown = place.text + place.detail;
      options.onProgress({ type: 'progress', stage: place.running ? 'run' : 'queue', percent: place.running ? 50 : 8, label: place.text,
        detail: place.detail, waitSeconds: place.wait });
    }
    // A free slot goes to whoever asks first, so the first in line asks often.
    const slowest = place.running || place.ahead ? JOB_DELAYS.length - 1 : 1;
    const step = JOB_DELAYS[Math.min(attempt, slowest)];
    await pause(place.wait ? Math.min(step, Math.max(JOB_DELAYS[0], place.wait * 1000)) : step);   // be there when it starts
    let next = null, httpStatus = 200;
    try {
      const r = await fetch(`/api/jobs/${encodeURIComponent(res.jobId)}`, { signal: options.signal, headers: { Accept: 'application/json' } });
      httpStatus = r.status;
      next = await r.json();
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      continue;                                   // network blip: keep waiting
    }
    if (httpStatus === 503) continue;
    if (httpStatus === 429 && next && next.code === 'RATE_LIMITED') {   // the check was too early, not the job
      await pause(Math.max(1, Number(next.retryAfter) || 1) * 1000);
      continue;
    }
    if (next && next.status) { res = next; res.__httpStatus = httpStatus; }
  }
  if (res && res.status === 'queued') {
    return { status: 'error', error: 'The server is very busy and your job is still waiting. It will still run; please try again in a minute.', jobId: res.jobId };
  }
  if (res && res.status === 'superseded') {
    return { status: 'error', error: 'A newer submission replaced this one.', superseded: true };
  }
  return res;
}
window.followJob = followJob;

async function fetchAPI(url, opts = {}) {
  const r = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...opts
  });
  const body = await r.text();
  let parsed;
  try {
    parsed = JSON.parse(body);
  } catch (_) {
    const requestId = r.headers.get('X-Correlation-ID');
    const detail = r.ok
      ? `The server returned an invalid response (HTTP ${r.status}).`
      : `The server returned a non-JSON error response (HTTP ${r.status}).`;
    throw new Error(`${detail}${requestId ? ` Request ID: ${requestId}.` : ''} Check the API deployment logs.`);
  }
  RateLimitNotice.check(parsed);
  if (parsed && parsed.status === 'queued' && parsed.jobId) return followJob(parsed, { signal: opts.signal, onProgress: opts.onProgress });
  return parsed;
}

function getClientId() {
  let cid = localStorage.getItem('mongosandbox_client_id');
  if (!cid) {
    cid = 'c_' + Math.random().toString(36).substring(2, 15) + '_' + Date.now();
    localStorage.setItem('mongosandbox_client_id', cid);
  }
  return cid;
}

async function recordLaunch() {
  try {
    const d = await fetchAPI('/api/analytics/launch', {
      method: 'POST',
      body: JSON.stringify({ client_id: getClientId() })
    });
    document.getElementById('stat-active').textContent = d.active_users ?? '—';
    document.getElementById('stat-visited').textContent = d.total_visits ?? '—';
  } catch(e) {}

  startHeartbeatPolling();
  initParticles();
}

// Often enough to count who is here (the server forgets a visitor after 10 minutes), rare enough to cost nothing.
const HEARTBEAT_MS = 4 * 60 * 1000;
let heartbeatTimer = null, lastHeartbeat = 0;
function startHeartbeatPolling() {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  lastHeartbeat = Date.now();   // the launch counted this visitor
  heartbeatTimer = setInterval(sendHeartbeat, HEARTBEAT_MS);

  if (!window.hasHeartbeatListener) {
    window.hasHeartbeatListener = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && Date.now() - lastHeartbeat >= HEARTBEAT_MS) {
        sendHeartbeat();
      }
    });
  }
}

async function sendHeartbeat() {
  if (document.visibilityState !== 'visible') {
    return;
  }
  lastHeartbeat = Date.now();
  const intro = document.getElementById('intro-panel');
  const cid = getClientId();
  if (intro && intro.classList.contains('active')) {
    try {
      const d = await fetchAPI(`/api/analytics?client_id=${cid}`);
      document.getElementById('stat-active').textContent = d.active_users ?? '—';
      document.getElementById('stat-visited').textContent = d.total_visits ?? '—';
    } catch(e) {}
  } else {
    try {
      await fetch('/api/analytics/heartbeat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id: cid })
      });
    } catch (error) {
      console.error('Failed to load the database collections:', error);
    }
  }
}

function initParticles() {
  const canvas = document.getElementById('particle-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  
  let width = canvas.offsetWidth;
  let height = canvas.offsetHeight;
  canvas.width = width;
  canvas.height = height;

  window.addEventListener('resize', () => {
    if (!canvas) return;
    width = canvas.offsetWidth;
    height = canvas.offsetHeight;
    canvas.width = width;
    canvas.height = height;
  });

  const particles = [];
  const particleCount = Math.min(60, Math.floor((width * height) / 15000));
  const connectionDistance = 110;
  const mouse = { x: null, y: null, radius: 150 };

  const intro = document.getElementById('intro-panel');
  if (intro) {
    intro.addEventListener('mousemove', (e) => {
      const rect = intro.getBoundingClientRect();
      mouse.x = e.clientX - rect.left;
      mouse.y = e.clientY - rect.top;
    });
    intro.addEventListener('mouseleave', () => {
      mouse.x = null;
      mouse.y = null;
    });
  }

  class Particle {
    constructor() {
      this.x = Math.random() * width;
      this.y = Math.random() * height;
      this.vx = (Math.random() - 0.5) * 0.5;
      this.vy = (Math.random() - 0.5) * 0.5;
      this.radius = Math.random() * 2 + 1;
    }

    update() {
      this.x += this.vx;
      this.y += this.vy;

      if (this.x < 0 || this.x > width) this.vx *= -1;
      if (this.y < 0 || this.y > height) this.vy *= -1;

      if (mouse.x !== null && mouse.y !== null) {
        const dx = this.x - mouse.x;
        const dy = this.y - mouse.y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < mouse.radius) {
          const force = (mouse.radius - dist) / mouse.radius;
          const angle = Math.atan2(dy, dx);
          this.x += Math.cos(angle) * force * 2;
          this.y += Math.sin(angle) * force * 2;
        }
      }
    }

    draw() {
      ctx.beginPath();
      ctx.arc(this.x, this.y, this.radius, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.4)';
      ctx.fill();
    }
  }

  for (let i = 0; i < particleCount; i++) {
    particles.push(new Particle());
  }

  function animate() {
    if (intro && !intro.classList.contains('active')) {
      requestAnimationFrame(animate);
      return;
    }

    ctx.clearRect(0, 0, width, height);

    for (let i = 0; i < particles.length; i++) {
      particles[i].update();
      particles[i].draw();
    }

    for (let i = 0; i < particles.length; i++) {
      for (let j = i + 1; j < particles.length; j++) {
        const dx = particles[i].x - particles[j].x;
        const dy = particles[i].y - particles[j].y;
        const dist = Math.sqrt(dx * dx + dy * dy);

        if (dist < connectionDistance) {
          const alpha = (1 - dist / connectionDistance) * 0.4;
          ctx.beginPath();
          ctx.moveTo(particles[i].x, particles[i].y);
          ctx.lineTo(particles[j].x, particles[j].y);
          ctx.strokeStyle = `rgba(255, 255, 255, ${alpha})`;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }
    }

    requestAnimationFrame(animate);
  }

  animate();
}

// The dataset list and the snippets belong to the workspace, so the home page does not ask for them.
let explorerRequested = false;
async function loadExplorerData() {
  if (explorerRequested) return;
  explorerRequested = true;
  await Promise.all([loadCollections(), loadSnippets()]);
  if (!S.collections.length || !Object.keys(S.snippets || {}).length) explorerRequested = false;   // ask again next time
}

async function loadCollections() {
  try {
    const d = await fetchAPI('/api/collections');
    const defaultColls = d.collections || [];
    
    // Load custom collections from local storage
    const customCollsMap = JSON.parse(localStorage.getItem(accountStorageKey('mongosandbox_custom_collections')) || '{}');
    const customColls = Object.entries(customCollsMap).map(([name, docs]) => ({
      name: name,
      count: Array.isArray(docs) ? docs.length : 0,
      isCustom: true
    }));
    
    S.collections = [...defaultColls, ...customColls];
    renderDbTree();
    if (S.collections.length && !S.activeCollection) {
      setActiveCollection(S.collections[0].name);
    }
  } catch(e) {}
}

async function loadSnippets() {
  try {
    const d = await fetchAPI('/api/snippets');
    S.snippets = d.snippets || {};
    renderSnippetTree();
  } catch(e) {}
}

;
/* js/ui/platform_notice.js */
// ═══════════════════════════════════════════════════════════════════
// PLATFORM NOTICE
// ═══════════════════════════════════════════════════════════════════
// A slim bar at the top of the window with what an administrator wants everyone to know: maintenance,
// an announcement and paused features. The text comes from GET /api/platform/status, a small answer
// cached at the edge, read on load, when the tab is shown again and every few minutes while it is.
// PlatformNotice.refresh() reads it at once.
window.PlatformNotice = (() => {
  const STATUS_URL = '/api/platform/status';
  const EVERY_MS = 5 * 60 * 1000;
  const ON_RETURN_MS = 60 * 1000;      // a tab shown again sooner than this keeps what it has
  const DISMISSED_KEY = 'codeleaf_notice_dismissed';
  const LONGEST_TIMER = 6 * 60 * 60 * 1000;
  const ICONS = {
    info: '<circle cx="8" cy="8" r="6.25"/><path d="M8 7.25v3.5M8 5.1v.1"/>',
    warning: '<path d="M8 2.2 14.3 13.2H1.7L8 2.2z"/><path d="M8 6.6v3M8 11.3v.1"/>',
    critical: '<circle cx="8" cy="8" r="6.25"/><path d="M8 4.9v3.7M8 10.9v.1"/>',
  };

  let status = null, readAt = 0, reading = null, edgeTimer = 0, bar = null, sizes = null;

  // What was closed. An announcement stays closed on this browser; the others for this visit, because
  // the same maintenance message may come back another day.
  const store = (kind) => (kind === 'announcement' ? window.localStorage : window.sessionStorage);
  function closed(notice) {
    try { return store(notice.kind).getItem(`${DISMISSED_KEY}.${notice.kind}`) === notice.key; } catch (_) { return false; }
  }
  function close(notice) {
    try { store(notice.kind).setItem(`${DISMISSED_KEY}.${notice.kind}`, notice.key); } catch (_) { notice.gone = true; }
  }

  function announcementNow(announcement) {
    if (!announcement || !announcement.text) return null;
    const now = Date.now(), starts = Date.parse(announcement.startsAt), ends = Date.parse(announcement.endsAt);
    const next = [starts, ends].filter((at) => at > now).sort((a, b) => a - b)[0];
    clearTimeout(edgeTimer);
    if (next) edgeTimer = setTimeout(render, Math.min(next - now + 500, LONGEST_TIMER));
    return starts > now || ends <= now ? null : announcement;
  }

  function notices() {
    if (!status) return [];
    const found = [];
    const { maintenance, disabledFeatures } = status;
    if (maintenance && maintenance.enabled) {
      // Whoever is inside a running exam or call must not take the message for them and leave.
      const goesOn = maintenance.includeRunning === false, message = maintenance.message || 'CodeLeaf is being updated. Try again soon.';
      found.push({
        kind: 'maintenance', key: `${goesOn ? 'on' : 'all'}:${message}`, level: goesOn ? 'warning' : 'critical', title: 'Maintenance',
        text: goesOn ? `If you are in an exam or a call, go on as normal. Everyone else: ${message}` : message,
      });
    }
    const announcement = announcementNow(status.announcement);
    if (announcement) {
      const level = ICONS[announcement.level] ? announcement.level : 'info';
      found.push({ kind: 'announcement', key: String(announcement.id || announcement.text), level, title: '', text: announcement.text });
    }
    if (!(maintenance && maintenance.enabled) && Array.isArray(disabledFeatures) && disabledFeatures.length) {
      const one = disabledFeatures.length === 1 ? disabledFeatures[0] : null;
      found.push({
        kind: 'paused', key: disabledFeatures.map((f) => `${f.feature}:${f.message}`).join('|'), level: 'warning',
        title: 'Paused',
        text: one ? `${one.label}. ${one.message || ''}`.trim() : disabledFeatures.map((f) => f.label).join(', '),
        details: one ? '' : disabledFeatures.map((f) => `${f.label}: ${f.message}`).join('\n'),
      });
    }
    return found.filter((notice) => !closed(notice));
  }

  function row(notice) {
    const line = document.createElement('div');
    line.className = `pn-row is-${notice.level}`;
    line.innerHTML = `<svg class="pn-kind" viewBox="0 0 16 16" aria-hidden="true">${ICONS[notice.level]}</svg>`
      + '<p class="pn-text"></p>'
      + '<button type="button" class="pn-close"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg></button>';
    const text = line.querySelector('.pn-text');
    if (notice.title) {
      const title = document.createElement('strong');
      title.textContent = notice.title;
      text.append(title, ' ');
    }
    text.append(notice.text);
    if (notice.details) text.title = notice.details;
    const button = line.querySelector('.pn-close');
    button.title = 'Dismiss';
    button.setAttribute('aria-label', `Dismiss: ${notice.title || 'announcement'}`);
    button.addEventListener('click', () => { close(notice); render(notice); });
    return line;
  }

  function measure() {
    const height = bar && bar.isConnected ? bar.offsetHeight : 0;
    document.documentElement.classList.toggle('pn-open', height > 0);
    document.documentElement.style.setProperty('--pn-height', `${height}px`);
  }

  function render(justClosed) {
    const shown = notices().filter((n) => !(justClosed && justClosed.gone && n.key === justClosed.key));
    const signature = JSON.stringify(shown);
    if (bar ? bar.dataset.shown === signature : !shown.length) return;   // an unchanged bar is not announced again
    const hadFocus = bar && bar.contains(document.activeElement);
    if (!bar) {
      bar = document.createElement('section');
      bar.className = 'pn-bar';
      bar.setAttribute('aria-label', 'Platform notices');
      bar.setAttribute('aria-live', 'polite');
      if (window.ResizeObserver) { sizes = new ResizeObserver(measure); sizes.observe(bar); }
      document.body.prepend(bar);
    }
    bar.dataset.shown = signature;
    bar.replaceChildren(...shown.map(row));
    measure();
    if (hadFocus) { const next = bar.querySelector('.pn-close'); if (next) next.focus(); }
    // Editors size themselves on a window resize only.
    window.dispatchEvent(new Event('resize'));
  }

  function refresh() {
    if (reading) return reading;
    readAt = Date.now();
    // no-cache: the edge answers, never this browser's own older copy.
    reading = fetch(STATUS_URL, { headers: { Accept: 'application/json' }, cache: 'no-cache' })
      .then((response) => (response.ok ? response.json() : null))
      .then((body) => { if (body && body.status) { status = body; render(); } })
      .catch(() => {})   // the bar is a courtesy: without an answer the last one stays
      .finally(() => { reading = null; });
    return reading;
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Date.now() - readAt > ON_RETURN_MS) refresh();
  });
  setInterval(() => { if (!document.hidden) refresh(); }, EVERY_MS);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', refresh);
  else refresh();

  return { refresh };
})();

;
/* js/ui/exec_progress.js */
// Live execution progress for every run: programs, SQL, MongoDB and exam work.
//
// The server streams real stages (NDJSON) as each step starts: validate,
// prepare, compile, link, load, run, finish. `stream` reads them, `create`
// shows them as one line in a console header, and `begin` ties both to a log
// so every run looks and reads the same.
const ExecProgress = (() => {
  // One word per stage, shown when the line is too narrow for the full label.
  const STAGE_WORDS = {
    queued: 'Received', queue: 'Queued', connect: 'Connecting', start: 'Starting', validate: 'Checking', prepare: 'Preparing',
    compile: 'Compiling', link: 'Linking', load: 'Loading', run: 'Running', remote: 'Running', save: 'Saving',
    format: 'Finishing', grade: 'Grading', done: 'Finished', error: 'Failed', stopped: 'Stopped', limited: 'Not run'
  };
  const ICONS = {
    running: '<path d="M8 2.2a5.8 5.8 0 1 1-5.8 5.8"/>',
    done: '<path d="m3.5 8.5 3 3 6-7"/>',
    error: '<path d="m4.5 4.5 7 7m0-7-7 7"/>',
    stopped: '<path d="M4.5 4.5h7v7h-7z"/>',
    limited: '<circle cx="8" cy="8" r="5.8"/><path d="M8 4.8V8l2.2 1.6"/>'
  };
  const ENGINES = {
    'codeleaf-vercel': 'CodeLeaf built-in runtime', quickjs: 'CodeLeaf JavaScript sandbox',
    javascript: 'CodeLeaf JavaScript sandbox', sql: 'CodeLeaf SQL sandbox', mongodb: 'CodeLeaf MongoDB sandbox'
  };
  // A run shorter than this never shows the running line, only how it ended.
  const SHOW_AFTER_MS = 120;
  const SERVER_START_MS = 1500;

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function formatElapsed(ms) {
    if (ms < 1000) return `${Math.round(ms)} ms`;
    return ms < 60000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`;
  }

  // The progress line in `host` (replacing its contents). It shows only what
  // was reported: the current stage and its percentage never move on their
  // own, while the timer shows that a long stage (a cold compile) is alive.
  // A stage reported with `waitSeconds` (the queue) counts that time down.
  function create(host) {
    if (!host) return null;
    const started = performance.now();
    const line = { state: 'running', percent: 0, stage: 'connect', label: 'Connecting', detail: '' };
    let waitUntil = 0;     // when the wait for a turn should be over; 0 when there is none
    let root = null;
    let clock = null;

    function mount() {
      clearTimeout(delay);
      host.innerHTML = `
        <div class="run-line" role="progressbar" aria-label="Execution progress" aria-valuemin="0" aria-valuemax="100">
          <div class="run-line-row">
            <svg class="run-line-icon" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"></svg>
            <span class="run-line-label"></span>
            <span class="run-line-word"></span>
            <span class="run-line-detail"></span>
            <span class="run-line-pct"></span>
            <span class="run-line-time"></span>
          </div>
          <span class="run-line-track"><span class="run-line-fill"></span></span>
        </div>`;
      root = host.querySelector('.run-line');
      paint();
      if (line.state === 'running') clock = setInterval(tick, 100);
    }
    const delay = setTimeout(mount, SHOW_AFTER_MS);
    const part = name => root.querySelector(`.run-line-${name}`);
    const setText = (name, text) => { const node = part(name); if (node.textContent !== text) node.textContent = text; };

    // A new estimate only brings the end nearer, unless the last one has run out: the time never jumps up midway.
    function setWait(seconds) {
      const now = performance.now(), until = now + seconds * 1000;
      if (!(seconds > 0)) waitUntil = 0;
      else if (waitUntil <= now || until < waitUntil) waitUntil = until;
    }

    function labelText() {
      if (!waitUntil || line.state !== 'running') return line.label;
      const left = Math.ceil((waitUntil - performance.now()) / 1000);
      return `${line.label}, ${left > 0 ? `about ${left} s` : 'starting shortly'}`;
    }

    function tick() {
      if (!root.isConnected) { clearInterval(clock); return; }
      setText('label', labelText());
      part('time').textContent = formatElapsed(Math.floor((performance.now() - started) / 100) * 100);
    }

    function paint() {
      if (!root || !root.isConnected) return;
      const running = line.state === 'running';
      root.className = `run-line is-${line.state}`;
      part('icon').innerHTML = ICONS[line.state];
      setText('label', labelText());
      part('word').textContent = (running ? STAGE_WORDS[line.stage] : line.label.length > 14 && STAGE_WORDS[line.state]) || line.label;
      part('detail').textContent = line.detail;
      part('pct').textContent = running ? `${line.percent}%` : '';
      part('fill').style.transform = `scaleX(${line.percent / 100})`;
      root.setAttribute('aria-valuenow', String(line.percent));
      root.setAttribute('aria-valuetext', line.label);
      root.title = line.detail ? `${line.label}\n${line.detail}` : line.label;
      if (running) tick();
    }

    return {
      update(event = {}) {
        if (line.state !== 'running') return;
        line.percent = Math.max(line.percent, Math.min(100, Math.floor(Number(event.percent) || 0)));
        if (event.stage) line.stage = String(event.stage).toLowerCase();
        if (event.label) {
          line.label = event.scope ? `${event.scope}: ${event.label}` : event.label;
          setWait(Number(event.waitSeconds) || 0);
          line.detail = waitUntil ? '' : event.detail || '';   // the detail is the estimate, which the label counts down
        }
        paint();
      },
      // `state` is done, error, stopped or limited (never started); the line stays as the run's status.
      finish(state = 'done', label = '', detail = '') {
        if (line.state !== 'running') return;
        const elapsed = performance.now() - started;
        clearInterval(clock);
        line.state = ICONS[state] ? state : 'error';
        line.label = label || STAGE_WORDS[line.state];
        line.detail = detail;
        if (state === 'done') line.percent = 100;
        if (root) root.setAttribute('role', 'status');
        if (!root) mount(); else paint();
        if (root.isConnected) part('time').textContent = formatElapsed(elapsed);
      },
      get percent() { return line.percent; },
      get elapsedMs() { return performance.now() - started; }
    };
  }

  // One run from start to end: the progress line in `host`, and every stage as
  // a line passed to `log`. `noun` is what is sent: a program, a query, an answer.
  function begin({ host = null, log = null, noun = 'program' } = {}) {
    const bar = create(host);
    const started = performance.now();
    const write = text => { if (log) log(`[codeleaf] ${text}`); };
    let ended = false;     // the server reported the last stage itself
    let closed = false;
    let failure = '';      // and how it named a failed run ("Compilation failed")
    const onProgress = event => {
      if (closed) return;
      failure = event.stage === 'error' ? event.label || '' : '';
      if (bar) bar.update(event);
      write(logLine(event));
      if (Number(event.percent) >= 100) ended = true;
    };
    write(`Sending the ${noun} to the CodeLeaf execution service…`);
    onProgress({ percent: 0, label: 'Connecting to the CodeLeaf execution service', stage: 'connect' });
    return {
      onProgress,
      get closed() { return closed; },
      get failure() { return failure; },
      stream: (url, body, options = {}) => stream(url, body, { ...options, onProgress }),
      // `label` and `detail` go on the line; `error` and `engine` close the log.
      finish(state = 'done', { label = '', detail = '', error = '', engine = '' } = {}) {
        if (closed) return;
        closed = true;
        if (bar) bar.finish(state, label, detail);
        if (state === 'stopped') write('Stopped by you');
        else if (error) write(`[error] ${error}`);
        else if (!ended) write(logLine({ percent: 100, label: noun === 'answer' ? 'Answer graded' : 'Execution finished', detail: formatElapsed(performance.now() - started) }));
        if (engine) write(`Executed by: ${engine}`);
      }
    };
  }

  // POST `body` to an execution route and consume its progress stream.
  // Resolves to { data, httpStatus }. Servers that answer with plain JSON
  // (older deployments) are handled transparently.
  async function stream(url, body, options = {}) {
    const first = await streamOnce(url, body, options);
    if (window.RateLimitNotice && first) window.RateLimitNotice.check(first.data);
    if (first && first.data && first.data.status === 'queued' && first.data.jobId && window.followJob) {
      const data = await window.followJob(first.data, options);
      const httpStatus = (data && data.__httpStatus) || first.httpStatus;
      if (data) delete data.__httpStatus;
      return { data, httpStatus };
    }
    return first;
  }

  async function streamOnce(url, body, options = {}) {
    // The server answers its first line at once, so a silent start means it is being started.
    const starting = setTimeout(() => {
      if (options.onProgress && navigator.onLine !== false) {
        options.onProgress({ type: 'progress', stage: 'start', percent: 0, label: 'The server is starting',
          detail: 'the first request after a quiet time takes a few seconds' });
      }
    }, SERVER_START_MS);
    try {
      return await readStream(url, body, options, () => clearTimeout(starting));
    } finally {
      clearTimeout(starting);
    }
  }

  async function readStream(url, body, options, onFirstByte) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson, application/json' },
      body: JSON.stringify(body || {}),
      signal: options.signal
    }).catch(error => {
      if (error && error.name === 'AbortError') throw error;
      throw new Error('Could not reach the server. Check your connection and run again.');
    });
    const type = response.headers.get('Content-Type') || '';
    const requestId = response.headers.get('X-Correlation-ID');
    const failure = detail => new Error(`${detail}${requestId ? ` Request ID: ${requestId}.` : ''}`);

    if (!type.includes('ndjson') || !response.body || !response.body.getReader) {
      const text = await response.text();
      onFirstByte();
      try {
        return { data: JSON.parse(text), httpStatus: response.status };
      } catch (_) {
        throw failure(response.ok
          ? `The server returned an invalid response (HTTP ${response.status}).`
          : `The server returned a non-JSON error response (HTTP ${response.status}).`);
      }
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let result = null;
    const handle = line => {
      const text = line.trim();
      if (!text) return;
      let message;
      try { message = JSON.parse(text); } catch (_) { return; }
      if (message.type === 'progress') {
        if (options.onProgress) options.onProgress(message);
      } else if (message.type === 'result') {
        result = { data: message.data || {}, httpStatus: message.httpStatus || 200 };
      }
    };
    for (;;) {
      const { value, done } = await reader.read();
      onFirstByte();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        handle(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
      }
    }
    handle(buffer + decoder.decode());
    if (!result) {
      throw failure('The execution stream ended before the server sent a result (the request may have timed out).');
    }
    return result;
  }

  function logLine(event) {
    const pct = String(Math.floor(Number(event.percent) || 0)).padStart(3, ' ');
    const scope = event.scope ? `${event.scope}: ` : '';
    return `[${pct}%] ${scope}${event.label || ''}${event.detail ? ` — ${event.detail}` : ''}`;
  }

  // Log lines as HTML, for every place a run's log is shown.
  function logHtml(lines) {
    return lines.map(line =>
      `<div class="run-log-line${/^\[codeleaf\] \[error\]/.test(line) ? ' is-error' : ''}">${escapeHtml(line)}</div>`).join('');
  }

  // What ran it, for the log's last line ('' when nothing did). `name` is an engine or a query language.
  const engineName = name => ENGINES[name] || '';

  return { engineName, create, begin, stream, logLine, logHtml, escapeHtml };
})();

;
/* js/features/auth.js */
/* CodeLeaf application authentication UI. */
const Auth = (() => {
  const state = { user: null, required: false, action: null, mode: 'signin', ready: false, pendingActions: [], pendingEmail: '' };
  const $ = id => document.getElementById(id);
  const OTHER_COLLEGE = '__other__';
  let collegeDirectory = [];

  function installCollegeField(prefix) {
    const input = $(`${prefix}-college`);
    if (!input || $(`${prefix}-college-select`)) return;
    const select = document.createElement('select');
    select.id = `${prefix}-college-select`;
    select.className = input.className;
    select.setAttribute('aria-label', 'College or university');
    const other = document.createElement('input');
    other.id = `${prefix}-college-other`;
    other.className = input.className;
    other.placeholder = 'Enter your college or university';
    other.hidden = true;
    input.type = 'hidden';
    input.required = false;
    input.hidden = true;
    input.parentNode.insertBefore(select, input);
    input.parentNode.insertBefore(other, input.nextSibling);
    select.addEventListener('change', () => {
      const custom = select.value === OTHER_COLLEGE;
      other.hidden = !custom;
      input.value = custom ? other.value.trim() : select.value;
      if (custom) other.focus();
    });
    other.addEventListener('input', () => { if (select.value === OTHER_COLLEGE) input.value = other.value.trim(); });
  }

  function refreshCollegeFields() {
    ['profile'].forEach(installCollegeField);
    ['profile'].forEach(prefix => {
      const select = $(`${prefix}-college-select`);
      if (!select) return;
      const current = select.value;
      select.replaceChildren(new Option('Select your college or university', ''));
      collegeDirectory.forEach(name => select.add(new Option(name, name)));
      select.add(new Option('Other college', OTHER_COLLEGE));
      if (current && [...select.options].some(option => option.value === current)) select.value = current;
    });
  }

  function setCollegeValue(prefix, value) {
    const input = $(`${prefix}-college`);
    const select = $(`${prefix}-college-select`);
    const other = $(`${prefix}-college-other`);
    if (!input || !select) { if (input) input.value = value || ''; return; }
    const known = collegeDirectory.includes(value);
    select.value = known ? value : (value ? OTHER_COLLEGE : '');
    other.hidden = !value || known;
    other.value = known ? '' : (value || '');
    input.value = value || '';
  }

  function getCollegeValue(prefix) {
    const input = $(`${prefix}-college`);
    const select = $(`${prefix}-college-select`);
    const other = $(`${prefix}-college-other`);
    if (select?.value === OTHER_COLLEGE) { input.value = other?.value.trim() || ''; }
    return input?.value.trim() || '';
  }

  function ensurePrivatePhoneNote() {
    const input = $('profile-phone');
    if (!input || input.parentNode.querySelector('.profile-private-note')) return;
    const note = document.createElement('small');
    note.className = 'profile-private-note';
    note.textContent = 'This is private to you.';
    input.parentNode.appendChild(note);
  }

  // 1,400 names, needed by the sign-up form and the profile only: read when one of them opens, once.
  let collegesRequested = false;
  async function loadCollegeDirectory() {
    if (collegesRequested) return;
    collegesRequested = true;
    try {
      const response = await fetch('/api/auth/colleges', { credentials: 'same-origin', cache: 'no-store' });
      const data = await response.json();
      collegeDirectory = Array.isArray(data.colleges) ? data.colleges : [];
      refreshCollegeFields();
      if (state.user) setCollegeValue('profile', state.user.college || '');
      if (document.activeElement === $('auth-college')) openColleges();
    } catch (_) { /* The text input remains available if the directory is unavailable. */ }
    if (!collegeDirectory.length) collegesRequested = false;
  }

  // Sign-in window ---------------------------------------------------------------------------
  // One dialog with five views. "Confirm email" and "Reset password" are extra editor tabs that
  // only show while they are needed. Every view is its own <form>, so Enter submits and password
  // managers see an ordinary sign-in or sign-up form.
  const PASSWORD_MIN = 10;                       // identity/domain/policies.py: PasswordPolicy
  const RESEND_WAIT = 30;                        // seconds between two emails to the same person
  const PENDING_KEY = 'codeleaf-pending-verification';
  const EMAIL_FIELDS = { signin: 'auth-email', signup: 'auth-signup-email', forgot: 'auth-forgot-email' };
  const MODES = {
    signin: { tab: 'auth-tab-signin', title: 'Sign in to CodeLeaf', submit: 'Sign in', busy: 'Signing in…', help: 'account', step: '' },
    signup: { tab: 'auth-tab-signup', title: 'Create your CodeLeaf account', note: 'We email you a code to confirm your address.', submit: 'Create account', busy: 'Creating account…', help: 'account', step: 'Step 1 of 2: your details' },
    verify: { tab: 'auth-tab-verify', title: 'Confirm your email', submit: 'Confirm email', busy: 'Checking the code…', help: 'code', step: 'Step 2 of 2: confirm your email' },
    forgot: { tab: 'auth-tab-password', title: 'Reset your password', note: 'We email a reset link to the address on your account.', submit: 'Send reset link', busy: 'Sending the link…', wait: 'Send again', help: 'link', step: 'Step 1 of 2: get the link' },
    reset: { tab: 'auth-tab-password', title: 'Choose a new password', submit: 'Set new password', busy: 'Saving…', help: 'link', step: 'Step 2 of 2: new password' },
  };
  const view = { busy: false, returnFocus: null, waits: {}, ticker: null, triedCode: '', limited: '', reachable: true };

  function overlay() { return $('auth-overlay'); }
  function isOpen() { return Boolean(overlay() && !overlay().hidden); }
  function form(mode = state.mode) { return $(`auth-form-${mode}`); }
  function submitButton(mode = state.mode) { return form(mode)?.querySelector('[type="submit"]'); }

  function setMessage(message, error = false, link = null) {
    const target = $('auth-message');
    if (!target) return;
    target.textContent = message || '';
    target.classList.toggle('error', Boolean(error));
    if (message && link) {
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'au-link'; button.textContent = link.label; button.onclick = link.run;
      target.append(' ', button);
    }
  }

  function setFieldError(id, message) {
    const input = $(id);
    const field = input?.closest('.au-field');
    if (!field) return;
    let note = $(`${id}-error`);
    if (!note) {
      note = document.createElement('p'); note.id = `${id}-error`; note.className = 'au-error';
      field.appendChild(note);
      if (input.hasAttribute('aria-describedby')) input.dataset.describedby = input.getAttribute('aria-describedby');
    }
    note.textContent = message || '';
    // A live rule under the field already says it, and turns red with the field.
    note.hidden = !message || RULE_MESSAGES.includes(message);
    if (message) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
    const described = [input.dataset.describedby, note.hidden ? '' : note.id].filter(Boolean).join(' ');
    if (described) input.setAttribute('aria-describedby', described); else input.removeAttribute('aria-describedby');
  }

  function clearErrors(mode) {
    form(mode)?.querySelectorAll('.au-field input').forEach(input => { if (input.hasAttribute('aria-invalid')) setFieldError(input.id, ''); });
  }

  const RULE_MESSAGES = [`Use at least ${PASSWORD_MIN} characters.`, 'The passwords do not match.'];
  // The same rules the server applies (identity/domain/policies.py), checked before sending.
  const RULES = {
    email: value => (!value.trim() ? 'Enter your email address.' : value.trim().length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value.trim()) ? 'Enter a valid email address, like you@example.com.' : ''),
    name: value => (value.trim().length < 2 ? 'Enter your full name (at least 2 characters).' : ''),
    college: value => (value.trim().length < 2 ? 'Choose your college, or type its name.' : ''),
    password: value => (!value ? 'Enter your password.' : ''),
    newPassword: value => (value.length < PASSWORD_MIN ? RULE_MESSAGES[0] : value.length > 1024 ? 'Use at most 1024 characters.' : ''),
    confirm: value => (value !== $('auth-reset-password').value ? RULE_MESSAGES[1] : ''),
    code: value => (/^\d{6}$/.test(value) ? '' : 'Enter all six digits.'),
  };
  const FIELDS = {
    signin: { 'auth-email': 'email', 'auth-password': 'password' },
    signup: { 'auth-name': 'name', 'auth-college': 'college', 'auth-signup-email': 'email', 'auth-signup-password': 'newPassword' },
    verify: { 'auth-otp': 'code' },
    forgot: { 'auth-forgot-email': 'email' },
    reset: { 'auth-reset-password': 'newPassword', 'auth-reset-confirm': 'confirm' },
  };

  function validate(mode) {
    let first = null;
    Object.entries(FIELDS[mode]).forEach(([id, rule]) => {
      const problem = RULES[rule]($(id)?.value || '');
      setFieldError(id, problem);
      if (problem && !first) first = $(id);
    });
    first?.focus();
    return !first;
  }

  /** Put a server message on the field it is about; anything else goes to the message line. */
  function showError(mode, error) {
    const message = error.message;
    const field = [[/already exists|valid email/i, EMAIL_FIELDS[mode]], [/^name must/i, 'auth-name'], [/^college/i, 'auth-college'],
      [/^password must/i, mode === 'reset' ? 'auth-reset-password' : 'auth-signup-password'],
      [/incorrect verification|6-digit code/i, 'auth-otp']].find(([pattern, id]) => id && FIELDS[mode][id] && pattern.test(message))?.[1];
    if (state.mode !== mode) return;
    setMessage('');
    if (!field) { setMessage(message, true); return; }
    setFieldError(field, message);
    $(field).focus();
    if (/already exists/i.test(message)) setMessage('Is this you?', false, { label: 'Sign in with this email', run: () => showMode('signin') });
  }

  // Waiting times: the server's Retry-After, and the pause between two emails.
  function setWait(name, seconds) {
    view.waits[name] = Date.now() + seconds * 1000;
    renderWaits();
  }
  function waitLeft(name) { return Math.max(0, Math.ceil(((view.waits[name] || 0) - Date.now()) / 1000)); }
  function renderWaits() {
    Object.keys(MODES).forEach(mode => {
      const button = submitButton(mode);
      if (!button) return;
      const left = waitLeft(mode);
      if (!left && view.limited === mode) { view.limited = ''; if (state.mode === mode) setMessage(''); }
      const busy = view.busy && state.mode === mode;
      button.disabled = busy || left > 0;
      button.textContent = busy ? MODES[mode].busy : left ? `${MODES[mode].wait || 'Try again'} in ${left} s` : MODES[mode].submit;
    });
    const resend = $('auth-resend');
    if (resend) {
      const left = waitLeft('resend');
      resend.disabled = view.busy || left > 0;
      resend.textContent = left ? `Send a new code in ${left} s` : 'Send a new code';
    }
    const waiting = Object.keys(view.waits).some(name => waitLeft(name) > 0);
    if (waiting && !view.ticker) view.ticker = setInterval(renderWaits, 500);
    if (!waiting && view.ticker) { clearInterval(view.ticker); view.ticker = null; }
  }

  function setBusy(busy) {
    view.busy = busy;
    form()?.setAttribute('aria-busy', String(busy));
    $('auth-progress').hidden = !busy;
    overlay().querySelectorAll('[role="tab"], .au-link[data-mode], #auth-forgot').forEach(control => { control.disabled = busy; });
    renderWaits();
  }

  /** Run one request for a view: loading state, waiting time after a 429, errors on the right field. */
  async function submit(mode, work, waitName = mode) {
    if (view.busy || waitLeft(waitName)) return;
    setMessage('');
    setBusy(true);
    try {
      await work();
    } catch (error) {
      if (error.retryAfter) { setWait(waitName, error.retryAfter); view.limited = waitName; }
      setBusy(false);                            // before showError: a disabled control cannot take focus
      showError(mode, error);
    } finally {
      if (view.busy) setBusy(false);
      renderConnection();
    }
  }

  // Status bar
  function renderConnection() {
    const target = $('auth-connection');
    if (!target) return;
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
    const secure = location.protocol === 'https:';
    const down = navigator.onLine === false || !view.reachable;
    const text = navigator.onLine === false ? 'You are offline' : !view.reachable ? 'Server not reachable' : secure ? 'Secure connection' : local ? 'Local server' : 'Connection is not encrypted';
    const shape = down ? 'M8 5v3.5M8 11v.2M8 2 1.8 13h12.4z' : secure ? 'M4 7.5h8v6H4zM5.5 7.5v-2a2.5 2.5 0 0 1 5 0v2' : 'M2.5 3.5h11v7h-11zM6 13h4M8 10.5V13';
    target.className = `au-connection${down ? ' is-down' : !secure && !local ? ' is-warn' : ''}`;
    target.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${shape}"/></svg><span></span>`;
    target.lastElementChild.textContent = text;
  }
  function renderCapsLock(event) {
    const on = Boolean(event.getModifierState?.('CapsLock'));
    const target = $('auth-caps');
    const text = on ? 'Caps Lock is on' : '';
    if (target && target.textContent !== text) target.textContent = text;
  }

  // An address waiting for its code survives a reload of this tab.
  function pendingVerification() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(PENDING_KEY) || 'null');
      return saved?.email && Date.now() - saved.at < 60 * 60 * 1000 ? saved : null;
    } catch (_) { return null; }
  }
  function rememberPending(email) {
    try {
      if (email) sessionStorage.setItem(PENDING_KEY, JSON.stringify({ email, at: Date.now() }));
      else sessionStorage.removeItem(PENDING_KEY);
    } catch (_) { /* Private mode: the tab simply does not come back after a reload. */ }
    state.pendingEmail = email || '';
  }

  function leaveResetLink() {
    if (new URLSearchParams(location.search).has('reset')) history.replaceState({}, '', location.pathname);
  }

  function setMode(mode) {
    const next = MODES[mode] ? mode : 'signin';
    const typed = $(EMAIL_FIELDS[state.mode])?.value.trim();
    if (state.mode === 'reset' && next !== 'reset') leaveResetLink();
    state.mode = next;
    const spec = MODES[next];
    if (typed) Object.values(EMAIL_FIELDS).forEach(id => { $(id).value = typed; });
    Object.keys(MODES).forEach(name => { if (form(name)) form(name).hidden = name !== next; });
    clearErrors(next);
    setMessage('');
    const password = next === 'forgot' || next === 'reset';
    $('auth-tab-verify').hidden = next !== 'verify' && !state.pendingEmail;
    $('auth-tab-password').hidden = !password;
    if (password) $('auth-tab-password').dataset.mode = next;
    overlay().querySelectorAll('[role="tab"]').forEach(tab => {
      const selected = tab.id === spec.tab;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
    });
    $('auth-panel').setAttribute('aria-labelledby', spec.tab);
    $('auth-panel').scrollTop = 0;
    $('auth-title').textContent = spec.title;
    const note = $('auth-subtitle');
    note.textContent = spec.note || '';
    if (next === 'verify') {
      const address = document.createElement('strong'); address.textContent = state.pendingEmail;
      const change = document.createElement('button');
      change.type = 'button'; change.className = 'au-link'; change.textContent = 'Change email';
      change.onclick = () => { showMode('signup'); $('auth-signup-email').select(); };
      note.append('Enter the six-digit code we sent to ', address, '. ', change);
    }
    note.hidden = !note.childNodes.length;
    overlay().querySelectorAll('[data-help]').forEach(section => { section.hidden = section.dataset.help !== spec.help; });
    $('auth-step').textContent = spec.step;
    $('auth-enter-hint').textContent = spec.submit;
    $('auth-college-list').hidden = true;
    renderCode();
    renderRules();
    renderWaits();
    if (next === 'signup') loadCollegeDirectory();
  }

  /** Switch view for a click: the first empty field takes the focus. */
  function showMode(mode) {
    if (view.busy) return;
    setMode(mode);
    focusForm();
  }
  function focusForm() {
    const inputs = [...(form()?.querySelectorAll('.au-field input') || [])];
    (inputs.find(input => !input.value) || inputs[inputs.length - 1])?.focus();
  }

  /** What continues after signing in, in the words of the screen the person came from. */
  function describeWaiting(resuming) {
    const invite = window.__CODELEAF_INVITE;
    const room = invite?.display || invite?.roomId || '';
    const active = id => Boolean($(id)?.classList.contains('active'));
    if (resuming && invite?.kind === 'exam') return { title: 'Join the exam', detail: `Room ${room}` };
    if (resuming && invite?.kind === 'meeting') return { title: 'Join the meeting', detail: `Room ${room}` };
    if (resuming) {
      if (/meet/i.test(location.pathname)) return { title: 'Go back to your meeting' };
      if (/exam|room|leaderboard/i.test(location.pathname)) return { title: 'Go back to your exam' };
    } else if (active('meeting-modal')) {
      const joining = $('meeting-screen-join') && $('meeting-screen-join').style.display !== 'none';
      return joining ? { title: 'Join the meeting', detail: 'The name and room ID you entered are kept.' } : { title: 'Continue with your meeting', detail: 'The details you entered are kept.' };
    } else if (active('exam-mentor-create-panel')) return { title: 'Continue with your exam room', detail: 'What you entered so far is kept.' };
    else if (active('exam-student-join-panel')) return { title: 'Join the exam', detail: 'The details you entered are kept.' };
    else if (active('exam-student-exam-panel')) return { title: 'Go back to your exam' };
    else if (typeof S !== 'undefined' && S.view === 'ide') return { title: 'Run your code', detail: S.activeFile || '' };
    return { title: 'Continue where you stopped' };
  }

  /** `hint` ({title, detail}) says what `action` will do; without it the current screen decides. */
  function open(action, mode = 'signin', hint = null, resuming = false) {
    const node = overlay();
    if (!node) return;
    const alreadyOpen = isOpen();
    state.action = action || null;
    const waiting = state.action ? hint || describeWaiting(resuming) : null;
    $('auth-waiting').hidden = !waiting;
    $('auth-waiting-title').textContent = waiting?.title || '';
    $('auth-waiting-detail').textContent = waiting?.detail || '';
    // A second protected action must not wipe a form that is being filled in.
    if (alreadyOpen && mode === 'signin') return;
    if (!alreadyOpen) {
      view.returnFocus = document.activeElement;
      state.pendingEmail = pendingVerification()?.email || '';
      node.hidden = false;
      document.body.classList.add('auth-open');
      document.addEventListener('keydown', onKeydown, true);
    }
    setMode(mode);
    renderConnection();
    window.WorkspaceAIAssistant?.syncLauncherVisibility?.();
    focusForm();
  }

  function flushPendingActions() {
    const pending = state.pendingActions.splice(0);
    if (!pending.length) return;
    if (state.user) {
      close();
      pending.forEach(({ action }) => { try { action(); } catch (_) {} });
    } else {
      // Keep the most recent protected intent; the auth overlay can only
      // complete one navigation action at a time.
      const last = pending[pending.length - 1];
      open(last.action, 'signin', last.hint, true);
    }
  }

  function close() {
    const node = overlay();
    if (node && !node.hidden) {
      node.hidden = true;
      document.body.classList.remove('auth-open');
      document.removeEventListener('keydown', onKeydown, true);
      if (view.returnFocus?.isConnected && view.returnFocus !== document.body) view.returnFocus.focus?.();
      view.returnFocus = null;
    }
    window.WorkspaceAIAssistant?.syncLauncherVisibility?.();
  }

  // Keyboard: Escape closes, Tab stays inside, and shortcuts of the page behind stay quiet.
  function onKeydown(event) {
    const alertBox = $('app-alert-overlay');
    if (alertBox && !alertBox.hidden) return;    // an alert on top handles its own keys
    renderCapsLock(event);
    if (event.isComposing) return;
    const key = event.key;
    if (key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!$('auth-college-list').hidden) closeColleges(); else close();
      return;
    }
    if (key === 'Tab') {
      event.preventDefault();
      const usable = root => [...(root?.querySelectorAll('button, input, a[href]') || [])]
        .filter(node => !node.disabled && node.tabIndex >= 0 && node.getClientRects().length);
      // The cookie notice lies over this window, so it stays reachable.
      const stops = [...usable(overlay()), ...usable(document.querySelector('.cookie-consent'))];
      const at = stops.indexOf(document.activeElement);
      const step = event.shiftKey ? -1 : 1;
      stops[at < 0 ? 0 : (at + step + stops.length) % stops.length]?.focus();
      return;
    }
    const shortcut = (event.ctrlKey || event.metaKey) && ['k', 'b', 's', '`'].includes(key.toLowerCase());
    if (shortcut || key === 'F1') { event.preventDefault(); event.stopImmediatePropagation(); }
  }

  function onTabKey(event) {
    const tabs = [...overlay().querySelectorAll('[role="tab"]')].filter(tab => !tab.hidden && !tab.disabled);
    const at = tabs.indexOf(event.target);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: tabs.length - 1 }[event.key];
    if (at < 0 || to === undefined) return;
    event.preventDefault();
    const tab = tabs[(to + tabs.length) % tabs.length];
    setMode(tab.dataset.mode);
    tab.focus();
  }

  // Live password rules
  function renderRules() {
    const mark = (list, name, met, text) => {
      const row = $(list)?.querySelector(`[data-rule="${name}"]`);
      if (!row) return;
      row.classList.toggle('is-met', met);
      if (text) row.querySelector('span').textContent = text;
    };
    const length = (list, value) => mark(list, 'length', value.length >= PASSWORD_MIN,
      value.length && value.length < PASSWORD_MIN ? `At least ${PASSWORD_MIN} characters (${value.length} so far)` : `At least ${PASSWORD_MIN} characters`);
    const next = $('auth-reset-password')?.value || '';
    length('auth-signup-rules', $('auth-signup-password')?.value || '');
    length('auth-reset-rules', next);
    mark('auth-reset-rules', 'match', Boolean(next) && next === $('auth-reset-confirm').value);
  }

  // Six-digit code
  function renderCode() {
    const input = $('auth-otp');
    if (!input) return;
    const cells = overlay().querySelectorAll('.au-otp-cells i');
    cells.forEach((cell, index) => {
      cell.textContent = input.value[index] || '';
      cell.classList.toggle('is-next', index === Math.min(input.value.length, cells.length - 1));
    });
  }
  function enterCode(text) {
    const input = $('auth-otp');
    input.value = String(text).replace(/\D/g, '').slice(0, 6);
    input.setSelectionRange(input.value.length, input.value.length);
    if (input.hasAttribute('aria-invalid')) setFieldError('auth-otp', '');
    renderCode();
    if (input.value.length < 6) view.triedCode = '';
    else if (input.value !== view.triedCode) verifyEmail();
  }

  // College search: 1,400 names, so the field filters as you type; any other name is kept as typed.
  function matchColleges(text) {
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    const found = collegeDirectory.filter(name => { const lower = name.toLowerCase(); return words.every(word => lower.includes(word)); });
    const start = text.trim().toLowerCase();
    return found.sort((a, b) => Number(b.toLowerCase().startsWith(start)) - Number(a.toLowerCase().startsWith(start)));
  }
  function openColleges() {
    const input = $('auth-college'); const list = $('auth-college-list');
    const typed = input.value.trim();
    const found = matchColleges(typed);
    list.replaceChildren(...found.slice(0, 40).map((name, index) => {
      const option = document.createElement('div');
      option.className = 'au-option'; option.id = `auth-college-option-${index}`; option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false'); option.textContent = name;
      return option;
    }));
    if (found.length > 40 || !found.length) {
      const note = document.createElement('div'); note.className = 'au-list-note';
      note.textContent = found.length ? `${found.length - 40} more. Keep typing to narrow the list.` : 'No match in our list. You can keep the name you typed.';
      list.appendChild(note);
    }
    const show = collegeDirectory.length > 0;
    list.hidden = !show; list.scrollTop = 0;
    input.setAttribute('aria-expanded', String(show));
    input.removeAttribute('aria-activedescendant');
    $('auth-college-hint').hidden = true;
  }
  function closeColleges() {
    const input = $('auth-college');
    $('auth-college-list').hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    const typed = input.value.trim();
    const known = collegeDirectory.find(name => name.toLowerCase() === typed.toLowerCase());
    if (known) input.value = known;
    $('auth-college-hint').hidden = !typed || Boolean(known) || !collegeDirectory.length;
  }
  function chooseCollege(name) {
    $('auth-college').value = name;
    setFieldError('auth-college', '');
    closeColleges();
  }
  function onCollegeKey(event) {
    const list = $('auth-college-list');
    const options = [...list.querySelectorAll('.au-option')];
    const at = options.findIndex(option => option.getAttribute('aria-selected') === 'true');
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (list.hidden) { openColleges(); return; }
      if (!options.length) return;
      const next = at < 0 ? (event.key === 'ArrowDown' ? 0 : options.length - 1) : (at + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
      options.forEach((option, index) => option.setAttribute('aria-selected', String(index === next)));
      options[next].scrollIntoView({ block: 'nearest' });
      event.target.setAttribute('aria-activedescendant', options[next].id);
    } else if (event.key === 'Enter' && !list.hidden && at >= 0) {
      event.preventDefault();
      chooseCollege(options[at].textContent);
    }
  }

  function mountPasswordToggle(input) {
    const button = document.createElement('button');
    button.type = 'button'; button.className = 'au-peek'; button.setAttribute('aria-label', 'Show password');
    button.setAttribute('aria-pressed', 'false'); button.setAttribute('aria-controls', input.id); button.title = 'Show password';
    const eye = '<path d="M1.8 8S4 3.8 8 3.8 14.2 8 14.2 8 12 12.2 8 12.2 1.8 8 1.8 8Z"/><circle cx="8" cy="8" r="1.9"/>';
    button.innerHTML = `<svg class="au-peek-on" viewBox="0 0 16 16" aria-hidden="true">${eye}</svg><svg class="au-peek-off" viewBox="0 0 16 16" aria-hidden="true">${eye}<path d="m3 13 10-10"/></svg>`;
    button.onclick = () => showPassword(input, input.type === 'password');
    input.parentNode.appendChild(button);
  }
  function showPassword(input, shown) {
    const button = input.parentNode.querySelector('.au-peek');
    input.type = shown ? 'text' : 'password';
    button.setAttribute('aria-pressed', String(shown));
    button.title = shown ? 'Hide password' : 'Show password';
  }
  function clearSecrets() {
    overlay().querySelectorAll('.au-secret input').forEach(input => { input.value = ''; showPassword(input, false); });
    $('auth-otp').value = '';
    view.triedCode = '';
    renderCode(); renderRules();
  }

  function mountWindow() {
    const node = overlay();
    if (!node) return;
    const send = { signin: login, signup: register, verify: verifyEmail, forgot: sendResetLink, reset: resetPassword };
    Object.entries(send).forEach(([mode, run]) => form(mode).addEventListener('submit', event => { event.preventDefault(); run(); }));
    node.querySelectorAll('[data-mode]').forEach(control => control.addEventListener('click', () => {
      if (control.getAttribute('aria-selected') !== 'true') showMode(control.dataset.mode);
    }));
    node.querySelector('[role="tablist"]').addEventListener('keydown', onTabKey);
    node.querySelectorAll('.au-secret input').forEach(mountPasswordToggle);
    $('auth-resend').addEventListener('click', resendVerification);
    // A corrected field drops its error; a finished email address is checked on the way out.
    node.addEventListener('input', event => {
      const rule = FIELDS[state.mode][event.target.id];
      if (rule && event.target.hasAttribute('aria-invalid') && event.target.id !== 'auth-otp') setFieldError(event.target.id, RULES[rule](event.target.value));
      renderRules();
    });
    node.addEventListener('focusout', event => {
      // Only on the way to another field: an error line appearing under a click would move the button away.
      if (FIELDS[state.mode][event.target.id] !== 'email' || !event.target.value.trim() || !event.relatedTarget?.matches?.('input')) return;
      const problem = RULES.email(event.target.value);
      if (problem) setFieldError(event.target.id, problem);
    });
    node.addEventListener('keyup', renderCapsLock);
    node.addEventListener('mousedown', renderCapsLock);
    const code = $('auth-otp');
    code.addEventListener('input', () => enterCode(code.value));
    code.addEventListener('paste', event => { event.preventDefault(); enterCode(event.clipboardData?.getData('text') || ''); });
    ['focus', 'click', 'keyup'].forEach(type => code.addEventListener(type, () => code.setSelectionRange(code.value.length, code.value.length)));
    const college = $('auth-college'); const list = $('auth-college-list');
    college.addEventListener('input', openColleges);
    college.addEventListener('click', () => { if (list.hidden) openColleges(); });
    college.addEventListener('keydown', onCollegeKey);
    college.addEventListener('blur', closeColleges);
    list.addEventListener('mousedown', event => event.preventDefault());   // keep the field focused
    list.addEventListener('click', event => { const option = event.target.closest('.au-option'); if (option) chooseCollege(option.textContent); });
    ['online', 'offline'].forEach(type => window.addEventListener(type, renderConnection));
  }

  async function sendResetLink() {
    if (!validate('forgot')) return;
    await submit('forgot', async () => {
      const data = await request('/api/auth/forgot-password', { email: $('auth-forgot-email').value.trim() });
      setWait('forgot', RESEND_WAIT);
      setMessage(data.message || 'If an account exists for that email, a reset link has been sent.');
    });
  }

  async function resetPassword() {
    const token = new URLSearchParams(location.search).get('reset');
    const askAgain = { label: 'Send a new link', run: () => showMode('forgot') };
    if (!token) { setMessage('This reset link is missing or invalid.', true, askAgain); return; }
    if (!validate('reset')) return;
    await submit('reset', async () => {
      try {
        await request('/api/auth/reset-password', { token, newPassword: $('auth-reset-password').value });
      } catch (error) {
        if (!/reset link/i.test(error.message)) throw error;
        setMessage(error.message, true, askAgain);
        return;
      }
      setBusy(false);
      setMode('signin');
      $('auth-email').value = '';
      clearSecrets();
      setMessage('Password updated. You can now sign in.');
      focusForm();
    });
  }

  function renderAccount() {
    const wrap = $('auth-account-wrap');
    const button = $('auth-account-button');
    const avatar = $('auth-account-avatar');
    const name = $('auth-account-name');
    const email = $('auth-account-email');
    if (!button || !wrap) return;
    wrap.hidden = !state.user;
    if (state.user) {
      const displayName = state.user.name || state.user.email?.split('@')[0] || 'Account';
      // Keep the account control visually consistent for every user. The
      // profile details belong in the popover, not inside the avatar button.
      if (avatar) {
        const fallback = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80" fill="#06110b"/><circle cx="40" cy="40" r="34" fill="#087d43" stroke="#00ed64" stroke-width="2"/><circle cx="40" cy="29" r="10" fill="#eafff0"/><path fill="#eafff0" d="M20 58c0-10 9-17 20-17s20 7 20 17v2H20v-2Z"/></svg>');
        if (state.user.avatar) {
          const image = document.createElement('img'); image.alt = ''; image.src = state.user.avatar; image.onerror = () => { avatar.innerHTML = `<img src="${fallback}" alt="">`; }; avatar.replaceChildren(image);
        } else avatar.innerHTML = `<img src="${fallback}" alt="">`;
      }
      if (name) name.textContent = displayName;
      if (email) email.textContent = state.user.email || '';
      button.title = state.user.email || '';
    }
  }

  function applyProfileCover(value) {
    const cover = document.querySelector('.profile-cover-pattern');
    if (!cover) return;
    const image = String(value || '').trim();
    cover.style.backgroundImage = image
      ? `linear-gradient(105deg,rgba(5,24,14,.88) 0%,rgba(5,20,15,.48) 48%,rgba(2,11,9,.22) 100%),url(${image})`
      : '';
    cover.style.backgroundSize = 'cover';
    cover.style.backgroundPosition = 'center';
    cover.classList.toggle('has-image', Boolean(image));
  }

  function openProfile() {
    if (!state.user) return open();
    const popover = $('auth-profile-popover');
    const accountButton = $('auth-account-button');
    if (popover) popover.hidden = true;
    if (accountButton) accountButton.setAttribute('aria-expanded', 'false');
    const modal = $('profile-modal');
    if (!modal) return;
    // Mount discovery when the profile is opened as well as during startup;
    // this keeps the directory available after a delayed auth/session restore.
    mountProfileDirectory();
    $('profile-name').value = state.user.name || '';
    $('profile-display-name').textContent = state.user.name || 'CodeLeaf member';
    const verified = document.createElement('span'); verified.className = 'profile-verified'; verified.setAttribute('aria-label', 'Verified profile'); verified.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9.3 16.8-4.1-4.1 1.8-1.8 2.3 2.3 7.7-7.7 1.8 1.8-9.5 9.5Z"/></svg>'; $('profile-display-name').appendChild(verified);
    $('profile-display-email').textContent = state.user.email || '';
    if ($('profile-display-bio')) $('profile-display-bio').textContent = state.user.bio || 'Build your CodeLeaf identity.';
    $('profile-email').value = state.user.email || '';
    setCollegeValue('profile', state.user.college || '');
    loadCollegeDirectory();
    $('profile-bio').value = state.user.bio || '';
    $('profile-phone').value = state.user.phone || '';
    window.__profilePreferences = { emailNotifications: state.user.preferences?.emailNotifications !== false, assessmentReminders: state.user.preferences?.assessmentReminders !== false, profileVisibility: state.user.preferences?.profileVisibility || 'members' };
    const avatar = $('profile-avatar');
    const fallback = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80" rx="40" fill="#087d43"/><path fill="#eafff0" d="M40 39a12 12 0 1 0 0-24 12 12 0 0 0 0 24Zm0 7c-12 0-22 7-22 16 0 2 2 3 4 3h36c2 0 4-1 4-3 0-9-10-16-22-16Z"/></svg>');
    avatar.src = state.user.avatar || fallback;
    if ($('profile-avatar-preview')) $('profile-avatar-preview').src = state.user.avatar || fallback;
    avatar.onerror = () => { avatar.onerror = null; avatar.src = fallback; };
    $('profile-avatar-data').value = state.user.avatar || '';
    applyProfileCover(state.user.cover || '');
    window.__profileCoverData = state.user.cover || '';
    $('profile-links').innerHTML = '';
    (state.user.links || []).forEach(link => addProfileLink(link.label, link.url));
    const profileSections = document.querySelectorAll('.profile-main > .profile-section');
    profileSections[0]?.classList.add('profile-personal-section');
    profileSections[1]?.classList.add('profile-social-section');
    setEditMode(false);
    modal.hidden = false;
    modal.style.display = 'grid';
    document.body.classList.add('profile-open');
  }
  function setEditMode(enabled) {
    document.querySelectorAll('#profile-name,#profile-phone,#profile-college,#profile-college-select,#profile-college-other,#profile-bio,.profile-link-label,.profile-link-url').forEach(field => { field.disabled = !enabled; });
    const actions = document.querySelector('.profile-actions'); if (actions) actions.hidden = false;
    const edit = $('profile-edit-button'); if (edit) edit.hidden = enabled;
    document.querySelectorAll('.profile-photo-button,.profile-photo-remove,.profile-photo-edit,.profile-camera-button,.profile-cover-button,.profile-add-link').forEach(button => { button.disabled = !enabled; });
    if (enabled) document.querySelector('.profile-personal-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function renderTab(index) {
    const personal = document.querySelector('.profile-personal-section');
    const social = document.querySelector('.profile-social-section');
    let panel = $('profile-tab-panel');
    if (index < 2) {
      if (panel) panel.hidden = true;
      if (personal) personal.hidden = index !== 0;
      if (social) social.hidden = index !== 1;
      return;
    }
    if (personal) personal.hidden = true;
    if (social) social.hidden = true;
    if (!panel) { panel = document.createElement('section'); panel.id = 'profile-tab-panel'; panel.className = 'profile-section profile-tab-panel'; document.querySelector('.profile-main').insertBefore(panel, document.querySelector('.profile-actions')); }
    panel.hidden = false;
    if (index === 2) {
      const prefs = window.__profilePreferences || {};
      panel.innerHTML = `<div class="profile-section-heading"><div><span class="profile-eyebrow">PREFERENCES</span><h3>Workspace preferences</h3><p>Choose how CodeLeaf keeps you informed.</p></div></div><label class="profile-setting"><span><strong>Email notifications</strong><small>Receive account and workspace updates.</small></span><input id="profile-pref-email" type="checkbox" ${prefs.emailNotifications ? 'checked' : ''}></label><label class="profile-setting"><span><strong>Assessment reminders</strong><small>Get reminders for assigned exams and meetings.</small></span><input id="profile-pref-assessments" type="checkbox" ${prefs.assessmentReminders ? 'checked' : ''}></label><label class="profile-setting"><span><strong>Profile visibility</strong><small>Control who can find your public profile.</small></span><select id="profile-pref-visibility"><option value="members" ${prefs.profileVisibility !== 'public' ? 'selected' : ''}>CodeLeaf members</option><option value="public" ${prefs.profileVisibility === 'public' ? 'selected' : ''}>Anyone with a profile link</option></select></label><div class="profile-tab-actions"><button class="auth-primary" type="button" id="profile-save-preferences">Save preferences</button></div>`;
      $('profile-save-preferences').onclick = async () => { const payload = { preferences: { emailNotifications: $('profile-pref-email').checked, assessmentReminders: $('profile-pref-assessments').checked, profileVisibility: $('profile-pref-visibility').value } }; await persistProfile(payload, 'Preferences saved.'); };
    } else {
      panel.innerHTML = `<div class="profile-section-heading"><div><span class="profile-eyebrow">SECURITY</span><h3>Account security</h3><p>Manage your password and verification status.</p></div></div><div class="security-status"><span class="security-status-dot"></span><div><strong>Email verified</strong><small>${state.user?.email || ''} is verified for this account.</small></div></div><form class="password-form" id="profile-password-form"><label class="auth-field">Current password<input id="profile-current-password" type="password" autocomplete="current-password" required></label><label class="auth-field">New password<input id="profile-new-password" type="password" autocomplete="new-password" minlength="10" required></label><label class="auth-field">Confirm new password<input id="profile-confirm-password" type="password" autocomplete="new-password" minlength="10" required></label><div class="profile-tab-actions"><button class="auth-primary" type="submit">Change password</button></div><p class="profile-inline-message" id="profile-security-message"></p></form><div class="profile-danger-zone"><div><strong>Delete account</strong><p>This permanently removes your profile and authentication data.</p></div><p class="profile-inline-message" id="profile-delete-message"></p></div>`;
      $('profile-password-form').onsubmit = async event => { event.preventDefault(); const message = $('profile-security-message'); if ($('profile-new-password').value !== $('profile-confirm-password').value) { message.textContent = 'New passwords do not match.'; message.className = 'profile-inline-message error'; return; } try { await request('/api/auth/change-password', { currentPassword: $('profile-current-password').value, newPassword: $('profile-new-password').value }); message.textContent = 'Password changed successfully.'; message.className = 'profile-inline-message success'; event.target.reset(); } catch (error) { message.textContent = error.message; message.className = 'profile-inline-message error'; } };
    }
  }
  async function persistProfile(payload, successMessage) {
    const response = await fetch('/api/auth/profile', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(payload) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Unable to save changes.');
    state.user = data.user; window.__profilePreferences = state.user.preferences || window.__profilePreferences; renderAccount();
    const button = $('profile-save-preferences'); if (button) { button.textContent = successMessage; setTimeout(() => { button.textContent = 'Save preferences'; }, 1800); }
  }
  function chooseCover(event) {
    const file = event.target.files?.[0]; if (!file || !file.type.startsWith('image/')) return;
    if (file.size > 2000000) return setMessage('Cover image must be smaller than 2 MB.', true);
    const reader = new FileReader(); reader.onload = () => { applyProfileCover(reader.result); window.__profileCoverData = reader.result; }; reader.readAsDataURL(file);
  }
  function addProfileLink(label = '', url = '') {
    const row = document.createElement('div'); row.className = 'profile-link-row';
    row.innerHTML = `<span class="profile-link-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 3a9 9 0 1 0 9 9h-2a7 7 0 1 1-7-7V3Zm2 0v2h3.6L13 9.6 14.4 11 19 6.4V10h2V3h-7Z"/></svg></span><input class="profile-link-label" placeholder="LinkedIn / GitHub / LeetCode" value="${String(label).replace(/"/g, '&quot;')}"><input class="profile-link-url" placeholder="https://..." value="${String(url).replace(/"/g, '&quot;')}"><button type="button" aria-label="Remove link">×</button>`;
    row.querySelector('button').onclick = () => row.remove(); $('profile-links').appendChild(row);
  }
  function readProfileLinks() { return [...document.querySelectorAll('.profile-link-row')].map(row => ({ label: row.querySelector('.profile-link-label').value, url: row.querySelector('.profile-link-url').value })).filter(x => x.url); }
  function chooseAvatar(event) { const file = event.target.files?.[0]; if (!file || !file.type.startsWith('image/')) return; if (file.size > 1000000) return setMessage('Profile photo must be smaller than 1 MB.', true); const reader = new FileReader(); reader.onload = () => { $('profile-avatar').src = reader.result; if ($('profile-avatar-preview')) $('profile-avatar-preview').src = reader.result; $('profile-avatar-data').value = reader.result; }; reader.readAsDataURL(file); }
  async function searchProfiles() {
    const query = $('profile-directory-query')?.value.trim() || $('profile-search-query')?.value.trim() || ''; const target = $('profile-directory-results') || $('profile-search-results');
    if (query.length < 1) { target.innerHTML = '<div class="profile-search-empty">Start typing to discover CodeLeaf members.</div>'; return; }
    target.textContent = 'Searching…';
    const response = await fetch(`/api/auth/search?q=${encodeURIComponent(query)}`, { credentials: 'same-origin' });
    const data = await response.json().catch(() => ({}));
    const escape = value => String(value || '').replace(/[&<>"']/g, character => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[character]));
    target.innerHTML = (data.users || []).map(user => `<button class="profile-directory-result" type="button" data-profile-id="${escape(user.id)}"><span class="profile-directory-avatar">${user.avatar ? `<img src="${escape(user.avatar)}" alt="">` : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8a7 7 0 0 1 14 0H5Z"/></svg>'}</span><span><strong>${escape(user.name || 'CodeLeaf member')}</strong><small>${escape(user.college || user.bio || 'CodeLeaf member')}</small></span><svg class="profile-directory-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6 1.4-1.4L17.8 12l-7.4 7.4L9 18Z"/></svg></button>`).join('') || '<div class="profile-search-empty">No matching profiles found.</div>';
    target.querySelectorAll('[data-profile-id]').forEach(result => { result.onclick = () => viewPublicProfile(result.dataset.profileId); });
  }
  function clearProfileSearch() {
    ['profile-directory-query', 'profile-search-query'].forEach(id => { const input = $(id); if (input) input.value = ''; });
    ['profile-directory-results', 'profile-search-results'].forEach(id => { const target = $(id); if (target) target.innerHTML = '<div class="profile-search-empty">Start typing to discover CodeLeaf members.</div>'; });
    const preview = $('profile-public-preview'); if (preview) { preview.hidden = true; preview.innerHTML = ''; }
  }
  async function viewPublicProfile(userId) {
    if (!userId) return;
    const preview = $('profile-public-preview'); if (!preview) return;
    preview.hidden = false; preview.innerHTML = '<div class="profile-preview-loading">Loading profile…</div>';
    const response = await fetch(`/api/auth/profile/${encodeURIComponent(userId)}`, { credentials: 'same-origin' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.profile) { preview.innerHTML = '<div class="profile-preview-loading">Unable to load this profile.</div>'; return; }
    const profile = data.profile; const escape = value => String(value || '').replace(/[&<>"']/g, character => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[character]));
    const links = (profile.links || []).map(link => `<a href="${escape(link.url)}" target="_blank" rel="noopener noreferrer">${escape(link.label || 'Website')}</a>`).join('');
    const fallback = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80" fill="#06110b"/><circle cx="40" cy="40" r="34" fill="#087d43" stroke="#00ed64" stroke-width="2"/><circle cx="40" cy="29" r="10" fill="#eafff0"/><path fill="#eafff0" d="M20 58c0-10 9-17 20-17s20 7 20 17v2H20v-2Z"/></svg>');
    preview.innerHTML = `<div class="profile-preview-head"><img src="${escape(profile.avatar || fallback)}" alt=""><div><h3>${escape(profile.name || 'CodeLeaf member')}</h3><p>${escape(profile.email)}</p></div><button type="button" aria-label="Close profile preview">×</button></div><div class="profile-preview-grid"><div><span>College / University</span><strong>${escape(profile.college || 'Not provided')}</strong></div></div><p class="profile-preview-bio">${escape(profile.bio || 'No introduction added yet.')}</p>${links ? `<div class="profile-preview-links">${links}</div>` : ''}`;
    preview.querySelector('button').onclick = () => { preview.hidden = true; };
  }
  function mountProfileDirectory() {
    if ($('profile-directory')) return;
    const actions = document.querySelector('.profile-actions'); if (!actions) return;
    const directory = document.createElement('section'); directory.id = 'profile-directory'; directory.className = 'profile-section profile-directory';
    directory.innerHTML = '<div class="profile-section-heading"><div><span class="profile-eyebrow">CODELEAF COMMUNITY</span><h3>Find people</h3><p>Search members by name, college, or bio.</p></div></div><div class="profile-directory-search"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m21 20-4.4-4.4a7 7 0 1 0-1.4 1.4L19.6 21 21 20ZM5 10a5 5 0 1 1 10 0A5 5 0 0 1 5 10Z"/></svg><input id="profile-directory-query" placeholder="Search profiles" autocomplete="off"><button type="button" class="profile-search-clear" id="profile-directory-clear">Clear</button><span class="profile-directory-hint">Results update as you type</span></div><div id="profile-directory-results" class="profile-directory-results"><div class="profile-search-empty">Start typing to discover CodeLeaf members.</div></div><div id="profile-public-preview" class="profile-public-preview" hidden></div>';
    actions.parentNode.insertBefore(directory, actions);
    $('profile-directory-query').addEventListener('input', (() => { let timer; return () => { clearTimeout(timer); timer = setTimeout(searchProfiles, 160); }; })());
    $('profile-directory-clear').onclick = clearProfileSearch;
  }
  function ensureDeleteAccountButton() {
    const actions = document.querySelector('.profile-actions');
    if (!actions || $('profile-delete-account')) return;
    const button = document.createElement('button');
    button.id = 'profile-delete-account'; button.type = 'button';
    button.className = 'profile-danger-button profile-delete-account-button';
    button.textContent = 'Delete account'; button.onclick = deleteAccount;
    actions.insertBefore(button, actions.firstChild);
  }
  function closeProfile() { const modal = $('profile-modal'); if (modal) { modal.hidden = true; modal.style.display = 'none'; } document.body.classList.remove('profile-open'); }
  async function deleteAccount() {
    if (!window.confirm('Delete your CodeLeaf account permanently? This cannot be undone.')) return;
    const button = $('profile-delete-account');
    const message = $('profile-delete-message');
    if (button) { button.disabled = true; button.textContent = 'Deleting…'; }
    try {
      const response = await fetch('/api/auth/account', { method: 'DELETE', credentials: 'same-origin' });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Unable to delete account.');
      state.user = null;
      closeProfile();
      renderAccount();
      window.dispatchEvent(new CustomEvent('codeleaf:auth-changed', { detail: null }));
      if (typeof showView === 'function') showView('intro');
    } catch (error) {
      if (message) { message.textContent = error.message; message.className = 'profile-inline-message error'; }
      if (button) { button.disabled = false; button.textContent = 'Delete account'; }
    }
  }
  async function saveProfile() {
    const saveButton = document.querySelector('.profile-actions .auth-primary');
    const cancelButton = document.querySelector('.profile-actions .auth-secondary');
    let status = $('profile-save-status');
    if (!status && saveButton) { status = document.createElement('span'); status.id = 'profile-save-status'; status.className = 'profile-save-status'; status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite'); saveButton.parentNode.insertBefore(status, saveButton); }
    const originalLabel = saveButton?.textContent || 'Save changes';
    if (saveButton) { saveButton.disabled = true; saveButton.setAttribute('aria-busy', 'true'); saveButton.textContent = 'Saving changes…'; }
    if (cancelButton) cancelButton.disabled = true;
    if (status) { status.textContent = 'Saving your profile…'; status.className = 'profile-save-status'; }
    try {
      const response = await fetch('/api/auth/profile', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ name: $('profile-name').value, phone: $('profile-phone').value, college: getCollegeValue('profile'), bio: $('profile-bio').value, avatar: $('profile-avatar-data').value, cover: window.__profileCoverData || state.user.cover || '', links: readProfileLinks() }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Unable to save profile.');
      state.user = data.user; renderAccount(); openProfile();
      if (status) { status.textContent = 'Changes saved'; status.className = 'profile-save-status success'; }
      window.dispatchEvent(new CustomEvent('codeleaf:auth-changed', { detail: state.user }));
    } catch (error) {
      if (status) { status.textContent = error.message; status.className = 'profile-save-status error'; }
    } finally {
      if (saveButton) { saveButton.disabled = false; saveButton.removeAttribute('aria-busy'); saveButton.textContent = originalLabel; }
      if (cancelButton) cancelButton.disabled = false;
    }
  }

  async function request(path, payload) {
    let response;
    try {
      response = await fetch(path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin', body: JSON.stringify(payload)
      });
      view.reachable = true;
    } catch (_) {
      view.reachable = false;
      throw new Error('CodeLeaf could not be reached. Check your connection and try again.');
    }
    const data = await response.json().catch(() => ({}));
    if (response.ok) return data;
    const error = new Error(data.error || 'Authentication request failed.');
    // Whole seconds, rounded down by the server: one more makes sure the next try is let through.
    if (response.status === 429) error.retryAfter = Math.ceil(Number(data.retryAfter || response.headers.get('Retry-After')) || 10) + 1;
    throw error;
  }

  function completed(data, { newAccount = false } = {}) {
    state.user = data.user || null;
    renderAccount();
    window.dispatchEvent(new CustomEvent('codeleaf:auth-changed', { detail: state.user }));
    close();
    setMessage('');
    rememberPending('');
    clearSecrets();
    if (state.action) { const action = state.action; state.action = null; action(); }
    if (newAccount) {
      window.dispatchEvent(new CustomEvent('codeleaf:account-created', { detail: state.user }));
    }
  }

  async function login() {
    if (!validate('signin')) return;
    const email = $('auth-email').value.trim();
    await submit('signin', async () => {
      try {
        completed(await request('/api/auth/login', { email, password: $('auth-password').value }));
      } catch (error) {
        if (error.retryAfter || !view.reachable) throw error;
        setBusy(false);
        if (state.pendingEmail && state.pendingEmail === email.toLowerCase()) {
          setMessage('This account still needs the code we emailed you.', true, { label: 'Enter the code', run: () => showMode('verify') });
          return;
        }
        setMessage(error.message, true);
        $('auth-password').focus();
        $('auth-password').select();
      }
    });
  }

  async function register() {
    if (!validate('signup')) return;
    await submit('signup', async () => {
      const email = $('auth-signup-email').value.trim();
      const data = await request('/api/auth/register', { name: $('auth-name').value.trim(), college: $('auth-college').value.trim(), email, password: $('auth-signup-password').value });
      if (!data.verificationRequired) { completed(data, { newAccount: true }); return; }
      rememberPending(data.email || email.toLowerCase());
      $('auth-otp').value = ''; view.triedCode = '';
      setWait('resend', RESEND_WAIT);
      setBusy(false);
      showMode('verify');
    });
  }

  async function verifyEmail() {
    if (view.busy || waitLeft('verify') || !validate('verify')) return;
    const code = $('auth-otp').value;
    view.triedCode = code;
    await submit('verify', async () => {
      try {
        completed(await request('/api/auth/verify-email', { email: state.pendingEmail, code }), { newAccount: true });
      } catch (error) {
        if (/incorrect/i.test(error.message)) { $('auth-otp').value = ''; view.triedCode = ''; renderCode(); }
        throw error;
      }
    });
  }

  async function resendVerification() {
    await submit('verify', async () => {
      await request('/api/auth/resend-verification', { email: state.pendingEmail });
      $('auth-otp').value = ''; view.triedCode = '';
      setFieldError('auth-otp', ''); renderCode();
      setWait('resend', RESEND_WAIT);
      setMessage('A new code is on its way. Earlier codes no longer work.');
      $('auth-otp').focus();
    }, 'resend');
  }

  async function signOut() {
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
    } finally {
      state.user = null;
      const popover = $('auth-profile-popover');
      const button = $('auth-account-button');
      if (popover) popover.hidden = true;
      if (button) button.setAttribute('aria-expanded', 'false');
      closeProfile();
      renderAccount();
      window.dispatchEvent(new CustomEvent('codeleaf:auth-changed', { detail: null }));
      if (typeof showView === 'function') showView('intro');
    }
  }

  function accountAction() {
    if (!state.ready) {
      state.pendingActions.push({ action: () => { if (state.user) openProfile(); else open(); }, hint: { title: 'Open your profile' } });
      return;
    }
    if (state.user) {
      const popover = $('auth-profile-popover');
      const button = $('auth-account-button');
      if (!popover) return openProfile();
      const isOpen = !popover.hidden;
      popover.hidden = isOpen;
      button?.setAttribute('aria-expanded', String(!isOpen));
      return;
    }
    fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' })
      .then(response => response.json())
      .then(data => { state.user = data.user || null; renderAccount(); state.user ? openProfile() : open(); })
      .catch(() => open());
  }

  async function init() {
    mountWindow();
    try {
      const response = await fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' });
      const data = await response.json();
      state.user = data.user || null;
      state.required = !!data.required;
      renderAccount();
      window.dispatchEvent(new CustomEvent('codeleaf:auth-changed', { detail: state.user }));
      const accountPopover = $('auth-profile-popover');
      const accountButton = $('auth-account-button');
      mountProfileDirectory();
      ensurePrivatePhoneNote();
      ensureDeleteAccountButton();
      refreshCollegeFields();
      const sidebarSearch = document.querySelector('.profile-discover .profile-search-input');
      if (sidebarSearch && !sidebarSearch.querySelector('.profile-search-clear')) {
        const clear = document.createElement('button'); clear.type = 'button'; clear.className = 'profile-search-clear'; clear.textContent = 'Clear'; clear.onclick = clearProfileSearch; sidebarSearch.appendChild(clear);
      }
      document.querySelector('.profile-cover-button')?.addEventListener('click', () => $('profile-cover-file')?.click());
      document.querySelector('.profile-photo-remove')?.addEventListener('click', () => { $('profile-avatar').src = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80" rx="40" fill="#087d43"/><path fill="#eafff0" d="M40 39a12 12 0 1 0 0-24 12 12 0 0 0 0 24Zm0 7c-12 0-22 7-22 16 0 2 2 3 4 3h36c2 0 4-1 4-3 0-9-10-16-22-16Z"/></svg>'); $('profile-avatar-preview').src = $('profile-avatar').src; $('profile-avatar-data').value = ''; });
      document.querySelectorAll('.profile-tabs button').forEach((tab, index) => tab.addEventListener('click', () => {
        document.querySelectorAll('.profile-tabs button').forEach(item => item.classList.remove('active'));
        tab.classList.add('active');
        renderTab(index);
      }));
      $('profile-search-query')?.addEventListener('input', (() => { let timer; return () => { clearTimeout(timer); timer = setTimeout(searchProfiles, 220); }; })());
      accountButton?.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); accountAction(); });
      document.addEventListener('click', event => {
        const wrap = $('auth-account-wrap');
        const popover = $('auth-profile-popover');
        const button = $('auth-account-button');
        if (wrap && popover && !wrap.contains(event.target)) {
          popover.hidden = true;
          button?.setAttribute('aria-expanded', 'false');
        }
      });
      const params = new URLSearchParams(location.search); if (params.get('reset')) open(null, 'reset'); else if (params.get('auth') === 'error') open();
    } catch (_) { /* The app remains usable until an authenticated API is needed. */     }
    finally {
      state.ready = true;
      flushPendingActions();
    }
  }

  return {
    init, open, close, login, register, signOut, accountAction, openProfile, closeProfile, saveProfile, addProfileLink, chooseAvatar, chooseCover, setEditMode, searchProfiles, clearProfileSearch, setMode, forgotPassword: () => showMode('forgot'),
    /** Run `action` now, or right after signing in. `hint` ({title, detail}) tells the person what is waiting. */
    require(action, hint) {
      if (state.user) return action();
      if (!state.ready) { state.pendingActions.push({ action, hint }); return; }
      open(action, 'signin', hint);
    },
    get user() { return state.user; },
  };
})();

// Keep the profile affordance functional even while authentication state is
// still being restored after a refresh. Auth data is populated independently.
window.__openCodeLeafProfile = event => {
  event?.preventDefault();
  event?.stopPropagation();
  window.Auth?.accountAction?.();
};

window.Auth = Auth;

document.addEventListener('DOMContentLoaded', () => Auth.init());

;
/* js/features/cookie_consent.js */
(() => {
  window.addEventListener('DOMContentLoaded', () => {
    if (localStorage.getItem('codeleaf-cookie-consent')) return;
    const banner = document.createElement('div');
    banner.className = 'cookie-consent';
    banner.innerHTML = '<div class="cookie-consent-copy">We use essential cookies to keep your CodeLeaf session secure and keep you signed in across visits.</div><div class="cookie-consent-actions"><button type="button" class="cookie-decline">Decline</button><button type="button" class="cookie-accept">Accept</button></div>';
    const close = value => { localStorage.setItem('codeleaf-cookie-consent', value); banner.remove(); };
    banner.querySelector('.cookie-accept').onclick = () => close('accepted');
    banner.querySelector('.cookie-decline').onclick = () => close('declined');
    document.body.appendChild(banner);
  });
})();

;
/* js/utils/helpers.js */
// ═══════════════════════════════════════════════════════════════════
// HTML FORMAT ESCAPER
// ═══════════════════════════════════════════════════════════════════
function esc(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function escId(s) {
  return String(s).replace(/[^A-Za-z0-9]/g, '_');
}

// Browser-persisted workspace data is private to the authenticated account.
// The guest namespace is used only during the short auth bootstrap phase.
function accountStorageKey(key) {
  const accountId = typeof Auth !== 'undefined' && Auth.user?.id
    ? String(Auth.user.id)
    : 'guest';
  return `${key}:${accountId}`;
}

// ═══════════════════════════════════════════════════════════════════
// SETTINGS OPERATIONS
// ═══════════════════════════════════════════════════════════════════
function loadSettingsFromLocalStorage() {
  const defaults = {
    fontFamily: 'Consolas',
    fontSizeVal: 11,
    fontSizeUnit: 'pt',
    tabWidth: '4 spaces',
    maxResults: 10000,
    timeout: '30 s'
  };
  const saved = JSON.parse(localStorage.getItem(accountStorageKey('mongosandbox_settings')) || '{}');
  S.settings = { ...defaults, ...saved };
  
  // Backwards compatibility for old S.settings.fontSize (e.g. "13 pt")
  if (saved.fontSize && !saved.fontSizeVal) {
    const valMatch = String(saved.fontSize).match(/\d+/);
    const unitMatch = String(saved.fontSize).match(/[a-zA-Z]+/);
    S.settings.fontSizeVal = valMatch ? parseInt(valMatch[0]) : 13;
    S.settings.fontSizeUnit = unitMatch ? unitMatch[0] : 'pt';
  }
  
  // Populate modal inputs
  document.getElementById('set-font-family').value = S.settings.fontFamily;
  document.getElementById('set-font-size-val').value = S.settings.fontSizeVal;
  document.getElementById('set-font-size-unit').value = S.settings.fontSizeUnit;
  document.getElementById('set-tab-width').value = S.settings.tabWidth;
  document.getElementById('set-max-results').value = S.settings.maxResults;
}

function saveSettings() {
  S.settings.fontFamily = document.getElementById('set-font-family').value;
  S.settings.fontSizeVal = parseInt(document.getElementById('set-font-size-val').value) || 11;
  S.settings.fontSizeUnit = document.getElementById('set-font-size-unit').value;
  S.settings.tabWidth = document.getElementById('set-tab-width').value;
  S.settings.maxResults = Math.max(1, Math.min(100000, parseInt(document.getElementById('set-max-results').value) || 10000));
  S.settings.fontSizeVal = Math.max(8, Math.min(40, S.settings.fontSizeVal));
  
  // Maintain S.settings.fontSize for older dependencies
  S.settings.fontSize = S.settings.fontSizeVal + S.settings.fontSizeUnit;
  
  localStorage.setItem(accountStorageKey('mongosandbox_settings'), JSON.stringify(S.settings));
  applySettings();
  closeModal('settings-modal');
  logOutput('[info] Editor and execution settings saved.');
}

function applySettings() {
  // Extract number from tabWidth (e.g. "4 spaces" -> 4)
  const tabMatch = String(S.settings.tabWidth || '4').match(/\d+/);
  const tabVal = tabMatch ? parseInt(tabMatch[0]) : 4;
  if (editor) {
    editor.setOption('tabSize', tabVal);
    editor.setOption('indentUnit', tabVal);
  }
  
  // Apply styling dynamically (fontFamily, fontSize)
  let styleEl = document.getElementById('cm-dyn-settings-style');
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = 'cm-dyn-settings-style';
    document.head.appendChild(styleEl);
  }
  
  const sizeVal = (S.settings.fontSizeVal || 11) + (S.settings.fontSizeUnit || 'pt');
  const fontFamily = S.settings.fontFamily || 'Consolas';
  
  styleEl.textContent = `
    .CodeMirror,
    .CodeMirror pre.CodeMirror-line,
    .CodeMirror pre.CodeMirror-line-like,
    .CodeMirror-linenumber,
    .CodeMirror-lines * {
      font-family: ${fontFamily}, 'JetBrains Mono', monospace !important;
      font-size: ${sizeVal} !important;
    }
    /* Exam CodeMirror uses a more specific inherited typography rule. Keep
       the shared workspace preference authoritative for every rendered line. */
    #exam-student-exam-panel .exam-editor-wrap .CodeMirror,
    #exam-student-exam-panel .exam-editor-wrap .CodeMirror *,
    #exam-student-exam-panel .exam-editor-wrap .CodeMirror pre,
    #exam-student-exam-panel .exam-editor-wrap .CodeMirror-line span {
      font-family: ${fontFamily}, 'JetBrains Mono', monospace !important;
      font-size: ${sizeVal} !important;
    }
  `;
  if (editor) editor.refresh();

  // The exam editor is a separate CodeMirror instance, so apply the same
  // workspace preference when an active assessment is open.
  if (window.ExamPortal && ExamPortal.student && typeof ExamPortal.student.applySharedEditorSettings === 'function') {
    ExamPortal.student.applySharedEditorSettings();
  }
}

// ── Room IDs (exams and meetings) ──────────────────────────────────────────
// Zoom-style: 11 digits shown as "123 4567 8901", stored without spaces.
// Legacy IDs (MNG-4X9, MTG-1A2B3C4D) are still accepted until they expire.
window.CodeLeafRoomIds = (function () {
  const MODERN = /^[1-9]\d{10}$/;
  const LEGACY = /^(MNG-[A-Z0-9]{3}|MTG-[A-Z0-9]{4,12})$/;

  function normalize(value) {
    let text = String(value || '').trim().toUpperCase();
    if (text.startsWith('ROOM:')) text = text.slice(5);
    return /^[\d\s\-.]+$/.test(text) ? text.replace(/\D/g, '') : text;
  }

  function format(value) {
    const id = normalize(value);
    return MODERN.test(id) ? `${id.slice(0, 3)} ${id.slice(3, 7)} ${id.slice(7)}` : id;
  }

  function isValid(value) {
    const id = normalize(value);
    return MODERN.test(id) || LEGACY.test(id);
  }

  // Groups digits as they are typed; legacy IDs are only upper-cased.
  function formatInput(input) {
    if (!input) return;
    const raw = String(input.value || '');
    if (/[A-Za-z]/.test(raw)) {
      input.value = raw.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 16);
      return;
    }
    const digits = raw.replace(/\D/g, '').slice(0, 11);
    input.value = digits.slice(0, 3) + (digits.length > 3 ? ' ' + digits.slice(3, 7) : '') + (digits.length > 7 ? ' ' + digits.slice(7) : '');
  }

  function inviteUrl(value) {
    return `${window.location.origin}/j/${encodeURIComponent(normalize(value))}`;
  }

  // ── Reserving an ID for a create form ────────────────────────────────────
  // keep() holds one reservation for a screen for as long as the screen needs
  // it. A temporary failure (offline, slow cold start, server error, rate
  // limit) is retried with backoff, and at once when the page becomes visible
  // or online again; an ID is replaced shortly before its reservation runs out;
  // only a real "not signed in" answer stops, until the user signs in.
  //
  //   const ids = CodeLeafRoomIds.keep('/api/exam/new-room-id', {
  //     active: () => screenIsOpen,       // false: no retries and no renewals
  //     onChange: state => render(state),
  //   });
  //   ids.start();      // the screen opened: shows the held ID or reserves one
  //   ids.current();    // for the create request: {roomId, token}, both '' when
  //                     // none is held (the server then picks an ID itself)
  //   ids.used();       // the room was created: forget it, the next start() reserves again
  //   ids.retry();      // "Try again" button
  //   ids.signIn();     // "Sign in" button: opens sign-in, then reserves
  //
  // state: { status, roomId, display, token, message, renewed }
  //   'idle'        nothing asked yet (or used)
  //   'reserving'   show a loading state
  //   'ready'       roomId/display/token are set; renewed is true when this ID
  //                 replaced one whose reservation ran out
  //   'waiting'     a temporary problem; message says what and when it retries.
  //                 Creating the room still works.
  //   'signed-out'  message is "Sign in to get a room ID"
  const RESERVED_SECONDS = 30 * 60;      // when the server does not say how long
  const REQUEST_TIMEOUT_MS = 25000;      // a cold start answers well within this
  const RETRY_SECONDS = [1, 2, 4, 8, 15, 30];

  const newKey = () => (window.crypto && crypto.randomUUID
    ? crypto.randomUUID() : `room-${Date.now()}-${Math.random().toString(36).slice(2)}`);

  // One request. Resolves to {id} or to {problem, retryAfter, answered}:
  // 'signed-out', 'offline', 'network' (no answer), 'busy' (429) or 'server'.
  async function requestId(url, key) {
    if (navigator.onLine === false) return { problem: 'offline' };
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'Idempotency-Key': key },
        body: '{}',
        signal: abort.signal
      });
      const data = await response.json().catch(() => ({}));
      if (response.ok && data.status === 'ok' && data.roomId) {
        const seconds = Number(data.expiresInSeconds) > 0 ? Number(data.expiresInSeconds) : RESERVED_SECONDS;
        return { id: {
          roomId: normalize(data.roomId), display: data.display || format(data.roomId), token: data.token || '',
          seconds, expiresAt: Date.now() + seconds * 1000
        } };
      }
      if (response.status === 401) return { problem: 'signed-out', answered: true };
      return {
        problem: response.status === 429 ? 'busy' : 'server', answered: true,
        retryAfter: Number(data.retryAfter || response.headers.get('Retry-After')) || 0
      };
    } catch (_) {
      return { problem: navigator.onLine === false ? 'offline' : 'network' };
    } finally {
      clearTimeout(timer);
    }
  }

  const PROBLEMS = {
    offline: 'You are offline',
    network: 'The server did not answer',
    busy: 'The server is busy',
    server: 'The server could not reserve an ID'
  };

  function keep(url, { active = () => true, onChange = () => {} } = {}) {
    const EMPTY = { status: 'idle', roomId: '', display: '', token: '', message: '', renewed: false };
    let state = EMPTY;
    let held = null;       // the reservation, while it is usable
    let run = 0;           // a newer request or a stop makes older answers void
    let failures = 0;
    let timer = null;
    let key = '';
    let accountId = '';
    let watching = false;
    let replaced = false;  // the ID shown before ran out, so the next one is new to the user

    const set = next => { state = { ...EMPTY, ...next }; onChange(state); };
    const secondsLeft = () => (held ? (held.expiresAt - Date.now()) / 1000 : 0);
    const isDue = () => secondsLeft() < Math.min(120, held ? held.seconds / 4 : 0);
    const later = (fn, seconds) => { clearTimeout(timer); timer = setTimeout(fn, seconds * 1000); };
    const showHeld = () => set({
      status: 'ready', roomId: held.roomId, display: held.display, token: held.token, renewed: replaced
    });

    async function request() {
      const mine = ++run;
      clearTimeout(timer);
      if (held && secondsLeft() <= 0) expire();
      const replacing = held;
      if (!replacing) set({ status: 'reserving', message: 'Reserving a room ID…' });
      key = key || newKey();
      const result = await requestId(url, key);
      if (mine !== run) return;
      // Without an answer the same key is sent again, so a reservation the
      // server did make is returned instead of a second one.
      if (result.id || result.answered) key = '';
      if (result.id) {
        if (replacing) replaced = true;
        held = result.id;
        failures = 0;
        accountId = signedInId();
        showHeld();
        later(renew, Math.max(5, held.seconds - Math.min(120, held.seconds / 4)));
        return;
      }
      if (result.problem === 'signed-out') {
        held = null;
        set({ status: 'signed-out', message: 'Sign in to get a room ID' });
        return;
      }
      const step = RETRY_SECONDS[Math.min(failures, RETRY_SECONDS.length - 1)];
      const wait = Math.max(1, Math.ceil(result.retryAfter || step * (0.85 + Math.random() * 0.3)));
      failures += 1;
      if (held && secondsLeft() > 5) { later(renew, Math.min(wait, secondsLeft() - 4)); return; }  // still usable
      if (held) expire();
      countDown(result.problem, wait);
    }

    // "Trying again in 4 s": the seconds tick down, then the request is sent.
    function countDown(problem, seconds) {
      const offline = problem === 'offline';
      set({ status: 'waiting', message: offline
        ? `${PROBLEMS.offline}. An ID is reserved when you reconnect.`
        : `${PROBLEMS[problem]}. Trying again in ${seconds} s.` });
      if (offline) return;               // the 'online' event continues
      later(() => {
        if (seconds > 1) countDown(problem, seconds - 1);
        else if (active()) request();
      }, 1);
    }

    function renew() {
      if (active()) request();
      // A closed screen lets the reservation run out; start() notices.
    }

    const signedInId = () => String((window.Auth && Auth.user && Auth.user.id) || '');

    function wake() {
      if (document.hidden || !active()) return;
      if (state.status === 'waiting') request();
      else if (state.status === 'ready' && isDue()) request();
    }

    function dropHeld() { held = null; key = ''; replaced = false; }
    function expire() { held = null; replaced = true; }

    // A room ID belongs to the account that reserved it.
    function onAccount(event) {
      const user = event.detail;
      if (!user) {
        run += 1;
        clearTimeout(timer);
        dropHeld();
        if (state.status !== 'idle') set({ status: 'signed-out', message: 'Sign in to get a room ID' });
        return;
      }
      accountId = accountId || String(user.id || '');
      if (accountId !== String(user.id || '')) { dropHeld(); accountId = String(user.id || ''); }
      if (state.status === 'idle') return;
      if (!active()) { if (!held) set({}); return; }
      if (!held && state.status !== 'reserving') { failures = 0; request(); }
    }

    function watch() {
      if (watching) return;
      watching = true;
      document.addEventListener('visibilitychange', wake);
      window.addEventListener('online', wake);
      window.addEventListener('codeleaf:auth-changed', onAccount);
    }

    return {
      get state() { return state; },
      start() {
        watch();
        if (held && !isDue()) { showHeld(); return; }
        if (state.status === 'reserving') { onChange(state); return; }
        failures = 0;
        request();
      },
      current() {
        return held && secondsLeft() > 5 ? { roomId: held.roomId, token: held.token } : { roomId: '', token: '' };
      },
      used() {
        run += 1;
        clearTimeout(timer);
        dropHeld();
        set({});
      },
      retry() { failures = 0; request(); },
      signIn() {
        const reserveNow = () => { if (state.status !== 'ready' && state.status !== 'reserving') { failures = 0; request(); } };
        if (!window.Auth) return;
        // A user is still shown but the server refused: the session ran out.
        if (Auth.user) Auth.open(reserveNow); else Auth.require(reserveNow);
      }
    };
  }

  // A single reservation, for callers without a screen to keep up to date.
  // Resolves to { roomId, display, token }, or null when signed out or after
  // several failed tries. Forms should use keep().
  async function reserve(url, onStep) {
    let key = newKey();
    for (let attempt = 0; attempt < 4; attempt++) {
      if (onStep) onStep({ type: 'progress', percent: 5, stage: 'reserve', label: 'Reserving a room ID…', detail: 'Looking for a free room ID' });
      const result = await requestId(url, key);
      if (result.id) return { roomId: result.id.roomId, display: result.id.display, token: result.id.token };
      if (result.problem === 'signed-out') return null;
      if (result.answered) key = newKey();
      await new Promise(resolve => setTimeout(resolve, (result.retryAfter || RETRY_SECONDS[attempt]) * 1000));
    }
    return null;
  }

  return { normalize, format, isValid, formatInput, inviteUrl, keep, reserve };
})();

;
/* js/features/walkthrough.js */
/* First-use guide for the main CodeLeaf workflows. */
const CodeLeafWalkthrough = (() => {
  const STORAGE_KEY = 'codeleaf_walkthrough_v1';
  const steps = [
    {
      eyebrow: '01 / Workspace',
      title: 'A focused place to build and run',
      description: 'Sign in and enter the workspace to write code, explore data, and run experiments in one place.',
      points: [
        'Create and organize files, switch between editor tabs, and use language-aware editing tools.',
        'Run supported programming languages in the workspace, inspect output in the console, and keep useful snippets close by.',
        'Use the Explorer, search, command palette, and settings to shape your daily workflow.'
      ],
      actionLabel: 'Open workspace',
      action: () => showView('ide')
    },
    {
      eyebrow: '02 / Data',
      title: 'Work with MongoDB and SQL data',
      description: 'Connect your data workflow to the query surface that fits the task, then inspect results without leaving the application.',
      points: [
        'Write MongoDB queries and inspect collections and schema details.',
        'Use SQL tools for relational data and see query results in the workspace console.',
        'Review query history and reuse saved snippets as you iterate.'
      ]
    },
    {
      eyebrow: '03 / Assessments',
      title: 'Create, host, and take exams',
      description: 'The Exam Portal supports both the mentor’s assessment workflow and the student’s participation flow.',
      points: [
        'Mentors create a room, prepare question papers, attach datasets or question media, and manage a live session.',
        'Students join with their room and identity details, answer questions, run coding examples, and submit work.',
        'Question types include programming, MongoDB/SQL queries, and multiple choice; available features depend on the room configuration.'
      ],
      actionLabel: 'Open exam portal',
      action: () => window.ExamPortal?.showRoleSelection()
    },
    {
      eyebrow: '04 / Meetings',
      title: 'Collaborate in a live meeting',
      description: 'Start or join a meeting to communicate and work together while keeping your workspace nearby.',
      points: [
        'Use the meeting room for live audio/video conversations and participant coordination.',
        'Share the workspace context with collaborators and follow shared editor activity where available.',
        'Use meeting chat and the in-call controls to stay aligned during a session.'
      ],
      actionLabel: 'Open meetings',
      action: () => window.MeetingRoom?.toggleMeeting()
    },
    {
      eyebrow: '05 / AI & productivity',
      title: 'Move from a question to a clearer next step',
      description: 'CodeLeaf includes assistance and organization tools that help you understand and refine your work.',
      points: [
        'Open the CodeLeaf AI assistant for code review, explanations, and optimization prompts.',
        'Use snippets, search, and history to find previous work and repeat common tasks.',
        'Adjust editor and execution preferences from settings.'
      ]
    },
    {
      eyebrow: '06 / Your next step',
      title: 'Choose a workflow and get started',
      description: 'Whether you are learning, building, teaching, or collaborating, start with one surface and return to the guide whenever you need it.',
      points: [
        'Build or practice in the workspace.',
        'Host or join an assessment through the Exam Portal.',
        'Start a meeting when you want to collaborate live.'
      ],
      actionLabel: 'Enter workspace',
      action: () => showView('ide')
    }
  ];

  let currentStep = 0;
  let returnFocus = null;

  function element(id) { return document.getElementById(id); }

  function completedForCurrentAccount() {
    try {
      const key = typeof accountStorageKey === 'function'
        ? accountStorageKey(STORAGE_KEY)
        : `${STORAGE_KEY}:${window.Auth?.user?.id || 'guest'}`;
      return localStorage.getItem(key) === 'done';
    } catch (error) {
      console.warn('Unable to read walkthrough preference:', error);
      return false;
    }
  }

  function markCompleted() {
    try {
      const key = typeof accountStorageKey === 'function'
        ? accountStorageKey(STORAGE_KEY)
        : `${STORAGE_KEY}:${window.Auth?.user?.id || 'guest'}`;
      localStorage.setItem(key, 'done');
    } catch (error) {
      console.warn('Unable to save walkthrough preference:', error);
    }
  }

  function render() {
    const step = steps[currentStep];
    element('walkthrough-eyebrow').textContent = step.eyebrow;
    element('walkthrough-title').textContent = step.title;
    element('walkthrough-description').textContent = step.description;
    element('walkthrough-step-count').textContent = `Step ${currentStep + 1} of ${steps.length}`;

    const points = element('walkthrough-points');
    points.replaceChildren(...step.points.map(text => {
      const item = document.createElement('li');
      item.textContent = text;
      return item;
    }));

    const progress = element('walkthrough-progress');
    progress.replaceChildren(...steps.map((_, index) => {
      const marker = document.createElement('span');
      if (index <= currentStep) marker.classList.add('active');
      return marker;
    }));

    element('walkthrough-back').disabled = currentStep === 0;
    element('walkthrough-next').textContent = currentStep === steps.length - 1 ? 'Finish' : 'Next';
    const action = element('walkthrough-step-action');
    action.hidden = !step.actionLabel;
    action.textContent = step.actionLabel || '';
  }

  function close(markDone = true) {
    const overlay = element('codeleaf-walkthrough');
    if (!overlay || overlay.hidden) return;
    overlay.hidden = true;
    document.body.classList.remove('walkthrough-open');
    if (markDone) markCompleted();
    returnFocus?.focus?.();
  }

  function open() {
    const overlay = element('codeleaf-walkthrough');
    if (!overlay) return;
    returnFocus = document.activeElement;
    currentStep = 0;
    render();
    overlay.hidden = false;
    document.body.classList.add('walkthrough-open');
    element('walkthrough-close').focus();
  }

  function openAfterSignup() {
    if (completedForCurrentAccount()) return;
    window.setTimeout(() => {
      if (!completedForCurrentAccount()) open();
    }, 250);
  }

  function initialize() {
    element('walkthrough-close')?.addEventListener('click', () => close());
    element('walkthrough-skip')?.addEventListener('click', () => close());
    element('walkthrough-back')?.addEventListener('click', () => {
      if (currentStep > 0) { currentStep -= 1; render(); }
    });
    element('walkthrough-next')?.addEventListener('click', () => {
      if (currentStep < steps.length - 1) {
        currentStep += 1;
        render();
      } else {
        close();
      }
    });
    element('walkthrough-step-action')?.addEventListener('click', () => {
      const action = steps[currentStep].action;
      close();
      action?.();
    });
    element('codeleaf-walkthrough')?.addEventListener('click', event => {
      if (event.target === element('codeleaf-walkthrough')) close();
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !element('codeleaf-walkthrough')?.hidden) close();
    });
    window.addEventListener('codeleaf:account-created', openAfterSignup);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize, { once: true });
  } else {
    initialize();
  }

  return { open };
})();

window.CodeLeafWalkthrough = CodeLeafWalkthrough;

;
/* js/ui/panels.js */
// ═══════════════════════════════════════════════════════════════════
// SIDE PANEL TOGGLES
// ═══════════════════════════════════════════════════════════════════
function setSidePanel(name) {
  S.sidePanel = name;
  const panels = ['files', 'db', 'history', 'snippets', 'search', 'resources'];
  panels.forEach(p => {
    const isAct = p === name;
    const panel = document.getElementById(`panel-${p}`);
    if (panel) panel.classList.toggle('active', isAct);
    const act = document.getElementById(`act-${p}`);
    if (act) act.classList.toggle('active', isAct);
  });
  
  // Uncheck welcome page active state
  const actWelcome = document.getElementById('act-welcome');
  if (actWelcome) actWelcome.classList.remove('active');
  
  // Update header title
  const title = PANEL_TITLES[name] || "Explorer";
  const titleEl = document.getElementById('sidebar-title');
  if (titleEl) titleEl.textContent = title;
  
  // Force show sidebar if collapsed
  if (!S.sidebarOpen) {
    toggleSidebar();
  }
  
  // Switch view to editor/ide when clicking other sidebar panels
  if (S.view !== 'ide') {
    showView('ide');
  }
  
  if (name === 'history') {
    renderHistoryPanel();
  }
  if (name === 'search') {
    initWorkspaceSearch();
  }
}

function toggleSidebar() {
  S.sidebarOpen = !S.sidebarOpen;
  document.getElementById('sidebar').style.display = S.sidebarOpen ? 'flex' : 'none';
  document.getElementById('resizer').style.display = S.sidebarOpen ? 'block' : 'none';
  setTimeout(() => editor.refresh(), 50);
}

function toggleInspector() {
  if (!/\.(sql|mongo)$/i.test(String(S.activeFile || ''))) return;
  S.inspectorOpen = !S.inspectorOpen;
  const inspector = document.getElementById('inspector');
  if (inspector) inspector.style.display = S.inspectorOpen ? 'flex' : 'none';
  const btn = document.getElementById('btn-toggle-inspector');
  if (btn) {
    if (S.inspectorOpen) {
      btn.classList.add('active');
    } else {
      btn.classList.remove('active');
    }
  }
  setTimeout(() => { if (editor) editor.refresh(); }, 50);
}

function toggleDbRoot() {
  S.dbRootOpen = !S.dbRootOpen;
  document.getElementById('coll-list').style.display = S.dbRootOpen ? 'block' : 'none';
  document.getElementById('db-root-arrow').textContent = S.dbRootOpen ? '▼' : '▶';
}

function toggleFileSection() {
  S.filesOpen = !S.filesOpen;
  document.getElementById('file-section').classList.toggle('collapsed', !S.filesOpen);
}

// ═══════════════════════════════════════════════════════════════════
// WINDOW & MENU ACTIONS
// ═══════════════════════════════════════════════════════════════════
function toggleMenu(el) {
  event.stopPropagation();
  const wasOpen = el.classList.contains('open');
  closeMenus();
  if (!wasOpen) el.classList.add('open');
}

function closeMenus() {
  document.querySelectorAll('.wmenu.open').forEach(m => m.classList.remove('open'));
}

function formatQuery() {
  // Mock layout query formatter
  const val = editor.getValue();
  // Simply trim and fix tabs/spaces layout
  editor.setValue(val.trim());
}

// ═══════════════════════════════════════════════════════════════════
// SCHEMA OVERLAY MODAL (Fields + Relationships)
// ═══════════════════════════════════════════════════════════════════
function openModal(id) {
  document.getElementById(id).classList.add('open');
  if (id === 'schema-modal') {
    updateSchemaModal(S.activeCollection);
  } else if (id === 'settings-modal') {
    loadSettingsFromLocalStorage();
  }
}

function closeModal(id) {
  document.getElementById(id).classList.remove('open');
}

function closeAllModals() {
  document.querySelectorAll('.modal-bg').forEach(el => el.classList.remove('open'));
}

function setModalTab(tab) {
  ['fields', 'rels'].forEach(t => {
    document.getElementById(`modal-tab-${t}`).classList.toggle('active', t === tab);
    document.getElementById(`modal-${t}-view`).style.display = t === tab ? 'block' : 'none';
  });
}

function updateSchemaModal(collName) {
  document.getElementById('schema-coll-name').textContent = collName;
  const coll = S.collections.find(c => c.name === collName);
  document.getElementById('schema-coll-count').textContent = coll ? `${coll.count} documents` : '';
  
  fetchAPI(`/api/schema/${collName}`).then(d => {
    const tbody = document.getElementById('schema-tbody');
    tbody.innerHTML = Object.entries(d.schema || {}).map(([field, types], i) => `
      <tr>
        <td class="td-num">${i + 1}</td>
        <td class="td-field">${esc(field)}</td>
        <td class="td-type">${types.join('|')}</td>
        <td class="td-sample">${esc(getSampleValue(field, collName))}</td>
      </tr>
    `).join('');
  });
}

function getSampleValue(field, coll) {
  const samples = {
    '_id': '{"$oid": "603f7e2b..."}',
    'userId': '"usr_1001"',
    'orderId': '"ord_5001"',
    'shipmentId': '"shp_3001"',
    'sku': '"prod_9001"',
    'amount': '250',
    'totalAmount': '91.98',
    'status': '"PAID"',
    'qty': '2',
    'unitPrice': '45.99',
    'name': '"Ava Mitchell"',
    'email': '"ava.mitchell@example.com"',
    'demographics.age': '29',
    'demographics.gender': '"Female"',
    'payment.method': '"CREDIT_CARD"',
    'payment.status': '"PAID"'
  };
  return samples[field] || samples[field.split('.').pop()] || '—';
}

// ═══════════════════════════════════════════════════════════════════
// COMMAND PALETTE
// ═══════════════════════════════════════════════════════════════════
const CMDS = [
  // execution.js is loaded after this module; resolve the handler lazily.
  { icon: '▶', label: 'Run MongoDB Query', key: 'Ctrl+Enter', action: () => runQuery() },
  { icon: '🎯', label: 'Open Exam Portal (Mentor & Student)', action: () => window.ExamPortal && window.ExamPortal.showRoleSelection() },
  { icon: '📁', label: 'Toggle Side Explorer Panel', key: 'Ctrl+B', action: toggleSidebar },
  { icon: '📺', label: 'Toggle Console/Terminal Panel', action: toggleConsole },
  // workspace.js is loaded after this module; resolve the handler lazily.
  { icon: '📄', label: 'Create New Query File', key: 'Ctrl+N', action: () => createNewQueryFile() },
  { icon: '💾', label: 'Save Current File changes', key: 'Ctrl+S', action: () => saveQuery() },
  { icon: '⛁', label: 'Open Schema ER Details Dialog', key: 'F1', action: () => openModal('schema-modal') },
  { icon: '🗑', label: 'Clear Result Console Panels', action: () => clearConsole() },
  { icon: '🔍', label: 'Toggle Right Inspector Widget', action: toggleInspector },
  { icon: '🏠', label: 'Go to Welcome Screen Dashboard', action: () => showView('intro') }
];

function openPalette() {
  document.getElementById('palette').classList.add('open');
  document.getElementById('palette-input').value = '';
  renderPalette('');
  document.getElementById('palette-input').focus();
}

function closePalette() {
  document.getElementById('palette').classList.remove('open');
}

function renderPalette(q) {
  const filtered = CMDS.filter(c => c.label.toLowerCase().includes(q.toLowerCase()));
  const container = document.getElementById('palette-list');
  
  container.innerHTML = filtered.map((c, i) => `
    <div class="p-item ${i === 0 ? 'sel' : ''}" onclick="executePaletteCommand(${i})">
      <span class="p-icon">${c.icon}</span>
      <span>${esc(c.label)}</span>
      ${c.key ? `<span class="p-key">${c.key}</span>` : ''}
    </div>
  `).join('');
  
  // Save commands list on window scope for invocation
  window._filteredCmds = filtered;
}

function executePaletteCommand(idx) {
  const cmd = window._filteredCmds[idx];
  if (cmd) {
    cmd.action();
    closePalette();
  }
}

// ═══════════════════════════════════════════════════════════════════
// SIDEBAR RESIZER INTERACTIVE
// ═══════════════════════════════════════════════════════════════════
function initResizer() {
  const handle = document.getElementById('resizer');
  const sidebar = document.getElementById('sidebar');
  let dragging = false, startX = 0, startW = 0;
  
  handle.addEventListener('mousedown', e => {
    dragging = true;
    startX = e.clientX;
    startW = sidebar.offsetWidth;
    handle.classList.add('dragging');
    document.body.style.userSelect = 'none';
  });
  
  document.addEventListener('mousemove', e => {
    if (!dragging) return;
    const w = Math.max(160, Math.min(420, startW + e.clientX - startX));
    sidebar.style.width = w + 'px';
  });
  
  document.addEventListener('mouseup', () => {
    if (dragging) {
      dragging = false;
      handle.classList.remove('dragging');
      document.body.style.userSelect = '';
      editor.refresh();
    }
  });
}

function initConsoleResizer() {
  const handle = document.getElementById('console-resizer');
  const consoleEl = document.getElementById('console');
  if (!handle || !consoleEl) return;
  
  let dragging = false, startY = 0, startH = 0;
  
  handle.addEventListener('mousedown', e => {
    dragging = true;
    startY = e.clientY;
    startH = consoleEl.offsetHeight;
    document.body.style.userSelect = 'none';
  });
  
  document.addEventListener('mousemove', e => {
    if (!dragging) return;
    const dy = startY - e.clientY; // upwards drag increases height
    let h = startH + dy;
    
    // Dragging below the header height closes the console completely
    // (no leftover strip); the last real height is restored on reopen.
    if (h < 60) {
      h = 0;
    } else {
      h = Math.min(window.innerHeight * 0.8, h);
    }
    
    consoleEl.style.height = h + 'px';
    
    if (h === 0) {
      if (startH >= 60) S.consoleHeight = startH;
      consoleEl.style.display = 'none';
      handle.style.display = 'none';
      const btn = document.getElementById('btn-toggle-console');
      if (btn) btn.classList.remove('active');
      dragging = false;
      document.body.style.userSelect = '';
    } else {
      consoleEl.style.display = 'flex';
      handle.style.display = 'block';
      const btn = document.getElementById('btn-toggle-console');
      if (btn) btn.classList.add('active');
    }
  });
  
  document.addEventListener('mouseup', () => {
    if (dragging) {
      dragging = false;
      document.body.style.userSelect = '';
      if (editor) editor.refresh();
    }
  });
}

// Single place that opens or closes the workspace console. Closing hides the
// console and its resize handle completely.
function setConsoleOpen(open) {
  const consoleEl = document.getElementById('console');
  if (!consoleEl) return;
  const isOpen = consoleEl.style.display !== 'none' && consoleEl.offsetHeight > 10;
  if (Boolean(open) !== isOpen) toggleConsole(true);
}

function toggleConsole(force) {
  if (!S.activeFile && force !== true) return;
  if (S.activeFile && typeof isRunnableWorkspaceFile === 'function' && !isRunnableWorkspaceFile(S.activeFile)) return;
  const consoleEl = document.getElementById('console');
  const resizer = document.getElementById('console-resizer');
  if (!consoleEl) return;

  const isOpen = consoleEl.style.display !== 'none' && consoleEl.offsetHeight > 10;
  
  if (isOpen) {
    // Save current height if it's valid
    const currentH = consoleEl.offsetHeight;
    if (currentH > 20) {
      S.consoleHeight = currentH;
    }
    consoleEl.style.display = 'none';
    if (resizer) resizer.style.display = 'none';
    const btn = document.getElementById('btn-toggle-console');
    if (btn) btn.classList.remove('active');
  } else {
    consoleEl.style.display = 'flex';
    if (resizer) resizer.style.display = 'block';
    const targetH = Math.max(120, S.consoleHeight || 220);
    consoleEl.style.height = targetH + 'px';
    const btn = document.getElementById('btn-toggle-console');
    if (btn) btn.classList.add('active');
    setTimeout(() => { if (editor) editor.refresh(); }, 50);
  }
}


// Ctrl+` (Cmd+` on macOS) toggles the workspace console, as in VS Code.
document.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key === '`') {
    const examPanel = document.getElementById('exam-student-exam-panel');
    if (examPanel && examPanel.classList.contains('active')) {
      window.ExamPortal?.student?.toggleConsole?.();
    } else {
      toggleConsole();
    }
    event.preventDefault();
  }
});

;
/* js/ui/sidebar.js */
// ═══════════════════════════════════════════════════════════════════
// DATABASE TREE RENDERER
// ═══════════════════════════════════════════════════════════════════
const SVG_COLLECTION_ICON = `<svg viewBox="0 0 16 16" width="13" height="13" style="margin-right:6px;flex-shrink:0" fill="#a7a7a7"><path d="M2 3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V3zm2 1v2h8V4H4zm0 3v2h8V7H4zm0 3v2h8v-2H4z"/></svg>`;

function renderDbTree() {
  const container = document.getElementById('coll-list');
  container.innerHTML = S.collections.map(c => `
    <div class="tree-item ${c.name === S.activeCollection ? 'active' : ''}" 
         onclick="setActiveCollection('${c.name}')"
         style="display: flex; align-items: center; justify-content: space-between; padding-right: 8px;">
      <div style="display: flex; align-items: center; min-width: 0; flex: 1;">
        ${SVG_COLLECTION_ICON}
        <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">${c.name}</span>
        ${c.isCustom ? '<span class="custom-badge">custom</span>' : ''}
      </div>
      <div style="display: flex; align-items: center; gap: 6px;">
        <span class="tree-badge">${c.count}</span>
        ${c.isCustom ? `<span class="delete-custom-btn" title="Delete dataset" onclick="deleteCustomCollection(event, '${c.name}')" style="font-weight: bold; cursor: pointer; color: var(--text3); font-size: 13px; padding: 2px;">×</span>` : ''}
      </div>
    </div>
  `).join('');
  container.style.display = S.dbRootOpen ? 'block' : 'none';
  renderInspectorCollectionSelector();
}

function renderInspectorCollectionSelector() {
  const select = document.getElementById('insp-collection-select');
  if (!select) return;
  const selected = S.activeCollection || '';
  select.innerHTML = `<option value="">Select collection</option>` + S.collections
    .map(collection => `<option value="${esc(collection.name)}">${esc(collection.name)}${collection.isCustom ? ' · custom' : ''}</option>`)
    .join('');
  select.value = selected;
}

function selectInspectorCollection(name) {
  if (!name) return;
  const collection = S.collections.find(item => item.name === name);
  if (!collection) return;
  S.activeCollection = name;
  const collectionLabel = document.getElementById('sb-coll');
  if (collectionLabel) collectionLabel.textContent = name;
  renderDbTree();
  loadSchema(name);
}

function deleteCustomCollection(event, name) {
  event.stopPropagation();
  if (!confirm(`Are you sure you want to delete the custom dataset "${name}"?`)) {
    return;
  }
  const customCollsMap = JSON.parse(localStorage.getItem(accountStorageKey('mongosandbox_custom_collections')) || '{}');
  delete customCollsMap[name];
  localStorage.setItem(accountStorageKey('mongosandbox_custom_collections'), JSON.stringify(customCollsMap));
  
  if (S.activeCollection === name) {
    S.activeCollection = null;
  }
  loadCollections();
}

function uploadCustomDataset(event) {
  const file = event.target.files[0];
  if (!file) return;
  
  const reader = new FileReader();
  reader.onload = function(e) {
    try {
      const rawData = JSON.parse(e.target.result);
      let docs = [];
      if (Array.isArray(rawData)) {
        docs = rawData;
      } else if (rawData && typeof rawData === 'object') {
        docs = [rawData];
      } else {
        throw new Error("Dataset JSON must be a list of objects or a single object.");
      }
      
      let defaultName = file.name.replace(/\.[^/.]+$/, "").replace(/[^a-zA-Z0-9_]/g, "_");
      let collName = prompt("Enter a name for this custom collection:", defaultName);
      if (!collName) return;
      collName = collName.trim();
      if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(collName)) {
        alert("Invalid collection name. Use alphanumeric characters and underscores only, starting with a letter or underscore.");
        return;
      }
      
      const defaults = ['elite', 'users', 'orders', 'inventory', 'shipments', 'transactions'];
      if (defaults.includes(collName)) {
        alert(`Collection name "${collName}" is reserved for default datasets. Please use another name.`);
        return;
      }
      
      const customCollsMap = JSON.parse(localStorage.getItem(accountStorageKey('mongosandbox_custom_collections')) || '{}');
      customCollsMap[collName] = docs;
      localStorage.setItem(accountStorageKey('mongosandbox_custom_collections'), JSON.stringify(customCollsMap));
      
      loadCollections();
      setActiveCollection(collName);
      
      event.target.value = '';
      alert(`Collection "${collName}" (${docs.length} documents) successfully loaded into local in-memory sandbox!`);
    } catch(err) {
      alert("Failed to parse JSON file: " + err.message);
      event.target.value = '';
    }
  };
  reader.readAsText(file);
}

function getCustomCollectionSchema(docs) {
  const schema = {};
  
  function getTypeName(val) {
    if (val === null) return "Null";
    if (typeof val === "boolean") return "Boolean";
    if (typeof val === "number") return Number.isInteger(val) ? "Int32" : "Double";
    if (typeof val === "string") return "String";
    if (val instanceof Date) return "Date";
    if (Array.isArray(val)) return "Array";
    if (typeof val === "object") {
      if (val.$oid) return "ObjectId";
      if (val.$date) return "Date";
      return "Object";
    }
    return typeof val;
  }

  function extract(obj, prefix) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj) || obj.$oid || obj.$date) return;
    for (const [key, val] of Object.entries(obj)) {
      const fieldName = prefix ? `${prefix}.${key}` : key;
      const type = getTypeName(val);
      if (!schema[fieldName]) {
        schema[fieldName] = new Set();
      }
      schema[fieldName].add(type);
      if (val && typeof val === 'object' && !Array.isArray(val) && !val.$oid && !val.$date) {
        extract(val, fieldName);
      }
    }
  }

  docs.slice(0, 100).forEach(doc => extract(doc, ''));
  
  const result = {};
  for (const [field, typeSet] of Object.entries(schema)) {
    result[field] = Array.from(typeSet).sort();
  }
  return result;
}

function filterCollections(q) {
  document.querySelectorAll('.tree-item').forEach(el => {
    el.style.display = el.textContent.toLowerCase().includes(q.toLowerCase()) ? '' : 'none';
  });
}

function setActiveCollection(name) {
  S.activeCollection = name;
  document.getElementById('sb-coll').textContent = name;

  renderDbTree();
  loadSchema(name);
  openCollectionPreview(name);
}

function selectDatabaseRoot() {
  S.activeCollection = null;
  S.dbRootOpen = true;
  const rootArrow = document.getElementById('db-root-arrow');
  if (rootArrow) rootArrow.textContent = '▼';
  const collectionLabel = document.getElementById('sb-coll');
  if (collectionLabel) collectionLabel.textContent = 'practice_db';
  renderDbTree();
  openDatabasePreview();
}

function openDatabasePreview() {
  const previewPath = '.codeleaf/database/practice_db.json';
  let previewFile = S.files.find(file => file.path === previewPath);
  if (!previewFile) {
    previewFile = {
      name: 'practice_db.json',
      path: previewPath,
      type: 'file',
      content: '',
      isDatabasePreview: true,
    };
    S.files.push(previewFile);
  }

  previewFile.content = JSON.stringify({
    database: 'practice_db',
    collectionCount: S.collections.length,
    collections: S.collections.map(collection => ({
      name: collection.name,
      documentCount: collection.count,
      custom: Boolean(collection.isCustom),
    })),
  }, null, 2);

  openFileInTab(previewPath);
}

async function openCollectionPreview(name) {
  let documents = [];
  const customCollsMap = JSON.parse(localStorage.getItem(accountStorageKey('mongosandbox_custom_collections')) || '{}');

  if (Object.prototype.hasOwnProperty.call(customCollsMap, name)) {
    documents = Array.isArray(customCollsMap[name]) ? customCollsMap[name] : [];
  } else {
    try {
      const response = await fetchAPI(`/api/sample/${encodeURIComponent(name)}?limit=100`);
      documents = Array.isArray(response.documents) ? response.documents : [];
    } catch (error) {
      logOutput(`[error] Could not load ${name}: ${error.message || error}`);
      return;
    }
  }

  if (S.activeCollection !== name) return;

  const previewPath = `.codeleaf/database/${name}.json`;
  let previewFile = S.files.find(file => file.path === previewPath);
  if (!previewFile) {
    previewFile = {
      name: `${name}.json`,
      path: previewPath,
      type: 'file',
      content: '',
      isDatabasePreview: true,
    };
    S.files.push(previewFile);
  }

  previewFile.content = JSON.stringify({
    database: 'practice_db',
    collection: name,
    documentCount: documents.length,
    documents,
  }, null, 2);

  openFileInTab(previewPath);
}

// ═══════════════════════════════════════════════════════════════════
// SCHEMA INSPECTOR
// ═══════════════════════════════════════════════════════════════════
function loadSchema(coll) {
  if (!coll) return;
  const collObj = S.collections.find(c => c.name === coll);
  if (collObj && collObj.isCustom) {
  const customCollsMap = JSON.parse(localStorage.getItem(accountStorageKey('mongosandbox_custom_collections')) || '{}');
    const docs = customCollsMap[coll] || [];
    const schema = getCustomCollectionSchema(docs);
    renderInspector(coll, schema, docs.length);
  } else {
    fetchAPI(`/api/schema/${coll}`).then(d => {
      renderInspector(coll, d.schema, d.count);
    });
  }
}

function renderInspector(coll, schema, count) {
  const container = document.getElementById('insp-body');
  const rels = RELATIONS[coll] || [];
  
  let html = `
    <div class="insp-coll-name">${coll}</div>
    <div class="insp-coll-sub">collection · ${count} documents</div>
    <div class="insp-section">Fields Schema</div>
  `;
  
  for (const [field, types] of Object.entries(schema || {}).slice(0, 16)) {
    html += `
      <div class="insp-row">
        <span class="insp-field">${esc(field)}</span>
        <span class="insp-type">${types.join('|')}</span>
      </div>
    `;
  }
  
  if (rels.length) {
    html += `<div class="insp-section">Outbound Joins</div>`;
    for (const r of rels) {
      html += `
        <div class="insp-row" title="${esc(r.desc)}">
          <span class="insp-field">${esc(r.field)}</span>
          <span class="insp-type" style="color:var(--purple)">→ ${esc(r.to)}</span>
        </div>
      `;
    }
  }
  
  container.innerHTML = html;
}

// ═══════════════════════════════════════════════════════════════════
// SNIPPETS TREE RENDERER
// ═══════════════════════════════════════════════════════════════════
function renderSnippetTree() {
  const container = document.getElementById('snip-tree');
  let html = '';
  
  for (const [cat, snips] of Object.entries(S.snippets)) {
    html += `
      <div class="snip-cat" id="scat-${escId(cat)}">
        <div class="snip-cat-hdr" onclick="toggleSnippetCat('scat-${escId(cat)}')">
          <span class="arrow">▼</span>
          <span class="snip-cat-icon">📁</span>
          <span>${esc(cat)}</span>
        </div>
        <div class="snip-items">
    `;
    for (const s of snips) {
      html += `
        <div class="snip-item" title="${esc(s.description)}" onclick="insertSnippet(${JSON.stringify(s.body).replace(/"/g, '&quot;')})">
          <span class="snip-item-icon">◈</span>
          <span>${esc(s.name)}</span>
        </div>
      `;
    }
    html += `</div></div>`;
  }
  container.innerHTML = html;
}

function toggleSnippetCat(id) {
  const el = document.getElementById(id);
  if (el) el.classList.toggle('collapsed');
}

function filterSnippets(q) {
  document.querySelectorAll('.snip-item').forEach(el => {
    el.style.display = el.textContent.toLowerCase().includes(q.toLowerCase()) ? '' : 'none';
  });
}

function insertSnippet(body) {
  editor.replaceSelection(body);
  editor.focus();
}

;
/* js/ui/views.js */
// ═══════════════════════════════════════════════════════════════════
// VIEWS SWITCHING
// ═══════════════════════════════════════════════════════════════════
function showView(name) {
  if (name === 'intro' && document.body.classList.contains('workspace-content-active') && typeof closeWorkspaceContent === 'function') {
    closeWorkspaceContent({ restore: false });
  }
  // Browsing the workspace is public. Authentication is enforced at the
  // protected actions: execution, persistence, room creation/joining, and
  // exam submission.
  S.view = name;
  const ide = document.getElementById('ide-panel');
  const intro = document.getElementById('intro-panel');
  const titlebar = document.getElementById('titlebar');
  const statusbar = document.getElementById('statusbar');
  if (name === 'intro') {
    ide.style.display = 'none';
    intro.classList.add('active');
    // The welcome page is a focused landing screen; keep workspace panels
    // closed so the explorer never remains visible beside it.
    S.sidebarOpen = false;
    const sidebar = document.getElementById('sidebar');
    const resizer = document.getElementById('resizer');
    if (sidebar) sidebar.style.display = 'none';
    if (resizer) resizer.style.display = 'none';
    if (titlebar) titlebar.style.display = 'none';
    if (statusbar) statusbar.style.display = 'none';
    
    // Set welcome icon active, others inactive
    const actWelcome = document.getElementById('act-welcome');
    if (actWelcome) actWelcome.classList.add('active');
    ['files', 'db', 'history', 'snippets', 'search', 'resources'].forEach(p => {
      const actBtn = document.getElementById(`act-${p}`);
      if (actBtn) actBtn.classList.remove('active');
    });
  } else {
    intro.classList.remove('active');
    ide.style.display = 'flex';
    if (titlebar) titlebar.style.display = 'flex';
    if (statusbar) statusbar.style.display = 'flex';
    loadExplorerData();
    
    // Set current side panel button to active
    const actWelcome2 = document.getElementById('act-welcome');
    if (actWelcome2) actWelcome2.classList.remove('active');
    const actSide = document.getElementById(`act-${S.sidePanel}`);
    if (actSide) actSide.classList.add('active');

    if (typeof updateWorkspaceEmptyState === 'function') updateWorkspaceEmptyState();
    
    setTimeout(() => {
      if (editor) editor.refresh();
      if (S.activeFile && editor) editor.focus();
    }, 50);
  }
}

;
/* js/ui/embedded_icons.js */
// Auto-generated from the local official SVG assets; no runtime asset requests.
window.CODEXA_EMBEDDED_ICONS = {"icons/codicons/new-file.svg":"<svg width=\"16\" height=\"16\" viewBox=\"0 0 16 16\" xmlns=\"http://www.w3.org/2000/svg\" fill=\"currentColor\"><path d=\"M5 14C4.448 14 4 13.552 4 13V3C4 2.448 4.448 2 5 2H8V4.5C8 5.328 8.672 6 9.5 6H12V6.025C12.344 6.056 12.677 6.121 13 6.213V5.414C13 5.016 12.842 4.635 12.561 4.353L9.647 1.439C9.366 1.158 8.984 1 8.586 1H5C3.895 1 3 1.895 3 3V13C3 14.105 3.895 15 5 15H7.261C7.008 14.693 6.791 14.357 6.607 14H5ZM9 2.207L11.793 5H9.5C9.224 5 9 4.776 9 4.5V2.207ZM11.5 7C9.015 7 7 9.015 7 11.5C7 13.985 9.015 16 11.5 16C13.985 16 16 13.985 16 11.5C16 9.015 13.985 7 11.5 7ZM14 12H12V14C12 14.276 11.776 14.5 11.5 14.5C11.224 14.5 11 14.276 11 14V12H9C8.724 12 8.5 11.776 8.5 11.5C8.5 11.224 8.724 11 9 11H11V9C11 8.724 11.224 8.5 11.5 8.5C11.776 8.5 12 8.724 12 9V11H14C14.276 11 14.5 11.224 14.5 11.5C14.5 11.776 14.276 12 14 12Z\"/></svg>","icons/codicons/new-folder.svg":"<svg width=\"16\" height=\"16\" viewBox=\"0 0 16 16\" xmlns=\"http://www.w3.org/2000/svg\" fill=\"currentColor\"><path d=\"M2 4.5V6H5.58579C5.71839 6 5.84557 5.94732 5.93934 5.85355L7.29289 4.5L5.93934 3.14645C5.84557 3.05268 5.71839 3 5.58579 3H3.5C2.67157 3 2 3.67157 2 4.5ZM1 4.5C1 3.11929 2.11929 2 3.5 2H5.58579C5.98361 2 6.36514 2.15804 6.64645 2.43934L8.20711 4H12.5C13.8807 4 15 5.11929 15 6.5V7.25716C14.6929 7.00353 14.3578 6.78261 14 6.59971V6.5C14 5.67157 13.3284 5 12.5 5H8.20711L6.64645 6.56066C6.36514 6.84197 5.98361 7 5.58579 7H2V11.5C2 12.3284 2.67157 13 3.5 13H6.20703C6.30564 13.3486 6.43777 13.6832 6.59971 14H3.5C2.11929 14 1 12.8807 1 11.5V4.5ZM16 11.5C16 13.9853 13.9853 16 11.5 16C9.01472 16 7 13.9853 7 11.5C7 9.01472 9.01472 7 11.5 7C13.9853 7 16 9.01472 16 11.5ZM12 9C12 8.72386 11.7761 8.5 11.5 8.5C11.2239 8.5 11 8.72386 11 9V11H9C8.72386 11 8.5 11.2239 8.5 11.5C8.5 11.7761 8.72386 12 9 12H11V14C11 14.2761 11.2239 14.5 11.5 14.5C11.7761 14.5 12 14.2761 12 14V12H14C14.2761 12 14.5 11.7761 14.5 11.5C14.5 11.2239 14.2761 11 14 11H12V9Z\"/></svg>","icons/codicons/refresh.svg":"<svg width=\"16\" height=\"16\" viewBox=\"0 0 16 16\" xmlns=\"http://www.w3.org/2000/svg\" fill=\"currentColor\"><path d=\"M3 8C3 5.23858 5.23858 3 8 3C9.63527 3 11.0878 3.78495 12.0005 5H10C9.72386 5 9.5 5.22386 9.5 5.5C9.5 5.77614 9.72386 6 10 6H12.8904C12.8973 6.00014 12.9041 6.00014 12.911 6H13C13.2761 6 13.5 5.77614 13.5 5.5V2.5C13.5 2.22386 13.2761 2 13 2C12.7239 2 12.5 2.22386 12.5 2.5V4.03138C11.4009 2.78613 9.79253 2 8 2C4.68629 2 2 4.68629 2 8C2 11.3137 4.68629 14 8 14C11.1301 14 13.6999 11.6035 13.9756 8.54488C14.0003 8.26985 13.7975 8.0268 13.5225 8.00202C13.2474 7.97723 13.0044 8.1801 12.9796 8.45512C12.75 11.003 10.6079 13 8 13C5.23858 13 3 10.7614 3 8Z\"/></svg>","icons/material/assembly.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 16 16\"><path fill=\"#ff6e40\" d=\"M2 1a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h2v-1H2V2h2V1Zm10 0v1h2v12h-2v1h2a1 1 0 0 0 1-1V2a1 1 0 0 0-1-1ZM6 3c0 1 0 1-1 1v1h1v2h1V3Zm3 0a1 1 0 0 0-1 1v2a1 1 0 0 0 1 1h1a1 1 0 0 0 1-1V4a1 1 0 0 0-1-1Zm0 1h1v2H9ZM6 9a1 1 0 0 0-1 1v2a1 1 0 0 0 1 1h1a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1Zm4 0c0 1 0 1-1 1v1h1v2h1V9Zm-4 1h1v2H6Z\"/></svg>","icons/material/c.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 32 32\"><path fill=\"#0288d1\" d=\"M19.563 22A5.57 5.57 0 0 1 14 16.437v-2.873A5.57 5.57 0 0 1 19.563 8H24V2h-4.437A11.563 11.563 0 0 0 8 13.563v2.873A11.564 11.564 0 0 0 19.563 28H24v-6Z\"/></svg>","icons/material/console.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 16 16\"><path fill=\"#ff7043\" d=\"M2 2a1 1 0 0 0-1 1v10c0 .554.446 1 1 1h12c.554 0 1-.446 1-1V3a1 1 0 0 0-1-1zm0 3h12v8H2zm1 2 2 2-2 2 1 1 3-3-3-3zm5 3.5V12h5v-1.5z\"/></svg>","icons/material/cpp.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 32 32\"><path fill=\"#0288d1\" d=\"M28 14v-4h-2v4h-6v-4h-2v4h-4v2h4v4h2v-4h6v4h2v-4h4v-2z\"/><path fill=\"#0288d1\" d=\"M13.563 22A5.57 5.57 0 0 1 8 16.437v-2.873A5.57 5.57 0 0 1 13.563 8H18V2h-4.437A11.563 11.563 0 0 0 2 13.563v2.873A11.564 11.564 0 0 0 13.563 28H18v-6Z\"/></svg>","icons/material/csharp.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 32 32\"><path fill=\"#0288d1\" d=\"M30 14v-2h-2V8h-2v4h-2V8h-2v4h-2v2h2v2h-2v2h2v4h2v-4h2v4h2v-4h2v-2h-2v-2Zm-4 2h-2v-2h2Zm-12.437 6A5.57 5.57 0 0 1 8 16.437v-2.873A5.57 5.57 0 0 1 13.563 8H18V2h-4.437A11.563 11.563 0 0 0 2 13.563v2.873A11.564 11.564 0 0 0 13.563 28H18v-6Z\"/></svg>","icons/material/css.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 32 32\"><path fill=\"#7e57c2\" d=\"M20 18h-2v-2h-2v2c0 .193 0 .703 1.254 1.033A3.345 3.345 0 0 1 20 22h2v2h2v-2c0-.388-.562-.851-1.254-1.034C20.356 20.34 20 18.84 20 18m-3.254 2.966C14.356 20.34 14 18.84 14 18h-2v-2h-2v8h2v-2h4v2h2v-2c0-.388-.562-.851-1.254-1.034\"/><path fill=\"#7e57c2\" d=\"M24 4H4v20a4 4 0 0 0 4 4h16.16A3.84 3.84 0 0 0 28 24.16V8a4 4 0 0 0-4-4m2 14h-2v-2h-2v2c0 .193 0 .703 1.254 1.033A3.345 3.345 0 0 1 26 22v2a2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2 2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2 2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2 2 2 0 0 1 2-2h2a2 2 0 0 1 2 2 2 2 0 0 1 2-2h2a2 2 0 0 1 2 2Z\"/></svg>","icons/material/dart.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 32 32\"><path fill=\"#4fc3f7\" d=\"M16.83 2a1.3 1.3 0 0 0-.916.377l-.013.01L7.323 7.34l8.556 8.55v.005l10.283 10.277 1.96-3.529-7.068-16.96-3.299-3.297A1.3 1.3 0 0 0 16.828 2Z\"/><path fill=\"#01579b\" d=\"m7.343 7.32-4.955 8.565-.01.013a1.297 1.297 0 0 0 .004 1.835l.005.005 4.106 4.107 16.064 6.314 3.632-2.015-.098-.098-.025.002L15.995 15.97h-.012z\"/><path fill=\"#01579b\" d=\"m7.321 7.324 8.753 8.755h.013L26.16 26.156l3.835-.73L30 14.089l-4.049-3.965a6.5 6.5 0 0 0-3.618-1.612l.002-.043L7.323 7.325Z\"/><path fill=\"#64b5f6\" d=\"m7.332 7.335 8.758 8.75v.013l10.079 10.071L25.436 30H14.09l-3.967-4.048a6.5 6.5 0 0 1-1.611-3.618l-.045.004Z\"/></svg>","icons/material/database.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 32 32\"><path fill=\"#ffca28\" d=\"M16 24c-5.525 0-10-.9-10-2v4c0 1.1 4.475 2 10 2s10-.9 10-2v-4c0 1.1-4.475 2-10 2m0-8c-5.525 0-10-.9-10-2v4c0 1.1 4.475 2 10 2s10-.9 10-2v-4c0 1.1-4.475 2-10 2m0-12C10.477 4 6 4.895 6 6v4c0 1.1 4.475 2 10 2s10-.9 10-2V6c0-1.105-4.477-2-10-2\"/></svg>","icons/material/docker.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\"><path fill=\"#0288d1\" d=\"M21.81 10.25c-.06-.04-.56-.43-1.64-.43-.28 0-.56.03-.84.08-.21-1.4-1.38-2.11-1.43-2.14l-.29-.17-.18.27c-.24.36-.43.77-.51 1.19-.2.8-.08 1.56.33 2.21-.49.28-1.29.35-1.46.35H2.62c-.34 0-.62.28-.62.63 0 1.15.18 2.3.58 3.38.45 1.19 1.13 2.07 2 2.61.98.6 2.59.94 4.42.94.79 0 1.61-.07 2.42-.22 1.12-.2 2.2-.59 3.19-1.16A8.3 8.3 0 0 0 16.78 16c1.05-1.17 1.67-2.5 2.12-3.65h.19c1.14 0 1.85-.46 2.24-.85.26-.24.45-.53.59-.87l.08-.24zm-17.96.99h1.76c.08 0 .16-.07.16-.16V9.5c0-.08-.07-.16-.16-.16H3.85c-.09 0-.16.07-.16.16v1.58c.01.09.07.16.16.16m2.43 0h1.76c.08 0 .16-.07.16-.16V9.5c0-.08-.07-.16-.16-.16H6.28c-.09 0-.16.07-.16.16v1.58c.01.09.07.16.16.16m2.47 0h1.75c.1 0 .17-.07.17-.16V9.5c0-.08-.06-.16-.17-.16H8.75c-.08 0-.15.07-.15.16v1.58c0 .09.06.16.15.16m2.44 0h1.77c.08 0 .15-.07.15-.16V9.5c0-.08-.06-.16-.15-.16h-1.77c-.08 0-.15.07-.15.16v1.58c0 .09.07.16.15.16M6.28 9h1.76c.08 0 .16-.09.16-.18V7.25c0-.09-.07-.16-.16-.16H6.28c-.09 0-.16.06-.16.16v1.57c.01.09.07.18.16.18m2.47 0h1.75c.1 0 .17-.09.17-.18V7.25c0-.09-.06-.16-.17-.16H8.75c-.08 0-.15.06-.15.16v1.57c0 .09.06.18.15.18m2.44 0h1.77c.08 0 .15-.09.15-.18V7.25c0-.09-.07-.16-.15-.16h-1.77c-.08 0-.15.06-.15.16v1.57c0 .09.07.18.15.18m0-2.28h1.77c.08 0 .15-.07.15-.16V5c0-.1-.07-.17-.15-.17h-1.77c-.08 0-.15.06-.15.17v1.56c0 .08.07.16.15.16m2.46 4.52h1.76c.09 0 .16-.07.16-.16V9.5c0-.08-.07-.16-.16-.16h-1.76c-.08 0-.15.07-.15.16v1.58c0 .09.07.16.15.16\"/></svg>","icons/material/document.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" fill=\"none\" viewBox=\"0 0 24 24\"><path d=\"M0 0h24v24H0z\"/><path fill=\"#42a5f5\" d=\"M8 16h8v2H8zm0-4h8v2H8zm6-10H6c-1.1 0-2 .9-2 2v16c0 1.1.89 2 1.99 2H18c1.1 0 2-.9 2-2V8zm4 18H6V4h7v5h5z\"/></svg>","icons/material/elixir.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\"><path fill=\"#9575cd\" d=\"M12.173 22.681c-3.86 0-6.99-3.64-6.99-8.13 0-3.678 2.773-8.172 4.916-10.91 1.014-1.296 2.93-2.322 2.93-2.322s-.982 5.239 1.683 7.319c2.366 1.847 4.106 4.25 4.106 6.363 0 4.232-2.784 7.68-6.645 7.68\"/></svg>","icons/material/folder-base-open.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 16 16\"><path id=\"folder\" fill=\"#8d6e63\" d=\"M14.483 6H4.721a1 1 0 0 0-.949.684L2 12V5h12a1 1 0 0 0-1-1H7.562a1 1 0 0 1-.64-.232l-.644-.536A1 1 0 0 0 5.638 3H2a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h11l2.403-5.606A1 1 0 0 0 14.483 6\"/><path id=\"motive\" fill=\"#d7ccc8\" d=\"M7.5 11c-.277 0-.5.223-.5.5v2c0 .277.223.5.5.5h8c.277 0 .5-.223.5-.5v-2c0-.277-.223-.5-.5-.5Z\"/></svg>","icons/material/folder-base.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 16 16\"><path id=\"folder\" fill=\"#8d6e63\" d=\"m6.922 3.768-.644-.536A1 1 0 0 0 5.638 3H2a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V5a1 1 0 0 0-1-1H7.562a1 1 0 0 1-.64-.232\"/><path id=\"motive\" fill=\"#d7ccc8\" d=\"M7.5 11c-.277 0-.5.223-.5.5v2c0 .277.223.5.5.5h8c.277 0 .5-.223.5-.5v-2c0-.277-.223-.5-.5-.5Z\"/></svg>","icons/material/go.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 32 32\"><path fill=\"#00acc1\" d=\"M2 12h4v2H2zm-2 4h6v2H0zm4 4h2v2H4zm16.954-5H14v3h3.239a4.42 4.42 0 0 1-3.531 2 2.65 2.65 0 0 1-2.053-.858 2.86 2.86 0 0 1-.628-2.28A4.515 4.515 0 0 1 15.292 13a2.73 2.73 0 0 1 1.749.584l2.962-1.185A5.6 5.6 0 0 0 15.292 10a7.526 7.526 0 0 0-7.243 6.5 5.614 5.614 0 0 0 5.659 6.5 7.526 7.526 0 0 0 7.243-6.5 6.4 6.4 0 0 0 .003-1.5\"/><path fill=\"#00acc1\" d=\"M26.292 10a7.526 7.526 0 0 0-7.243 6.5 5.614 5.614 0 0 0 5.659 6.5 7.526 7.526 0 0 0 7.243-6.5 5.614 5.614 0 0 0-5.659-6.5m2.681 6.137A4.515 4.515 0 0 1 24.708 20a2.65 2.65 0 0 1-2.053-.858 2.86 2.86 0 0 1-.628-2.28A4.515 4.515 0 0 1 26.292 13a2.65 2.65 0 0 1 2.053.858 2.86 2.86 0 0 1 .628 2.28Z\"/></svg>","icons/material/graphql.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 32 32\"><path fill=\"#ec407a\" d=\"M6 20h20v2H6z\"/><circle cx=\"7\" cy=\"21\" r=\"3\" fill=\"#ec407a\"/><circle cx=\"16\" cy=\"27\" r=\"3\" fill=\"#ec407a\"/><circle cx=\"25\" cy=\"21\" r=\"3\" fill=\"#ec407a\"/><path fill=\"#ec407a\" d=\"M6 10h20v2H6z\"/><circle cx=\"7\" cy=\"11\" r=\"3\" fill=\"#ec407a\"/><circle cx=\"16\" cy=\"5\" r=\"3\" fill=\"#ec407a\"/><circle cx=\"25\" cy=\"11\" r=\"3\" fill=\"#ec407a\"/><path fill=\"#ec407a\" d=\"M6 12h2v10H6zm18-2h2v12h-2z\"/><path fill=\"#ec407a\" d=\"m5.014 19.41 11.674 6.866L15.674 28 4 21.134z\"/><path fill=\"#ec407a\" d=\"M26.688 21.724 15.014 28.59 14 26.866 25.674 20zM5.124 10.382l11.415-7.29 1.077 1.686L6.2 12.068z\"/><path fill=\"#ec407a\" d=\"m25.798 12.067-11.415-7.29 1.077-1.685 11.415 7.29zM6.2 19.932l11.416 7.29-1.077 1.686-11.415-7.29z\"/><path fill=\"#ec407a\" d=\"m26.875 21.619-11.415 7.29-1.077-1.687 11.415-7.289zM5.877 22.6 16.04 3.686l1.762.946L7.638 23.546z\"/><path fill=\"#ec407a\" d=\"M24.361 23.545 14.197 4.633l1.761-.947 10.165 18.913z\"/></svg>","icons/material/h.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 32 32\"><path fill=\"#0288d1\" d=\"M18.5 11a5.49 5.49 0 0 0-4.5 2.344V4H8v24h6V17a2 2 0 0 1 4 0v11h6V16.5a5.5 5.5 0 0 0-5.5-5.5\"/></svg>","icons/material/hpp.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 32 32\"><path fill=\"#0288d1\" d=\"M28 6V2h-2v4h-6V2h-2v4h-4v2h4v4h2V8h6v4h2V8h4V6zm-15.5 5A5.49 5.49 0 0 0 8 13.344V4H2v24h6V17a2 2 0 0 1 4 0v11h6V16.5a5.5 5.5 0 0 0-5.5-5.5\"/></svg>","icons/material/html.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 32 32\"><path fill=\"#e65100\" d=\"m4 4 2 22 10 2 10-2 2-22Zm19.72 7H11.28l.29 3h11.86l-.802 9.335L15.99 25l-6.635-1.646L8.93 19h3.02l.19 2 3.86.77 3.84-.77.29-4H8.84L8 8h16Z\"/></svg>","icons/material/java.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 32 32\"><path fill=\"#f44336\" d=\"M4 26h24v2H4zM28 4H7a1 1 0 0 0-1 1v13a4 4 0 0 0 4 4h10a4 4 0 0 0 4-4v-4h4a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2m0 8h-4V6h4Z\"/></svg>","icons/material/javascript.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 16 16\"><path fill=\"#ffca28\" d=\"M2 2v12h12V2zm6 6h1v4a1.003 1.003 0 0 1-1 1H7a1.003 1.003 0 0 1-1-1v-1h1v1h1zm3 0h2v1h-2v1h1a1.003 1.003 0 0 1 1 1v1a1.003 1.003 0 0 1-1 1h-2v-1h2v-1h-1a1.003 1.003 0 0 1-1-1V9a1.003 1.003 0 0 1 1-1\"/></svg>","icons/material/json.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 -960 960 960\"><path fill=\"#f9a825\" d=\"M560-160v-80h120q17 0 28.5-11.5T720-280v-80q0-38 22-69t58-44v-14q-36-13-58-44t-22-69v-80q0-17-11.5-28.5T680-720H560v-80h120q50 0 85 35t35 85v80q0 17 11.5 28.5T840-560h40v160h-40q-17 0-28.5 11.5T800-360v80q0 50-35 85t-85 35zm-280 0q-50 0-85-35t-35-85v-80q0-17-11.5-28.5T120-400H80v-160h40q17 0 28.5-11.5T160-600v-80q0-50 35-85t85-35h120v80H280q-17 0-28.5 11.5T240-680v80q0 38-22 69t-58 44v14q36 13 58 44t22 69v80q0 17 11.5 28.5T280-240h120v80z\"/></svg>","icons/material/kotlin.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" xmlns:xlink=\"http://www.w3.org/1999/xlink\" viewBox=\"0 0 24 24\"><defs><linearGradient id=\"a\" x1=\"1.725\" x2=\"22.185\" y1=\"22.67\" y2=\"1.982\" gradientTransform=\"translate(1.306 1.129)scale(.89324)\" gradientUnits=\"userSpaceOnUse\"><stop offset=\"0\" stop-color=\"#7c4dff\"/><stop offset=\".5\" stop-color=\"#d500f9\"/><stop offset=\"1\" stop-color=\"#ef5350\"/></linearGradient></defs><path fill=\"url(#a)\" d=\"M2.975 2.976v18.048h18.05v-.03l-4.478-4.511-4.48-4.515 4.48-4.515 4.443-4.477z\"/></svg>","icons/material/lua.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 32 32\"><path fill=\"#42a5f5\" d=\"M30 6a3.86 3.86 0 0 1-1.167 2.833 4.024 4.024 0 0 1-5.666 0A3.86 3.86 0 0 1 22 6a3.86 3.86 0 0 1 1.167-2.833 4.024 4.024 0 0 1 5.666 0A3.86 3.86 0 0 1 30 6m-9.208 5.208A10.6 10.6 0 0 0 13 8a10.6 10.6 0 0 0-7.792 3.208A10.6 10.6 0 0 0 2 19a10.6 10.6 0 0 0 3.208 7.792A10.6 10.6 0 0 0 13 30a10.6 10.6 0 0 0 7.792-3.208A10.6 10.6 0 0 0 24 19a10.6 10.6 0 0 0-3.208-7.792m-1.959 7.625a4.024 4.024 0 0 1-5.666 0 4.024 4.024 0 0 1 0-5.666 4.024 4.024 0 0 1 5.666 0 4.024 4.024 0 0 1 0 5.666\"/></svg>","icons/material/markdown.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 32 32\"><path fill=\"#42a5f5\" d=\"m14 10-4 3.5L6 10H4v12h4v-6l2 2 2-2v6h4V10zm12 6v-6h-4v6h-4l6 8 6-8z\"/></svg>","icons/material/objective-c.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 32 32\"><path fill=\"#ffab40\" d=\"M19.563 22A5.57 5.57 0 0 1 14 16.437v-2.873A5.57 5.57 0 0 1 19.563 8H24V2h-4.437A11.563 11.563 0 0 0 8 13.563v2.873A11.564 11.564 0 0 0 19.563 28H24v-6Z\"/></svg>","icons/material/objective-cpp.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 32 32\"><path fill=\"#ffab40\" d=\"M28 14v-4h-2v4h-6v-4h-2v4h-4v2h4v4h2v-4h6v4h2v-4h4v-2z\"/><path fill=\"#ffab40\" d=\"M13.563 22A5.57 5.57 0 0 1 8 16.437v-2.873A5.57 5.57 0 0 1 13.563 8H18V2h-4.437A11.563 11.563 0 0 0 2 13.563v2.873A11.564 11.564 0 0 0 13.563 28H18v-6Z\"/></svg>","icons/material/php.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\"><path fill=\"#1e88e5\" d=\"M12 18.08c-6.63 0-12-2.72-12-6.08s5.37-6.08 12-6.08S24 8.64 24 12s-5.37 6.08-12 6.08m-5.19-7.95c.54 0 .91.1 1.09.31.18.2.22.56.13 1.03-.1.53-.29.87-.58 1.09q-.42.33-1.29.33h-.87l.53-2.76zm-3.5 5.55h1.44l.34-1.75h1.23c.54 0 .98-.06 1.33-.17.35-.12.67-.31.96-.58.24-.22.43-.46.58-.73.15-.26.26-.56.31-.88.16-.78.05-1.39-.33-1.82-.39-.44-.99-.65-1.82-.65H4.59zm7.25-8.33-1.28 6.58h1.42l.74-3.77h1.14c.36 0 .6.06.71.18s.13.34.07.66l-.57 2.93h1.45l.59-3.07c.13-.62.03-1.07-.27-1.36-.3-.27-.85-.4-1.65-.4h-1.27L12 7.35zM18 10.13c.55 0 .91.1 1.09.31.18.2.22.56.13 1.03-.1.53-.29.87-.57 1.09-.29.22-.72.33-1.3.33h-.85l.5-2.76zm-3.5 5.55h1.44l.34-1.75h1.22c.55 0 1-.06 1.35-.17.35-.12.65-.31.95-.58.24-.22.44-.46.58-.73.15-.26.26-.56.32-.88.15-.78.04-1.39-.34-1.82-.36-.44-.99-.65-1.82-.65h-2.75z\"/></svg>","icons/material/powershell.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 32 32\"><path fill=\"#03a9f4\" d=\"M29.07 6H7.677A1.535 1.535 0 0 0 6.24 7.113l-4.2 17.774A.852.852 0 0 0 2.93 26h21.393a1.535 1.535 0 0 0 1.436-1.113L29.96 7.112A.852.852 0 0 0 29.07 6M8.626 23.797a1.4 1.4 0 0 1-1.814-.31l-.007-.009a1.075 1.075 0 0 1 .315-1.599l9.6-6.061-6.102-5.852-.01-.01a1.068 1.068 0 0 1 .084-1.625l.037-.03a1.38 1.38 0 0 1 1.8.07l7.233 6.957a1.1 1.1 0 0 1 .236.739 1.08 1.08 0 0 1-.412.79c-.074.04-.146.119-10.951 6.935ZM24 22.94A1.135 1.135 0 0 1 22.803 24h-5.634a1.061 1.061 0 1 1 .001-2.112h5.633A1.134 1.134 0 0 1 24 22.938Z\"/></svg>","icons/material/python.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\"><path fill=\"#0288d1\" d=\"M9.86 2A2.86 2.86 0 0 0 7 4.86v1.68h4.29c.39 0 .71.57.71.96H4.86A2.86 2.86 0 0 0 2 10.36v3.781a2.86 2.86 0 0 0 2.86 2.86h1.18v-2.68a2.85 2.85 0 0 1 2.85-2.86h5.25c1.58 0 2.86-1.271 2.86-2.851V4.86A2.86 2.86 0 0 0 14.14 2zm-.72 1.61c.4 0 .72.12.72.71s-.32.891-.72.891c-.39 0-.71-.3-.71-.89s.32-.711.71-.711\"/><path fill=\"#fdd835\" d=\"M17.959 7v2.68a2.85 2.85 0 0 1-2.85 2.859H9.86A2.85 2.85 0 0 0 7 15.389v3.75a2.86 2.86 0 0 0 2.86 2.86h4.28A2.86 2.86 0 0 0 17 19.14v-1.68h-4.291c-.39 0-.709-.57-.709-.96h7.14A2.86 2.86 0 0 0 22 13.64V9.86A2.86 2.86 0 0 0 19.14 7zM8.32 11.513l-.004.004.038-.004zm6.54 7.276c.39 0 .71.3.71.89a.71.71 0 0 1-.71.71c-.4 0-.72-.12-.72-.71s.32-.89.72-.89\"/></svg>","icons/material/r.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\"><path fill=\"#1976d2\" d=\"M11.956 4.05c-5.694 0-10.354 3.106-10.354 6.947 0 3.396 3.686 6.212 8.531 6.813v2.205h3.53V17.82c.88-.093 1.699-.259 2.475-.497l1.43 2.692h3.996l-2.402-4.048c1.936-1.263 3.147-3.034 3.147-4.97 0-3.841-4.659-6.947-10.354-6.947m1.584 2.712c4.349 0 7.558 1.45 7.558 4.753 0 1.77-.952 3.013-2.505 3.779a1 1 0 0 1-.228-.156c-.373-.165-.994-.352-.994-.352s3.085-.227 3.085-3.302-3.23-3.127-3.23-3.127h-7.092v7.413c-2.64-.766-4.462-2.392-4.462-4.255 0-2.63 3.52-4.753 7.868-4.753m.156 4.12h2.143s.983-.05.983.974c0 1.004-.983 1.004-.983 1.004h-2.143v-1.977m-.031 4.566h.952c.186 0 .28.052.445.207.135.103.28.3.404.476-.57.073-1.17.104-1.801.104z\"/></svg>","icons/material/ruby.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\"><path fill=\"#f44336\" d=\"M18.041 3.177c2.24.382 2.879 1.919 2.843 3.527V6.67l-1.013 13.266-13.132.897h.008c-1.093-.044-3.518-.151-3.634-3.545l1.217-2.222 2.462 5.74 2.097-6.77-.045.009.018-.018 6.85 2.186L13.945 9.3l6.53-.409-5.144-4.212 2.71-1.51v.009M3.113 17.252v.017zM6.916 6.874c2.63-2.622 6.033-4.168 7.34-2.844 1.297 1.306-.072 4.523-2.702 7.135-2.666 2.613-6.015 4.248-7.322 2.933-1.306-1.324.036-4.612 2.675-7.224z\"/></svg>","icons/material/rust.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 32 32\"><path fill=\"#ff7043\" d=\"m30 12-4-2V6h-4l-2-4-4 2-4-2-2 4H6v4l-4 2 2 4-2 4 4 2v4h4l2 4 4-2 4 2 2-4h4v-4l4-2-2-4ZM6 16a9.9 9.9 0 0 1 .842-4H10v8H6.842A9.9 9.9 0 0 1 6 16m10 10a9.98 9.98 0 0 1-7.978-4H16v-2h-2v-2h4c.819.819.297 2.308 1.179 3.37a1.89 1.89 0 0 0 1.46.63h3.34A9.98 9.98 0 0 1 16 26m-2-12v-2h4a1 1 0 0 1 0 2Zm11.158 6H24a2.006 2.006 0 0 1-2-2 2 2 0 0 0-2-2 3 3 0 0 0 3-3q0-.08-.004-.161A3.115 3.115 0 0 0 19.83 10H8.022a9.986 9.986 0 0 1 17.136 10\"/></svg>","icons/material/scala.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 32 32\"><path fill=\"#f44336\" d=\"m6.457 9.894 12.523 5.163-.456 1.211L6 11.105Zm7.02-3.091L26 11.966l-.457 1.21L13.02 8.015ZM6.465 18.885l12.524 5.163-.457 1.21L6.01 20.097Zm7.007-3.086 12.524 5.163-.456 1.21-12.524-5.162Z\"/><path fill=\"#f44336\" d=\"M6 24.07V30l19.997-3.106V20.96zM6 5.11v5.99l20-3.11V2zm0 9.96v5.03l20-3.11v-5.03z\"/></svg>","icons/material/settings.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" fill=\"none\" viewBox=\"0 0 24 24\"><path d=\"M0 0h24v24H0z\"/><path fill=\"#42a5f5\" d=\"M19.43 12.98c.04-.32.07-.64.07-.98s-.03-.66-.07-.98l2.11-1.65c.19-.15.24-.42.12-.64l-2-3.46a.5.5 0 0 0-.61-.22l-2.49 1c-.52-.4-1.08-.73-1.69-.98l-.38-2.65A.49.49 0 0 0 14 2h-4c-.25 0-.46.18-.49.42l-.38 2.65c-.61.25-1.17.59-1.69.98l-2.49-1a.6.6 0 0 0-.18-.03c-.17 0-.34.09-.43.25l-2 3.46c-.13.22-.07.49.12.64l2.11 1.65c-.04.32-.07.65-.07.98s.03.66.07.98l-2.11 1.65c-.19.15-.24.42-.12.64l2 3.46a.5.5 0 0 0 .61.22l2.49-1c.52.4 1.08.73 1.69.98l.38 2.65c.03.24.24.42.49.42h4c.25 0 .46-.18.49-.42l.38-2.65c.61-.25 1.17-.59 1.69-.98l2.49 1q.09.03.18.03c.17 0 .34-.09.43-.25l2-3.46c.12-.22.07-.49-.12-.64zm-1.98-1.71c.04.31.05.52.05.73s-.02.43-.05.73l-.14 1.13.89.7 1.08.84-.7 1.21-1.27-.51-1.04-.42-.9.68c-.43.32-.84.56-1.25.73l-1.06.43-.16 1.13-.2 1.35h-1.4l-.19-1.35-.16-1.13-1.06-.43c-.43-.18-.83-.41-1.23-.71l-.91-.7-1.06.43-1.27.51-.7-1.21 1.08-.84.89-.7-.14-1.13c-.03-.31-.05-.54-.05-.74s.02-.43.05-.73l.14-1.13-.89-.7-1.08-.84.7-1.21 1.27.51 1.04.42.9-.68c.43-.32.84-.56 1.25-.73l1.06-.43.16-1.13.2-1.35h1.39l.19 1.35.16 1.13 1.06.43c.43.18.83.41 1.23.71l.91.7 1.06-.43 1.27-.51.7 1.21-1.07.85-.89.7zM12 8c-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4-1.79-4-4-4m0 6c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2\"/></svg>","icons/material/svelte.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 300 300\"><path fill=\"#ff5722\" d=\"M175.94 24.328c-13.037.252-26.009 3.872-37.471 11.174L79.912 72.818a67.13 67.13 0 0 0-30.355 44.906 70.8 70.8 0 0 0 6.959 45.445 67.2 67.2 0 0 0-10.035 25.102 71.54 71.54 0 0 0 12.236 54.156c23.351 33.41 69.468 43.311 102.81 22.07l58.559-37.158a67.36 67.36 0 0 0 30.355-44.906 70.77 70.77 0 0 0-6.982-45.422 67.65 67.65 0 0 0 10.059-25.102 71.63 71.63 0 0 0-12.236-54.156v-.18c-15.324-21.925-40.453-33.727-65.342-33.246zm5.137 28.68a46.5 46.5 0 0 1 36.09 19.969 42.98 42.98 0 0 1 7.365 32.557 45 45 0 0 1-1.393 5.455l-1.123 3.37-2.986-2.247a75.9 75.9 0 0 0-22.902-11.45l-2.244-.651.201-2.246a13.16 13.16 0 0 0-2.379-8.711 13.99 13.99 0 0 0-14.953-5.412 12.8 12.8 0 0 0-3.594 1.572l-58.578 37.25a12.24 12.24 0 0 0-5.502 8.15 13.1 13.1 0 0 0 2.246 9.834 14.03 14.03 0 0 0 14.93 5.569 13.5 13.5 0 0 0 3.594-1.573l22.453-14.234a41.8 41.8 0 0 1 11.898-5.232 46.48 46.48 0 0 1 49.914 18.502 43.02 43.02 0 0 1 7.363 32.557 40.42 40.42 0 0 1-18.254 27.078l-58.58 37.316a43 43 0 0 1-11.898 5.23A46.545 46.545 0 0 1 82.81 227.14a42.98 42.98 0 0 1-7.341-32.557 38 38 0 0 1 1.39-5.41l1.102-3.37 3.008 2.246a75.9 75.9 0 0 0 22.836 11.361l2.244.65-.201 2.247a13.25 13.25 0 0 0 2.447 8.644 14.03 14.03 0 0 0 15.043 5.569 13.1 13.1 0 0 0 3.592-1.573l58.467-37.316a12.17 12.17 0 0 0 5.502-8.173 12.96 12.96 0 0 0-2.246-9.811 14.03 14.03 0 0 0-15.043-5.568 12.8 12.8 0 0 0-3.592 1.57l-22.453 14.258a42.9 42.9 0 0 1-11.877 5.209 46.52 46.52 0 0 1-49.846-18.5 43.02 43.02 0 0 1-7.297-32.557A40.42 40.42 0 0 1 96.798 96.98l58.646-37.316a42.8 42.8 0 0 1 11.811-5.21 46.5 46.5 0 0 1 13.822-1.444z\"/></svg>","icons/material/swift.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\"><path fill=\"#ff6e40\" d=\"M17.087 19.721c-2.36 1.36-5.59 1.5-8.86.1a13.8 13.8 0 0 1-6.23-5.32c.67.55 1.46 1 2.3 1.4 3.37 1.57 6.73 1.46 9.1 0-3.37-2.59-6.24-5.96-8.37-8.71-.45-.45-.78-1.01-1.12-1.51 8.28 6.05 7.92 7.59 2.41-1.01 4.89 4.94 9.43 7.74 9.43 7.74.16.09.25.16.36.22.1-.25.19-.51.26-.78.79-2.85-.11-6.12-2.08-8.81 4.55 2.75 7.25 7.91 6.12 12.24-.03.11-.06.22-.05.39 2.24 2.83 1.64 5.78 1.35 5.22-1.21-2.39-3.48-1.65-4.62-1.17\"/></svg>","icons/material/toml.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 16 16\"><path fill=\"#cfd8dc\" d=\"M4 6V4h8v2H9v7H7V6z\"/><path fill=\"#ef5350\" d=\"M4 1v1H2v12h2v1H1V1zm8 0v1h2v12h-2v1h3V1z\"/></svg>","icons/material/typescript.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" xml:space=\"preserve\" viewBox=\"0 0 16 16\"><path fill=\"#0288d1\" d=\"M2 2v12h12V2zm4 6h3v1H8v4H7V9H6zm5 0h2v1h-2v1h1a1.003 1.003 0 0 1 1 1v1a1.003 1.003 0 0 1-1 1h-2v-1h2v-1h-1a1.003 1.003 0 0 1-1-1V9a1.003 1.003 0 0 1 1-1\"/></svg>","icons/material/vue.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\"><path fill=\"#41b883\" d=\"M1.791 3.851 12 21.471 22.209 3.936V3.85H18.24l-6.18 10.616L5.906 3.851z\"/><path fill=\"#35495e\" d=\"m5.907 3.851 6.152 10.617L18.24 3.851h-3.723L12.084 8.03 9.66 3.85z\"/></svg>","icons/material/xml.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\"><path fill=\"#8bc34a\" d=\"M13 9h5.5L13 3.5zM6 2h8l6 6v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4c0-1.11.89-2 2-2m.12 13.5 3.74 3.74 1.42-1.41-2.33-2.33 2.33-2.33-1.42-1.41zm11.16 0-3.74-3.74-1.42 1.41 2.33 2.33-2.33 2.33 1.42 1.41z\"/></svg>","icons/material/yaml.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\"><path fill=\"#ff5252\" d=\"M13 9h5.5L13 3.5zM6 2h8l6 6v12c0 1.1-.9 2-2 2H6c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2m12 16v-2H9v2zm-4-4v-2H6v2z\"/></svg>","icons/material/zig.svg":"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 32 32\"><path fill=\"#f9a825\" d=\"M2 8h6v4H2zm8 0h12v4H10zm0 12h12v4H10zm14 0h2v4h-2zM8 20l-3 4H2V12h4v8zm14-8h-6l-6 8h6z\"/><path fill=\"#f9a825\" d=\"M16 20h-6l-6 8m12-16h6l6-8m2 4v16h-4V12h-2l3-4z\"/></svg>"};
document.querySelectorAll('[data-inline-icon]').forEach((el) => { const svg = window.CODEXA_EMBEDDED_ICONS[el.dataset.inlineIcon]; if (svg) el.innerHTML = svg; });

;
/* js/ui/workspace.js */
// ═══════════════════════════════════════════════════════════════════
// FILES WORKSPACE MANAGEMENT
// ═══════════════════════════════════════════════════════════════════
// The explorer uses the File System Access API when it is available.  This
// keeps the actual files in a user-selected directory instead of in browser
// storage.  IndexedDB stores only the permissioned directory handle; browsers
// never expose the user's absolute path to page JavaScript.
let localWorkspaceHandle = null;
let workspaceWriteTimer = null;
const WORKSPACE_HANDLE_DB = 'codexa-workspace';
const WORKSPACE_HANDLE_STORE = 'handles';
const WORKSPACE_HANDLE_KEY = 'primary';
const WORKSPACE_MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024;
const WORKSPACE_SKIP_DIRECTORIES = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', 'dist', 'build', '.next']);
// The workspace reuses one CodeMirror instance for every tab. Keep its undo
// history outside the editor and restore the matching snapshot per file so
// Ctrl/Cmd+Z can never cross a tab boundary.
const WORKSPACE_EDITOR_HISTORIES = new Map();
let workspaceEmptyLayoutState = null;

function updateWorkspaceEmptyState() {
  const emptyState = document.getElementById('workspace-editor-empty');
  const idePanel = document.getElementById('ide-panel');
  const editorWrap = editor && typeof editor.getWrapperElement === 'function' ? editor.getWrapperElement() : null;
  const notebook = document.getElementById('sql-notebook');
  const preview = document.getElementById('workspace-file-preview');
  const consoleEl = document.getElementById('console');
  const consoleResizer = document.getElementById('console-resizer');
  const inspector = document.getElementById('inspector');
  const consoleButton = document.getElementById('btn-toggle-console');
  const inspectorButton = document.getElementById('btn-toggle-inspector');
  if (!emptyState) return;

  // The initial DOM is intentionally file-less. Keep this function as the
  // single source of truth when a file is opened or its last tab is closed.
  // This also prevents the editor/console default styles from flashing while
  // the workspace and persisted folder handle are loading.

  // Keep the empty workspace layout deterministic even when the stylesheet
  // has a default flex display for the editor and console. The class is also
  // present in the initial markup, so there is no flash of an empty editor
  // while the workspace is loading.
  if (idePanel) idePanel.classList.toggle('workspace-no-file', !S.activeFile);

  if (!S.activeFile) {
    if (!workspaceEmptyLayoutState) {
      workspaceEmptyLayoutState = {
        consoleDisplay: consoleEl ? consoleEl.style.display : '',
        consoleHeight: consoleEl ? consoleEl.style.height : '',
        resizerDisplay: consoleResizer ? consoleResizer.style.display : '',
        inspectorDisplay: inspector ? inspector.style.display : '',
      };
    }
    emptyState.hidden = false;
    if (editorWrap) editorWrap.style.display = 'none';
    if (notebook) notebook.style.display = 'none';
    if (preview) preview.style.display = 'none';
    if (consoleEl) consoleEl.style.display = 'none';
    if (consoleResizer) consoleResizer.style.display = 'none';
    if (inspector) inspector.style.display = 'none';
    if (consoleButton) consoleButton.classList.remove('active');
    if (inspectorButton) inspectorButton.classList.remove('active');

    const title = document.getElementById('workspace-editor-empty-title');
    const copy = document.getElementById('workspace-editor-empty-copy');
    if (title) title.textContent = localWorkspaceHandle ? 'Open a workspace file' : 'Choose a workspace folder';
    if (copy) copy.textContent = localWorkspaceHandle
      ? 'Choose a file from Explorer to open it in the editor.'
      : 'Open or choose a local folder to browse and edit its files.';
    return;
  }

  emptyState.hidden = true;
  if (editorWrap) editorWrap.style.display = '';
  if (notebook) notebook.style.display = '';
  if (preview) preview.style.display = '';
  if (workspaceEmptyLayoutState) {
    const state = workspaceEmptyLayoutState;
    if (consoleEl) { consoleEl.style.display = state.consoleDisplay; consoleEl.style.height = state.consoleHeight; }
    if (consoleResizer) consoleResizer.style.display = state.resizerDisplay;
    if (inspector) inspector.style.display = state.inspectorDisplay;
    if (consoleButton) consoleButton.classList.toggle('active', state.consoleDisplay !== 'none');
    if (inspectorButton) inspectorButton.classList.toggle('active', state.inspectorDisplay !== 'none');
    workspaceEmptyLayoutState = null;
  }
  setTimeout(() => { if (editor) editor.refresh(); }, 50);
}

function rememberWorkspaceEditorHistory() {
  if (!editor || !S.activeFile || typeof editor.getHistory !== 'function') return;
  WORKSPACE_EDITOR_HISTORIES.set(S.activeFile, editor.getHistory());
}

function restoreWorkspaceEditorHistory(path, content) {
  if (!editor) return;
  editor.setValue(content || '');
  if (typeof editor.clearHistory === 'function') editor.clearHistory();
  const history = WORKSPACE_EDITOR_HISTORIES.get(path);
  if (history && typeof editor.setHistory === 'function') editor.setHistory(history);
}

function hasNativeWorkspaceSupport() {
  return !!(window.showDirectoryPicker && window.indexedDB);
}

function openWorkspaceHandleDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(WORKSPACE_HANDLE_DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(WORKSPACE_HANDLE_STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Unable to open workspace storage'));
  });
}

async function getStoredWorkspaceHandle() {
  const db = await openWorkspaceHandleDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction(WORKSPACE_HANDLE_STORE, 'readonly')
      .objectStore(WORKSPACE_HANDLE_STORE).get(WORKSPACE_HANDLE_KEY);
    request.onsuccess = () => { db.close(); resolve(request.result || null); };
    request.onerror = () => { db.close(); reject(request.error); };
  });
}

async function storeWorkspaceHandle(handle) {
  const db = await openWorkspaceHandleDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction(WORKSPACE_HANDLE_STORE, 'readwrite')
      .objectStore(WORKSPACE_HANDLE_STORE).put(handle, WORKSPACE_HANDLE_KEY);
    request.onsuccess = () => { db.close(); resolve(); };
    request.onerror = () => { db.close(); reject(request.error); };
  });
}

function updateWorkspaceStatus(text, connected = false) {
  const status = document.getElementById('workspace-folder-status');
  if (!status) return;
  let textNode = status.querySelector('.workspace-folder-status-text');
  if (!textNode) {
    status.innerHTML = '<span class="workspace-folder-status-icon" aria-hidden="true"><svg viewBox="0 0 16 16" fill="currentColor"><path d="M1.5 3.5h4l1.2 1.4h7.8v7.6a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-9z"/></svg></span><span class="workspace-folder-status-text"></span>';
    textNode = status.querySelector('.workspace-folder-status-text');
  }
  textNode.textContent = text;
  status.classList.toggle('connected', connected);
  status.title = text;
}

function persistBrowserWorkspace() {
  if (!localWorkspaceHandle) {
    const save = () => localStorage.setItem(accountStorageKey('mongosandbox_files'), JSON.stringify(S.files));
    try { save(); } catch (error) {
      // Storage is full: the user's files matter more than saved assistant chats.
      if (typeof AssistantChats === 'undefined' || !AssistantChats.makeRoom()) throw error;
      save();
    }
  }
}

function resetOpenWorkspaceTabs() {
  document.querySelectorAll('#tabbar .tab:not(.tab-add)').forEach(tab => tab.remove());
  S.tabs = [];
  S.activeFile = null;
  S.activeFolder = null;
}

function isTextWorkspaceFile(file) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  return !ext || ['txt','log','csv','js','jsx','mjs','cjs','ts','tsx','py','java','c','h','cpp','cc','cxx','hpp','cs','go','rs','swift','kt','php','rb','dart','scala','lua','ex','exs','zig','html','htm','css','scss','sass','less','json','jsonc','json5','xml','yaml','yml','md','markdown','sh','bash','zsh','fish','ps1','sql','sqlite','sqlite3','db','db3','mongo','graphql','gql','vue','svelte','bat','toml','ini','env','asm'].includes(ext);
}

let workspacePreviewUrl = null;
let workspaceGeneratedPreviewUrls = [];
let workspacePreviewLayoutState = null;
let workspacePreviewTransform = { scale: 1, rotation: 0 };

function setWorkspacePreviewLayout(active) {
  const consoleEl = document.getElementById('console');
  const consoleResizer = document.getElementById('console-resizer');
  const inspector = document.getElementById('inspector');
  const consoleButton = document.getElementById('btn-toggle-console');
  const inspectorButton = document.getElementById('btn-toggle-inspector');
  if (active) {
    if (!workspacePreviewLayoutState) {
      workspacePreviewLayoutState = {
        consoleDisplay: consoleEl ? consoleEl.style.display : '',
        consoleHeight: consoleEl ? consoleEl.style.height : '',
        resizerDisplay: consoleResizer ? consoleResizer.style.display : '',
        inspectorDisplay: inspector ? inspector.style.display : '',
      };
    }
    if (consoleEl) consoleEl.style.display = 'none';
    if (consoleResizer) consoleResizer.style.display = 'none';
    if (inspector) inspector.style.display = 'none';
    if (consoleButton) consoleButton.classList.remove('active');
    if (inspectorButton) inspectorButton.classList.remove('active');
  } else if (workspacePreviewLayoutState) {
    const state = workspacePreviewLayoutState;
    if (consoleEl) { consoleEl.style.display = state.consoleDisplay; consoleEl.style.height = state.consoleHeight; }
    if (consoleResizer) consoleResizer.style.display = state.resizerDisplay;
    if (inspector) inspector.style.display = state.inspectorDisplay;
    if (consoleButton) consoleButton.classList.toggle('active', state.consoleDisplay !== 'none');
    if (inspectorButton) inspectorButton.classList.toggle('active', state.inspectorDisplay !== 'none');
    workspacePreviewLayoutState = null;
    setTimeout(() => { if (editor) editor.refresh(); }, 50);
  }
}

function getWorkspacePreviewKind(name) {
  const ext = String(name || '').toLowerCase().split('.').pop() || '';
  if (['png','jpg','jpeg','gif','webp','bmp','svg','avif','ico'].includes(ext)) return 'image';
  if (['mp4','webm','ogv','mov','m4v'].includes(ext)) return 'video';
  if (['mp3','wav','ogg','oga','m4a','aac','flac'].includes(ext)) return 'audio';
  if (ext === 'pdf') return 'pdf';
  if (ext === 'pptx') return 'pptx';
  if (['doc','docx','odt','ppt','pptx','xls','xlsx','csv'].includes(ext)) return 'document';
  return null;
}

function clearWorkspaceFilePreview() {
  if (workspacePreviewUrl) URL.revokeObjectURL(workspacePreviewUrl);
  workspacePreviewUrl = null;
  workspaceGeneratedPreviewUrls.forEach(url => URL.revokeObjectURL(url));
  workspaceGeneratedPreviewUrls = [];
  const preview = document.getElementById('workspace-file-preview');
  const wrap = document.getElementById('cm-wrap');
  if (preview) {
    preview.classList.remove('active');
    preview.innerHTML = '';
  }
  if (wrap) wrap.classList.remove('preview-active');
  setWorkspacePreviewLayout(false);
}

function applyWorkspacePreviewTransform() {
  const content = document.querySelector('#workspace-file-preview .workspace-preview-content');
  if (!content) return;
  // `zoom` changes layout dimensions, so the stage scrollbars follow the
  // actual preview instead of zooming the surrounding editor shell.
  content.style.zoom = String(workspacePreviewTransform.scale);
  content.style.transform = `rotate(${workspacePreviewTransform.rotation}deg)`;
  content.style.transformOrigin = 'center center';
  const label = document.getElementById('workspace-preview-zoom');
  if (label) label.textContent = `${Math.round(workspacePreviewTransform.scale * 100)}%`;
}

function changeWorkspacePreviewZoom(delta) {
  workspacePreviewTransform.scale = Math.min(4, Math.max(0.25, workspacePreviewTransform.scale + delta));
  applyWorkspacePreviewTransform();
}

function rotateWorkspacePreview(delta) {
  workspacePreviewTransform.rotation = (workspacePreviewTransform.rotation + delta + 360) % 360;
  applyWorkspacePreviewTransform();
}

function resetWorkspacePreviewTransform() {
  workspacePreviewTransform = { scale: 1, rotation: 0 };
  applyWorkspacePreviewTransform();
}

function createWorkspacePreviewChrome(preview, file, kind) {
  const toolbar = document.createElement('div');
  toolbar.className = 'workspace-preview-toolbar';
  toolbar.dataset.previewKind = kind;
  const title = document.createElement('span');
  title.className = 'workspace-preview-title';
  title.textContent = file.name;
  toolbar.append(title);

  // Every supported preview gets the same compact viewer chrome. PDF still
  // renders through the browser's native PDF engine inside the stage, while
  // the shared controls keep the surrounding file experience consistent.
  if (kind) {
    const controls = document.createElement('div');
    controls.className = 'workspace-preview-controls';
    const addButton = (label, text, handler) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.title = label;
      button.setAttribute('aria-label', label);
      button.textContent = text;
      button.addEventListener('click', handler);
      controls.appendChild(button);
    };
    addButton('Zoom out', '−', () => changeWorkspacePreviewZoom(-0.1));
    const zoom = document.createElement('span');
    zoom.id = 'workspace-preview-zoom';
    zoom.className = 'workspace-preview-zoom';
    zoom.textContent = '100%';
    controls.appendChild(zoom);
    addButton('Zoom in', '+', () => changeWorkspacePreviewZoom(0.1));
    addButton('Rotate clockwise', '↻', () => rotateWorkspacePreview(90));
    addButton('Reset view', '⟳', resetWorkspacePreviewTransform);
    addButton('Download file', '⇩', () => {
      if (!workspacePreviewUrl) return;
      const link = document.createElement('a');
      link.href = workspacePreviewUrl;
      link.download = file.name;
      link.click();
    });
    addButton('Print preview', '⎙', () => {
      if (!workspacePreviewUrl) return;
      const printWindow = window.open(workspacePreviewUrl, '_blank', 'noopener');
      if (printWindow) printWindow.addEventListener('load', () => printWindow.print(), { once: true });
    });
    toolbar.appendChild(controls);
  }
  preview.appendChild(toolbar);
  const stage = document.createElement('div');
  stage.className = 'workspace-preview-stage';
  const content = document.createElement('div');
  content.className = 'workspace-preview-content';
  stage.appendChild(content);
  preview.appendChild(stage);
  workspacePreviewTransform = { scale: 1, rotation: 0 };
  applyWorkspacePreviewTransform();
  return content;
}

function normalizePptxTarget(target) {
  const parts = `ppt/slides/${String(target || '').replace(/^\//, '')}`.split('/');
  const normalized = [];
  parts.forEach(part => {
    if (!part || part === '.') return;
    if (part === '..') normalized.pop(); else normalized.push(part);
  });
  return normalized.join('/');
}

async function renderPptxPreview(source, content) {
  if (!window.JSZip) throw new Error('PPTX preview engine is not available. Check your network connection and reload.');
  const zip = await window.JSZip.loadAsync(await source.arrayBuffer());
  const slideNames = Object.keys(zip.files)
    .filter(name => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => Number(a.match(/slide(\d+)/i)[1]) - Number(b.match(/slide(\d+)/i)[1]));
  if (!slideNames.length) throw new Error('This presentation does not contain readable slides.');
  const parser = new DOMParser();
  let pageWidth = 13.333;
  let pageHeight = 7.5;
  if (zip.files['ppt/presentation.xml']) {
    const presentationXml = parser.parseFromString(await zip.files['ppt/presentation.xml'].async('text'), 'application/xml');
    const size = presentationXml.getElementsByTagName('p:sldSz')[0];
    if (size) {
      pageWidth = Math.max(1, Number(size.getAttribute('cx')) / 914400 || pageWidth);
      pageHeight = Math.max(1, Number(size.getAttribute('cy')) / 914400 || pageHeight);
    }
  }
  content.classList.add('workspace-pptx-content');
  const pageLabel = document.querySelector('.workspace-preview-page');
  if (pageLabel) pageLabel.textContent = `1 / ${slideNames.length}`;
  for (let index = 0; index < slideNames.length; index++) {
    const slideName = slideNames[index];
    const xml = parser.parseFromString(await zip.files[slideName].async('text'), 'application/xml');
    const slide = document.createElement('section');
    slide.className = 'workspace-pptx-slide';
    const label = document.createElement('div');
    label.className = 'workspace-pptx-slide-number';
    label.textContent = `Slide ${index + 1}`;
    slide.appendChild(label);
    slide.style.aspectRatio = `${pageWidth} / ${pageHeight}`;
    const shapeFrame = node => {
      const transform = node.getElementsByTagName('a:xfrm')[0];
      const offset = transform?.getElementsByTagName('a:off')[0];
      const extent = transform?.getElementsByTagName('a:ext')[0];
      if (!offset || !extent) return null;
      return {
        left: (Number(offset.getAttribute('x')) / 914400 / pageWidth) * 100,
        top: (Number(offset.getAttribute('y')) / 914400 / pageHeight) * 100,
        width: (Number(extent.getAttribute('cx')) / 914400 / pageWidth) * 100,
        height: (Number(extent.getAttribute('cy')) / 914400 / pageHeight) * 100,
      };
    };
    const positionShape = (element, frame) => {
      if (!frame) return;
      element.style.left = `${frame.left}%`;
      element.style.top = `${frame.top}%`;
      element.style.width = `${frame.width}%`;
      element.style.height = `${frame.height}%`;
    };
    [...xml.getElementsByTagName('p:sp')].forEach(shape => {
      const textNodes = [...shape.getElementsByTagName('a:t')].map(node => node.textContent).filter(Boolean);
      if (!textNodes.length) return;
      const text = document.createElement('div');
      text.className = 'workspace-pptx-text';
      text.textContent = textNodes.join('');
      const runSize = shape.getElementsByTagName('a:rPr')[0]?.getAttribute('sz');
      if (runSize) text.style.fontSize = `${Math.max(8, Number(runSize) / 100)}pt`;
      positionShape(text, shapeFrame(shape));
      slide.appendChild(text);
    });
    const relName = `ppt/slides/_rels/${slideName.split('/').pop()}.rels`;
    const relationships = {};
    if (zip.files[relName]) {
      const relXml = parser.parseFromString(await zip.files[relName].async('text'), 'application/xml');
      [...relXml.getElementsByTagName('Relationship')].forEach(rel => {
        relationships[rel.getAttribute('Id')] = normalizePptxTarget(rel.getAttribute('Target'));
      });
    }
    for (const blip of [...xml.getElementsByTagName('a:blip')]) {
      const target = relationships[blip.getAttribute('r:embed')];
      if (!target || !zip.files[target]) continue;
      const bytes = await zip.files[target].async('uint8array');
      const ext = target.split('.').pop().toLowerCase();
      const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml' }[ext] || 'application/octet-stream';
      const image = document.createElement('img');
      image.className = 'workspace-pptx-image';
      image.src = URL.createObjectURL(new Blob([bytes], { type: mime }));
      workspaceGeneratedPreviewUrls.push(image.src);
      image.alt = `Slide ${index + 1} image`;
      positionShape(image, shapeFrame(blip.closest('p:pic') || blip));
      slide.appendChild(image);
    }
    if (!slide.querySelector('.workspace-pptx-text, .workspace-pptx-image')) {
      const empty = document.createElement('div');
      empty.className = 'workspace-pptx-empty';
      empty.textContent = 'Slide contains visual elements that this browser preview cannot reproduce.';
      slide.appendChild(empty);
    }
    content.appendChild(slide);
  }
}

function previewMessage(title, detail) {
  const preview = document.getElementById('workspace-file-preview');
  if (!preview) return;
  preview.innerHTML = '';
  const card = document.createElement('div');
  card.className = 'workspace-preview-card';
  const heading = document.createElement('strong');
  heading.textContent = title;
  const text = document.createElement('span');
  text.textContent = detail;
  card.append(heading, text);
  preview.appendChild(card);
}

async function getWorkspaceFileObject(path) {
  if (!localWorkspaceHandle) return null;
  const { parent, name } = workspaceParentPath(path);
  const directory = await getDirectoryAtPath(localWorkspaceHandle, parent, false);
  const handle = await directory.getFileHandle(name, { create: false });
  return handle.getFile();
}

async function showWorkspaceFilePreview(file, kind) {
  const preview = document.getElementById('workspace-file-preview');
  const wrap = document.getElementById('cm-wrap');
  if (!preview || !wrap) return;
  clearWorkspaceFilePreview();
  preview.classList.add('active');
  wrap.classList.add('preview-active');
  setWorkspacePreviewLayout(true);
  const content = createWorkspacePreviewChrome(preview, file, kind);
  try {
    const source = await getWorkspaceFileObject(file.path);
    if (!source) {
      const card = document.createElement('div'); card.className = 'workspace-preview-card';
      card.textContent = 'Connect a local folder to preview this file.'; content.appendChild(card);
      return;
    }
    if (S.activeFile !== file.path) return;
    if (kind === 'pptx') {
      workspacePreviewUrl = URL.createObjectURL(source);
      await renderPptxPreview(source, content);
      applyWorkspacePreviewTransform();
      return;
    }
    workspacePreviewUrl = URL.createObjectURL(source);
    let element;
    if (kind === 'image') {
      element = document.createElement('img');
      element.alt = file.name;
    } else if (kind === 'video') {
      element = document.createElement('video');
      element.controls = true;
      element.autoplay = false;
    } else if (kind === 'audio') {
      element = document.createElement('audio');
      element.controls = true;
    } else if (kind === 'pdf') {
      element = document.createElement('iframe');
      element.title = file.name;
    }
    if (element) {
      element.className = `workspace-preview-${kind}`;
      element.src = workspacePreviewUrl;
      content.appendChild(element);
    } else {
      const card = document.createElement('div'); card.className = 'workspace-preview-card';
      const heading = document.createElement('strong'); heading.textContent = 'Document preview';
      const detail = document.createElement('span'); detail.textContent = `${file.name} is available from the selected folder but is not directly editable in the browser.`;
      card.append(heading, detail);
      const link = document.createElement('a');
      link.href = workspacePreviewUrl;
      link.download = file.name;
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = 'Open or download file';
      link.className = 'workspace-preview-link';
      card.appendChild(link); content.appendChild(card);
    }
    applyWorkspacePreviewTransform();
  } catch (error) {
    const card = document.createElement('div'); card.className = 'workspace-preview-card';
    card.textContent = error.message || 'The browser could not read this file.'; content.appendChild(card);
  }
}

async function readWorkspaceDirectory(directoryHandle, prefix = '', result = []) {
  for await (const [name, entry] of directoryHandle.entries()) {
    if (entry.kind === 'directory') {
      if (WORKSPACE_SKIP_DIRECTORIES.has(name)) continue;
      const path = prefix ? `${prefix}/${name}` : name;
      result.push({ name, path, type: 'folder', content: '', expanded: true });
      await readWorkspaceDirectory(entry, path, result);
      continue;
    }
    const file = await entry.getFile();
    const path = prefix ? `${prefix}/${name}` : name;
    let content = '';
    if (file.size <= WORKSPACE_MAX_TEXT_FILE_BYTES && isTextWorkspaceFile(file)) {
      try { content = await file.text(); } catch (_) { content = ''; }
    }
    result.push({ name, path, type: 'file', content });
  }
  return result;
}

async function loadDirectoryWorkspace(handle) {
  const oldExpanded = new Map(S.files.filter(f => f.type === 'folder').map(f => [f.path, f.expanded]));
  const files = await readWorkspaceDirectory(handle);
  WORKSPACE_EDITOR_HISTORIES.clear();
  files.forEach(file => {
    if (file.type === 'folder' && oldExpanded.has(file.path)) file.expanded = oldExpanded.get(file.path);
  });
  localWorkspaceHandle = handle;
  S.files = files;
  const validPaths = new Set(files.filter(f => f.type === 'file').map(f => f.path));
  S.tabs = S.tabs.filter(path => validPaths.has(path));
  document.querySelectorAll('#tabbar .tab:not(.tab-add)').forEach(tab => {
    const path = tab.dataset.path || '';
    if (!validPaths.has(path)) tab.remove();
  });
  if (!validPaths.has(S.activeFile)) {
    S.activeFile = null;
    if (editor) editor.setValue('');
  } else if (editor) {
    const active = S.files.find(f => f.path === S.activeFile);
    if (active) editor.setValue(active.content);
  }
  updateWorkspaceStatus(`Local folder: ${handle.name}`, true);
  renderFileTree();
  updateActiveTabStyle();
}

async function getDirectoryAtPath(rootHandle, path, create = false) {
  let current = rootHandle;
  for (const part of String(path || '').split('/').filter(Boolean)) {
    current = await current.getDirectoryHandle(part, { create });
  }
  return current;
}

function workspaceParentPath(path) {
  const parts = String(path || '').split('/').filter(Boolean);
  return { parent: parts.slice(0, -1).join('/'), name: parts[parts.length - 1] };
}

async function writeWorkspaceFile(path, content) {
  if (!localWorkspaceHandle) return;
  const { parent, name } = workspaceParentPath(path);
  const directory = await getDirectoryAtPath(localWorkspaceHandle, parent, true);
  const handle = await directory.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  await writable.write(content);
  await writable.close();
}

async function createWorkspaceDirectory(path) {
  if (!localWorkspaceHandle) return;
  const { parent, name } = workspaceParentPath(path);
  const directory = await getDirectoryAtPath(localWorkspaceHandle, parent, true);
  await directory.getDirectoryHandle(name, { create: true });
}

async function removeWorkspaceEntry(path, type) {
  if (!localWorkspaceHandle) return;
  const { parent, name } = workspaceParentPath(path);
  const directory = await getDirectoryAtPath(localWorkspaceHandle, parent, false);
  await directory.removeEntry(name, { recursive: type === 'folder' });
}

async function copyDirectoryContents(source, target) {
  for await (const [name, entry] of source.entries()) {
    if (entry.kind === 'directory') {
      const child = await target.getDirectoryHandle(name, { create: true });
      await copyDirectoryContents(entry, child);
    } else {
      const sourceFile = await entry.getFile();
      const child = await target.getFileHandle(name, { create: true });
      const writable = await child.createWritable();
      await writable.write(await sourceFile.arrayBuffer());
      await writable.close();
    }
  }
}

async function renameWorkspaceEntry(oldPath, newPath, type) {
  if (!localWorkspaceHandle) return;
  const oldEntry = workspaceParentPath(oldPath);
  const newEntry = workspaceParentPath(newPath);
  const oldParent = await getDirectoryAtPath(localWorkspaceHandle, oldEntry.parent, false);
  const newParent = await getDirectoryAtPath(localWorkspaceHandle, newEntry.parent, true);
  if (type === 'folder') {
    const source = await oldParent.getDirectoryHandle(oldEntry.name);
    const target = await newParent.getDirectoryHandle(newEntry.name, { create: true });
    await copyDirectoryContents(source, target);
  } else {
    const source = await oldParent.getFileHandle(oldEntry.name);
    const sourceFile = await source.getFile();
    const target = await newParent.getFileHandle(newEntry.name, { create: true });
    const writable = await target.createWritable();
    await writable.write(await sourceFile.arrayBuffer());
    await writable.close();
  }
  await oldParent.removeEntry(oldEntry.name, { recursive: type === 'folder' });
}

function scheduleWorkspaceFileWrite(file) {
  if (!localWorkspaceHandle || !file || file.type !== 'file') return;
  clearTimeout(workspaceWriteTimer);
  workspaceWriteTimer = setTimeout(async () => {
    try {
      await writeWorkspaceFile(file.path, file.content);
    } catch (error) {
      console.error('workspace write error:', error);
      logOutput(`[error] Could not save ${file.name}: ${error.message}`);
    }
  }, 250);
}

async function chooseWorkspaceFolder(event) {
  if (event) event.stopPropagation();
  if (!window.showDirectoryPicker) {
    alert('Local folders are not supported in this browser. Use the latest Chrome or Edge over HTTPS.');
    return;
  }
  try {
    const previousFiles = localWorkspaceHandle ? [] : S.files.filter(Boolean).map(file => ({ ...file }));
    const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
    const permission = await handle.requestPermission({ mode: 'readwrite' });
    if (permission !== 'granted') throw new Error('Write permission was not granted for this folder.');
    await storeWorkspaceHandle(handle);
    await loadDirectoryWorkspace(handle);
    if (previousFiles.length && confirm(`Import the current browser workspace into “${handle.name}”?`)) {
      for (const file of previousFiles) {
        if (file.type === 'folder') await createWorkspaceDirectory(file.path);
        else await writeWorkspaceFile(file.path, file.content || '');
      }
      await loadDirectoryWorkspace(handle);
    }
  } catch (error) {
    if (error && error.name !== 'AbortError') {
      console.error('chooseWorkspaceFolder error:', error);
      alert(`Could not open the local folder: ${error.message}`);
    }
  }
}

async function loadFiles() {
  try {
    if (hasNativeWorkspaceSupport()) {
      const storedHandle = await getStoredWorkspaceHandle().catch(() => null);
      if (storedHandle) {
        const permission = await storedHandle.queryPermission({ mode: 'readwrite' }).catch(() => 'denied');
        if (permission === 'granted') {
          await loadDirectoryWorkspace(storedHandle);
          return;
        }
      }
      updateWorkspaceStatus('Browser workspace · choose a local folder', false);
    } else {
      updateWorkspaceStatus('Browser workspace · local folder access unavailable', false);
    }

    // Safe fallback for browsers without File System Access API support.
    let localFiles = JSON.parse(localStorage.getItem(accountStorageKey('mongosandbox_files')) || '[]');
    
    // Filter out legacy files
    const legacyPaths = ['01_find_paid.mongo', '02_aggregate_pipeline.mongo', 'kishor.mongo'];
    localFiles = localFiles.filter(lf => !legacyPaths.includes(lf.path));

    // Keep the workspace empty until the user explicitly creates a file.
    
    S.files = localFiles;
    persistBrowserWorkspace();
    
    renderFileTree();
    
    // Do not open default files automatically on load so that the welcome page stays active
    // if (!S.tabs.length && S.files.length) {
    //   const defaultFile = S.files.find(f => f.type === 'file');
    //   if (defaultFile) openFileInTab(defaultFile.path);
    // }
  } catch(e) {
    console.error('loadFiles error:', e);
  }
}

const EMBEDDED_ICONS = window.CODEXA_EMBEDDED_ICONS || {};
function embeddedIconMarkup(iconPath, alt, title) {
  const svg = EMBEDDED_ICONS[iconPath];
  if (svg) {
    return `<span class="file-type-icon inline-svg-icon" role="img" aria-label="${alt || 'File'}" title="${title || alt || ''}">${svg}</span>`;
  }
  return `<span class="file-type-icon inline-svg-icon" role="img" aria-label="${alt || 'File'}" title="${title || alt || ''}"></span>`;
}
const SVG_MONGO_LEAF = embeddedIconMarkup('icons/material/database.svg', 'MongoDB', 'MongoDB');
const SVG_FOLDER_ICON = embeddedIconMarkup('icons/material/folder-base.svg', 'Folder', 'Folder');
const SVG_FILE_ICON = embeddedIconMarkup('icons/material/document.svg', 'File', 'File');
function fileIconLegacy(name) {
  const ext = (name.split('.').pop() || '').toLowerCase();
  const marks = {
    js: '<path fill="#1e1e1e" d="M5 11.7c.4.7.9 1 1.6 1 .6 0 .9-.3.9-.7 0-.4-.3-.6-1-.9l-.3-.1c-1-.4-1.5-1-1.5-1.9 0-1 .8-1.7 1.9-1.7.9 0 1.5.4 1.9 1.2l-1 .6c-.2-.4-.5-.6-.9-.6-.3 0-.5.2-.5.5 0 .3.2.4.8.7l.3.1c1.1.5 1.7 1 1.7 2.1 0 1.2-.9 1.9-2.3 1.9-1.2 0-2-.6-2.4-1.5zM9.6 7.5h4v1.1h-1.4v4h-1.2v-4H9.6z"/>',
    mongo: '<path fill="#fff" d="M10.1 2.7c-.9 1.8-2.2 3.3-2.2 5.7 0 2.2 1.1 3.6 1.4 5.1.2-1.2.8-2.2 1.1-3.5.5-2.4.1-4.7-.3-7.3z"/>',
    sql: '<path fill="#fff" d="M5 6h6v1H5zm0 2h6v1H5zm0 2h4v1H5z"/><path fill="#fff" d="M11 11h2v1h-2z"/>',
    sqlite: '<path fill="#12343b" d="M5 6h6v1H5zm0 2h6v1H5zm0 2h4v1H5z"/>',
    json: '<path fill="#1e1e1e" d="M7 4.5c-.8 0-1.2.5-1.2 1.3v.8c0 .5-.2.7-.7.7v1c.5 0 .7.2.7.7v.8c0 .8.4 1.3 1.2 1.3v-.9c-.3 0-.4-.2-.4-.6v-.8c0-.6-.2-.9-.6-1 .4-.1.6-.4.6-1v-.8c0-.4.1-.6.4-.6zm2 0v.9c.3 0 .4.2.4.6v.8c0 .6.2.9.6 1-.4.1-.6.4-.6 1v.8c0 .4-.1.6-.4.6v.9c.8 0 1.2-.5 1.2-1.3v-.8c0-.5.2-.7.7-.7v-1c-.5 0-.7-.2-.7-.7v-.8c0-.8-.4-1.3-1.2-1.3z"/>',
    py: '<path fill="#ffd343" d="M8 3.5H6.2c-1.2 0-1.8.6-1.8 1.8v1.8h2.8V8H4.4v1.2H8c1.2 0 1.8-.6 1.8-1.8V5.3C9.8 4.1 9.2 3.5 8 3.5zm-1.2 1.3h1v1h-1z"/><path fill="#3776ab" d="M8 12.5h1.8c1.2 0 1.8-.6 1.8-1.8V8.9H8.8V8H12v-1.2H8c-1.2 0-1.8.6-1.8 1.8v2.1c0 1.2.6 1.8 1.8 1.8zm1.2-1.3h-1v-1h1z"/>',
    cpp: '<path fill="#fff" d="M5.7 7.3a2.7 2.7 0 1 0 0 5.4c.8 0 1.5-.3 2- .9l-.8-.7c-.3.3-.7.5-1.2.5a1.6 1.6 0 1 1 0-3.2c.5 0 .9.2 1.2.5l.8-.7c-.5-.6-1.2-.9-2-.9zm4.5 0h-1v1.9H8.3v1h.9v1.9h1v-1.9h1v-1h-1z"/>',
    c: '<path fill="#fff" d="M7 7.3a2.7 2.7 0 1 0 0 5.4c.8 0 1.5-.3 2-.9l-.8-.7c-.3.3-.7.5-1.2.5a1.6 1.6 0 1 1 0-3.2c.5 0 .9.2 1.2.5l.8-.7c-.5-.6-1.2-.9-2-.9z"/>',
    java: '<path fill="#fff" d="M8.8 3.5c1.1 1-.2 1.7-.3 2.4-.1.6.7 1 .7 1S7 6.6 7 5.7c0-.7 1.2-1.3 1.8-2.2zM5.2 9.7c.7.4 1.6.6 2.8.6s2.1-.2 2.8-.6c-.1.9-1.1 1.5-2.8 1.5s-2.7-.6-2.8-1.5zM6 12c.6.3 1.3.4 2 .4s1.4-.1 2-.4c-.2.6-.9.9-2 .9s-1.8-.3-2-.9z"/>'
  };
  const colors = { mongo:'#47a248', js:'#f7df1e', sql:'#cc7832', sqlite:'#80cbc4', json:'#cbcb41', py:'#3776ab', cpp:'#519aba', c:'#519aba', java:'#b07219' };
  const color = colors[ext] || '#a7a7a7';
  return `<svg class="file-type-icon" viewBox="0 0 16 16" aria-label="${ext || 'file'}" role="img"><path fill="${color}" d="M2 1h8l4 4v10H2z"/><path fill="#fff" opacity=".9" d="M10 1v4h4z"/>${marks[ext] || '<path fill="#fff" d="M5 7h6v1H5zm0 2h6v1H5z"/>'}</svg>`;
}

function getFileIconName(filename) {
  const base = String(filename || '').split('/').pop().toLowerCase();
  const special = { dockerfile: 'docker', makefile: 'document', 'package.json': 'json', 'package-lock.json': 'json', 'pnpm-lock.yaml': 'yaml', 'readme.md': 'markdown', license: 'document' };
  if (special[base]) return special[base];
  const ext = base.includes('.') ? base.slice(base.lastIndexOf('.') + 1) : base;
  const map = { mongo:'database', js:'javascript', jsx:'javascript', mjs:'javascript', cjs:'javascript', ts:'typescript', tsx:'typescript', mts:'typescript', cts:'typescript', c:'c', h:'h', cpp:'cpp', cc:'cpp', cxx:'cpp', hpp:'hpp', java:'java', py:'python', pyw:'python', pyi:'python', cs:'csharp', go:'go', rs:'rust', swift:'swift', kt:'kotlin', kts:'kotlin', php:'php', rb:'ruby', dart:'dart', scala:'scala', lua:'lua', r:'r', ex:'elixir', exs:'elixir', zig:'zig', html:'html', htm:'html', css:'css', scss:'css', sass:'css', less:'css', json:'json', jsonc:'json', json5:'json', xml:'xml', yaml:'yaml', yml:'yaml', md:'markdown', markdown:'markdown', sh:'console', bash:'console', zsh:'console', fish:'console', ps1:'powershell', sql:'database', sqlite:'database', sqlite3:'database', db:'database', db3:'database', graphql:'graphql', gql:'graphql', vue:'vue', svelte:'svelte', bat:'console', toml:'toml', ini:'settings', env:'document', asm:'assembly' };
  return map[ext] || 'document';
}

// Local official Material Icon Theme SVG; no runtime network dependency.
function fileIcon(name) {
  const icon = getFileIconName(name);
  return embeddedIconMarkup(`icons/material/${icon}.svg`, `${icon} file`, icon);
}

function toggleFolder(path) {
  const folder = S.files.find(f => f.type === 'folder' && f.path === path);
  if (!folder) return;
  S.activeFolder = path;   // the open file stays active: what is typed in it must still be saved
  folder.expanded = folder.expanded === false;
  persistBrowserWorkspace();
  renderFileTree();
}

function selectWorkspaceRoot(event) {
  // VS Code-style explorer behavior: clicking unused list space selects the
  // workspace root, while clicks on an item continue to use that item's
  // normal handler.
  if (event && event.target && event.target.closest('.file-item, button, input')) return;
  S.activeFolder = '';     // the root itself (null: follow the open file)
  renderFileTree();
}

function isFileVisible(path) {
  const parts = path.split('/');
  for (let i = 1; i < parts.length; i++) {
    const parent = S.files.find(f => f.type === 'folder' && f.path === parts.slice(0, i).join('/'));
    if (parent && parent.expanded === false) return false;
  }
  return true;
}

function renderFileTree() {
  updateWorkspaceEmptyState();
  const container = document.getElementById('q-list');
  if (!S.files.length) {
    container.innerHTML = `<div class="workspace-empty-state"><div class="workspace-empty-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4"><path d="M3.5 6.5h6l2 2h9v9a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1v-10z"/><path d="M8 13h8M12 10v6"/></svg></div><strong>${localWorkspaceHandle ? 'Folder is empty' : 'No workspace folder selected'}</strong><span>${localWorkspaceHandle ? 'Create a file or choose another folder to get started.' : 'Open a local folder to browse and edit its files.'}</span><button type="button" onclick="chooseWorkspaceFolder(event)">${localWorkspaceHandle ? 'Change folder' : 'Choose local folder'}</button></div>`;
    return;
  }
  
  // Sort: folders first, then files
  const sorted = S.files.filter(f => !f.isDatabasePreview).sort((a,b) => a.path.localeCompare(b.path, undefined, {numeric:true}));
  
  container.innerHTML = sorted.map(f => {
    let icon = f.type === 'folder'
      ? embeddedIconMarkup(`icons/material/${f.expanded === false ? 'folder-base.svg' : 'folder-base-open.svg'}`, 'Folder', 'Folder')
      : fileIcon(f.name);
    if (f.type === 'file' && f.name.toLowerCase().endsWith('.mongo')) icon = SVG_MONGO_LEAF;
    const depth = f.path.split('/').length - 1;
    if (!isFileVisible(f.path)) return '';
    const indentClass = `style="padding-left:${28 + depth * 18}px"`;
    const isFolder = f.type === 'folder';
    const isActive = f.path === (S.activeFolder ?? S.activeFile);
    const folderArrow = isFolder
      ? `<span class="folder-chevron ${f.expanded === false ? '' : 'expanded'}" aria-hidden="true"><svg viewBox="0 0 16 16" focusable="false"><path d="M6 3.5 10.5 8 6 12.5"/></svg></span>`
      : '';
    return `
      <div class="file-item ${isActive ? 'active' : ''}"
           data-path="${esc(f.path)}"
           ${indentClass}
           onclick="${isFolder ? `toggleFolder('${f.path}')` : `openFileInTab('${f.path}')` }"
           oncontextmenu="handleFileContextMenu(event, '${f.path}')">
        ${folderArrow}<span class="file-icon" style="display:flex; align-items:center">${icon}</span>
        <span>${esc(f.name)}</span>
      </div>
    `;
  }).join('');
}

function openFileInTab(path) {
  const file = S.files.find(f => f.path === path);
  if (!file || file.type === 'folder') return;

  if (document.body.classList.contains('workspace-content-active') && typeof closeWorkspaceContent === 'function') {
    closeWorkspaceContent({ restore: false });
  }

  // Save the outgoing tab's undo stack before changing activeFile. CodeMirror
  // itself is shared by all tabs, so its default history is shared as well.
  rememberWorkspaceEditorHistory();
  
  S.activeFile = path;
  // Keep the AI assistant context synchronized with the active editor tab,
  // even when the assistant panel is already open.
  window.WorkspaceAIAssistant?.syncContext?.();
  // New items are created in the selected file's containing folder.
  const parentParts = path.split('/');
  S.activeFolder = null;
  if (!S.tabs.includes(path)) {
    S.tabs.push(path);
    createTabElement(file);
  }
  
  const previewKind = getWorkspacePreviewKind(file.name);
  if (previewKind) {
    restoreWorkspaceEditorHistory(path, '');
    showWorkspaceFilePreview(file, previewKind);
  } else {
    clearWorkspaceFilePreview();
    restoreWorkspaceEditorHistory(path, file.content);
  }
  
  // Dynamically update workspace language and views based on file extension
  let lang = 'mongodb';
  let cmMode = 'javascript';
  let langIndicator = 'Code Terminal';
  
  const lowerPath = file.path.toLowerCase();
  if (lowerPath.endsWith('.py')) {
    lang = 'python';
    cmMode = 'python';
    langIndicator = 'Python 3';
  } else if (/\.(cpp|cc|cxx|h|hpp)$/.test(lowerPath)) {
    lang = 'cpp';
    cmMode = 'text/x-c++src';
    langIndicator = 'C++';
  } else if (lowerPath.endsWith('.c')) {
    lang = 'c';
    cmMode = 'text/x-csrc';
    langIndicator = 'C';
  } else if (lowerPath.endsWith('.java')) {
    lang = 'java';
    cmMode = 'text/x-java';
    langIndicator = 'Java';
  } else if (lowerPath.endsWith('.sql')) {
    lang = 'sql'; cmMode = 'text/x-sql'; langIndicator = 'SQL';
  } else if (lowerPath.endsWith('.js')) {
    lang = getWorkspaceLanguage();
    langIndicator = lang === 'mongodb' ? 'MongoDB Query' : 'JavaScript';
  } else if (lowerPath.endsWith('.mongo') || lowerPath.endsWith('.mongodb')) {
    lang = 'mongodb';
    langIndicator = 'MongoDB Query';
  }
  if (typeof isRunnableWorkspaceFile === 'function' && !isRunnableWorkspaceFile(lowerPath)) {
    lang = 'plain';
    if (/\.(json|jsonc)$/.test(lowerPath)) { cmMode = 'application/json'; langIndicator = 'JSON'; }
    else if (/\.(ts|tsx|jsx|mjs|cjs)$/.test(lowerPath)) { cmMode = 'text/typescript'; langIndicator = 'TypeScript'; }
    else if (/\.(h|hpp)$/.test(lowerPath)) { cmMode = 'text/x-c++src'; langIndicator = 'C/C++ Header'; }
    else { cmMode = null; langIndicator = 'Plain Text'; }
  }
  
  const langIndicatorEl = document.getElementById('sb-lang-indicator');
  if (langIndicatorEl) {
    langIndicatorEl.textContent = langIndicator;
  }

  // Switch workspace console views: MongoDB tabs/Inspector vs Unified Terminal
  if (window.updateWorkspaceConsoleLayout) {
    window.updateWorkspaceConsoleLayout(lang);
  }

  if (typeof setSqlNotebookMode === 'function') {
    setSqlNotebookMode(lang === 'sql');
    if (lang === 'sql' && typeof initializeSqlNotebook === 'function') initializeSqlNotebook(file.content);
  }

  if (editor) {
    editor.setOption('mode', cmMode);
    editor.setOption('readOnly', Boolean(file.isDatabasePreview));
    setTimeout(() => editor.refresh(), 50);
  }

  // A file preview gets the full editor viewport; restore normal console and
  // inspector behavior when the user returns to a text/code file.
  if (previewKind) setWorkspacePreviewLayout(true);

  const inferredCollection = inferCollectionFromQuery(file.content);
  if (inferredCollection) S.activeCollection = inferredCollection;
  const collectionLabel = document.getElementById('sb-coll');
  if (collectionLabel) collectionLabel.textContent = S.activeCollection || 'practice_db';
  if (S.activeCollection) loadSchema(S.activeCollection);
  
  // Update active states
  renderFileTree();
  updateActiveTabStyle();
  showView('ide');
}

function inferCollectionFromQuery(q) {
  const m = q.match(/db\.([A-Za-z0-9_]+)\./);
  return m ? m[1] : null;
}

function createTabElement(file) {
  const tabbar = document.getElementById('tabbar');
  const addBtn = tabbar.querySelector('.tab-add');
  
  const tab = document.createElement('div');
  tab.className = 'tab';
  tab.id = `tab-${escId(file.path)}`;
  tab.dataset.path = file.path;
  tab.title = file.path;
  tab.setAttribute('role', 'tab');
  tab.setAttribute('tabindex', '0');
  tab.innerHTML = `
    <span class="tab-file-icon">${fileIcon(file.name)}</span>
    <span class="tab-label" title="${esc(file.name)}">${esc(file.name)}</span>
    <button class="tab-close" title="Close ${esc(file.name)}" aria-label="Close ${esc(file.name)}" onclick="closeTab('${file.path}', event)">×</button>
  `;
  tab.onclick = () => openFileInTab(file.path);
  tab.onkeydown = event => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      openFileInTab(file.path);
    }
  };
  tabbar.insertBefore(tab, addBtn);
}

function closeTab(path, event) {
  if (event) event.stopPropagation();

  if (S.activeFile === path) rememberWorkspaceEditorHistory();
  WORKSPACE_EDITOR_HISTORIES.delete(path);
  
  const tabEl = document.getElementById(`tab-${escId(path)}`);
  if (tabEl) tabEl.remove();
  
  S.tabs = S.tabs.filter(t => t !== path);
  const closedFile = S.files.find(f => f.path === path);
  if (closedFile && closedFile.isDatabasePreview) {
    S.files = S.files.filter(f => f.path !== path);
  }
  
  if (S.activeFile === path) {
    if (S.tabs.length) {
      openFileInTab(S.tabs[S.tabs.length - 1]);
    } else {
      S.activeFile = null;
      window.WorkspaceAIAssistant?.syncContext?.();
      restoreWorkspaceEditorHistory('', '');
      if (typeof setSqlNotebookMode === 'function') setSqlNotebookMode(false);
    }
  }
  renderFileTree();
  updateWorkspaceEmptyState();
}

function updateActiveTabStyle() {
  document.querySelectorAll('.tab').forEach(el => {
    const isAct = el.id === `tab-${escId(S.activeFile)}`;
    el.classList.toggle('active', isAct);
  });
}

async function saveQuery() {
  if (!S.activeFile) return;
  const content = editor.getValue();
  const file = S.files.find(f => f.path === S.activeFile);
  if (!file) return;
  if (getWorkspacePreviewKind(file.name)) {
    logOutput(`[error] ${file.name} is a preview-only file and cannot be edited as text.`);
    return;
  }
  
  file.content = content;
  
  persistBrowserWorkspace();
  if (localWorkspaceHandle) {
    try {
      await writeWorkspaceFile(file.path, file.content);
      logOutput(`[info] Saved ${file.name} to ${localWorkspaceHandle.name}`);
    } catch (error) {
      logOutput(`[error] Could not save ${file.name}: ${error.message}`);
      return;
    }
  } else {
    logOutput(`[info] Saved ${file.name} to browser workspace`);
  }
  const tabEl = document.getElementById(`tab-${escId(S.activeFile)}`);
  if (tabEl) tabEl.classList.remove('dirty');
}

// ═══════════════════════════════════════════════════════════════════
// CRUD FILE SYSTEM DIALOGS
// ═══════════════════════════════════════════════════════════════════
async function createNewQueryFile(event) {
  if (event) event.stopPropagation();
  if (hasNativeWorkspaceSupport() && !localWorkspaceHandle) {
    await chooseWorkspaceFolder();
    if (!localWorkspaceHandle) return;
  }
  renderInlineCreateInput('file');
}

async function createNewFolder(event) {
  if (event) event.stopPropagation();
  if (hasNativeWorkspaceSupport() && !localWorkspaceHandle) {
    await chooseWorkspaceFolder();
    if (!localWorkspaceHandle) return;
  }
  renderInlineCreateInput('folder');
}

function renderInlineCreateInput(type) {
  // First make sure the file list container is expanded
  if (!S.filesOpen) {
    toggleFileSection();
  }
  
  const container = document.getElementById('q-list');
  // Check if an input is already showing
  if (document.getElementById('inline-create-input')) return;
  
  const selectedParent = S.activeFolder ?? (S.activeFile && S.activeFile.includes('/') ? S.activeFile.split('/').slice(0, -1).join('/') : '');
  const selectedFolder = selectedParent ? S.files.find(f => f.type === 'folder' && f.path === selectedParent) : null;
  if (selectedFolder && selectedFolder.expanded === false) selectedFolder.expanded = true;
  const createDepth = selectedParent ? selectedParent.split('/').length : 0;
  const tempDiv = document.createElement('div');
  tempDiv.className = 'file-item inline-create-container';
  tempDiv.style.paddingLeft = `${28 + createDepth * 18}px`;
  tempDiv.style.background = 'var(--hl2)';
  
  const icon = type === 'folder' ? SVG_FOLDER_ICON : SVG_FILE_ICON;
  tempDiv.innerHTML = `
    <span class="file-icon" style="margin-right: 6px; display: flex; align-items: center">${icon}</span>
    <input id="inline-create-input" 
           placeholder="${type === 'folder' ? 'Folder Name' : 'New File (e.g. solution.cpp, query.js)'}"
           style="flex: 1; background: #2d2d2d; border: 1px solid #007acc; border-radius: 2px; color: #fff; font-size: 12px; outline: none; padding: 2px 4px; font-family: inherit; width: 100%" />
  `;
  
  // Insert directly inside the selected folder, like VS Code's inline create row.
  const folderRow = selectedParent && container.querySelector(`[data-path="${CSS.escape(selectedParent)}"]`);
  if (folderRow) folderRow.insertAdjacentElement('afterend', tempDiv);
  else container.insertBefore(tempDiv, container.firstChild);
  
  const inputEl = document.getElementById('inline-create-input');
  inputEl.focus();
  
  let finished = false;
  const handleFinish = async () => {
    if (finished) return;
    finished = true;
    const name = inputEl.value.trim();
    if (name) {
      if (type === 'file') {
        let filename = name;
        const targetPath = selectedParent ? `${selectedParent}/${filename}` : filename;
        // Preserve exactly what the user typed; never append an extension.
        
        // Check duplicate
        if (S.files.some(f => f.path === targetPath)) {
          alert('File already exists.');
          renderFileTree();
          return;
        }
        
        let starter = `// ${filename}\n`;
        if (filename.toLowerCase().endsWith('.py')) {
          starter = `# Python 3 script\nprint("Hello World")\n`;
        } else if (filename.toLowerCase().endsWith('.cpp')) {
          starter = `#include <iostream>\nusing namespace std;\n\nint main() {\n    cout << "Hello World" << endl;\n    return 0;\n}\n`;
        } else if (filename.toLowerCase().endsWith('.c')) {
          starter = `#include <stdio.h>\n\nint main() {\n    printf("Hello World\\n");\n    return 0;\n}\n`;
        } else if (filename.toLowerCase().endsWith('.java')) {
          const baseName = filename.replace(/\.java$/, '');
          starter = `public class ${baseName} {\n    public static void main(String[] args) {\n        System.out.println("Hello from ${baseName}!");\n    }\n}\n`;
        } else if (filename.toLowerCase().endsWith('.js')) {
          starter = `// JavaScript script\nlet value = 10;\nconsole.log(value);\n`;
        } else if (/\.(mongo|mongodb)$/i.test(filename)) {
          starter = `// MongoDB query\ndb.users.find({});\n`;
        } else if (filename.toLowerCase().endsWith('.sql')) {
          starter = `-- SQL query\nSELECT * FROM users LIMIT 10;\n`;
        }

        const fileObj = {
          name: filename,
          path: targetPath,
          content: starter,
          type: 'file'
        };
        try {
          await writeWorkspaceFile(fileObj.path, fileObj.content);
        } catch (error) {
          alert(`Could not create the file: ${error.message}`);
          renderFileTree();
          return;
        }
        S.files.push(fileObj);
        persistBrowserWorkspace();
        renderFileTree();
        openFileInTab(fileObj.path);
      } else {
        // Folder
        const folderPath = selectedParent ? `${selectedParent}/${name}` : name;
        if (S.files.some(f => f.path === folderPath)) {
          alert('Folder already exists.');
          renderFileTree();
          return;
        }
        
        const folderObj = {
          name: name,
          path: folderPath,
          type: 'folder',
          content: '',
          expanded: true
        };
        try {
          await createWorkspaceDirectory(folderObj.path);
        } catch (error) {
          alert(`Could not create the folder: ${error.message}`);
          renderFileTree();
          return;
        }
        S.files.push(folderObj);
        persistBrowserWorkspace();
        renderFileTree();
      }
    } else {
      renderFileTree();
    }
  };
  
  inputEl.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleFinish();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      renderFileTree();
    }
  });
  
  // Clean up on blur if empty
  inputEl.addEventListener('blur', () => {
    setTimeout(() => {
      if (document.getElementById('inline-create-input') && !finished) {
        handleFinish();
      }
    }, 150);
  });
}

function collapseAllFiles(event) {
  if (event) event.stopPropagation();
  toggleFileSection();
}

function handleFileContextMenu(event, path) {
  event.preventDefault();
  event.stopPropagation();
  
  // Remove any existing context menus
  removeCustomContextMenu();
  
  const menu = document.createElement('div');
  menu.id = 'custom-file-context-menu';
  menu.style.position = 'fixed';
  menu.style.top = event.clientY + 'px';
  menu.style.left = event.clientX + 'px';
  menu.style.background = '#252526';
  menu.style.border = '1px solid #454545';
  menu.style.boxShadow = '0 2px 8px rgba(0,0,0,0.5)';
  menu.style.borderRadius = '3px';
  menu.style.padding = '4px 0';
  menu.style.zIndex = '1000';
  menu.style.minWidth = '120px';
  
  menu.innerHTML = `
    <div class="ctx-item" style="padding: 6px 12px; cursor: pointer; color: #ccc; font-size: 12px; display: flex; align-items: center; gap: 8px" onclick="inlineRenameFile('${path}')">
      <span style="font-size: 12px">✏️</span> Rename
    </div>
    <div class="ctx-item" style="padding: 6px 12px; cursor: pointer; color: #f48771; font-size: 12px; display: flex; align-items: center; gap: 8px" onclick="inlineDeleteFile('${path}')">
      <span style="font-size: 12px">🗑️</span> Delete
    </div>
  `;
  
  // Style hover effect
  let style = document.getElementById('ctx-hover-style');
  if (!style) {
    style = document.createElement('style');
    style.id = 'ctx-hover-style';
    style.textContent = `
      .ctx-item:hover {
        background: #094771 !important;
        color: #fff !important;
      }
    `;
    document.head.appendChild(style);
  }
  
  document.body.appendChild(menu);
  
  // Close menu when clicking outside
  const closeHandler = () => {
    removeCustomContextMenu();
    document.removeEventListener('click', closeHandler);
  };
  setTimeout(() => {
    document.addEventListener('click', closeHandler);
  }, 50);
}

function removeCustomContextMenu() {
  const menu = document.getElementById('custom-file-context-menu');
  if (menu) menu.remove();
  const style = document.getElementById('ctx-hover-style');
  if (style) style.remove();
}

function inlineRenameFile(path) {
  removeCustomContextMenu();
  const file = S.files.find(f => f.path === path);
  if (!file) return;
  
  const items = document.querySelectorAll('.file-item');
  let targetEl = null;
  for (const item of items) {
    if (item.getAttribute('data-path') === path) {
      targetEl = item;
      break;
    }
  }
  
  if (!targetEl) return;
  
  const currentName = file.name;
  const icon = targetEl.querySelector('.file-icon').innerHTML;
  
  targetEl.innerHTML = `
    <span class="file-icon" style="margin-right: 6px; display: flex; align-items: center">${icon}</span>
    <input id="inline-rename-input" 
           value="${esc(currentName)}"
           style="flex: 1; background: #2d2d2d; border: 1px solid #007acc; border-radius: 2px; color: #fff; font-size: 12px; outline: none; padding: 2px 4px; font-family: inherit; width: 100%" />
  `;
  
  const inputEl = document.getElementById('inline-rename-input');
  inputEl.focus();
  inputEl.select();
  
  let finished = false;
  const handleRenameFinish = async () => {
    if (finished) return;
    finished = true;
    const newName = inputEl.value.trim();
    if (newName && newName !== currentName) {
      const oldPath = file.path;
      const parent = oldPath.split('/').slice(0, -1).join('/');
      const newPath = parent ? `${parent}/${newName}` : newName;
      if (S.files.some(item => item.path === newPath)) {
        alert('An item with that name already exists.');
        renderFileTree();
        return;
      }
      try {
        await renameWorkspaceEntry(oldPath, newPath, file.type);
      } catch (error) {
        alert(`Could not rename the item: ${error.message}`);
        renderFileTree();
        return;
      }
      const affected = S.files.filter(item => item.path === oldPath || item.path.startsWith(`${oldPath}/`));
      affected.forEach(item => {
        const suffix = item.path.slice(oldPath.length);
        item.path = `${newPath}${suffix}`;
        if (item.path === newPath) item.name = newName;
      });
      window.WorkspaceAIAssistant?.fileRenamed?.(oldPath, newPath);
      S.tabs = S.tabs.map(tabPath => tabPath === oldPath ? newPath : (tabPath.startsWith(`${oldPath}/`) ? `${newPath}${tabPath.slice(oldPath.length)}` : tabPath));
      const moved = value => value === oldPath || String(value || '').startsWith(`${oldPath}/`);
      if (moved(S.activeFolder)) S.activeFolder = `${newPath}${S.activeFolder.slice(oldPath.length)}`;
      if (moved(S.activeFile)) {
        S.activeFile = `${newPath}${S.activeFile.slice(oldPath.length)}`;
        window.WorkspaceAIAssistant?.syncContext?.();
      }
      persistBrowserWorkspace();
      document.querySelectorAll('#tabbar .tab:not(.tab-add)').forEach(tab => tab.remove());
      S.tabs.forEach(tabPath => {
        const tabFile = S.files.find(item => item.path === tabPath);
        if (tabFile) createTabElement(tabFile);
      });
      renderFileTree();
    } else {
      renderFileTree();
    }
  };
  
  inputEl.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleRenameFinish();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      renderFileTree();
    }
  });
  
  inputEl.addEventListener('blur', () => {
    setTimeout(() => {
      if (!finished) handleRenameFinish();
    }, 150);
  });
}

function inlineDeleteFile(path) {
  removeCustomContextMenu();
  deleteActiveQueryFile(path);
}

function deleteActiveQueryFile(path) {
  if (!confirm(`Are you sure you want to delete '${path}'?`)) return;
  const item = S.files.find(f => f.path === path);
  if (!item) return;
  (async () => {
    try {
      await removeWorkspaceEntry(path, item.type);
      S.tabs.filter(tabPath => tabPath === path || tabPath.startsWith(`${path}/`)).forEach(tabPath => closeTab(tabPath));
      S.files = S.files.filter(f => f.path !== path && !f.path.startsWith(`${path}/`));
      if (S.activeFolder && !S.files.some(f => f.path === S.activeFolder)) S.activeFolder = null;
      persistBrowserWorkspace();
      renderFileTree();
    } catch (error) {
      alert(`Could not delete the item: ${error.message}`);
    }
  })();
}

;
/* js/ui/content.js */
// INTERNAL PUBLIC CONTENT VIEW
// Public information pages remain crawlable at their own URLs, but links from
// the CodeLeaf shell open the same content inside the editor workspace.
const WORKSPACE_CONTENT_ROUTES = new Set([
  '/about',
  '/faq',
  '/guides/sql-playground',
  '/guides/mongodb-playground',
  '/privacy',
  '/terms',
  '/contact',
]);
const WORKSPACE_SHELL_ROUTES = new Set(['/', '/workspace', '/workspaceide']);
const WORKSPACE_CONTENT_PREFIX = '/workspaceide';

const WORKSPACE_CONTENT_CACHE = new Map();
let workspaceContentRequest = null;
let workspaceContentPreviousFile = null;
let workspaceContentPreviousLanguage = null;

function workspaceContentPath(value) {
  try {
    const pathname = new URL(value, window.location.origin).pathname.replace(/\/$/, '') || '/';
    if (pathname.startsWith(`${WORKSPACE_CONTENT_PREFIX}/`)) {
      const contentPath = pathname.slice(WORKSPACE_CONTENT_PREFIX.length) || '/';
      if (WORKSPACE_CONTENT_ROUTES.has(contentPath)) return contentPath;
    }
    return pathname;
  } catch (_) {
    return '';
  }
}

function workspaceContentUrl(path) {
  return `${WORKSPACE_CONTENT_PREFIX}${path}`;
}

function navigateWorkspaceContent(path, replace = false) {
  const url = workspaceContentUrl(path);
  if (window.location.pathname === url) return;
  window.history[replace ? 'replaceState' : 'pushState']({ codeleafRoute: url }, '', url);
}

function isWorkspaceContentRoute(value) {
  return WORKSPACE_CONTENT_ROUTES.has(workspaceContentPath(value));
}

function workspaceContentButton(label, text, handler) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'workspace-content-toolbar-button';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.textContent = text;
  button.addEventListener('click', handler);
  return button;
}

function renderWorkspaceContentLoading(path) {
  const view = document.getElementById('workspace-content-view');
  if (!view) return;
  view.replaceChildren();
  const loading = document.createElement('div');
  loading.className = 'workspace-content-loading';
  loading.innerHTML = '<span class="workspace-content-loader" aria-hidden="true"></span>';
  const message = document.createElement('span');
  message.textContent = `Opening ${path.replace(/^\//, '')}…`;
  loading.appendChild(message);
  view.appendChild(loading);
}

function renderWorkspaceContentError(message) {
  const view = document.getElementById('workspace-content-view');
  if (!view) return;
  view.replaceChildren();
  const error = document.createElement('div');
  error.className = 'workspace-content-error';
  const title = document.createElement('strong');
  title.textContent = 'Unable to open this page';
  const detail = document.createElement('span');
  detail.textContent = message || 'Please try again.';
  const retry = workspaceContentButton('Retry', 'Retry', () => openWorkspaceContent(view.dataset.route));
  error.append(title, detail, retry);
  view.appendChild(error);
}

function buildWorkspaceContentView(route, pageHtml) {
  const view = document.getElementById('workspace-content-view');
  if (!view) return;
  const parsed = new DOMParser().parseFromString(pageHtml, 'text/html');
  const source = parsed.querySelector('main') || parsed.body;
  const documentBody = source.cloneNode(true);
  documentBody.classList.add('workspace-content-document');
  documentBody.querySelectorAll('script, style, link, form').forEach(node => node.remove());

  const shell = document.createElement('div');
  shell.className = 'workspace-content-shell';

  const toolbar = document.createElement('div');
  toolbar.className = 'workspace-content-toolbar';
  const breadcrumb = document.createElement('span');
  breadcrumb.className = 'workspace-content-breadcrumb';
  breadcrumb.textContent = 'CODELEAF  /  GUIDES & INFORMATION';
  const title = document.createElement('span');
  title.className = 'workspace-content-toolbar-title';
  title.textContent = parsed.title.replace(/\s*\|.*$/, '').trim() || 'CodeLeaf information';
  const close = workspaceContentButton('Return to editor', '×', () => closeWorkspaceContent());
  close.classList.add('workspace-content-close');
  toolbar.append(breadcrumb, title, close);

  const scroll = document.createElement('div');
  scroll.className = 'workspace-content-scroll';
  scroll.appendChild(documentBody);
  shell.append(toolbar, scroll);
  view.replaceChildren(shell);
  view.dataset.route = route;

  documentBody.querySelectorAll('a[href]').forEach(link => {
    const href = link.getAttribute('href');
    if (isWorkspaceContentRoute(href)) link.dataset.workspaceContentRoute = workspaceContentPath(href);
  });
}

async function openWorkspaceContent(route, options = {}) {
  const path = workspaceContentPath(route);
  if (!WORKSPACE_CONTENT_ROUTES.has(path)) return false;
  const view = document.getElementById('workspace-content-view');
  const ide = document.getElementById('ide-panel');
  if (!view || !ide) return false;

  if (workspaceContentPreviousFile === null) workspaceContentPreviousFile = S.activeFile || '';
  if (workspaceContentPreviousLanguage === null) {
    const indicator = document.getElementById('sb-lang-indicator');
    workspaceContentPreviousLanguage = indicator ? indicator.textContent : '';
  }
  if (workspaceContentRequest) workspaceContentRequest.abort();
  const request = new AbortController();
  workspaceContentRequest = request;

  showView('ide');
  if (S.sidePanel !== 'resources') setSidePanel('resources');
  if (options.history !== false) navigateWorkspaceContent(path, options.replace === true);
  else navigateWorkspaceContent(path, true);
  ide.classList.add('workspace-content-active');
  document.body.classList.add('workspace-content-active');
  view.hidden = false;
  view.classList.add('active');
  view.dataset.route = path;
  const indicator = document.getElementById('sb-lang-indicator');
  if (indicator) indicator.textContent = 'Guide';
  renderWorkspaceContentLoading(path);

  try {
    let html = WORKSPACE_CONTENT_CACHE.get(path);
    if (!html) {
      const response = await fetch(path, { signal: request.signal, headers: { Accept: 'text/html' } });
      if (!response.ok) throw new Error(`The page returned HTTP ${response.status}.`);
      html = await response.text();
      WORKSPACE_CONTENT_CACHE.set(path, html);
    }
    if (workspaceContentRequest !== request || !view.classList.contains('active') || view.dataset.route !== path) return true;
    buildWorkspaceContentView(path, html);
  } catch (error) {
    if (error && error.name === 'AbortError') return true;
    renderWorkspaceContentError(error && error.message);
  } finally {
    if (workspaceContentRequest === request) workspaceContentRequest = null;
  }
  return true;
}

function closeWorkspaceContent(options = {}) {
  if (workspaceContentRequest) workspaceContentRequest.abort();
  workspaceContentRequest = null;
  const view = document.getElementById('workspace-content-view');
  const ide = document.getElementById('ide-panel');
  if (view) {
    view.hidden = true;
    view.classList.remove('active');
    view.replaceChildren();
    delete view.dataset.route;
  }
  if (ide) ide.classList.remove('workspace-content-active');
  document.body.classList.remove('workspace-content-active');
  if (options.history !== false && window.location.pathname.startsWith(`${WORKSPACE_CONTENT_PREFIX}/`)) {
    window.history.pushState({ codeleafRoute: WORKSPACE_CONTENT_PREFIX }, '', WORKSPACE_CONTENT_PREFIX);
  }
  const indicator = document.getElementById('sb-lang-indicator');
  if (indicator && workspaceContentPreviousLanguage !== null) indicator.textContent = workspaceContentPreviousLanguage;
  const previousFile = workspaceContentPreviousFile;
  workspaceContentPreviousFile = null;
  workspaceContentPreviousLanguage = null;
  if (options.restore !== false && previousFile && typeof openFileInTab === 'function') {
    openFileInTab(previousFile);
  } else if (typeof updateWorkspaceEmptyState === 'function') {
    updateWorkspaceEmptyState();
  }
}

function initWorkspaceContentLinks() {
  document.addEventListener('click', event => {
    const link = event.target.closest('a[href]');
    if (!link) return;
    const resourceLink = link.closest('#panel-resources');
    const internalLink = link.dataset.workspaceContentRoute;
    const path = internalLink || (resourceLink ? workspaceContentPath(link.getAttribute('href')) : '');
    const contentDocumentLink = link.closest('.workspace-content-document');
    if (!WORKSPACE_CONTENT_ROUTES.has(path) && !(contentDocumentLink && WORKSPACE_SHELL_ROUTES.has(path))) return;
    event.preventDefault();
    event.stopPropagation();
    if (contentDocumentLink && WORKSPACE_SHELL_ROUTES.has(path)) {
      closeWorkspaceContent({ restore: false });
      if (path === '/') showView('intro');
      else {
        showView('ide');
        setSidePanel('files');
      }
      return;
    }
    openWorkspaceContent(path);
  });
}

window.addEventListener('DOMContentLoaded', initWorkspaceContentLinks, { once: true });

;
/* js/ui/search.js */
// Workspace search: fast local search over the files already loaded in the browser.
let workspaceSearchReady = false;

function initWorkspaceSearch() {
  const input = document.getElementById('workspace-search-input');
  if (!input) return;
  if (!workspaceSearchReady) {
    workspaceSearchReady = true;
    input.addEventListener('keydown', event => {
      if (event.key === 'Escape') clearWorkspaceSearch();
    });
  }
  input.focus();
  searchWorkspace();
}

function clearWorkspaceSearch() {
  const input = document.getElementById('workspace-search-input');
  if (input) input.value = '';
  searchWorkspace();
  if (input) input.focus();
}

function searchWorkspace() {
  const input = document.getElementById('workspace-search-input');
  const resultsEl = document.getElementById('workspace-search-results');
  const statusEl = document.getElementById('workspace-search-status');
  if (!input || !resultsEl || !statusEl) return;

  const query = input.value.trim();
  if (!query) {
    statusEl.textContent = 'Search across the current workspace';
    resultsEl.innerHTML = '<div class="workspace-search-empty">Type a file name or text to search.</div>';
    return;
  }

  const scope = document.getElementById('workspace-search-scope')?.value || 'all';
  const matchCase = Boolean(document.getElementById('workspace-search-case')?.checked);
  const useRegex = Boolean(document.getElementById('workspace-search-regex')?.checked);
  let matcher;
  try {
    matcher = useRegex ? new RegExp(query, matchCase ? 'g' : 'gi') : null;
  } catch (error) {
    statusEl.textContent = 'Invalid regular expression';
    resultsEl.innerHTML = `<div class="workspace-search-empty search-error">${esc(error.message)}</div>`;
    return;
  }

  const needle = matchCase ? query : query.toLowerCase();
  const files = Array.isArray(S.files) ? S.files : [];
  const results = [];
  files.forEach(file => {
    const path = String(file.path || '');
    const name = String(file.name || path.split('/').pop() || '');
    const nameMatch = scope !== 'content' && (matcher ? testRegex(matcher, name) : (matchCase ? name : name.toLowerCase()).includes(needle));
    if (file.type === 'folder') {
      if (nameMatch) results.push({ file, kind: 'folder', line: 0, snippet: path });
      return;
    }
    if (nameMatch) results.push({ file, kind: 'file', line: 0, snippet: path });
    if (scope === 'names') return;

    const content = String(file.content || '');
    const lines = content.split(/\r?\n/);
    lines.forEach((line, index) => {
      if (results.length >= 300) return;
      const found = matcher ? testRegex(matcher, line) : (matchCase ? line : line.toLowerCase()).includes(needle);
      if (found) results.push({ file, kind: 'content', line: index + 1, snippet: line.trim() || ' ' });
    });
  });

  const fileCount = new Set(results.map(result => result.file.path)).size;
  statusEl.textContent = results.length
    ? `${results.length}${results.length === 300 ? '+' : ''} result${results.length === 1 ? '' : 's'} in ${fileCount} file${fileCount === 1 ? '' : 's'}`
    : 'No matches found';
  resultsEl.innerHTML = results.length ? results.map((result, index) => {
    const label = result.kind === 'folder' ? 'Folder' : result.kind === 'content' ? `Line ${result.line}` : 'File name';
    return `<button type="button" class="workspace-search-result" data-result-index="${index}" role="listitem">
      <span class="workspace-search-result-icon">${result.kind === 'folder' ? '▰' : '▤'}</span>
      <span class="workspace-search-result-main"><span class="workspace-search-result-path">${esc(result.file.path)}</span><span class="workspace-search-result-meta">${label}</span>${result.kind === 'content' ? `<span class="workspace-search-result-snippet">${esc(result.snippet)}</span>` : ''}</span>
    </button>`;
  }).join('') : '<div class="workspace-search-empty">No files or content match this search.</div>';

  resultsEl.querySelectorAll('[data-result-index]').forEach(element => {
    element.addEventListener('click', () => {
      const result = results[Number(element.dataset.resultIndex)];
      if (!result || result.kind === 'folder') return;
      openFileInTab(result.file.path);
      if (result.line > 0 && typeof editor !== 'undefined' && editor) {
        editor.setCursor({ line: result.line - 1, ch: 0 });
        editor.scrollIntoView({ line: result.line - 1, ch: 0 }, 120);
        editor.focus();
      }
    });
  });
}

function testRegex(regex, value) {
  regex.lastIndex = 0;
  return regex.test(value);
}

window.initWorkspaceSearch = initWorkspaceSearch;
window.searchWorkspace = searchWorkspace;
window.clearWorkspaceSearch = clearWorkspaceSearch;

;
/* js/features/execution.js */
// ═══════════════════════════════════════════════════════════════════
// EXECUTE QUERY RUNNER
// ═══════════════════════════════════════════════════════════════════
// Each SQL file gets an isolated table snapshot. The API executes against an
// in-memory SQLite copy and returns the new snapshot after mutations; nothing
// is written to server databases or shared JSON files.
const SQL_SANDBOXES = new Map();
const SQL_NOTEBOOK_OUTPUTS = new Map();
let SQL_NOTEBOOK_EDITORS = [];
let activeWorkspaceExecution = null;

const WORKSPACE_RUN_ICON = '<svg width="12" height="12" viewBox="0 0 24 24" fill="white" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>';
const WORKSPACE_STOP_ICON = '<svg width="12" height="12" viewBox="0 0 24 24" fill="white" aria-hidden="true"><path d="M6 6h12v12H6z"/></svg>';

function workspaceRunButton() {
  return [...document.querySelectorAll('.tbtn-run')]
    .find(button => button.id !== 'student-run-btn' && button.offsetParent !== null)
    || document.querySelector('.tbtn-run:not(#student-run-btn)');
}

function setWorkspaceRunButton(running) {
  const button = workspaceRunButton();
  if (!button) return;
  button.classList.toggle('running', !!running);
  button.innerHTML = running ? `${WORKSPACE_STOP_ICON} Stop` : `${WORKSPACE_RUN_ICON} Run`;
}

function beginWorkspaceExecution() {
  if (activeWorkspaceExecution) return activeWorkspaceExecution;
  activeWorkspaceExecution = { controller: new AbortController(), stopped: false };
  setWorkspaceRunButton(true);
  return activeWorkspaceExecution;
}

function finishWorkspaceExecution(execution) {
  if (activeWorkspaceExecution !== execution) return;
  activeWorkspaceExecution = null;
  setWorkspaceRunButton(false);
}

function stopWorkspaceExecution() {
  const execution = activeWorkspaceExecution;
  if (!execution) return false;
  execution.stopped = true;
  execution.controller.abort();
  if (execution.progress) execution.progress.finish('stopped', { label: 'Stopped' });
  setWorkspaceRunButton(false);
  const output = document.getElementById('output-text');
  if (output) output.innerHTML = '<span class="out-info">You stopped this run.</span>';
  activeWorkspaceExecution = null;
  return true;
}

function workspaceExecutionStopped(execution) {
  return !execution || execution.stopped || execution.controller.signal.aborted;
}

function sqlSandboxKey() {
  return S.activeFile || '__workspace_editor__';
}

function isSqlMutation(query) {
  const statement = String(query || '').replace(/^\s*(?:(?:--[^\r\n]*(?:\r?\n|$))|(?:\/\*[\s\S]*?\*\/\s*))*/g, '').trim();
  return /^(?:(?:with\b[\s\S]*?\b(?:insert|update|delete|replace)\b)|(?:insert|update|delete|replace|create|alter|drop)\b)/i.test(statement);
}

function isSqlNotebookFile() {
  return String(S.activeFile || '').toLowerCase().endsWith('.sql');
}

function setSqlNotebookMode(active) {
  const panel = document.getElementById('ide-panel');
  if (panel) panel.classList.toggle('sql-notebook-mode', !!active);
}

// A cell keeps the line heights measured for the width it had, and measures 0 while the notebook is hidden:
// measure again whenever the width changes.
let sqlNotebookWidth = 0;
let sqlNotebookMeasure = null;
function watchSqlNotebookSize() {
  const notebook = document.getElementById('sql-notebook');
  if (!notebook || notebook.dataset.watched || typeof ResizeObserver !== 'function') return;
  notebook.dataset.watched = 'true';
  new ResizeObserver(() => {
    const before = sqlNotebookWidth;
    sqlNotebookWidth = notebook.offsetWidth;
    if (!sqlNotebookWidth || sqlNotebookWidth === before) return;
    // Measuring many cells is slow: while the sidebar is dragged, wait until it rests.
    clearTimeout(sqlNotebookMeasure);
    sqlNotebookMeasure = setTimeout(() => SQL_NOTEBOOK_EDITORS.forEach(cell => cell.refresh()), before ? 100 : 0);
  }).observe(notebook);
}

function splitSqlNotebookCells(source) {
  const lines = String(source || '').split(/\r?\n/);
  const marker = /^\s*--\s*(?:#?%%|cell\b.*)$/i;
  if (!lines.some(line => marker.test(line))) {
    const cells = [];
    let current = '';
    let quote = null;
    for (let index = 0; index < String(source || '').length; index++) {
      const char = String(source || '')[index];
      const next = String(source || '')[index + 1] || '';
      current += char;
      if (quote) {
        if (char === quote && next === quote) { current += next; index++; }
        else if (char === quote) quote = null;
      } else if (char === "'" || char === '"' || char === '`') quote = char;
      else if (char === ';') { if (current.trim()) cells.push(current.trim()); current = ''; }
    }
    if (current.trim()) cells.push(current.trim());
    return cells.length ? cells : [''];
  }
  const cells = [];
  let current = [];
  let sawMarker = false;
  lines.forEach(line => {
    if (marker.test(line)) {
      sawMarker = true;
      // After the first marker, an empty segment is a real blank cell. Keep
      // it so newly inserted cells do not disappear until the user types.
      if (current.join('\n').trim() || cells.length || sawMarker && current.length > 0) cells.push(current.join('\n').trim());
      current = [];
    } else current.push(line);
  });
  if (current.join('\n').trim() || !cells.length || sawMarker) cells.push(current.join('\n').trim());
  return cells;
}

function sqlNotebookSourceFromInputs() {
  const inputs = [...document.querySelectorAll('.sql-notebook-cell')].map((cell, index) => {
    const instance = SQL_NOTEBOOK_EDITORS[index];
    return instance ? instance.getValue() : (cell.querySelector('.sql-cell-input')?.value || '');
  });
  return inputs.map((value, index) => `${index ? '-- %%\n' : ''}${value}`.trim()).join('\n\n');
}

function getSqlNotebookCellValues() {
  return [...document.querySelectorAll('.sql-notebook-cell')].map((cell, index) => {
    const instance = SQL_NOTEBOOK_EDITORS[index];
    return instance ? instance.getValue() : (cell.querySelector('.sql-cell-input')?.value || '');
  });
}

function syncSqlNotebookToFile() {
  if (!editor || !S.activeFile) return;
  const source = sqlNotebookSourceFromInputs();
  if (editor.getValue() !== source) editor.setValue(source);
  const file = S.files.find(item => item.path === S.activeFile);
  if (file) file.content = source;
  if (typeof persistBrowserWorkspace === 'function') persistBrowserWorkspace();
  if (typeof scheduleWorkspaceFileWrite === 'function' && file) scheduleWorkspaceFileWrite(file);
}

function sqlNotebookIcon(name) {
  const paths = {
    run: '<path d="M8 5v14l11-7z"/>',
    clear: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
    delete: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  };
  return `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths[name] || ''}</svg>`;
}

function formatSqlCellResult(result) {
  if (!result || !Array.isArray(result.columns) || !result.columns.length) {
    return `${result?.operation || 'Statement'} completed · ${result?.affectedRows || 0} row(s) affected`;
  }
  const columns = result.columns;
  const rows = result.rows || [];
  const widths = columns.map(column => Math.max(String(column).length, ...rows.map(row => String(row[column] ?? '').length), 3));
  const line = '+' + widths.map(width => '-'.repeat(width + 2)).join('+') + '+';
  const format = values => '| ' + values.map((value, index) => String(value ?? '').padEnd(widths[index])).join(' | ') + ' |';
  return [line, format(columns), line, ...rows.map(row => format(columns.map(column => row[column]))), line, `${result.rowCount} row(s) returned`].join('\n');
}

function renderSqlResultTable(result, extraClass = '') {
  const columns = Array.isArray(result && result.columns) ? result.columns : [];
  const rows = Array.isArray(result && result.rows) ? result.rows : [];
  if (!columns.length) {
    const affected = result && result.affectedRows != null ? result.affectedRows : 0;
    return `<div class="sql-result-empty">${esc(result && result.operation ? `${String(result.operation).toUpperCase()} completed · ${affected} row(s) affected` : 'Query returned no columns')}</div>`;
  }
  const header = columns.map(column => `<th scope="col">${esc(column)}</th>`).join('');
  const body = rows.map(row => `<tr>${columns.map(column => {
    const value = row && row[column] != null ? row[column] : 'NULL';
    return `<td>${esc(value)}</td>`;
  }).join('')}</tr>`).join('');
  const count = result && result.rowCount != null ? result.rowCount : rows.length;
  return `<div class="sql-result-table-wrap ${extraClass}"><table class="sql-result-table"><thead><tr>${header}</tr></thead><tbody>${body || `<tr><td class="sql-result-no-rows" colspan="${columns.length}">No rows returned</td></tr>`}</tbody></table><div class="sql-result-meta">${count} row${count === 1 ? '' : 's'} returned</div></div>`;
}

function renderSqlNotebook(source) {
  watchSqlNotebookSize();
  const notebook = document.getElementById('sql-notebook');
  if (!notebook) return;
  if (!notebook.dataset.actionsBound) {
    notebook.addEventListener('click', event => {
      const trigger = event.target.closest('[data-sql-action="add-cell"]');
      if (!trigger || !notebook.contains(trigger)) return;
      event.preventDefault();
      event.stopPropagation();
      insertSqlNotebookCell(Number(trigger.dataset.insertIndex || SQL_NOTEBOOK_EDITORS.length));
    });
    notebook.dataset.actionsBound = 'true';
  }
  const cells = splitSqlNotebookCells(source);
  const runtimeKey = S.activeFile || '__workspace_editor__';
  const saved = SQL_NOTEBOOK_OUTPUTS.get(runtimeKey) || {};
  SQL_NOTEBOOK_EDITORS = [];
  notebook.innerHTML = '';
  const header = document.createElement('div');
  header.className = 'sql-notebook-header';
  header.innerHTML = `<strong>SQL Notebook</strong><span>${cells.length} cell${cells.length === 1 ? '' : 's'}</span>`;
  const reset = document.createElement('button');
  reset.type = 'button';
  reset.className = 'sql-notebook-action';
  reset.textContent = 'Restart runtime';
  reset.onclick = () => {
    SQL_SANDBOXES.delete(runtimeKey);
    SQL_NOTEBOOK_OUTPUTS.delete(runtimeKey);
    renderSqlNotebook(editor ? editor.getValue() : source);
  };
  const runAll = document.createElement('button');
  runAll.type = 'button';
  runAll.className = 'sql-notebook-action';
  runAll.textContent = 'Run all';
  runAll.onclick = async () => {
    const execution = beginWorkspaceExecution();
    try {
      // From where the last cell is now: a cell added above it has moved it down.
      for (let index = 0; index < document.querySelectorAll('.sql-notebook-cell').length; index = execution.sqlCell.index + 1) {
        // In another tab the next cell would be saved into that tab's file.
        if (workspaceExecutionStopped(execution) || sqlSandboxKey() !== runtimeKey) break;
        await runSqlNotebookCell(index);
      }
    } finally {
      finishWorkspaceExecution(execution);
    }
  };
  const addCell = document.createElement('button');
  addCell.type = 'button';
  addCell.dataset.sqlAction = 'add-cell';
  addCell.dataset.insertIndex = String(cells.length);
  addCell.className = 'sql-notebook-action';
  addCell.textContent = '+ Cell';
  addCell.onclick = event => {
    event.preventDefault();
    event.stopPropagation();
    insertSqlNotebookCell(getSqlNotebookCellValues().length);
  };
  header.append(runAll, addCell, reset);
  notebook.appendChild(header);
  cells.forEach((cellSource, index) => {
    const cell = document.createElement('section');
    cell.className = 'sql-notebook-cell';
    cell.dataset.cellIndex = String(index);
    const cellHeader = document.createElement('div');
    cellHeader.className = 'sql-notebook-cell-header';
    cellHeader.innerHTML = `<strong>Cell ${index + 1}</strong><span>SQL</span><div class="sql-cell-status"></div>`;
    const run = document.createElement('button');
    run.type = 'button';
    run.className = 'sql-notebook-icon';
    run.title = 'Run cell';
    run.setAttribute('aria-label', 'Run cell');
    run.innerHTML = sqlNotebookIcon('run');
    run.onclick = () => runSqlNotebookCell(index);
    cellHeader.appendChild(run);
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'sql-notebook-icon';
    clear.title = 'Clear cell output';
    clear.setAttribute('aria-label', 'Clear cell output');
    clear.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h9M4 18h9m4-5 4 4m0-4-4 4"/></svg>';
    clear.onclick = () => {
      output.textContent = '';
      output.classList.remove('has-result', 'error');
      cell.querySelector('.sql-cell-status').textContent = '';
      showSqlCellLog(cell, null);
      const outputs = SQL_NOTEBOOK_OUTPUTS.get(runtimeKey) || {};
      delete outputs[index];
      SQL_NOTEBOOK_OUTPUTS.set(runtimeKey, outputs);
    };
    cellHeader.appendChild(clear);
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'sql-notebook-icon sql-notebook-delete';
    remove.title = 'Delete cell';
    remove.setAttribute('aria-label', 'Delete cell');
    remove.innerHTML = sqlNotebookIcon('delete');
    remove.onclick = () => deleteSqlNotebookCell(index);
    cellHeader.appendChild(remove);
    const input = document.createElement('textarea');
    input.className = 'sql-cell-input';
    input.value = cellSource;
    input.spellcheck = false;
    const output = document.createElement('pre');
    output.className = 'sql-cell-output';
    cell.append(cellHeader, input, output);
    if (saved[index]) showSqlCellResult(cell, saved[index]);
    notebook.appendChild(cell);
    const editorInstance = CodeMirror.fromTextArea(input, {
      mode: 'text/x-sql',
      theme: 'default',
      lineNumbers: true,
      lineWrapping: true,
      matchBrackets: true,
      viewportMargin: Infinity,
      extraKeys: {
        'Ctrl-Enter': () => runSqlNotebookCell(index),
        'Cmd-Enter': () => runSqlNotebookCell(index),
      },
    });
    const resize = () => editorInstance.setSize('100%', `${Math.max(30, Math.min(420, editorInstance.lineCount() * 20 + 10))}px`);
    resize();
    editorInstance.on('change', () => { resize(); syncSqlNotebookToFile(); });
    SQL_NOTEBOOK_EDITORS.push(editorInstance);
    const insert = document.createElement('div');
    insert.className = 'sql-notebook-insert';
    const insertButton = document.createElement('button');
    insertButton.type = 'button';
    insertButton.dataset.sqlAction = 'add-cell';
    insertButton.dataset.insertIndex = String(index + 1);
    insertButton.textContent = '+ Add code cell';
    insert.appendChild(insertButton);
    notebook.appendChild(insert);
  });
}

function insertSqlNotebookCell(index) {
  syncSqlNotebookToFile();
  const values = getSqlNotebookCellValues();
  index = Math.max(0, Math.min(index, values.length));
  values.splice(index, 0, '');
  // Results are kept by cell number: those below the new cell move down with their cells, and so does a running one.
  const runtimeKey = sqlSandboxKey();
  const moved = cell => (Number(cell) >= index ? Number(cell) + 1 : Number(cell));
  SQL_NOTEBOOK_OUTPUTS.set(runtimeKey, Object.fromEntries(
    Object.entries(SQL_NOTEBOOK_OUTPUTS.get(runtimeKey) || {}).map(([cell, saved]) => [moved(cell), saved])));
  const running = activeWorkspaceExecution?.sqlCell;
  if (running && running.runtimeKey === runtimeKey) running.index = moved(running.index);
  const source = values.map((value, cellIndex) => `${cellIndex ? '-- %%\n' : ''}${value}`).join('\n\n');
  if (editor) editor.setValue(source);
  initializeSqlNotebook(source);
  setTimeout(() => SQL_NOTEBOOK_EDITORS[index]?.focus(), 0);
}

function deleteSqlNotebookCell(index) {
  if (document.querySelectorAll('.sql-notebook-cell').length <= 1) return;
  syncSqlNotebookToFile();
  const values = getSqlNotebookCellValues();
  values.splice(index, 1);
  const runtimeKey = S.activeFile || '__workspace_editor__';
  SQL_NOTEBOOK_OUTPUTS.delete(runtimeKey);
  const source = values.map((value, cellIndex) => `${cellIndex ? '-- %%\n' : ''}${value}`).join('\n\n');
  if (editor) editor.setValue(source);
  initializeSqlNotebook(source);
}

function initializeSqlNotebook(source) {
  setSqlNotebookMode(true);
  renderSqlNotebook(source);
}

function showSqlCellResult(cell, saved) {
  const output = cell.querySelector('.sql-cell-output');
  if (saved.html) output.innerHTML = saved.html;
  else output.textContent = saved.text || '';
  output.classList.add('has-result');
  output.classList.toggle('error', Boolean(saved.error));
  showSqlCellLog(cell, saved.log);
}

// The run's log under a cell's result, folded until asked for.
function showSqlCellLog(cell, lines) {
  let fold = cell.querySelector('.run-log-fold');
  if (!lines || !lines.length) { if (fold) fold.remove(); return; }
  if (!fold) {
    fold = document.createElement('details');
    fold.className = 'run-log-fold';
    fold.innerHTML = '<summary>Run log</summary><div class="run-log-lines"></div>';
    cell.appendChild(fold);
  }
  fold.querySelector('.run-log-lines').innerHTML = ExecProgress.logHtml(lines);
}

async function runSqlNotebookCell(index) {
  const ownsExecution = !activeWorkspaceExecution;
  const execution = beginWorkspaceExecution();
  const runtimeKey = sqlSandboxKey();
  const running = execution.sqlCell = { runtimeKey, index };
  syncSqlNotebookToFile();
  const cell = document.querySelector(`.sql-notebook-cell[data-cell-index="${index}"]`);
  if (!cell) { if (ownsExecution) finishWorkspaceExecution(execution); return; }
  const input = cell.querySelector('.sql-cell-input');
  const output = cell.querySelector('.sql-cell-output');
  const query = (SQL_NOTEBOOK_EDITORS[index]?.getValue() || input.value).trim();
  if (!query) { if (ownsExecution) finishWorkspaceExecution(execution); return; }
  output.classList.remove('error', 'has-result');
  // The console is hidden for notebooks, so the cell itself shows the progress and keeps the log.
  const log = [];
  resetExecutionCli();
  const progress = execution.progress = ExecProgress.begin({
    host: cell.querySelector('.sql-cell-status'), noun: 'query',
    log: line => { log.push(line); appendExecutionCli(line); }
  });
  const remember = result => {
    const saved = { ...result, log };
    SQL_NOTEBOOK_OUTPUTS.set(runtimeKey, { ...(SQL_NOTEBOOK_OUTPUTS.get(runtimeKey) || {}), [running.index]: saved });
    // The notebook may have been drawn again during the run, or show another file now.
    const shown = runtimeKey === sqlSandboxKey() && document.querySelector(`.sql-notebook-cell[data-cell-index="${running.index}"]`);
    if (shown) showSqlCellResult(shown, saved);
  };
  try {
    const requestBody = { query, limit: S.settings ? S.settings.maxResults : 500 };
    if (SQL_SANDBOXES.has(runtimeKey)) requestBody.tables = SQL_SANDBOXES.get(runtimeKey);
    const { data: result } = await progress.stream('/api/sql/run', requestBody, { signal: execution.controller.signal });
    if (workspaceExecutionStopped(execution)) return;
    if (result.status !== 'ok') {
      const limited = rateLimitedLabel(result);
      const message = result.error || 'SQL execution failed';
      progress.finish(limited ? 'limited' : 'error', { label: limited || 'Failed', error: message });
      remember({ text: message, error: !limited });
      return;
    }
    if (result.tables) SQL_SANDBOXES.set(runtimeKey, result.tables);
    progress.finish('done', { label: 'Finished', engine: ExecProgress.engineName('sql') });
    remember({ html: renderSqlResultTable(result, 'sql-notebook-result') });
  } catch (error) {
    if (workspaceExecutionStopped(execution)) return;
    progress.finish('error', { label: 'Failed', error: error.message });
    remember({ text: error.message, error: true });
  } finally {
    if (ownsExecution) finishWorkspaceExecution(execution);
  }
}

async function runQuery() {
  if (activeWorkspaceExecution) {
    stopWorkspaceExecution();
    return;
  }
  if (S.activeFile && !isRunnableWorkspaceFile(S.activeFile)) return;
  if (window.Auth && !Auth.user) {
    Auth.require(() => runQuery());
    return;
  }
  const consoleEl = document.getElementById('console');
  if (consoleEl && (consoleEl.style.display === 'none' || consoleEl.offsetHeight <= 10)) {
    toggleConsole();
  }
  const lang = getWorkspaceLanguage();
  if (window.updateWorkspaceConsoleLayout) {
    window.updateWorkspaceConsoleLayout(lang);
  }
  const languageIndicator = document.getElementById('sb-lang-indicator');
  if (languageIndicator && String(S.activeFile || '').toLowerCase().endsWith('.js')) {
    languageIndicator.textContent = lang === 'mongodb' ? 'MongoDB Query' : 'JavaScript';
  }
  const source = editor.getValue();
  const looksLikeSql = /^\s*(?:(?:--[^\r\n]*(?:\r?\n|$))|(?:\/\*[\s\S]*?\*\/\s*))*\s*(?:select|with)\b/i.test(source);
  // Treat an obvious SQL statement as SQL even if an older saved workspace
  // language value left the selector on MongoDB mode.
  if (lang === 'sql' || looksLikeSql) {
    if (lang === 'sql' && isSqlNotebookFile()) {
      const activeCell = document.querySelector('.sql-notebook-cell:focus-within');
      const index = activeCell ? Number(activeCell.dataset.cellIndex) : 0;
      await runSqlNotebookCell(index);
      return;
    }
    const q = source.trim();
    if (!q) return;
    const execution = beginWorkspaceExecution();
    const progress = beginRunProgress(execution, 'query');
    try {
      const sandboxKey = sqlSandboxKey();
      const requestBody = { query: q, limit: S.settings ? S.settings.maxResults : 500 };
      if (SQL_SANDBOXES.has(sandboxKey)) requestBody.tables = SQL_SANDBOXES.get(sandboxKey);
      const { data: d } = await progress.stream('/api/sql/run', requestBody, { signal: execution.controller.signal });
      if (workspaceExecutionStopped(execution)) return;
      if (d.status !== 'ok') {
        showQueryFailure(progress, d, 'SQL execution failed');
        return;
      }
      if (d.tables) SQL_SANDBOXES.set(sandboxKey, d.tables);
      S.lastData = d.rows; S.lastRaw = JSON.stringify(d, null, 2);
      progress.finish('done', { label: sqlResultLabel(d), engine: ExecProgress.engineName('sql') });
      renderTreeView(d.rows); renderRawJsonView(d); renderSqlTable(d);
    } catch (e) {
      if (!workspaceExecutionStopped(execution)) showQueryFailure(progress, { error: e.message }, 'SQL execution failed');
    } finally {
      finishWorkspaceExecution(execution);
    }
    return;
  }
  if (lang !== 'mongodb') {
    // Programs get all of their stdin up front from the Input tab, then run once.
    const stdinEl = document.getElementById('program-stdin');
    const stdin = stdinEl ? stdinEl.value : '';
    const execution = beginWorkspaceExecution();
    try {
      await runPlaygroundCode(lang, editor.getValue(), stdin);
    } finally {
      finishWorkspaceExecution(execution);
    }
    return;
  }

  const q = editor.getValue().trim();
  if (!q) return;
  const execution = beginWorkspaceExecution();
  const progress = beginRunProgress(execution, 'query');

  try {
    const limitVal = S.settings ? S.settings.maxResults : 10000;
    // Filter custom collections to only include those referenced in the query string
    const customCollsMap = {};
    try {
      const stored = JSON.parse(localStorage.getItem(accountStorageKey('mongosandbox_custom_collections')) || '{}');
      Object.entries(stored).forEach(([name, docs]) => {
        const pattern = new RegExp('\\b' + name + '\\b');
        if (pattern.test(q)) {
          customCollsMap[name] = docs;
        }
      });
    } catch(e) {}

    const { data: d } = await progress.stream('/api/query', {
      query: q,
      limit: limitVal,
      custom_collections: customCollsMap
    }, { signal: execution.controller.signal });
    if (workspaceExecutionStopped(execution)) return;

    if (d.status !== 'ok' && d.status !== 'empty') {
      showQueryFailure(progress, d, 'The query failed');
      if (!rateLimitedLabel(d)) saveToHistory(q, 'error', 0, 0);
      return;
    }
    S.lastData = d.data;
    S.lastRaw = JSON.stringify(d.data, null, 2);
    const ms = (d.timing_ms || 0).toFixed(2);
    const count = d.docs_returned || 0;
    progress.finish('done', { label: `${count} document${count === 1 ? '' : 's'}`, engine: ExecProgress.engineName('mongodb') });
    document.getElementById('sb-timing').textContent = `${ms}ms`;
    document.getElementById('sb-docs').textContent = `${count} docs`;

    const arr = Array.isArray(d.data) ? d.data : (d.data !== null ? [d.data] : []);
    renderTreeView(arr);
    renderRawJsonView(arr);

    // Save query execution to history state
    saveToHistory(q, d.status, count, d.timing_ms);
  } catch(e) {
    if (!workspaceExecutionStopped(execution)) showQueryFailure(progress, { error: e.message }, 'The query failed');
  } finally {
    finishWorkspaceExecution(execution);
  }
}

function sqlResultLabel(d) {
  const changed = d.operation && d.operation !== 'select';
  const count = changed ? (d.affectedRows || 0) : (d.rowCount || 0);
  return `${count} row${count === 1 ? '' : 's'}${changed ? ' changed' : ''}`;
}

// A failed query: the message fills whichever result view is open.
function showQueryFailure(progress, d, fallback) {
  const limited = rateLimitedLabel(d);
  const message = d.error || fallback;
  progress.finish(limited ? 'limited' : 'error', { label: limited || fallback, error: message });
  const html = `<div class="run-error">${esc(message)}</div>`;
  ['tree-rows', 'raw-view', 'output-text'].forEach(id => {
    const view = document.getElementById(id);
    if (view) view.innerHTML = html;
  });
}

// ═══════════════════════════════════════════════════════════════════
// RESULT COLLAPSIBLE TREE RENDERER (Recursive QTreeWidget look)
// ═══════════════════════════════════════════════════════════════════
function jsBuildTreeNodes(data, key = "root") {
  if (data === null || data === undefined) {
    return { key, value: "null", type: "null", children: [] };
  }
  if (typeof data === "object") {
    if (data["$oid"] !== undefined) {
      return { key, value: `ObjectId("${data["$oid"]}")`, type: "objectid", children: [] };
    }
    if (data["$date"] !== undefined) {
      let d = new Date(data["$date"]);
      return { key, value: d.toISOString(), type: "date", children: [] };
    }
    if (Array.isArray(data)) {
      return {
        key,
        value: `Array [${data.length} items]`,
        type: "array",
        children: data.map((item, i) => jsBuildTreeNodes(item, `[${i}]`))
      };
    }
    return {
      key,
      value: `Object {${Object.keys(data).length} fields}`,
      type: "object",
      children: Object.entries(data).map(([k, v]) => jsBuildTreeNodes(v, k))
    };
  }
  if (typeof data === "boolean") {
    return { key, value: String(data), type: "boolean", children: [] };
  }
  if (typeof data === "number") {
    return { key, value: String(data), type: "number", children: [] };
  }
  if (typeof data === "string") {
    return { key, value: `"${data}"`, type: "string", children: [] };
  }
  return { key, value: String(data), type: "unknown", children: [] };
}

function buildTreeHtml(node, depth = 0) {
  const children = node.children || [];
  const hasChildren = children.length > 0;
  const icon = _TYPE_ICONS[node.type] || node.type;
  const color = _TYPE_COLORS[node.type] || '';
  
  const indent = depth * 16;
  const toggle = hasChildren ? `<span class="tree-toggle-arrow">▶</span>` : `<span class="tree-toggle-spacer"></span>`;
  
  let childrenHtml = '';
  if (hasChildren) {
    childrenHtml = `
      <div class="tree-node-children" style="display:none">
        ${children.map(child => buildTreeHtml(child, depth + 1)).join('')}
      </div>
    `;
  }
  
  return `
    <div class="tree-node-container ${hasChildren ? 'has-children' : ''}">
      <div class="tree-node-row" onclick="handleTreeNodeClick(this, event)">
        <div class="tree-node-col tree-node-key" style="padding-left: ${indent}px;">
          ${toggle}
          <span class="tree-node-key-text">${esc(node.key)}</span>
        </div>
        <div class="tree-node-col tree-node-value ${node.type}" style="color:${color}">
          ${esc(node.value)}
        </div>
        <div class="tree-node-col tree-node-type">
          ${icon}
        </div>
      </div>
      ${childrenHtml}
    </div>
  `;
}

function handleTreeNodeClick(rowEl, event) {
  event.stopPropagation();
  const container = rowEl.closest('.tree-node-container');
  if (!container.classList.contains('has-children')) return;
  
  const childrenDiv = container.querySelector(':scope > .tree-node-children');
  const arrow = rowEl.querySelector('.tree-toggle-arrow');
  
  if (childrenDiv.style.display === 'none') {
    childrenDiv.style.display = 'block';
    arrow.classList.add('expanded');
  } else {
    childrenDiv.style.display = 'none';
    arrow.classList.remove('expanded');
  }
}

function renderTreeView(dataList) {
  const container = document.getElementById('tree-rows');
  if (!dataList || !dataList.length) {
    container.innerHTML = `<div style="padding:12px 14px;color:var(--text3);font-family:'JetBrains Mono',monospace">// Empty result</div>`;
    return;
  }
  
  const nodes = dataList.map((doc, i) => jsBuildTreeNodes(doc, `[${i}]`));
  container.innerHTML = nodes.map(node => buildTreeHtml(node)).join('');
  
  // Auto expand top level documents
  document.querySelectorAll('#tree-rows > .tree-node-container').forEach((el, i) => {
    if (i < 3) {
      const row = el.querySelector('.tree-node-row');
      if (row) handleTreeNodeClick(row, { stopPropagation: () => {} });
    }
  });
}

function toggleExpandAllTreeNodes() {
  const allContainers = document.querySelectorAll('.tree-node-container.has-children');
  const btn = document.getElementById('vbtn-out');
  const isExpand = btn.textContent === 'Expand All';
  
  allContainers.forEach(container => {
    const childrenDiv = container.querySelector(':scope > .tree-node-children');
    const arrow = container.querySelector('.tree-toggle-arrow');
    if (isExpand) {
      childrenDiv.style.display = 'block';
      arrow.classList.add('expanded');
    } else {
      childrenDiv.style.display = 'none';
      arrow.classList.remove('expanded');
    }
  });
  
  btn.textContent = isExpand ? 'Collapse All' : 'Expand All';
}

function renderRawJsonView(data) {
  const container = document.getElementById('raw-view');
  if (!data) {
    container.innerHTML = `<div style="padding:12px 14px;color:var(--text3);font-family:'JetBrains Mono',monospace">// Empty</div>`;
    return;
  }
  const str = JSON.stringify(data, null, 2);
  container.innerHTML = `
    <pre style="margin:0;font-family:inherit">${syntaxHighlightJSON(str)}</pre>
  `;
}

function renderSqlTable(result) {
  const container = document.getElementById('output-text');
  if (!container || !result || !Array.isArray(result.columns)) return;
  container.innerHTML = renderSqlResultTable(result);
}

function syntaxHighlightJSON(str) {
  return esc(str)
    .replace(/"([^"]+)":/g, '<span class="json-key">"$1"</span>:')
    .replace(/: "([^"]*)"/g, ': <span class="json-str">"$1"</span>')
    .replace(/: (true|false)/g, ': <span class="json-bool">$1</span>')
    .replace(/: (null)/g, ': <span class="json-null">$1</span>')
    .replace(/: (-?\d+\.?\d*)/g, ': <span class="json-num">$1</span>');
}

// ═══════════════════════════════════════════════════════════════════
// CONSOLE LOGS & STATUS
// ═══════════════════════════════════════════════════════════════════
function setConsoleStatus(text) {
  document.getElementById('console-status').textContent = text;
}

function logOutput(html) {
  const outView = document.getElementById('output-text');
  outView.innerHTML += `\n` + html;
  outView.scrollTop = outView.scrollHeight;
}

function setConTab(tab) {
  S.conTab = tab;
  const lang = getWorkspaceLanguage();
  const isMongo = lang === 'mongodb';

  if (isMongo && tab === 'stdin') tab = S.conTab = 'output';
  ['stdin', 'output', 'logs'].forEach(function(t) {
    const el = document.getElementById(`ctab-${t}`);
    if (el) el.classList.toggle('active', t === tab);
  });
  
  const treeView = document.getElementById('tree-view');
  const rawView = document.getElementById('raw-view');
  const outputView = document.getElementById('output-view');
  const logsView = document.getElementById('logs-view');
  const terminalView = document.getElementById('terminal-view');
  const viewBtns = document.getElementById('view-btns');
  
  if (isMongo) {
    const showOutput = tab === 'output';
    if (treeView) treeView.style.display = (showOutput && S.resultView === 'tree') ? 'flex' : 'none';
    if (rawView) rawView.style.display = (showOutput && S.resultView === 'raw') ? 'block' : 'none';
    if (outputView) outputView.style.display = (showOutput && S.resultView === 'out') ? 'block' : 'none';
    if (logsView) logsView.style.display = tab === 'logs' ? 'flex' : 'none';
    if (terminalView) terminalView.style.display = 'none';
    if (viewBtns) viewBtns.style.display = showOutput ? 'flex' : 'none';
  } else {
    if (treeView) treeView.style.display = 'none';
    if (rawView) rawView.style.display = 'none';
    if (viewBtns) viewBtns.style.display = 'none';
    if (logsView) logsView.style.display = tab === 'logs' ? 'flex' : 'none';
    
    if (tab === 'stdin') {
      if (outputView) outputView.style.display = 'none';
      if (terminalView) terminalView.style.display = 'flex';
      const box = document.getElementById('program-stdin');
      if (box) box.focus({ preventScroll: true });
    } else if (tab === 'output') {
      if (outputView) outputView.style.display = 'flex';
      if (terminalView) terminalView.style.display = 'none';
    } else {
      if (outputView) outputView.style.display = 'none';
      if (terminalView) terminalView.style.display = 'none';
    }
  }
  if (tab === 'logs' && logsView) logsView.scrollTop = logsView.scrollHeight;
}

function setResultView(mode) {
  if (mode === 'out') {
    toggleExpandAllTreeNodes();
    return;
  }
  S.resultView = mode;
  ['tree', 'raw'].forEach(t => {
    document.getElementById(`vbtn-${t}`).classList.toggle('active-view', t === mode);
  });
  setConTab(S.conTab);
}

function clearConsole() {
  document.getElementById('tree-rows').innerHTML = `<div style="padding:12px 14px;color:var(--text3);font-family:'JetBrains Mono',monospace">// Cleared</div>`;
  document.getElementById('raw-view').innerHTML = `<div style="padding:12px 14px;color:var(--text3);font-family:'JetBrains Mono',monospace">// Cleared</div>`;
  document.getElementById('output-text').innerHTML = `<span class="out-info">// Console cleared</span>`;
  const executionLog = document.getElementById('execution-log-output');
  if (executionLog) resetExecutionCli();
  setConsoleStatus('— Ready');
}

function copyResult() {
  const text = S.lastRaw || '';
  if (text) {
    navigator.clipboard.writeText(text).then(() => {
      setConsoleStatus('— Result Copied!');
      setTimeout(() => setConsoleStatus('— Ready'), 1500);
    });
  }
}

// ═══════════════════════════════════════════════════════════════════
// HISTORY ENGINE (Local Storage)
// ═══════════════════════════════════════════════════════════════════
function loadHistoryFromLocalStorage() {
  S.history = JSON.parse(localStorage.getItem(accountStorageKey('mongosandbox_history')) || '[]');
  renderHistoryPanel();
}

function saveToHistory(queryText, status, docsCount, executionTime) {
  const timeNum = parseFloat(executionTime) || 0;
  const entry = {
    id: Date.now(),
    query: queryText,
    status: status,
    docs: docsCount,
    time: timeNum,
    favorite: false,
    timestamp: new Date().toLocaleTimeString()
  };
  S.history.unshift(entry);
  if (S.history.length > 50) S.history.pop();
  localStorage.setItem(accountStorageKey('mongosandbox_history'), JSON.stringify(S.history));
  renderHistoryPanel();
}

const PANEL_TITLES = {
  files: "Explorer",
  db: "DATABASE EXPLORER",
  history: "QUERY HISTORY",
  snippets: "SNIPPETS",
  search: "SEARCH",
  resources: "GUIDES & INFORMATION"
};

function renderHistoryPanel() {
  const panel = document.getElementById('panel-history');
  if (!panel) return;
  const container = panel.querySelector('.panel-body') || panel;
  
  if (!S.history.length) {
    container.innerHTML = `
      <div style="padding:12px;color:var(--text3);font-size:12px">No recent queries in browser cache.</div>
    `;
    return;
  }
  
  container.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;padding:6px 12px">
      <span style="font-size:10px;color:var(--text3);font-weight:bold;letter-spacing:.3px">RECENT RUNS (${S.history.length})</span>
      <button class="phbtn" title="Clear History" onclick="clearQueryHistory(event)" style="font-size:11px;padding:2px 6px">🗑️ Clear</button>
    </div>
    <div class="history-list">
      ${S.history.map(item => {
        const star = item.favorite ? '★' : '☆';
        const ok = item.status === 'ok' ? '✅' : '❌';
        const displayQ = item.query.replace(/\n/g, ' ').substring(0, 48);
        const tVal = typeof item.time === 'number' ? item.time : (parseFloat(item.time) || 0);
        return `
          <div class="history-item" onclick="loadHistoryEntry(${item.id})">
            <div class="history-item-top">
              <span class="history-status-icon">${ok}</span>
              <span class="history-query-short">${esc(displayQ)}</span>
              <span class="history-fav-star" onclick="toggleFavHistory(${item.id}, event)">${star}</span>
            </div>
            <div class="history-item-meta">
              <span>⏱ ${tVal.toFixed(1)}ms</span>
              <span>${item.docs} docs</span>
              <span>${item.timestamp}</span>
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;
}

function clearQueryHistory(event) {
  if (event) event.stopPropagation();
  if (confirm('Clear all query history from your browser cache?')) {
    S.history = [];
    localStorage.removeItem(accountStorageKey('mongosandbox_history'));
    renderHistoryPanel();
    logOutput('[info] Query history cleared from browser cache.');
  }
}

function loadHistoryEntry(id) {
  const entry = S.history.find(h => h.id === id);
  if (entry) {
    editor.setValue(entry.query);
    showView('ide');
  }
}

function toggleFavHistory(id, event) {
  event.stopPropagation();
  const entry = S.history.find(h => h.id === id);
  if (entry) {
    entry.favorite = !entry.favorite;
    localStorage.setItem(accountStorageKey('mongosandbox_history'), JSON.stringify(S.history));
    renderHistoryPanel();
  }
}

let executionCliLines = [];

function resetExecutionCli() {
  executionCliLines = [];
  renderExecutionCli();
}

function renderExecutionCli() {
  const logView = document.getElementById('execution-log-output');
  if (!logView) return;
  logView.innerHTML = ExecProgress.logHtml(executionCliLines) || '<span class="out-info">Run something to see its stages here.</span>';
  const scroller = document.getElementById('logs-view');
  if (scroller) scroller.scrollTop = scroller.scrollHeight;
}

function appendExecutionCli(detail) {
  const text = String(detail || '').trim();
  if (!text || executionCliLines[executionCliLines.length - 1] === text) return;
  executionCliLines.push(text);
  renderExecutionCli();
}

const READS_INPUT = /\binput\s*\(|sys\.stdin|\bcin\s*>>|\bscanf\s*\(|\bgetline\s*\(|\bgets\s*\(|\bgetchar\s*\(|\bScanner\b|BufferedReader|System\.in\b|\breadline\s*\(|\bprompt\s*\(/;

function runCommandFor(language, path) {
  const name = String(path || '').split('/').pop();
  const fallback = { python: 'main.py', c: 'main.c', cpp: 'main.cpp', java: 'Main.java', javascript: 'main.js' }[language] || 'main';
  const file = name || fallback;
  return ({
    python: `python3 ${file}`,
    c: `gcc ${file} -o main && ./main`,
    cpp: `g++ ${file} -o main && ./main`,
    java: `java ${file}`,
    javascript: `node ${file}`,
  })[language] || file;
}

// Every workspace run (program, SQL, MongoDB) starts here: a fresh log and a
// progress line in the console header. Stop ends it through `execution.progress`.
function beginRunProgress(execution, noun) {
  resetExecutionCli();
  execution.progress = ExecProgress.begin({ host: document.getElementById('console-status'), log: appendExecutionCli, noun });
  return execution.progress;
}

// How a run that never started ended ('' when it did start): the rate limit is not a failure of the code.
function rateLimitedLabel(result) {
  return result && result.code === 'RATE_LIMITED' ? 'Not run: too many runs in a short time' : '';
}

// Languages whose compiler or interpreter the server prepares once, on first use. Asking for it at the
// first edit means the first run does not wait; the others start at once and are never asked for.
const PREPARED_LANGUAGES = new Set(['python', 'c', 'cpp', 'java']);
const PREPARE_AGAIN_MS = 10 * 60 * 1000;   // a server left alone this long may have been replaced
const preparedAt = {};
function prepareRuntime(language) {
  if (!PREPARED_LANGUAGES.has(language)) return;
  const runtime = language === 'c' ? 'cpp' : language;   // C and C++ share one compiler
  if (Date.now() - (preparedAt[runtime] || 0) < PREPARE_AGAIN_MS) return;
  preparedAt[runtime] = Date.now();
  fetch('/api/sandbox/warmup', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ language }),
  }).catch(() => {});   // a run prepares the language itself
}

async function runPlaygroundCode(language, code, stdin) {
  const allowed = ['c', 'cpp', 'java', 'python', 'javascript', 'mongodb'];
  if (!allowed.includes(language)) {
    const message = `${language || 'This'} format is not allowed to run by the app.`;
    logOutput(`<span class="out-error">[error] ${message}</span>`);
    const status = document.getElementById('console-status');
    if (status) status.textContent = message;
    return;
  }
  const execution = activeWorkspaceExecution || beginWorkspaceExecution();
  const history = `${language.toUpperCase()} Code Run`;
  setConTab('output');
  const outView = document.getElementById('output-text');
  if (outView) outView.innerHTML = '';
  setWorkspaceRunButton(true);

  // All languages run on the CodeLeaf server, in its built-in runtime;
  // nothing is sent to an external code-execution service.
  const progress = beginRunProgress(execution, 'program');
  const start = performance.now();
  preparedAt[language === 'c' ? 'cpp' : language] = Date.now();   // the run itself prepares it
  try {
    const { data } = await progress.stream('/api/sandbox/run', {
      language, code, stdin, filename: S.activeFile || ''
    }, { signal: execution.controller.signal });
    if (workspaceExecutionStopped(execution)) return;
    setWorkspaceRunButton(false);
    showProgramResult(progress, data, { language, code, stdin, outView, history, duration: performance.now() - start });
  } catch (err) {
    if (workspaceExecutionStopped(execution)) return;
    const message = String((err && err.message) || err);
    progress.finish('error', { label: 'The run could not be completed', error: message });
    setWorkspaceRunButton(false);
    if (outView) outView.innerHTML = `<div class="out-err">${esc(message)}</div>`;
    saveToHistory(history, 'error', 0, 0);
  }
}

function showProgramResult(progress, d, { language, code, stdin, outView, history, duration }) {
  if (d.status !== 'ok') {
    const limited = rateLimitedLabel(d);
    const message = d.error || 'Execution error';
    progress.finish(limited ? 'limited' : 'error', { label: limited || 'The run could not be completed', error: message });
    if (outView) {
      outView.innerHTML = limited ? '<div class="out-rl">This run was not started.</div>' : `<div class="out-err">${esc(message)}</div>`;
    }
    if (!limited) saveToHistory(history, 'error', 0, 0);
    return;
  }
  const exitCode = d.code !== undefined ? d.code : 0;
  const stderr = (d.stderr || '').trim();
  const stdout = (d.stdout || '').trim();
  const isError = exitCode !== 0 || stderr.length > 0;
  progress.finish(isError ? 'error' : 'done', {
    label: exitCode !== 0 ? progress.failure || `Failed with exit code ${exitCode}` : isError ? 'Finished with errors' : 'Finished',
    engine: ExecProgress.engineName(d.engine)
  });
  if (outView) {
    let outputHTML = `<div class="out-cmd">$ ${esc(runCommandFor(language, S.activeFile))}</div>`;
    if (stdout) {
      outputHTML += `<pre style="margin: 0; font-family: inherit; color: #d4d4d4; white-space: pre-wrap; word-break: break-all;">${esc(stdout)}</pre>`;
    }
    if (stderr) {
      outputHTML += `<div class="out-err" style="margin-top: 8px; color: var(--red); white-space: pre-wrap; word-break: break-all;"><b>Errors:</b>\n${esc(stderr)}</div>`;
    }
    if (isError && !String(stdin || '').trim() && READS_INPUT.test(code || '')) {
      outputHTML += `<div class="out-hint">This program reads input, but the Input tab is empty. Type all of its input there (one value per line), then run again.</div>`;
    }
    outputHTML += `<div class="out-exit ${isError ? 'bad' : ''}">[Process exited with code ${exitCode} in ${(duration / 1000).toFixed(2)} s]</div>`;
    outView.innerHTML = outputHTML;
    outView.scrollTop = outView.scrollHeight;
  }
  saveToHistory(history, isError ? 'error' : 'ok', 0, duration);
}

// Only these files can run; any other file opens as a plain editor (no Run, no console).
const RUNNABLE_FILE = /\.(py|c|cc|cpp|cxx|java|js|mongo|mongodb|sql)$/i;
function isRunnableWorkspaceFile(path) {
  return RUNNABLE_FILE.test(String(path || ''));
}
window.isRunnableWorkspaceFile = isRunnableWorkspaceFile;

function updateWorkspaceConsoleLayout(newLang) {
  const activePath = String(S.activeFile || '');
  const runnable = isRunnableWorkspaceFile(activePath);
  document.body.classList.toggle('workspace-not-runnable', Boolean(activePath) && !runnable);
  const isMongoFile = /\.(mongo|mongodb|js)$/i.test(activePath);
  const isMongo = newLang === 'mongodb' && isMongoFile;
  const isInspectorFile = /\.(sql|mongo|mongodb)$/i.test(activePath);
  const inspectorEl = document.getElementById('inspector');
  const btnToggleInspector = document.getElementById('btn-toggle-inspector');
  const menuToggleInspector = document.getElementById('menu-toggle-inspector');
  
  if (isInspectorFile) {
    if (inspectorEl) inspectorEl.style.display = S.inspectorOpen ? 'flex' : 'none';
    if (btnToggleInspector) btnToggleInspector.style.display = 'flex';
    if (menuToggleInspector) menuToggleInspector.style.display = 'flex';
  } else {
    if (inspectorEl) inspectorEl.style.display = 'none';
    if (btnToggleInspector) btnToggleInspector.style.display = 'none';
    if (menuToggleInspector) menuToggleInspector.style.display = 'none';
  }

  // Toggle console views
  const conTabs = document.getElementById('console-tabs');
  const conSubTabs = document.getElementById('console-sub-tabs');
  const ctabOutput = document.getElementById('ctab-output');
  if (ctabOutput) ctabOutput.textContent = 'Output';
  const ctabStdin = document.getElementById('ctab-stdin');
  if (ctabStdin) ctabStdin.style.display = isMongo ? 'none' : '';
  const countBadge = document.getElementById('console-count');
  if (countBadge) countBadge.style.display = isMongo ? '' : 'none';

  if (isMongo) {
    if (conTabs) conTabs.style.display = 'flex';
    if (conSubTabs) conSubTabs.style.display = 'flex';
    if (S.conTab === 'stdin') S.conTab = 'output';
    setConTab(S.conTab);
  } else {
    if (conTabs) conTabs.style.display = 'flex';
    if (conSubTabs) conSubTabs.style.display = 'none';
    if (!['stdin', 'output', 'logs'].includes(S.conTab)) {
      S.conTab = 'output';
    }
    setConTab(S.conTab);
  }
}

// Make it globally accessible
window.updateWorkspaceConsoleLayout = updateWorkspaceConsoleLayout;


// Console zoom: Ctrl +/-/0 or a trackpad pinch over the console scales only the console text.
const ConsoleZoom = (() => {
  const KEY = 'codeleaf_console_zoom';
  const MIN = 0.6, MAX = 2.4;
  let zoom = 1;
  try { zoom = Math.max(MIN, Math.min(MAX, parseFloat(localStorage.getItem(KEY)) || 1)); } catch (_) {}
  let hovered = false;

  function apply() {
    const el = document.getElementById('console');
    if (el) el.style.setProperty('--con-zoom', String(zoom));
    try { localStorage.setItem(KEY, String(zoom)); } catch (_) {}
  }
  function set(value) { zoom = Math.round(Math.max(MIN, Math.min(MAX, value)) * 100) / 100; apply(); }
  function step(direction) { set(direction === 0 ? 1 : zoom + direction * 0.1); }
  function active() {
    const el = document.getElementById('console');
    if (!el || el.style.display === 'none') return false;
    return hovered || el.contains(document.activeElement);
  }

  function init() {
    const el = document.getElementById('console');
    if (!el || el.dataset.zoomBound) return;
    el.dataset.zoomBound = '1';
    apply();
    el.addEventListener('mouseenter', () => { hovered = true; });
    el.addEventListener('mouseleave', () => { hovered = false; });
    // A trackpad pinch arrives as a wheel event with ctrlKey set.
    el.addEventListener('wheel', event => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      set(zoom * Math.exp(-event.deltaY * 0.01));
    }, { passive: false });
    document.addEventListener('keydown', event => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || !active()) return;
      const key = event.key;
      if (key === '+' || key === '=' ) { event.preventDefault(); step(1); }
      else if (key === '-' || key === '_') { event.preventDefault(); step(-1); }
      else if (key === '0') { event.preventDefault(); step(0); }
    }, true);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
  return { step, set, init };
})();
window.ConsoleZoom = ConsoleZoom;

;
/* js/features/editor.js */
// ═══════════════════════════════════════════════════════════════════
// MONGO INTELLISENSE AUTOCOMPLETION PROVIDER
// ═══════════════════════════════════════════════════════════════════
const CODEX_KEYWORDS = {
  mongodb: ['db', 'find', 'findOne', 'aggregate', 'countDocuments', 'distinct', 'sort', 'limit', 'skip', 'match', 'group', 'project', 'lookup', 'unwind'],
  javascript: ['async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do', 'else', 'export', 'extends', 'false', 'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof', 'let', 'new', 'null', 'return', 'static', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'undefined', 'var', 'void', 'while', 'yield', 'console', 'log'],
  python: ['and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del', 'elif', 'else', 'except', 'False', 'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'None', 'not', 'or', 'pass', 'raise', 'return', 'True', 'try', 'while', 'with', 'yield'],
  cpp: ['alignas', 'auto', 'bool', 'break', 'case', 'catch', 'class', 'const', 'continue', 'delete', 'do', 'else', 'false', 'for', 'if', 'include', 'namespace', 'new', 'nullptr', 'private', 'protected', 'public', 'return', 'std', 'struct', 'switch', 'template', 'this', 'throw', 'true', 'try', 'using', 'virtual', 'void', 'while'],
  c: ['auto', 'break', 'case', 'char', 'const', 'continue', 'default', 'do', 'double', 'else', 'enum', 'extern', 'float', 'for', 'if', 'include', 'int', 'long', 'return', 'short', 'signed', 'sizeof', 'static', 'struct', 'switch', 'typedef', 'union', 'unsigned', 'void', 'volatile', 'while'],
  java: ['abstract', 'boolean', 'break', 'byte', 'case', 'catch', 'class', 'const', 'continue', 'default', 'do', 'double', 'else', 'enum', 'extends', 'final', 'finally', 'float', 'for', 'if', 'implements', 'import', 'instanceof', 'int', 'interface', 'new', 'null', 'package', 'private', 'protected', 'public', 'return', 'static', 'super', 'switch', 'this', 'throw', 'throws', 'try', 'void', 'while'],
  sql: ['SELECT', 'FROM', 'WHERE', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'CROSS', 'ON', 'GROUP BY', 'HAVING', 'ORDER BY', 'LIMIT', 'OFFSET', 'DISTINCT', 'AS', 'AND', 'OR', 'NOT', 'NULL', 'IS', 'IN', 'BETWEEN', 'LIKE', 'UNION', 'WITH', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'COUNT', 'SUM', 'AVG', 'MIN', 'MAX']
};

// Words already typed in the file (variables, functions, classes), most used first,
// the way HackerRank/VS Code suggest them. `skipAt` excludes the word being typed.
function codexaDocumentWords(cm, skipLine, skipFrom) {
  const counts = new Map();
  const re = /[A-Za-z_$][\w$]*/g;
  const total = cm.lineCount();
  const first = Math.max(0, skipLine - 4000), last = Math.min(total, skipLine + 4000);
  for (let n = first; n < last; n++) {
    const text = cm.getLine(n);
    if (!text) continue;
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(text))) {
      if (n === skipLine && m.index === skipFrom) continue;
      if (m[0].length < 2) continue;
      counts.set(m[0], (counts.get(m[0]) || 0) + 1);
    }
  }
  return counts;
}

function codexaKeywordHint(cm, language) {
  const lang = typeof language === 'string' ? language : (typeof language === 'function' ? language() : 'mongodb');
  const keywords = lang === 'plain' ? [] : (CODEX_KEYWORDS[lang] || CODEX_KEYWORDS.mongodb);
  const cur = cm.getCursor();
  const line = cm.getLine(cur.line).slice(0, cur.ch);
  const match = line.match(/[A-Za-z_$][\w$]*$/);
  if (!match) return null;
  const typedRaw = match[0];
  const typed = typedRaw.toLowerCase();
  const start = cur.ch - typedRaw.length;
  const seen = new Set();
  const list = [];
  const words = [...codexaDocumentWords(cm, cur.line, start).entries()]
    .filter(([word]) => word !== typedRaw && word.toLowerCase().startsWith(typed))
    .sort((a, b) => b[1] - a[1] || a[0].length - b[0].length || a[0].localeCompare(b[0]));
  const keywordSet = new Set(keywords);
  for (const [word] of words) {
    if (keywordSet.has(word)) continue;
    seen.add(word);
    list.push({ text: word, displayText: word, className: 'cx-hint-word' });
  }
  for (const keyword of keywords) {
    if (seen.has(keyword) || keyword === typedRaw || !keyword.toLowerCase().startsWith(typed)) continue;
    seen.add(keyword);
    list.push({ text: keyword, displayText: keyword, className: 'cx-hint-kw' });
  }
  if (!list.length) return null;
  return { list: list.slice(0, 40), from: CodeMirror.Pos(cur.line, start), to: cur };
}

// ── VS Code Dark+ style colouring on top of the CodeMirror modes ─────────────
// Control-flow keywords purple, function calls yellow, class names teal.
const CODEX_CONTROL = {
  common: ['if', 'else', 'for', 'while', 'do', 'switch', 'case', 'default', 'break', 'continue', 'return', 'try', 'catch', 'finally', 'throw', 'goto'],
  python: ['elif', 'except', 'raise', 'with', 'yield', 'import', 'from', 'as', 'pass', 'await', 'async', 'del', 'assert'],
  javascript: ['import', 'export', 'from', 'await', 'yield', 'of', 'in'],
  java: ['import', 'package', 'throws', 'yield'],
  cpp: ['co_return', 'co_await', 'co_yield'],
  c: [],
  sql: [],
};
const CODEX_NOT_CALLS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'sizeof', 'typeof', 'function', 'def', 'class', 'elif', 'and', 'or', 'not', 'in', 'is', 'with', 'except', 'print_function', 'new', 'super', 'this', 'throw', 'await', 'yield', 'lambda', 'SELECT', 'FROM', 'WHERE', 'VALUES', 'IN', 'INTO', 'EXISTS', 'ON', 'AS', 'AND', 'OR', 'NOT']);

function codexaModeLanguage(mode) {
  const name = typeof mode === 'string' ? mode : (mode && mode.name) || '';
  if (/python/.test(name)) return 'python';
  if (/java$|x-java/.test(name)) return 'java';
  if (/x-c\+\+|c\+\+src/.test(name)) return 'cpp';
  if (/x-csrc/.test(name)) return 'c';
  if (/sql/.test(name)) return 'sql';
  if (/javascript|typescript|json/.test(name)) return 'javascript';
  return '';
}

function attachCodexaSyntaxOverlay(cm) {
  if (!cm || cm._codexaOverlay) return;
  const sets = {};
  const controlFor = lang => sets[lang] || (sets[lang] = new Set([...CODEX_CONTROL.common, ...(CODEX_CONTROL[lang] || [])]));
  const overlay = {
    token(stream) {
      const lang = codexaModeLanguage(cm.getOption('mode'));
      if (!lang || lang === 'sql') { stream.skipToEnd(); return null; }
      if (stream.match(/^[A-Za-z_$][\w$]*/)) {
        const word = stream.current();
        const before = stream.string.charAt(stream.start - 1);
        if (before !== '.' && controlFor(lang).has(word)) return 'ctl';
        if (/^\s*\(/.test(stream.string.slice(stream.pos)) && !CODEX_NOT_CALLS.has(word)) {
          return /^[A-Z][a-z]/.test(word) && lang !== 'python' ? 'cls' : 'fn';
        }
        if (lang !== 'python' && /^[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)*$/.test(word)) return 'cls';
        return null;
      }
      if (stream.match(/^\d[\w.]*/)) return null;
      stream.next();
      return null;
    },
  };
  cm._codexaOverlay = overlay;
  cm.addOverlay(overlay, { opaque: false });
}

if (typeof CodeMirror !== 'undefined' && CodeMirror.defineInitHook) {
  CodeMirror.defineInitHook(cm => { try { attachCodexaSyntaxOverlay(cm); } catch (_) {} });
}

CodeMirror.registerHelper('hint', 'codexaKeywords', cm => codexaKeywordHint(cm, cm._codexaKeywordLanguage));

function attachCodexaKeywordHints(cm, languageGetter) {
  if (!cm || cm._codexaKeywordHintsAttached) return;
  cm._codexaKeywordHintsAttached = true;
  cm._codexaKeywordLanguage = languageGetter || 'mongodb';
  const show = () => cm.showHint({ hint: CodeMirror.hint.codexaKeywords, completeSingle: false });
  const keys = Object.assign({}, cm.getOption('extraKeys') || {}, {
    'Ctrl-Space': show,
    'Cmd-Space': show
  });
  cm.setOption('extraKeys', keys);
  cm.on('inputRead', (instance, change) => {
    if (!change || !change.text || !/^[A-Za-z_$]$/.test(change.text[0] || '')) return;
    const lang = typeof cm._codexaKeywordLanguage === 'function' ? cm._codexaKeywordLanguage() : cm._codexaKeywordLanguage;
    if (lang === 'mongodb' && cm.getOption('mode') === 'javascript' && cm === (typeof editor !== 'undefined' ? editor : null)) return; // Mongo hints below
    if (instance.state.completionActive) return;
    show();
  });
}

function setupMongoIntelliSense() {
  if (typeof CodeMirror === 'undefined') return;

  const COLLECTIONS_INFO = [
    { text: "users", displayText: "users — Customer profile accounts" },
    { text: "orders", displayText: "orders — System purchase orders" },
    { text: "inventory", displayText: "inventory — Product stock levels" },
    { text: "shipments", displayText: "shipments — Logistical delivery tracking" },
    { text: "elite", displayText: "elite — Premium subscriber transactions" }
  ];

  const METHODS_INFO = [
    { text: "find", displayText: "find(query) — Queries documents in collection" },
    { text: "findOne", displayText: "findOne(query) — Finds first matching document" },
    { text: "aggregate", displayText: "aggregate(pipeline) — Multi-stage aggregation" },
    { text: "countDocuments", displayText: "countDocuments(query) — Counts matching documents" },
    { text: "distinct", displayText: "distinct(field, query) — Gets unique values of a field" },
    { text: "insertOne", displayText: "insertOne(doc) — Inserts a document" },
    { text: "updateOne", displayText: "updateOne(filter, update) — Modifies a document" },
    { text: "sort", displayText: "sort(spec) — Sorts results cursor" },
    { text: "limit", displayText: "limit(num) — Restricts maximum result count" },
    { text: "skip", displayText: "skip(num) — Skips starting results" }
  ];

  const OPERATORS_INFO = [
    // Stages
    { text: "$match", displayText: "$match — Filters input documents" },
    { text: "$group", displayText: "$group — Groups documents and computes aggregates" },
    { text: "$project", displayText: "$project — Reshapes or projects document fields" },
    { text: "$sort", displayText: "$sort — Reorders document stream" },
    { text: "$limit", displayText: "$limit — Restricts stream to first N documents" },
    { text: "$skip", displayText: "$skip — Skips first N documents" },
    { text: "$lookup", displayText: "$lookup — Performs left outer join to another collection" },
    { text: "$unwind", displayText: "$unwind — Deconstructs array field into document stream" },
    { text: "$addFields", displayText: "$addFields — Adds new fields to documents" },
    { text: "$facet", displayText: "$facet — Processes multiple parallel pipelines" },
    // Aggregation/Query Operators
    { text: "$sum", displayText: "$sum — Computes sum of values" },
    { text: "$avg", displayText: "$avg — Computes average of values" },
    { text: "$min", displayText: "$min — Finds minimum value" },
    { text: "$max", displayText: "$max — Finds maximum value" },
    { text: "$gt", displayText: "$gt — Greater-than comparison operator" },
    { text: "$gte", displayText: "$gte — Greater-than-or-equal comparison" },
    { text: "$lt", displayText: "$lt — Less-than comparison operator" },
    { text: "$lte", displayText: "$lte — Less-than-or-equal comparison" },
    { text: "$in", displayText: "$in — Checks if value is in array" },
    { text: "$exists", displayText: "$exists — Matches documents with specified field" }
  ];

  const KEYWORDS_INFO = [
    { text: "db", displayText: "db — The database instance object" }
  ];

  function getCollectionsSuggestions() {
    const colls = [...COLLECTIONS_INFO];
    try {
      const custom = JSON.parse(localStorage.getItem(accountStorageKey('mongosandbox_custom_collections')) || '{}');
      Object.keys(custom).forEach(name => {
        if (!colls.some(c => c.text === name)) {
          colls.push({ text: name, displayText: `${name} — Custom uploaded dataset` });
        }
      });
    } catch(e) {}
    return colls;
  }

  CodeMirror.registerHelper("hint", "javascript", function(cm) {
    const cur = cm.getCursor();
    const lineText = cm.getLine(cur.line);
    const textBefore = lineText.substring(0, cur.ch);
    
    let list = [];
    let from = cur;
    let to = cur;
    
    // Check if we are typing a collection name (right after "db." or "db.xyz")
    const dbMatch = textBefore.match(/db\.([a-zA-Z0-9_]*)$/);
    // Check if we are typing a method name (after "db.collectionName." or chaining)
    const methodMatch = textBefore.match(/(?:\.[a-zA-Z0-9_]+|[)]+)\.([a-zA-Z0-9_]*)$/);
    // Check if we are typing an operator (starting with $)
    const operatorMatch = textBefore.match(/\$([a-zA-Z0-9_]*)$/);
    // Otherwise general word matching
    const generalMatch = textBefore.match(/([a-zA-Z0-9_]+)$/);
    
    if (dbMatch) {
      const typed = dbMatch[1].toLowerCase();
      const allColls = getCollectionsSuggestions();
      list = allColls.filter(c => c.text.toLowerCase().includes(typed));
      from = CodeMirror.Pos(cur.line, cur.ch - dbMatch[1].length);
    } else if (methodMatch) {
      const typed = methodMatch[1].toLowerCase();
      list = METHODS_INFO.filter(m => m.text.toLowerCase().includes(typed));
      from = CodeMirror.Pos(cur.line, cur.ch - methodMatch[1].length);
    } else if (operatorMatch) {
      const typed = operatorMatch[1].toLowerCase();
      list = OPERATORS_INFO.filter(o => o.text.toLowerCase().includes(typed));
      from = CodeMirror.Pos(cur.line, cur.ch - operatorMatch[0].length); // replace starting from '$'
    } else if (generalMatch) {
      const typed = generalMatch[1].toLowerCase();
      from = CodeMirror.Pos(cur.line, cur.ch - generalMatch[1].length);
      const words = [...codexaDocumentWords(cm, cur.line, from.ch).entries()]
        .filter(([w]) => w !== generalMatch[1] && w.toLowerCase().startsWith(typed))
        .sort((a, b) => b[1] - a[1])
        .map(([w]) => ({ text: w, displayText: w }));
      list = [...KEYWORDS_INFO.filter(k => k.text.toLowerCase().startsWith(typed)), ...words.filter(w => w.text !== 'db')];
    }
    
    if (!list.length) return null;
    
    return {
      list: list.map(item => ({
        text: item.text,
        displayText: item.displayText
      })),
      from: from,
      to: to
    };
  });
}

;
/* js/main.js */
// ═══════════════════════════════════════════════════════════════════
// The active file is the single source of truth for workspace language.
// There is intentionally no manual language selector in the toolbar.
function isMongoShellSource(source) {
  const uncommented = String(source || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
  return /\bdb(?:\.[A-Za-z_$][\w$]*)?\.(?:find|findOne|aggregate|insertOne|insertMany|updateOne|updateMany|deleteOne|deleteMany|replaceOne|countDocuments|distinct|drop|createIndex)\s*\(/i.test(uncommented)
    || /\bdb\.getCollection\s*\([^)]*\)\s*\.(?:find|findOne|aggregate|insertOne|updateOne|deleteOne)\s*\(/i.test(uncommented);
}

function getWorkspaceLanguage() {
  const path = String(typeof S !== 'undefined' && S ? S.activeFile || '' : '').toLowerCase();
  if (path.endsWith('.py')) return 'python';
  if (path.endsWith('.cpp') || path.endsWith('.cc') || path.endsWith('.cxx')) return 'cpp';
  if (path.endsWith('.c')) return 'c';
  if (path.endsWith('.java')) return 'java';
  if (path.endsWith('.sql')) return 'sql';
  if (path.endsWith('.mongo') || path.endsWith('.mongodb')) return 'mongodb';
  if (path && typeof isRunnableWorkspaceFile === 'function' && !isRunnableWorkspaceFile(path)) return 'plain';
  if (path.endsWith('.js')) {
    const source = typeof editor !== 'undefined' && editor
      ? editor.getValue()
      : (typeof S !== 'undefined' && S && Array.isArray(S.files)
        ? (S.files.find(file => file.path === S.activeFile)?.content || '')
        : '');
    return isMongoShellSource(source) ? 'mongodb' : 'javascript';
  }
  return 'mongodb';
}

// INITIALIZATION
// ═══════════════════════════════════════════════════════════════════
window.addEventListener('DOMContentLoaded', () => {
  // Initialize settings
  loadSettingsFromLocalStorage();

  // Initialize state from local storage fallback
  loadHistoryFromLocalStorage();

  // Setup CodeMirror IntelliSense Helper
  setupMongoIntelliSense();

  const tabVal = parseInt(S.settings.tabWidth) || 8;

  // Setup CodeMirror
  editor = CodeMirror.fromTextArea(document.getElementById('raw-editor'), {
    mode: 'javascript',
    theme: 'default',
    lineNumbers: true,
    matchBrackets: true,
    autoCloseBrackets: true,
    indentUnit: tabVal,
    tabSize: tabVal,
    styleActiveLine: true,
    // Local VS Code-style fold gutter. This does not depend on a CDN addon.
    gutters: ['CodeMirror-linenumbers', 'codexa-fold-gutter'],
    extraKeys: {
      'Ctrl-Enter': runQuery,
      'Cmd-Enter': runQuery,
      'Ctrl-/': toggleCommentWithIndent,
      'Alt-F': formatQuery,
      'Ctrl-S': cm => { saveQuery(); },
      'Ctrl-Space': cm => { cm.showHint({ hint: CodeMirror.hint.javascript, completeSingle: false }); },
      // The browser must not treat the IDE shortcut as “close tab”.
      'Ctrl-W': () => {},
      'Cmd-W': () => {},
    },
  });
  editor.setSize('100%', '100%');
  initializeCodexaFolding(editor);
  attachCodexaKeywordHints(editor, getWorkspaceLanguage);

  // Trigger IntelliSense autocompletion as user types
  editor.on('inputRead', (cm, change) => {
    const lang = getWorkspaceLanguage();
    if (lang !== 'mongodb') return;
    if (change.text[0] === '.' || change.text[0] === '$' || (change.text[0].length === 1 && change.text[0].match(/[a-zA-Z]/))) {
      cm.showHint({ hint: CodeMirror.hint.javascript, completeSingle: false });
    }
  });

  // Track cursor position
  editor.on('cursorActivity', () => {
    const c = editor.getCursor();
    document.getElementById('sb-pos').textContent = `Ln ${c.line + 1}, Col ${c.ch + 1}`;
  });

  // The first edit of a program gets its language ready while the person is still typing.
  editor.on('change', (cm, change) => {
    if (/^(\+|\*|paste)/.test(change.origin || '')) prepareRuntime(getWorkspaceLanguage());
  });

  // Track workspace changes and persist to the selected local folder when one
  // is connected. The browser-storage fallback remains available elsewhere.
  editor.on('change', () => {
    if (window.__codexaEditorShareApplying) return;
    if (S.activeFile) {
      const file = S.files.find(f => f.path === S.activeFile);
      if (file) {
        const val = editor.getValue();
        if (file.content !== val) {
          file.content = val;
          if (typeof persistBrowserWorkspace === 'function') persistBrowserWorkspace();
          if (typeof scheduleWorkspaceFileWrite === 'function') scheduleWorkspaceFileWrite(file);
        }
        // Remove dirty dot since it is auto-saved
        const tabEl = document.getElementById(`tab-${escId(S.activeFile)}`);
        if (tabEl) tabEl.classList.remove('dirty');
      }
    }
  });

  // Apply visual theme override
  applyEditorTheme();
  applySettings();
  initResizer();
  initConsoleResizer();

  // Load backend metrics & explorer data
  loadFiles();
  if (S.view === 'ide') loadExplorerData();   // otherwise when the workspace is first shown (views.js)
  recordLaunch();

  // Setup Global Keyboard Shortcuts
  window.addEventListener('keydown', e => {
    const key = e.key.toLowerCase();
    const previewOpen = document.getElementById('workspace-file-preview')?.classList.contains('active');
    if (previewOpen && !e.altKey && !e.shiftKey) {
      if (key === '+' || key === '=') {
        e.preventDefault(); e.stopImmediatePropagation(); changeWorkspacePreviewZoom(0.25); return;
      }
      if (key === '-' || key === '_') {
        e.preventDefault(); e.stopImmediatePropagation(); changeWorkspacePreviewZoom(-0.25); return;
      }
      if (key === '0') {
        e.preventDefault(); e.stopImmediatePropagation(); resetWorkspacePreviewTransform(); return;
      }
      if (key === 'r' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault(); e.stopImmediatePropagation(); rotateWorkspacePreview(90); return;
      }
    }
    if ((e.ctrlKey || e.metaKey) && ['r', 't', 'w', 'n', 'l'].includes(key)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (e.key === 'F5') {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
  }, true);
  document.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') { e.preventDefault(); toggleSidebar(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveQuery(); }
    if (e.key === 'Escape') { closePalette(); closeAllModals(); closeMenus(); }
    if (e.key === 'F1') { e.preventDefault(); openModal('schema-modal'); }
  });

  document.addEventListener('click', closeMenus);
});

// Authentication resolves asynchronously. Reload account-scoped browser data
// after the session is known, and clear the in-memory workspace on sign-out so
// a second account cannot inherit the previous account's editor state.
window.addEventListener('codeleaf:auth-changed', event => {
  if (event.detail) {
    loadSettingsFromLocalStorage();
    loadHistoryFromLocalStorage();
    loadFiles();
  } else {
    if (typeof resetOpenWorkspaceTabs === 'function') resetOpenWorkspaceTabs();
    if (typeof S !== 'undefined') S.files = [];
    if (typeof renderFileTree === 'function') renderFileTree();
    if (typeof updateWorkspaceEmptyState === 'function') updateWorkspaceEmptyState();
  }
});

// Keep toggled comments aligned with the selected code block. The generic
// CodeMirror command can place markers at column zero for mixed indentation.
function toggleCommentWithIndent(cm) {
  const mode = String(cm.getOption('mode') || '').toLowerCase();
  const marker = mode.includes('python') ? '# ' : mode.includes('sql') ? '-- ' : '// ';
  const selections = cm.listSelections();

  cm.operation(() => {
    selections.forEach(selection => {
      const start = Math.min(selection.anchor.line, selection.head.line);
      const end = Math.max(selection.anchor.line, selection.head.line);
      const lines = [];
      for (let line = start; line <= end; line += 1) lines.push(cm.getLine(line));
      const nonBlank = lines.filter(line => line.trim());
      if (!nonBlank.length) return;

      const isCommented = nonBlank.every(line =>
        /^(\s*)(?:(?:\/\/)|(?:#)|(?:--))(?:\s|$)/.test(line)
      );

      for (let line = start; line <= end; line += 1) {
        const value = cm.getLine(line);
        if (!value.trim()) continue;
        if (isCommented) {
          const uncommented = value.replace(/^(\s*)(?:(?:\/\/)|(?:#)|(?:--))\s?/, '$1');
          cm.replaceRange(uncommented, { line, ch: 0 }, { line, ch: value.length });
        } else {
          const match = value.match(/^(\s*)/);
          cm.replaceRange(marker, { line, ch: match[1].length });
        }
      }
    });
  });
}

// Local VS Code-style folding for the main editor. This keeps the fold gutter
// available even when a third-party CodeMirror addon CDN is unavailable.
function initializeCodexaFolding(cm) {
  const gutterName = 'codexa-fold-gutter';
  const foldedRanges = new Map();
  let marks = new Map();
  let refreshing = false;

  function indentation(line) {
    const match = line.match(/^\s*/);
    return match ? match[0].replace(/\t/g, ' '.repeat(cm.getOption('tabSize') || 4)).length : 0;
  }

  function braceRange(startLine) {
    const first = cm.getLine(startLine);
    const braceIndex = first.indexOf('{');
    if (braceIndex < 0 || first.slice(braceIndex + 1).trim()) return null;
    const header = first.slice(0, braceIndex).trim();
    const blockKeyword = /^(?:class|struct|union|namespace|enum|if|else|for|while|switch|catch|try|do)\b/.test(header);
    const callable = /\)\s*$/.test(header);
    if (!blockKeyword && !callable) return null;
    let depth = 0;
    for (let line = startLine; line < cm.lineCount(); line += 1) {
      const value = cm.getLine(line);
      for (const char of value) {
        if (char === '{') depth += 1;
        else if (char === '}') depth -= 1;
      }
      if (depth === 0 && line > startLine) {
        const closingLine = cm.getLine(line);
        return {
          start: startLine,
          startCh: braceIndex + 1,
          end: line,
          endCh: closingLine.search(/\S|$/)
        };
      }
    }
    return null;
  }

  function indentationRange(startLine) {
    const mode = String(cm.getOption('mode') || '').toLowerCase();
    if (!mode.includes('python')) return null;
    const first = cm.getLine(startLine);
    if (!first.trim() || /[{]/.test(first)) return null;
    const base = indentation(first);
    let end = startLine;
    let foundChild = false;
    for (let line = startLine + 1; line < cm.lineCount(); line += 1) {
      const value = cm.getLine(line);
      if (!value.trim()) {
        if (foundChild) end = line;
        continue;
      }
      if (indentation(value) <= base) break;
      foundChild = true;
      end = line;
    }
    return foundChild && end > startLine ? { start: startLine, startCh: first.length, end, endCh: 0 } : null;
  }

  function rangeForLine(line) {
    return braceRange(line) || indentationRange(line);
  }

  function marker(text, folded, placeholder) {
    const node = document.createElement('span');
    node.className = 'codexa-fold-marker ' + (folded ? 'is-folded' : 'is-open') + (placeholder ? ' codexa-fold-placeholder' : '');
    node.textContent = text;
    node.title = folded ? 'Expand section' : 'Collapse section';
    return node;
  }

  function refresh() {
    if (refreshing) return;
    refreshing = true;
    marks.forEach(mark => mark.clear());
    marks = new Map();
    for (let line = 0; line < cm.lineCount(); line += 1) {
      const range = rangeForLine(line);
      if (!range) {
        cm.setGutterMarker(line, gutterName, null);
        continue;
      }
      const key = range.start + ':' + range.end;
      const isFolded = foldedRanges.has(key);
      cm.setGutterMarker(line, gutterName, marker(isFolded ? '>' : 'v', isFolded));
      if (isFolded) {
        const mark = cm.markText(
          { line: range.start, ch: range.startCh },
          { line: range.end, ch: range.endCh },
          { collapsed: true, clearWhenEmpty: false, replacedWith: marker('...', true, true) }
        );
        marks.set(key, mark);
      }
    }
    refreshing = false;
  }

  function toggle(line) {
    const range = rangeForLine(line);
    if (!range) return;
    const key = range.start + ':' + range.end;
    if (foldedRanges.has(key)) foldedRanges.delete(key);
    else foldedRanges.set(key, range);
    refresh();
  }

  cm.on('gutterClick', (instance, line, gutter) => {
    if (gutter === gutterName) toggle(line);
  });
  cm.on('change', refresh);
  cm._codexaFolding = { refresh, toggle };
  refresh();
}

// Apply VS Code dark theme style tokens directly
function applyEditorTheme() {
  const style = document.createElement('style');
  style.textContent = `
    .CodeMirror { background:#1e1e1e !important; color:#d4d4d4 !important; }
    .CodeMirror-gutters { background:#1e1e1e !important; border-right:1px solid #3c3c3c !important; }
    .CodeMirror-linenumber { color:#858585 !important; }
    .CodeMirror-activeline-background { background:#282828 !important; }
    .CodeMirror-selected { background:#264f78 !important; }
    .CodeMirror-cursor { border-left:2px solid #aeafad !important; }
    .cm-keyword { color:#569cd6 !important; }
    .cm-string, .cm-string-2 { color:#ce9178 !important; }
    .cm-number { color:#b5cea8 !important; }
    .cm-comment { color:#6a9955 !important; font-style:italic; }
    .cm-property { color:#9cdcfe !important; }
    .cm-variable { color:#9cdcfe !important; }
    .cm-variable-2 { color:#9cdcfe !important; }
    .cm-def { color:#dcdcaa !important; }
    .cm-operator { color:#d4d4d4 !important; }
    .cm-atom { color:#569cd6 !important; }
    .cm-punctuation { color:#d4d4d4 !important; }
    .CodeMirror-scroll { background:#1e1e1e !important; }
    .CodeMirror-hints { background:#252526; border:1px solid #454545; z-index:1000; }
    .CodeMirror-hint { color:#d4d4d4; }
    .CodeMirror-hint-active { background:#094771 !important; color:#fff; }
    .tab.dirty .tab-dot { display: block !important; }
  `;
  document.head.appendChild(style);
}

;
/* js/features/assistant/diff.js */
/* CodeLeaf AI: line and word differences between two versions of a file (Myers' algorithm).
   Pure functions, no DOM. */
const AssistantDiff = (() => {
  // Past this many differences the middle is reported as one replaced block instead of searching on.
  const MAX_EDITS = 1200;

  /** Pairs of equal items as [i, j], in order. Null when a and b differ in more than MAX_EDITS places. */
  function matches(a, b) {
    const n = a.length;
    const m = b.length;
    const max = Math.min(n + m, MAX_EDITS);
    const offset = max + 1;
    const reach = new Int32Array(2 * max + 3);      // furthest x on each diagonal k
    const trace = [];
    for (let d = 0; d <= max; d += 1) {
      trace.push(reach.slice(offset - d - 1, offset + d + 2));
      for (let k = -d; k <= d; k += 2) {
        let x = k === -d || (k !== d && reach[offset + k - 1] < reach[offset + k + 1])
          ? reach[offset + k + 1]
          : reach[offset + k - 1] + 1;
        let y = x - k;
        while (x < n && y < m && a[x] === b[y]) { x += 1; y += 1; }
        reach[offset + k] = x;
        if (x >= n && y >= m) return walkBack(trace, a, b, d);
      }
    }
    return null;
  }

  function walkBack(trace, a, b, edits) {
    const pairs = [];
    let x = a.length;
    let y = b.length;
    for (let d = edits; d >= 0; d -= 1) {
      const reach = trace[d];
      const at = k => reach[k + d + 1];
      const k = x - y;
      const previousK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
      const previousX = d ? at(previousK) : 0;
      const previousY = d ? previousX - previousK : 0;
      while (x > previousX && y > previousY) { x -= 1; y -= 1; pairs.push([x, y]); }
      x = previousX;
      y = previousY;
    }
    return pairs.reverse();
  }

  /** What changed from a to b: [{ at, del: [...], add: [...] }], `at` being an index into a. */
  function changes(a, b) {
    let head = 0;
    while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
    let tail = 0;
    while (tail < a.length - head && tail < b.length - head
      && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
    const middleA = a.slice(head, a.length - tail);
    const middleB = b.slice(head, b.length - tail);
    const pairs = matches(middleA, middleB) || [];
    const result = [];
    let i = 0;
    let j = 0;
    [...pairs, [middleA.length, middleB.length]].forEach(([x, y]) => {
      if (x > i || y > j) result.push({ at: head + i, del: middleA.slice(i, x), add: middleB.slice(j, y) });
      i = x + 1;
      j = y + 1;
    });
    return result;
  }

  function splitLines(text) {
    return String(text == null ? '' : text).replace(/\r\n?/g, '\n').split('\n');
  }

  const indent = line => (line.trim() ? line.length - line.trimStart().length : 0);

  /** Added or removed lines can often sit in several places with the same result ("}" of this block or of the
      one before). Choose the one a person would: starting at the least indented line that is not a closer. */
  function settle(hunk, a, floor) {
    const block = hunk.del.length ? hunk.del : hunk.add;
    if (hunk.del.length && hunk.add.length) return hunk;
    const score = lines => indent(lines[0]) * 4 + (/^\s*$/.test(lines[0]) ? 3 : 0) + (/^\s*[)}\]]/.test(lines[0]) ? 2 : 0);
    let best = { at: hunk.at, lines: block, score: score(block) };
    let lines = block;
    for (let at = hunk.at; at > floor && a[at - 1] === lines[lines.length - 1]; at -= 1) {
      lines = [lines[lines.length - 1], ...lines.slice(0, -1)];
      const value = score(lines);
      if (value < best.score) best = { at: at - 1, lines, score: value };
    }
    return hunk.del.length ? { at: best.at, del: best.lines, add: [] } : { at: best.at, del: [], add: best.lines };
  }

  /** Line changes between two texts, ready for review. */
  function lines(before, after) {
    const a = splitLines(before);
    if (!before && after) {            // into an empty file: one change, not one per blank line in the answer
      const add = splitLines(after);
      return [after.endsWith('\n') ? { at: 0, del: [], add: add.slice(0, -1) } : { at: 0, del: [''], add }];
    }
    const result = [];
    let floor = 0;
    changes(a, splitLines(after)).forEach(hunk => {
      const settled = settle(hunk, a, floor);
      result.push(settled);
      floor = settled.at + settled.del.length + 1;   // never slide into the change before
    });
    return result;
  }

  function count(hunks) {
    return hunks.reduce((sum, hunk) => ({ add: sum.add + hunk.add.length, del: sum.del + hunk.del.length }), { add: 0, del: 0 });
  }

  const tokens = line => line.match(/[\p{L}\p{N}_$]+|\s+|[^\p{L}\p{N}_$\s]/gu) || [];

  /** Changed character ranges of two similar lines: { a: [[from, to]], b: [[from, to]] }; null when they share
      too little for the highlight to help. */
  function words(lineA, lineB) {
    const a = tokens(lineA);
    const b = tokens(lineB);
    if (!a.length || !b.length || a.length > 400 || b.length > 400) return null;
    const hunks = changes(a, b);
    const size = list => list.reduce((sum, token) => sum + (token.trim() ? token.length : 0), 0);
    const changed = hunks.reduce((sum, hunk) => sum + size(hunk.del) + size(hunk.add), 0);
    if (changed > 0.6 * (size(a) + size(b))) return null;
    const ranges = { a: [], b: [] };
    let shift = 0;
    const startOf = list => { const at = [0]; list.forEach(token => at.push(at[at.length - 1] + token.length)); return at; };
    const atA = startOf(a);
    const atB = startOf(b);
    hunks.forEach(hunk => {
      if (hunk.del.length) ranges.a.push([atA[hunk.at], atA[hunk.at + hunk.del.length]]);
      const inB = hunk.at + shift;
      if (hunk.add.length) ranges.b.push([atB[inB], atB[inB + hunk.add.length]]);
      shift += hunk.add.length - hunk.del.length;
    });
    return ranges;
  }

  /** Word ranges for every line of a change: { del: [ranges], add: [ranges] }, null entries for unpaired lines. */
  function wordRanges(hunk) {
    const del = hunk.del.map(() => null);
    const add = hunk.add.map(() => null);
    if (hunk.del.length * hunk.add.length > 1600) return { del, add };
    let next = 0;
    hunk.del.forEach((line, i) => {
      const last = hunk.del.length === hunk.add.length ? i + 1 : hunk.add.length;
      for (let j = hunk.del.length === hunk.add.length ? i : next; j < last; j += 1) {
        const ranges = line.trim() && hunk.add[j].trim() ? words(line, hunk.add[j]) : null;
        if (ranges) { del[i] = ranges.a; add[j] = ranges.b; next = j + 1; break; }
      }
    });
    return { del, add };
  }

  /** Where each change of `hunks` (positions in `from`) belongs in `to`, the text the user has now.
      -1 for a change whose lines the user has edited or removed. */
  function follow(hunks, from, to) {
    const edits = changes(splitLines(from), splitLines(to));
    return hunks.map(hunk => {
      const start = hunk.at;
      const end = start + hunk.del.length;
      let shift = 0;
      for (const edit of edits) {
        const editEnd = edit.at + edit.del.length;
        if (editEnd <= start) shift += edit.add.length - edit.del.length;
        else if (edit.at < end || (end === start && edit.at < start)) return -1;
      }
      return start + shift;
    });
  }

  return { lines, words, wordRanges, count, follow, splitLines };
})();

;
/* js/features/assistant/highlight.js */
/* CodeLeaf AI: colours code outside the editor (added lines, code blocks, the diff view) with the
   editor's own CodeMirror modes, so it looks the same as the file. Returns DOM nodes, never HTML text. */
const AssistantHighlight = (() => {
  const MODES = {
    python: 'python', py: 'python', c: 'text/x-csrc', cpp: 'text/x-c++src', 'c++': 'text/x-c++src', cc: 'text/x-c++src',
    java: 'text/x-java', javascript: 'javascript', js: 'javascript', typescript: 'text/typescript', ts: 'text/typescript',
    json: 'application/json', sql: 'text/x-sql', mongodb: 'javascript', mongo: 'javascript',
  };

  const modeFor = language => MODES[String(language || '').toLowerCase()] || null;

  function paint(styles, stream, step) {
    let guard = 0;
    while (!stream.eol()) {
      const style = step(stream);
      if (stream.pos === stream.start) {
        guard += 1;
        if (guard > 10) stream.next();
        continue;
      }
      guard = 0;
      if (style) for (let i = stream.start; i < stream.pos; i += 1) styles[i] = styles[i] ? `${styles[i]} ${style}` : style;
      stream.start = stream.pos;
    }
  }

  /** The CodeMirror style of every character of every line. `state` continues from code above, if given. */
  function styles(lines, spec, state) {
    const plain = lines.map(line => new Array(line.length).fill(''));
    if (!spec || typeof CodeMirror === 'undefined' || !CodeMirror.StringStream) return plain;
    try {
      const mode = CodeMirror.getMode({ indentUnit: 4 }, spec);
      const current = state || CodeMirror.startState(mode);
      const overlay = typeof editor !== 'undefined' && editor ? editor._codexaOverlay : null;
      const sameMode = overlay && JSON.stringify(editor.getOption('mode')) === JSON.stringify(spec);
      lines.forEach((line, index) => {
        if (!line) { if (mode.blankLine) mode.blankLine(current); return; }
        paint(plain[index], new CodeMirror.StringStream(line, 4), stream => mode.token(stream, current));
        if (sameMode) paint(plain[index], new CodeMirror.StringStream(line, 4), stream => overlay.token(stream));
      });
    } catch (_) { /* unknown mode: plain text */ }
    return plain;
  }

  /** One line as spans; the characters inside `ranges` also get `rangeClass`. */
  function line(text, style, ranges, rangeClass) {
    const fragment = document.createDocumentFragment();
    const inRange = i => Boolean(ranges && ranges.some(([from, to]) => i >= from && i < to));
    let at = 0;
    while (at < text.length) {
      const className = style[at];
      const marked = inRange(at);
      let end = at + 1;
      while (end < text.length && style[end] === className && inRange(end) === marked) end += 1;
      const span = document.createElement('span');
      span.textContent = text.slice(at, end);
      span.className = `${className ? className.split(/\s+/).map(name => `cm-${name}`).join(' ') : ''}${marked ? ` ${rangeClass}` : ''}`.trim();
      fragment.appendChild(span);
      at = end;
    }
    return fragment;
  }

  function block(text, language) {
    const lines = String(text).split('\n');
    const style = styles(lines, modeFor(language));
    const fragment = document.createDocumentFragment();
    lines.forEach((value, index) => {
      if (index) fragment.appendChild(document.createTextNode('\n'));
      fragment.appendChild(line(value, style[index]));
    });
    return fragment;
  }

  return { styles, line, block, modeFor };
})();

;
/* js/features/assistant/markdown.js */
/* CodeLeaf AI: Markdown to DOM for the assistant's answers.
   The text comes from a language model, so nothing in it is ever parsed as HTML: every piece of it
   becomes a text node, and links are limited to http(s). */
const AssistantMarkdown = (() => {
  function element(tag, className, ...children) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    children.forEach(child => { if (child != null) node.append(child); });
    return node;
  }

  const INLINE = /(`+)([\s\S]*?[^`])\1(?!`)|\*\*(?=\S)([\s\S]*?\S)\*\*|__(?=\S)([\s\S]*?\S)__(?!\w)|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(?<![\w*])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![\w*])|(?<!\w)_(?=[^\s_])([^_\n]*?[^\s_])_(?!\w)/;

  function inline(text) {
    const fragment = document.createDocumentFragment();
    let rest = text;
    while (rest) {
      const match = INLINE.exec(rest);
      if (!match) break;
      if (match.index) fragment.append(rest.slice(0, match.index));
      const [whole, , code, strong, strong2, label, href, em, em2] = match;
      if (code !== undefined) fragment.append(element('code', 'asst-code', code.replace(/^ (.*) $/, '$1')));
      else if (strong !== undefined || strong2 !== undefined) fragment.append(element('strong', '', inline(strong || strong2)));
      else if (href !== undefined) {
        const link = element('a', '', inline(label));
        link.href = href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer nofollow';
        fragment.append(link);
      } else fragment.append(element('em', '', inline(em || em2)));
      rest = rest.slice(match.index + whole.length);
    }
    if (rest) fragment.append(rest);
    return fragment;
  }

  function codeBlock(source, language) {
    const copy = element('button', 'asst-link', 'Copy');
    copy.type = 'button';
    copy.dataset.asstCopy = '';
    const pre = element('pre', '', element('code', 'cm-s-default', AssistantHighlight.block(source, language)));
    pre.tabIndex = 0;
    return element('div', 'asst-codeblock', element('div', 'asst-codeblock-head', element('span', '', language || 'text'), copy), pre);
  }

  const FENCE = /^(\s*)(`{3,}|~{3,})\s*([\w+#.-]*)[^`]*$/;
  const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
  const ITEM = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/;
  const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
  const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
  const cells = row => row.trim().replace(/^\||\|$/g, '').split('|').map(cell => cell.trim());

  function starts(line, next) {
    return FENCE.test(line) || HEADING.test(line) || ITEM.test(line) || RULE.test(line) || /^\s{0,3}>/.test(line)
      || (line.includes('|') && next !== undefined && TABLE_RULE.test(next));
  }

  function blocks(lines) {
    const fragment = document.createDocumentFragment();
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      let match;
      if (!line.trim()) { i += 1; continue; }
      if ((match = FENCE.exec(line))) {
        const [, pad, fence, language] = match;
        const body = [];
        i += 1;
        while (i < lines.length && !(lines[i].trim().startsWith(fence) && !lines[i].trim().slice(fence.length).trim())) {
          body.push(lines[i].startsWith(pad) ? lines[i].slice(pad.length) : lines[i].trimStart());
          i += 1;
        }
        i += 1;
        fragment.append(codeBlock(body.join('\n'), language));
      } else if ((match = HEADING.exec(line))) {
        fragment.append(element('h4', '', inline(match[2])));
        i += 1;
      } else if (RULE.test(line)) {
        fragment.append(element('hr'));
        i += 1;
      } else if (/^\s{0,3}>/.test(line)) {
        const body = [];
        while (i < lines.length && /^\s{0,3}>/.test(lines[i])) { body.push(lines[i].replace(/^\s{0,3}>\s?/, '')); i += 1; }
        fragment.append(element('blockquote', '', blocks(body)));
      } else if (ITEM.test(line)) {
        i = list(lines, i, fragment);
      } else if (line.includes('|') && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1])) {
        const head = element('tr', '', ...cells(line).map(cell => element('th', '', inline(cell))));
        const body = element('tbody');
        i += 2;
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
          body.append(element('tr', '', ...cells(lines[i]).map(cell => element('td', '', inline(cell)))));
          i += 1;
        }
        fragment.append(element('div', 'asst-table', element('table', '', element('thead', '', head), body)));
      } else {
        const body = [];
        while (i < lines.length && lines[i].trim() && (!body.length || !starts(lines[i], lines[i + 1]))) { body.push(lines[i].trim()); i += 1; }
        fragment.append(element('p', '', inline(body.join('\n'))));
      }
    }
    return fragment;
  }

  /** Reads one list from line `i`; returns the line after it. Indented lines belong to the item above. */
  function list(lines, i, parent) {
    const first = ITEM.exec(lines[i]);
    const depth = first[1].length;
    const ordered = /\d/.test(first[2]);
    const node = element(ordered ? 'ol' : 'ul');
    if (ordered) node.start = parseInt(first[2], 10);
    while (i < lines.length) {
      const match = ITEM.exec(lines[i]);
      if (!match || match[1].length > depth + 1 || match[1].length < depth || /\d/.test(match[2]) !== ordered) break;
      const inner = match[1].length + match[2].length + 1;
      const body = [match[3]];
      i += 1;
      while (i < lines.length) {
        const next = lines[i];
        const pad = next.length - next.trimStart().length;
        if (!next.trim()) {
          const after = lines[i + 1];
          if (after === undefined || !after.trim() || after.length - after.trimStart().length <= depth) break;
        } else if (pad <= depth && (starts(next, lines[i + 1]) || !lines[i - 1].trim())) break;
        body.push(next.slice(Math.min(pad, inner)));
        i += 1;
      }
      const item = element('li', '', blocks(body));
      // A one-paragraph item reads as a line, not as a paragraph.
      if (item.children.length && item.firstElementChild.tagName === 'P') item.firstElementChild.replaceWith(...item.firstElementChild.childNodes);
      node.append(item);
      while (i < lines.length && !lines[i].trim() && ITEM.test(lines[i + 1] || '')) i += 1;
    }
    parent.append(node);
    return i;
  }

  const render = text => blocks(String(text || '').replace(/\r\n?/g, '\n').split('\n'));

  return { render, element };
})();

;
/* js/features/assistant/review.js */
/* CodeLeaf AI: review of proposed changes inside the editor.

   The proposal never enters the document. Lines it would remove are only coloured and lines it would add
   are drawn in line widgets, so saving, running, tabs and meeting sharing keep seeing the user's own code.
   Keeping a change is one ordinary, undoable edit; undoing it only takes the drawing away.

   A change set: { path, name, before, after, hunks: [{ at, del, add, state }] } where `at` is a line of
   `before` and state is pending | kept | undone | dropped (the user edited those lines, or a newer answer
   replaced it). One change set per file can be open. */
const AssistantReview = (() => {
  const open = new Map();          // path -> { set, text, lines: hunk -> line in `text` }
  let shown = null;                // the review drawn in the editor now: { path, review, drawn: Map(hunk -> parts) }
  let current = 0;                 // index among the pending hunks
  let applying = false;
  let bar = null;
  const listeners = [];

  const { element } = AssistantMarkdown;
  const activePath = () => (typeof S !== 'undefined' && S.activeFile) || '';
  const ready = () => typeof editor !== 'undefined' && Boolean(editor);
  const pending = set => set.hunks.filter(hunk => hunk.state === 'pending');
  const inNotebook = () => Boolean(document.getElementById('ide-panel')?.classList.contains('sql-notebook-mode'));
  const announce = set => listeners.forEach(listener => listener(set));

  function icon(path) {
    const box = document.createElement('span');
    box.className = 'asst-icon';
    box.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${path}"/></svg>`;   // fixed paths below only
    return box;
  }

  function button(label, title, className, action) {
    const node = element('button', className, label);
    node.type = 'button';
    node.title = title;
    if (typeof label !== 'string') node.setAttribute('aria-label', title);
    // The editor must not take the press as a click into the code.
    node.addEventListener('mousedown', event => { event.preventDefault(); event.stopPropagation(); });
    node.addEventListener('click', event => { event.stopPropagation(); action(); });
    return node;
  }

  // Files --------------------------------------------------------------------------------
  function textOf(path) {
    if (path === activePath() && ready() && !editor.getOption('readOnly')) return editor.getValue();
    const file = typeof S !== 'undefined' && S.files.find(item => item.path === path);
    return file ? AssistantDiff.splitLines(file.content || '').join('\n') : null;
  }

  function start(set) {
    const text = textOf(set.path);
    const previous = open.get(set.path);
    if (previous && previous.set !== set) drop(previous.set, pending(previous.set));
    if (text === null) { drop(set, pending(set)); return; }
    detach();
    open.set(set.path, { set, text: AssistantDiff.splitLines(set.before).join('\n'), lines: new Map(set.hunks.map(hunk => [hunk, hunk.at])) });
    current = 0;
    attach();
    announce(set);
  }

  /** Take a proposal out of the editor, because its question is asked again. */
  function withdraw(set) {
    const review = open.get(set.path);
    if (review && review.set === set) {
      if (shown && shown.review === review) finish();
      open.delete(set.path);
      renderBar();
    }
    drop(set, pending(set));
  }

  function drop(set, hunks) {
    hunks.forEach(hunk => { hunk.state = 'dropped'; });
    if (hunks.length) announce(set);
  }

  /** Move every pending change to where its lines are in `text`; drop those the user has edited since. */
  function relocate(review, text) {
    if (review.text === text) return;
    const hunks = pending(review.set);
    const placed = AssistantDiff.follow(hunks.map(hunk => ({ at: review.lines.get(hunk), del: hunk.del })), review.text, text);
    hunks.forEach((hunk, index) => review.lines.set(hunk, placed[index]));
    review.text = text;
    drop(review.set, hunks.filter(hunk => review.lines.get(hunk) < 0));
  }

  // Drawing --------------------------------------------------------------------------------
  function attach() {
    const path = activePath();
    const review = open.get(path);
    if (shown || !review || !ready() || editor.getOption('readOnly')) { renderBar(); return; }
    relocate(review, editor.getValue());
    const hunks = pending(review.set);
    if (!hunks.length) { open.delete(path); renderBar(); return; }
    shown = { path, review, drawn: new Map() };
    editor.getWrapperElement().classList.add('asst-reviewing');      // room below the last line for the bar
    editor.operation(() => hunks.forEach(draw));
    editor.refresh();
    current = Math.min(current, hunks.length - 1);
    markCurrent();
    renderBar();
  }

  function detach() {
    if (!shown) return;
    const { review, drawn } = shown;
    editor.operation(() => drawn.forEach((parts, hunk) => {
      const line = lineOf(parts);
      review.lines.set(hunk, line);
      erase(parts);
    }));
    review.text = editor.getValue();
    leave();
    renderBar();
  }

  function leave() {
    shown = null;
    editor.getWrapperElement().classList.remove('asst-reviewing');
  }

  /** The line a drawn change starts at now, or -1 when its lines are no longer as they were. */
  function lineOf(parts) {
    if (!parts.lines.length) {
      if (!parts.anchor) return 0;
      const anchor = editor.getLineNumber(parts.anchor);
      return anchor === null ? -1 : anchor + 1;
    }
    const first = editor.getLineNumber(parts.lines[0]);
    if (first === null) return -1;
    const intact = parts.lines.every((handle, index) => editor.getLineNumber(handle) === first + index && handle.text === parts.hunk.del[index]);
    return intact ? first : -1;
  }

  function erase(parts) {
    parts.lines.forEach(handle => {
      editor.removeLineClass(handle, 'background', 'asst-line-del');
      editor.removeLineClass(handle, 'gutter', 'asst-line-del');
    });
    parts.marks.forEach(mark => mark.clear());
    if (parts.widget) parts.widget.clear();
  }

  function draw(hunk) {
    const line = shown.review.lines.get(hunk);
    unfold(line, line + hunk.del.length);
    const parts = { hunk, lines: [], marks: [], anchor: null, widget: null, node: null };
    const words = AssistantDiff.wordRanges(hunk);
    hunk.del.forEach((_, index) => {
      const handle = editor.addLineClass(line + index, 'background', 'asst-line-del');
      editor.addLineClass(line + index, 'gutter', 'asst-line-del');
      parts.lines.push(handle);
      (words.del[index] || []).forEach(([from, to]) => parts.marks.push(editor.markText(
        { line: line + index, ch: from }, { line: line + index, ch: to }, { className: 'asst-word-del' })));
    });
    const above = line + hunk.del.length === 0;
    if (!hunk.del.length && !above) parts.anchor = editor.getLineHandle(line - 1);
    parts.node = addedLines(hunk, words.add, line);
    parts.widget = editor.addLineWidget(above ? 0 : line + hunk.del.length - 1, parts.node,
      { above, coverGutter: true, noHScroll: true, handleMouseEvents: false });
    shown.drawn.set(hunk, parts);
  }

  function addedLines(hunk, words, line) {
    const spec = editor.getOption('mode');
    let state = null;
    try { if (line > 0) state = CodeMirror.copyState(editor.getMode(), editor.getStateAfter(line - 1, true)); } catch (_) { state = null; }
    const styles = AssistantHighlight.styles(hunk.add, spec, state);
    const controls = element('span', 'asst-hunk-actions',
      button('Undo', 'Undo this change (Alt+N)', 'asst-mini', () => settle([hunk], 'undone')),
      button('Keep', 'Keep this change (Alt+Y)', 'asst-mini asst-mini-keep', () => settle([hunk], 'kept')));
    const node = element('div', `asst-added${hunk.add.length ? '' : ' is-empty'}`, controls);
    node.addEventListener('mousedown', () => { select(hunk); });
    hunk.add.forEach((text, index) => {
      node.append(element('div', 'asst-added-line', AssistantHighlight.line(text || '\u200b', text ? styles[index] : [''], words[index], 'asst-word-add')));
    });
    const gutter = editor.getGutterElement().offsetWidth;
    node.style.setProperty('--asst-gutter', `${gutter}px`);
    node.style.setProperty('--asst-editor-bg', getComputedStyle(editor.getWrapperElement()).backgroundColor);
    return node;
  }

  /** A folded section would hide the change: open it. */
  function unfold(from, to) {
    if (!editor._codexaFolding) return;
    editor.getAllMarks().filter(mark => mark.collapsed).forEach(mark => {
      const range = mark.find();
      if (range && range.from && range.from.line <= to && range.to.line >= from) editor._codexaFolding.toggle(range.from.line);
    });
  }

  // Deciding --------------------------------------------------------------------------------
  /** Edits are saved to the active file. A click on a folder in the Explorer leaves none, while the editor still
      shows this one: make it active again, without loading it anew, so nothing typed since is lost.
      False when the file itself is gone. */
  function activateShown() {
    if (!S.files.some(file => file.path === shown.path)) return false;
    if (activePath() === shown.path) return true;
    S.activeFile = shown.path;
    S.activeFolder = null;
    if (typeof renderFileTree === 'function') renderFileTree();
    if (typeof updateActiveTabStyle === 'function') updateActiveTabStyle();
    return true;
  }

  function settle(hunks, state) {
    if (!shown) return;
    const exists = activateShown();
    const { review } = shown;
    const { set } = review;
    const place = pending(set).indexOf(hunks[0]);
    // From the bottom up, so the lines above keep their numbers.
    const placed = hunks.filter(hunk => shown.drawn.has(hunk))
      .map(hunk => ({ hunk, line: exists ? lineOf(shown.drawn.get(hunk)) : -1 }))
      .sort((a, b) => b.line - a.line);
    applying = true;
    editor.operation(() => placed.forEach(({ hunk, line }) => {
      erase(shown.drawn.get(hunk));
      shown.drawn.delete(hunk);
      if (state === 'kept' && line >= 0) apply(hunk, line);
      hunk.state = line < 0 ? 'dropped' : state;
    }));
    applying = false;
    if (state === 'kept' && inNotebook() && typeof initializeSqlNotebook === 'function') initializeSqlNotebook(editor.getValue());
    if (!pending(set).length) finish();
    else {
      current = Math.min(Math.max(place, 0), pending(set).length - 1);
      if (hunks.length === 1) reveal();
    }
    markCurrent();
    renderBar();
    announce(set);
  }

  function apply(hunk, line) {
    const last = editor.lineCount();
    const text = hunk.add.join('\n');
    const end = line + hunk.del.length;
    if (hunk.del.length && hunk.add.length) {
      editor.replaceRange(text, { line, ch: 0 }, { line: end - 1, ch: editor.getLine(end - 1).length }, 'assistantKeep');
    } else if (hunk.add.length) {
      if (line === 0) editor.replaceRange(`${text}\n`, { line: 0, ch: 0 }, undefined, 'assistantKeep');
      else editor.replaceRange(`\n${text}`, { line: line - 1, ch: editor.getLine(line - 1).length }, undefined, 'assistantKeep');
    } else if (end < last) {
      editor.replaceRange('', { line, ch: 0 }, { line: end, ch: 0 }, 'assistantKeep');
    } else {
      const from = line > 0 ? { line: line - 1, ch: editor.getLine(line - 1).length } : { line: 0, ch: 0 };
      editor.replaceRange('', from, { line: last - 1, ch: editor.getLine(last - 1).length }, 'assistantKeep');
    }
  }

  function finish() {
    if (!shown) return;
    const { path, drawn } = shown;
    editor.operation(() => drawn.forEach(erase));
    leave();
    open.delete(path);
  }

  /** Bring a file's review on screen: opens its tab when needed. False when there is nothing left to show. */
  function show(path) {
    if (!open.has(path)) return false;
    if (shown && shown.path === path) activateShown();
    if (activePath() !== path && typeof openFileInTab === 'function') openFileInTab(path);
    detach();
    attach();
    return Boolean(shown && shown.path === path);
  }

  function decideAll(set, state) {
    const review = open.get(set.path);
    if (!review || review.set !== set || !show(set.path)) return;
    settle(pending(set), state);
  }

  /** A change set from an earlier visit, or one whose tab was closed: put its undecided changes up again. */
  function resume(set) {
    const review = open.get(set.path);
    if (!review || review.set !== set) {
      if (textOf(set.path) === null) return false;
      start(set);
    }
    return show(set.path);
  }

  // Moving around -----------------------------------------------------------------------------
  function markCurrent() {
    if (!shown) return;
    const hunks = pending(shown.review.set);
    shown.drawn.forEach((parts, hunk) => parts.node.classList.toggle('is-current', hunk === hunks[current]));
  }

  function select(hunk) {
    if (!shown) return;
    const at = pending(shown.review.set).indexOf(hunk);
    if (at < 0 || at === current) return;
    current = at;
    markCurrent();
    renderBar();
  }

  function reveal() {
    if (!shown) return;
    const hunk = pending(shown.review.set)[current];
    if (AssistantDiffView.isOpen()) { AssistantDiffView.reveal(hunk); return; }
    const parts = shown.drawn.get(hunk);
    if (!parts) return;
    const line = Math.max(lineOf(parts), 0);
    unfold(line, line + hunk.del.length);
    const top = editor.charCoords({ line, ch: 0 }, 'local').top;
    const height = Math.max(parts.node.offsetHeight, 0) + (hunk.del.length + 1) * editor.defaultTextHeight();
    const view = editor.getScrollInfo();
    const margin = Math.max(24, (view.clientHeight - height) / 3);
    if (top - 12 < view.top || top + height + 56 > view.top + view.clientHeight) editor.scrollTo(null, Math.max(0, top - margin));
    editor.setCursor({ line: Math.min(line, editor.lineCount() - 1), ch: 0 }, null, { scroll: false });
  }

  function go(step) {
    if (!shown) return;
    const total = pending(shown.review.set).length;
    current = (current + step + total) % total;
    markCurrent();
    renderBar();
    reveal();
  }

  function goTo(hunk) {
    if (!shown) return;
    current = Math.max(0, pending(shown.review.set).indexOf(hunk));
    markCurrent();
    renderBar();
    reveal();
  }

  const decideCurrent = state => shown && settle([pending(shown.review.set)[current]], state);

  function renderBar() {
    const host = document.getElementById('cm-wrap');
    if (!host) return;
    if (!shown) { if (bar) bar.hidden = true; return; }
    if (!bar) {
      bar = element('div', 'asst-bar');
      bar.setAttribute('role', 'toolbar');
      bar.setAttribute('aria-label', 'Proposed changes');
      const count = element('span', 'asst-bar-count');
      count.setAttribute('aria-live', 'polite');
      bar.append(
        button(icon('M4 10l4-4 4 4'), 'Previous change (Alt+K)', 'asst-iconbtn asst-bar-move', () => go(-1)),
        button(icon('M4 6l4 4 4-4'), 'Next change (Alt+J)', 'asst-iconbtn asst-bar-move', () => go(1)),
        count,
        button('Undo all', 'Undo all changes (Alt+Shift+N)', 'ide-btn ide-btn-quiet asst-bar-undo', () => shown && settle(pending(shown.review.set), 'undone')),
        button('Keep all', 'Keep all changes (Alt+Shift+Y)', 'ide-btn ide-btn-primary asst-bar-keep', () => shown && settle(pending(shown.review.set), 'kept')));
      host.appendChild(bar);
    }
    const total = pending(shown.review.set).length;
    bar.hidden = false;
    bar.classList.toggle('is-single', total === 1);
    bar.querySelector('.asst-bar-count').textContent = total === 1 ? '1 change' : `Change ${current + 1} of ${total}`;
    bar.querySelector('.asst-bar-undo').textContent = total === 1 ? 'Undo' : 'Undo all';
    bar.querySelector('.asst-bar-keep').textContent = total === 1 ? 'Keep' : 'Keep all';
  }

  function onKey(event) {
    if (!shown || !event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
    if (document.querySelector('.exam-overlay.active') || !document.getElementById('cm-wrap')?.offsetParent) return;
    const all = pending(shown.review.set);
    const action = {
      KeyJ: () => go(1),
      KeyK: () => go(-1),
      KeyY: () => (event.shiftKey ? settle(all, 'kept') : decideCurrent('kept')),
      KeyN: () => (event.shiftKey ? settle(all, 'undone') : decideCurrent('undone')),
    }[event.code];
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    action();
  }

  // Following the editor -------------------------------------------------------------------------
  function onChange(change) {
    if (change.origin === 'setValue') { setTimeout(attach, 0); return; }     // a tab switch, or a tool rewrote the file
    if (applying || !shown) return;
    const lost = [...shown.drawn.values()].filter(parts => lineOf(parts) < 0);
    if (!lost.length) return;
    lost.forEach(parts => { erase(parts); shown.drawn.delete(parts.hunk); });
    const { set } = shown.review;
    drop(set, lost.map(parts => parts.hunk));
    if (!pending(set).length) finish();
    current = Math.min(current, Math.max(pending(set).length - 1, 0));
    markCurrent();
    renderBar();
  }

  /** The paths of some change sets were changed, because their files were renamed. */
  function rekey() {
    const reviews = [...open.values()];
    open.clear();
    reviews.forEach(review => open.set(review.set.path, review));
    if (shown) shown.path = shown.review.set.path;
  }

  function init() {
    if (!ready()) return;
    // The document is about to be replaced: remember where the changes are while the old one is still there.
    editor.on('beforeChange', (_, change) => { if (change.origin === 'setValue') detach(); });
    editor.on('change', (_, change) => onChange(change));
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('codeleaf:auth-changed', event => { if (!event.detail) { detach(); open.clear(); } });
  }

  return {
    init, start, show, resume, withdraw, rekey, goTo, settle, decideAll, inNotebook, activePath, textOf, button, icon,
    onUpdate: listener => listeners.push(listener),
    get sets() { return [...open.values()].map(review => review.set); },
    isShown: set => Boolean(shown && shown.review.set === set),
  };
})();

;
/* js/features/assistant/diff_view.js */
/* CodeLeaf AI: the whole proposal as a diff, over the editor. Your version and the AI's version side by side,
   or in one column. Undecided changes can be kept or undone here too (SQL notebooks are reviewed only here). */
const AssistantDiffView = (() => {
  const CONTEXT = 3;
  const NARROW = 760;
  const LAYOUT_KEY = 'codeleaf-ai-diff-layout';
  let node = null;
  let set = null;
  let expanded = new Set();
  let returnFocus = null;

  const { element } = AssistantMarkdown;
  const isOpen = () => Boolean(set);
  const STATE = { kept: 'Kept', undone: 'Undone', dropped: 'Out of date' };

  function wantsSplit() {
    try { return localStorage.getItem(LAYOUT_KEY) !== 'unified'; } catch (_) { return true; }
  }

  /** What the diff covers must not take the keyboard: keys would change the file unseen, and Esc would not reach the diff. */
  function setCovered(covered) {
    [typeof editor !== 'undefined' && editor && editor.getWrapperElement(), document.getElementById('sql-notebook')]
      .forEach(under => { if (under) under.inert = covered; });
  }

  function open(changeSet) {
    if (changeSet.before == null) return;
    const host = document.getElementById('cm-wrap');
    if (!host) return;
    if (!isOpen()) returnFocus = document.activeElement;
    set = changeSet;
    expanded = new Set();
    if (!node) {
      node = element('section', 'asst-diff');
      node.addEventListener('keydown', event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
      });
      new ResizeObserver(() => {
        if (!set) return;
        const narrow = node.clientWidth < NARROW;
        if (narrow !== (node.dataset.narrow === 'true')) render();
      }).observe(node);
      host.appendChild(node);
    }
    node.hidden = false;
    setCovered(true);
    node.setAttribute('aria-label', `Changes to ${set.name}`);
    render();
    node.querySelector('.asst-diff-body').focus({ preventScroll: true });
    const first = set.hunks.find(hunk => hunk.state === 'pending') || set.hunks[0];
    if (first) reveal(first);
  }

  function close() {
    if (!isOpen()) return;
    set = null;
    node.hidden = true;
    node.replaceChildren();
    setCovered(false);
    if (returnFocus && returnFocus.isConnected) returnFocus.focus({ preventScroll: true });
    if (typeof editor !== 'undefined' && editor) editor.refresh();
  }

  function render() {
    const scroll = node.querySelector('.asst-diff-body')?.scrollTop || 0;
    const focused = node.contains(document.activeElement);
    const narrow = node.clientWidth < NARROW;
    const split = wantsSplit() && !narrow;
    const total = AssistantDiff.count(set.hunks);
    node.dataset.narrow = String(narrow);
    const layout = element('span', 'asst-seg asst-diff-layout');
    layout.setAttribute('role', 'group');
    layout.setAttribute('aria-label', 'Diff layout');
    [['Side by side', true], ['Unified', false]].forEach(([label, value]) => {
      const choice = AssistantReview.button(label, label, 'asst-seg-btn', () => {
        try { localStorage.setItem(LAYOUT_KEY, value ? 'split' : 'unified'); } catch (_) { /* private browsing */ }
        render();
      });
      choice.setAttribute('aria-pressed', String(split === value));
      layout.append(choice);
    });
    const head = element('header', 'asst-diff-head',
      element('span', 'asst-diff-name', set.name),
      element('span', 'asst-add', `+${total.add}`), element('span', 'asst-del', `\u2212${total.del}`),
      element('span', 'asst-space'),
      narrow ? null : layout,
      AssistantReview.button(AssistantReview.icon('M4 4l8 8M12 4l-8 8'), 'Close diff (Esc)', 'asst-iconbtn asst-diff-close', close));
    const body = element('div', `asst-diff-body cm-s-default ${split ? 'is-split' : 'is-unified'}`);
    body.tabIndex = 0;
    body.append(split ? element('div', 'asst-diff-titles', element('span', '', 'Your version'), element('span', '', 'CodeLeaf AI')) : '');
    body.append(rows(split));
    if (typeof editor !== 'undefined' && editor) {
      const look = getComputedStyle(editor.getWrapperElement());
      body.style.fontFamily = look.fontFamily;
      body.style.fontSize = look.fontSize;
    }
    node.replaceChildren(head, body);
    body.scrollTop = scroll;
    if (focused) body.focus({ preventScroll: true });
  }

  function rows(split) {
    const fragment = document.createDocumentFragment();
    const before = AssistantDiff.splitLines(set.before);
    const after = AssistantDiff.splitLines(set.after);
    const spec = set.mode === undefined ? AssistantHighlight.modeFor(set.language) : set.mode;
    const old = { text: before, style: AssistantHighlight.styles(before, spec), kind: 'del' };
    const next = { text: after, style: AssistantHighlight.styles(after, spec), kind: 'add' };
    let a = 0;                         // next line of `before` to show
    let shift = 0;                     // line of `after` minus line of `before`
    const same = (from, to) => { for (let i = from; i < to; i += 1) fragment.append(row(split, [old, i], [next, i + shift])); };
    const gap = (from, to, key, atStart, atEnd) => {
      const hideFrom = atStart ? from : from + CONTEXT;
      const hideTo = atEnd ? to : to - CONTEXT;
      if (expanded.has(key) || hideTo - hideFrom < 2) { same(from, to); return; }
      same(from, hideFrom);
      const more = AssistantReview.button(`${hideTo - hideFrom} unchanged lines`, 'Show these lines', 'asst-diff-more', () => { expanded.add(key); render(); });
      fragment.append(more);
      same(hideTo, to);
    };
    set.hunks.forEach((hunk, index) => {
      gap(a, hunk.at, index, index === 0, false);
      fragment.append(title(hunk, index));
      const words = AssistantDiff.wordRanges(hunk);
      if (split) {
        for (let i = 0; i < Math.max(hunk.del.length, hunk.add.length); i += 1) {
          fragment.append(row(true, i < hunk.del.length ? [old, hunk.at + i, words.del[i]] : null,
            i < hunk.add.length ? [next, hunk.at + shift + i, words.add[i]] : null, true));
        }
      } else {
        hunk.del.forEach((_, i) => fragment.append(row(false, [old, hunk.at + i, words.del[i]], null, true)));
        hunk.add.forEach((_, i) => fragment.append(row(false, null, [next, hunk.at + shift + i, words.add[i]], true)));
      }
      a = hunk.at + hunk.del.length;
      shift += hunk.add.length - hunk.del.length;
    });
    gap(a, before.length, 'end', set.hunks.length === 0, true);
    return fragment;
  }

  function title(hunk, index) {
    const head = element('div', 'asst-diff-hunk', element('span', '', `Change ${index + 1} of ${set.hunks.length}`), element('span', 'asst-space'));
    head.dataset.hunk = index;
    if (hunk.state === 'pending') {
      const decide = state => { if (AssistantReview.resume(set)) AssistantReview.settle([hunk], state); };
      head.append(
        AssistantReview.button('Undo', 'Undo this change (Alt+N)', 'asst-mini', () => decide('undone')),
        AssistantReview.button('Keep', 'Keep this change (Alt+Y)', 'asst-mini asst-mini-keep', () => decide('kept')));
    } else head.append(element('span', 'asst-diff-state', STATE[hunk.state] || ''));
    return head;
  }

  function code([side, index, ranges], changed) {
    const text = side.text[index];
    const cell = element('span', `asst-diff-code${changed ? ` is-${side.kind}` : ''}`);
    cell.append(text ? AssistantHighlight.line(text, side.style[index], ranges, `asst-word-${side.kind}`) : '\u200b');
    return cell;
  }

  function number(entry, changed) {
    return element('span', `asst-diff-no${entry && changed ? ` is-${entry[0].kind}` : ''}`, entry ? String(entry[1] + 1) : '');
  }

  function row(split, left, right, changed = false) {
    if (split) {
      return element('div', 'asst-diff-row',
        number(left, changed), left ? code(left, changed) : element('span', 'asst-diff-none'),
        number(right, changed), right ? code(right, changed) : element('span', 'asst-diff-none'));
    }
    const shown = right || left;
    const sign = !changed ? '' : left ? '\u2212' : '+';
    return element('div', 'asst-diff-row', number(left, changed), number(right, changed),
      element('span', `asst-diff-sign${changed ? ` is-${shown[0].kind}` : ''}`, sign), code(shown, changed));
  }

  function reveal(hunk) {
    if (!isOpen()) return;
    const head = node.querySelector(`[data-hunk="${set.hunks.indexOf(hunk)}"]`);
    const body = node.querySelector('.asst-diff-body');
    if (!head || !body) return;
    const top = head.getBoundingClientRect().top - body.getBoundingClientRect().top;
    if (top < 30 || top > body.clientHeight / 2) body.scrollTop += top - 48;
  }

  AssistantReview.onUpdate(changed => { if (changed === set) render(); });

  return { open, close, reveal, isOpen, shows: changeSet => set === changeSet };
})();

;
/* js/features/assistant/client.js */
/* CodeLeaf AI: one request to /api/ai/chat. Steps are passed on as the server reports them; the promise
   settles with the final answer or rejects with an AssistantError that says what to tell the user. */
class AssistantError extends Error {
  constructor(message, { code = 'ERROR', retryAfter = 0, retry = true } = {}) {
    super(message);
    this.code = code;
    this.retryAfter = retryAfter;     // seconds to wait before asking again
    this.retry = retry;               // whether asking again can help
  }
}

const AssistantClient = (() => {
  const MAX_CODE = 120000;
  const SILENCE_MS = 30000;           // the server sends a heartbeat every 5 s
  const MESSAGES = {
    AI_NOT_CONFIGURED: ['CodeLeaf AI is not set up on this server.', false],
    PAYLOAD_TOO_LARGE: ['This file is over the 120,000 character limit.', false],
    AI_FILE_TOO_LARGE: ['This file is too long to read at once. Select the part you want help with and ask again.', false],
    RATE_LIMITED: ['You are sending messages quickly.', true],
  };
  const LOST = 'The connection was lost before the answer was complete.';

  function errorFrom(data) {
    if (data.tightened) data = { ...data, code: 'BUSY', error: 'CodeLeaf is busy right now, so messages are limited for a moment.' };
    const [message, retry] = MESSAGES[data.code] || [data.error || 'CodeLeaf AI did not answer. Please try again.', true];
    return new AssistantError(message, { code: data.code, retry, retryAfter: Math.ceil(Number(data.retryAfter) || 0) });
  }

  async function* lines(body, alive) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        alive();
        buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
        const parts = buffer.split('\n');
        buffer = parts.pop();
        for (const part of parts) if (part.trim()) yield JSON.parse(part);
        if (done) { if (buffer.trim()) yield JSON.parse(buffer); return; }
      }
    } finally { reader.cancel().catch(() => {}); }
  }

  /** `payload`: { message, mode, code, language, filename, selection, history }; `signal` stops the request. */
  async function ask(payload, { signal, onStep }) {
    if (payload.code && payload.code.length > MAX_CODE) throw errorFrom({ code: 'PAYLOAD_TOO_LARGE' });
    if (navigator.onLine === false) throw new AssistantError('You are offline.', { code: 'OFFLINE' });
    const silence = new AbortController();
    let timer = 0;
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => silence.abort(), SILENCE_MS); };
    const stop = () => silence.abort();
    signal.addEventListener('abort', stop, { once: true });
    alive();
    try {
      const response = await fetch('/api/ai/chat', {
        method: 'POST',
        signal: silence.signal,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/x-ndjson, application/json',
          // Asking the same thing again is a new question, not a repeat of the last request.
          'Idempotency-Key': window.crypto?.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
        },
        body: JSON.stringify(payload),
      });
      let result = null;
      if ((response.headers.get('Content-Type') || '').includes('ndjson') && response.body) {
        for await (const event of lines(response.body, alive)) {
          if (event.type === 'progress') onStep(event);
          else if (event.type === 'result') result = event.data;
        }
      } else result = await response.json();
      if (!result) throw new AssistantError(LOST);
      if (result.status !== 'ok') throw errorFrom(result);
      return result;
    } catch (error) {
      if (signal.aborted) throw new DOMException('Stopped', 'AbortError');
      if (error instanceof AssistantError) throw error;
      if (navigator.onLine === false) throw new AssistantError('You are offline.', { code: 'OFFLINE' });
      throw new AssistantError(error instanceof TypeError ? 'Could not reach CodeLeaf. Check your connection.' : LOST);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    }
  }

  return { ask };
})();

;
/* js/features/assistant/chats.js */
/* CodeLeaf AI: conversations kept in this browser, per account.

   A turn: { text, sent, mode, file, lines, steps: [{ label, detail }], reply, truncated, rejected, change, error,
   status: working | done | stopped | failed }. `change` is a review change set (see review.js).

   The browser's storage also holds the user's own files, so chats use a fixed, small part of it: when that is
   full, the two versions of a file behind the oldest changes go first, then the oldest chats. */
const AssistantChats = (() => {
  const KEY = 'codeleaf_assistant_chats';
  const MAX_CHATS = 20;
  const MAX_TURNS = 40;
  const MAX_CHANGE = 80000;            // characters of before + after worth keeping for a later look at the diff
  const MAX_STORED = 1000000;          // characters of all chats together; browsers allow about 5 million per site
  const HISTORY_TURNS = 6;
  const HISTORY_CHARS = 2000;
  let chats = [];
  let active = null;
  let account = '';                     // the storage key the chats were read from

  const fresh = () => ({ id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`, title: '', at: Date.now(), turns: [] });
  const storageKey = () => (typeof accountStorageKey === 'function' ? accountStorageKey(KEY) : KEY);

  function load() {
    account = storageKey();
    active = fresh();
    chats = [];
    sync();
  }

  /** A stored chat as it is used on the page. */
  function unpacked(chat) {
    chat.turns.forEach(turn => {
      if (turn.status === 'working') turn.status = 'stopped';
      if (!turn.change) return;
      const states = turn.change.states || [];
      turn.change.hunks = turn.change.before != null
        ? AssistantDiff.lines(turn.change.before, turn.change.after).map((hunk, index) => ({ ...hunk, state: states[index] || 'dropped' }))
        : states.map(state => ({ at: 0, del: [], add: [], state: state === 'pending' ? 'dropped' : state }));
    });
    return chat;
  }

  /** Take over what other tabs of this account have stored, added or deleted since. */
  function sync() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(account)); } catch (_) { /* unavailable */ }
    if (!Array.isArray(saved)) return;
    const mine = new Map(chats.map(chat => [chat.id, chat]));
    chats = saved.filter(chat => chat && Array.isArray(chat.turns) && chat.turns.length).map(chat => {
      const own = chat.id === active.id ? active : mine.get(chat.id);
      return own && (own === active || own.at >= chat.at) ? own : unpacked(chat);
    });
  }

  function packed(turn) {
    if (!turn.change) return turn;
    const { hunks, ...rest } = turn.change;
    return { ...turn, change: { ...rest, before: null, after: null, states: (hunks || []).map(hunk => hunk.state) } };
  }

  /** The newest `count` chats within the room there is: all their text first, then the versions behind the changes. */
  function stored(count) {
    let room = MAX_STORED;
    const kept = [];
    for (const chat of chats.slice(0, count)) {
      const turns = chat.turns.map(packed);
      room -= JSON.stringify(turns).length;
      if (room < 0 && kept.length) break;
      kept.push({ ...chat, turns });
    }
    kept.forEach((chat, index) => {
      for (let at = chat.turns.length - 1; at >= 0; at -= 1) {
        const { change } = chats[index].turns[at];
        if (!change || change.before == null || change.before.length + change.after.length > MAX_CHANGE) continue;
        room -= JSON.stringify([change.before, change.after]).length;
        if (room < 0) return;
        Object.assign(chat.turns[at].change, { before: change.before, after: change.after });
      }
    });
    return kept;
  }

  function write() {
    let count = chats.length;
    do {
      try {
        localStorage.setItem(account, JSON.stringify(stored(count)));
        return;
      } catch (_) { count -= 1; }        // storage full: keep fewer conversations
    } while (count > 0);
  }

  function save() {
    sync();
    if (active.turns.length) {
      active.at = Date.now();
      active.turns = active.turns.slice(-MAX_TURNS);
      chats = [active, ...chats.filter(chat => chat !== active)].slice(0, MAX_CHATS);
    }
    if (chats.length) write();
  }

  function remove(chat) {
    sync();
    chats = chats.filter(item => item.id !== chat.id);
    if (active === chat) active = fresh();
    write();
  }

  /** Give the storage of all chats back, for the user's own files. False when there was nothing to give. */
  function makeRoom() {
    const keys = Object.keys(localStorage).filter(key => key.startsWith(KEY));
    keys.forEach(key => localStorage.removeItem(key));
    return keys.length > 0;
  }

  function outcome(change) {
    const count = state => (change.hunks || []).filter(hunk => hunk.state === state).length;
    return `[You proposed changes to ${change.name}: ${count('kept')} kept, ${count('undone') + count('dropped')} not kept, ${count('pending')} undecided]`;
  }

  /** The turns before `turn`, short enough to send along as context. */
  function history(turn) {
    const before = active.turns.slice(0, active.turns.indexOf(turn)).filter(item => item.status === 'done').slice(-HISTORY_TURNS);
    return before.flatMap(item => [
      { role: 'user', text: item.sent.slice(0, HISTORY_CHARS) },
      { role: 'assistant', text: `${item.reply}${item.change ? `\n${outcome(item.change)}` : ''}`.trim().slice(-HISTORY_CHARS) },
    ]).filter(item => item.text);
  }

  return {
    load, save, sync, remove, history, makeRoom,
    get isCurrent() { return account === storageKey(); },       // false once somebody else has signed in or out
    get active() { return active; },
    get all() { return chats; },
    open(chat) { active = chat; },
    startNew() { active = fresh(); },
  };
})();

;
/* js/features/ai_assistant.js */
/* CodeLeaf AI: the assistant panel. The conversation, the composer and the launcher live here; diffs,
   review in the editor, Markdown, storage and the request are in assistant/*.js. */
const WorkspaceAIAssistant = (() => {
  const MODE_KEY = 'codeleaf-ai-mode';
  const WIDTH_KEY = 'codexa-ai-panel-width';
  const LAUNCHER_KEY = 'codeleaf-ai-launcher-position';
  const OVERLAY_WIDTH = 900;            // up to this window width the panel covers the editor
  const COMMANDS = [
    { name: 'review', mode: 'ask', hint: 'Find bugs and risky code', prompt: 'Review this code: list real bugs and risky spots first, most important first, then at most two improvements.' },
    { name: 'explain', mode: 'ask', hint: 'Explain how it works', prompt: 'Explain what this code does and how it works, step by step, for a student.' },
    { name: 'fix', mode: 'edit', hint: 'Fix the bugs as a diff', prompt: 'Find and fix the bugs in this code.' },
    { name: 'optimize', mode: 'edit', hint: 'Make it faster or simpler, as a diff', prompt: 'Improve the performance and clarity of this code without changing what it does.' },
  ];
  const ICONS = {
    stop: 'M4.5 4.5h7v7h-7z', send: 'M8 13V3.5M3.8 7.7L8 3.5l4.2 4.2', close: 'M4.5 4.5l7 7M11.5 4.5l-7 7',
    trash: 'M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.5 8.5h6l.5-8.5', copy: 'M5.5 5.5h7v7h-7zM10.5 5.5v-2h-7v7h2',
    retry: 'M12.5 8a4.5 4.5 0 1 1-1.4-3.3M12.5 2.5v2.6H9.9', diff: 'M2.5 3h11v10h-11zM8 3v10',
  };

  const byId = id => document.getElementById(id);
  const { element } = AssistantMarkdown;
  const { button, icon } = AssistantReview;
  const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;

  let running = null;                   // { turn, controller, started, label, timer, frame } while an answer is on its way
  let mode = 'edit';
  let contextOff = '';                  // path the user took out of the context
  let selectionOff = false;             // the current selection is not used as context
  let menuIndex = 0;
  let pinned = true;                    // the transcript follows new text while its end is in view
  const views = new Map();              // turn -> its node

  // Context ------------------------------------------------------------------------------------
  // Every full-screen exam page is an .exam-overlay; the dialog for joining a meeting is one too.
  const overlayVisible = selector => [...document.querySelectorAll(selector)].some(node => !node.hidden && getComputedStyle(node).display !== 'none');
  const examVisible = () => overlayVisible('.exam-overlay:not(#meeting-modal)');

  /** What the next message is about: the open file, and the selected lines when there are any. */
  function context() {
    if (typeof editor === 'undefined' || !editor || typeof S === 'undefined' || !S.activeFile) return null;
    const path = S.activeFile;
    if (typeof getWorkspacePreviewKind === 'function' && getWorkspacePreviewKind(path)) return null;
    const readOnly = Boolean(editor.getOption('readOnly'));
    // While following someone's shared workspace the editor holds their file, not the active one.
    const shared = readOnly && document.body.classList.contains('meeting-editor-following');
    const name = shared ? 'Shared file' : path.split('/').pop();
    let lines = null;
    if (!AssistantReview.inNotebook() && editor.somethingSelected()) {
      const from = editor.getCursor('from');
      const to = editor.getCursor('to');
      const last = to.ch === 0 && to.line > from.line ? to.line - 1 : to.line;
      if (editor.getSelection().trim()) lines = { startLine: from.line + 1, endLine: last + 1 };
    }
    return { path, name, lines, readOnly, language: typeof getWorkspaceLanguage === 'function' ? getWorkspaceLanguage() : 'text' };
  }

  const canEdit = ctx => Boolean(ctx && !ctx.readOnly);
  const effectiveMode = ctx => (mode === 'edit' && canEdit(ctx) ? 'edit' : 'ask');

  function renderContext() {
    const box = byId('asst-context');
    if (!box) return;
    const ctx = context();
    const editing = effectiveMode(ctx) === 'edit';
    if (!ctx || (contextOff && contextOff !== ctx.path)) contextOff = '';
    if (!ctx || !ctx.lines) selectionOff = false;
    box.replaceChildren();
    if (!ctx) box.append(element('span', 'asst-chip is-none', 'No file open'));
    else if (contextOff && !editing) {
      box.append(button(`Add ${ctx.name}`, 'Let the assistant read this file', 'asst-chip is-add', () => { contextOff = ''; renderContext(); focusInput(); }));
    } else {
      const lines = ctx.lines && !selectionOff ? ctx.lines : null;
      const label = lines ? `${ctx.name}:${lines.startLine}${lines.endLine > lines.startLine ? `\u2013${lines.endLine}` : ''}` : ctx.name;
      const chip = element('span', 'asst-chip', element('span', 'asst-chip-name', label));
      chip.title = lines ? `${ctx.path}, selected lines` : ctx.path;
      if (lines || !editing) {
        chip.append(button(icon(ICONS.close), lines ? 'Use the whole file instead of the selection' : 'Do not send this file', 'asst-chip-x', () => {
          if (lines) selectionOff = true; else contextOff = ctx.path;
          renderContext();
          focusInput();
        }));
      }
      box.append(chip);
    }
    const input = byId('asst-input');
    if (input) input.placeholder = editing ? 'Describe a change to this file' : ctx && !contextOff ? 'Ask about this file' : 'Ask a programming question';
    ['ask', 'edit'].forEach(value => {
      const choice = byId(`asst-mode-${value}`);
      if (!choice) return;
      choice.setAttribute('aria-pressed', String(effectiveMode(ctx) === value));
      if (value !== 'edit') return;
      choice.disabled = Boolean(ctx) && !canEdit(ctx);
      choice.title = choice.disabled ? 'This file is read-only' : 'Proposes changes to the file as a diff. Your code changes only when you keep them.';
    });
  }

  function setMode(value) {
    mode = value;
    try { localStorage.setItem(MODE_KEY, value); } catch (_) { /* private browsing */ }
    renderContext();
    focusInput();
  }

  /** A file or folder has a new path: questions about it, and changes proposed for it, belong to that one now. */
  function fileRenamed(from, to) {
    const isMoved = path => path === from || String(path || '').startsWith(`${from}/`);
    const moved = path => `${to}${path.slice(from.length)}`;
    const nameOf = path => path.split('/').pop();
    AssistantChats.sync();
    const turns = [...new Set([...AssistantChats.all, AssistantChats.active])].flatMap(chat => chat.turns);
    turns.filter(turn => isMoved(turn.path)).forEach(turn => { turn.path = moved(turn.path); turn.file = nameOf(turn.path); });
    new Set([...AssistantReview.sets, ...turns.map(turn => turn.change)]).forEach(set => {
      if (set && isMoved(set.path)) { set.path = moved(set.path); set.name = nameOf(set.path); }
    });
    AssistantReview.rekey();
    AssistantChats.save();
    AssistantChats.active.turns.forEach(renderTurn);
  }

  function syncContext() {
    if (AssistantDiffView.isOpen()) AssistantDiffView.close();
    renderContext();
    if (!AssistantChats.active.turns.length) renderTranscript();
  }

  // Panel --------------------------------------------------------------------------------------
  const panel = () => byId('workspace-ai-panel');
  const resizer = () => byId('workspace-ai-resizer');
  const launcher = () => byId('workspace-ai-launch-floating');
  const isOpen = () => Boolean(panel() && !panel().hidden);
  const coversEditor = () => window.innerWidth <= OVERLAY_WIDTH;

  function setOpen(value) {
    const node = panel();
    if (!node || (value && examVisible())) return;
    node.hidden = !value;
    node.parentElement?.classList.toggle('workspace-ai-open', value);
    if (resizer()) resizer().hidden = !value;
    launcher()?.setAttribute('aria-expanded', String(value));
    syncLauncherVisibility();
    if (value) {
      restoreWidth();
      renderHead();
      renderContext();
      renderTranscript();
      focusInput();
    } else {
      closeMenus();
      if (node.contains(document.activeElement)) launcher()?.focus();
    }
    if (typeof editor !== 'undefined' && editor) editor.refresh();
  }

  function syncLauncherVisibility() {
    const node = launcher();
    if (!node) return;
    const exam = examVisible();
    if (exam) { stop(); if (isOpen()) setOpen(false); }          // no assistant in exams
    const auth = byId('auth-overlay');
    node.hidden = overlayVisible('.exam-overlay') || isOpen() || Boolean(byId('intro-panel')?.classList.contains('active')) || Boolean(auth && !auth.hidden);
  }

  function setWidth(width) {
    const host = byId('editor-inspector');
    const room = host && host.clientWidth ? host.clientWidth - 280 : 640;
    const value = Math.round(Math.max(300, Math.min(640, Math.max(300, room), width)));
    panel()?.style.setProperty('--asst-width', `${value}px`);
    return value;
  }

  function restoreWidth() {
    let saved = 0;
    try { saved = Number(localStorage.getItem(WIDTH_KEY)); } catch (_) { /* unavailable */ }
    setWidth(saved >= 300 ? saved : 380);
  }

  function startResize(event) {
    const host = byId('editor-inspector');
    if (!host) return;
    event.preventDefault();
    let width = 0;
    const move = moved => { width = setWidth(host.getBoundingClientRect().right - moved.clientX); };
    const end = () => {
      document.removeEventListener('pointermove', move);
      document.body.classList.remove('workspace-ai-resizing');
      if (width) try { localStorage.setItem(WIDTH_KEY, String(width)); } catch (_) { /* unavailable */ }
      if (typeof editor !== 'undefined' && editor) editor.refresh();
    };
    document.body.classList.add('workspace-ai-resizing');
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', end, { once: true });
  }

  function resizeByKey(event) {
    const step = { ArrowLeft: 24, ArrowRight: -24 }[event.key];
    if (!step) return;
    event.preventDefault();
    const width = setWidth(panel().offsetWidth + step);
    try { localStorage.setItem(WIDTH_KEY, String(width)); } catch (_) { /* unavailable */ }
    editor?.refresh();
  }

  function renderHead() {
    const title = byId('asst-title');
    if (title) { title.textContent = AssistantChats.active.title || 'New chat'; title.title = title.textContent; }
  }

  // Conversations ------------------------------------------------------------------------------
  function newChat() {
    stop();
    AssistantChats.startNew();
    closeMenus();
    showChat();
    focusInput();
  }

  function showChat() {
    views.clear();
    pinned = true;
    renderHead();
    renderTranscript();
  }

  function age(time) {
    const minutes = Math.round((Date.now() - time) / 60000);
    if (minutes < 1) return 'now';
    if (minutes < 60) return `${minutes} min`;
    if (minutes < 1440) return `${Math.round(minutes / 60)} h`;
    return new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  }

  function toggleHistory() {
    const menu = byId('asst-history');
    if (!menu) return;
    if (!menu.hidden) { closeMenus(); return; }
    renderHistory();
    menu.hidden = false;
    byId('asst-history-button')?.setAttribute('aria-expanded', 'true');
    (menu.querySelector('button') || menu).focus();
  }

  function renderHistory() {
    const menu = byId('asst-history');
    AssistantChats.sync();
    menu.replaceChildren();
    if (!AssistantChats.all.length) menu.append(element('p', 'asst-menu-empty', 'Chats from this browser appear here.'));
    AssistantChats.all.forEach(chat => {
      const open = button('', chat.title, 'asst-menu-main', () => { stop(); AssistantChats.open(chat); closeMenus(); showChat(); focusInput(); });
      open.append(element('span', 'asst-menu-name', chat.title), element('span', 'asst-menu-note', age(chat.at)));
      if (chat === AssistantChats.active) open.setAttribute('aria-current', 'true');
      menu.append(element('div', 'asst-menu-row', open, button(icon(ICONS.trash), `Delete "${chat.title}"`, 'asst-iconbtn', () => {
        if (chat === AssistantChats.active) stop();
        const wasActive = chat === AssistantChats.active;
        AssistantChats.remove(chat);
        if (wasActive) showChat();
        renderHistory();
        (menu.querySelector('button') || byId('asst-history-button')).focus();
      })));
    });
  }

  function closeMenus() {
    ['asst-history', 'asst-commands'].forEach(id => { const menu = byId(id); if (menu) menu.hidden = true; });
    byId('asst-history-button')?.setAttribute('aria-expanded', 'false');
  }

  // Transcript ---------------------------------------------------------------------------------
  function renderTranscript() {
    const log = byId('asst-log');
    if (!log) return;
    const { turns } = AssistantChats.active;
    if (!turns.length) { log.replaceChildren(emptyState()); return; }
    log.replaceChildren(...turns.map(turn => {
      if (!views.has(turn)) { views.set(turn, element('article', 'asst-turn')); renderTurn(turn); }
      return views.get(turn);
    }));
    follow();
  }

  function emptyState() {
    const ctx = context();
    const list = element('div', 'asst-starters');
    COMMANDS.forEach(command => {
      const start = button('', `/${command.name}`, 'asst-starter', () => send(`/${command.name}`));
      start.append(element('span', 'asst-starter-name', command.name[0].toUpperCase() + command.name.slice(1)), element('span', 'asst-starter-hint', command.hint));
      start.disabled = !ctx || (command.mode === 'edit' && !canEdit(ctx));
      list.append(start);
    });
    return element('div', 'asst-empty',
      element('h3', '', ctx ? 'What should we do with this file?' : 'Ask a programming question'),
      element('p', '', ctx ? 'Changes are shown in the editor as a diff. You decide which ones to keep.' : 'Open a file to get help with your own code.'),
      list);
  }

  function step(text, detail, state = 'done') {
    return element('div', `asst-step is-${state}`, element('span', 'asst-step-text', text, detail ? element('span', 'asst-step-detail', detail) : null));
  }

  function renderTurn(turn) {
    const node = views.get(turn);
    if (!node) return;
    const about = turn.lines ? element('span', 'asst-user-file', `${turn.file}:${turn.lines}`) : null;
    const parts = [element('div', 'asst-user', element('div', 'asst-user-text', turn.text), about)];
    turn.steps.forEach(item => parts.push(step(item.label, item.detail)));
    if (turn.reply) {
      const answer = element('div', 'asst-answer');
      answer.append(AssistantMarkdown.render(turn.reply));
      parts.push(answer);
    }
    if (turn.change) parts.push(changeCard(turn));
    if (turn.truncated) parts.push(note('The answer was cut short. Ask for a smaller part to get all of it.'));
    (turn.rejected || []).length && parts.push(note(turn.rejected.length === 1
      ? `One change was left out because ${turn.rejected[0]}.`
      : `${turn.rejected.length} changes were left out because they did not match the file.`));
    if (turn.status === 'working') parts.push(workingLine(turn));
    if (turn.status === 'stopped') parts.push(note('Stopped.'));
    if (turn.error) parts.push(errorLine(turn));
    if (turn.status === 'done' || turn.status === 'stopped') parts.push(actions(turn));
    node.replaceChildren(...parts);
  }

  const note = text => element('p', 'asst-note', text);

  function actions(turn) {
    const row = element('div', 'asst-actions');
    if (turn.reply) row.append(button(icon(ICONS.copy), 'Copy the answer', 'asst-iconbtn', () => copy(turn.reply, row.firstElementChild)));
    if (turn === AssistantChats.active.turns.at(-1)) row.append(button(icon(ICONS.retry), 'Ask again', 'asst-iconbtn', () => retry(turn)));
    return row;
  }

  function changeCard(turn) {
    const { change } = turn;
    const hunks = change.hunks || [];
    const count = state => hunks.filter(hunk => hunk.state === state).length;
    const waiting = count('pending');
    const name = element('span', 'asst-change-file', change.name);
    const jump = button('', waiting ? 'Show the change in the editor' : 'Open the file', 'asst-change-open', () => showChange(change));
    jump.append('Edited ', name, element('span', 'asst-add', `+${change.add}`), element('span', 'asst-del', `\u2212${change.del}`));
    const line = element('div', 'asst-change-line', jump);
    if (change.before != null) line.append(button(icon(ICONS.diff), 'Compare both versions', 'asst-iconbtn', () => compare(change)));
    const card = element('div', `asst-change${waiting ? ' is-waiting' : ''}`, line);
    if (waiting) {
      card.append(element('div', 'asst-change-foot', element('span', '', `${waiting} to review`), element('span', 'asst-space'),
        button(waiting === 1 ? 'Undo' : 'Undo all', 'Leave your code as it is', 'ide-btn ide-btn-quiet', () => decide(change, 'undone')),
        button(waiting === 1 ? 'Keep' : 'Keep all', 'Put the changes in your file', 'ide-btn ide-btn-primary', () => decide(change, 'kept'))));
    } else {
      const parts = [['kept', 'kept'], ['undone', 'undone'], ['dropped', 'out of date']].filter(([state]) => count(state))
        .map(([state, word]) => ({ one: count(state) === hunks.length, state, text: `${count(state)} ${word}` }));
      const all = parts.length === 1 ? { kept: 'Kept', undone: 'Undone', dropped: 'Out of date: the code has changed since' }[parts[0].state] : parts.map(part => part.text).join(', ');
      if (all) card.append(element('div', 'asst-change-foot', element('span', '', all)));
    }
    return card;
  }

  function uncover() {
    if (coversEditor()) setOpen(false);
  }

  /** While the editor shows someone's shared workspace, the own files cannot be reviewed in it. */
  function followingSomeone() {
    const following = document.body.classList.contains('meeting-editor-following') && Boolean(editor.getOption('readOnly'));
    if (following) notify('Return to your workspace to review this change.');
    return following;
  }

  function showChange(change) {
    if (followingSomeone()) return;
    if ((change.hunks || []).some(hunk => hunk.state === 'pending') && AssistantReview.resume(change)) {
      uncover();
      if (AssistantReview.inNotebook()) AssistantDiffView.open(change);
      else { AssistantDiffView.close(); AssistantReview.goTo(change.hunks.find(hunk => hunk.state === 'pending')); }
    } else if (AssistantReview.textOf(change.path) !== null) {
      if (AssistantReview.activePath() !== change.path) openFileInTab(change.path);
      uncover();
    } else notify(`${change.name} is not in the workspace any more.`);
  }

  function compare(change) {
    if (AssistantDiffView.shows(change)) { AssistantDiffView.close(); return; }
    if ((change.hunks || []).some(hunk => hunk.state === 'pending')) AssistantReview.resume(change);
    uncover();
    AssistantDiffView.open(change);
  }

  function decide(change, state) {
    if (followingSomeone()) return;
    if (!AssistantReview.resume(change)) { notify(`${change.name} is not in the workspace any more.`); return; }
    AssistantReview.decideAll(change, state);
  }

  /** The line that shows what is happening right now, with the time since the question was sent. */
  function workingLine(turn) {
    const line = step(running?.label || 'Sending', '', 'working');
    line.append(element('span', 'asst-elapsed', elapsed()));
    line.dataset.turn = 'working';
    return line;
  }

  const elapsed = () => (running ? `${Math.floor((Date.now() - running.started) / 1000)}s` : '');

  function errorLine(turn) {
    const { error } = turn;
    const text = element('span', 'asst-error-text', error.message);
    const line = element('div', 'asst-error', text);
    if (!error.retry) return line;
    const again = button('Retry', 'Ask again', 'asst-link', () => retry(turn));
    const tick = () => {
      const left = Math.ceil((error.until - Date.now()) / 1000);
      again.disabled = left > 0;
      again.textContent = left > 0 ? `Retry in ${left}s` : 'Retry';
      if (left > 0) setTimeout(() => again.isConnected && tick(), 500);
    };
    line.append(again);
    tick();
    return line;
  }

  function follow() {
    const log = byId('asst-log');
    if (log && pinned) log.scrollTop = log.scrollHeight;
  }

  /** A short notice under the composer; `quiet` ones are for screen readers only. */
  function notify(text, quiet = false) {
    const status = byId('asst-status');
    if (!status) return;
    status.textContent = text;
    status.classList.toggle('is-quiet', quiet);
    clearTimeout(notify.timer);
    notify.timer = setTimeout(() => { status.textContent = ''; }, 4000);
  }

  async function copy(text, target) {
    try {
      await navigator.clipboard.writeText(text);
      if (target.classList.contains('asst-link')) { target.textContent = 'Copied'; setTimeout(() => { target.textContent = 'Copy'; }, 1500); }
      else notify('Copied.');
    } catch (_) { notify('Copying is blocked in this browser.'); }
  }

  // Asking ---------------------------------------------------------------------------------------
  function parseCommand(text) {
    const match = /^\/([a-z]+)(?:\s+([\s\S]*))?$/i.exec(text);
    const command = match && COMMANDS.find(item => item.name === match[1].toLowerCase());
    return command ? { command, rest: (match[2] || '').trim() } : null;
  }

  function send(value) {
    const input = byId('asst-input');
    const text = (value ?? input?.value ?? '').trim();
    if (running || !text || examVisible()) return;
    const ctx = context();
    const parsed = parseCommand(text);
    const wanted = parsed ? parsed.command.mode : mode;
    const turnMode = wanted === 'edit' && canEdit(ctx) ? 'edit' : 'ask';
    const useFile = Boolean(ctx) && (turnMode === 'edit' || Boolean(parsed) || !contextOff);
    const lines = useFile && ctx.lines && !selectionOff ? ctx.lines : null;
    const turn = {
      text, mode: turnMode, steps: [], reply: '', status: 'working',
      sent: parsed ? `${parsed.command.prompt}${parsed.rest ? ` ${parsed.rest}` : ''}` : text,
      file: useFile ? ctx.name : '', path: useFile ? ctx.path : '',
      lines: lines ? `${lines.startLine}${lines.endLine > lines.startLine ? `\u2013${lines.endLine}` : ''}` : '',
    };
    const chat = AssistantChats.active;
    if (!chat.title) chat.title = text.replace(/\s+/g, ' ').slice(0, 60);
    chat.turns.push(turn);
    if (input && value === undefined) { input.value = ''; grow(); }
    pinned = true;
    renderHead();
    run(turn, useFile ? { ...ctx, lines, code: editor.getValue(), cmMode: editor.getOption('mode') } : null);
  }

  /** Ask the last question again, about the file as it is now. */
  function retry(turn) {
    if (running) return;
    const chat = AssistantChats.active;
    if (turn.path && AssistantReview.activePath() !== turn.path) {
      if (AssistantReview.textOf(turn.path) === null) { notify(`${turn.file} is not in the workspace any more.`); return; }
      openFileInTab(turn.path);
    }
    chat.turns = chat.turns.filter(item => item !== turn);
    views.delete(turn);
    if (turn.change) {
      if (AssistantDiffView.shows(turn.change)) AssistantDiffView.close();
      AssistantReview.withdraw(turn.change);
    }
    const previous = mode;
    mode = turn.mode;
    send(turn.text);
    mode = previous;
    renderContext();
  }

  async function run(turn, file) {
    const controller = new AbortController();
    const chat = AssistantChats.active;
    running = { turn, controller, started: Date.now(), label: 'Sending', timer: 0, frame: 0 };
    const mine = running;
    mine.timer = setInterval(() => {
      const clock = views.get(turn)?.querySelector('.asst-elapsed');
      if (clock) clock.textContent = elapsed();
    }, 1000);
    AssistantChats.save();                // so the question is not lost when the answer never comes
    renderComposer();
    renderTranscript();
    let text = '';
    const draw = () => {
      if (mine.frame) return;
      mine.frame = requestAnimationFrame(() => { mine.frame = 0; if (turn.status === 'working') { turn.reply = text.trim(); renderTurn(turn); follow(); } });
    };
    try {
      const answer = await AssistantClient.ask({
        message: turn.sent, mode: turn.mode, history: AssistantChats.history(turn),
        code: file ? file.code : null, language: file ? file.language : 'text', filename: file ? file.name : '',
        selection: file && file.lines ? file.lines : null,
      }, {
        signal: controller.signal,
        onStep(event) {
          if (event.stage === 'read') turn.steps = [{ label: event.label, detail: event.detail }];
          else if (event.stage === 'reply') text += event.detail;
          else if (event.stage === 'restart') text = '';
          if (event.stage !== 'read') mine.label = event.label;
          draw();
        },
      });
      cancelAnimationFrame(mine.frame);
      turn.reply = answer.reply;
      turn.truncated = answer.truncated;
      turn.rejected = answer.rejected;
      turn.status = 'done';
      if (answer.applied && file) propose(turn, file, answer.code);
      else if (turn.mode === 'edit' && !answer.rejected.length && !answer.truncated) turn.steps.push({ label: `No changes to ${file.name}`, detail: '' });
      notify('CodeLeaf AI answered.', true);
    } catch (error) {
      turn.reply = text.trim();
      if (error.name === 'AbortError') turn.status = 'stopped';
      else {
        turn.status = 'failed';
        turn.error = { message: turn.reply ? 'The answer stopped early.' : error.message, retry: error.retry !== false, until: Date.now() + (error.retryAfter || 0) * 1000 };
      }
    } finally {
      clearInterval(mine.timer);
      cancelAnimationFrame(mine.frame);
      if (running === mine) running = null;
      AssistantChats.save();
      if (chat === AssistantChats.active) { renderTurn(turn); follow(); }
      renderComposer();
    }
  }

  function propose(turn, file, answer) {
    const code = !file.code && answer && !answer.endsWith('\n') ? `${answer}\n` : answer;
    const hunks = AssistantDiff.lines(file.code, code).map(hunk => ({ ...hunk, state: 'pending' }));
    if (!hunks.length) { turn.steps.push({ label: `No changes to ${file.name}`, detail: '' }); return; }
    turn.change = {
      path: turn.path, name: turn.file, language: file.language, mode: file.cmMode,
      before: file.code, after: code, hunks, ...AssistantDiff.count(hunks),
    };
    AssistantReview.start(turn.change);
    if (!AssistantReview.isShown(turn.change) || coversEditor()) return;    // another tab is open, or the panel hides the editor
    if (AssistantReview.inNotebook()) AssistantDiffView.open(turn.change);
    else AssistantReview.goTo(hunks[0]);
    focusInput();
  }

  function stop() {
    if (running) running.controller.abort();
  }

  // Composer ---------------------------------------------------------------------------------------
  function focusInput() {
    const input = byId('asst-input');
    if (input && isOpen()) input.focus({ preventScroll: true });
  }

  function grow() {
    const input = byId('asst-input');
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 200)}px`;
    renderComposer();
  }

  function renderComposer() {
    const action = byId('asst-send');
    if (!action) return;
    const busy = Boolean(running);
    if (action.dataset.busy !== String(busy)) {
      action.dataset.busy = String(busy);
      action.replaceChildren(icon(busy ? ICONS.stop : ICONS.send));
      action.title = busy ? 'Stop (Esc)' : 'Send (Enter)';
      action.setAttribute('aria-label', busy ? 'Stop' : 'Send');
    }
    action.disabled = !busy && !byId('asst-input').value.trim();
  }

  function commandMatches() {
    const match = /^\/([a-z]*)$/i.exec(byId('asst-input').value);
    return match ? COMMANDS.filter(command => command.name.startsWith(match[1].toLowerCase())) : [];
  }

  function renderCommands() {
    const menu = byId('asst-commands');
    const matches = commandMatches();
    const input = byId('asst-input');
    menu.hidden = !matches.length;
    input.setAttribute('aria-expanded', String(!menu.hidden));
    if (menu.hidden) { input.removeAttribute('aria-activedescendant'); return; }
    menuIndex = Math.min(menuIndex, matches.length - 1);
    menu.replaceChildren(...matches.map((command, index) => {
      const row = element('div', 'asst-command', element('span', 'asst-command-name', `/${command.name}`), element('span', 'asst-menu-note', command.hint));
      row.id = `asst-command-${command.name}`;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(index === menuIndex));
      row.addEventListener('mousedown', event => { event.preventDefault(); pickCommand(command); });
      return row;
    }));
    input.setAttribute('aria-activedescendant', `asst-command-${matches[menuIndex].name}`);
  }

  function pickCommand(command) {
    const input = byId('asst-input');
    input.value = `/${command.name} `;
    closeMenus();
    grow();
    input.focus();
  }

  function onInputKey(event) {
    const menu = byId('asst-commands');
    const matches = menu.hidden ? [] : commandMatches();
    if (matches.length) {
      const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];
      if (move) { event.preventDefault(); menuIndex = (menuIndex + move + matches.length) % matches.length; renderCommands(); return; }
      if (event.key === 'Tab') { event.preventDefault(); pickCommand(matches[menuIndex]); return; }
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeMenus(); return; }
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        byId('asst-input').value = `/${matches[menuIndex].name}`;
        closeMenus();
        send();
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); send(); }
  }

  // Launcher ---------------------------------------------------------------------------------------
  function placeLauncher(left, top) {
    const node = launcher();
    node.style.left = `${Math.min(window.innerWidth - node.offsetWidth - 6, Math.max(6, left))}px`;
    node.style.top = `${Math.min(window.innerHeight - node.offsetHeight - 6, Math.max(6, top))}px`;
    node.style.right = 'auto';
    node.style.bottom = 'auto';
  }

  function initLauncher() {
    const node = launcher();
    if (!node) return;
    const restore = () => {
      try {
        const saved = JSON.parse(localStorage.getItem(LAUNCHER_KEY) || 'null');
        if (saved && Number.isFinite(saved.left) && Number.isFinite(saved.top)) placeLauncher(saved.left, saved.top);
      } catch (_) { /* unavailable */ }
    };
    let drag = null;
    let moved = false;
    restore();
    window.addEventListener('resize', restore);
    node.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      const box = node.getBoundingClientRect();
      drag = { id: event.pointerId, x: event.clientX - box.left, y: event.clientY - box.top, startX: event.clientX, startY: event.clientY };
      moved = false;
      node.setPointerCapture?.(event.pointerId);
    });
    node.addEventListener('pointermove', event => {
      if (!drag || event.pointerId !== drag.id) return;
      if (Math.abs(event.clientX - drag.startX) + Math.abs(event.clientY - drag.startY) > 4) moved = true;
      if (moved) placeLauncher(event.clientX - drag.x, event.clientY - drag.y);
    });
    node.addEventListener('pointerup', () => {
      if (drag && moved) try { localStorage.setItem(LAUNCHER_KEY, JSON.stringify({ left: node.offsetLeft, top: node.offsetTop })); } catch (_) { /* unavailable */ }
      drag = null;
    });
    node.addEventListener('click', event => {
      if (moved) { event.preventDefault(); event.stopPropagation(); moved = false; }
    }, true);
  }

  // Start -------------------------------------------------------------------------------------------
  function init() {
    if (!panel()) return;
    try { if (localStorage.getItem(MODE_KEY) === 'ask') mode = 'ask'; } catch (_) { /* unavailable */ }
    AssistantChats.load();
    AssistantReview.init();
    AssistantReview.onUpdate(set => {
      const turn = AssistantChats.active.turns.find(item => item.change === set);
      if (turn) renderTurn(turn);
      AssistantChats.save();
      if (AssistantDiffView.shows(set) && AssistantReview.inNotebook() && !set.hunks.some(hunk => hunk.state === 'pending')) AssistantDiffView.close();
    });
    window.addEventListener('codeleaf:auth-changed', () => {
      if (AssistantChats.isCurrent) return;           // the same person: a saved profile, for one
      stop();
      AssistantChats.load();
      showChat();
    });

    const input = byId('asst-input');
    input.addEventListener('input', () => { menuIndex = 0; grow(); renderCommands(); });
    input.addEventListener('keydown', onInputKey);
    input.addEventListener('blur', () => { byId('asst-commands').hidden = true; });
    byId('asst-send').addEventListener('click', () => (running ? stop() : send()));
    byId('asst-new').addEventListener('click', newChat);
    byId('asst-history-button').addEventListener('click', toggleHistory);
    byId('asst-close').addEventListener('click', () => setOpen(false));
    byId('asst-mode-ask').addEventListener('click', () => setMode('ask'));
    byId('asst-mode-edit').addEventListener('click', () => setMode('edit'));
    byId('asst-slash').addEventListener('mousedown', event => event.preventDefault());
    byId('asst-slash').addEventListener('click', () => { input.value = '/'; menuIndex = 0; grow(); focusInput(); renderCommands(); });
    const log = byId('asst-log');
    log.addEventListener('scroll', () => { pinned = log.scrollHeight - log.scrollTop - log.clientHeight < 40; }, { passive: true });
    if (window.ResizeObserver) new ResizeObserver(follow).observe(log);    // the console or the composer took some of its height
    log.addEventListener('click', event => {
      const target = event.target.closest('[data-asst-copy]');
      if (target) copy(target.closest('.asst-codeblock').querySelector('pre').textContent, target);
    });
    panel().addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      if (!byId('asst-history').hidden) { closeMenus(); byId('asst-history-button').focus(); } else if (running) stop(); else return;
      event.preventDefault();
      event.stopPropagation();
    });
    document.addEventListener('pointerdown', event => {
      if (!byId('asst-history').hidden && !event.target.closest('#asst-history, #asst-history-button')) closeMenus();
    });
    document.addEventListener('keydown', event => {
      if (event.ctrlKey && event.altKey && event.code === 'KeyI' && (isOpen() || !launcher()?.hidden)) { event.preventDefault(); setOpen(!isOpen()); }
    });
    resizer()?.addEventListener('pointerdown', startResize);
    resizer()?.addEventListener('keydown', resizeByKey);
    window.addEventListener('resize', () => { if (isOpen()) restoreWidth(); });
    if (typeof editor !== 'undefined' && editor) {
      let timer = 0;
      const later = () => { if (!isOpen()) return; clearTimeout(timer); timer = setTimeout(renderContext, 120); };
      editor.on('cursorActivity', later);
      editor.on('optionChange', later);
    }
    initLauncher();
    renderComposer();
    syncLauncherVisibility();
    const observer = new MutationObserver(syncLauncherVisibility);
    [byId('intro-panel'), byId('auth-overlay'), ...document.querySelectorAll('.exam-overlay')].forEach(node => {
      if (node) observer.observe(node, { attributes: true, attributeFilter: ['class', 'hidden', 'style'] });
    });
  }

  window.addEventListener('DOMContentLoaded', init);

  return { toggle: () => setOpen(!isOpen()), open: () => setOpen(true), close: () => setOpen(false), ask: send, syncContext, fileRenamed, syncLauncherVisibility };
})();

// Other modules reach the assistant through window (tab switches, sign-in, exam screens).
window.WorkspaceAIAssistant = WorkspaceAIAssistant;

;
