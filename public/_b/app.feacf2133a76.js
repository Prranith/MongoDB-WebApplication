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
  activeFolder: null, // selected folder; activeFile remains the single selected item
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

// Rate limits: the server answers 429 {code:'RATE_LIMITED', retryAfter}. A
// small banner at the top of the page says why, counts down, and the Run /
// Submit buttons stay dimmed until a token is back (like LeetCode's
// "You have attempted to run code too soon").
const RateLimitNotice = (() => {
  let timer = null, until = 0, node = null;
  function ensure() {
    if (node) return node;
    node = document.createElement('div');
    node.className = 'rl-notice';
    node.setAttribute('role', 'alert');
    node.innerHTML = '<span class="rl-icon" aria-hidden="true">!</span><div class="rl-text"><b class="rl-title">Slow down</b><span class="rl-msg"></span></div><span class="rl-count"></span><button class="rl-close" aria-label="Dismiss">\u00d7</button><i class="rl-bar"></i>';
    node.querySelector('.rl-close').addEventListener('click', () => hide(true));
    document.body.appendChild(node);
    return node;
  }
  function hide(keepCooldown) {
    if (node) node.classList.remove('show');
    if (!keepCooldown) { document.body.classList.remove('rl-cooldown'); clearInterval(timer); timer = null; }
  }
  function show(data) {
    const seconds = Math.max(1, Number(data && data.retryAfter) || 1);
    const what = /submit/i.test((data && data.error) || '') ? 'submitting' : /quer/i.test((data && data.error) || '') ? 'running queries' : 'running code';
    until = Date.now() + seconds * 1000;
    const n = ensure();
    n.querySelector('.rl-msg').textContent = `You're ${what} too fast — try again in`;
    const bar = n.querySelector('.rl-bar');
    bar.style.transition = 'none'; bar.style.transform = 'scaleX(1)';
    requestAnimationFrame(() => { bar.style.transition = `transform ${seconds}s linear`; bar.style.transform = 'scaleX(0)'; });
    n.classList.add('show');
    document.body.classList.add('rl-cooldown');
    clearInterval(timer);
    const tick = () => {
      const left = Math.ceil((until - Date.now()) / 1000);
      if (left <= 0) { hide(false); return; }
      n.querySelector('.rl-count').textContent = `${left}s`;
    };
    tick();
    timer = setInterval(tick, 250);
  }
  const check = (data) => { if (data && data.code === 'RATE_LIMITED') show(data); return data; };
  return { show, hide, check };
})();
window.RateLimitNotice = RateLimitNotice;

// Every program run, query and graded submission is a job in the server's
// execution queue. When all slots are busy the server answers
// {status:'queued', jobId, position}; this follows the job (each check also
// lets the server run waiting jobs) until it has a result.
const JOB_DELAYS = [700, 1000, 1500, 2200, 3200, 4500, 6000, 8000];
async function followJob(data, options = {}) {
  let res = data;
  const started = Date.now();
  const limit = options.timeoutMs || 15 * 60 * 1000;
  for (let attempt = 0; res && res.status === 'queued' && res.jobId && Date.now() - started < limit; attempt++) {
    if (options.onProgress) {
      const ahead = Number(res.position) || 0;
      const running = res.job === 'running';
      options.onProgress({
        type: 'progress', stage: 'queue', percent: running ? 50 : 8,
        label: running ? 'Running on the server' : (ahead > 0 ? `Queued: ${ahead} job${ahead === 1 ? '' : 's'} ahead of yours` : 'Queued: yours is next'),
      });
    }
    await new Promise((resolve, reject) => {
      const t = setTimeout(resolve, JOB_DELAYS[Math.min(attempt, JOB_DELAYS.length - 1)]);
      if (options.signal) options.signal.addEventListener('abort', () => { clearTimeout(t); reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
    });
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

let heartbeatTimer = null;
function startHeartbeatPolling() {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = setInterval(sendHeartbeat, 30000);

  if (!window.hasHeartbeatListener) {
    window.hasHeartbeatListener = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        sendHeartbeat();
      }
    });
  }
}

async function sendHeartbeat() {
  if (document.visibilityState !== 'visible') {
    return;
  }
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
/* js/ui/exec_progress.js */
// Live execution progress for every coding console (workspace and exam).
//
// The server streams real progress events (NDJSON) while it prepares the
// runtime, compiles, runs each test case and, when needed, falls back to an
// external provider. `ExecProgress.stream` reads that stream and
// `ExecProgress.create` renders it as a thin IDE-style progress bar with a
// percentage, the current phase and an elapsed-time counter.
const ExecProgress = (() => {
  const STAGE_NAMES = {
    queued: 'QUEUED', connect: 'CONNECT', validate: 'VALIDATE', prepare: 'PREPARE',
    compile: 'COMPILE', link: 'LINK', load: 'LOAD', run: 'RUN', remote: 'REMOTE',
    fallback: 'FALLBACK', grade: 'GRADE', done: 'DONE', error: 'ERROR', stopped: 'STOPPED'
  };

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function formatElapsed(ms) {
    return ms < 10000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms / 1000)}s`;
  }

  // Render a progress bar into `host` (replacing its contents) and return a
  // controller. The bar only ever shows percentages reported by the server;
  // between events it eases toward the last reported value and the elapsed
  // timer keeps ticking so long phases (a cold compile) visibly stay alive.
  function create(host, options = {}) {
    if (!host) return null;
    const started = performance.now();
    host.innerHTML = `
      <div class="exec-progress is-running${options.compact ? ' is-compact' : ''}" role="progressbar"
           aria-label="Execution progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
        <span class="exec-progress-stage">CONNECT</span>
        <span class="exec-progress-label">Connecting to the execution service…</span>
        <span class="exec-progress-track"><span class="exec-progress-fill"></span></span>
        <span class="exec-progress-pct">0%</span>
        <span class="exec-progress-time">0.0s</span>
      </div>`;
    const root = host.querySelector('.exec-progress');
    const stageEl = root.querySelector('.exec-progress-stage');
    const labelEl = root.querySelector('.exec-progress-label');
    const fillEl = root.querySelector('.exec-progress-fill');
    const pctEl = root.querySelector('.exec-progress-pct');
    const timeEl = root.querySelector('.exec-progress-time');
    let target = 0;
    let shown = 0;
    let finished = false;
    let frame = null;

    const paint = () => {
      frame = null;
      const gap = target - shown;
      shown = Math.abs(gap) < 0.2 ? target : shown + gap * 0.25;
      fillEl.style.width = `${shown.toFixed(2)}%`;
      const rounded = Math.floor(shown);
      pctEl.textContent = `${rounded}%`;
      root.setAttribute('aria-valuenow', String(rounded));
      if (shown !== target) frame = requestAnimationFrame(paint);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(paint); };
    const clock = setInterval(() => {
      if (!root.isConnected) { clearInterval(clock); return; }
      timeEl.textContent = formatElapsed(performance.now() - started);
    }, 100);

    function setStage(stage) {
      const key = String(stage || '').toLowerCase();
      stageEl.textContent = STAGE_NAMES[key] || (key ? key.toUpperCase() : 'RUN');
      root.classList.toggle('is-fallback', key === 'fallback' || key === 'remote');
    }

    function update(event = {}) {
      if (finished || !root.isConnected) return;
      const percent = Math.max(0, Math.min(99, Number(event.percent) || 0));
      if (percent > target) target = percent;
      if (event.stage) setStage(event.stage);
      const scope = event.scope ? `${event.scope} · ` : '';
      const label = `${scope}${event.label || ''}`;
      if (label.trim()) labelEl.textContent = label;
      root.title = event.detail ? `${label}\n${event.detail}` : label;
      schedule();
    }

    function finish(state = 'done', label = '') {
      if (finished) return;
      finished = true;
      clearInterval(clock);
      timeEl.textContent = formatElapsed(performance.now() - started);
      root.classList.remove('is-running', 'is-fallback');
      root.classList.add(state === 'done' ? 'is-done' : state === 'stopped' ? 'is-stopped' : 'is-error');
      setStage(state);
      if (label) labelEl.textContent = label;
      if (state === 'done') target = 100;
      schedule();
    }

    return {
      update,
      finish,
      get percent() { return target; },
      get elapsedMs() { return performance.now() - started; }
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
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson, application/json' },
      body: JSON.stringify(body || {}),
      signal: options.signal
    });
    const type = response.headers.get('Content-Type') || '';
    const requestId = response.headers.get('X-Correlation-ID');
    const failure = detail => new Error(`${detail}${requestId ? ` Request ID: ${requestId}.` : ''}`);

    if (!type.includes('ndjson') || !response.body || !response.body.getReader) {
      const text = await response.text();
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
    const scope = event.scope ? `${event.scope} · ` : '';
    return `[${pct}%] ${scope}${event.label || ''}${event.detail ? ` — ${event.detail}` : ''}`;
  }

  return { create, stream, logLine, escapeHtml };
})();

;
/* js/features/auth.js */
/* CodeLeaf application authentication UI. */
const Auth = (() => {
  const state = { user: null, required: false, action: null, mode: 'signin', ready: false, pendingActions: [] };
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
    ['auth', 'profile'].forEach(installCollegeField);
    ['auth', 'profile'].forEach(prefix => {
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

  async function loadCollegeDirectory() {
    try {
      const response = await fetch('/api/auth/colleges', { credentials: 'same-origin', cache: 'no-store' });
      const data = await response.json();
      collegeDirectory = Array.isArray(data.colleges) ? data.colleges : [];
      refreshCollegeFields();
      setMode(state.mode);
      if (state.user) setCollegeValue('profile', state.user.college || '');
    } catch (_) { /* The text input remains available if the directory is unavailable. */ }
  }

  function overlay() { return $('auth-overlay'); }
  function setMessage(message, error = false) {
    const target = $('auth-message');
    if (target) { target.textContent = message || ''; target.classList.toggle('error', error); }
  }

  function setMode(mode) {
    const collegeField = $('auth-college-field');
    const collegeInput = $('auth-college');
    const collegeSelect = $('auth-college-select');
    const collegeOther = $('auth-college-other');
    const syncCollege = visible => {
      if (collegeField) collegeField.hidden = !visible;
      if (collegeInput) { collegeInput.required = !collegeSelect && visible; collegeInput.disabled = !visible; if (!visible) collegeInput.value = ''; }
      if (collegeSelect) { collegeSelect.required = visible; collegeSelect.disabled = !visible; if (!visible) collegeSelect.value = ''; }
      if (collegeOther) { collegeOther.disabled = !visible; if (!visible) { collegeOther.value = ''; collegeOther.hidden = true; } }
    };
    syncCollege(mode === 'signup');
    if (mode === 'forgot') {
      state.mode = 'forgot'; $('auth-title').textContent = 'Reset your CodeLeaf password'; $('auth-subtitle').textContent = 'We will email you a secure password reset link.'; $('auth-email-heading').textContent = 'Enter the email address on your account'; $('auth-name-field').hidden = true; $('auth-otp-field').hidden = true; $('auth-password').closest('.auth-field').hidden = true; $('auth-reset-fields').hidden = true; $('auth-submit').textContent = 'Send reset link'; $('auth-submit').onclick = sendResetLink; $('auth-mode-toggle').textContent = 'Back to sign in'; $('auth-mode-toggle').onclick = () => setMode('signin'); $('auth-forgot').hidden = true; return;
    }
    if (mode === 'reset') {
      state.mode = 'reset'; $('auth-title').textContent = 'Choose a new password'; $('auth-subtitle').textContent = 'Use a strong password you do not reuse elsewhere.'; $('auth-email-heading').textContent = 'Your reset link is valid for 30 minutes'; $('auth-name-field').hidden = true; $('auth-otp-field').hidden = true; $('auth-password').closest('.auth-field').hidden = true; $('auth-reset-fields').hidden = false; $('auth-submit').textContent = 'Update password'; $('auth-submit').onclick = resetPassword; $('auth-mode-toggle').textContent = 'Back to sign in'; $('auth-mode-toggle').onclick = () => { history.replaceState({}, '', location.pathname); setMode('signin'); }; $('auth-forgot').hidden = true; return;
    }
    if (mode === 'verify') {
      state.mode = 'verify';
      $('auth-title').textContent = 'Verify your email';
      $('auth-subtitle').textContent = 'One last step to secure your CodeLeaf account.';
      $('auth-email-heading').textContent = 'Enter the 6-digit code we sent to your email';
      $('auth-name-field').hidden = true;
      $('auth-otp-field').hidden = false;
      const password = $('auth-password');
      password.closest('.auth-field').hidden = true;
      password.required = false;
      $('auth-submit').textContent = 'Verify email';
      $('auth-submit').onclick = verifyEmail;
      $('auth-mode-toggle').textContent = 'Resend code';
      $('auth-mode-toggle').onclick = resendVerification;
      return;
    }
    state.mode = mode === 'signup' ? 'signup' : 'signin';
    const signup = state.mode === 'signup';
    syncCollege(signup);
    const title = $('auth-title');
    const nameField = $('auth-name-field');
    const nameInput = $('auth-name');
    const otpField = $('auth-otp-field');
    const passwordField = $('auth-password')?.closest('.auth-field');
    const submit = $('auth-submit');
    const toggle = $('auth-mode-toggle');
    if (title) title.textContent = signup ? 'Create your CodeLeaf account' : 'Sign in to CodeLeaf';
    const subtitle = $('auth-subtitle');
    const emailHeading = $('auth-email-heading');
    if (subtitle) subtitle.textContent = signup ? 'One secure account for your workspace, exams, and meetings.' : 'Welcome back. Sign in to continue securely.';
    if (emailHeading) emailHeading.textContent = signup ? 'Create your secure CodeLeaf account' : 'Sign in with your CodeLeaf email';
    if (nameField) nameField.hidden = !signup;
    if (otpField) otpField.hidden = true;
    if (passwordField) passwordField.hidden = false;
    if ($('auth-password')) $('auth-password').required = true;
    if (nameInput) {
      nameInput.required = signup;
      nameInput.disabled = !signup;
      if (!signup) nameInput.value = '';
    }
    if (submit) {
      submit.textContent = signup ? 'Create account' : 'Sign in';
      submit.onclick = signup ? register : login;
    }
    if (toggle) {
      toggle.textContent = signup ? 'Use sign in' : 'Create account';
      toggle.onclick = () => setMode(signup ? 'signin' : 'signup');
    }
    if ($('auth-forgot')) $('auth-forgot').hidden = signup;
    if ($('auth-reset-fields')) $('auth-reset-fields').hidden = true;
  }

  function open(action, mode = 'signin') {
    state.action = action || null;
    setMode(mode);
    const node = overlay();
    if (node) { node.hidden = false; document.body.classList.add('auth-open'); }
    window.WorkspaceAIAssistant?.syncLauncherVisibility?.();
    setMessage('');
    $('auth-email')?.focus();
  }

  function flushPendingActions() {
    const actions = state.pendingActions.splice(0);
    if (!actions.length) return;
    if (state.user) {
      close();
      actions.forEach(action => { try { action(); } catch (_) {} });
    } else {
      // Keep the most recent protected intent; the auth overlay can only
      // complete one navigation action at a time.
      open(actions[actions.length - 1]);
    }
  }

  function close() {
    const node = overlay();
    if (node) { node.hidden = true; document.body.classList.remove('auth-open'); }
    window.WorkspaceAIAssistant?.syncLauncherVisibility?.();
  }

  async function sendResetLink() {
    const email = $('auth-email')?.value.trim();
    if (!email) { setMessage('Enter your email address.', true); return; }
    try { setMessage('Sending reset link…'); const data = await request('/api/auth/forgot-password', { email }); setMessage(data.message || 'If an account exists for that email, a reset link has been sent.'); }
    catch (error) { setMessage(error.message, true); }
  }

  async function resetPassword() {
    const password = $('auth-reset-password')?.value || ''; const confirm = $('auth-reset-confirm')?.value || ''; const token = new URLSearchParams(location.search).get('reset');
    if (!token) { setMessage('This reset link is missing or invalid.', true); return; }
    if (password.length < 10) { setMessage('Password must contain at least 10 characters.', true); return; }
    if (password !== confirm) { setMessage('Passwords do not match.', true); return; }
    try { await request('/api/auth/reset-password', { token, newPassword: password }); history.replaceState({}, '', location.pathname); setMode('signin'); $('auth-email').value = ''; setMessage('Password updated. You can now sign in.'); }
    catch (error) { setMessage(error.message, true); }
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
    const response = await fetch(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin', body: JSON.stringify(payload)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Authentication request failed.');
    return data;
  }

  function completed(data, { newAccount = false } = {}) {
    state.user = data.user || null;
    renderAccount();
    window.dispatchEvent(new CustomEvent('codeleaf:auth-changed', { detail: state.user }));
    close();
    setMessage('');
    if (state.action) { const action = state.action; state.action = null; action(); }
    if (newAccount) {
      window.dispatchEvent(new CustomEvent('codeleaf:account-created', { detail: state.user }));
    }
  }

  async function login() {
    if (!validate('signin')) return;
    try {
      setMessage('Signing you in…');
      completed(await request('/api/auth/login', { email: $('auth-email')?.value, password: $('auth-password')?.value }));
    } catch (error) { setMessage(error.message, true); }
  }

  async function register() {
    if (!validate('signup')) return;
    try {
      setMessage('Creating your secure account…');
      const data = await request('/api/auth/register', { name: $('auth-name')?.value, college: getCollegeValue('auth'), email: $('auth-email')?.value, password: $('auth-password')?.value });
      if (data.verificationRequired) {
        setMode('verify');
        setMessage('We sent a verification code to your email.');
        $('auth-otp')?.focus();
        return;
      }
      completed(data, { newAccount: true });
    } catch (error) { setMessage(error.message, true); }
  }

  async function verifyEmail() {
    const email = $('auth-email')?.value.trim();
    const code = $('auth-otp')?.value.trim();
    if (!email || !/^\d{6}$/.test(code || '')) { setMessage('Enter the 6-digit verification code.', true); return; }
    try { completed(await request('/api/auth/verify-email', { email, code }), { newAccount: true }); }
    catch (error) { setMessage(error.message, true); }
  }

  async function resendVerification() {
    try { await request('/api/auth/resend-verification', { email: $('auth-email')?.value }); setMessage('A new verification code was sent.'); }
    catch (error) { setMessage(error.message, true); }
  }

  function validate(mode) {
    const email = $('auth-email')?.value.trim();
    const password = $('auth-password')?.value || '';
    const name = $('auth-name')?.value.trim();
    const college = getCollegeValue('auth');
    if (!email || !password || (mode === 'signup' && (!name || !college))) {
      setMessage(mode === 'signup' ? 'Enter your name, college, email, and password.' : 'Enter your email and password.', true);
      return false;
    }
    if (mode === 'signup' && password.length < 10) {
      setMessage('Password must contain at least 10 characters.', true);
      return false;
    }
    return true;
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
      state.pendingActions.push(() => { if (state.user) openProfile(); else open(); });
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
      loadCollegeDirectory();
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
    init, open, close, login, register, signOut, accountAction, openProfile, closeProfile, saveProfile, addProfileLink, chooseAvatar, chooseCover, setEditMode, searchProfiles, clearProfileSearch, setMode, forgotPassword: () => setMode('forgot'),
    require(action) {
      if (state.user) return action();
      if (!state.ready) { state.pendingActions.push(action); return; }
      open(action);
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

  // Ask the server to reserve a free ID while streaming its search, so the
  // create form can show "Creating room…" until the ID is locked in.
  // Resolves to { roomId, display, token } or null (e.g. not signed in).
  async function reserve(url, onStep) {
    try {
      const { data } = await ExecProgress.stream(url, {}, {
        onProgress: event => { if (onStep) onStep(event); }
      });
      if (data && data.status === 'ok' && data.roomId) {
        return { roomId: normalize(data.roomId), display: data.display || format(data.roomId), token: data.token || '' };
      }
    } catch (_) { /* the server still assigns an ID at creation */ }
    return null;
  }

  return { normalize, format, isValid, formatInput, inviteUrl, reserve };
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
    localStorage.setItem(accountStorageKey('mongosandbox_files'), JSON.stringify(S.files));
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
  S.activeFolder = path;
  S.activeFile = null;
  folder.expanded = folder.expanded === false;
  persistBrowserWorkspace();
  renderFileTree();
}

function selectWorkspaceRoot(event) {
  // VS Code-style explorer behavior: clicking unused list space selects the
  // workspace root, while clicks on an item continue to use that item's
  // normal handler.
  if (event && event.target && event.target.closest('.file-item, button, input')) return;
  S.activeFolder = null;
  S.activeFile = null;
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
    const isActive = f.path === (S.activeFile || S.activeFolder);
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
  
  const selectedParent = S.activeFolder || (S.activeFile && S.activeFile.includes('/') ? S.activeFile.split('/').slice(0, -1).join('/') : '');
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
      S.tabs = S.tabs.map(tabPath => tabPath === oldPath ? newPath : (tabPath.startsWith(`${oldPath}/`) ? `${newPath}${tabPath.slice(oldPath.length)}` : tabPath));
      if (S.activeFile === oldPath) {
        S.activeFile = newPath;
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
  stopExecutionProgress();
  setWorkspaceRunButton(false);
  const status = document.getElementById('console-status');
  if (status) status.textContent = '■ Execution stopped';
  const output = document.getElementById('output-text');
  if (output) output.innerHTML = '<span class="out-info">[stopped] Execution cancelled by the user.</span>';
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
      for (let index = 0; index < document.querySelectorAll('.sql-notebook-cell').length; index++) {
        if (workspaceExecutionStopped(execution)) break;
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
    cellHeader.innerHTML = `<strong>Cell ${index + 1}</strong><span>SQL</span>`;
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
    clear.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';
    clear.onclick = () => {
      output.textContent = '';
      output.classList.remove('has-result', 'error');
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
    if (saved[index]) {
      if (saved[index].html) output.innerHTML = saved[index].html;
      else output.textContent = saved[index].text || '';
      output.classList.add('has-result');
      if (saved[index].error) output.classList.add('error');
    }
    cell.append(cellHeader, input, output);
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
  values.splice(Math.max(0, Math.min(index, values.length)), 0, '');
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

async function runSqlNotebookCell(index) {
  const ownsExecution = !activeWorkspaceExecution;
  const execution = beginWorkspaceExecution();
  syncSqlNotebookToFile();
  const cell = document.querySelector(`.sql-notebook-cell[data-cell-index="${index}"]`);
  if (!cell) { if (ownsExecution) finishWorkspaceExecution(execution); return; }
  const input = cell.querySelector('.sql-cell-input');
  const output = cell.querySelector('.sql-cell-output');
  const query = (SQL_NOTEBOOK_EDITORS[index]?.getValue() || input.value).trim();
  if (!query) { if (ownsExecution) finishWorkspaceExecution(execution); return; }
  output.classList.add('has-result');
  output.classList.remove('error');
  output.textContent = 'Running…';
  const runtimeKey = S.activeFile || '__workspace_editor__';
  try {
    const requestBody = { query, limit: S.settings ? S.settings.maxResults : 500 };
    if (SQL_SANDBOXES.has(runtimeKey)) requestBody.tables = SQL_SANDBOXES.get(runtimeKey);
    const result = await fetchAPI('/api/sql/run', { method: 'POST', body: JSON.stringify(requestBody), signal: execution.controller.signal });
    if (workspaceExecutionStopped(execution)) return;
    if (result.status !== 'ok') throw new Error(result.error || 'SQL execution failed');
    if (result.tables) SQL_SANDBOXES.set(runtimeKey, result.tables);
    const html = renderSqlResultTable(result, 'sql-notebook-result');
    output.innerHTML = html;
    SQL_NOTEBOOK_OUTPUTS.set(runtimeKey, { ...(SQL_NOTEBOOK_OUTPUTS.get(runtimeKey) || {}), [index]: { html } });
  } catch (error) {
    if (workspaceExecutionStopped(execution)) {
      output.classList.remove('error');
      output.textContent = '[stopped] Execution cancelled by the user.';
      return;
    }
    output.classList.add('error');
    output.textContent = `[error] ${error.message}`;
    SQL_NOTEBOOK_OUTPUTS.set(runtimeKey, { ...(SQL_NOTEBOOK_OUTPUTS.get(runtimeKey) || {}), [index]: { text: output.textContent, error: true } });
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
    const statEl = document.getElementById('console-status');
    if (statEl) statEl.textContent = '⟳ Running SQL...';
    try {
      const sandboxKey = sqlSandboxKey();
      const requestBody = { query: q, limit: S.settings ? S.settings.maxResults : 500 };
      if (SQL_SANDBOXES.has(sandboxKey)) requestBody.tables = SQL_SANDBOXES.get(sandboxKey);
      const d = await fetchAPI('/api/sql/run', { method: 'POST', body: JSON.stringify(requestBody), signal: execution.controller.signal });
      if (workspaceExecutionStopped(execution)) return;
      if (d.status !== 'ok') throw new Error(d.error || 'SQL execution failed');
      if (d.tables) SQL_SANDBOXES.set(sandboxKey, d.tables);
      S.lastData = d.rows; S.lastRaw = JSON.stringify(d, null, 2);
      const resultCount = d.operation && d.operation !== 'select' ? (d.affectedRows || 0) : d.rowCount;
      if (statEl) statEl.textContent = d.operation && d.operation !== 'select'
        ? `✓ ${d.operation.toUpperCase()} completed · ${resultCount} row(s) affected`
        : `✓ ${d.rowCount} row(s) returned`;
      if (document.getElementById('console-time')) document.getElementById('console-time').textContent = `${d.duration || 0}ms`;
      if (document.getElementById('console-count')) document.getElementById('console-count').textContent = `${resultCount} ${d.operation && d.operation !== 'select' ? 'affected' : 'rows'}`;
      renderTreeView(d.rows); renderRawJsonView(d); renderSqlTable(d);
    } catch (e) {
      if (!workspaceExecutionStopped(execution)) {
        if (statEl) statEl.textContent = `✕ ${e.message}`;
        logOutput(`<span class="out-error">[error] ${e.message}</span>`);
      }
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

  const statEl = document.getElementById('console-status');
  if (statEl) statEl.innerHTML = `⟳ Running query...`;
  
  const timeEl = document.getElementById('console-time');
  const countEl = document.getElementById('console-count');
  if (timeEl) timeEl.textContent = '0ms';
  if (countEl) countEl.textContent = '0 docs';

  logOutput(`<span class="out-info">[info] Executing MongoDB command...</span>`);
  
  setWorkspaceRunButton(true);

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

    const d = await fetchAPI('/api/query', {
      method: 'POST',
      body: JSON.stringify({ 
        query: q, 
        limit: limitVal,
        custom_collections: customCollsMap
      }),
      signal: execution.controller.signal
    });
    if (workspaceExecutionStopped(execution)) return;
    
    S.lastData = d.data;
    S.lastRaw = JSON.stringify(d.data, null, 2);
    
    setWorkspaceRunButton(false);

    const ms = (d.timing_ms || 0).toFixed(2);
    const count = d.docs_returned || 0;

    if (d.status === 'ok' || d.status === 'empty') {
      if (statEl) statEl.innerHTML = `✓ ${count} document(s) returned`;
      if (timeEl) timeEl.textContent = `${ms}ms`;
      if (countEl) countEl.textContent = `${count} docs`;

      document.getElementById('sb-timing').textContent = `${ms}ms`;
      document.getElementById('sb-docs').textContent = `${count} docs`;
      
      logOutput(`<span class="out-ok">[success] Evaluated ${count} document(s) in ${ms}ms.</span>`);
      
      const arr = Array.isArray(d.data) ? d.data : (d.data !== null ? [d.data] : []);
      renderTreeView(arr);
      renderRawJsonView(arr);
      
      // Save query execution to history state
      saveToHistory(q, d.status, count, d.timing_ms);
    } else {
      if (statEl) statEl.innerHTML = `— Query Error`;
      if (timeEl) timeEl.textContent = `0ms`;
      if (countEl) countEl.textContent = `0 docs`;
      logOutput(`<span class="out-err">[error] ${esc(d.error || 'Unknown evaluation error')}</span>`);
      if (d.traceback_str) {
        logOutput(`<span class="out-info">${esc(d.traceback_str)}</span>`);
      }
      renderTreeView([]);
      renderRawJsonView(null);
      saveToHistory(q, 'error', 0, 0);
    }
  } catch(e) {
    if (!workspaceExecutionStopped(execution)) {
      setWorkspaceRunButton(false);
      if (statEl) statEl.innerHTML = `— Network Error`;
      logOutput(`<span class="out-err">[network error] ${esc(e.message)}</span>`);
    }
  } finally {
    finishWorkspaceExecution(execution);
  }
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
  if (executionLog) executionLog.innerHTML = `<span class="out-info">// Execution diagnostics cleared</span>`;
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

let executionProgressTimer = null;
let executionCliLines = [];

function resetExecutionCli() {
  executionCliLines = [];
}

function renderExecutionCli() {
  const logView = document.getElementById('execution-log-output');
  if (!logView) return;
  logView.innerHTML = executionCliMarkup() || '<span class="out-info">// Execution diagnostics will appear here.</span>';
  logView.scrollTop = logView.scrollHeight;
}

function executionCliMarkup() {
  return executionCliLines.map(line => `<div class="execution-cli-line">${esc(line)}</div>`).join('');
}

function appendExecutionCli(detail) {
  const text = String(detail || '').trim();
  if (!text || executionCliLines[executionCliLines.length - 1] === text) return;
  executionCliLines.push(text);
  renderExecutionCli();
}

function stopExecutionProgress() {
  if (executionProgressTimer) {
    clearInterval(executionProgressTimer);
    executionProgressTimer = null;
  }
}

function setExecutionOrigin(origin, language, running, detail) {
  stopExecutionProgress();
  const isLocal = origin === 'local';
  const label = isLocal ? 'Local execution' : 'Remote execution';
  const message = detail || (isLocal
    ? 'CodeLeaf is executing this program on your device.'
    : 'CodeLeaf is executing this program on the CodeLeaf server.');
  const statEl = document.getElementById('console-status');
  const stateClass = isLocal ? 'execution-origin-local' : 'execution-origin-remote';

  const phases = isLocal ? `Preparing ${language} runtime…` : 'Connecting to the execution service…';
  const current = detail || phases;
  if (statEl) {
    statEl.innerHTML = `<span class="execution-origin ${stateClass}"><span class="execution-origin-dot"></span>${label}</span>${running ? ` <span class="execution-phase">· ${esc(current)}</span>` : ''}`;
  }
  appendExecutionCli(`[codeleaf] ${current}`);
}

function updateExecutionProgress(progress) {
  const detail = progress && progress.detail ? progress.detail : '';
  if (!detail) return;
  appendExecutionCli(`[codeleaf] ${detail}`);
  const statEl = document.getElementById('console-status');
  const phase = statEl && statEl.querySelector('.execution-phase');
  if (phase) phase.textContent = `· ${detail}`;
}

function executionOriginBanner(origin, fallbackNotice) {
  const isLocal = origin === 'local';
  const label = isLocal ? 'Local execution' : 'Remote execution';
  const notice = fallbackNotice ? `<div class="execution-origin-cli execution-origin-note">[fallback] ${esc(fallbackNotice)}</div>` : '';
  return notice;
}

function executionOriginInline(origin) {
  const isLocal = origin === 'local';
  const stateClass = isLocal ? 'execution-origin-local' : 'execution-origin-remote';
  const label = isLocal ? 'device' : 'execution service';
  return `<span class="execution-origin-inline ${stateClass}"><span class="execution-origin-dot"></span>${label}</span>`;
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

async function runPlaygroundCode(language, code, stdin) {
  const allowed = ['c', 'cpp', 'java', 'python', 'javascript', 'mongodb'];
  if (!allowed.includes(language)) {
    const message = `${language || 'This'} format is not allowed to run by the app.`;
    logOutput(`<span class="out-error">[error] ${message}</span>`);
    const status = document.getElementById('console-status');
    if (status) status.textContent = `✕ ${message}`;
    return;
  }
  const statEl = document.getElementById('console-status');
  const execution = activeWorkspaceExecution || beginWorkspaceExecution();

  const timeEl = document.getElementById('console-time');
  const countEl = document.getElementById('console-count');
  if (timeEl) timeEl.textContent = '0ms';
  if (countEl) countEl.textContent = 'Playground';

  setConTab('output');
  resetExecutionCli();
  const outView = document.getElementById('output-text');
  if (outView) outView.innerHTML = '';
  const logView = document.getElementById('execution-log-output');
  if (logView) logView.innerHTML = '';
  appendExecutionCli('[codeleaf] Sending the program to the CodeLeaf execution service…');

  const runBtn = workspaceRunButton();
  setWorkspaceRunButton(true);

  const handleOutput = (d, duration, fallbackNotice) => {
    if (workspaceExecutionStopped(execution)) return;
    stopExecutionProgress();
    if (runBtn) {
      runBtn.classList.remove('running');
      runBtn.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="white"><path d="M8 5v14l11-7z"/></svg> Run`;
    }

    const origin = d.executionOrigin || 'remote';
    if (d.status === 'ok') {
      const exitCode = d.code !== undefined ? d.code : 0;
      const stderr = (d.stderr || '').trim();
      const stdout = (d.stdout || '').trim();
      const isError = exitCode !== 0 || stderr.length > 0;

      if (statEl) {
        statEl.innerHTML = isError
          ? `<span style="color:var(--red)">✗ Execution Failed</span> ${executionOriginInline(origin)}`
          : `<span style="color:var(--green3)">✓ Success</span> ${executionOriginInline(origin)}`;
      }
      if (timeEl) timeEl.textContent = `${duration}ms`;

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
      if (fallbackNotice) appendExecutionCli(`[codeleaf] [fallback] ${fallbackNotice}`);
      const engineLabels = { 'codeleaf-vercel': 'CodeLeaf built-in runtime', quickjs: 'CodeLeaf JavaScript sandbox' };
      if (d.engine && engineLabels[d.engine]) appendExecutionCli(`[codeleaf] Executed by: ${engineLabels[d.engine]}`);

      saveToHistory(`${language.toUpperCase()} Code Run`, isError ? 'error' : 'ok', 0, duration);
    } else if (d && d.code === 'RATE_LIMITED') {
      // Not an execution failure: the program never ran.
      const wait = Math.max(1, Number(d.retryAfter) || 1);
      if (statEl) statEl.innerHTML = '<span class="rl-status">⏳ Rate limited</span>';
      if (outView) outView.innerHTML = `<div class="out-rl">Too many runs in a short time. Your code was not run — try again in <b>${wait}s</b>.</div>`;
    } else {
      if (statEl) statEl.innerHTML = `<span style="color:var(--red)">✗ ${origin === 'local' ? 'Local runtime error' : 'Remote execution error'}</span> ${executionOriginInline(origin)}`;
      if (outView) {
        outView.innerHTML = `<div class="out-err"><b>[Error] Failed to execute code:</b> ${esc(d.error || 'Execution error')}</div>`;
      }
      saveToHistory(`${language.toUpperCase()} Code Run`, 'error', 0, 0);
    }
  };

  // All languages run on the CodeLeaf server, in its built-in runtime;
  // nothing is sent to an external code-execution service.
  let progressBar = null;
  try {
    stopExecutionProgress();
    progressBar = ExecProgress.create(statEl);
    const connecting = { percent: 0, label: 'Connecting to the CodeLeaf execution service', stage: 'connect' };
    if (progressBar) progressBar.update(connecting);
    appendExecutionCli(`[codeleaf] ${ExecProgress.logLine(connecting)}`);
    const start = performance.now();
    const { data: d } = await ExecProgress.stream('/api/sandbox/run', {
      language: language,
      code: code,
      stdin: stdin,
      filename: S.activeFile || ''
    }, {
      signal: execution.controller.signal,
      onProgress: event => {
        if (workspaceExecutionStopped(execution)) return;
        if (progressBar) progressBar.update(event);
        appendExecutionCli(`[codeleaf] ${ExecProgress.logLine(event)}`);
      }
    });
    if (workspaceExecutionStopped(execution)) return;
    const duration = (performance.now() - start).toFixed(2);
    if (progressBar) progressBar.finish(d.status === 'ok' ? 'done' : 'error');
    d.executionOrigin = 'remote';
    handleOutput(d, duration);
  } catch (err) {
    if (workspaceExecutionStopped(execution)) return;
    if (progressBar) progressBar.finish('error', 'Request failed');
    appendExecutionCli(`[codeleaf] [error] ${err.message || err}`);
    if (runBtn) {
      runBtn.classList.remove('running');
      runBtn.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="white"><path d="M8 5v14l11-7z"/></svg> Run`;
    }
    if (statEl) statEl.innerHTML = `<span style="color:var(--red)">✗ Remote request failed</span>`;
    if (outView) {
      outView.innerHTML = `${executionOriginBanner('remote')}<div class="out-err"><b>[Error] Request failed:</b> ${esc(err.message || err)}</div>`;
    }
    saveToHistory(`${language.toUpperCase()} Code Run`, 'error', 0, 0);
  }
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
  loadCollections();
  loadSnippets();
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
/* js/features/ai_assistant.js */
/* CodeLeaf AI — normal workspace editor assistant. */
const WorkspaceAIAssistant = (() => {
  let busy = false;
  let resizing = false;

  const byId = id => document.getElementById(id);
  const escapeHtml = value => String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  function panel() { return byId('workspace-ai-panel'); }
  function resizer() { return byId('workspace-ai-resizer'); }
  function syncLauncherVisibility() {
    const button = byId('workspace-ai-launch-floating');
    if (!button) return;
    const intro = byId('intro-panel');
    const auth = byId('auth-overlay');
    const homeVisible = Boolean(intro?.classList.contains('active'));
    const authVisible = Boolean(auth && !auth.hidden);
    const examVisible = [...document.querySelectorAll('.exam-overlay')].some(node => !node.hidden && getComputedStyle(node).display !== 'none');
    const panelOpen = Boolean(panel() && !panel().hidden);
    button.hidden = homeVisible || authVisible || panelOpen || examVisible;
  }
  function launchButtons() {
    return [byId('workspace-ai-launch-floating'), byId('workspace-ai-launch')].filter(Boolean);
  }

  function syncContext() {
    const file = byId('workspace-ai-file');
    const active = typeof S !== 'undefined' && S.activeFile ? S.activeFile : 'Untitled editor';
    if (file) file.textContent = `${active} · entire file context`;
  }

  function setPanelWidth(width) {
    const value = Math.max(300, Math.min(560, Math.round(width)));
    const p = panel();
    if (p) { p.style.flexBasis = value + 'px'; p.style.width = value + 'px'; }
    try { localStorage.setItem('codexa-ai-panel-width', String(value)); } catch (_) {}
  }

  function restorePanelWidth() {
    try {
      const saved = Number(localStorage.getItem('codexa-ai-panel-width'));
      if (Number.isFinite(saved) && saved >= 300) setPanelWidth(saved);
    } catch (_) {}
  }

  function startResize(event) {
    const frame = byId('editor-inspector');
    if (!frame || !panel()) return;
    resizing = true;
    event.preventDefault();
    resizer()?.setPointerCapture?.(event.pointerId);
    const move = moveEvent => {
      if (!resizing) return;
      const bounds = frame.getBoundingClientRect();
      setPanelWidth(bounds.right - moveEvent.clientX);
    };
    const stop = () => {
      resizing = false;
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', stop);
      document.body.classList.remove('workspace-ai-resizing');
    };
    document.body.classList.add('workspace-ai-resizing');
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', stop, { once: true });
  }

  function diffPreview(before, after) {
    const oldLines = String(before || '').split('\n');
    const newLines = String(after || '').split('\n');
    if (oldLines.length > 240 || newLines.length > 240) {
      return '<div class="workspace-ai-diff-summary">Updated file preview is ready. Apply correction to review it with editor undo.</div>';
    }
    const rows = [];
    const limit = Math.max(oldLines.length, newLines.length);
    for (let i = 0; i < limit; i += 1) {
      const oldLine = oldLines[i];
      const newLine = newLines[i];
      if (oldLine === newLine) {
        rows.push('<div class="workspace-ai-diff-row"><span class="workspace-ai-diff-gutter"> </span><code>  ' + escapeHtml(oldLine || '') + '</code></div>');
      } else {
        if (oldLine !== undefined) rows.push('<div class="workspace-ai-diff-row is-removed"><span class="workspace-ai-diff-gutter">−</span><code>- ' + escapeHtml(oldLine) + '</code></div>');
        if (newLine !== undefined) rows.push('<div class="workspace-ai-diff-row is-added"><span class="workspace-ai-diff-gutter">+</span><code>+ ' + escapeHtml(newLine) + '</code></div>');
      }
    }
    return rows.join('');
  }

  function typeAnswer(node, text) {
    if (!node) return;
    const value = String(text || '');
    node.textContent = '';
    let index = 0;
    const tick = () => {
      if (!node.isConnected) return;
      node.textContent = value.slice(0, index);
      if (index < value.length) {
        index += 1;
        window.setTimeout(tick, 10);
      }
    };
    tick();
  }

  function showEditorSuggestion(corrected) {
    let bar = byId('workspace-ai-editor-suggestion');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'workspace-ai-editor-suggestion';
      bar.innerHTML = '<span class="workspace-ai-editor-suggestion-icon">✦</span><span class="workspace-ai-editor-suggestion-text"></span><button type="button" class="workspace-ai-editor-keep">Keep</button><button type="button" class="workspace-ai-editor-undo" hidden>Undo</button>';
      byId('cm-wrap')?.appendChild(bar);
      bar.querySelector('.workspace-ai-editor-keep')?.addEventListener('click', applyCorrection);
      bar.querySelector('.workspace-ai-editor-undo')?.addEventListener('click', undoCorrection);
    }
    window.__codexaAiCorrection = corrected || '';
    bar.hidden = !corrected;
    bar.dataset.state = 'suggested';
    bar.querySelector('.workspace-ai-editor-suggestion-text').textContent = corrected ? 'CodeLeaf AI prepared a change for the active editor' : '';
    bar.querySelector('.workspace-ai-editor-keep').hidden = false;
    bar.querySelector('.workspace-ai-editor-undo').hidden = true;
  }

  function toggle() {
    const p = panel();
    if (!p) return;
    p.hidden = !p.hidden;
    p.parentElement?.classList.toggle('workspace-ai-open', !p.hidden);
    if (resizer()) resizer().hidden = p.hidden;
    launchButtons().forEach(button => button.setAttribute('aria-expanded', String(!p.hidden)));
    syncLauncherVisibility();
    if (!p.hidden) {
      restorePanelWidth();
      syncContext();
      byId('workspace-ai-request')?.focus();
    }
  }

  function close() {
    const p = panel();
    if (p) { p.hidden = true; p.parentElement?.classList.remove('workspace-ai-open'); if (resizer()) resizer().hidden = true; launchButtons().forEach(button => button.setAttribute('aria-expanded', 'false')); }
    syncLauncherVisibility();
  }

  function syncAutofillButton() {
    const input = byId('workspace-ai-autofill');
    const button = byId('workspace-ai-autofill-toggle');
    if (!input || !button) return;
    const enabled = Boolean(input.checked);
    button.setAttribute('aria-pressed', String(enabled));
    button.title = `Safe autofill: ${enabled ? 'on' : 'off'}`;
    button.classList.toggle('is-active', enabled);
  }

  function toggleAutofill() {
    const input = byId('workspace-ai-autofill');
    if (!input) return;
    input.checked = !input.checked;
    syncAutofillButton();
  }

  function preset(text) {
    const input = byId('workspace-ai-request');
    if (input) { input.value = text; input.focus(); }
  }

  function language() {
    return typeof getWorkspaceLanguage === 'function' ? getWorkspaceLanguage() : 'mongodb';
  }

  function renderResult(data, requestText) {
    const target = byId('workspace-ai-result');
    if (!target) return;
    const notes = Array.isArray(data.line_notes) ? data.line_notes : [];
    target.innerHTML = `<div class="workspace-ai-user-message">${escapeHtml(requestText || 'Review this file')}</div><div class="workspace-ai-message"><div class="workspace-ai-success"><span class="workspace-ai-result-icon">✓</span><div><strong>${escapeHtml(data.summary || 'Review complete')}</strong><p class="workspace-ai-answer"></p></div></div>${notes.length ? `<div class="workspace-ai-notes">${notes.map(note => `<div>• ${escapeHtml(note)}</div>`).join('')}</div>` : ''}</div>`;
    typeAnswer(target.querySelector('.workspace-ai-answer'), data.suggestion || 'No additional suggestion.');
    window.__codexaAiCorrection = data.corrected_code || '';
    showEditorSuggestion(data.corrected_code || '');
  }

  function setBusy(value, requestText) {
    busy = value;
    const button = byId('workspace-ai-send');
    if (button) { button.disabled = value; button.querySelector('span').textContent = value ? 'Thinking…' : 'Ask'; }
    const target = byId('workspace-ai-result');
    if (value && target) target.innerHTML = `<div class="workspace-ai-user-message">${escapeHtml(requestText || 'Review this file')}</div><div class="workspace-ai-thinking"><span></span><span></span><span></span>Thinking…</div>`;
  }

  async function ask() {
    if (busy || typeof editor === 'undefined' || !editor) return;
    const code = editor.getValue();
    const input = byId('workspace-ai-request');
    const requestText = input?.value.trim() || 'Review this code for bugs and suggest improvements.';
    const autoFill = Boolean(byId('workspace-ai-autofill')?.checked);
    const active = typeof S !== 'undefined' && S.activeFile ? S.activeFile : 'Untitled';
    setBusy(true, requestText);
    try {
      const response = await fetch('/api/ai/editor-assist', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, language: language(), filename: active, request: requestText, autoFill })
      });
      const data = await response.json();
      if (!response.ok || data.status !== 'ok') throw new Error(data.error || 'AI request failed');
      renderResult(data, requestText);
      if (input) input.value = '';
    } catch (error) {
      const target = byId('workspace-ai-result');
      if (target) target.innerHTML = `<div class="workspace-ai-error"><strong>Assistant unavailable</strong><p>${escapeHtml(error.message)}</p></div>`;
    } finally { setBusy(false); }
  }

  function applyCorrection() {
    const corrected = window.__codexaAiCorrection;
    if (!corrected || typeof editor === 'undefined' || !editor) return;
    editor.operation(() => editor.setValue(corrected));
    const target = byId('workspace-ai-result');
    if (target) {
      target.insertAdjacentHTML('afterbegin', '<div class="workspace-ai-applied">✓ Change kept in the editor · undo remains available</div>');
    }
    const bar = byId('workspace-ai-editor-suggestion');
    if (bar) {
      bar.dataset.state = 'applied';
      bar.querySelector('.workspace-ai-editor-suggestion-text').textContent = 'Change kept in the active editor';
      bar.querySelector('.workspace-ai-keep').hidden = true;
      bar.querySelector('.workspace-ai-undo').hidden = false;
    }
  }

  function undoCorrection() {
    if (typeof editor === 'undefined' || !editor) return;
    editor.undo();
    const bar = byId('workspace-ai-editor-suggestion');
    if (bar) bar.hidden = true;
  }

  function initFloatingLauncher() {
    const button = byId('workspace-ai-launch-floating');
    if (!button) return;
    let drag = null;
    let moved = false;
    try {
      const saved = JSON.parse(localStorage.getItem('codeleaf-ai-launcher-position') || 'null');
      if (saved && Number.isFinite(saved.left) && Number.isFinite(saved.top)) {
        button.style.left = `${saved.left}px`;
        button.style.top = `${saved.top}px`;
        button.style.right = 'auto';
        button.style.bottom = 'auto';
      }
    } catch (_) {}
    button.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      const rect = button.getBoundingClientRect();
      drag = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, left: rect.left, top: rect.top };
      moved = false;
      button.setPointerCapture?.(event.pointerId);
    });
    button.addEventListener('pointermove', event => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (Math.abs(dx) + Math.abs(dy) > 4) moved = true;
      if (!moved) return;
      const maxLeft = Math.max(8, window.innerWidth - button.offsetWidth - 8);
      const maxTop = Math.max(8, window.innerHeight - button.offsetHeight - 8);
      button.style.left = `${Math.min(maxLeft, Math.max(8, drag.left + dx))}px`;
      button.style.top = `${Math.min(maxTop, Math.max(8, drag.top + dy))}px`;
      button.style.right = 'auto';
      button.style.bottom = 'auto';
    });
    button.addEventListener('pointerup', event => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      if (moved) {
        try { localStorage.setItem('codeleaf-ai-launcher-position', JSON.stringify({ left: button.offsetLeft, top: button.offsetTop })); } catch (_) {}
      }
      drag = null;
    });
    button.addEventListener('click', event => {
      if (moved) { event.preventDefault(); event.stopPropagation(); moved = false; }
    }, true);
  }

  window.addEventListener('DOMContentLoaded', () => {
    resizer()?.addEventListener('pointerdown', startResize);
    restorePanelWidth();
    initFloatingLauncher();
    syncAutofillButton();
    syncLauncherVisibility();
    const visibilityObserver = new MutationObserver(syncLauncherVisibility);
    ['intro-panel', 'auth-overlay', 'exam-role-panel', 'exam-mentor-create-panel', 'exam-mentor-dash-panel', 'exam-student-join-panel', 'exam-student-wait-panel', 'exam-student-exam-panel', 'exam-thankyou-panel', 'exam-student-kicked-panel'].forEach(id => {
      const target = byId(id);
      if (target) visibilityObserver.observe(target, { attributes: true, attributeFilter: ['class', 'hidden'] });
    });
    byId('workspace-ai-request')?.addEventListener('keydown', event => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); ask(); }
    });
  });

  return { toggle, close, preset, ask, applyCorrection, undoCorrection, toggleAutofill, syncContext, syncLauncherVisibility };
})();

// The workspace module switches tabs before and after the assistant module is
// initialized. Expose the same controller used by the inline UI handlers so
// tab changes can always refresh the assistant context.
window.WorkspaceAIAssistant = WorkspaceAIAssistant;

;
