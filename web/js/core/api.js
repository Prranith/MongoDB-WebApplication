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
