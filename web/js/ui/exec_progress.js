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
