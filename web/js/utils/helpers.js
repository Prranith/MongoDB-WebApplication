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
