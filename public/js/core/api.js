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
    node.innerHTML = '<span class="rl-icon" aria-hidden="true">!</span><div class="rl-text"><b class="rl-title">Too many requests</b><span class="rl-msg"></span></div><span class="rl-count"></span><button class="rl-close" aria-label="Dismiss">\u00d7</button><i class="rl-bar"></i>';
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
    n.querySelector('.rl-msg').textContent = `You're ${what} too fast. Please wait before trying again.`;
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
