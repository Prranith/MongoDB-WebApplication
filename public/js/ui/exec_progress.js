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
