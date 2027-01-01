/* js/features/exam_guard.js */
// Strict proctoring, the browser's side: the student shares the entire screen, and the first tab switch,
// screenshot shortcut, window over the exam, stopped share or extra display is reported once, with pictures.
//
// A web page cannot see other programs. It notices them only when they take the focus, or afterwards in the
// picture of the shared screen. Programs that do neither stay invisible to it.
(function () {
  'use strict';

  const SETTLE_MS = 1200;       // entering fullscreen moves the focus about
  const FOCUS_GRACE_MS = 400;   // a shorter loss of focus is the browser's own doing
  const AFTER_MS = 700;         // the second picture shows what came after
  const SHORTCUT_MS = 2000;
  const MAX_WIDTH = 1600;
  const IS_MAC = /Mac/i.test(navigator.platform || '');
  const CLIPBOARD = navigator.clipboard && navigator.clipboard.addEventListener ? navigator.clipboard : null;

  let stream = null, video = null;
  let armed = false, settling = null, focusTimer = null, leaving = false, shortcutAt = -Infinity;
  let report = null;

  const track = () => (stream && stream.getVideoTracks()[0]) || null;
  const sharing = () => !!track() && track().readyState === 'live';
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

  // Why this browser cannot take a strict exam, or ''.
  function unsupported() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      return 'This exam needs a computer with Chrome or Edge: this browser cannot share the screen.';
    }
    if (window.screen.isExtended) return 'Disconnect the second display, then try again.';
    return '';
  }

  // Asks for the entire screen. Resolves to '' or to what the student has to do.
  async function share() {
    const problem = unsupported();
    if (problem) return problem;
    release();
    let asked;
    try {
      asked = await navigator.mediaDevices.getDisplayMedia({
        video: { displaySurface: 'monitor', frameRate: { max: 5 } }, audio: false,
        monitorTypeSurfaces: 'include', selfBrowserSurface: 'exclude', surfaceSwitching: 'exclude'
      });
    } catch (error) {
      return 'The screen was not shared. Choose “Entire screen”, then Share.';
    }
    const surface = asked.getVideoTracks()[0].getSettings().displaySurface;
    if (surface !== 'monitor') {
      asked.getTracks().forEach(item => item.stop());
      return surface ? 'Share your entire screen, not a window or a tab.'
        : 'This browser does not say what is shared. Use Chrome or Edge.';
    }
    stream = asked;
    video = document.createElement('video');
    video.muted = true;
    video.srcObject = stream;
    video.play().catch(() => {});
    track().addEventListener('ended', () => trip('screen_share_stopped', [picture()]));
    return '';
  }

  // The shared screen now, as a JPEG; null when it cannot be read.
  async function picture() {
    try {
      let source = null;
      if (sharing() && window.ImageCapture) {
        source = await Promise.race([new ImageCapture(track()).grabFrame().catch(() => null), wait(800)]);
      }
      source = source || video;
      const width = source && (source.width || source.videoWidth), height = source && (source.height || source.videoHeight);
      if (!width || !height) return null;
      const scale = Math.min(1, MAX_WIDTH / width);
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
      if (source.close) source.close();
      return await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.75));
    } catch (error) {
      return null;
    }
  }

  const pictures = () => [picture(), wait(AFTER_MS).then(picture)];

  function trip(kind, shots) {
    if (!armed) return;
    const tell = report;
    disarm();
    tell(kind, Promise.all(shots));
  }

  function onHidden() {
    if (!document.hidden) return;
    const shots = pictures();
    // A reload also hides the page, but then nothing is left to run this.
    setTimeout(() => trip('tab_switch', shots), 150);
  }

  function onBlur() {
    if (leaving || document.hidden) return;
    clearTimeout(focusTimer);
    const shots = pictures();
    focusTimer = setTimeout(() => {
      if (document.hidden || document.hasFocus()) return;
      trip(performance.now() - shortcutAt < SHORTCUT_MS ? 'screenshot' : 'focus_lost', shots);
    }, FOCUS_GRACE_MS);
  }

  // Keys that take a picture or record the screen: Win+Shift+S / R, the Game Bar (Win+G, Win+Alt+R), Cmd+Shift+3-5.
  function takesPicture(event) {
    if (event.key === 'PrintScreen' || event.code === 'PrintScreen') return true;
    if (!event.metaKey) return false;
    if (IS_MAC) return event.shiftKey && /^Digit[345]$/.test(event.code || '');
    return (event.shiftKey && /^Key[SR]$/.test(event.code || '')) || event.code === 'KeyG' || (event.altKey && event.code === 'KeyR');
  }

  function onKey(event) {
    // Without the keyboard lock, Windows often keeps the last key of Win+Shift+S; the focus then goes to its snipping tool.
    if (event.metaKey && event.shiftKey) shortcutAt = performance.now();
    if (takesPicture(event)) {
      event.preventDefault();
      trip('screenshot', pictures());
    } else if (event.type === 'keydown' && event.code === 'Tab' && (event.altKey || event.metaKey)) {
      event.preventDefault();
      trip('tab_switch', pictures());
    } else if (!IS_MAC && (event.metaKey || ((event.ctrlKey && !event.altKey) && /^(?:Key[TNWP]|Tab)$/.test(event.code || '')))) {
      event.preventDefault();   // the Start menu, new tabs and windows, printing: these do nothing during the exam
    }
  }

  // Any tool that copies its screenshot puts an image on the clipboard. Browsers without this event skip the check.
  function onClipboard(event) {
    if (Array.from(event.types || []).some(type => /^image\//.test(type))) trip('screenshot', pictures());
  }
  // "Copy image" on a question's picture must not look like a screenshot.
  const onMenu = event => { if (event.target.closest && event.target.closest('img, canvas, svg')) event.preventDefault(); };

  // Keeps Alt+Tab, the Windows key and the like inside the page while it is fullscreen. Chrome and Edge only;
  // leaving fullscreen then needs Esc to be held. Must follow a click.
  function lockKeys() {
    if (navigator.keyboard && navigator.keyboard.lock) navigator.keyboard.lock().catch(() => {});
  }

  // The browser's "leave this page?" question takes the focus. No timer runs while it is open.
  function onLeaving() {
    leaving = true;
    setTimeout(() => {
      leaving = false;
      if (armed && !document.hasFocus()) onBlur();
    }, 1000);
  }
  const onDisplay = () => { if (window.screen.isExtended) trip('extra_display', pictures()); };

  const LISTENERS = [[document, 'visibilitychange', onHidden], [window, 'blur', onBlur],
    [window, 'keydown', onKey], [window, 'keyup', onKey], [document, 'contextmenu', onMenu], [window, 'beforeunload', onLeaving]];

  function arm(onViolation) {
    if (armed || settling || !sharing()) return;
    report = onViolation;
    settling = setTimeout(() => {
      settling = null;
      armed = true;
      leaving = false;
      LISTENERS.forEach(([target, name, handler]) => target.addEventListener(name, handler, true));
      if (window.screen.addEventListener) window.screen.addEventListener('change', onDisplay);
      if (CLIPBOARD) CLIPBOARD.addEventListener('clipboardchange', onClipboard);
      if (!sharing()) trip('screen_share_stopped', [picture()]);
      else if (document.hidden) onHidden();
      else if (!document.hasFocus()) onBlur();
    }, SETTLE_MS);
  }

  function disarm() {
    clearTimeout(settling);
    clearTimeout(focusTimer);
    settling = null;
    armed = false;
    report = null;
    LISTENERS.forEach(([target, name, handler]) => target.removeEventListener(name, handler, true));
    if (window.screen.removeEventListener) window.screen.removeEventListener('change', onDisplay);
    if (CLIPBOARD) CLIPBOARD.removeEventListener('clipboardchange', onClipboard);
  }

  // Ends the share (the exam is over, or the student left it).
  function release() {
    disarm();
    if (stream) stream.getTracks().forEach(item => item.stop());
    if (video) video.srcObject = null;
    stream = video = null;
    if (navigator.keyboard && navigator.keyboard.unlock) navigator.keyboard.unlock();
  }

  window.ExamGuard = { unsupported, share, sharing, lockKeys, arm, release, get armed() { return armed || !!settling; } };
})();

;
/* js/features/exam.js */
/**
 * js/features/exam.js
 * Exam Portal — Full client-side logic
 * Mentor flow, Student flow, CodeMirror editor instances, Redis polling
 */

const ExamPortal = (() => {

  // ── State ──────────────────────────────────────────────────────────────────
  const state = {
    // Mentor
    mentor: {
      roomId: null,
      mentorId: null,
      title: '',
      timed: false,
      duration: 60,
      questions: [],       // array of question objects
      datasets: [],        // array of dataset objects
      currentQId: null,
      miniEditors: {},     // qId → CodeMirror instance
      leaderboardData: [],
      sortMode: 'score',   // 'score' | 'roll'
      status: 'waiting',
      startedAt: null,
      timerInterval: null,
      lbInterval: null,
      participantInterval: null,
      participantsOpen: false,
      revealHiddenFailures: false,
      pendingDeletes: [],  // questions deleted in the last few seconds, still restorable
      participantCount: 0,
    },
    // Student
    student: {
      roomId: null,
      studentId: null,
      name: '',
      rollNo: '',
      branch: '',
      questions: [],
      datasets: [],
      currentQIdx: null,
      status: {}, // qId → 'unattempted'|'draft'|'submitted'
      roomStatus: 'waiting',
      lastRunOutput: null,
      expectedPreview: {},
      hasRunOnce: false,
      selectedOption: null,
      pollInterval: null,
      paperVersion: '',
      paperSyncInFlight: false,
      examEditor: null,
      timerInterval: null,
      fullscreenWatchInterval: null,
      ignoreFullscreenChange: false,
      finalSubmissionConfirmed: false,
      finalSubmissionInFlight: false,
      executionController: null,
      executionStopped: false,
      saves: {}, // qId → { timer, sending, stored, failed, refused }: see autoSaveSingleQuestion
    }
  };

  // ── Utility ────────────────────────────────────────────────────────────────
  function genId() {
    return Math.random().toString(36).substr(2, 8).toUpperCase();
  }

  function el(id) { return document.getElementById(id); }

  const MENTOR_QEDITOR_EMPTY = (document.getElementById('mentor-qeditor') || {}).innerHTML || '';

  // Zoom-style room IDs: "123 4567 8901" on screen, digits on the wire.
  const fmtRoomId = id => (window.CodeLeafRoomIds ? CodeLeafRoomIds.format(id) : String(id || ''));
  const normRoomId = id => (window.CodeLeafRoomIds ? CodeLeafRoomIds.normalize(id) : String(id || '').trim().toUpperCase());

  // Turns a button into a progress bar with a percentage while a long task
  // runs. update(done, total, text) moves it; done() restores the button.
  function createButtonProgress(button) {
    if (!button) return { update() {}, done() {} };
    const original = button.innerHTML;
    const wasDisabled = button.disabled;
    button.disabled = true;
    button.classList.add('exam-btn-progress');
    button.setAttribute('aria-busy', 'true');
    button.innerHTML = '<span class="exam-btn-progress-fill"></span><span class="exam-btn-progress-label"></span>';
    const fill = button.querySelector('.exam-btn-progress-fill');
    const label = button.querySelector('.exam-btn-progress-label');
    return {
      update(done, total, text) {
        const percent = total > 0 ? Math.max(0, Math.min(100, Math.round((done / total) * 100))) : 0;
        fill.style.width = `${percent}%`;
        label.textContent = `${text} · ${percent}%`;
        button.title = `${text}: ${percent}% done`;
      },
      done() {
        button.classList.remove('exam-btn-progress');
        button.removeAttribute('aria-busy');
        button.removeAttribute('title');
        button.innerHTML = original;
        button.disabled = wasDisabled;
      }
    };
  }

  // The earliest start the server accepts (a minute from now), rounded up to a whole minute.
  function earliestStart() {
    const date = new Date(Date.now() + 2 * 60 * 1000);
    if (date.getSeconds() || date.getMilliseconds()) date.setMinutes(date.getMinutes() + 1);
    date.setSeconds(0, 0);
    return date;
  }

  // <input type="datetime-local"> value for a Date, in the browser's time zone.
  function toLocalInput(date) {
    const pad = n => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  // The mentor's time zone for emailed times, at a given moment (DST-aware).
  function tzInfo(atMs) {
    const date = new Date(atMs || Date.now());
    let label = '';
    try {
      const part = new Intl.DateTimeFormat(undefined, { timeZoneName: 'short' }).formatToParts(date).find(p => p.type === 'timeZoneName');
      label = part ? part.value : '';
    } catch (e) { /* older browsers */ }
    return { tzOffsetMinutes: -date.getTimezoneOffset(), tzLabel: label };
  }

  // "Exam details emailed to pr•••@example.com" after Start / Schedule.
  function reportMentorMail(mail) {
    if (!mail) return;
    if (mail.sent) showExamToast(`Exam details and the student link were emailed to ${mail.to}`);
    else if (mail.reason === 'error') showExamToast('The exam is set, but the details email could not be sent. Use “Email me the exam details” to retry.');
  }

  function fmtWhen(epochSeconds) {
    return new Date(Number(epochSeconds) * 1000).toLocaleString(undefined, {
      weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit'
    });
  }

  // "in 1d 02:03:04" / "in 04:05" for a duration in milliseconds.
  function fmtCountdown(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const days = Math.floor(total / 86400);
    const h = Math.floor((total % 86400) / 3600);
    const m = Math.floor((total % 3600) / 60);
    const sec = total % 60;
    const pad = n => String(n).padStart(2, '0');
    const clock = h || days ? `${pad(h)}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
    return days ? `${days}d ${clock}` : clock;
  }

  function isExecutionFailure(result) {
    if (!result) return true;
    if (result.executionFailure === true) return true;
    return result.code !== undefined && Number(result.code) !== 0;
  }

  function shouldFallbackToRemote(result) {
    if (!result) return true;
    return result.executionFailure === true
      || result.fallbackEligible === true
      || result.runtime === 'codeleaf-browser';
  }

  const STUDENT_RUN_ICON = '<svg width="12" height="12" viewBox="0 0 24 24" fill="white" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>';
  const STUDENT_STOP_ICON = '<svg width="12" height="12" viewBox="0 0 24 24" fill="white" aria-hidden="true"><path d="M6 6h12v12H6z"/></svg>';

  function setStudentRunButton(running) {
    const button = el('student-run-btn');
    if (!button) return;
    button.classList.toggle('running', !!running);
    button.innerHTML = running ? `${STUDENT_STOP_ICON} Stop` : `${STUDENT_RUN_ICON} Run`;
    button.disabled = false;
  }

  function beginStudentExecution() {
    const execution = { controller: new AbortController(), stopped: false };
    state.student.executionController = execution;
    state.student.executionStopped = false;
    setStudentRunButton(true);
    return execution;
  }

  function finishStudentExecution(execution) {
    if (state.student.executionController !== execution) return;
    state.student.executionController = null;
    state.student.executionStopped = false;
    setStudentRunButton(false);
  }

  function stopStudentExecution() {
    const execution = state.student.executionController;
    if (!execution) return false;
    execution.stopped = true;
    state.student.executionStopped = true;
    execution.controller.abort();
    setStudentRunButton(false);
    if (state.student.runProgress) state.student.runProgress.finish('stopped', { label: 'Stopped' });
    return true;
  }

  function studentExecutionStopped(execution) {
    return !execution || execution.stopped || execution.controller.signal.aborted;
  }

  function langCommentPrefix(lang) {
    if (lang === 'python') return '#';
    if (lang === 'sql') return '--';
    return '//';
  }

  // ── Themed modal (replaces native alert/confirm) ─────────────────────────
  let examModalChain = Promise.resolve();

  function showExamModal({ title = 'Notice', message = '', buttons = [], danger = false }) {
    const run = examModalChain.then(() => new Promise(resolve => {
      const overlay = el('exam-modal-overlay');
      const box = el('exam-modal');
      const titleEl = el('exam-modal-title');
      const bodyEl = el('exam-modal-body');
      const actionsEl = el('exam-modal-actions');
      const closeBtn = el('exam-modal-close');
      if (!overlay || !box || !titleEl || !bodyEl || !actionsEl) { resolve(null); return; }

      titleEl.textContent = title;
      bodyEl.textContent = message;
      box.classList.toggle('danger', danger);
      actionsEl.innerHTML = '';

      const finish = value => {
        document.removeEventListener('keydown', onKey);
        overlay.style.display = 'none';
        resolve(value);
      };

      const cancelValue = () => {
        const cancelBtn = buttons.find(b => !b.primary && !b.danger);
        return cancelBtn ? cancelBtn.value : null;
      };

      const onKey = e => {
        if (e.key === 'Escape') {
          finish(cancelValue());
        } else if (e.key === 'Enter') {
          const primaryBtn = buttons.find(b => b.primary || b.danger);
          if (primaryBtn) finish(primaryBtn.value);
        }
      };

      buttons.forEach(cfg => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'exam-modal-btn' + (cfg.primary ? ' primary' : '') + (cfg.danger ? ' danger' : '');
        btn.textContent = cfg.label;
        btn.addEventListener('click', () => finish(cfg.value));
        actionsEl.appendChild(btn);
      });

      closeBtn.onclick = () => finish(cancelValue());
      overlay.onclick = e => { if (e.target === overlay) finish(cancelValue()); };
      document.addEventListener('keydown', onKey);

      overlay.style.display = 'flex';
      const focusTarget = actionsEl.querySelector('.primary, .danger') || actionsEl.querySelector('button');
      if (focusTarget) focusTarget.focus();
    }));
    examModalChain = run.then(() => {}, () => {});
    return run;
  }

  function showExamAlert(message, { title = 'Notice', danger = false } = {}) {
    return showExamModal({ title, message, danger, buttons: [{ label: 'OK', value: true, primary: !danger, danger }] });
  }

  function showExamConfirm(message, { title = 'Please Confirm', danger = false, confirmText = 'Confirm', cancelText = 'Cancel' } = {}) {
    return showExamModal({
      title, message, danger,
      buttons: [
        { label: cancelText, value: false },
        { label: confirmText, value: true, primary: !danger, danger },
      ]
    });
  }

  // CodeMirror is loaded from a CDN, so mentor editors may render before the
  // library has finished loading. Retry briefly instead of leaving a raw
  // textarea behind when that race occurs.
  function whenCodeMirrorReady(callback, attempt = 0) {
    if (typeof CodeMirror !== 'undefined' && typeof CodeMirror.fromTextArea === 'function') {
      callback();
      return;
    }
    if (attempt < 30) setTimeout(() => whenCodeMirrorReady(callback, attempt + 1), 100);
  }

  function fitMentorCodeMirror(cm) {
    if (!cm) return;
    const lineHeight = cm.defaultTextHeight ? cm.defaultTextHeight() : 18;
    const lineCount = Math.max(5, cm.lineCount ? cm.lineCount() : 5);
    cm.setSize('100%', `${Math.max(100, lineCount * lineHeight + 14)}px`);
    cm.refresh();
  }

  function isDataQuestion(q) {
    return !!q && (q.type === 'query' || q.type === 'sql');
  }

  function isSqlQuestion(q) {
    return !!q && q.type === 'sql';
  }

  function escapeExamHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // A solve-function Java question is stored as two editor buffers, but the
  // browser compiler receives one source file. Java requires imports to come
  // before every type declaration and permits only one public top-level type
  // per file. Keep the driver as Main.java's public entry point, move imports
  // to the file header, and make the editorial Solution type package-private.
  function assembleJavaExecutionSource(editorialCode, driverCode, templateType) {
    if (templateType !== 'solve_function' || !driverCode) return String(editorialCode || '');
    const editorial = String(editorialCode || '');
    const driver = String(driverCode || '');
    const imports = [];
    const stripImports = source => source.replace(/^\s*import\s+[^;]+;\s*$/gm, match => {
      const statement = match.trim();
      if (statement && !imports.includes(statement)) imports.push(statement);
      return '';
    });
    const normalizedEditorial = stripImports(editorial)
      .replace(/\bpublic\s+(?=(?:(?:abstract|final)\s+)?(?:class|interface|enum|record)\b)/g, '');
    const normalizedDriver = stripImports(driver);
    return `${imports.join('\n')}\n\n${normalizedDriver.trim()}\n\n${normalizedEditorial.trim()}\n`;
  }

// Mentor-side expected-output generation runs on the exam API, in the
// built-in runtime. The server freezes and stores
// the final outputs.
async function generateCodingOutputsWithFallback(language, editorialCode, inputs, templateType, driverCode, onProgress) {
  const normalized = String(language || '').toLowerCase();
  onProgress?.('The exam API is compiling and running the test cases…');
  const remote = await apiStream(`/api/exam/room/${state.mentor.roomId}/generate_test_cases`, {
    language: normalized,
    editorialCode,
    inputs,
    templateType,
    driverCode
  }, { onProgress: event => onProgress?.(ExecProgress.logLine(event)) });
  if (remote.status === 'ok' && remote.outputs) {
    onProgress?.('Server-side expected-output generation completed.');
    return { ...remote, executionOrigin: 'remote' };
  }
  onProgress?.(`Remote output generation failed: ${remote.error || 'unknown error'}`);
  return remote;
}

  // Per-question generation logs stay in the browser UI only. They are not
  // persisted with the question paper because they describe this editor
  // session, not grading data.
  const generationLogs = new Map();
  const generationModes = new Map();

  function clearGenerationLog(qId) {
    generationLogs.set(qId, []);
    generationModes.set(qId, { text: 'RUNNING', className: 'is-running' });
    const log = el(`gen-log-${qId}`);
    const lines = el(`gen-log-lines-${qId}`);
    const mode = el(`gen-log-mode-${qId}`);
    if (log) log.hidden = false;
    if (lines) lines.innerHTML = '';
    if (mode) {
      mode.textContent = 'RUNNING';
      mode.className = 'exam-generation-log-mode is-running';
    }
  }

  function appendGenerationLog(qId, message, kind = 'active') {
    const entries = generationLogs.get(qId) || [];
    entries.push({ message: String(message || ''), kind });
    generationLogs.set(qId, entries.slice(-80));
    const log = el(`gen-log-${qId}`);
    const lines = el(`gen-log-lines-${qId}`);
    if (log) log.hidden = false;
    if (!lines) return;
    const row = document.createElement('div');
    row.className = `exam-generation-log-line is-${kind}`;
    row.textContent = `[codeleaf] ${String(message || '')}`;
    lines.appendChild(row);
    lines.scrollTop = lines.scrollHeight;
  }

  function finishGenerationLog(qId, ok, origin) {
    const modeState = ok
      ? { text: origin === 'remote' ? 'REMOTE WORKER' : 'ON DEVICE', className: origin === 'remote' ? 'is-remote' : 'is-success' }
      : { text: 'FAILED', className: 'is-error' };
    generationModes.set(qId, modeState);
    const mode = el(`gen-log-mode-${qId}`);
    if (!mode) return;
    mode.textContent = modeState.text;
    mode.className = `exam-generation-log-mode ${modeState.className}`;
  }

  function renderQuestionHtml(q, roomId) {
    const source = q && q.text ? q.text : '';
    let html = typeof marked !== 'undefined'
      ? marked.parse(source)
      : escapeExamHtml(source).replace(/\n/g, '<br>');
    (q && Array.isArray(q.media) ? q.media : []).forEach(media => {
      if (!media || !media.id) return;
      const token = escapeExamHtml(`[media:${media.id}]`);
      const url = escapeExamHtml(media.url || `/api/exam/room/${roomId || state.student.roomId || state.mentor.roomId}/media/${media.id}`);
      const label = escapeExamHtml(media.name || 'Question media');
      const tag = media.type === 'video' || String(media.mime || '').startsWith('video/')
        ? `<video class="exam-question-media exam-question-video" controls preload="metadata" aria-label="${label}" src="${url}"></video>`
        : `<img class="exam-question-media" loading="lazy" alt="${label}" src="${url}"/>`;
      html = html.split(token).join(tag);
    });
    return html;
  }

  function formatSqlTable(result) {
    if (typeof renderSqlResultTable === 'function') return renderSqlResultTable(result, 'exam-sql-result');
    return '<span style="color:var(--text3)">// SQL table renderer unavailable</span>';
  }

  // One execution path for SQL questions in both mentor and student views.
  // The server route is backed by SqlService, so SQL questions get the same
  // MySQL-compatible parser, constraints, joins, aggregates, and limits.
  async function runExamSql(roomId, datasetIds, query, limit = 10000, options = {}) {
    return apiStream(`/api/exam/room/${roomId}/query`, {
      datasetIds,
      query,
      queryType: 'sql',
      type: 'sql',
      limit,
    }, options);
  }

  function renderExamSqlResult(result, emptyMessage = '-- No rows returned') {
    if (!result || result.status !== 'ok') {
      return `<span style="color:var(--red)">${escapeExamHtml((result && result.error) || '-- SQL execution failed')}</span>`;
    }
    if (!Array.isArray(result.columns) || result.columns.length === 0) {
      return `<span style="color:var(--green2)">${escapeExamHtml(emptyMessage)}</span>`;
    }
    return formatSqlTable(result);
  }

  // One-line summary of a question's text for lists: images show as "[image]".
  function questionSnippet(text) {
    const flat = String(text || '').replace(/\[media:[^\]]+\]/g, '[image]').replace(/\s+/g, ' ').trim();
    if (!flat) return '// No text yet';
    return flat.length > 60 ? flat.slice(0, 60) + '...' : flat;
  }

  const QUESTION_TYPE_CHIP = {
    query: ['QUERY', 'exam-q-type-query'],
    sql: ['SQL', 'exam-q-type-sql'],
    mcq: ['MCQ', 'exam-q-type-mcq'],
    coding: ['CODING', 'exam-q-type-coding'],
  };
  const QUESTION_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
  const QUESTION_IMAGE_MAX_BYTES = 30 * 1024 * 1024;

  // Question text for every question type: markdown on the left, what students
  // will see on the right, attached images underneath the text box.
  function questionTextFieldset(qId, q, placeholder) {
    return `
      <div class="exam-fieldset">
        <div class="exam-fieldset-title">Question text</div>
        <div class="exam-qtext-split">
          <div class="exam-qtext-edit">
            <div class="exam-qtext-bar">
              <button type="button" class="exam-btn exam-btn-secondary exam-qtext-add" onclick="document.getElementById('qmedia-${qId}').click()">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm-1 14H6l3.5-4.5 2.5 3.01L15.5 11 18 14.01V17zM8.5 11A1.5 1.5 0 1 0 8.5 8a1.5 1.5 0 0 0 0 3z"/></svg>
                Add image
              </button>
              <input id="qmedia-${qId}" type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden onchange="ExamPortal.mentor.uploadQuestionMedia('${qId}',event)"/>
              <span class="exam-qtext-hint">or paste / drop an image into the text. Markdown is supported.</span>
            </div>
            <textarea class="exam-textarea exam-qtext-input" id="qtext-${qId}" oninput="ExamPortal.mentor.updateQField('${qId}','text',this.value)" placeholder="${placeholder}">${escapeExamHtml(q.text || '')}</textarea>
            <div class="exam-media-strip" id="qmedia-list-${qId}"></div>
          </div>
          <div class="exam-qtext-preview">
            <div class="exam-qtext-preview-label">Student view</div>
            <div class="exam-preview-card">
              <div class="exam-question-header" id="qpreview-head-${qId}"></div>
              <div id="qmedia-preview-${qId}" class="exam-question-text markdown-body"></div>
            </div>
          </div>
        </div>
      </div>`;
  }

  function showPanel(panelId) {
    const panels = document.querySelectorAll('.exam-overlay');
    panels.forEach(p => p.classList.remove('active'));
    const target = el(panelId);
    if (target) target.classList.add('active');

    // Prevent accidental page refresh during active exam sessions
    if (['exam-mentor-dash-panel', 'exam-student-wait-panel', 'exam-student-exam-panel'].includes(panelId)) {
      window.onbeforeunload = function(e) {
        const msg = "Do not refresh your screen, Site will auto-refresh, Else Test will be cancelled";
        if (e) e.returnValue = msg;
        return msg;
      };
    } else {
      window.onbeforeunload = null;
    }
  }

  function isStudentKicked(kicked, studentId) {
    if (!kicked || !studentId) return false;
    if (Array.isArray(kicked)) return kicked.includes(studentId);
    if (typeof kicked === 'object') return Object.prototype.hasOwnProperty.call(kicked, studentId);
    return false;
  }

  function showAppWarningModal(title, message, onConfirm) {
    if (el('warning-modal-title')) {
      el('warning-modal-title').textContent = title;
      el('warning-modal-title').style.color = '#ff4d4d';
    }
    if (el('warning-modal-message')) {
      el('warning-modal-message').textContent = message;
    }

    const btn = el('warning-modal-btn');
    if (btn) {
      btn.className = 'exam-btn exam-btn-red exam-btn-full';
      btn.style.cssText = '';
      btn.textContent = 'Acknowledge';
      btn.onclick = () => {
        const modal = el('exam-warning-modal');
        if (modal) modal.classList.remove('open');
        if (onConfirm) onConfirm();
      };
    }

    const modal = el('exam-warning-modal');
    if (modal) modal.classList.add('open');
  }

  // ── Resume after reload ────────────────────────────────────────────────
  // The mentor's and the student's room are remembered in this browser for as
  // long as the server keeps the room (a day after last use), so a reload or
  // an accidental tab close continues where the user left off. All exam data
  // itself lives on the server; only the IDs are stored here.
  const SESSION_KEYS = { mentor: 'codeleaf.exam.mentorSession', student: 'codeleaf.exam.studentSession' };
  const SESSION_MAX_AGE_MS = 24 * 60 * 60 * 1000;

  function saveExamSession(kind, data) {
    try { localStorage.setItem(SESSION_KEYS[kind], JSON.stringify({ ...data, savedAt: Date.now() })); } catch (e) { /* storage unavailable */ }
  }

  function loadExamSession(kind) {
    try {
      const saved = JSON.parse(localStorage.getItem(SESSION_KEYS[kind]) || 'null');
      if (!saved || !saved.roomId || Date.now() - Number(saved.savedAt || 0) > SESSION_MAX_AGE_MS) return null;
      return saved;
    } catch (e) {
      return null;
    }
  }

  function clearExamSession(kind) {
    try { localStorage.removeItem(SESSION_KEYS[kind]); } catch (e) { /* storage unavailable */ }
  }

  function roomIsGone(res) {
    return res && res.status === 'error' && /not found/i.test(String(res.error || ''));
  }

  // Resume the mentor console. With `roomId`, the signed-in account is checked
  // against the room's owner on the server, so a mentor who opens the student
  // invite link (or types the room ID) on any device lands back in the console.
  async function resumeMentorSession(roomId) {
    const stored = loadExamSession('mentor');
    const saved = roomId
      ? { roomId: normRoomId(roomId), mentorId: (stored && normRoomId(stored.roomId) === normRoomId(roomId) && stored.mentorId) || '' }
      : stored;
    if (!saved || !saved.roomId) return false;
    const res = await apiCall(`/api/exam/room/${saved.roomId}?mentorId=${encodeURIComponent(saved.mentorId || '')}&participantsLimit=${PARTICIPANT_PANEL_LIMIT}`);
    if (roomIsGone(res)) { if (!roomId) clearExamSession('mentor'); return false; }
    if (!res || res.status !== 'ok' || !res.isMentor) return false;
    saveExamSession('mentor', { roomId: res.roomId || saved.roomId, mentorId: saved.mentorId || (res.meta && res.meta.mentorId) || '' });
    const meta = res.meta || {};
    const flag = value => value === '1' || value === 1 || value === true;
    Object.assign(state.mentor, {
      roomId: res.roomId || saved.roomId,
      mentorId: saved.mentorId || meta.mentorId,
      title: meta.title || saved.roomId,
      timed: flag(meta.timed),
      duration: parseInt(meta.duration, 10) || 60,
      fullscreenMode: flag(meta.fullscreenMode),
      blockCopyPaste: flag(meta.blockCopyPaste),
      strictProctoring: flag(meta.strictProctoring),
      maxFullscreenExits: parseInt(meta.maxFullscreenExits, 10) || 5,
      maxCopyPasteAttempts: parseInt(meta.maxCopyPasteAttempts, 10) || 3,
      status: meta.status || 'waiting',
      startedAt: meta.startedAt ? Number(meta.startedAt) : null,
      questions: Array.isArray(res.questions) ? res.questions : [],
      datasets: Array.isArray(res.datasets) ? res.datasets : [],
      currentQId: null,
      isPlayback: false,
      scheduledStartAt: meta.scheduledStartAt ? Number(meta.scheduledStartAt) : null,
      scheduleReady: meta.scheduleReady === '1',
      revealHiddenFailures: meta.revealHiddenFailures === '1',
    });
    mentor._applyServerSchedule(meta);
    mentor.initDashboard();
    if (state.mentor.status === 'ended') mentor.fetchLeaderboard();
    showExamToast('Resumed your exam room ' + fmtRoomId(state.mentor.roomId));
    return true;
  }

  // `openOnly`: an exam this student has finished (or was removed from) is left alone, so another one can be joined.
  async function resumeStudentSession({ openOnly = false } = {}) {
    const saved = loadExamSession('student');
    if (!saved || !saved.studentId) return false;
    const res = await apiCall(`/api/exam/room/${saved.roomId}/status?studentId=${encodeURIComponent(saved.studentId)}`);
    if (roomIsGone(res)) { clearExamSession('student'); return false; }
    // Not `joined`: the exam was saved in this browser by another account. (An older server does not say.)
    if (!res || res.status !== 'ok' || res.joined === false) return false;
    const removed = isStudentKicked(res.kicked, saved.studentId);
    const over = res.finished || res.roomStatus === 'ended';
    if (openOnly && (removed || over)) return false;
    Object.assign(state.student, {
      roomId: saved.roomId,
      studentId: saved.studentId,
      name: saved.name || '',
      rollNo: saved.rollNo || '',
      branch: saved.branch || '',
      section: saved.section || '',
    });
    rememberParticipantCount(res);
    if (removed) {
      studentNS.handleKicked(res.kicked[saved.studentId], res.kickedBy);
      return true;
    }
    if (over) {
      showPanel('exam-thankyou-panel');
      return true;
    }
    if (res.roomStatus === 'live') {
      await studentNS.initExam(saved.roomId);
    } else {
      studentNS.initWaitingRoom(saved.roomId, saved.roomTitle || saved.roomId);
    }
    showExamToast('Resumed your exam');
    return true;
  }

  // Called by the router on page load. Mentor pages resume the mentor room;
  // student pages resume the student's room.
  async function tryResume(route) {
    const mentorRoutes = ['create-room', 'create-exam', 'leaderboard'];
    const studentRoutes = ['join-exam', 'exam-paper'];
    if (window.Auth && !Auth.user) {
      // Not signed in yet (or the account is still loading): continue the
      // saved exam right after sign-in; meanwhile show the normal screen.
      if (loadExamSession('student') || loadExamSession('mentor')) {
        Auth.require(() => { tryResume(route); });
      }
      return false;
    }
    try {
      if (mentorRoutes.includes(route)) return await resumeMentorSession();
      if (studentRoutes.includes(route)) return await resumeStudentSession({ openOnly: route === 'join-exam' });
      if (route === 'examportal') return (await resumeStudentSession({ openOnly: true })) || (await resumeMentorSession());
    } catch (err) {
      console.warn('[CodeLeaf] Could not resume the exam session:', err);
    }
    return false;
  }

  // Opened from an invite link: continue an existing seat in this room, or
  // sign in (if needed) and land on the join form with the room filled in.
  async function openInvite(roomId) {
    if (window.Auth && !Auth.user) {
      showRoleSelection();
      Auth.require(() => { openInvite(roomId); });
      return true;
    }
    const id = normRoomId(roomId);
    const student = loadExamSession('student');
    if (student && student.roomId === id && await resumeStudentSession()) return true;
    // The room's own mentor never joins as a student.
    if (await resumeMentorSession(id)) return true;
    const show = () => {
      resetStudentState();
      state.mentor.isPlayback = false;
      showPanel('exam-student-join-panel');
      const input = el('student-room-id');
      if (input) {
        input.value = fmtRoomId(id);
        input.readOnly = true;
      }
      const nameInput = el('student-name');
      const accountName = window.Auth && Auth.user && (Auth.user.name || '');
      if (nameInput && !nameInput.value && accountName) nameInput.value = accountName;
      showExamToast('Joining exam ' + fmtRoomId(id) + ' — fill in your details');
      setTimeout(() => (nameInput && !nameInput.value ? nameInput : el('student-roll'))?.focus(), 50);
    };
    show();
    return true;
  }

  const UNDO_WINDOW_MS = 3000;

  // A toast with an Undo button and a draining bar. Returns {dismiss}.
  function showUndoToast(message, onUndo, ms = UNDO_WINDOW_MS) {
    const stack = el('exam-undo-stack');
    if (!stack) return { dismiss() {} };
    const toast = document.createElement('div');
    toast.className = 'exam-undo-toast';
    toast.style.setProperty('--undo-ms', `${ms}ms`);
    toast.setAttribute('role', 'status');
    const text = document.createElement('span');
    text.textContent = message;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Undo';
    const bar = document.createElement('span');
    bar.className = 'exam-undo-bar';
    toast.append(text, button, bar);
    stack.appendChild(toast);
    const dismiss = () => { clearTimeout(timer); toast.remove(); };
    const timer = setTimeout(dismiss, ms + 150);
    button.addEventListener('click', () => { dismiss(); onUndo(); });
    return { dismiss };
  }

  // "Copied" feedback on the button that was clicked.
  function flashCopied(button) {
    if (!button) return;
    button.classList.add('is-copied');
    clearTimeout(button._copiedTimer);
    button._copiedTimer = setTimeout(() => button.classList.remove('is-copied'), 1400);
  }

  // ── Forms of the start screens (new exam room, join) ──────────────────────
  // Shows `message` next to a field, or clears it when empty. Returns whether the field is fine.
  function setFieldError(inputId, message) {
    const input = el(inputId);
    const box = el(FIELD_ERRORS[inputId]);
    if (input) {
      if (message) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    }
    showFormError(box, message);
    return !message;
  }

  function showFormError(box, message) {
    if (!box) return;
    box.textContent = message || '';
    box.hidden = !message;
  }

  function formProblem(res, fallback) {
    const text = String(res.message || res.error || fallback).replace(/^\/\/ /, '');
    return /^Connection error/.test(text) ? 'The server could not be reached. Check your connection and try again.' : text;
  }

  const FIELD_ERRORS = {
    'mentor-title': 'mentor-title-err', 'mentor-schedule-at': 'mentor-schedule-err', 'mentor-duration': 'mentor-duration-err',
    'mentor-max-exits': 'mentor-max-exits-err', 'mentor-max-copypaste': 'mentor-max-copypaste-err',
    'student-name': 'student-name-err', 'student-roll': 'student-roll-err', 'student-branch': 'student-branch-err',
    'student-section': 'student-section-err', 'student-room-id': 'student-room-err'
  };

  const createPanelOpen = () => !!(el('exam-mentor-create-panel') && el('exam-mentor-create-panel').classList.contains('active'));

  // The limits on the new exam room form: field, its switch, highest value, what it counts.
  const CREATE_LIMITS = [
    ['mentor-duration', 'mentor-timed-toggle', 300, 'minutes'],
    ['mentor-max-exits', 'mentor-fullscreen-toggle', 20, 'exits'],
    ['mentor-max-copypaste', 'mentor-block-copypaste-toggle', 50, 'attempts']
  ];

  function checkCreateField(id) {
    if (id === 'mentor-title') return setFieldError(id, el(id).value.trim() ? '' : 'Enter a title');
    if (id === 'mentor-schedule-at') {
      const when = el('mentor-schedule-toggle').checked ? new Date(el(id).value).getTime() : Infinity;
      return setFieldError(id, when >= Date.now() + 60 * 1000 ? '' : 'Pick a time at least a minute from now');
    }
    const limit = CREATE_LIMITS.find(entry => entry[0] === id);
    if (!limit) return true;
    const [, toggle, max, unit] = limit;
    const value = Number(el(id).value);
    const fine = !el(toggle).checked || (Number.isInteger(value) && value >= 1 && value <= max);
    return setFieldError(id, fine ? '' : `Enter 1 to ${max} ${unit}`);
  }

  // The form is kept for this tab, so signing in, going back or a reload loses nothing.
  const CREATE_DRAFT_KEY = 'codeleaf.exam.createDraft';
  const CREATE_FIELDS = ['mentor-title', 'mentor-schedule-at', 'mentor-duration', 'mentor-max-exits', 'mentor-max-copypaste'];
  const CREATE_SWITCHES = ['mentor-schedule-toggle', 'mentor-timed-toggle', 'mentor-fullscreen-toggle', 'mentor-block-copypaste-toggle', 'mentor-strict-toggle'];
  const signedInUserId = () => String((window.Auth && Auth.user && Auth.user.id) || '');
  let createDraftOwner = '';
  let createDraftRestored = false;

  function saveCreateDraft() {
    createDraftOwner = createDraftOwner || signedInUserId();
    const draft = { owner: createDraftOwner, fields: {}, switches: {}, startChosen: el('mentor-schedule-at').dataset.touched === '1',
      paper: state.mentor.pendingPaper || null, paperName: state.mentor.pendingPaperName || '' };
    CREATE_FIELDS.forEach(id => { draft.fields[id] = el(id).value; });
    CREATE_SWITCHES.forEach(id => { draft.switches[id] = el(id).checked; });
    try {
      sessionStorage.setItem(CREATE_DRAFT_KEY, JSON.stringify(draft));
    } catch (e) {
      // A paper with images can be too large for the browser's storage: keep the rest.
      try { sessionStorage.setItem(CREATE_DRAFT_KEY, JSON.stringify({ ...draft, paper: null, paperTooLarge: true })); } catch (_) { /* storage unavailable */ }
    }
  }

  function restoreCreateDraft() {
    if (createDraftRestored) return;
    createDraftRestored = true;
    let draft = null;
    try { draft = JSON.parse(sessionStorage.getItem(CREATE_DRAFT_KEY) || 'null'); } catch (e) { /* storage unavailable */ }
    if (!draft || (draft.owner && signedInUserId() && draft.owner !== signedInUserId())) return;
    createDraftOwner = draft.owner || '';
    CREATE_FIELDS.forEach(id => { if (draft.fields && draft.fields[id] != null) el(id).value = draft.fields[id]; });
    CREATE_SWITCHES.forEach(id => { el(id).checked = !!(draft.switches && draft.switches[id]); });
    el('mentor-start-manual').checked = !el('mentor-schedule-toggle').checked;
    if (draft.startChosen) el('mentor-schedule-at').dataset.touched = '1';
    state.mentor.pendingPaper = draft.paper || null;
    state.mentor.pendingPaperName = draft.paper ? draft.paperName : '';
    if (draft.paperTooLarge) showFormError(el('mentor-paper-err'), `Load ${draft.paperName || 'the paper'} again: it is too large to keep over a reload`);
  }

  function resetCreateForm() {
    CREATE_FIELDS.forEach(id => { el(id).value = el(id).defaultValue; setFieldError(id, ''); });
    CREATE_SWITCHES.forEach(id => { el(id).checked = false; });
    el('mentor-start-manual').checked = true;
    delete el('mentor-schedule-at').dataset.touched;
    state.mentor.pendingPaper = null;
    state.mentor.pendingPaperName = '';
    createDraftOwner = '';
    showFormError(el('mentor-create-err'), '');
    showFormError(el('mentor-paper-err'), '');
    try { sessionStorage.removeItem(CREATE_DRAFT_KEY); } catch (e) { /* storage unavailable */ }
    syncCreateForm();
  }

  // Shows the fields of the switches that are on, and the loaded paper.
  function syncCreateForm() {
    mentor.toggleScheduleField(el('mentor-schedule-toggle').checked);
    mentor.toggleTimed(el('mentor-timed-toggle').checked);
    mentor.toggleFullscreenRule(el('mentor-fullscreen-toggle').checked);
    mentor.toggleCopyPasteRule(el('mentor-block-copypaste-toggle').checked);
    mentor.toggleStrictRule(el('mentor-strict-toggle').checked);
    const paper = state.mentor.pendingPaper;
    const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    el('mentor-paper-loaded').hidden = !paper;
    el('btn-load-paper-create').hidden = !!paper;
    el('mentor-paper-hint').hidden = !!paper;
    if (paper) {
      el('mentor-paper-name').textContent = el('mentor-paper-name').title = state.mentor.pendingPaperName || paper.title || 'Saved paper';
      el('mentor-paper-counts').textContent = `${count(paper.questions.length, 'question')}, ${count((paper.datasets || []).length, 'dataset')}`;
    }
  }

  function setFormBusy(buttonId, label) {
    const button = el(buttonId);
    if (!button) return;
    button.dataset.label = button.dataset.label || button.textContent;
    button.disabled = !!label;
    button.textContent = label || button.dataset.label;
    if (label) button.setAttribute('aria-busy', 'true');
    else button.removeAttribute('aria-busy');
  }

  ['input', 'change'].forEach(type => document.addEventListener(type, e => {
    const input = e.target;
    if (!input || !input.id || !input.closest) return;
    if (input.closest('#exam-mentor-create-panel')) {
      // While typing only an error that is already shown is updated; leaving the field checks it.
      if (CREATE_FIELDS.includes(input.id) && (type === 'change' || input.hasAttribute('aria-invalid'))) checkCreateField(input.id);
      showFormError(el('mentor-create-err'), '');
      if (input.type !== 'file') saveCreateDraft();
    } else if (input.closest('#exam-student-join-panel') && input.hasAttribute('aria-invalid')) {
      setFieldError(input.id, '');
    }
  }));
  document.addEventListener('keydown', e => {
    if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || !createPanelOpen()) return;
    // Not while sign-in or another dialog is open above the form.
    if (e.target !== document.body && !el('exam-mentor-create-panel').contains(e.target)) return;
    e.preventDefault();
    if (!el('btn-create-room').disabled) mentor.createRoom();
  });

  // Segmented countdown for the waiting room: [DD] HH : MM : SS
  function waitCountdownText(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const days = Math.floor(total / 86400);
    const parts = [Math.floor((total % 86400) / 3600), Math.floor((total % 3600) / 60), total % 60];
    return (days ? `${days}d ` : '') + parts.map(value => String(value).padStart(2, '0')).join(':');
  }

  function showExamToast(message, shownMs = 3200) {
    let toast = el('exam-resume-toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'exam-resume-toast';
      toast.className = 'exam-resume-toast';
      toast.setAttribute('role', 'status');
      document.body.appendChild(toast);
    }
    toast.textContent = message;
    toast.classList.add('is-visible');
    clearTimeout(toast._hideTimer);
    toast._hideTimer = setTimeout(() => toast.classList.remove('is-visible'), shownMs);
  }

  function hideAllExam() {
    document.querySelectorAll('.exam-overlay').forEach(p => p.classList.remove('active'));
  }

  function formatTime(seconds) {
    if (seconds < 0) seconds = 0;
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function timeAgo(ts) {
    if (!ts) return '';
    const diff = Math.floor((Date.now() / 1000) - ts);
    if (diff < 60) return `${diff}s ago`;
    if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
    return `${Math.floor(diff / 3600)}h ago`;
  }

  // Time remaining until a student's assessment window closes. The server
  // sends seconds left; we convert that to a local deadline so the label can
  // tick down between the 5-second leaderboard polls.
  function fmtTimeLeft(seconds) {
    if (seconds === null || seconds === undefined || isNaN(seconds)) return '—';
    const total = Math.max(0, Math.floor(seconds));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return (h > 0 ? h + ':' : '') + pad(m) + ':' + pad(s);
  }

  // The seconds left are whole numbers, so each poll lands up to a second away from the last: keep the first.
  const shownDeadlines = new Map();
  function steadyDeadline(studentId, deadline) {
    const shown = shownDeadlines.get(studentId);
    if (shown && Math.abs(shown - deadline) < 2) return shown;
    shownDeadlines.set(studentId, deadline);
    return deadline;
  }

  function tickLeaderboardCountdowns() {
    const cells = document.querySelectorAll('#mentor-lb-tbody .exam-lb-countdown[data-deadline]');
    if (!cells.length) return;
    const nowSecs = Date.now() / 1000;
    cells.forEach((cell) => {
      const deadline = Number(cell.getAttribute('data-deadline'));
      if (!deadline) return;
      const left = deadline - nowSecs;
      setText(cell, fmtTimeLeft(left));
      cell.classList.toggle('is-low', left <= 60);
    });
  }

  setInterval(tickLeaderboardCountdowns, 250);

  function copyText(text) {
    navigator.clipboard.writeText(text).catch(() => {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    });
  }

  function showMsg(elId, text, isError = false) {
    const e = el(elId);
    if (!e) return;
    e.textContent = text;
    e.className = isError ? 'exam-error-msg' : 'exam-info-msg';
    e.style.display = text ? 'block' : 'none';
  }

  function restoreHandInButton() {
    const btn = el('btn-student-submit-exam');
    if (!btn) return;
    btn.disabled = false;
    btn.innerHTML = 'Review &amp; submit <span>↗</span>';
  }

  function setStudentSaveState(label, tone = 'saved') {
    const saveEl = el('student-save-state');
    if (!saveEl) return;
    saveEl.textContent = label;
    saveEl.classList.remove('is-saving', 'is-dirty', 'is-error');
    if (tone === 'saving') saveEl.classList.add('is-saving');
    if (tone === 'dirty') saveEl.classList.add('is-dirty');
    if (tone === 'error') saveEl.classList.add('is-error');
  }

  // The server's clock. Answers carry its time in whole seconds, so one answer only says that the true time lies
  // in a range about a second wide. The estimate moves only when an answer rules it out, and then gradually:
  // following every answer made the countdowns skip, stop and count seconds twice.
  const serverClock = (() => {
    const MAX_DRIFT = 0.1;       // a correction makes a shown second at most 10% shorter or longer
    const JUMP_MS = 1500;        // further off than this (the computer slept): correct at once
    let target = null, offset = 0, readAt = 0;   // offset: server time minus performance.now()
    return {
      sync(serverSeconds, sentAt, receivedAt) {
        const second = Number(serverSeconds) * 1000;
        if (!(second > 0)) return;
        const earliest = second - receivedAt, latest = second + 1000 - sentAt;
        if (target === null) {
          target = offset = (earliest + latest) / 2;
          readAt = performance.now();
        } else {
          target = Math.min(latest, Math.max(earliest, target));
        }
      },
      now() {
        if (target === null) return Date.now();
        const at = performance.now(), gap = target - offset, step = (at - readAt) * MAX_DRIFT;
        offset = Math.abs(gap) > JUMP_MS ? target : offset + Math.max(-step, Math.min(step, gap));
        readAt = at;
        return at + offset;
      },
    };
  })();
  // Countdowns are painted several times a second, so each new second shows on time.
  const COUNTDOWN_MS = 200;
  function setText(node, text) {
    if (node && node.textContent !== text) node.textContent = text;
  }

  async function apiCall(url, method = 'GET', body = null, options = {}) {
    try {
      const opts = {
        method,
        headers: { 'Content-Type': 'application/json' },
        ...options,
      };
      if (body) opts.body = JSON.stringify(body);
      const sentAt = performance.now();
      const res = await fetch(url, opts);
      const receivedAt = performance.now();
      let data = await res.json();
      if (data) serverClock.sync(data.serverTime || (data.meta && data.meta.serverTime), sentAt, receivedAt);
      if (!res.ok && data) data.httpStatus = res.status;
      if (res.status === 401 && data && data.code === 'AUTH_REQUIRED') requireSignInThenReload();
      if (window.RateLimitNotice) window.RateLimitNotice.check(data);
      if (data && data.status === 'queued' && data.jobId && window.followJob && !options.noFollow) {
        data = await window.followJob(data, { signal: options.signal });
        if (data) delete data.__httpStatus;
      }
      return data;
    } catch (e) {
      if (e && e.name === 'AbortError') return { status: 'stopped', aborted: true, error: 'Execution stopped by the user.' };
      return { status: 'error', error: '// Connection error — retrying...' };
    }
  }

  // Every save has its own key: the shared one would answer "saved" to going back to an earlier option within
  // seconds, without saving it. (Retries of one request still share its key.)
  const answerRequest = () => ({
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': `save-${Date.now()}-${Math.random().toString(36).slice(2)}` }
  });

  // What the student answered in a submit request, to tell whether two requests say the same.
  const answerKey = body => body && JSON.stringify([body.selectedOptions, body.selectedOption, body.code, body.language, body.query]);

  let signInPending = false;
  function requireSignInThenReload() {
    if (signInPending || !window.Auth) return;
    signInPending = true;
    Auth.require(() => window.location.reload());
  }

  // Execution routes stream real progress; this returns the same shape as
  // apiCall so callers can treat both alike.
  async function apiStream(url, body = null, options = {}) {
    try {
      const { data } = await ExecProgress.stream(url, body, options);
      return data;
    } catch (e) {
      if (e && e.name === 'AbortError') return { status: 'stopped', aborted: true, error: 'Execution stopped by the user.' };
      return { status: 'error', error: String((e && e.message) || e || 'Connection error') };
    }
  }

  // Runs and submissions can be queued when many students work at once;
  // apiCall/apiStream already follow them, this is the fallback.
  async function waitForGrading(first, onProgress) {
    return window.followJob ? window.followJob(first, { onProgress }) : first;
  }

  // One progress line per Run/Submit, in the console header; its stages also
  // go to the console's log. `noun` is what is sent: a program, query or answer.
  function startExamProgress(noun) {
    const status = el('student-console-status');
    if (status) {
      status.style.color = '';
      delete status.dataset.verdict;
    }
    studentNS._showQueryVerdict(null);   // the last answer's result is not this one's
    state.student.progressBarActive = true;
    state.student.runLog = [];
    renderExamRunLog();
    const run = ExecProgress.begin({
      host: status, noun,
      log: line => { state.student.runLog.push(line); renderExamRunLog(); }
    });
    const progress = {
      onProgress: run.onProgress,
      finish(outcome, end) {
        if (state.student.runProgress === progress) state.student.progressBarActive = false;
        if (status && end && end.verdict) status.dataset.verdict = end.verdict;   // green or red
        run.finish(outcome, end);
      }
    };
    state.student.runProgress = progress;
    return progress;
  }

  // The log of the last run, opened from the console header (every question type has it).
  function ensureExamRunLog() {
    const panel = el('student-console-panel');
    if (!panel) return null;
    let log = el('student-run-log');
    if (log) return log;
    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'student-run-log-btn';
    button.className = 'run-log-btn';
    button.textContent = 'Log';
    button.title = 'Show the stages of the last run';
    button.setAttribute('aria-pressed', 'false');
    button.setAttribute('aria-controls', 'student-run-log');
    button.addEventListener('click', () => showExamRunLog(!panel.classList.contains('is-log-open')));
    const close = panel.querySelector('.exam-console-hdr .console-close-btn');
    close.parentNode.insertBefore(button, close);
    log = document.createElement('div');
    log.id = 'student-run-log';
    log.className = 'run-log';
    log.tabIndex = 0;
    log.setAttribute('role', 'log');
    log.setAttribute('aria-label', 'Run log');
    log.setAttribute('aria-live', 'off');
    panel.appendChild(log);
    return log;
  }

  function showExamRunLog(open) {
    const panel = el('student-console-panel');
    if (!panel) return;
    panel.classList.toggle('is-log-open', open);
    const button = el('student-run-log-btn');
    if (button) button.setAttribute('aria-pressed', String(open));
    const log = el('student-run-log');
    if (open && log) log.scrollTop = log.scrollHeight;
  }

  function renderExamRunLog() {
    const log = ensureExamRunLog();
    if (!log) return;
    log.innerHTML = ExecProgress.logHtml(state.student.runLog || [])
      || '<div class="run-log-empty">Run or submit to see its stages here.</div>';
    log.scrollTop = log.scrollHeight;
  }

  // Which runtime a question's code or query runs in, for the log's last line.
  function examEngine(q) {
    if (q.type !== 'coding') return ExecProgress.engineName(isSqlQuestion(q) ? 'sql' : 'mongodb');
    return ExecProgress.engineName(q.language === 'javascript' ? 'quickjs' : 'codeleaf-vercel');
  }

  // How a run with the student's own input ended.
  function customRunEnding(res, q) {
    const label = { accepted: 'Matches the expected output', wrong_answer: "Doesn't match the expected output", runtime_error: 'Runtime error' }[res.verdict]
      || (isExecutionFailure(res.results[0]) ? 'Finished with errors' : 'Finished');
    return [/^Matches|^Finished$/.test(label) ? 'done' : 'error', {
      label, engine: examEngine(q), verdict: { accepted: 'accepted', wrong_answer: 'wrong' }[res.verdict]
    }];
  }

  // How a run that did not complete ends the progress line.
  function failExamProgress(progress, res, label) {
    if (res.aborted) progress.finish('stopped', { label: 'Stopped' });
    else if (res.code === 'RATE_LIMITED') progress.finish('limited', { label: 'Not run: too many runs in a short time', error: res.error });
    else progress.finish('error', { label, error: res.error || label });
  }

  // Rooms can hold thousands of students; panels list the latest arrivals and
  // show the real total from the server.
  const PARTICIPANT_PANEL_LIMIT = 200;
  // Students poll the room for status changes. Large rooms poll less often
  // (5000 students every 3 s would be ~1700 requests/s): 3 s up to 300
  // students, rising to 15 s at 5000, with jitter so polls do not align.
  // How often a student's page asks how the exam stands. The waiting room must open on time; while writing, the
  // page has its own clock, so a removal, an extension or a changed paper may show a few seconds later.
  const WAITING_POLL_MS = 3000, WRITING_POLL_MS = 6000;
  // A confirmed start that is still minutes away has its own timer (_updateWaitSchedule), so the page asks less.
  const EARLY_POLL_MS = 10000, START_IS_NEAR_MS = 2 * 60 * 1000;
  function startIsFar() {
    if (!state.student.waitScheduleKey) return false;
    return Number(state.student.scheduleWatchAt) * 1000 - serverClock.now() > START_IS_NEAR_MS;
  }
  function studentPollDelay(quickest = WAITING_POLL_MS) {
    const count = Number((state.student && state.student.participantCount) || 0);
    const base = count <= 300 ? quickest : Math.min(15000, quickest + (count - 300) * 2.5);
    return Math.round(base * (0.85 + Math.random() * 0.3));
  }
  function rememberParticipantCount(res) {
    if (res && Number.isFinite(Number(res.participantCount)) && state.student) {
      state.student.participantCount = Number(res.participantCount);
    }
  }
  // A mentor's poll: every `every` ms while the tab is shown, once a minute in a hidden tab.
  const HIDDEN_POLL_MS = 60000;
  function pollWhileShown(ask, every) {
    let asked = Date.now();
    return setInterval(() => {
      if (document.hidden && Date.now() - asked < HIDDEN_POLL_MS) return;
      asked = Date.now();
      ask();
    }, every);
  }
  const LEADERBOARD_PAGE_SIZE = 100;
  const EXPORT_PAGE_SIZE = 1000;
  const rollCollator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
  // "21A2" before "21A10"; students without a roll number last.
  function compareRollNumbers(a, b) {
    const ra = String((a && a.rollNo) || '').trim();
    const rb = String((b && b.rollNo) || '').trim();
    const ma = !ra || ra === '-';
    const mb = !rb || rb === '-';
    if (ma || mb) return ma === mb ? 0 : (ma ? 1 : -1);
    return rollCollator.compare(ra, rb);
  }

  // What strict proctoring counts, in words. The keys are the server's violation kinds.
  const STRICT_LABELS = { tab_switch: 'Switched tab or window', screenshot: 'Took a screenshot', focus_lost: 'Window or overlay over the exam',
    screen_share_stopped: 'Stopped sharing the screen', extra_display: 'Connected another display' };
  // How the server explains a strict block (services/proctoring/domain/model.py, STRICT_RULES).
  const STRICT_REASONS = /^(Switched to another tab|Took a screenshot|Another window or overlay|Stopped sharing|Connected another display)/;
  const strictTotal = counts => Object.values(counts || {}).reduce((sum, count) => sum + Number(count || 0), 0);
  const strictText = counts => Object.keys(counts || {}).filter(kind => STRICT_LABELS[kind])
    .map(kind => `${STRICT_LABELS[kind]}${counts[kind] > 1 ? ` (${Number(counts[kind])})` : ''}`).join(', ');

  function renderParticipants(participants, bodyId, countId, totalCount) {
    const body = el(bodyId);
    const countEl = el(countId);
    if (!body) return;
    const total = Number.isFinite(Number(totalCount)) && Number(totalCount) > 0 ? Number(totalCount) : (participants || []).length;
    if (!participants || participants.length === 0) {
      body.innerHTML = '<div class="exam-participants-empty">// No participants yet</div>';
      if (countEl) countEl.textContent = `(${total})`;
      return;
    }
    if (countEl) countEl.textContent = `(${total})`;
    participants = participants.slice(-PARTICIPANT_PANEL_LIMIT);
    const isMentor = bodyId === 'mentor-participants-body' && state.mentor.status !== 'waiting';
    body.innerHTML = participants.map(p => `
      <div class="exam-participant-row">
        <div class="exam-participant-icon">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/></svg>
        </div>
        <div class="exam-participant-info">
          <div class="exam-participant-name">${p.name || 'Unknown'}</div>
          <div class="exam-participant-meta">
            <span>${p.rollNo || '-'}</span>
            <span class="exam-participant-branch">${p.branch || '-'}${p.section ? ' (Sec ' + p.section + ')' : ''}</span>
          </div>
        </div>
        <span class="exam-participant-time">${timeAgo(p.joinedAt)}</span>
        ${isMentor ? `
          <div style="display:flex; gap:6px; width:100%; justify-content:flex-end; margin-top:4px;">
            <button class="phbtn" style="width:auto;height:auto;color:${(p.fullscreenExits || p.copyPasteAttempts) ? '#f59e0b' : '#858585'};padding:3px 7px;border:1px solid ${(p.fullscreenExits || p.copyPasteAttempts) ? 'rgba(245,158,11,0.3)' : 'var(--border)'};border-radius:4px;background:rgba(245,158,11,0.05);font-size:11px;display:flex;align-items:center;gap:3px;cursor:pointer"
              onclick="ExamPortal.mentor.showFlaggedDetails('${p.name.replace(/'/g, "\\'")}', ${p.fullscreenExits || 0}, ${p.copyPasteAttempts || 0}, ${p.lastFlaggedAt || 0}, '${p.studentId}', '${strictText(p.strictViolations)}')"
              title="View proctoring logs">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"/></svg>
              Flags: ${(p.fullscreenExits || 0) + (p.copyPasteAttempts || 0) + strictTotal(p.strictViolations)}
            </button>
            
            <button class="phbtn" style="width:auto;height:auto;color:#ff4d4d;padding:3px 7px;border:1px solid rgba(255,77,77,0.3);border-radius:4px;background:rgba(255,77,77,0.1);font-size:11px;display:flex;align-items:center;gap:3px;cursor:pointer"
              onclick="ExamPortal.mentor.removeStudent('${p.studentId}', '${p.name.replace(/'/g, "\\'")}')"
              title="Remove student from test">
              <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>
              Remove
            </button>
          </div>
        ` : ''}
      </div>
    `).join('');
  }

  // ── Main navigation ────────────────────────────────────────────────────────
  function showRoleSelection() {
    // The portal can be explored without an account. Authentication is
    // required by the create/join/submit actions below.
    showPanel('exam-role-panel');
  }

  // `keepSession` leaves the saved exam in this browser, so it can still be resumed.
  function resetStudentState({ keepSession = false } = {}) {
    // 1. Clear intervals & timeouts
    if (state.student.pollInterval) {
      clearInterval(state.student.pollInterval);
    }
    clearInterval(state.student.waitCountdown);
    clearTimeout(state.student.waitStartTimer);
    clearTimeout(state.student.waitWarmTimer);
    clearTimeout(state.student.waitRetryTimer);
    state.student.scheduleWatchAt = null;
    state.student.waitScheduleKey = null;
    state.student.waitStartingSince = null;
    state.student.waitTick = null;
    state.student.testResults = {};
    const roomInput = el('student-room-id');
    if (roomInput) roomInput.readOnly = false;
    if (state.student.timerInterval) {
      clearInterval(state.student.timerInterval);
    }
    Object.values(state.student.saves).forEach(save => clearTimeout(save.timer));
    state.student.saves = {};

    // 2. Destroy CodeMirror instance
    if (state.student.examEditor) {
      try {
        state.student.examEditor.toTextArea();
      } catch (e) {}
      state.student.examEditor = null;
    }

    // 3. Clear localStorage credentials
    localStorage.removeItem('exam_student_id');
    localStorage.removeItem('exam_student_room');
    if (!keepSession) clearExamSession('student');

    // 4. Reset entire student namespace object properties
    state.student.roomId = null;
    state.student.studentId = null;
    state.student.name = '';
    state.student.rollNo = '';
    state.student.branch = '';
    state.student.questions = [];
    state.student.datasets = [];
    state.student.roomStatus = 'live';
    state.student.fullscreenMode = false;
    state.student.fullscreenActive = false;
    state.student.blockCopyPaste = false;
    state.student.strict = false;
    state.student.strictStopped = false;
    ExamGuard.release();
    state.student.maxFullscreenExits = null;
    state.student.fullscreenExitCount = 0;
    state.student.status = {};
    state.student.pollInterval = null;
    state.student.timerInterval = null;
    state.student.timerMinutes = null;
    state.student.timeIsUp = false;
    clearInterval(state.student.fullscreenWatchInterval);
    state.student.fullscreenWatchInterval = null;
    state.student.currentQIdx = null;
    state.student.ignoreFullscreenChange = false;
    state.student.finalSubmissionConfirmed = false;
    state.student.finalSubmissionInFlight = false;
    restoreHandInButton();
    state.student.copiedFromEditor = false;
    state.student.lastInternalCopiedText = '';
    state.student.isPasting = false;
    state.student.lastRunOutput = null;
    state.student.hasRunOnce = false;
    state.student.activeTab = 'readme';
    state.student.sampleCases = [];
    state.student.runResults = {};
    state.student.activeConsoleTab = null;
    state.student.customStdin = '';

    // 5. Clean up Exam Portal DOM elements completely to prevent visual artifacts
    const yoursPane = el('student-pane-yours');
    if (yoursPane) yoursPane.innerHTML = '<span style="color:var(--text3)">// Run a query to see output here</span>';

    const expectedPane = el('student-pane-expected');
    if (expectedPane) expectedPane.innerHTML = '<span style="color:var(--text3)">// Select or run a query to load expected preview</span>';

    const stdinInput = el('student-stdin-input');
    if (stdinInput) {
      stdinInput.value = '';
      stdinInput.readOnly = false;
      stdinInput.style.opacity = '1';
    }

    if (typeof studentNS !== 'undefined' && studentNS && studentNS.resetConsoleForQuestion) studentNS.resetConsoleForQuestion();
    const consoleStatus = el('student-console-status');
    if (consoleStatus) {
      consoleStatus.textContent = '— Ready';
      consoleStatus.style.color = 'var(--text3)';
    }

    const tabsBar = el('student-console-tabs-bar');
    if (tabsBar) {
      tabsBar.innerHTML = '';
    }

    const qProgress = el('student-q-progress');
    if (qProgress) {
      qProgress.textContent = 'Q 0/0';
    }
  }

  function exitToHome() {
    hideAllExam();
    resetStudentState();
    // Ensure intro is shown
    showView('intro');
  }

  function selectRole(role) {
    state.mentor.isPlayback = false;
    if (role === 'mentor') {
      restoreCreateDraft();
      syncCreateForm();
      showPanel('exam-mentor-create-panel');
      createRoomIds.start();
      // With a mouse and keyboard, start in the title (on a phone that would open the keyboard).
      setTimeout(() => {
        if (createPanelOpen() && !el('mentor-title').value && !document.body.classList.contains('auth-open')
          && window.matchMedia('(pointer: fine)').matches) el('mentor-title').focus();
      }, 50);
    } else {
      // The router also opens this form while the account is still loading, or when the server did not answer:
      // the saved exam must survive that. Joining another room replaces it.
      resetStudentState({ keepSession: true });
      showPanel('exam-student-join-panel');
    }
  }

  // ── Mentor: the room ID of the new exam room ───────────────────────────────
  // One reservation is held while the form is open (retries, renewal and
  // sign-in are handled by CodeLeafRoomIds.keep); creating the room redeems it.
  const createRoomIds = CodeLeafRoomIds.keep('/api/exam/new-room-id', {
    active: createPanelOpen,
    onChange: ids => {
      if (!createPanelOpen()) return;   // another screen uses state.mentor.roomId now
      state.mentor.roomId = ids.roomId;
      const row = el('mentor-room-id-row');
      row.dataset.status = ids.status;
      row.dataset.renewed = ids.renewed ? '1' : '';
      el('mentor-room-id-display').textContent = ids.display || ids.message;
    }
  });

  // The form belongs to one account: signing out, or in as someone else, clears it.
  let createLastUserId = '';
  window.addEventListener('codeleaf:auth-changed', event => {
    const userId = event.detail ? String(event.detail.id || '') : '';
    const owner = createDraftOwner || createLastUserId;
    if (userId ? owner && owner !== userId : createLastUserId) resetCreateForm();
    createLastUserId = userId;
  });

  // ── MENTOR NAMESPACE ───────────────────────────────────────────────────────
  const mentor = {

    copyInviteLink() {
      const rid = state.mentor.roomId;
      if (!rid || !window.CodeLeafRoomIds) return;
      copyText(CodeLeafRoomIds.inviteUrl(rid));
      flashCopied(el('btn-invite-link'));
      showExamToast('Invite link copied: students open it to join');
    },

    copyNewRoomId(button) {
      if (!state.mentor.roomId) return;
      copyText(fmtRoomId(state.mentor.roomId));
      mentor._showCopied(button);
    },

    copyNewInviteLink(button) {
      if (!state.mentor.roomId) return;
      copyText(CodeLeafRoomIds.inviteUrl(state.mentor.roomId));
      mentor._showCopied(button);
    },

    // "Copied" on the button itself; its width stays the same.
    _showCopied(button) {
      if (!button) return;
      button.dataset.label = button.dataset.label || button.textContent;
      button.style.minWidth = `${button.offsetWidth}px`;
      button.textContent = 'Copied';
      button.classList.add('is-copied');
      clearTimeout(button._copiedTimer);
      button._copiedTimer = setTimeout(() => {
        button.textContent = button.dataset.label;
        button.style.minWidth = '';
        button.classList.remove('is-copied');
      }, 1400);
    },

    retryRoomId() { createRoomIds.retry(); },

    signInForRoomId() { createRoomIds.signIn(); },

    toggleScheduleField(checked) {
      el('mentor-schedule-field').classList.toggle('is-off', !checked);
      const input = el('mentor-schedule-at');
      // Start from "now" (the earliest allowed minute) unless the mentor already chose a time.
      if (!input.dataset.bound) {
        input.dataset.bound = '1';
        input.addEventListener('input', () => { input.dataset.touched = '1'; });
      }
      if (checked && input.dataset.touched !== '1') input.value = toLocalInput(earliestStart());
      input.min = toLocalInput(earliestStart());
      if (!checked) setFieldError('mentor-schedule-at', '');
    },

    copyRoomId() {
      const rid = state.mentor.roomId;
      if (rid) {
        copyText(fmtRoomId(rid));
        flashCopied(el('mentor-room-copy'));
        // Brief visual feedback
        const badge = el('mentor-room-id-badge') || el('mentor-dash-room-id');
        if (badge) {
          const prev = badge.textContent;
          badge.style.color = 'var(--green2)';
          setTimeout(() => badge.style.color = '', 800);
        }
      }
    },

    toggleParticipantsPanel() {
      mentor.setParticipantsOpen(!state.mentor.participantsOpen);
    },

    setParticipantsOpen(open) {
      state.mentor.participantsOpen = Boolean(open);
      const panel = el('mentor-participants-panel');
      const sidebar = document.querySelector('#exam-mentor-dash-panel .exam-dash-right');
      const button = el('btn-toggle-participants');
      const isWaiting = state.mentor.status === 'waiting';
      if (panel) panel.style.display = isWaiting && state.mentor.participantsOpen ? 'flex' : 'none';
      if (sidebar) sidebar.style.display = isWaiting && state.mentor.participantsOpen ? 'flex' : 'none';
      if (button) {
        button.style.display = isWaiting ? 'flex' : 'none';
        button.classList.toggle('active', state.mentor.participantsOpen);
        button.title = state.mentor.participantsOpen ? 'Hide participants' : 'Show participants';
      }
    },

    toggleTimed(checked) {
      mentor._toggleLimit('mentor-duration', 'mentor-duration-field', checked);
    },

    toggleFullscreenRule(checked) {
      mentor._toggleLimit('mentor-max-exits', 'mentor-max-exits-field', checked);
    },

    toggleCopyPasteRule(checked) {
      mentor._toggleLimit('mentor-max-copypaste', 'mentor-max-copypaste-field', checked);
    },

    // Strict proctoring needs the other two rules, so they stay on with it.
    toggleStrictRule(checked) {
      el('mentor-strict-field').classList.toggle('is-off', !checked);
      [['mentor-fullscreen-toggle', 'toggleFullscreenRule'], ['mentor-block-copypaste-toggle', 'toggleCopyPasteRule']].forEach(([id, show]) => {
        el(id).disabled = checked;
        if (checked && !el(id).checked) {
          el(id).checked = true;
          mentor[show](true);
        }
      });
    },

    _toggleLimit(inputId, fieldId, checked) {
      el(fieldId).classList.toggle('is-off', !checked);
      if (!checked) setFieldError(inputId, '');
    },

    showFlaggedDetails(studentName, fullscreenExits, copyPasteAttempts, lastFlaggedAt, studentId = '', strict = '') {
      const timeStr = lastFlaggedAt ? new Date(lastFlaggedAt * 1000).toLocaleString() : 'Never';
      const modal = el('exam-warning-modal');
      const title = el('warning-modal-title');
      const message = el('warning-modal-message');
      const btn = el('warning-modal-btn');
      if (!modal || !title || !message || !btn) return;
      title.textContent = `Proctoring log · ${studentName}`;
      title.style.color = '#dcb66a';
      message.innerHTML = `
        <div class="exam-proctor-summary">
          <div class="exam-proctor-metric"><span>Fullscreen exits</span><strong>${Number(fullscreenExits) || 0}</strong></div>
          <div class="exam-proctor-metric"><span>Copy / paste attempts</span><strong>${Number(copyPasteAttempts) || 0}</strong></div>
        </div>
        ${strict ? `<div class="exam-proctor-last-flag"><span>Blocked for</span><strong>${escapeExamHtml(strict)}</strong></div>` : ''}
        <div class="exam-proctor-last-flag"><span>Last flagged event</span><strong>${escapeExamHtml(timeStr)}</strong></div>
        ${strict ? '<div class="exam-proctor-shots" id="exam-proctor-shots">Loading the screenshots…</div>' : ''}
      `;
      if (strict) mentor._showEvidence(studentId);
      btn.onclick = () => modal.classList.remove('open');
      modal.classList.add('exam-proctor-log-modal');
      modal.classList.add('open');
      if (btn) {
        btn.className = 'exam-btn exam-btn-secondary exam-btn-full';
        btn.style.cssText = '';
        btn.textContent = 'Close Log';
      }
    },

    // The pictures the student's browser sent. They arrive a few seconds after the block, so an empty list is asked again.
    async _showEvidence(studentId, tries = 5) {
      const box = el('exam-proctor-shots');
      if (!box) return;
      const room = String(state.mentor.roomId || '').replace(/\D/g, '');
      const res = await apiCall(`/api/v1/proctoring/exams/${room}/participants/${encodeURIComponent(studentId)}/evidence`);
      if (!box.isConnected) return;
      const items = (res && res.items) || [];
      if (items.length) {
        box.innerHTML = items.map(item => `<a href="${esc(item.url)}" target="_blank" rel="noopener"><img src="${esc(item.url)}" alt="The student's screen"/><span>${esc(new Date(item.createdAt).toLocaleTimeString())}</span></a>`).join('');
        return;
      }
      box.textContent = !res || !res.items ? 'The screenshots could not be loaded.' : 'No screenshot has arrived. The student may have closed the browser or stopped the share.';
      if (tries > 1) setTimeout(() => mentor._showEvidence(studentId, tries - 1), 3000);
    },

    // Tells the mentor about each student strict proctoring blocks while the dashboard is open.
    _announceBlocked(res) {
      const kicked = res.kicked || {};
      const known = state.mentor.knownKicked;
      state.mentor.knownKicked = { roomId: state.mentor.roomId, ids: new Set(Object.keys(kicked)) };
      if (!known || known.roomId !== state.mentor.roomId) return;
      const fresh = (res.participants || []).filter(p => p.strictViolations && kicked[p.studentId] && !known.ids.has(p.studentId));
      if (fresh.length === 1) showExamToast(`${fresh[0].name} was blocked. ${kicked[fresh[0].studentId]} See Removed.`, 9000);
      else if (fresh.length) showExamToast(`${fresh.length} students were blocked by strict proctoring. See Removed.`, 9000);
    },

    async createRoom() {
      const wrong = CREATE_FIELDS.filter(id => !checkCreateField(id));
      if (wrong.length) { el(wrong[0]).focus(); return; }
      if (window.Auth && !Auth.user) {
        Auth.require(() => ExamPortal.mentor.createRoom());
        return;
      }
      if (el('btn-create-room').disabled) return;
      showFormError(el('mentor-create-err'), '');

      const title = el('mentor-title').value.trim();
      const timed = el('mentor-timed-toggle').checked;
      const duration = parseInt(el('mentor-duration').value) || 60;
      const fullscreenMode = el('mentor-fullscreen-toggle').checked;
      const blockCopyPaste = el('mentor-block-copypaste-toggle').checked;
      const strictProctoring = el('mentor-strict-toggle').checked;
      const maxFullscreenExits = parseInt(el('mentor-max-exits').value) || 5;
      const maxCopyPasteAttempts = Math.max(1, Math.min(parseInt(el('mentor-max-copypaste').value) || 3, 50));
      const mentorId = state.mentor.mentorId || genId();
      const { roomId, token } = createRoomIds.current();
      const scheduledStartAt = el('mentor-schedule-toggle').checked
        ? Math.floor(new Date(el('mentor-schedule-at').value).getTime() / 1000) : 0;

      setFormBusy('btn-create-room', 'Creating…');

      const payload = {
        title, mentorId, timed, duration, roomId, roomIdToken: token, scheduledStartAt,
        fullscreenMode, blockCopyPaste, strictProctoring, maxFullscreenExits, maxCopyPasteAttempts
      };
      let res = await apiCall('/api/exam/room/create', 'POST', payload);
      if (res.status !== 'ok' && roomId && /reservation|already in use/i.test(String(res.error || ''))) {
        // The reservation was lost on the way: the server picks another ID.
        res = await apiCall('/api/exam/room/create', 'POST', { ...payload, roomId: '', roomIdToken: '' });
        if (res.status === 'ok') showExamToast(`The reserved ID had run out. This room's ID is ${fmtRoomId(res.roomId)}.`);
      }

      if (res.status === 'ok') {
        createRoomIds.used();
        state.mentor.roomId = res.roomId || roomId;
        state.mentor.scheduledStartAt = res.scheduledStartAt ? Number(res.scheduledStartAt) : null;
        state.mentor.scheduleReady = false;
        state.mentor.revealHiddenFailures = false;
        state.mentor.mentorId = res.mentorId || mentorId;
        state.mentor.title = title;
        state.mentor.timed = timed;
        state.mentor.duration = duration;
        state.mentor.fullscreenMode = fullscreenMode;
        state.mentor.blockCopyPaste = blockCopyPaste;
        state.mentor.strictProctoring = strictProctoring;
        state.mentor.maxFullscreenExits = maxFullscreenExits;
        state.mentor.maxCopyPasteAttempts = maxCopyPasteAttempts;
        state.mentor.status = 'waiting';
        state.mentor.questions = [];
        state.mentor.datasets = [];

        // Persist to localStorage
        localStorage.setItem('exam_mentor_id', state.mentor.mentorId);
        localStorage.setItem('exam_room_id', state.mentor.roomId);

        // If a pre-loaded paper exists, import its questions & datasets now
        if (state.mentor.pendingPaper) {
          const importProgress = createButtonProgress(el('btn-create-room'));
          importProgress.update(0, 1, 'Importing paper');
          try {
            await mentor.loadPaperData(state.mentor.roomId, state.mentor.mentorId, state.mentor.pendingPaper,
              (done, total, text) => importProgress.update(done, total, text));
          } finally {
            importProgress.done();
          }
        }

        setFormBusy('btn-create-room', '');
        resetCreateForm();

        mentor.initDashboard();
      } else {
        setFormBusy('btn-create-room', '');
        showFormError(el('mentor-create-err'), formProblem(res, 'The room could not be created'));
      }
    },

    loadPaperForCreate(input) {
      const file = input.files[0];
      if (!file) return;
      const failed = message => showFormError(el('mentor-paper-err'), message);
      failed('');
      const reader = new FileReader();
      reader.onerror = () => failed(`${file.name} could not be read`);
      reader.onload = (e) => {
        let paper = null;
        try { paper = JSON.parse(e.target.result); } catch (err) { /* reported below */ }
        if (!paper || !Array.isArray(paper.questions)) {
          failed(`${file.name} is not a saved paper`);
          return;
        }
        state.mentor.pendingPaper = paper;
        state.mentor.pendingPaperName = file.name;

        // The paper brings its own title and rules.
        const on = value => value === '1' || value === true;
        el('mentor-title').value = paper.title || 'Imported Quiz';
        el('mentor-timed-toggle').checked = on(paper.timed);
        el('mentor-duration').value = parseInt(paper.duration) || 60;
        el('mentor-fullscreen-toggle').checked = on(paper.fullscreenMode);
        el('mentor-max-exits').value = parseInt(paper.maxFullscreenExits) || 5;
        el('mentor-block-copypaste-toggle').checked = on(paper.blockCopyPaste);
        el('mentor-max-copypaste').value = parseInt(paper.maxCopyPasteAttempts) || 3;
        el('mentor-strict-toggle').checked = on(paper.strictProctoring);
        syncCreateForm();
        CREATE_FIELDS.forEach(checkCreateField);
        saveCreateDraft();
      };
      reader.readAsText(file);
      input.value = '';
    },

    removePaperForCreate() {
      state.mentor.pendingPaper = null;
      state.mentor.pendingPaperName = '';
      showFormError(el('mentor-paper-err'), '');
      syncCreateForm();
      saveCreateDraft();
      el('btn-load-paper-create').focus();
    },

    async loadPaperData(roomId, mentorId, paper, onProgress) {
      try {
        const datasetIdMap = {};
        const paperDatasets = paper.datasets || [];
        const mediaCount = (paper.questions || []).reduce((n, q) => n + (Array.isArray(q.mediaData) ? q.mediaData.length : 0), 0);
        const totalSteps = paperDatasets.length + 1 + mediaCount;   // datasets, the question list, images
        let doneSteps = 0;
        const report = text => { if (onProgress) onProgress(doneSteps, totalSteps, text); };

        // 1. Sequentially upload each dataset
        for (const [dsIndex, ds] of paperDatasets.entries()) {
          report(`Dataset ${dsIndex + 1} of ${paperDatasets.length}`);
          try {
            const res = await apiCall(`/api/exam/room/${roomId}/dataset`, 'POST', {
              mentorId,
              name: ds.name,
              docs: ds.docs || [],
            });
            if (res.status === 'ok') {
              datasetIdMap[ds.datasetId] = res.datasetId;
              state.mentor.datasets.push({
                datasetId: res.datasetId,
                name: res.name,
                collection: res.collection,
                docCount: res.docCount,
              });
            }
          } catch (e) {
            console.error("Failed to load dataset:", ds.name, e);
          }
          doneSteps++;
        }

        // 2. Map dataset IDs inside questions
        const questions = (paper.questions || []).map(q => {
          const mappedQ = { ...q };
          if (!mappedQ.datasetIds) {
            mappedQ.datasetIds = mappedQ.datasetId ? [mappedQ.datasetId] : [];
          }
          mappedQ.datasetIds = mappedQ.datasetIds.map(id => datasetIdMap[id] || id);
          if (mappedQ.datasetId) {
            mappedQ.datasetId = datasetIdMap[mappedQ.datasetId] || mappedQ.datasetId;
          }
          return mappedQ;
        });

        // 2b. Detach embedded media payloads (re-uploaded after questions exist)
        const mediaByQId = {};
        questions.forEach(q => {
          if (Array.isArray(q.mediaData) && q.mediaData.length > 0) {
            mediaByQId[q.id] = q.mediaData;
            delete q.mediaData;
          }
        });

        // 3. Save the questions to Redis
        state.mentor.questions = questions;
        report(`Saving ${questions.length} questions`);
        await apiCall(`/api/exam/room/${roomId}/questions`, 'POST', {
          mentorId,
          questions
        });
        doneSteps++;

        // 4. Re-upload embedded media files and rewrite [media:<id>] tokens
        let mediaReuploaded = 0;
        for (const q of questions) {
          const mediaList = mediaByQId[q.id];
          if (!mediaList) continue;
          q.media = Array.isArray(q.media) ? q.media : [];
          for (const md of mediaList) {
            report('Uploading images');
            try {
              const blob = await (await fetch(md.dataUri)).blob();
              const form = new FormData();
              form.append('mentorId', mentorId);
              form.append('file', blob, md.filename || 'media');
              const uploadRes = await fetch(`/api/exam/room/${roomId}/question/${q.id}/media`, { method: 'POST', body: form });
              const uploadJson = await uploadRes.json().catch(() => ({}));
              if (uploadRes.ok && uploadJson.status === 'ok' && uploadJson.media) {
                const oldId = md.id;
                const newId = uploadJson.media.id;
                if (oldId !== newId) {
                  q.text = (q.text || '').split(`[media:${oldId}]`).join(`[media:${newId}]`);
                }
                q.media = q.media.filter(x => x.id !== oldId);
                q.media.push(uploadJson.media);
                mediaReuploaded++;
              }
            } catch (mediaErr) {
              console.error('Failed to re-upload media for question', q.id, mediaErr);
            }
            doneSteps++;
          }
        }
        if (mediaReuploaded > 0) {
          await apiCall(`/api/exam/room/${roomId}/questions`, 'POST', {
            mentorId,
            questions
          });
        }

      } catch (err) {
        console.error("Error loading paper data:", err);
        showExamAlert("Failed to load paper questions completely: " + err.message, { title: 'Load Error', danger: true });
      }
    },


    async exportPaper() {
      if (!state.mentor.roomId || !state.mentor.mentorId) return;
      try {
        const res = await apiCall(`/api/exam/room/${state.mentor.roomId}/paper?mentorId=${state.mentor.mentorId}`);
        if (res.status === 'ok') {
          // Embed media files as base64 data URIs so the export is fully self-contained
          for (const q of res.questions || []) {
            if (!Array.isArray(q.media) || q.media.length === 0) continue;
            q.mediaData = [];
            for (const m of q.media) {
              try {
                const mediaRes = await fetch(`/api/exam/room/${state.mentor.roomId}/media/${m.id}`);
                if (!mediaRes.ok) continue;
                const blob = await mediaRes.blob();
                const dataUri = await new Promise((resolve, reject) => {
                  const reader = new FileReader();
                  reader.onload = () => resolve(reader.result);
                  reader.onerror = reject;
                  reader.readAsDataURL(blob);
                });
                q.mediaData.push({ id: m.id, filename: m.filename || 'media', contentType: m.contentType || blob.type, size: m.size || blob.size, dataUri });
              } catch (mediaErr) {
                console.error('Failed to embed media', m.id, mediaErr);
              }
            }
            if (q.mediaData.length === 0) delete q.mediaData;
          }
          const blob = new Blob([JSON.stringify(res, null, 2)], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `${res.title.replace(/\s+/g, '_')}_questions.json`;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          URL.revokeObjectURL(url);
        } else {
          showExamAlert(res.error || 'Failed to export question paper', { title: 'Export Failed', danger: true });
        }
      } catch (e) {
        showExamAlert('Failed to connect to export question paper', { title: 'Export Failed', danger: true });
      }
    },

    // A different room must never show anything from the previous one.
    _resetRoomWorkspace() {
      if (typeof mentor._cleanupMentorMiniEditors === 'function') mentor._cleanupMentorMiniEditors();
      state.mentor.currentQId = null;
      state.mentor.lb = null;
      state.mentor.lbRowsById = {};
      mentor._clearPendingDeletes();
      state.mentor.lastSavedBody = null;
      state.mentor.participantCount = 0;
      state.mentor.lbPrev = null;
      state.mentor.leaderboardData = [];
      const qeditor = el('mentor-qeditor');
      if (qeditor && MENTOR_QEDITOR_EMPTY) qeditor.innerHTML = MENTOR_QEDITOR_EMPTY;
      const tbody = el('mentor-lb-tbody');
      if (tbody) tbody.innerHTML = '<tr><td colspan="10" class="exam-lb-empty">// Waiting for submissions...</td></tr>';
      const search = el('mentor-lb-search');
      if (search) search.value = '';
      state.mentor.renderedRoomId = state.mentor.roomId;
    },

    initDashboard() {
      const { roomId, title, status } = state.mentor;
      if (state.mentor.renderedRoomId !== roomId) {
        mentor._resetRoomWorkspace();
        if (typeof mentor._renderQList === 'function') mentor._renderQList();
      }

      // Update header
      el('mentor-dash-title').textContent = title || 'Exam Room';
      el('mentor-dash-title').title = title || '';
      if (el('mentor-dash-room-id')) el('mentor-dash-room-id').textContent = fmtRoomId(roomId);
      if (el('mentor-top-room-id')) el('mentor-top-room-id').textContent = fmtRoomId(roomId);
      clearInterval(state.mentor.scheduleTimer);
      state.mentor.scheduleTimer = setInterval(() => mentor._renderSchedule(), 1000);

      // Update status chip
      mentor._updateStatusUI(status);

      // Counts
      mentor._updateQCounts();

      // Start polling participants
      mentor._startParticipantPoll();

      showPanel('exam-mentor-dash-panel');
      window.CodeLeafRouter?.navigate?.('/createExam');
      if (!state.mentor.isPlayback && state.mentor.roomId) {
        saveExamSession('mentor', { roomId: state.mentor.roomId, mentorId: state.mentor.mentorId });
      }
      mentor.setParticipantsOpen(false);
      mentor.setTab('questions');

      // Auto-select first question if questions are loaded and none is currently active
      if (state.mentor.questions && state.mentor.questions.length > 0 && !state.mentor.currentQId) {
        mentor.selectQuestion(state.mentor.questions[0].id);
      }
    },

    // ── Scheduled start, settings, paper menu, discard ─────────────────────
    _applyServerSchedule(meta) {
      if (!meta) return;
      state.mentor.scheduledStartAt = meta.scheduledStartAt ? Number(meta.scheduledStartAt) : null;
      mentor._setScheduleReady(meta.scheduleReady === '1' || meta.scheduleReady === true);
    },

    // The server withdraws the confirmation when the paper changes; say so once.
    _setScheduleReady(ready) {
      const was = !!state.mentor.scheduleReady;
      state.mentor.scheduleReady = !!ready;
      if (was && !ready && state.mentor.scheduledStartAt && !state.mentor.confirming && state.mentor.status === 'waiting') {
        showExamToast('The paper changed, so the schedule needs confirming again.');
      }
      mentor._renderSchedule();
    },

    _applyServerSettings(meta) {
      const pop = el('exam-settings-pop');
      if (!meta || (pop && !pop.hidden)) return;   // never overwrite what the mentor is editing
      const on = value => value === '1' || value === 1 || value === true;
      const before = Number(state.mentor.duration);
      Object.assign(state.mentor, {
        timed: on(meta.timed),
        duration: parseInt(meta.duration, 10) || 60,
        fullscreenMode: on(meta.fullscreenMode),
        blockCopyPaste: on(meta.blockCopyPaste),
        strictProctoring: on(meta.strictProctoring),
        maxFullscreenExits: parseInt(meta.maxFullscreenExits, 10) || 5,
        maxCopyPasteAttempts: parseInt(meta.maxCopyPasteAttempts, 10) || 3,
        revealHiddenFailures: on(meta.revealHiddenFailures),
      });
      // Time was added, perhaps after the countdown had already stopped at zero.
      if (state.mentor.status === 'live' && state.mentor.duration > before) mentor._startTimer();
    },

    // Top-bar schedule chip and the main button follow the schedule's state.
    _renderSchedule() {
      const m = state.mentor;
      const waiting = m.status === 'waiting' && !m.isPlayback;
      const at = Number(m.scheduledStartAt || 0);
      const ready = !!m.scheduleReady;
      const now = serverClock.now();
      const chip = el('mentor-schedule-chip');
      if (chip) {
        const show = waiting && !!at;
        chip.hidden = !show;
        if (show) {
          const remaining = at * 1000 - now;
          chip.classList.toggle('is-ready', ready);
          chip.classList.toggle('is-pending', !ready);
          el('mentor-schedule-chip-text').textContent = ready
            ? `${fmtWhen(at)} · ${remaining > 0 ? 'in ' + fmtCountdown(remaining) : 'starting…'}`
            : `${fmtWhen(at)} · not confirmed`;
          chip.title = ready
            ? 'The exam opens by itself at this time. Click to change it.'
            : 'Students wait until you confirm the schedule. Click to change the time.';
        }
      }
      mentor._syncStartButton(waiting, at, ready, now);
    },

    _syncStartButton(waiting, at, ready, now) {
      const button = el('btn-start-exam');
      const label = el('btn-start-exam-label');
      if (!button || !label || button.classList.contains('exam-btn-progress')) return;   // a task is running
      button.classList.remove('is-confirm', 'is-secondary');
      button.disabled = false;
      let text = 'Start Exam';
      let title = '';
      if (waiting && at) {
        const remaining = at * 1000 - now;
        if (remaining > 0 && !ready) {
          text = 'Confirm schedule';
          title = 'Prepare the paper so the exam can open by itself at the scheduled time';
          button.classList.add('is-confirm');
        } else if (remaining > 0) {
          text = 'Start now';
          title = 'Start before the scheduled time';
          button.classList.add('is-secondary');
        } else if (ready) {
          text = 'Starting…';
          button.disabled = true;
        } else {
          title = 'The scheduled time passed without a confirmation: start the exam yourself';
        }
      }
      label.textContent = text;
      button.title = title;
    },

    // Prepares the paper (freezes expected answers) and confirms the schedule,
    // so the exam opens by itself at the scheduled time.
    async confirmSchedule() {
      const at = Number(state.mentor.scheduledStartAt || 0);
      if (!at) { mentor.openSettings(); return; }
      if (!state.mentor.questions.length) {
        showExamAlert('Add at least one question before confirming the schedule.', { title: 'No Questions', danger: true });
        return;
      }
      if (at * 1000 < serverClock.now() + 60 * 1000) {
        showExamAlert('The start time is less than a minute away or has passed. Open Settings to pick a new time, or choose Start Exam to begin now.', { title: 'Schedule Too Close', danger: true });
        return;
      }
      state.mentor.confirming = true;
      try {
        await mentor.flushPendingDeletes();
        if (!(await mentor._prepareQuestions({ button: el('btn-start-exam'), verb: 'confirming the schedule' }))) return;
        const res = await apiCall(`/api/exam/room/${state.mentor.roomId}/schedule`, 'POST', {
          mentorId: state.mentor.mentorId,
          scheduledStartAt: at,
          ready: true,
          ...tzInfo(at * 1000),
        });
        if (res.status !== 'ok') {
          showExamAlert(res.error || 'Could not confirm the schedule.', { title: 'Schedule Failed', danger: true });
          return;
        }
        state.mentor.scheduledStartAt = res.scheduledStartAt ? Number(res.scheduledStartAt) : null;
        state.mentor.scheduleReady = !!res.scheduleReady;
        showExamToast(`Confirmed: the exam opens by itself ${fmtWhen(state.mentor.scheduledStartAt)}`);
        setTimeout(() => reportMentorMail(res.mail), 3300);
      } finally {
        state.mentor.confirming = false;
        mentor._renderSchedule();
      }
    },

    // ── Paper menu ─────────────────────────────────────────────────────────
    togglePaperMenu(event) {
      if (event) event.stopPropagation();
      const menu = el('paper-menu');
      const button = el('btn-paper-menu');
      if (!menu || !button) return;
      if (!menu.hidden) { mentor.closePaperMenu(); return; }
      mentor.closeSettings();
      menu.hidden = false;
      button.setAttribute('aria-expanded', 'true');
      button.classList.remove('is-new');
      try { localStorage.setItem('codeleaf.paperMenuSeen', '1'); } catch (e) { /* storage unavailable */ }
      const items = () => [...menu.querySelectorAll('.exam-menu-item')].filter(item => item.offsetParent !== null);
      const onKey = e => {
        if (e.key === 'Escape') { mentor.closePaperMenu(); button.focus(); }
        else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const list = items();
          const at = list.indexOf(document.activeElement);
          list[(at + (e.key === 'ArrowDown' ? 1 : list.length - 1)) % list.length].focus();
        }
      };
      const onOutside = e => { if (!menu.contains(e.target) && !button.contains(e.target)) mentor.closePaperMenu(); };
      mentor._paperMenuOff = () => {
        document.removeEventListener('keydown', onKey, true);
        document.removeEventListener('mousedown', onOutside, true);
      };
      document.addEventListener('keydown', onKey, true);
      document.addEventListener('mousedown', onOutside, true);
      const first = items()[0];
      if (first) first.focus();
    },

    closePaperMenu() {
      const menu = el('paper-menu');
      const button = el('btn-paper-menu');
      if (menu) menu.hidden = true;
      if (button) button.setAttribute('aria-expanded', 'false');
      if (mentor._paperMenuOff) { mentor._paperMenuOff(); mentor._paperMenuOff = null; }
    },

    paperMenuAction(action) {
      mentor.closePaperMenu();
      const run = { export: () => mentor.exportPaper(), settings: () => mentor.openSettings(), email: () => mentor.emailDetails(), discard: () => mentor.discardPaper() }[action];
      if (run) run();
    },

    // ── Exam settings ──────────────────────────────────────────────────────
    openSettings() {
      const m = state.mentor;
      const pop = el('exam-settings-pop');
      if (!pop || m.isPlayback || m.status === 'ended') return;
      mentor.closePaperMenu();
      const live = m.status === 'live';
      el('set-timed').checked = !!m.timed;
      el('set-duration').value = m.duration || 60;
      el('set-fs').checked = !!m.fullscreenMode;
      el('set-fs-max').value = m.maxFullscreenExits || 5;
      el('set-cp').checked = !!m.blockCopyPaste;
      el('set-cp-max').value = m.maxCopyPasteAttempts || 3;
      el('set-strict').checked = !!m.strictProctoring;
      el('set-reveal').checked = !!m.revealHiddenFailures;
      const at = Number(m.scheduledStartAt || 0);
      el(at ? 'set-start-scheduled' : 'set-start-manual').checked = true;
      el('set-start-at').min = toLocalInput(earliestStart());
      el('set-start-at').value = toLocalInput(at ? new Date(at * 1000) : earliestStart());
      ['set-timed', 'set-duration', 'set-fs', 'set-cp', 'set-strict'].forEach(id => { el(id).disabled = live; });
      el('set-start-section').style.display = live ? 'none' : '';
      el('exam-settings-lock').textContent = live ? 'Time limit, fullscreen, copy & paste and strict proctoring are locked while the exam runs.' : '';
      el('exam-settings-err').style.display = 'none';
      pop.hidden = false;
      if (el('exam-settings-scrim')) el('exam-settings-scrim').hidden = false;
      mentor._settingsRefresh();
      const onKey = e => { if (e.key === 'Escape') mentor.closeSettings(); };
      const onOutside = e => {
        if (!pop.contains(e.target) && !e.target.closest('#btn-exam-settings, #mentor-schedule-chip, #paper-menu, .exam-modal')) mentor.closeSettings();
      };
      mentor._settingsOff = () => {
        document.removeEventListener('keydown', onKey, true);
        document.removeEventListener('mousedown', onOutside, true);
      };
      document.addEventListener('keydown', onKey, true);
      document.addEventListener('mousedown', onOutside, true);
      setTimeout(() => { const first = pop.querySelector('input:not(:disabled)'); if (first) first.focus(); }, 30);
    },

    closeSettings() {
      const pop = el('exam-settings-pop');
      if (pop) pop.hidden = true;
      if (el('exam-settings-scrim')) el('exam-settings-scrim').hidden = true;
      if (mentor._settingsOff) { mentor._settingsOff(); mentor._settingsOff = null; }
    },

    // Shows the inputs that belong to the switches that are on.
    _settingsRefresh() {
      const show = (id, on) => { const node = el(id); if (node) node.style.display = on ? '' : 'none'; };
      const scheduled = el('set-start-scheduled').checked;
      const strict = el('set-strict').checked;   // it needs the other two rules
      if (strict) el('set-fs').checked = el('set-cp').checked = true;
      ['set-fs', 'set-cp'].forEach(id => { el(id).disabled = strict || state.mentor.status === 'live'; });
      show('set-duration-wrap', el('set-timed').checked);
      show('set-fs-wrap', el('set-fs').checked);
      show('set-cp-wrap', el('set-cp').checked);
      show('set-start-at-wrap', scheduled);
      const at = Number(state.mentor.scheduledStartAt || 0);
      const note = el('set-start-note');
      if (!note) return;
      if (!scheduled) note.textContent = 'You start the exam yourself with the Start Exam button.';
      else if (at && state.mentor.scheduleReady) note.textContent = 'Confirmed: the exam opens by itself at this time. Changing the paper needs a new confirmation.';
      else note.textContent = 'After saving, click “Confirm schedule”. Until you do, students wait even when the time arrives.';
    },

    async saveSettings() {
      const m = state.mentor;
      const live = m.status === 'live';
      const fail = message => {
        const box = el('exam-settings-err');
        box.textContent = message;
        box.style.display = 'block';
      };
      const whole = (id, low, high, label) => {
        const value = parseInt(el(id).value, 10);
        if (!Number.isFinite(value) || value < low || value > high) { fail(`${label} must be between ${low} and ${high}.`); return null; }
        return value;
      };
      const patch = { revealHiddenFailures: el('set-reveal').checked };
      const exits = whole('set-fs-max', 1, 20, 'Maximum fullscreen exits');
      const tries = whole('set-cp-max', 1, 50, 'Maximum copy & paste attempts');
      if (exits === null || tries === null) return;
      patch.maxFullscreenExits = exits;
      patch.maxCopyPasteAttempts = tries;
      if (!live) {
        const minutes = whole('set-duration', 1, 300, 'The time limit');
        if (minutes === null) return;
        Object.assign(patch, { timed: el('set-timed').checked, duration: minutes, fullscreenMode: el('set-fs').checked, blockCopyPaste: el('set-cp').checked, strictProctoring: el('set-strict').checked });
      }
      let when = null;
      const scheduled = !live && el('set-start-scheduled').checked;
      if (scheduled) {
        when = el('set-start-at').value ? new Date(el('set-start-at').value).getTime() : NaN;
        // Only a time the mentor actually changed has to be in the future; an
        // unchanged one must not block saving the other settings.
        const changed = !Number.isFinite(when) || Math.floor(when / 1000) !== Number(m.scheduledStartAt || 0);
        if (!Number.isFinite(when) || (changed && when < serverClock.now() + 60 * 1000)) { fail('Pick a start time at least a minute from now.'); return; }
      }
      const save = el('btn-save-settings');
      save.disabled = true;
      try {
        const res = await apiCall(`/api/exam/room/${m.roomId}/settings`, 'POST', { mentorId: m.mentorId, settings: patch });
        if (res.status !== 'ok') { fail(res.error || 'Could not save the settings.'); return; }
        Object.assign(m, patch);
        if (!live) {
          const current = Number(m.scheduledStartAt || 0);
          const epoch = scheduled ? Math.floor(when / 1000) : 0;
          if (epoch !== current) {
            const sched = await apiCall(`/api/exam/room/${m.roomId}/schedule`, 'POST', {
              mentorId: m.mentorId,
              scheduledStartAt: epoch || null,
              ready: epoch && current ? !!m.scheduleReady : false,   // a new time keeps an existing confirmation
              ...tzInfo(when || Date.now()),
            });
            if (sched.status !== 'ok') { fail(sched.error || 'The settings were saved, but the start time could not be changed.'); return; }
            m.scheduledStartAt = sched.scheduledStartAt ? Number(sched.scheduledStartAt) : null;
            m.scheduleReady = !!sched.scheduleReady;
            if (sched.mail) setTimeout(() => reportMentorMail(sched.mail), 3300);
          }
        }
        mentor.closeSettings();
        mentor._renderSchedule();
        showExamToast('Settings saved');
      } finally {
        save.disabled = false;
      }
    },

    // ── Discard ────────────────────────────────────────────────────────────
    // One teardown for every way a room stops being the mentor's current room.
    _teardownMentorRoom() {
      ['participantInterval', 'lbInterval', 'timerInterval', 'scheduleTimer'].forEach(key => {
        clearInterval(state.mentor[key]);
        state.mentor[key] = null;
      });
      mentor._clearPendingDeletes();
      mentor.closeSettings();
      mentor.closePaperMenu();
      if (typeof mentor._cleanupMentorMiniEditors === 'function') mentor._cleanupMentorMiniEditors();
      clearExamSession('mentor');
      try {
        localStorage.removeItem('exam_mentor_id');
        localStorage.removeItem('exam_room_id');
      } catch (e) { /* storage unavailable */ }
      Object.assign(state.mentor, {
        roomId: null, title: '', questions: [], datasets: [], pendingPaper: null, currentQId: null,
        renderedRoomId: null, status: 'waiting', startedAt: null, scheduledStartAt: null, scheduleReady: false,
        revealHiddenFailures: false, lbRowsById: {}, lbPrev: null, lb: null, lastSavedBody: null, participantCount: 0,
      });
    },

    async discardPaper() {
      const m = state.mentor;
      if (m.isPlayback || m.status !== 'waiting' || !m.roomId) return;
      mentor.closePaperMenu();
      const targetRoom = m.roomId;
      const joined = Number(m.participantCount || 0);
      const message = `Discard “${m.title || 'this exam'}”?\n\nThe paper, its datasets and images${joined ? ` and the ${joined} student${joined === 1 ? '' : 's'} who already joined` : ''} are deleted permanently.${m.scheduleReady ? '\n\nThe invite link and email you already have will stop working.' : ''}\n\nThis cannot be undone.`;
      if (!(await showExamConfirm(message, { title: 'Discard paper', danger: true, confirmText: 'Discard paper', cancelText: 'Keep editing' }))) return;
      // The exam may have started while the dialog was open (a scheduled start).
      if (m.roomId !== targetRoom) return;
      if (m.status !== 'waiting') {
        showExamAlert('The exam has already started, so the paper can no longer be discarded.', { title: 'Discard unavailable' });
        return;
      }
      const res = await apiCall(`/api/exam/room/${targetRoom}`, 'DELETE', { mentorId: m.mentorId });
      if (res.code === 'STARTED') {
        showExamAlert('The exam has already started, so the paper can no longer be discarded.', { title: 'Discard unavailable' });
        return;
      }
      if (res.status !== 'ok' && !roomIsGone(res)) {
        showExamAlert(res.error || 'Could not discard the paper. Nothing was deleted; try again.', { title: 'Discard Failed', danger: true });
        return;
      }
      mentor._teardownMentorRoom();
      showRoleSelection();
      showExamToast('Paper discarded');
    },

    _updateStatusUI(status) {
      state.mentor.status = status;
      if (status !== 'live') el('mentor-timer-row').style.display = 'none';
      setTimeout(() => mentor._renderSchedule(), 0);
      const waitingNow = status === 'waiting' && !state.mentor.isPlayback;
      const hideWhen = (id, hidden) => { const node = el(id); if (node) node.style.display = hidden ? 'none' : ''; };
      hideWhen('btn-discard-paper', !waitingNow);
      hideWhen('paper-menu-discard', !waitingNow);
      hideWhen('btn-exam-settings', status === 'ended' || state.mentor.isPlayback);
      hideWhen('btn-paper-menu', state.mentor.isPlayback);
      const paperButton = el('btn-paper-menu');
      if (paperButton) {
        let seen = false;
        try { seen = !!localStorage.getItem('codeleaf.paperMenuSeen'); } catch (e) { /* storage unavailable */ }
        paperButton.classList.toggle('is-new', !seen);
      }
      const chips = [el('mentor-status-chip'), el('mentor-sidebar-chip')];
      chips.forEach(chip => {
        if (!chip) return;
        chip.className = 'exam-status-chip';
        if (status === 'waiting') {
          chip.classList.add('exam-chip-waiting');
          chip.textContent = 'WAITING';
        } else if (status === 'live') {
          chip.classList.add('exam-chip-live');
          chip.textContent = 'LIVE';
        } else {
          chip.classList.add('exam-chip-ended');
          chip.textContent = state.mentor.isPlayback ? 'PLAYBACK' : 'ENDED';
        }
      });

      const rightSidebar = document.querySelector('.exam-dash-right');

      // Buttons
      if (el('btn-view-removed')) el('btn-view-removed').style.display = 'none';
      if (status === 'waiting') {
        el('btn-start-exam').style.display = 'flex';
        el('btn-end-exam').style.display = 'none';
        el('mentor-participants-panel').style.display = state.mentor.participantsOpen ? 'flex' : 'none';
        el('mentor-export-panel').style.display = 'none';
        if (rightSidebar) rightSidebar.style.display = state.mentor.participantsOpen ? 'flex' : 'none';
        if (el('btn-toggle-participants')) el('btn-toggle-participants').style.display = 'flex';
      } else if (status === 'live') {
        el('btn-start-exam').style.display = 'none';
        el('btn-end-exam').style.display = 'flex';
        el('mentor-participants-panel').style.display = 'none';
        el('mentor-export-panel').style.display = 'none';
        if (rightSidebar) rightSidebar.style.display = 'none'; // Hide sidebar during live test
        if (el('btn-toggle-participants')) el('btn-toggle-participants').style.display = 'none';
        // Keep the question editor available so the mentor can update a live paper.
        el('mentor-tab-live').style.display = 'flex';
        el('mentor-tab-questions').style.display = 'flex';
        mentor.setTab('live');
        if (!state.mentor.isPlayback) {
          mentor._startLeaderboardPoll();
        }
        if (el('btn-view-removed')) el('btn-view-removed').style.display = 'flex';
        // Start timer if timed
        if (state.mentor.timed && state.mentor.startedAt) {
          mentor._startTimer();
        }
      } else if (status === 'ended') {
        el('btn-start-exam').style.display = 'none';
        el('btn-end-exam').style.display = 'none';
        // Show export panel
        el('mentor-participants-panel').style.display = 'none';
        el('mentor-export-panel').style.display = 'flex';
        if (rightSidebar) rightSidebar.style.display = 'flex'; // Show sidebar for results export
        if (el('btn-toggle-participants')) el('btn-toggle-participants').style.display = 'none';
        // Stop polls
        clearInterval(state.mentor.participantInterval);
        clearInterval(state.mentor.lbInterval);
        clearInterval(state.mentor.timerInterval);
      }
    },

    _startTimer() {
      if (!state.mentor.startedAt || !state.mentor.timed) return;
      el('mentor-timer-row').style.display = 'flex';

      clearInterval(state.mentor.timerInterval);
      let checkedAt = Date.now();
      state.mentor.timerInterval = setInterval(() => {
        const remaining = mentor._secondsLeft();
        const timerEl = el('mentor-timer-display');
        if (!timerEl) return;
        setText(timerEl, formatTime(remaining));
        timerEl.classList.toggle('exam-timer-critical', remaining <= 60);
        timerEl.classList.toggle('exam-timer-warning', remaining > 60 && remaining <= 300);
        if (remaining <= 0) {
          clearInterval(state.mentor.timerInterval);
          mentor._timeIsUp();
        } else if (Date.now() - checkedAt > 30000) {
          checkedAt = Date.now();
          mentor._refreshDuration();
        }
      }, COUNTDOWN_MS);
    },

    // Read on every tick: an administrator can add time to a running exam.
    _secondsLeft() {
      const { startedAt, duration } = state.mentor;
      return (duration * 60) - Math.floor((serverClock.now() / 1000) - startedAt);
    },

    // False when the server did not answer.
    async _refreshDuration() {
      const roomId = state.mentor.roomId;
      const res = await apiCall(`/api/exam/room/${roomId}/status`);
      if (!res || res.status !== 'ok') return false;
      if (state.mentor.roomId === roomId && Number(res.duration) > 0) state.mentor.duration = Number(res.duration);
      return true;
    },

    async _timeIsUp() {
      const roomId = state.mentor.roomId;
      const answered = await mentor._refreshDuration();
      if (state.mentor.roomId !== roomId || state.mentor.status !== 'live') return;
      if (mentor._secondsLeft() > 0) mentor._startTimer();
      else if (answered) mentor.endExam();
      else state.mentor.timerInterval = setTimeout(mentor._timeIsUp, 5000);   // never end an exam on a guess
    },

    _updateQCounts() {
      const qs = state.mentor.questions;
      const maxScore = qs.reduce((sum, q) => sum + (parseInt(q.marks) || 0), 0);
      if (el('mentor-q-count')) el('mentor-q-count').textContent = qs.length;
      if (el('mentor-max-score')) el('mentor-max-score').textContent = maxScore;
      if (el('mentor-questions-summary')) el('mentor-questions-summary').textContent = `${qs.length} · ${maxScore} pts`;
    },

    setTab(tab) {
      ['questions', 'dataset', 'live'].forEach(t => {
        const tabEl = el(`mentor-tab-${t}`);
        const paneEl = el(`mentor-pane-${t}`);
        if (tabEl) tabEl.classList.toggle('active', t === tab);
        if (paneEl) paneEl.classList.toggle('active', t === tab);
      });
      if (tab === 'questions') {
        mentor._renderQList();
      } else if (tab === 'dataset') {
        mentor._renderDatasetTable();
      } else if (tab === 'live') {
        window.CodeLeafRouter?.navigate?.('/liveLeaderBoard');
        mentor._startLeaderboardPoll();
      }
    },

    // ── Question Builder ───────────────────────────────────────────────────

    addQuestion(type) {
      const id = genId();
      const q = {
        id,
        type,
        text: '',
        marks: 10,
        datasetIds: [],
        datasetId: '',
        // Query specific
        expectedQuery: type === 'sql' ? 'SELECT * FROM users LIMIT 10;' : '',
        answerFrozen: false,
        answerDocCount: 0,
        media: [],
        // MCQ specific
        options: type === 'mcq' ? ['', '', '', ''] : [],
        correctOption: type === 'mcq' ? 0 : null,
        // Coding specific
        language: type === 'coding' ? 'python' : (type === 'sql' ? 'sql' : ''),
        starterCode: type === 'coding' ? '# write your code here\n' : '',
        testCases: type === 'coding' ? [{input: '', expectedOutput: ''}] : [],
      };
      state.mentor.questions.push(q);
      state.mentor.currentQId = id;
      mentor._renderQList();
      mentor._renderQEditor(id);
      mentor._saveQuestions();
    },

    // Deleting hides the question at once but only tells the server after the
    // undo window, so Undo needs no server work and nothing is lost or re-frozen.
    deleteQuestion(qId) {
      const shown = state.mentor.questions.findIndex(q => q.id === qId);
      if (shown < 0) return;
      // The position is recorded in the full list (visible questions plus any
      // delete still inside its undo window), so several quick deletes can be
      // undone in any order and still land where they were.
      const index = mentor._payloadQuestions().findIndex(q => q.id === qId);
      const [removed] = state.mentor.questions.splice(shown, 1);
      const entry = { q: removed, index, roomId: state.mentor.roomId, timer: null, toast: null };
      state.mentor.pendingDeletes.push(entry);
      if (state.mentor.currentQId === qId) {
        state.mentor.currentQId = null;
        if (typeof mentor._cleanupMentorMiniEditors === 'function') mentor._cleanupMentorMiniEditors();
        const editor = el('mentor-qeditor');
        if (editor && MENTOR_QEDITOR_EMPTY) editor.innerHTML = MENTOR_QEDITOR_EMPTY;
      }
      mentor._renderQList();
      mentor._updateQCounts();
      entry.toast = showUndoToast(`Question ${index + 1} deleted`, () => mentor._undoDelete(entry), UNDO_WINDOW_MS);
      entry.timer = setTimeout(() => mentor._commitDelete(entry), UNDO_WINDOW_MS);
    },

    _undoDelete(entry) {
      clearTimeout(entry.timer);
      const at = state.mentor.pendingDeletes.indexOf(entry);
      if (at < 0 || entry.roomId !== state.mentor.roomId) return;
      state.mentor.pendingDeletes.splice(at, 1);
      const before = state.mentor.pendingDeletes.filter(other => other.index < entry.index).length;
      state.mentor.questions.splice(Math.min(Math.max(0, entry.index - before), state.mentor.questions.length), 0, entry.q);
      mentor._renderQList();
      mentor._updateQCounts();
      mentor.selectQuestion(entry.q.id);
    },

    async _commitDelete(entry) {
      const at = state.mentor.pendingDeletes.indexOf(entry);
      if (at < 0) return;
      state.mentor.pendingDeletes.splice(at, 1);
      if (entry.toast) entry.toast.dismiss();   // the window is over: Undo no longer applies
      if (entry.roomId === state.mentor.roomId) await mentor._saveQuestions();
    },

    _clearPendingDeletes() {
      (state.mentor.pendingDeletes || []).forEach(entry => {
        clearTimeout(entry.timer);
        if (entry.toast) entry.toast.dismiss();
      });
      state.mentor.pendingDeletes = [];
    },

    // Make every pending delete final (before starting, confirming or leaving).
    async flushPendingDeletes() {
      const entries = state.mentor.pendingDeletes || [];
      if (!entries.length) return;
      mentor._clearPendingDeletes();
      await mentor._saveQuestions();
    },

    // What the server should hold: the list plus any delete still inside its undo window.
    _payloadQuestions() {
      const list = state.mentor.questions.slice();
      [...(state.mentor.pendingDeletes || [])].sort((a, b) => a.index - b.index)
        .forEach(entry => list.splice(Math.min(entry.index, list.length), 0, entry.q));
      return list;
    },

    _renderQList() {
      const body = el('mentor-qlist-body');
      const qs = state.mentor.questions;
      if (qs.length === 0) {
        body.innerHTML = '<div class="exam-qlist-empty">// No questions yet<br/>Click button below to add questions</div>';
        return;
      }
      body.innerHTML = qs.map((q, i) => {
        let typeLabel = 'QUERY';
        let typeClass = 'exam-q-type-query';
        if (q.type === 'sql') {
          typeLabel = 'SQL';
          typeClass = 'exam-q-type-sql';
        } else if (q.type === 'mcq') {
          typeLabel = 'MCQ';
          typeClass = 'exam-q-type-mcq';
        } else if (q.type === 'coding') {
          typeLabel = 'CODING';
          typeClass = 'exam-q-type-coding';
        }
        return `
        <div class="exam-q-card ${state.mentor.currentQId === q.id ? 'active' : ''}"
             id="qcard-${q.id}" onclick="ExamPortal.mentor.selectQuestion('${q.id}')">
          <div class="exam-q-card-top">
            <span class="exam-q-num">Q${i + 1}</span>
            <span class="exam-q-type-chip ${typeClass}">${typeLabel}</span>
            <span class="exam-q-marks-badge">${q.marks}pts</span>
            <button class="phbtn" style="margin-left:auto;color:var(--red)" title="Delete"
              onclick="event.stopPropagation();ExamPortal.mentor.deleteQuestion('${q.id}')">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>
            </button>
          </div>
          <div class="exam-q-preview">${escapeExamHtml(questionSnippet(q.text))}</div>
          ${isDataQuestion(q) && q.answerFrozen ? `<span class="exam-frozen-chip" style="font-size:10px;padding:2px 8px;margin-top:4px">Answer frozen — ${q.answerDocCount} rows</span>` : ''}
        </div>
      `;
      }).join('');
    },

    selectQuestion(qId) {
      state.mentor.currentQId = qId;
      mentor._renderQList();
      mentor._renderQEditor(qId);
    },

    toggleQDataset(qId, datasetId, checked) {
      const q = state.mentor.questions.find(x => x.id === qId);
      if (!q) return;
      if (!q.datasetIds) {
        q.datasetIds = q.datasetId ? [q.datasetId] : [];
      }
      if (checked) {
        if (!q.datasetIds.includes(datasetId)) q.datasetIds.push(datasetId);
      } else {
        q.datasetIds = q.datasetIds.filter(id => id !== datasetId);
      }
      q.datasetId = q.datasetIds[0] || '';
      mentor._saveQDebounced();
    },


    _cleanupMentorMiniEditors() {
      if (state.mentor.miniEditors) {
        Object.keys(state.mentor.miniEditors).forEach(key => {
          try { state.mentor.miniEditors[key].toTextArea(); } catch(e) {}
          delete state.mentor.miniEditors[key];
        });
      } else {
        state.mentor.miniEditors = {};
      }
    },

    switchConfigLang(lang, qId) {
      state.mentor.activeConfigLang = lang;
      mentor._renderQEditor(qId);
    },

    _renderQEditor(qId) {
      const q = state.mentor.questions.find(x => x.id === qId);
      if (!q) return;
      mentor._cleanupMentorMiniEditors();
      const qeditor = el('mentor-qeditor');

      if (isDataQuestion(q)) {
        const datasetCheckboxes = state.mentor.datasets.map(ds => {
          const isChecked = (q.datasetIds && q.datasetIds.includes(ds.datasetId)) || q.datasetId === ds.datasetId ? 'checked' : '';
          return `
            <label style="display:flex;align-items:center;gap:6px;font-size:11px;cursor:pointer;padding:2px 0">
              <input type="checkbox" value="${ds.datasetId}" ${isChecked}
                onchange="ExamPortal.mentor.toggleQDataset('${qId}',this.value,this.checked)"/>
              <span style="font-family:'JetBrains Mono',monospace">${ds.name}</span>
            </label>
          `;
        }).join('') || '<span style="color:var(--text3);font-size:11px">// No datasets uploaded yet</span>';

        qeditor.innerHTML = `
          ${questionTextFieldset(qId, q, 'Write the question for students...')}
          <div style="display:flex;gap:12px;align-items:flex-start">
            <div class="exam-field" style="flex:1;margin:0">
              <label class="exam-label">Marks</label>
              <input class="exam-num-input" type="number" min="1" max="100" value="${q.marks}"
                oninput="ExamPortal.mentor.updateQField('${qId}','marks',parseInt(this.value)||0)"/>
            </div>
            <div class="exam-field" style="flex:2;margin:0">
              <label class="exam-label">Datasets (select multiple for joins/aggregates)</label>
              <div style="display:flex;flex-direction:column;gap:4px;background:var(--bg);border:1px solid var(--border2);border-radius:4px;padding:6px;max-height:100px;overflow-y:auto">
                ${datasetCheckboxes}
              </div>
            </div>
          </div>
          <div class="exam-fieldset">
            <div class="exam-fieldset-title">${q.type === 'sql' ? 'Expected SQL Query (Mentor\'s Solution)' : 'Expected MongoDB Query (Mentor\'s Solution)'}</div>
            <div class="exam-mini-editor ${q.type === 'sql' ? 'exam-sql-editor' : ''}" id="mini-editor-wrap-${qId}">
              <textarea id="mini-editor-${qId}">${q.expectedQuery || (q.type === 'sql' ? 'SELECT * FROM users LIMIT 10;' : '// db.collection.find({})')}</textarea>
            </div>
            <div style="display:flex;align-items:center;gap:10px;margin-top:8px">
              ${q.type === 'sql' ? `<button type="button" class="exam-btn exam-btn-secondary" onclick="ExamPortal.mentor.runSqlPreview('${qId}')" title="Execute with the exam SQL service">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>
                Run SQL
              </button>` : ''}
              <button type="button" class="exam-btn exam-btn-green" onclick="ExamPortal.mentor.freezeAnswer('${qId}')">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="white"><path d="M8 5v14l11-7z"/></svg>
                ${q.answerFrozen ? 'Re-run &amp; Update Frozen Answer' : 'Run &amp; Freeze Answer'}
              </button>
              ${q.answerFrozen
                ? `<span class="exam-frozen-chip"><svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>Answer frozen — ${q.answerDocCount} docs</span>`
                : ''
              }
            </div>
            <div id="freeze-status-${qId}" style="display:none"></div>
            <div id="freeze-output-${qId}" style="${(q.lastOutputPreview || q.lastOutputError) ? 'display:block' : 'display:none'};margin-top:8px;max-height:180px;overflow-y:auto;background:var(--bg);border:1px solid ${q.lastOutputError ? 'var(--red)' : 'var(--border2)'};border-radius:4px;padding:8px;font-family:'JetBrains Mono',monospace;font-size:11px;white-space:pre-wrap">
              ${q.lastOutputError
                ? `<span style="color:var(--red)">// Query execution failed:</span>\n${q.lastOutputError}`
                : q.lastOutputPreview
                  ? `<span style="color:var(--green2)">// Query executed successfully (${q.answerDocCount || 0} doc(s) returned). Output preview:</span>\n${JSON.stringify(q.lastOutputPreview, null, 2)}`
                  : ''
              }
            </div>
          </div>
        `;
        mentor._renderQuestionMediaList(qId);
        // Init mini CodeMirror
        whenCodeMirrorReady(() => {
          const ta = el(`mini-editor-${qId}`);
          if (ta) {
            if (state.mentor.miniEditors[qId]) {
              try { state.mentor.miniEditors[qId].toTextArea(); } catch(e) {}
              delete state.mentor.miniEditors[qId];
            }
            const cm = CodeMirror.fromTextArea(ta, {
               mode: q.type === 'sql' ? 'text/x-sql' : 'javascript',
              theme: 'default',
              lineNumbers: true,
              matchBrackets: true,
              autoCloseBrackets: true,
              readOnly: false,
              extraKeys: q.type === 'sql' ? {
                'Ctrl-Enter': () => mentor.runSqlPreview(qId),
                'Cmd-Enter': () => mentor.runSqlPreview(qId),
              } : {},
            });
            fitMentorCodeMirror(cm);
            cm.on('change', () => {
              fitMentorCodeMirror(cm);
              q.expectedQuery = cm.getValue();
              mentor.updateQField(qId, 'expectedQuery', cm.getValue());
            });
            state.mentor.miniEditors[qId] = cm;
            attachCodexaKeywordHints(cm, () => q.type === 'sql' ? 'sql' : 'mongodb');
          }
        });

      } else if (q.type === 'coding') {
        // Initialize coding features if missing
        if (!q.allowedLanguages) {
          q.allowedLanguages = ['python', 'cpp', 'c', 'java', 'javascript'];
        }
        if (!q.templateType) {
          q.templateType = 'scratch';
        }
        if (!q.templates) {
          q.templates = {
            python: { starterCode: q.starterCode || '', driverCode: '', editorialCode: '' },
            cpp: { starterCode: q.starterCode || '', driverCode: '', editorialCode: '' },
            c: { starterCode: q.starterCode || '', driverCode: '', editorialCode: '' },
            java: { starterCode: q.starterCode || '', driverCode: '', editorialCode: '' },
            javascript: { starterCode: q.starterCode || 'const value = Number(readline());\nconsole.log(value * 2);\n', driverCode: '', editorialCode: '' }
          };
        }
        // Ensure editorialCode is initialized on all template languages
        ['python', 'cpp', 'c', 'java', 'javascript'].forEach(lang => {
          if (!q.templates[lang]) q.templates[lang] = { starterCode: '', driverCode: '', editorialCode: '' };
          if (lang === 'javascript' && !q.templates[lang].starterCode) {
            q.templates[lang].starterCode = 'const value = Number(readline());\nconsole.log(value * 2);\n';
          }
          if (q.templates[lang].editorialCode === undefined) {
            q.templates[lang].editorialCode = '';
          }
        });
        q.expectedOutputMode = 'editorial';

        const activeLang = state.mentor.activeConfigLang || q.allowedLanguages[0] || 'python';
        state.mentor.activeConfigLang = activeLang;

        // Render Allowed Languages checkboxes
        const langCheckboxes = ['python', 'cpp', 'c', 'java', 'javascript'].map(lang => {
          const isAllowed = q.allowedLanguages.includes(lang);
          const labels = { python: 'Python 3', cpp: 'C++', c: 'C', java: 'Java', javascript: 'JavaScript' };
          return `
            <label style="display:flex;align-items:center;gap:4px;font-size:11px;cursor:pointer">
              <input type="checkbox" value="${lang}" ${isAllowed ? 'checked' : ''}
                onchange="ExamPortal.mentor.toggleAllowedLang('${qId}',this.value)"/>
              <span>${labels[lang]}</span>
            </label>
          `;
        }).join('');

        // Render template configuration tabs - triggers global ExamPortal switchConfigLang
        const langTabs = q.allowedLanguages.map(lang => {
          const labels = { python: 'Python 3', cpp: 'C++', c: 'C', java: 'Java', javascript: 'JavaScript' };
          return `
            <div class="exam-tab ${activeLang === lang ? 'active' : ''}" style="height:26px;padding:0 8px;font-size:11px;cursor:pointer"
                 onclick="ExamPortal.mentor.switchConfigLang('${lang}','${qId}');">
              ${labels[lang]}
            </div>
          `;
        }).join('');

        const isAuto = q.expectedOutputMode === 'editorial';
        const testCasesRows = (q.testCases || []).map((tc, idx) => `
          <div class="exam-mcq-option-row" style="gap:10px;margin-bottom:8px;align-items:flex-start" id="tc-row-${qId}-${idx}">
            <div style="flex:1">
              <label class="exam-label" style="font-size:10px;color:var(--text3);margin-bottom:2px">Input (stdin)</label>
              <textarea class="exam-textarea" style="height:45px;font-family:monospace;font-size:11px;padding:4px"
                placeholder="Test Case Stdin..."
                oninput="ExamPortal.mentor.updateTestCase('${qId}',${idx},'input',this.value)">${tc.input || ''}</textarea>
            </div>
            <div style="flex:1">
              <label class="exam-label" style="font-size:10px;color:var(--text3);margin-bottom:2px">Expected Output (Auto-generated)</label>
              <textarea class="exam-textarea" style="height:45px;font-family:monospace;font-size:11px;padding:4px;background:var(--bg3);opacity:0.8;"
                placeholder="Click Generate to populate..."
                readonly>${tc.expectedOutput || ''}</textarea>
            </div>
            <div style="display:flex;flex-direction:column;align-items:center;margin-top:15px;gap:4px">
              <label style="font-size:9px;color:var(--text2);cursor:pointer;display:flex;align-items:center;gap:2px">
                <input type="checkbox" ${tc.isSample ? 'checked' : ''}
                  onchange="ExamPortal.mentor.toggleTestCaseSample('${qId}',${idx},this.checked)"/>
                <span>Sample</span>
              </label>
              <button class="phbtn" style="color:var(--red)"
                onclick="ExamPortal.mentor.removeTestCase('${qId}',${idx})"
                ${(q.testCases || []).length <= 1 ? 'disabled title="Need at least 1 testcase"' : ''}>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>
              </button>
            </div>
          </div>
        `).join('');
        const generationLogEntries = generationLogs.get(qId) || [];
        const generationLogRows = generationLogEntries.map(entry =>
          `<div class="exam-generation-log-line is-${escapeExamHtml(entry.kind || 'active')}">${escapeExamHtml(`[codeleaf] ${entry.message}`)}</div>`
        ).join('');
        const generationMode = generationModes.get(qId) || { text: 'READY', className: '' };

        qeditor.innerHTML = `
          ${questionTextFieldset(qId, q, 'Write the coding question for students...')}
          <div style="display:flex;gap:12px;align-items:flex-start;margin-bottom:12px">
            <div class="exam-field" style="width:100px;margin:0">
              <label class="exam-label">Marks</label>
              <input class="exam-num-input" type="number" min="1" max="100" value="${q.marks}"
                oninput="ExamPortal.mentor.updateQField('${qId}','marks',parseInt(this.value)||0)"/>
            </div>
            <div class="exam-field" style="flex:1;margin:0">
              <label class="exam-label">Allowed Languages</label>
              <div class="mentor-lang-checkboxes" style="background:var(--bg);border:1px solid var(--border2);border-radius:4px;padding:6px;min-height:30px">
                ${langCheckboxes}
              </div>
            </div>
            <div class="exam-field" style="flex:1;margin:0">
              <label class="exam-label">Workspace Mode</label>
              <select class="exam-input" onchange="ExamPortal.mentor.updateQField('${qId}','templateType',this.value); ExamPortal.mentor._renderQEditor('${qId}');" style="background:var(--bg);color:var(--text);border:1px solid var(--border);padding:4px;width:100%">
                <option value="scratch" ${q.templateType === 'scratch' ? 'selected' : ''}>Write from Scratch</option>
                <option value="solve_function" ${q.templateType === 'solve_function' ? 'selected' : ''}>Solve Function (with driver code)</option>
              </select>
            </div>
          </div>

          <!-- Configuration Tabs for each language -->
          <div class="exam-tabbar" style="height:28px;margin-bottom:8px;background:none;border-bottom:1px solid var(--border)">
            ${langTabs}
          </div>

          <div class="exam-fieldset">
            <div class="exam-fieldset-title">Starter Template (${activeLang})</div>
            <div class="exam-mini-editor" id="starter-wrap-${qId}">
              <textarea id="mini-editor-starter-${qId}">${(q.templates && q.templates[activeLang]) ? q.templates[activeLang].starterCode : ''}</textarea>
            </div>
          </div>

          ${q.templateType === 'solve_function' ? `
          <div class="exam-fieldset">
            <div class="exam-fieldset-title">Hidden Driver Code (${activeLang})</div>
            <div class="exam-mini-editor" id="driver-wrap-${qId}">
              <textarea id="mini-editor-driver-${qId}">${(q.templates && q.templates[activeLang]) ? q.templates[activeLang].driverCode : ''}</textarea>
            </div>
          </div>
          ` : ''}

          <div class="exam-fieldset">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
              <div class="exam-fieldset-title">Editorial Correct Code (${activeLang})</div>
            </div>
            <div class="exam-mini-editor" id="editorial-wrap-${qId}">
              <textarea id="mini-editor-editorial-${qId}">${(q.templates && q.templates[activeLang]) ? q.templates[activeLang].editorialCode : ''}</textarea>
            </div>
          </div>

          <div class="exam-fieldset">
            <div class="exam-testcases-header">
              <div class="exam-fieldset-title">Test Cases (for grading)</div>
              <div class="exam-testcases-actions">
                <button class="exam-btn exam-btn-green exam-generate-outputs-btn" style="font-size:11px;padding:4px 10px"
                  onclick="ExamPortal.mentor.generateCodingOutputs('${qId}')" id="btn-gen-outputs-${qId}">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" style="margin-right:3px"><path d="M12 2C6.48 2 2 4.02 2 6.5v11c0 2.48 4.48 4.5 10 4.5s10-2.02 10-4.5v-11C22 4.02 17.52 2 12 2zm0 3c4.14 0 7.5 1.12 7.5 2.5S16.14 10 12 10 4.5 8.88 4.5 7.5 7.86 5 12 5z"/></svg>
                  Generate &amp; Freeze Outputs
                </button>
                <button class="exam-btn exam-btn-secondary" style="font-size:11px;padding:4px 10px"
                  onclick="ExamPortal.mentor.addTestCase('${qId}')">
                  <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>
                  Add Test Case
                </button>
              </div>
            </div>
            <div id="test-cases-${qId}">
              ${testCasesRows}
            </div>
            <div class="exam-generation-log" id="gen-log-${qId}" ${generationLogEntries.length ? '' : 'hidden'}>
              <div class="exam-generation-log-head">
                <span>OUTPUT GENERATION</span>
                <span id="gen-log-mode-${qId}" class="exam-generation-log-mode ${generationMode.className}">${generationMode.text}</span>
              </div>
              <div class="exam-generation-log-lines" id="gen-log-lines-${qId}">${generationLogRows}</div>
            </div>
            <div id="gen-status-${qId}" style="display:none;font-size:11px;color:var(--text3);margin-top:6px"></div>
          </div>
        `;

        // Init CodeMirror instances
        whenCodeMirrorReady(() => {
          // 1. Starter editor
          const taStarter = el(`mini-editor-starter-${qId}`);
          if (taStarter) {
            if (state.mentor.miniEditors[`starter-${qId}`]) {
              try { state.mentor.miniEditors[`starter-${qId}`].toTextArea(); } catch(e) {}
              delete state.mentor.miniEditors[`starter-${qId}`];
            }
            let cmMode = 'python';
            if (activeLang === 'cpp' || activeLang === 'c') cmMode = 'text/x-c++src';
            if (activeLang === 'java') cmMode = 'text/x-java';
            if (activeLang === 'javascript') cmMode = 'javascript';

            const cmS = CodeMirror.fromTextArea(taStarter, {
              mode: cmMode,
              theme: 'default',
              lineNumbers: true,
              matchBrackets: true,
              autoCloseBrackets: true,
            });
            fitMentorCodeMirror(cmS);
            cmS.on('change', () => {
              fitMentorCodeMirror(cmS);
              q.templates[activeLang].starterCode = cmS.getValue();
              // Backwards compatibility sync
              q.starterCode = cmS.getValue();
              q.language = activeLang;
              mentor._saveQDebounced();
            });
            state.mentor.miniEditors[`starter-${qId}`] = cmS;
            attachCodexaKeywordHints(cmS, () => q.language || 'python');
          }

          // 2. Driver editor
          const taDriver = el(`mini-editor-driver-${qId}`);
          if (taDriver) {
            if (state.mentor.miniEditors[`driver-${qId}`]) {
              try { state.mentor.miniEditors[`driver-${qId}`].toTextArea(); } catch(e) {}
              delete state.mentor.miniEditors[`driver-${qId}`];
            }
            let cmMode = 'python';
            if (activeLang === 'cpp' || activeLang === 'c') cmMode = 'text/x-c++src';
            if (activeLang === 'java') cmMode = 'text/x-java';
            if (activeLang === 'javascript') cmMode = 'javascript';

            const cmD = CodeMirror.fromTextArea(taDriver, {
              mode: cmMode,
              theme: 'default',
              lineNumbers: true,
              matchBrackets: true,
              autoCloseBrackets: true,
            });
            fitMentorCodeMirror(cmD);
            cmD.on('change', () => {
              fitMentorCodeMirror(cmD);
              q.templates[activeLang].driverCode = cmD.getValue();
              mentor._saveQDebounced();
            });
            state.mentor.miniEditors[`driver-${qId}`] = cmD;
            attachCodexaKeywordHints(cmD, () => q.language || 'python');
          }

          // 3. Editorial editor
          const taEditorial = el(`mini-editor-editorial-${qId}`);
          if (taEditorial) {
            if (state.mentor.miniEditors[`editorial-${qId}`]) {
              try { state.mentor.miniEditors[`editorial-${qId}`].toTextArea(); } catch(e) {}
              delete state.mentor.miniEditors[`editorial-${qId}`];
            }
            let cmMode = 'python';
            if (activeLang === 'cpp' || activeLang === 'c') cmMode = 'text/x-c++src';
            if (activeLang === 'java') cmMode = 'text/x-java';
            if (activeLang === 'javascript') cmMode = 'javascript';

            const cmE = CodeMirror.fromTextArea(taEditorial, {
              mode: cmMode,
              theme: 'default',
              lineNumbers: true,
              matchBrackets: true,
              autoCloseBrackets: true,
            });
            fitMentorCodeMirror(cmE);
            cmE.on('change', () => {
              fitMentorCodeMirror(cmE);
              q.templates[activeLang].editorialCode = cmE.getValue();
              mentor._saveQDebounced();
            });
            state.mentor.miniEditors[`editorial-${qId}`] = cmE;
            attachCodexaKeywordHints(cmE, () => q.language || 'python');
          }
        });

      } else {
        // MCQ editor
        const opts = q.options || ['', '', '', ''];
        qeditor.innerHTML = `
          ${questionTextFieldset(qId, q, 'Write the multiple-choice question...')}
          <div style="display:flex;gap:12px;align-items:center;margin-bottom:12px">
            <div class="exam-field" style="width:100px;margin:0">
              <label class="exam-label">Marks</label>
              <input class="exam-num-input" type="number" min="1" max="100" value="${q.marks}"
                oninput="ExamPortal.mentor.updateQField('${qId}','marks',parseInt(this.value)||0)"/>
            </div>
            <div class="exam-field" style="flex:1;margin:0;display:flex;align-items:center;gap:16px;height:35px;margin-top:15px">
              <label style="display:flex;align-items:center;gap:4px;cursor:pointer;font-size:12px">
                <input type="checkbox" ${q.isMultiSelect ? 'checked' : ''}
                  onchange="ExamPortal.mentor.updateQField('${qId}','isMultiSelect',this.checked); ExamPortal.mentor._renderQEditor('${qId}');"/>
                <span>Multiple Answers (Checkboxes)</span>
              </label>
              <label id="mcq-partial-wrap-${qId}" style="display:flex;align-items:center;gap:4px;cursor:pointer;font-size:12px;${q.isMultiSelect ? '' : 'display:none'}">
                <input type="checkbox" ${q.partialGrading ? 'checked' : ''}
                  onchange="ExamPortal.mentor.updateQField('${qId}','partialGrading',this.checked)"/>
                <span>Partial Grading</span>
              </label>
            </div>
          </div>
          <div class="exam-fieldset">
            <div style="display:flex;justify-content:space-between;align-items:center">
              <div class="exam-fieldset-title">Options (Markdown allowed)</div>
              <button class="exam-btn exam-btn-secondary" style="font-size:11px;padding:4px 10px"
                onclick="ExamPortal.mentor.addMCQOption('${qId}')">
                <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>
                Add Option
              </button>
            </div>
            <div id="mcq-options-${qId}">
              ${opts.map((opt, i) => mentor._renderMCQOptionRow(qId, i, opt, q.correctOption === i)).join('')}
            </div>
          </div>
        `;
      }
      mentor._renderQuestionMediaList(qId);
    },

    _renderMCQOptionRow(qId, idx, value, isCorrect) {
      const q = state.mentor.questions.find(x => x.id === qId);
      const isMulti = q ? q.isMultiSelect : false;
      const label = String.fromCharCode(65 + idx); // A, B, C...

      const checkInput = isMulti
        ? `<input type="checkbox" class="exam-mcq-correct-checkbox" style="margin-right:8px"
             ${(q.correctOptions || []).includes(idx) ? 'checked' : ''}
             onchange="ExamPortal.mentor.toggleCorrectOption('${qId}',${idx},this.checked)"/>`
        : `<input type="radio" class="exam-mcq-correct-radio" name="correct-${qId}" value="${idx}"
             ${isCorrect ? 'checked' : ''}
             onchange="ExamPortal.mentor.updateQField('${qId}','correctOption',${idx})"/>`;

      return `
        <div class="exam-mcq-option-row" id="mcq-opt-row-${qId}-${idx}">
          ${checkInput}
          <span class="exam-mcq-label">${label}</span>
          <input class="exam-input" style="flex:1" value="${value}"
            placeholder="Option ${label}..."
            oninput="ExamPortal.mentor.updateMCQOption('${qId}',${idx},this.value)"/>
          <button class="phbtn" style="color:var(--red)" onclick="ExamPortal.mentor.removeMCQOption('${qId}',${idx})"
            ${idx < 2 ? 'disabled title="Need at least 2 options"' : ''}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>
          </button>
        </div>
      `;
    },

    addMCQOption(qId) {
      const q = state.mentor.questions.find(x => x.id === qId);
      if (!q) return;
      q.options.push('');
      const container = el(`mcq-options-${qId}`);
      const idx = q.options.length - 1;
      container.insertAdjacentHTML('beforeend', mentor._renderMCQOptionRow(qId, idx, '', false));
      mentor._saveQuestions();
    },

    removeMCQOption(qId, idx) {
      const q = state.mentor.questions.find(x => x.id === qId);
      if (!q || q.options.length <= 2) return;
      q.options.splice(idx, 1);
      if (q.correctOption >= q.options.length) q.correctOption = 0;
      mentor._renderQEditor(qId);
      mentor._saveQuestions();
    },

    updateMCQOption(qId, idx, value) {
      const q = state.mentor.questions.find(x => x.id === qId);
      if (q) {
        q.options[idx] = value;
        mentor._saveQDebounced();
      }
    },

    updateCodingLanguage(qId, lang) {
      const q = state.mentor.questions.find(x => x.id === qId);
      if (!q) return;
      q.language = lang;

      if (!q.starterCode || q.starterCode.trim() === '' || q.starterCode.includes('write your code here') || q.starterCode.includes('write your Python 3 code here')) {
        if (lang === 'python') {
          q.starterCode = "# write your Python 3 code here\nimport sys\n\nfor line in sys.stdin:\n    print(int(line) * 2)\n";
        } else if (lang === 'cpp') {
          q.starterCode = "#include <iostream>\nusing namespace std;\n\nint main() {\n    int n;\n    while (cin >> n) {\n        cout << n * 2 << std::endl;\n    }\n    return 0;\n}\n";
        } else if (lang === 'c') {
          q.starterCode = "#include <stdio.h>\n\nint main() {\n    int n;\n    while (scanf(\"%d\", &n) != EOF) {\n        printf(\"%d\\n\", n * 2);\n    }\n    return 0;\n}\n";
        } else if (lang === 'java') {
          q.starterCode = "import java.util.Scanner;\n\npublic class Solution {\n    public static void main(String[] args) {\n        Scanner sc = new Scanner(System.in);\n        while (sc.hasNextInt()) {\n            int n = sc.nextInt();\n            System.out.println(n * 2);\n        }\n    }\n}\n";
        } else if (lang === 'javascript') {
          q.starterCode = "const value = Number(readline());\nconsole.log(value * 2);\n";
        }
      }

      mentor._renderQEditor(qId);
      mentor._saveQuestions();
    },

    addTestCase(qId) {
      const q = state.mentor.questions.find(x => x.id === qId);
      if (!q) return;
      if (!q.testCases) q.testCases = [];
      q.testCases.push({input: '', expectedOutput: ''});
      mentor._renderQEditor(qId);
      mentor._saveQuestions();
    },

    removeTestCase(qId, idx) {
      const q = state.mentor.questions.find(x => x.id === qId);
      if (!q || !q.testCases || q.testCases.length <= 1) return;
      q.testCases.splice(idx, 1);
      mentor._renderQEditor(qId);
      mentor._saveQuestions();
    },

    updateTestCase(qId, idx, field, value) {
      const q = state.mentor.questions.find(x => x.id === qId);
      if (q && q.testCases && q.testCases[idx]) {
        q.testCases[idx][field] = value;
        mentor._saveQDebounced();
      }
    },

    toggleTestCaseSample(qId, idx, checked) {
      const q = state.mentor.questions.find(x => x.id === qId);
      if (q && q.testCases && q.testCases[idx]) {
        q.testCases[idx].isSample = checked;
        mentor._saveQDebounced();
      }
    },

    updateQField(qId, field, value) {
      const q = state.mentor.questions.find(x => x.id === qId);
      if (q) {
        q[field] = value;
        if (field === 'text') {
          mentor._renderQList();
          mentor._syncMediaUsage(qId);
          clearTimeout(mentor._previewTimer);
          mentor._previewTimer = setTimeout(() => mentor._renderQuestionPreview(qId), 120);
        }
        if (field === 'marks') {
          mentor._updateQCounts();
          mentor._renderQuestionPreview(qId);
        }
        mentor._saveQDebounced();
      }
    },

    toggleAllowedLang(qId, lang) {
      const q = state.mentor.questions.find(x => x.id === qId);
      if (!q) return;
      if (!q.allowedLanguages) q.allowedLanguages = ['python', 'cpp', 'c', 'java', 'javascript'];
      if (!q.templates) {
        q.templates = {
          python: { starterCode: q.starterCode || '', driverCode: '', editorialCode: '' },
          cpp: { starterCode: q.starterCode || '', driverCode: '', editorialCode: '' },
          c: { starterCode: q.starterCode || '', driverCode: '', editorialCode: '' },
          java: { starterCode: q.starterCode || '', driverCode: '', editorialCode: '' }
        };
      }
      const idx = q.allowedLanguages.indexOf(lang);
      if (idx > -1) {
        if (q.allowedLanguages.length > 1) {
          q.allowedLanguages.splice(idx, 1);
        } else {
          showExamAlert("At least one language must be allowed.", { title: 'Language Required', danger: true });
          return;
        }
      } else {
        q.allowedLanguages.push(lang);
      }
      // Set active Config Lang to one of the allowed languages if current active is removed
      if (!q.allowedLanguages.includes(state.mentor.activeConfigLang)) {
        state.mentor.activeConfigLang = q.allowedLanguages[0];
      }
      mentor._renderQEditor(qId);
      mentor._saveQuestions();
    },

    toggleCorrectOption(qId, idx, checked) {
      const q = state.mentor.questions.find(x => x.id === qId);
      if (!q) return;
      if (!q.correctOptions) q.correctOptions = [];
      const idxPos = q.correctOptions.indexOf(idx);
      if (checked) {
        if (idxPos === -1) q.correctOptions.push(idx);
      } else {
        if (idxPos > -1) q.correctOptions.splice(idxPos, 1);
      }
      mentor._saveQuestions();
    },

    _saveQDebounced: (() => {
      let timer;
      return () => {
        clearTimeout(timer);
        timer = setTimeout(() => mentor._saveQuestions(), 600);
      };
    })(),

    // What students will see: the same header and markdown as their screen.
    _renderQuestionPreview(qId) {
      const q = state.mentor.questions.find(x => x.id === qId);
      if (!q) return;
      const head = el(`qpreview-head-${qId}`);
      const body = el(`qmedia-preview-${qId}`);
      if (head) {
        const [label, cls] = QUESTION_TYPE_CHIP[q.type] || QUESTION_TYPE_CHIP.query;
        const number = state.mentor.questions.findIndex(x => x.id === qId) + 1;
        head.innerHTML = `<span class="exam-question-number">Q${number}</span><span class="exam-q-type-chip ${cls}">${label}</span><span class="exam-question-marks">${Number(q.marks) || 0} marks</span>`;
      }
      if (body) {
        body.innerHTML = String(q.text || '').trim()
          ? renderQuestionHtml(q, state.mentor.roomId)
          : '<p class="exam-qtext-empty">Nothing to preview yet. Write the question on the left.</p>';
      }
    },

    // Marks each thumbnail as used / not used, as the text changes.
    _syncMediaUsage(qId) {
      const q = state.mentor.questions.find(x => x.id === qId);
      const strip = el(`qmedia-list-${qId}`);
      if (!q || !strip) return;
      strip.querySelectorAll('[data-media-id]').forEach(card => {
        const used = String(q.text || '').includes(`[media:${card.dataset.mediaId}]`);
        card.classList.toggle('is-unused', !used);
        const note = card.querySelector('.exam-media-state');
        if (note) note.textContent = used ? 'In the question' : 'Not in the question';
      });
    },

    _renderQuestionMediaList(qId) {
      const q = state.mentor.questions.find(x => x.id === qId);
      const target = el(`qmedia-list-${qId}`);
      if (!q || !target) return;
      const text = String(q.text || '');
      const cards = (q.media || []).filter(media => media && media.id).map(media => {
        const id = escapeExamHtml(String(media.id));
        const label = escapeExamHtml(media.name || 'image');
        const url = escapeExamHtml(media.url || `/api/exam/room/${state.mentor.roomId}/media/${media.id}`);
        const used = text.includes(`[media:${media.id}]`);
        return `<div class="exam-media-card ${used ? '' : 'is-unused'}" data-media-id="${id}">
          <div class="exam-media-thumb"><img src="${url}" alt="${label}" loading="lazy"/></div>
          <div class="exam-media-name" title="${label}">${label}</div>
          <div class="exam-media-state">${used ? 'In the question' : 'Not in the question'}</div>
          <div class="exam-media-actions">
            <button type="button" class="exam-media-btn" title="Insert at the cursor" onclick="ExamPortal.mentor.insertQuestionMedia('${qId}','${id}')">Insert</button>
            <button type="button" class="exam-media-btn is-danger" title="Remove this image" aria-label="Remove ${label}" onclick="ExamPortal.mentor.deleteQuestionMedia('${qId}','${id}')">Remove</button>
          </div>
        </div>`;
      });
      const pending = ((state.mentor.uploads || {})[qId] || []).map(name => `<div class="exam-media-card is-uploading">
          <div class="exam-media-thumb"><span class="exam-media-spinner" aria-hidden="true"></span></div>
          <div class="exam-media-name">${escapeExamHtml(name)}</div>
          <div class="exam-media-state">Uploading…</div>
        </div>`);
      target.innerHTML = cards.concat(pending).join('');
      mentor._renderQuestionPreview(qId);
      mentor._bindQuestionTextEditor(qId);
    },

    // Pasting or dropping an image into the text uploads it at the cursor.
    _bindQuestionTextEditor(qId) {
      const textarea = el(`qtext-${qId}`);
      if (!textarea || textarea.dataset.mediaBound === '1') return;
      textarea.dataset.mediaBound = '1';
      const imagesIn = list => Array.from(list || []).filter(file => file && String(file.type || '').startsWith('image/'));
      textarea.addEventListener('paste', event => {
        const files = imagesIn(event.clipboardData && event.clipboardData.files);
        if (!files.length) return;
        event.preventDefault();
        mentor.addQuestionImages(qId, files);
      });
      textarea.addEventListener('dragover', event => {
        if (Array.from((event.dataTransfer && event.dataTransfer.types) || []).includes('Files')) {
          event.preventDefault();
          textarea.classList.add('is-dragover');
        }
      });
      textarea.addEventListener('dragleave', () => textarea.classList.remove('is-dragover'));
      textarea.addEventListener('drop', event => {
        textarea.classList.remove('is-dragover');
        const files = imagesIn(event.dataTransfer && event.dataTransfer.files);
        if (!files.length) return;
        event.preventDefault();
        mentor.addQuestionImages(qId, files);
      });
    },

    // Puts the image reference at the cursor, on its own line.
    insertQuestionMedia(qId, mediaId) {
      const q = state.mentor.questions.find(x => x.id === qId);
      if (!q) return;
      const textarea = el(`qtext-${qId}`);
      const text = String(q.text || '');
      const start = textarea && Number.isInteger(textarea.selectionStart) ? Math.min(textarea.selectionStart, text.length) : text.length;
      const end = textarea && Number.isInteger(textarea.selectionEnd) ? Math.min(Math.max(textarea.selectionEnd, start), text.length) : start;
      const before = text.slice(0, start);
      const after = text.slice(end);
      const insert = `${before && !before.endsWith('\n') ? '\n\n' : ''}[media:${mediaId}]${after && !after.startsWith('\n') ? '\n\n' : ''}`;
      q.text = before + insert + after;
      if (textarea) {
        textarea.value = q.text;
        const caret = before.length + insert.length;
        textarea.focus();
        textarea.setSelectionRange(caret, caret);
      }
      mentor._renderQList();
      mentor._renderQuestionMediaList(qId);
      mentor._saveQDebounced();
    },

    async uploadQuestionMedia(qId, event) {
      const files = event && event.target && event.target.files ? Array.from(event.target.files) : [];
      if (event && event.target) event.target.value = '';
      await mentor.addQuestionImages(qId, files);
    },

    async addQuestionImages(qId, files) {
      for (const file of files || []) {
        const name = escapeExamHtml(file.name || 'This file');
        if (!QUESTION_IMAGE_TYPES.includes(file.type)) {
          showExamAlert(`${name} is not a PNG, JPEG, GIF or WebP image.`, { title: 'Image Not Added', danger: true });
          continue;
        }
        if (file.size > QUESTION_IMAGE_MAX_BYTES) {
          showExamAlert(`${name} is larger than 30 MB.`, { title: 'Image Too Large', danger: true });
          continue;
        }
        await mentor._uploadQuestionImage(qId, file);
      }
    },

    // Images are uploaded in slices: the serverless host rejects request
    // bodies above ~4.5 MB.
    async _uploadQuestionImage(qId, file) {
      const q = state.mentor.questions.find(x => x.id === qId);
      if (!q) return;
      const roomId = state.mentor.roomId;
      const mentorId = state.mentor.mentorId || '';
      const uploadId = 'upl-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
      const CHUNK_SIZE = 2 * 1024 * 1024;
      const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE));
      const filename = file.name || 'pasted-image.png';
      state.mentor.uploads = state.mentor.uploads || {};
      (state.mentor.uploads[qId] = state.mentor.uploads[qId] || []).push(filename);
      mentor._renderQuestionMediaList(qId);

      try {
        for (let seq = 0; seq < totalChunks; seq++) {
          const slice = file.slice(seq * CHUNK_SIZE, Math.min(file.size, (seq + 1) * CHUNK_SIZE));
          const form = new FormData();
          form.append('mentorId', mentorId);
          form.append('uploadId', uploadId);
          form.append('seq', String(seq));
          form.append('file', slice, filename);
          const res = await fetch(`/api/exam/room/${roomId}/question/${qId}/media/chunk`, { method: 'POST', body: form });
          let payload = {};
          try { payload = await res.json(); } catch (e) { /* non-JSON error page */ }
          if (!res.ok || payload.status !== 'ok') {
            throw new Error(payload.error || `Upload failed on part ${seq + 1} of ${totalChunks}`);
          }
        }
        const completeRes = await fetch(`/api/exam/room/${roomId}/question/${qId}/media/complete`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mentorId, uploadId, filename, contentType: file.type, totalChunks }),
        });
        let result = {};
        try { result = await completeRes.json(); } catch (e) { /* non-JSON error page */ }
        if (!completeRes.ok || result.status !== 'ok' || !result.media) {
          throw new Error(result.error || 'Unable to finish the upload');
        }
        q.media = Array.isArray(q.media) ? q.media : [];
        q.media.push(result.media);
        mentor.insertQuestionMedia(qId, result.media.id);
        await mentor._saveQuestions();
      } catch (error) {
        // Drop any buffered slices so a failed attempt cannot leak storage.
        fetch(`/api/exam/room/${roomId}/question/${qId}/media/abort`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mentorId, uploadId }),
        }).catch(() => {});
        showExamAlert((error && error.message) || 'Unable to upload the image. Please try again.', { title: 'Upload Failed', danger: true });
      } finally {
        const pending = state.mentor.uploads[qId] || [];
        const at = pending.indexOf(filename);
        if (at >= 0) pending.splice(at, 1);
        mentor._renderQuestionMediaList(qId);
      }
    },

    // Removes the image from the strip, from every place the text uses it and
    // from the preview straight away, then deletes the stored file.
    async deleteQuestionMedia(qId, mediaId) {
      const q = state.mentor.questions.find(x => x.id === qId);
      if (!q) return;
      const id = String(mediaId);
      if (!(q.media || []).some(media => String(media.id) === id)) return;
      q.media = q.media.filter(media => String(media.id) !== id);
      if (!q.media.length) delete q.media;
      const marker = `[media:${id}]`;
      if (String(q.text || '').includes(marker)) {
        // Only the reference goes; the rest of the text keeps its formatting.
        q.text = q.text.split(marker).join('').replace(/\n{3,}/g, '\n\n');
        const textarea = el(`qtext-${qId}`);
        if (textarea) {
          const caret = Math.min(textarea.selectionStart || 0, q.text.length);
          textarea.value = q.text;
          textarea.setSelectionRange(caret, caret);
        }
      }
      mentor._renderQList();
      mentor._renderQuestionMediaList(qId);
      showExamToast('Image removed');
      await mentor._saveQuestions();
      try {
        await fetch(`/api/exam/room/${state.mentor.roomId}/question/${qId}/media/${encodeURIComponent(id)}?mentorId=${encodeURIComponent(state.mentor.mentorId || '')}`, { method: 'DELETE' });
      } catch (error) {
        // The question no longer uses the file; it expires with the room.
      }
    },

    async _saveQuestions() {
      if (!state.mentor.roomId || !state.mentor.mentorId) return false;
      const roomId = state.mentor.roomId;
      const run = async () => {
        if (roomId !== state.mentor.roomId) return false;
        const questions = mentor._payloadQuestions();
        const body = JSON.stringify(questions);
        if (body === state.mentor.lastSavedBody) return true;      // nothing changed since the last save
        const res = await apiCall(`/api/exam/room/${roomId}/questions`, 'POST', { mentorId: state.mentor.mentorId, questions });
        if (!res || res.status !== 'ok') {
          showExamToast((res && res.error) ? `Could not save the paper: ${res.error}` : 'Could not save the paper. Check your connection.');
          return false;
        }
        state.mentor.lastSavedBody = body;
        mentor._updateQCounts();
        if (typeof res.scheduleReady === 'boolean') mentor._setScheduleReady(res.scheduleReady);
        return true;
      };
      // Saves run one after another, so an older answer can never overwrite a newer list.
      const queued = (state.mentor.saveChain || Promise.resolve()).then(run, run);
      state.mentor.saveChain = queued.catch(() => false);
      return queued;
    },

    async runSqlPreview(qId) {
      const q = state.mentor.questions.find(x => x.id === qId);
      if (!q || !isSqlQuestion(q)) return;

      const cm = state.mentor.miniEditors[qId];
      const query = cm ? cm.getValue() : (q.expectedQuery || '');
      const datasetIds = q.datasetIds || (q.datasetId ? [q.datasetId] : []);
      const statusEl = el(`freeze-status-${qId}`);
      const outputEl = el(`freeze-output-${qId}`);

      if (!datasetIds.length) {
        showMsg(`freeze-status-${qId}`, '-- Select at least one dataset first', true);
        if (statusEl) statusEl.style.display = 'block';
        return;
      }
      if (!query.trim()) {
        showMsg(`freeze-status-${qId}`, '-- Write the SQL query first', true);
        if (statusEl) statusEl.style.display = 'block';
        return;
      }

      if (statusEl) {
        statusEl.textContent = '-- Running SQL with the exam sandbox...';
        statusEl.style.display = 'block';
        statusEl.style.color = 'var(--text3)';
      }

      const res = await runExamSql(state.mentor.roomId, datasetIds, query, 10000, {
        onProgress: event => { if (statusEl) statusEl.textContent = event.waitSeconds ? `${event.label}, ${event.detail}` : event.label; }
      });
      if (res.status === 'ok') {
        q.lastOutputPreview = (res.rows || []).slice(0, 20);
        q.lastOutputError = null;
        if (statusEl) {
          statusEl.textContent = `-- SQL executed — ${(res.rows || []).length} row(s) returned`;
          statusEl.style.color = 'var(--green3)';
        }
        if (outputEl) {
          outputEl.style.display = 'block';
          outputEl.style.borderColor = 'var(--border2)';
          outputEl.innerHTML = `<span style="color:var(--green2)">-- Preview output</span>${renderExamSqlResult(res)}`;
        }
      } else {
        q.lastOutputError = res.error || '-- SQL execution failed';
        if (statusEl) {
          statusEl.textContent = q.lastOutputError;
          statusEl.style.color = 'var(--red)';
        }
        if (outputEl) {
          outputEl.style.display = 'block';
          outputEl.style.borderColor = 'var(--red)';
          outputEl.innerHTML = `<span style="color:var(--red)">-- SQL execution failed</span>\n${escapeExamHtml(q.lastOutputError)}`;
        }
      }
    },

    async freezeAnswer(qId) {
      const q = state.mentor.questions.find(x => x.id === qId);
      if (!q) return;

      const cmt = q.type === 'sql' ? '--' : '//';

      const cm = state.mentor.miniEditors[qId];
      const query = cm ? cm.getValue() : q.expectedQuery;

      const datasetIds = q.datasetIds || (q.datasetId ? [q.datasetId] : []);

      if (datasetIds.length === 0) {
        showMsg(`freeze-status-${qId}`, `${cmt} Select at least one dataset first`, true);
        el(`freeze-status-${qId}`).style.display = 'block';
        return;
      }
      if (!query || !query.trim()) {
        showMsg(`freeze-status-${qId}`, `${cmt} Write the expected query first`, true);
        el(`freeze-status-${qId}`).style.display = 'block';
        return;
      }

      showMsg(`freeze-status-${qId}`, `${cmt} Running query...`, false);
      el(`freeze-status-${qId}`).style.display = 'block';

      const res = await apiCall(`/api/exam/room/${state.mentor.roomId}/freeze`, 'POST', {
        mentorId: state.mentor.mentorId,
        questionId: qId,
        datasetIds,
         query,
         queryType: q.type === 'sql' ? 'sql' : 'query',
         type: q.type === 'sql' ? 'sql' : 'query',
      });

      if (res.status === 'ok') {
        q.answerFrozen = true;
        q.expectedQuery = query;
        q.answerDocCount = res.docCount;
        q.lastOutputPreview = res.preview || [];
        q.lastOutputError = null;
        await mentor._saveQuestions();
        mentor._renderQList();
        mentor._renderQEditor(qId);
      } else {
        q.lastOutputError = res.error || `${cmt} Error running query`;
        q.lastOutputPreview = null;
        showMsg(`freeze-status-${qId}`, res.error || `${cmt} Error running query`, true);
        mentor._renderQEditor(qId);
      }
    },

    async generateCodingOutputs(qId) {
      const q = state.mentor.questions.find(x => x.id === qId);
      if (!q) return;

      const activeLang = state.mentor.activeConfigLang || q.allowedLanguages[0] || 'python';
      const cmt = langCommentPrefix(activeLang);
      const cmE = state.mentor.miniEditors[`editorial-${qId}`];
      const editorialCode = cmE ? cmE.getValue() : (((q.templates && q.templates[activeLang]) ? q.templates[activeLang].editorialCode : null) || '');

      if (!editorialCode || !editorialCode.trim()) {
        showExamAlert("Please write the editorial correct solution code first.", { title: 'Editorial Required', danger: true });
        return;
      }

      if (!q.testCases || q.testCases.length === 0) {
        showExamAlert("Please add at least one testcase first.", { title: 'Test Cases Required', danger: true });
        return;
      }

      const statusEl = el(`gen-status-${qId}`);
      const btn = el(`btn-gen-outputs-${qId}`);
      const btnOriginal = btn ? btn.innerHTML : '';
      clearGenerationLog(qId);
      appendGenerationLog(qId, 'Starting expected-output generation…', 'active');
      if (statusEl) {
        statusEl.textContent = `${cmt} Running editorial code against inputs...`;
        statusEl.style.color = 'var(--text3)';
        statusEl.style.display = 'block';
      }
      if (btn) {
        btn.disabled = true;
        btn.innerHTML = `<span class="exam-generation-spinner" aria-hidden="true"></span> Generating…`;
      }

      const inputs = q.testCases.map(tc => tc.input || '');
      const driverCode = ((q.templates && q.templates[activeLang]) ? q.templates[activeLang].driverCode : null) || '';

      const res = await generateCodingOutputsWithFallback(
        activeLang,
        editorialCode,
        inputs,
        q.templateType,
        driverCode,
        detail => {
          const detailText = String(detail || '');
          const detailKind = detailText.toLowerCase().includes('remote') ? 'remote' : (detailText.toLowerCase().includes('failed') ? 'error' : 'active');
          appendGenerationLog(qId, detailText, detailKind);
          if (statusEl) statusEl.textContent = `${cmt} ${detail}`;
        }
      );

      if (btn) {
        btn.disabled = false;
        btn.innerHTML = btnOriginal;
      }

      if (res.status === 'ok' && res.outputs) {
        appendGenerationLog(qId, 'Expected outputs generated and frozen successfully.', res.executionOrigin === 'remote' ? 'remote' : 'success');
        finishGenerationLog(qId, true, res.executionOrigin);
        if (statusEl) {
          statusEl.textContent = `${cmt} Expected outputs generated and frozen successfully!`;
          statusEl.style.color = 'var(--green3)';
        }
        res.outputs.forEach((out, idx) => {
          if (q.testCases[idx]) {
            q.testCases[idx].expectedOutput = out;
          }
        });
        q.templates[activeLang].editorialCode = editorialCode;
        await mentor._saveQuestions();
        mentor._renderQEditor(qId);
      } else {
        appendGenerationLog(qId, 'Generation failed: ' + (res.error || 'Failed to execute solution'), 'error');
        finishGenerationLog(qId, false, res.executionOrigin);
        if (statusEl) {
          statusEl.textContent = `${cmt} Error: ${res.error || 'Failed to execute solution'}`;
          statusEl.style.color = 'var(--red)';
        }
      }
    },

    // ── Dataset Upload ─────────────────────────────────────────────────────

    async uploadDataset(event) {
      const file = event.target.files[0];
      if (!file) return;

      showMsg('exam-upload-msg', '// Reading file...', false);
      el('exam-upload-msg').style.display = 'block';

      const text = await file.text();
      let docs;
      try {
        if (file.name.endsWith('.csv')) {
          docs = mentor._csvToJson(text);
        } else {
          docs = JSON.parse(text);
        }
        if (!Array.isArray(docs)) docs = [docs];
      } catch (e) {
        showMsg('exam-upload-msg', `// Parse error: ${e.message}`, true);
        return;
      }

      const name = file.name.replace(/\.(json|csv)$/i, '');
      showMsg('exam-upload-msg', `// Uploading ${docs.length} documents...`, false);

      const res = await apiCall(`/api/exam/room/${state.mentor.roomId}/dataset`, 'POST', {
        mentorId: state.mentor.mentorId,
        name,
        docs,
      });

      event.target.value = '';

      if (res.status === 'ok') {
        state.mentor.datasets.push({
          datasetId: res.datasetId,
          name: res.name,
          collection: res.collection,
          docCount: res.docCount,
        });
        mentor._renderDatasetTable();
        if (state.mentor.currentQId) mentor._renderQEditor(state.mentor.currentQId);
        showMsg('exam-upload-msg', `// "${res.name}" uploaded — ${res.docCount} documents`, false);
      } else {
        showMsg('exam-upload-msg', res.error || '// Upload failed', true);
      }
    },

    _csvToJson(csv) {
      const lines = csv.trim().split('\n');
      const headers = lines[0].split(',').map(h => h.trim().replace(/"/g, ''));
      return lines.slice(1).map(line => {
        const vals = line.split(',').map(v => v.trim().replace(/"/g, ''));
        const obj = {};
        headers.forEach((h, i) => {
          const v = vals[i] || '';
          obj[h] = isNaN(v) ? v : parseFloat(v);
        });
        return obj;
      });
    },

    _renderDatasetTable() {
      const tbody = el('mentor-dataset-tbody');
      const datasets = state.mentor.datasets;
      if (datasets.length === 0) {
        tbody.innerHTML = '<tr id="mentor-dataset-empty-row"><td colspan="4" style="text-align:center;color:var(--text3);font-family:\'JetBrains Mono\',monospace;padding:20px">// No datasets uploaded yet</td></tr>';
        return;
      }
      tbody.innerHTML = datasets.map(ds => `
        <tr>
          <td><strong>${ds.name}</strong></td>
          <td class="exam-dataset-coll">${ds.collection}</td>
          <td>${ds.docCount}</td>
          <td>
            <button class="phbtn" style="color:var(--red)" onclick="ExamPortal.mentor.deleteDataset('${ds.datasetId}')" title="Delete dataset">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>
            </button>
          </td>
        </tr>
      `).join('');
    },

    async deleteDataset(datasetId) {
      await apiCall(`/api/exam/room/${state.mentor.roomId}/dataset/${datasetId}`, 'DELETE', {
        mentorId: state.mentor.mentorId,
      });
      state.mentor.datasets = state.mentor.datasets.filter(d => d.datasetId !== datasetId);
      mentor._renderDatasetTable();
      if (state.mentor.currentQId) mentor._renderQEditor(state.mentor.currentQId);
    },

    // ── Room Lifecycle ─────────────────────────────────────────────────────

    // Freeze expected answers for every question (shared by Start and
    // Schedule). Resolves false when the mentor chooses to go back.
    async _prepareQuestions({ button = null, verb = 'starting the exam' } = {}) {
      const freezeFailures = [];
      const progress = createButtonProgress(button);
      const totalUnits = state.mentor.questions.length + 1;   // one per question, plus saving
      const qLabel = (q) => {
        const n = state.mentor.questions.indexOf(q);
        const title = (q.title || '').replace(/\s+/g, ' ').trim();
        const short = title.length > 40 ? title.slice(0, 40) + '…' : title;
        return `Q${n >= 0 ? n + 1 : '?'} (${q.type})${short ? ' — ' + short : ''}`;
      };

      // Auto-generate and freeze expected outputs for every question type
      try {
        for (const [qIndex, q] of state.mentor.questions.entries()) {
          progress.update(qIndex, totalUnits, `Preparing Q${qIndex + 1} of ${state.mentor.questions.length}`);

          if (isDataQuestion(q)) {
            if (q.answerFrozen) continue;
            const datasetIds = q.datasetIds || (q.datasetId ? [q.datasetId] : []);
            const query = q.expectedQuery || '';
            if (datasetIds.length === 0 || !query.trim()) {
              freezeFailures.push(`${qLabel(q)} — missing dataset or expected query`);
              continue;
            }
            try {
              const res = await apiCall(`/api/exam/room/${state.mentor.roomId}/freeze`, 'POST', {
                mentorId: state.mentor.mentorId,
                questionId: q.id,
                datasetIds,
                query,
                queryType: q.type === 'sql' ? 'sql' : 'query',
                type: q.type === 'sql' ? 'sql' : 'query',
              });
              if (res.status === 'ok') {
                q.answerFrozen = true;
                q.answerDocCount = res.docCount;
                q.lastOutputPreview = res.preview || [];
                q.lastOutputError = null;
              } else {
                q.lastOutputError = res.error || `${q.type === 'sql' ? '--' : '//'} Error running query`;
                freezeFailures.push(`${qLabel(q)} — ${res.error || 'freeze failed'}`);
              }
            } catch (freezeErr) {
              freezeFailures.push(`${qLabel(q)} — ${freezeErr.message || 'freeze failed'}`);
            }
          } else if (q.type === 'coding') {
            const inputs = (q.testCases || []).map(tc => tc.input || '');
            if (inputs.length === 0) {
              freezeFailures.push(`${qLabel(q)} — no test cases defined`);
              continue;
            }
            const langs = q.allowedLanguages && q.allowedLanguages.length ? q.allowedLanguages : ['python'];
            for (const [langIndex, lang] of langs.entries()) {
              progress.update(qIndex + langIndex / langs.length, totalUnits, `Q${qIndex + 1} · ${lang.toUpperCase()}`);
              clearGenerationLog(q.id);
              const tpl = (q.templates && q.templates[lang]) ? q.templates[lang] : null;
              const editorialCode = tpl ? tpl.editorialCode : '';
              if (!editorialCode || !editorialCode.trim()) {
                freezeFailures.push(`${qLabel(q)} (${lang}) — no editorial solution code`);
                continue;
              }
              try {
                const res = await generateCodingOutputsWithFallback(
                  lang,
                  editorialCode,
                  inputs,
                  q.templateType,
                  (tpl && tpl.driverCode) || '',
                  detail => appendGenerationLog(q.id, `${lang.toUpperCase()}: ${detail}`, String(detail || '').toLowerCase().includes('remote') ? 'remote' : 'active')
                );
                if (res.status === 'ok' && res.outputs) {
                  appendGenerationLog(q.id, 'Expected outputs frozen for ' + lang.toUpperCase() + '.', res.executionOrigin === 'remote' ? 'remote' : 'success');
                  finishGenerationLog(q.id, true, res.executionOrigin);
                  res.outputs.forEach((out, idx) => {
                    if (q.testCases[idx]) q.testCases[idx].expectedOutput = out;
                  });
                } else {
                  appendGenerationLog(q.id, 'Output generation failed for ' + lang.toUpperCase() + ': ' + (res.error || 'unknown error'), 'error');
                  finishGenerationLog(q.id, false, res.executionOrigin);
                  freezeFailures.push(`${qLabel(q)} (${lang}) — ${res.error || 'output generation failed'}`);
                }
              } catch (genErr) {
                freezeFailures.push(`${qLabel(q)} (${lang}) — ${genErr.message || 'output generation failed'}`);
              }
            }
          } else if (q.type === 'mcq') {
            // MCQ answers are graded directly from correctOption(s); nothing to generate
            q.answerFrozen = true;
          }
        }

        progress.update(state.mentor.questions.length, totalUnits, 'Saving');
        await mentor._saveQuestions();
        mentor._renderQList();
        if (state.mentor.currentQId) mentor._renderQEditor(state.mentor.currentQId);
      } finally {
        progress.done();
      }

      const unfrozen = state.mentor.questions.filter(q => isDataQuestion(q) && !q.answerFrozen);
      if (freezeFailures.length > 0 || unfrozen.length > 0) {
        const lines = [];
        if (unfrozen.length > 0) lines.push(`${unfrozen.length} query question(s) still have no frozen answer — students will get 0 marks for those.`);
        if (freezeFailures.length > 0) lines.push('Freeze issues:\n' + freezeFailures.map(f => '• ' + f).join('\n'));
        const proceed = await showExamConfirm(`${lines.join('\n\n')}\n\nContinue ${verb}?`, {
          title: 'Freeze Warnings',
          confirmText: 'Continue',
          cancelText: 'Go Back'
        });
        if (!proceed) return false;
      }
      return true;
    },

    // The top-bar button: Start Exam, Confirm schedule or Start now, depending on
    // the schedule. A pending schedule can never be skipped by accident.
    async startExam() {
      if (state.mentor.questions.length === 0) {
        showExamAlert('Add at least one question before starting the exam.', { title: 'No Questions', danger: true });
        return;
      }
      const at = Number(state.mentor.scheduledStartAt || 0);
      const pending = at && at * 1000 > serverClock.now();
      if (pending && !state.mentor.scheduleReady) return mentor.confirmSchedule();
      if (pending) return mentor.startExamNow();
      return mentor._startExamRequest(false);
    },

    async startExamNow() {
      const at = Number(state.mentor.scheduledStartAt || 0);
      if (at && at * 1000 > serverClock.now()) {
        const ok = await showExamConfirm(`This exam is scheduled for ${fmtWhen(at)}.\n\nStarting now lets every waiting student in immediately and removes the schedule.`, {
          title: 'Start now?', danger: true, confirmText: 'Start now', cancelText: 'Keep the schedule',
        });
        if (!ok) return;
        return mentor._startExamRequest(true);
      }
      return mentor._startExamRequest(false);
    },

    async _startExamRequest(overrideSchedule) {
      await mentor.flushPendingDeletes();
      if (!(await mentor._prepareQuestions({ button: el('btn-start-exam'), verb: 'starting the exam' }))) return;
      const res = await apiCall(`/api/exam/room/${state.mentor.roomId}/start`, 'POST', {
        mentorId: state.mentor.mentorId,
        overrideSchedule: !!overrideSchedule,
        ...tzInfo(),
      });
      if (res.status === 'ok') {
        state.mentor.startedAt = res.startedAt;
        state.mentor.scheduledStartAt = null;
        state.mentor.scheduleReady = false;
        mentor._updateStatusUI('live');
        reportMentorMail(res.mail);
        return;
      }
      if (res.code === 'SCHEDULED') {
        // The server knows about a schedule this page did not (another tab changed it).
        state.mentor.scheduledStartAt = Number(res.scheduledStartAt) || null;
        return mentor.startExamNow();
      }
      showExamAlert(res.error || 'Could not start the exam.', { title: 'Start Failed', danger: true });
    },

    async emailDetails() {
      const button = el('mentor-email-details-btn');
      if (button) button.disabled = true;
      const res = await apiCall(`/api/exam/room/${state.mentor.roomId}/email-details`, 'POST', {
        mentorId: state.mentor.mentorId,
        ...tzInfo(state.mentor.scheduledStartAt ? state.mentor.scheduledStartAt * 1000 : Date.now()),
      });
      if (button) button.disabled = false;
      if (res.status === 'ok' && res.mail && res.mail.sent) {
        showExamToast(`Exam details emailed to ${res.mail.to}`);
      } else {
        showExamAlert(res.error || 'The email could not be sent.', { title: 'Email Not Sent', danger: true });
      }
    },

    async endExam() {
      if (!(await showExamConfirm('End the exam? Students will no longer be able to submit answers.', { title: 'End Exam', danger: true, confirmText: 'End Exam', cancelText: 'Cancel' }))) return;
      const res = await apiCall(`/api/exam/room/${state.mentor.roomId}/end`, 'POST', {
        mentorId: state.mentor.mentorId,
      });
      if (res.status === 'ok') {
        mentor._updateStatusUI('ended');
        // Final leaderboard fetch
        mentor.fetchLeaderboard();
        if (res.mail && res.mail.sent) showExamToast(`Results sheets and the archive link were emailed to ${res.mail.to}`);
        else if (res.mail && res.mail.reason === 'error') showExamToast('The exam ended, but the results email could not be sent. Export the results from the dashboard.');
      }
    },

    // ── Participants Polling ───────────────────────────────────────────────

    _startParticipantPoll() {
      if (state.mentor.isPlayback) return;
      clearInterval(state.mentor.participantInterval);
      mentor._fetchParticipants();
      state.mentor.participantInterval = pollWhileShown(mentor._fetchParticipants, 5000);
    },

    async _fetchParticipants() {
      const roomId = state.mentor.roomId;
      if (!roomId) return;
      const res = await apiCall(`/api/exam/room/${roomId}?participantsLimit=${PARTICIPANT_PANEL_LIMIT}`);
      if (res.status === 'ok') {
        renderParticipants(res.participants || [], 'mentor-participants-body', 'mentor-participants-count', res.participantCount);
        mentor._announceBlocked(res);
        state.mentor.participantCount = Number(res.participantCount || 0);
        if (res.meta) {
          mentor._applyServerSettings(res.meta);
          mentor._applyServerSchedule(res.meta);
          if (res.meta.status === 'live' && state.mentor.status === 'waiting') {
            // The scheduled start happened (this poll may have triggered it).
            state.mentor.startedAt = Number(res.meta.startedAt) || Math.floor(Date.now() / 1000);
            mentor._updateStatusUI('live');
            showExamToast('The scheduled exam has started');
          } else {
            mentor._renderSchedule();
          }
        }
      }
    },

    // ── Leaderboard Polling ────────────────────────────────────────────────

    _startLeaderboardPoll() {
      clearInterval(state.mentor.lbInterval);
      mentor.fetchLeaderboard();
      state.mentor.lbInterval = pollWhileShown(mentor.fetchLeaderboard, 4000);
    },

    // The leaderboard is paged on the server: each poll fetches and renders
    // only the visible page, so rooms with thousands of students stay fast.
    _lbView() {
      if (!state.mentor.lb) state.mentor.lb = { offset: 0, pageSize: LEADERBOARD_PAGE_SIZE, query: '', total: 0 };
      return state.mentor.lb;
    },

    async fetchLeaderboard() {
      const roomId = state.mentor.roomId;
      if (!roomId) return;

      if (state.mentor.isPlayback) {
        mentor._renderPlaybackPage();
        return;
      }

      // Pulse animation
      const dot = el('lb-pulse-dot');
      if (dot) {
        dot.classList.remove('pulsing');
        setTimeout(() => dot.classList.add('pulsing'), 50);
      }

      const view = mentor._lbView();
      const params = new URLSearchParams({
        limit: String(view.pageSize),
        offset: String(view.offset),
        sort: state.mentor.sortMode || 'score'
      });
      if (view.query) params.set('q', view.query);
      const res = await apiCall(`/api/exam/room/${roomId}/leaderboard?${params.toString()}`);
      if (res.status !== 'ok') return;

      view.total = Number(res.total || 0);
      if (view.offset > 0 && view.offset >= view.total) {
        // The page emptied (filter changed, students removed): show the last one.
        view.offset = Math.max(0, Math.floor((view.total - 1) / view.pageSize) * view.pageSize);
        return mentor.fetchLeaderboard();
      }
      const maxScore = res.maxScore || 0;
      const totalQ = res.totalQuestions || 0;
      state.mentor.maxScore = maxScore;

      if (el('lb-max-score-label')) el('lb-max-score-label').textContent = `${maxScore} pts · ${totalQ} Q`;

      mentor.renderLeaderboard(res.leaderboard || [], maxScore, view.offset);
      mentor._renderLeaderboardPager();
    },

    _renderPlaybackPage() {
      const view = mentor._lbView();
      let rows = state.mentor.leaderboardData || [];
      if (view.query) {
        const q = view.query.toLowerCase();
        rows = rows.filter(r => String(r.name || '').toLowerCase().includes(q) || String(r.rollNo || '').toLowerCase().includes(q));
      }
      if (state.mentor.sortMode === 'roll') rows = [...rows].sort(compareRollNumbers);
      view.total = rows.length;
      if (view.offset >= view.total) view.offset = Math.max(0, Math.floor((view.total - 1) / view.pageSize) * view.pageSize);
      mentor.renderLeaderboard(rows.slice(view.offset, view.offset + view.pageSize), state.mentor.maxScore || 0, view.offset);
      mentor._renderLeaderboardPager();
    },

    _renderLeaderboardPager() {
      const view = mentor._lbView();
      const range = el('mentor-lb-range');
      const start = view.total ? view.offset + 1 : 0;
      const end = Math.min(view.offset + view.pageSize, view.total);
      if (range) range.textContent = `${start}–${end} of ${view.total}`;
      const prev = el('mentor-lb-prev');
      const next = el('mentor-lb-next');
      if (prev) prev.disabled = view.offset <= 0;
      if (next) next.disabled = end >= view.total;
    },

    pageLeaderboard(direction) {
      const view = mentor._lbView();
      const last = Math.max(0, Math.floor((view.total - 1) / view.pageSize) * view.pageSize);
      view.offset = Math.min(last, Math.max(0, view.offset + direction * view.pageSize));
      mentor.fetchLeaderboard();
    },

    searchLeaderboard(value) {
      clearTimeout(state.mentor.lbSearchTimer);
      state.mentor.lbSearchTimer = setTimeout(() => {
        const view = mentor._lbView();
        view.query = String(value || '').trim();
        view.offset = 0;
        mentor.fetchLeaderboard();
      }, 250);
    },

    renderLeaderboard(data, maxScore, startOffset = 0) {
      const tbody = el('mentor-lb-tbody');
      if (!tbody) return;

      if (!data || data.length === 0) {
        state.mentor.lbPrev = null;
        tbody.innerHTML = '<tr><td colspan="10" class="exam-lb-empty">// Waiting for submissions...</td></tr>';
        return;
      }

      // Rows arrive already ordered (by the server, or by _renderPlaybackPage).
      const sorted = data;
      // Remember the rows by student: View and Remove look the student up here
      // (the live leaderboard is paged on the server, so there is no full list).
      state.mentor.lbRowsById = state.mentor.lbRowsById || {};
      sorted.forEach(row => { state.mentor.lbRowsById[String(row.studentId)] = row; });
      const totalQuestions = (state.mentor.questions || []).length;

      // FLIP, step 1: remember where each student's row is and what rank it
      // had. Rank changes only animate within the same view (page, search,
      // sort); switching views just redraws.
      const view = mentor._lbView();
      const viewKey = `${state.mentor.sortMode || 'score'}|${view.query || ''}|${startOffset}`;
      const prev = state.mentor.lbPrev && state.mentor.lbPrev.key === viewKey ? state.mentor.lbPrev : null;
      const oldTops = new Map();
      if (prev) {
        tbody.querySelectorAll('tr[data-sid]').forEach(tr => oldTops.set(tr.dataset.sid, tr.getBoundingClientRect().top));
      }
      const newRanks = {};

      tbody.innerHTML = sorted.map((row, i) => {
        // Score order uses the server's competition rank (ties share a rank).
        const rank = state.mentor.sortMode !== 'roll' && row.rank ? row.rank : startOffset + i + 1;
        const sid = String(row.studentId || '');
        newRanks[sid] = rank;
        const oldRank = prev ? prev.ranks[sid] : undefined;
        const moved = prev && state.mentor.sortMode !== 'roll' && oldRank !== undefined && oldRank !== rank;
        const delta = moved ? oldRank - rank : 0;
        const moveBadge = moved
          ? `<span class="exam-lb-move ${delta > 0 ? 'is-up' : 'is-down'}" title="${delta > 0 ? 'Up' : 'Down'} ${Math.abs(delta)}">${delta > 0 ? '▲' : '▼'}${Math.abs(delta)}</span>`
          : '';
        const motionClass = moved ? (delta > 0 ? ' exam-lb-rose' : ' exam-lb-fell') : (prev && oldRank === undefined ? ' exam-lb-new' : '');
        const scorePct = maxScore > 0 ? Math.max(0, Math.min(100, (Number(row.totalScore) || 0) / maxScore * 100)) : 0;
        const rankClass = rank <= 3 ? `exam-lb-rank-${rank}` : '';
        const rowClass = rank <= 3 ? `exam-lb-row-${rank}` : '';
        const accuracy = row.answered > 0
          ? Math.round((row.correct / row.answered) * 100) + '%'
          : '—';
        const lastSub = row.lastSubmission ? timeAgo(row.lastSubmission) : '—';
        const fullscreenExits = Number(row.fullscreenExits || 0);
        const copyPasteAttempts = Number(row.copyPasteAttempts || 0);
        const flagCount = fullscreenExits + copyPasteAttempts + strictTotal(row.strictViolations);
        const flagClass = flagCount > 0 ? 'is-flagged' : 'is-clear';
        const flagsBadge = `<button class="exam-flag-badge ${flagClass}" onclick="ExamPortal.mentor.showFlaggedDetails('${String(row.name || 'Student').replace(/'/g, "\\'")}', ${fullscreenExits}, ${copyPasteAttempts}, ${Number(row.lastFlaggedAt || 0)}, '${row.studentId}', '${strictText(row.strictViolations)}')" title="View proctoring details"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path stroke-linecap="round" stroke-linejoin="round" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16.999c-.77 1.333.192 3 1.732 3z"/></svg>${flagCount}</button>`;

        const blockedBadge = row.isBlocked ? `<span class="exam-status-chip exam-chip-ended" style="font-size: 10px; margin-left: 6px; padding: 2px 6px; background: rgba(255, 77, 77, 0.08); color: #ff4d4d; border: 1px solid rgba(255, 77, 77, 0.3);" title="Reason: ${esc(row.blockReason || 'Kicked')}">BLOCKED</span>` : '';
        const nameContent = row.isBlocked ? `<span style="text-decoration: line-through; opacity: 0.6;">${esc(row.name)}</span> ${blockedBadge}` : esc(row.name);

        const secsLeft = (row.remainingSeconds === null || row.remainingSeconds === undefined)
          ? null
          : Number(row.remainingSeconds);
        const deadline = secsLeft === null ? '' : steadyDeadline(row.studentId, Date.now() / 1000 + secsLeft);
        const timeLeftCell = `<td class="exam-lb-time exam-lb-countdown${secsLeft !== null && secsLeft <= 60 ? ' is-low' : ''}" data-deadline="${deadline}">${secsLeft === null ? '—' : fmtTimeLeft(secsLeft)}</td>`;

        return `
          <tr class="${rowClass}${motionClass}" data-sid="${esc(sid)}">
            <td class="exam-lb-rank lb-c ${rankClass}"><span class="exam-lb-rank-num">${rank}</span>${moveBadge}</td>
            <td class="exam-lb-name" title="${esc(row.name)}">${nameContent}</td>
            <td class="exam-lb-mono">${esc(row.rollNo)}</td>
            <td><span class="exam-participant-branch">${esc(row.branch)}</span></td>
            <td class="exam-lb-score"><div class="exam-lb-score-cell"><span>${row.totalScore}<span class="exam-lb-dim">/${maxScore}</span></span><span class="exam-lb-score-bar"><span style="width:${scorePct.toFixed(1)}%"></span></span></div></td>
            <td class="exam-lb-accuracy">${row.answered}<span class="exam-lb-dim">/${totalQuestions}</span> <span class="exam-lb-dim">· ${accuracy}</span></td>
            <td class="exam-lb-flags lb-c">${flagsBadge}</td>
            <td class="exam-lb-time">${lastSub}</td>
            ${timeLeftCell}
            <td class="exam-lb-actions lb-r">
              <button class="exam-lb-icon-btn"
                onclick="ExamPortal.mentor.viewSubmission('${row.studentId}')"
                title="View submissions" aria-label="View submissions of ${esc(row.name)}">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M12 4C7 4 2.73 7.11 1 12c1.73 4.89 6 8 11 8s9.27-3.11 11-8c-1.73-4.89-6-8-11-8zm0 13c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5zm0-8c-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3-1.34-3-3-3z"/></svg>
              </button>
              ${state.mentor.isPlayback ? '' : `
              <button class="exam-lb-icon-btn is-danger"
                onclick="ExamPortal.mentor.removeStudent('${row.studentId}')"
                title="Remove student" aria-label="Remove ${esc(row.name)}">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>
              </button>
              `}
            </td>
          </tr>
        `;
      }).join('');

      state.mentor.lbPrev = { key: viewKey, ranks: newRanks };

      // FLIP, steps 2-4: start each moved row at its old position, then let
      // it glide to the new one (like a live contest scoreboard).
      if (!oldTops.size || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
      const movers = [];
      tbody.querySelectorAll('tr[data-sid]').forEach(tr => {
        const before = oldTops.get(tr.dataset.sid);
        if (before === undefined) return;
        const dy = before - tr.getBoundingClientRect().top;
        if (Math.abs(dy) < 1) return;
        tr.style.transition = 'none';
        tr.style.transform = `translateY(${dy}px)`;
        movers.push(tr);
      });
      if (!movers.length) return;
      void tbody.offsetHeight; // apply the starting positions before animating
      movers.forEach(tr => {
        tr.style.transition = 'transform 600ms cubic-bezier(.2,.8,.2,1)';
        tr.style.transform = '';
        tr.addEventListener('transitionend', () => { tr.style.transition = ''; }, { once: true });
      });
    },

    // ── Export ─────────────────────────────────────────────────────────────

    setSortMode(mode) {
      state.mentor.sortMode = mode;
      el('sort-btn-score').classList.toggle('active', mode === 'score');
      el('sort-btn-roll').classList.toggle('active', mode === 'roll');
      mentor._lbView().offset = 0;
      mentor.fetchLeaderboard();
    },

    async exportXLSX() {
      let data = [];
      let maxScore = 0;
      if (state.mentor.isPlayback) {
        data = state.mentor.leaderboardData || [];
        if (state.mentor.sortMode === 'roll') data = [...data].sort(compareRollNumbers);
        maxScore = state.mentor.maxScore || 0;
      } else {
        // Every page of the final leaderboard (up to 1000 rows per request).
        const sort = state.mentor.sortMode || 'score';
        for (let offset = 0; ; offset += EXPORT_PAGE_SIZE) {
          const res = await apiCall(`/api/exam/room/${state.mentor.roomId}/leaderboard?limit=${EXPORT_PAGE_SIZE}&offset=${offset}&sort=${sort}`);
          if (res.status !== 'ok') {
            showExamAlert(`Export failed: ${res.error || 'could not load the leaderboard'}`, { title: 'Export Failed', danger: true });
            return;
          }
          data = data.concat(res.leaderboard || []);
          maxScore = res.maxScore || 0;
          if (!res.hasMore) break;
        }
      }

      const byScore = state.mentor.sortMode !== 'roll';
      let formattedData = data.map((row, i) => ({
        Rank: byScore && row.rank ? row.rank : i + 1,
        Name: row.name,
        'Roll No': row.rollNo,
        Branch: row.branch,
        Score: row.totalScore,
        'Max Score': maxScore,
        Percentage: maxScore > 0 ? `${Math.round((row.totalScore / maxScore) * 100)}%` : '0%',
        Answered: row.answered,
        Correct: row.correct,
      }));

      if (typeof XLSX === 'undefined') {
        showExamAlert('SheetJS not loaded. Please check your internet connection.', { title: 'Export Unavailable', danger: true });
        return;
      }

      const ws = XLSX.utils.json_to_sheet(formattedData);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Results');
      const date = new Date().toISOString().split('T')[0];
      const filename = `${state.mentor.title.replace(/\s+/g, '_')}_${date}_results.xlsx`;
      XLSX.writeFile(wb, filename);
    },

    async cleanupRoom() {
      if (state.mentor.isPlayback) {
        state.mentor.isPlayback = false;
        mentor._teardownMentorRoom();
        state.mentor.participants = [];
        state.mentor.leaderboardData = [];
        state.mentor.offlineSubmissions = {};
        showRoleSelection();
        return;
      }
      if (!(await showExamConfirm('Delete this exam and all its data (questions, datasets, images and every student\'s answers)? This cannot be undone. Download the archive first if you need the results.', { title: 'Delete Exam Data', danger: true, confirmText: 'Delete Data', cancelText: 'Cancel' }))) return;
      const res = await apiCall(`/api/exam/room/${state.mentor.roomId}/cleanup`, 'DELETE', { mentorId: state.mentor.mentorId });
      if (res.status !== 'ok' && !roomIsGone(res)) {
        showExamAlert(res.error || 'Could not delete the exam data. Nothing was removed; try again.', { title: 'Delete Failed', danger: true });
        return;
      }
      mentor._teardownMentorRoom();
      showRoleSelection();
    },

    async exportArchive() {
      if (!state.mentor.roomId || !state.mentor.mentorId) return;
      try {
        const res = await apiCall(`/api/exam/room/${state.mentor.roomId}/archive?mentorId=${state.mentor.mentorId}`);
        if (res.status === 'ok') {
          const blob = new Blob([JSON.stringify(res, null, 2)], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `${res.roomId}_playback_archive.json`;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          URL.revokeObjectURL(url);
        } else {
          showExamAlert(res.error || 'Failed to download playback archive', { title: 'Export Failed', danger: true });
        }
      } catch (e) {
        showExamAlert('Failed to connect to export playback archive', { title: 'Export Failed', danger: true });
      }
    },

    importSession(fileInput) {
      const file = fileInput.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async (e) => {
        try {
          const archive = JSON.parse(e.target.result);
          if (!archive.roomId || !archive.meta || !archive.questions) {
            showExamAlert('Invalid session archive file', { title: 'Invalid Archive', danger: true });
            return;
          }

          // Clear any active intervals/state
          clearInterval(state.mentor.participantInterval);
          clearInterval(state.mentor.lbInterval);
          clearInterval(state.mentor.timerInterval);

          // Set playback state
          state.mentor.isPlayback = true;
          state.mentor.roomId = archive.roomId;
          state.mentor.mentorId = archive.meta.mentorId;
          state.mentor.title = archive.meta.title || 'Playback';
          state.mentor.status = 'ended'; // Treat playback as ended/read-only
          state.mentor.timed = archive.meta.timed === '1' || archive.meta.timed === true;
          state.mentor.duration = parseInt(archive.meta.duration) || 60;
          
          // Load questions, participants, datasets, leaderboard, and submissions
          state.mentor.questions = archive.questions || [];
          
          // Convert participants raw Hash to list for UI
          const participants = [];
          const pRaw = archive.participants || {};
          for (const [sid, pVal] of Object.entries(pRaw)) {
            try {
              const p = typeof pVal === 'string' ? JSON.parse(pVal) : pVal;
              p.studentId = sid;
              participants.push(p);
            } catch(err) {
              participants.push({ studentId: sid, name: 'Unknown' });
            }
          }
          state.mentor.participants = participants;
          
          // Store datasets
          state.mentor.datasets = archive.datasets || {};
          
          // Store offline submissions and parse nested JSON strings if they are strings
          const offlineSubmissions = {};
          const archiveSubs = archive.submissions || {};
          for (const [sid, subsRaw] of Object.entries(archiveSubs)) {
            const parsedSubs = {};
            for (const [qid, subVal] of Object.entries(subsRaw || {})) {
              try {
                parsedSubs[qid] = typeof subVal === 'string' ? JSON.parse(subVal) : subVal;
              } catch(e) {
                parsedSubs[qid] = subVal;
              }
            }
            offlineSubmissions[sid] = parsedSubs;
          }
          state.mentor.offlineSubmissions = offlineSubmissions;

          // Rebuild the leaderboard from the archive in one pass (Map lookups,
          // not a scan per student) with the same ordering and competition
          // ranks as the live server leaderboard.
          const leaderboardRaw = archive.leaderboard || {};
          const participantsById = new Map(participants.map(p => [p.studentId, p]));
          const studentIds = new Set([...Object.keys(leaderboardRaw), ...participantsById.keys()]);
          const parseSub = value => {
            try { return typeof value === 'string' ? JSON.parse(value) : (value || {}); } catch (e) { return {}; }
          };
          const leaderboardData = [];
          studentIds.forEach(sid => {
            const info = participantsById.get(sid) || { name: 'Unknown', rollNo: '-', branch: '-' };
            const subs = Object.values(offlineSubmissions[sid] || {}).map(parseSub);
            leaderboardData.push({
              studentId: sid,
              name: info.name || 'Unknown',
              rollNo: info.rollNo || '-',
              branch: info.branch || '-',
              totalScore: parseInt(leaderboardRaw[sid], 10) || 0,
              answered: subs.length,
              correct: subs.filter(sub => Number(sub.score) > 0).length,
              lastSubmission: subs.reduce((last, sub) => Math.max(last, Number(sub.submittedAt) || 0), 0),
              fullscreenExits: Number(info.fullscreenExits || 0),
              copyPasteAttempts: Number(info.copyPasteAttempts || 0),
              lastFlaggedAt: Number(info.lastFlaggedAt || 0)
            });
          });

          // Higher score first; equal scores: earlier final submission first.
          const reachedAt = row => row.lastSubmission > 0 ? row.lastSubmission : Infinity;
          leaderboardData.sort((a, b) => b.totalScore - a.totalScore
            || reachedAt(a) - reachedAt(b)
            || String(a.studentId).localeCompare(String(b.studentId)));
          let previousScore = null;
          let currentRank = 0;
          leaderboardData.forEach((row, index) => {
            if (row.totalScore !== previousScore) { currentRank = index + 1; previousScore = row.totalScore; }
            row.rank = currentRank;
          });
          state.mentor.leaderboardData = leaderboardData;

          // Compute maxScore
          state.mentor.maxScore = (archive.questions || []).reduce((acc, q) => acc + (parseInt(q.marks) || 0), 0);

          // Render initial playback UI
          mentor.initDashboard();

          // Override UI elements for playback mode
          el('mentor-dash-title').innerHTML = `<span style="color:var(--yellow);margin-right:8px;font-weight:700">[OFFLINE PLAYBACK]</span> ${archive.meta.title} — ${archive.roomId}`;
          
          // Hide room controls
          el('btn-start-exam').style.display = 'none';
          el('btn-end-exam').style.display = 'none';
          el('mentor-timer-row').style.display = 'none';
          
          // Disable/hide editing functions
          const addQBtn = el('btn-add-query') || document.querySelector('.exam-qlist-hdr button');
          if (addQBtn) addQBtn.style.display = 'none';
          const saveQuestionsBtn = el('btn-save-questions');
          if (saveQuestionsBtn) saveQuestionsBtn.style.display = 'none';

          // Render questions list and first question if available
          mentor._renderQList();
          mentor._updateQCounts();

          // Hide participants panel and show export panel
          el('mentor-participants-panel').style.display = 'none';
          el('mentor-export-panel').style.display = 'flex';
          const rightSidebar = document.querySelector('.exam-dash-right');
          if (rightSidebar) rightSidebar.style.display = 'flex';

          // Force leaderboard render
          mentor.fetchLeaderboard();

        } catch (err) {
          showExamAlert('Failed to parse session archive JSON: ' + err.message, { title: 'Parse Error', danger: true });
        }
      };
      reader.readAsText(file);
      // Reset input
      fileInput.value = '';
    },

    async removeStudent(studentId, studentName) {
      if (!studentName) {
        const found = mentor._leaderboardRow(studentId);
        studentName = found ? found.name : 'this student';
      }
      if (!(await showExamConfirm(`Are you sure you want to remove ${studentName} from the test?\n\nThey will be blocked and notified immediately.`, { title: 'Remove Student', danger: true, confirmText: 'Remove', cancelText: 'Cancel' }))) return;

      const keepInLeaderboard = await showExamConfirm(`Do you want to KEEP ${studentName}'s score on the leaderboard after removing them?`, { title: 'Leaderboard Score', confirmText: 'Keep Score', cancelText: 'Remove Score' });
      const keepVal = keepInLeaderboard ? '1' : '0';

      const roomId = state.mentor.roomId;
      const mentorId = state.mentor.mentorId;
      const res = await apiCall(`/api/exam/room/${roomId}/student/${studentId}?mentorId=${mentorId}&keepInLeaderboard=${keepVal}`, 'DELETE');
      if (res.status === 'ok') {
        mentor._fetchParticipants();
        mentor.fetchLeaderboard();
      } else {
        showExamAlert(res.error || 'Failed to remove student', { title: 'Remove Failed', danger: true });
      }
    },

    // ── Removed Students ─────────────────────────────────────────────────────

    async viewRemoved() {
      const res = await apiCall(`/api/exam/room/${state.mentor.roomId}/kicked?mentorId=${state.mentor.mentorId}`);
      if (res.status === 'ok') {
        const kicked = res.kicked || [];
        const tbody = el('mentor-removed-tbody');
        if (kicked.length === 0) {
          tbody.innerHTML = '<tr><td colspan="4" style="text-align:center;padding:20px;color:var(--text3)">// No removed students</td></tr>';
        } else {
          tbody.innerHTML = kicked.map(student => `
            <tr>
              <td class="exam-lb-name">${esc(student.name)}</td>
              <td style="font-family:'JetBrains Mono',monospace">${esc(student.rollNo)}</td>
              <td style="color:#ff6b6b;font-size:12px">${esc(student.kickReason || 'Removed by Mentor')}</td>
              <td><div style="display:flex;justify-content:center;gap:6px">
                ${student.strictViolations ? `<button class="exam-btn exam-btn-secondary" style="padding:4px 8px;font-size:11px;height:auto"
                  onclick="ExamPortal.mentor.showFlaggedDetails('${esc(student.name)}', ${Number(student.fullscreenExits) || 0}, ${Number(student.copyPasteAttempts) || 0}, ${Number(student.lastFlaggedAt) || 0}, '${student.studentId}', '${strictText(student.strictViolations)}')">
                  Screenshots
                </button>` : ''}
                <button class="exam-btn exam-btn-green" style="padding:4px 8px;font-size:11px;height:auto"
                  onclick="ExamPortal.mentor.reallowStudent('${student.studentId}', '${esc(student.name)}')">
                  Re-allow
                </button></div>
              </td>
            </tr>
          `).join('');
        }
        showPanel('exam-mentor-removed-panel');
      }
    },

    closeRemovedView() {
      showPanel('exam-mentor-dash-panel');
    },

    async reallowStudent(studentId, studentName) {
      if (!(await showExamConfirm(`Are you sure you want to re-allow ${studentName} to join the test?`, { title: 'Re-allow Student', confirmText: 'Re-allow', cancelText: 'Cancel' }))) return;
      const res = await apiCall(`/api/exam/room/${state.mentor.roomId}/student/${studentId}/reallow`, 'POST', {
        mentorId: state.mentor.mentorId
      });
      if (res.status === 'ok') {
        mentor.viewRemoved();
        mentor.fetchLeaderboard();
      } else {
        showExamAlert(res.error || 'Failed to re-allow student', { title: 'Action Failed', danger: true });
      }
    },

    // ── Submission Viewing ───────────────────────────────────────────────────

    _leaderboardRow(studentId) {
      const id = String(studentId);
      return (state.mentor.lbRowsById || {})[id]
        || (state.mentor.leaderboardData || []).find(x => String(x.studentId) === id)
        || null;
    },

    async viewSubmission(studentId) {
      // Never fail silently: even without a cached row, fetch the submissions.
      const student = mentor._leaderboardRow(studentId) || { studentId, name: 'Student', rollNo: '' };

      let submissions = {};
      if (state.mentor.isPlayback) {
        submissions = state.mentor.offlineSubmissions[studentId] || {};
      } else {
        const roomId = state.mentor.roomId;
        const mentorId = state.mentor.mentorId;
        const res = await apiCall(`/api/exam/room/${roomId}/student/${studentId}/submissions?mentorId=${mentorId}`);
        if (res.status !== 'ok') {
          showExamAlert(res.error || 'Failed to load submissions', { title: 'Load Failed', danger: true });
          return;
        }
        submissions = res.submissions || {};
      }

      state.mentor.viewingStudent = student;
      state.mentor.viewingSubmissions = submissions;
      
      el('mentor-sub-title').textContent = `Viewing Submission: ${student.name}${student.rollNo ? ` (${student.rollNo})` : ''}`;
      
      // Initialize read-only editor if not exists
      if (!state.mentor.submissionEditor) {
        const ta = el('mentor-sub-editor');
        if (ta && typeof CodeMirror !== 'undefined') {
          state.mentor.submissionEditor = CodeMirror.fromTextArea(ta, {
            mode: 'javascript',
            theme: 'default',
            lineNumbers: true,
            readOnly: 'nocursor',
            matchBrackets: true
          });
          state.mentor.submissionEditor.setSize('100%', '100%');
          attachCodexaKeywordHints(state.mentor.submissionEditor);
        }
      }

      mentor._renderSubQNav();
      showPanel('exam-mentor-submission-panel');
      window.CodeLeafRouter?.navigate?.(`/${encodeURIComponent(studentId)}/submission`);

      if (state.mentor.questions && state.mentor.questions.length > 0) {
        mentor.selectSubmissionQuestion(0);
      }
    },

    closeSubmissionView() {
      state.mentor.viewingStudent = null;
      state.mentor.viewingSubmissions = null;
      if (el('mentor-sub-question-display')) el('mentor-sub-question-display').style.display = 'none';
      if (el('mentor-sub-no-q')) el('mentor-sub-no-q').style.display = 'flex';
      if (el('mentor-sub-query-area')) el('mentor-sub-query-area').style.display = 'none';
      if (el('mentor-sub-mcq-area')) el('mentor-sub-mcq-area').style.display = 'none';
      if (el('resizer-mentor-sub-console')) el('resizer-mentor-sub-console').style.display = 'none';
      showPanel('exam-mentor-dash-panel');
    },

    _renderSubQNav() {
      const qs = state.mentor.questions || [];
      const body = el('mentor-sub-qnav-body');
      if (!body) return;
      if (qs.length === 0) {
        body.innerHTML = '<div class="exam-participants-empty">// No questions found</div>';
        return;
      }

      body.innerHTML = qs.map((q, i) => {
        const sub = state.mentor.viewingSubmissions[q.id];
        const statusClass = sub ? 'exam-q-status-submitted' : 'exam-q-status-unattempted';
        const scoreText = sub ? `${sub.score}/${q.marks}` : `0/${q.marks}`;
        
        let typeLabel = 'QUERY';
        let typeClass = 'exam-q-type-query';
        if (q.type === 'sql') {
          typeLabel = 'SQL';
          typeClass = 'exam-q-type-sql';
        } else if (q.type === 'mcq') {
          typeLabel = 'MCQ';
          typeClass = 'exam-q-type-mcq';
        } else if (q.type === 'coding') {
          typeLabel = 'CODING';
          typeClass = 'exam-q-type-coding';
        }

        return `
          <div class="exam-qnav-card ${state.mentor.currentSubQIdx === i ? 'active' : ''}"
               onclick="ExamPortal.mentor.selectSubmissionQuestion(${i})">
            <div class="exam-q-card-top">
              <span class="exam-q-num">Q${i + 1}</span>
              <span class="exam-q-type-chip ${typeClass}">${typeLabel}</span>
              <span class="exam-q-marks-badge" style="color:var(--text);font-weight:600">${scoreText}</span>
              <div class="exam-q-status-dot ${statusClass}" style="margin-left:auto"></div>
            </div>
            <div class="exam-q-preview">${q.text ? q.text.substring(0, 50) + '...' : ''}</div>
          </div>
        `;
      }).join('');
    },

    selectSubmissionQuestion(idx) {
      const qs = state.mentor.questions || [];
      if (!qs || !qs[idx]) return;

      state.mentor.currentSubQIdx = idx;
      const q = qs[idx];
      const sub = state.mentor.viewingSubmissions[q.id];

      // Re-render nav to highlight active
      mentor._renderSubQNav();

      let typeLabel = 'QUERY';
      let typeClass = 'exam-q-type-query';
      if (q.type === 'sql') {
        typeLabel = 'SQL';
        typeClass = 'exam-q-type-sql';
      } else if (q.type === 'mcq') {
        typeLabel = 'MCQ';
        typeClass = 'exam-q-type-mcq';
      } else if (q.type === 'coding') {
        typeLabel = 'CODING';
        typeClass = 'exam-q-type-coding';
      }

      el('mentor-sub-q-number').textContent = `Q${idx + 1}`;
      el('mentor-sub-q-type-chip').textContent = typeLabel;
      el('mentor-sub-q-type-chip').className = `exam-q-type-chip ${typeClass}`;
      el('mentor-sub-q-marks').textContent = sub ? `Score: ${sub.score} / ${q.marks}` : `Score: 0 / ${q.marks}`;
      const descHtml = renderQuestionHtml(q, state.mentor.roomId);
      el('mentor-sub-q-text').innerHTML = descHtml;
      
      el('mentor-sub-question-display').style.display = 'block';
      el('mentor-sub-no-q').style.display = 'none';
      if (el('resizer-mentor-sub-console')) el('resizer-mentor-sub-console').style.display = 'block';

      if (isDataQuestion(q) || q.type === 'coding') {
        el('mentor-sub-query-area').style.display = 'flex';
        el('mentor-sub-mcq-area').style.display = 'none';
        
        if (state.mentor.submissionEditor) {
          let codeVal = '';
          if (sub) {
             codeVal = q.type === 'coding' ? (sub.code || '// Empty submission') : (sub.query || (q.type === 'sql' ? '-- Empty submission' : '// Empty submission'));
          } else {
            codeVal = '// No submission provided';
          }
           let cmMode = q.type === 'sql' ? 'text/x-sql' : 'javascript';
          if (q.type === 'coding') {
            if (q.language === 'python') cmMode = 'python';
            else if (q.language === 'cpp' || q.language === 'c') cmMode = 'text/x-c++src';
            else if (q.language === 'java') cmMode = 'text/x-java';
            else if (q.language === 'javascript') cmMode = 'javascript';
          }
          state.mentor.submissionEditor.setOption('mode', cmMode);
          state.mentor.submissionEditor.setValue(codeVal);
          // Refresh needed when element becomes visible
          setTimeout(() => state.mentor.submissionEditor.refresh(), 50);
        }
      } else {
        el('mentor-sub-query-area').style.display = 'none';
        el('mentor-sub-mcq-area').style.display = 'flex';
        
        const labels = ['A', 'B', 'C', 'D', 'E', 'F'];
        const isMulti = q.isMultiSelect === true;
        const optionsHtml = (q.options || []).map((opt, i) => {
          let isCorrect = false;
          let isSelected = false;

          if (isMulti) {
            const correctArr = (q.correctOptions || []).map(x => String(x));
            isCorrect = correctArr.includes(String(i));
            
            const selectedArr = (sub && sub.selectedOptions || []).map(x => String(x));
            isSelected = selectedArr.includes(String(i));
          } else {
            isCorrect = String(i) === String(q.correctOption);
            isSelected = sub && String(sub.selectedOption) === String(i);
          }
          
          let cardStyle = 'background:var(--bg3);border:1px solid var(--border);opacity:0.8;';
          let indicatorHtml = '';
          let ringColor = 'var(--text3)';

          if (isSelected && isCorrect) {
            // Selected & Correct: Vibrant Green
            cardStyle = 'background:rgba(35,209,139,0.06);border:1px solid var(--green3);box-shadow:0 0 10px rgba(35,209,139,0.15);';
            ringColor = 'var(--green3)';
            indicatorHtml = `
              <span style="margin-left:auto;font-size:10px;font-weight:700;color:var(--green3);background:rgba(35,209,139,0.15);padding:3px 8px;border-radius:4px;text-transform:uppercase;letter-spacing:0.5px">
                ✓ Correct Selection
              </span>
            `;
          } else if (isSelected && !isCorrect) {
            // Selected & Wrong: Vibrant Red
            cardStyle = 'background:rgba(255,77,77,0.06);border:1px solid var(--red);box-shadow:0 0 10px rgba(255,77,77,0.1);';
            ringColor = 'var(--red)';
            indicatorHtml = `
              <span style="margin-left:auto;font-size:10px;font-weight:700;color:var(--red);background:rgba(255,77,77,0.15);padding:3px 8px;border-radius:4px;text-transform:uppercase;letter-spacing:0.5px">
                ✗ Wrong Selection
              </span>
            `;
          } else if (isCorrect) {
            // Correct answer but not selected: Dotted/Dashed Green
            cardStyle = 'background:rgba(78,201,176,0.03);border:1px dashed var(--green2);';
            ringColor = 'var(--green2)';
            indicatorHtml = `
              <span style="margin-left:auto;font-size:10px;font-weight:600;color:var(--green2);background:rgba(78,201,176,0.1);padding:3px 8px;border-radius:4px;text-transform:uppercase;letter-spacing:0.5px">
                Correct Answer
              </span>
            `;
          } else {
            // Neutral Option
            cardStyle = 'background:var(--bg3);border:1px solid var(--border);';
          }

          return `
            <div class="exam-mcq-opt" style="display:flex;align-items:center;padding:12px 16px;margin-bottom:8px;border-radius:6px;transition:all 0.2s;${cardStyle}">
              <div class="exam-mcq-ring" style="width:14px;height:14px;border:2px solid ${ringColor};border-radius:50%;margin-right:12px;display:flex;align-items:center;justify-content:center;flex-shrink:0">
                ${isSelected ? `<div style="width:6px;height:6px;background:${ringColor};border-radius:50%"></div>` : ''}
              </div>
              <span style="font-family:'JetBrains Mono',monospace;font-size:12px;font-weight:600;color:${ringColor};margin-right:8px">[${labels[i] || i}]</span>
              <div class="exam-mcq-text" style="font-size:13px;color:var(--text);font-family:'Segoe UI',system-ui,sans-serif">${esc(opt)}</div>
              ${indicatorHtml}
            </div>
          `;
        }).join('');
        el('mentor-sub-mcq-options').innerHTML = optionsHtml;
      }
    }
  }; // end mentor namespace

  // ── STUDENT NAMESPACE ──────────────────────────────────────────────────────
  const studentNS = {

    formatRoomId(input) {
      if (window.CodeLeafRoomIds) CodeLeafRoomIds.formatInput(input);
    },

    async reportFlaggedViolation(violationType) {
      if (!state.student.roomId || !state.student.studentId) return;
      try {
        try {
          await studentNS.autoSaveAllResponses();
        } catch (saveError) {
          console.error('Could not save exam responses before reporting a violation:', saveError);
        }
        const res = await apiCall(`/api/exam/room/${state.student.roomId}/student/${state.student.studentId}/violation`, 'POST', {
          violationType: violationType
        });
        if (res && res.status === 'ok' && violationType === 'copy_paste_attempt') {
          state.student.copyPasteAttempts = Number(res.copyPasteAttempts || 0);
          if (res.blocked) {
            clearInterval(state.student.pollInterval);
            clearInterval(state.student.timerInterval);
            studentNS.handleKicked(res.blockedReason || `Copy/paste attempt limit reached (${res.copyPasteLimit || state.student.maxCopyPasteAttempts || 3}).`);
          }
        }
        return res;
      } catch (err) {
        console.error("Failed to report proctoring violation:", err);
        return null;
      }
    },

    async joinRoom() {
      if (window.Auth && !Auth.user) {
        Auth.require(() => ExamPortal.student.joinRoom());
        return;
      }
      const name = el('student-name').value.trim();
      const rollNo = el('student-roll').value.trim().toUpperCase();
      const branch = el('student-branch').value;
      const section = (el('student-section') ? el('student-section').value.trim().toUpperCase() : 'A') || 'A';
      const roomId = normRoomId(el('student-room-id').value);

      const checks = {
        'student-name': !name || name.length < 3 ? 'Enter your full name (at least 3 characters)'
          : !/^[a-zA-Z\s\.\-']+$/.test(name) ? 'Use only letters, spaces, dots, hyphens and apostrophes' : '',
        'student-roll': !rollNo || rollNo.length < 3 ? 'Enter your roll number (at least 3 characters)'
          : !/^[A-Z0-9\-]+$/.test(rollNo) ? 'Use only letters, digits and hyphens' : '',
        'student-branch': branch ? '' : 'Select your branch',
        'student-section': /^[A-Z0-9\-]+$/.test(section) ? '' : 'Use only letters, digits and hyphens',
        'student-room-id': !roomId || !CodeLeafRoomIds.isValid(roomId) ? 'Enter the 11-digit room ID' : '',
      };
      const wrong = Object.keys(checks).filter(id => !setFieldError(id, checks[id]));
      if (wrong.length) el(wrong[0]).focus();
      const valid = !wrong.length;
      showFormError(el('student-join-err'), '');

      if (!valid) return;

      setFormBusy('btn-join-room', 'Joining…');

      // The mentor typing their own room ID gets the mentor console back.
      if (await resumeMentorSession(roomId)) {
        setFormBusy('btn-join-room', '');
        return;
      }

      const res = await apiCall(`/api/exam/room/${roomId}/join`, 'POST', {
        name, rollNo, branch, section
      });

      setFormBusy('btn-join-room', '');

      if (res.status === 'ok') {
        state.student.roomId = roomId;
        state.student.studentId = res.studentId;
        state.student.name = name;
        state.student.rollNo = rollNo;
        state.student.branch = branch;
        state.student.section = section;

        // Persist
        localStorage.setItem('exam_student_id', res.studentId);
        localStorage.setItem('exam_student_room', roomId);
        saveExamSession('student', {
          roomId, studentId: res.studentId, name, rollNo, branch, section, roomTitle: res.roomTitle || roomId
        });

        if (res.roomStatus === 'live') {
          // Exam already started — go directly to exam
          await studentNS.initExam(roomId);
        } else {
          // Go to waiting room
          studentNS.initWaitingRoom(roomId, res.roomTitle);
        }
      } else {
        if (res.error === 'already_submitted') {
          showPanel('exam-thankyou-panel');
          return;
        }
        showFormError(el('student-join-err'), formProblem(res, 'Could not join this room'));
      }
    },

    initWaitingRoom(roomId, roomTitle) {
      state.student.roomTitle = roomTitle || roomId;
      if (el('wait-room-id-display')) el('wait-room-id-display').textContent = fmtRoomId(roomId);
      if (el('wait-room-name')) el('wait-room-name').textContent = roomTitle || roomId;
      if (el('wait-room-title')) el('wait-room-title').textContent = roomTitle || roomId;

      showPanel('exam-student-wait-panel');
      studentNS._startWaitPoll(roomId);
    },

    _startWaitPoll(roomId) {
      clearInterval(state.student.pollInterval);
      const tick = async () => {
        const res = await apiCall(`/api/exam/room/${roomId}?studentId=${encodeURIComponent(state.student.studentId || '')}`); rememberParticipantCount(res);
        if (roomIsGone(res)) { studentNS._roomGone(); return; }
        setText(el('wait-connection'), res.status === 'ok' ? 'Connected' : 'Reconnecting…');
        if (res.status === 'ok') {
          if (isStudentKicked(res.kicked, state.student.studentId)) {
            const reason = res.kicked[state.student.studentId];
            clearInterval(state.student.pollInterval);
            studentNS._clearWaitSchedule();
            await studentNS.autoSaveAllResponses();
            studentNS.handleKicked(reason, res.kickedBy);
            return;
          }
          // Students never see who else is in the room (the server sends that list to mentors only).
          if (res.meta && res.meta.status === 'ended') {
            clearInterval(state.student.pollInterval);
            studentNS._clearWaitSchedule();
            showPanel('exam-thankyou-panel');
            return;
          }
          if (res.meta && res.meta.status === 'live') {
            clearInterval(state.student.pollInterval);
            studentNS._clearWaitSchedule();
            await studentNS.initExam(roomId);
            return;
          }
          studentNS._renderWaitInfo(res.meta || {});
          studentNS._updateWaitSchedule(roomId, res.meta || {});
        }
      };
      state.student.waitTick = tick;
      let asked = Date.now();
      state.student.pollInterval = setInterval(() => {
        if (startIsFar() && Date.now() - asked < EARLY_POLL_MS) return;
        asked = Date.now();
        tick();
      }, studentPollDelay());
      tick();
    },

    // The mentor discarded the exam while this student was waiting or writing.
    _roomGone() {
      clearInterval(state.student.pollInterval);
      clearInterval(state.student.timerInterval);
      clearInterval(state.student.fullscreenWatchInterval);
      studentNS._clearWaitSchedule();
      state.student.roomId = null;
      clearExamSession('student');
      try {
        localStorage.removeItem('exam_student_id');
        localStorage.removeItem('exam_student_room');
      } catch (e) { /* storage unavailable */ }
      showExamToast('The mentor cancelled this exam.');
      resetStudentState();
      showRoleSelection();
    },

    // "Before you begin" rules (only those the mentor turned on) and a quick
    // browser check, so students know what to expect before the timer starts.
    _renderWaitInfo(meta) {
      const on = value => value === '1' || value === 1 || value === true;
      const rules = [];
      if (on(meta.timed)) rules.push(`You have <b>${escapeExamHtml(String(parseInt(meta.duration, 10) || 60))} minutes</b>, counted from the start time.`);
      if (on(meta.fullscreenMode)) rules.push(`Fullscreen is required. Leaving it is recorded (max <b>${escapeExamHtml(String(parseInt(meta.maxFullscreenExits, 10) || 5))}</b> exits).`);
      if (on(meta.blockCopyPaste)) rules.push(`Copy &amp; paste are blocked. Each attempt is recorded (max <b>${escapeExamHtml(String(parseInt(meta.maxCopyPasteAttempts, 10) || 3))}</b>).`);
      const strict = on(meta.strictProctoring);
      if (strict) {
        rules.push('<b>Strict proctoring is on.</b> You share your <b>entire screen</b> during the exam. Close every other program and turn notifications off first.');
        rules.push('Switching tabs or windows, taking a screenshot, opening anything over the exam or stopping the share <b>ends your exam at once</b>, and a picture of your screen is sent to the mentor.');
      }
      rules.push('Your answers are saved as you work; a reload continues where you left off.');
      rules.push('Use Run to check sample cases, and Submit to have your answer graded.');
      const list = el('wait-rules');
      if (list) list.innerHTML = rules.map(rule => `<li>${rule}</li>`).join('');
      const user = (window.Auth && Auth.user) || {};
      setText(el('wait-candidate'), state.student.name || user.name || '—');
      setText(el('wait-roll'), state.student.rollNo || '—');
      setText(el('wait-email'), user.email || '—');
      setText(el('wait-duration'), on(meta.timed) ? `${parseInt(meta.duration, 10) || 60} minutes` : 'No time limit');
      const checks = el('wait-checks');
      if (checks) {
        const items = [
          ['Browser', !!(window.fetch && window.Promise), 'Supported'],
          ['Connection', navigator.onLine !== false, navigator.onLine === false ? 'Offline' : 'Online'],
          ['Fullscreen', !!(document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen), 'Available'],
          ['Screen', window.innerWidth >= 1024, window.innerWidth >= 1024 ? 'Large enough' : 'Use a larger screen'],
        ];
        if (strict) {
          const problem = ExamGuard.unsupported();
          items.push(['Screen sharing', !problem, !problem ? 'Available' : window.screen.isExtended ? 'Disconnect the second display' : 'Use Chrome or Edge on a computer']);
        }
        checks.innerHTML = items.map(([name, ok, text]) =>
          `<li class="${ok ? 'is-ok' : 'is-warn'}"><span>${name}</span><b>${escapeExamHtml(text)}</b></li>`).join('');
      }
    },

    _clearWaitSchedule() {
      clearInterval(state.student.waitCountdown);
      clearTimeout(state.student.waitStartTimer);
      clearTimeout(state.student.waitWarmTimer);
      clearTimeout(state.student.waitRetryTimer);
      state.student.waitCountdown = null;
      state.student.scheduleWatchAt = null;
      state.student.waitScheduleKey = null;
      state.student.waitStartingSince = null;
      const box = el('wait-schedule');
      if (box) box.hidden = true;
      const status = el('wait-status-text');
      setText(status, 'Waiting for the mentor to start the exam');
    },

    // Waiting-room state, derived from the server on every poll:
    //   no schedule, or schedule not yet confirmed -> "not started yet" (no timer)
    //   confirmed schedule in the future            -> countdown to the start
    //   confirmed schedule just reached             -> "Starting…" for a short, bounded time
    // The countdown only appears once the mentor has confirmed the exam, so a
    // mentor who leaves the paper editor never leaves students on a clock.
    _updateWaitSchedule(roomId, meta) {
      const at = Number(meta.scheduledStartAt || 0);
      const ready = String(meta.scheduleReady) === '1' || meta.scheduleReady === true;
      const box = el('wait-schedule');
      const status = el('wait-status-text');
      const key = (at && ready) ? String(at) : '';

      if (!key) {
        // Not started: hide any previous countdown and stop its timers.
        if (state.student.waitScheduleKey) studentNS._clearWaitSchedule();
        if (box) box.hidden = true;
        setText(status, at ? 'The mentor is still preparing the exam' : 'Waiting for the mentor to start the exam');
        return;
      }

      const render = () => {
        const remaining = at * 1000 - serverClock.now();
        setText(el('wait-schedule-label'), `Starts ${fmtWhen(at)}`);
        if (remaining > 0) {
          state.student.waitStartingSince = null;
          setText(el('wait-schedule-countdown'), waitCountdownText(remaining));
          setText(status, 'The exam is scheduled');
          if (box) box.hidden = false;
          return;
        }
        // Start time reached. "Starting…" is only shown briefly; if the exam
        // has not opened shortly after, fall back to the plain waiting state.
        if (!state.student.waitStartingSince) state.student.waitStartingSince = Date.now();
        if (Date.now() - state.student.waitStartingSince < 90000) {
          setText(el('wait-schedule-countdown'), '00:00:00');
          setText(status, 'The exam is starting…');
          if (box) box.hidden = false;
        } else {
          if (box) box.hidden = true;
          setText(status, 'Waiting for the mentor to start the exam');
        }
      };

      if (state.student.waitScheduleKey === key) { render(); return; }
      studentNS._clearWaitSchedule();
      state.student.waitScheduleKey = key;
      state.student.scheduleWatchAt = at;
      state.student.waitCountdown = setInterval(render, COUNTDOWN_MS);
      render();
      const msUntil = at * 1000 - serverClock.now();
      const MAX_TIMEOUT = 2147000000;
      if (msUntil < MAX_TIMEOUT) {
        // Poll just after the start, with jitter so a class does not arrive at once.
        state.student.waitStartTimer = setTimeout(() => {
          if (state.student.waitTick) state.student.waitTick();
        }, Math.max(0, msUntil) + 400 + Math.random() * 2600);
      }
      const warmIn = msUntil - (30000 + Math.random() * 120000);
      if (msUntil > 20000 && warmIn < MAX_TIMEOUT) {
        state.student.waitWarmTimer = setTimeout(() => {
          apiCall(`/api/exam/room/${roomId}/warmup`, 'POST', { studentId: state.student.studentId || '' });
        }, Math.max(0, warmIn));
      }
    },

    async initExam(roomId) {
      if (state.student.roomId === roomId) await studentNS.autoSaveAllResponses();   // opened again: the server's copy replaces this one
      const res = await apiCall(`/api/exam/room/${roomId}?studentId=${encodeURIComponent(state.student.studentId || '')}`); rememberParticipantCount(res);
      if (roomIsGone(res)) { studentNS._roomGone(); return; }
      if (res.status !== 'ok') {
        // Transient failure: go back to waiting, which keeps polling.
        clearTimeout(state.student.waitRetryTimer);
        state.student.waitRetryTimer = setTimeout(() => studentNS.initWaitingRoom(roomId, state.student.roomTitle || roomId), 3000);
        return;
      }
      if (isStudentKicked(res.kicked, state.student.studentId)) {
        const reason = res.kicked[state.student.studentId];
        await studentNS.autoSaveAllResponses();
        studentNS.handleKicked(reason, res.kickedBy);
        return;
      }
      if (res.meta && res.meta.status === 'ended') { showPanel('exam-thankyou-panel'); return; }
      if (!res.meta || res.meta.status !== 'live' || !(res.questions || []).length) {
        // Not started (or the paper is not delivered yet): keep waiting.
        clearTimeout(state.student.waitRetryTimer);
        state.student.waitRetryTimer = setTimeout(() => studentNS.initWaitingRoom(roomId, (res.meta && res.meta.title) || roomId), 3000);
        return;
      }

      state.student.roomId = roomId;
      state.student.questions = res.questions || [];
      state.student.datasets = res.datasets || [];
      state.student.roomStatus = (res.meta && res.meta.status) ? res.meta.status : 'live';
      state.student.paperVersion = (res.meta && res.meta.paperVersion) || '';

      // Setup proctoring settings
      state.student.fullscreenMode = (res.meta && (res.meta.fullscreenMode === '1' || res.meta.fullscreenMode === true));
      state.student.blockCopyPaste = (res.meta && (res.meta.blockCopyPaste === '1' || res.meta.blockCopyPaste === true));
      state.student.maxFullscreenExits = (res.meta && parseInt(res.meta.maxFullscreenExits)) || 5;
      state.student.maxCopyPasteAttempts = (res.meta && parseInt(res.meta.maxCopyPasteAttempts)) || 3;
      state.student.copyPasteAttempts = 0;
      state.student.fullscreenExitCount = 0;
      state.student.strict = !!(res.meta && (res.meta.strictProctoring === '1' || res.meta.strictProctoring === true));
      state.student.fullscreenActive = !state.student.strict && !!(document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement || document.msFullscreenElement);
      state.student.fullscreenWarningOpen = false;

      // Initialize question status
      state.student.status = {};
      state.student.questions.forEach(q => {
        state.student.status[q.id] = 'unattempted';
      });

      // Fetch existing submissions for the student to restore their state
      try {
        const subsRes = await apiCall(`/api/exam/room/${roomId}/student/${state.student.studentId}/submissions?isStudent=1`);
        if (subsRes.status === 'ok' && subsRes.submissions) {
          state.student.questions.forEach(q => {
            const sub = subsRes.submissions[q.id];
            if (sub) {
              const isAutoSave = sub.isAutoSave === true || sub.isAutoSave === 'true' || sub.isAutoSave === 1;
              state.student.status[q.id] = isAutoSave ? 'draft' : 'submitted';
              if (isDataQuestion(q)) {
                q._studentDraft = sub.query !== undefined ? sub.query : (q.type === 'sql' ? 'SELECT * FROM users LIMIT 10;' : `// Question\ndb.`);
              } else if (q.type === 'mcq') {
                if (q.isMultiSelect) {
                  q._studentSelectedOptions = (sub.selectedOptions || []).map(x => parseInt(x));
                } else {
                  q._studentSelectedOption = sub.selectedOption !== undefined && sub.selectedOption !== null ? parseInt(sub.selectedOption) : null;
                }
              } else if (q.type === 'coding') {
                q._studentDrafts = q._studentDrafts || {};
                q._studentDraft = sub.code || '';
                if (sub.language) {
                  q.language = sub.language;
                  q._studentDrafts[sub.language] = sub.code || '';
                }
              }
              state.student.saves[q.id] = { stored: answerKey(studentNS._draftBody(q)), loaded: true };
            }
          });
        }
      } catch (err) {
        console.error("Failed to restore previous submissions:", err);
      }

      // Update header
      if (el('student-exam-room-title')) el('student-exam-room-title').textContent = (res.meta && res.meta.title) ? res.meta.title : roomId;

      // Timer
      if (res.meta && res.meta.timed === '1' && res.meta.startedAt) {
        studentNS._startExamTimer(parseInt(res.meta.startedAt), parseInt(res.meta.duration));
      }

      // Render question nav
      studentNS._renderQNav();

      studentNS._showWatermark();
      showPanel('exam-student-exam-panel');
      window.CodeLeafRouter?.navigate?.('/exampaper');

      const unreported = state.student.strict && loadStrictStop(roomId, state.student.studentId);
      if (unreported) studentNS.stopForViolation(unreported, Promise.resolve([]));   // the page was closed before it was reported
      if (state.student.fullscreenMode) {
        syncFullscreenEnforcement(true);
        clearInterval(state.student.fullscreenWatchInterval);
        state.student.fullscreenWatchInterval = setInterval(() => syncFullscreenEnforcement(false), 750);
      }

      // Poll for exam end & kicked status using optimized status check
      clearInterval(state.student.pollInterval);
      state.student.pollInterval = setInterval(async () => {
        const statusRes = await apiCall(`/api/exam/room/${roomId}/status?studentId=${encodeURIComponent(state.student.studentId || '')}`); rememberParticipantCount(statusRes);
        if (roomIsGone(statusRes)) { studentNS._roomGone(); return; }
        if (statusRes.status === 'ok') {
          studentNS._showWatermark();
          if (isStudentKicked(statusRes.kicked, state.student.studentId)) {
            const reason = statusRes.kicked[state.student.studentId];
            clearInterval(state.student.pollInterval);
            clearInterval(state.student.timerInterval);
            await studentNS.autoSaveAllResponses();
            studentNS.handleKicked(reason, statusRes.kickedBy);
            return;
          }
          if (statusRes.roomStatus === 'ended') {
            clearInterval(state.student.pollInterval);
            clearInterval(state.student.timerInterval);
            await studentNS.autoSaveAllResponses();
            studentNS._lockExam();
            return;
          }
          // Handed in already (an administrator can do it for a student): nothing more is accepted.
          if (statusRes.finished) {
            clearInterval(state.student.pollInterval);
            clearInterval(state.student.timerInterval);
            studentNS._lockExam();
            return;
          }
          studentNS._followExtension(statusRes);
          if (statusRes.paperVersion && statusRes.paperVersion !== state.student.paperVersion) {
            await studentNS._syncUpdatedPaper(statusRes.paperVersion);
          }
        }
      }, studentPollDelay(WRITING_POLL_MS));

      // Init student editor and select first question immediately
      studentNS._initStudentEditor();
      if (state.student.questions.length > 0) {
        studentNS.selectQuestion(0);
      }
    },

    async _syncUpdatedPaper() {
      if (state.student.paperSyncInFlight || !state.student.roomId) return;
      state.student.paperSyncInFlight = true;
      try {
        await studentNS.autoSaveAllResponses();

        const res = await apiCall(`/api/exam/room/${state.student.roomId}?studentId=${encodeURIComponent(state.student.studentId || '')}`); rememberParticipantCount(res);
        if (res.status !== 'ok') return;
        const previousQuestions = state.student.questions || [];
        const previousStatus = state.student.status || {};
        const previousQuestion = previousQuestions[state.student.currentQIdx];
        const previousIndex = state.student.currentQIdx || 0;
        const previousById = new Map(previousQuestions.map(question => [question.id, question]));
        const nextQuestions = res.questions || [];
        const nextStatus = {};

        nextQuestions.forEach(question => {
          const previous = previousById.get(question.id);
          if (previous && previous.type === question.type) {
            for (const key of [
              '_studentDraft', '_studentDrafts', '_studentSelectedOption',
              '_studentSelectedOptions', '_studentResult', '_studentVerdict'
            ]) {
              if (previous[key] !== undefined) question[key] = previous[key];
            }
            nextStatus[question.id] = previousStatus[question.id] || 'unattempted';
          } else {
            nextStatus[question.id] = 'unattempted';
          }
        });

        state.student.questions = nextQuestions;
        state.student.datasets = res.datasets || [];
        state.student.status = nextStatus;
        state.student.paperVersion = (res.meta && res.meta.paperVersion) || '';
        const nextIndex = previousQuestion
          ? nextQuestions.findIndex(question => question.id === previousQuestion.id)
          : -1;
        const selectedIndex = nextIndex >= 0
          ? nextIndex
          : Math.min(previousIndex, Math.max(0, nextQuestions.length - 1));

        studentNS._renderQNav();
        state.student.currentQIdx = null;
        if (nextQuestions.length) studentNS.selectQuestion(selectedIndex);
        setStudentSaveState('Paper updated · your saved work was retained', 'saved');
      } catch (error) {
        console.error('Failed to synchronize updated exam paper:', error);
        setStudentSaveState('Paper update could not be loaded; retrying', 'error');
      } finally {
        state.student.paperSyncInFlight = false;
      }
    },

    _startExamTimer(startedAt, durationMin) {
      const timerEl = el('student-exam-timer');
      if (!timerEl) return;
      startedAt = parseInt(startedAt);
      durationMin = parseInt(durationMin);
      if (isNaN(startedAt) || isNaN(durationMin) || durationMin <= 0) return;
      state.student.timerMinutes = durationMin;

      timerEl.style.display = 'flex';
      timerEl.style.fontFamily = "'JetBrains Mono',monospace";
      timerEl.style.fontSize = '12px';

      clearInterval(state.student.timerInterval);
      const paint = () => {
        const remaining = (durationMin * 60) - Math.floor(serverClock.now() / 1000 - startedAt);
        setText(timerEl, formatTime(Math.max(0, remaining)));
        timerEl.style.color = remaining <= 60 ? 'var(--red)' : remaining <= 300 ? 'var(--yellow)' : 'var(--green2)';
        return remaining;
      };
      paint();
      state.student.timerInterval = setInterval(() => {
        if (paint() > 0) return;
        clearInterval(state.student.timerInterval);
        studentNS._timeIsUp();
      }, COUNTDOWN_MS);
    },

    // The student's email and roll number, faint across the whole exam screen, so a photo or a screenshot
    // of the paper shows whose screen it was.
    _showWatermark() {
      const mark = el('student-watermark');
      if (!mark) return;
      const { rollNo, name } = state.student;
      const email = String((window.Auth && Auth.user && Auth.user.email) || '');
      const lines = [email || name, rollNo].filter(Boolean).map(String);
      const text = lines.join('\n');
      if (mark.dataset.text === text) return;
      mark.dataset.text = text;
      const width = Math.max(300, Math.max(0, ...lines.map(line => line.length)) * 9 + 110), height = 190;
      const rows = lines.map((line, index) =>
        `<text x="50%" y="${height / 2 + index * 20}" text-anchor="middle">${escapeExamHtml(line)}</text>`).join('');
      const tile = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">`
        + `<g fill="#fff" font-family="Segoe UI, Arial, sans-serif" font-size="15" transform="rotate(-22 ${width / 2} ${height / 2})">${rows}</g></svg>`;
      mark.style.backgroundImage = lines.length ? `url("data:image/svg+xml,${encodeURIComponent(tile)}")` : 'none';
    },

    async _timeIsUp() {
      const { roomId, studentId, timerMinutes } = state.student;
      await studentNS.autoSaveAllResponses();
      // Time may have been added since the last poll.
      const res = await apiCall(`/api/exam/room/${roomId}/status?studentId=${encodeURIComponent(studentId || '')}`);
      if (state.student.roomId !== roomId || state.student.timerMinutes !== timerMinutes) return;   // left, or a poll was faster
      if (res && res.status === 'ok' && studentNS._followExtension(res)) return;
      state.student.timeIsUp = true;
      studentNS._lockExam();
    },

    // An administrator added time: the countdown follows, and a paper that closed at the old end opens again.
    _followExtension(status) {
      const minutes = Number(status.duration);
      if (status.roomStatus !== 'live' || status.finished || !status.startedAt
          || !state.student.timerMinutes || !(minutes > state.student.timerMinutes)) return false;
      studentNS._startExamTimer(status.startedAt, minutes);
      if (state.student.timeIsUp) {
        state.student.timeIsUp = false;
        state.student.ignoreFullscreenChange = false;
        if (state.student.examEditor) state.student.examEditor.setOption('readOnly', false);
        showPanel('exam-student-exam-panel');
      }
      setStudentSaveState(`More time was added: ${minutes} minutes in total`, 'saved');
      return true;
    },

    _initStudentEditor() {
      const ta = el('student-raw-editor');
      if (!ta || typeof CodeMirror === 'undefined') return;
      if (state.student.examEditor) return; // already inited

      const cm = CodeMirror.fromTextArea(ta, {
        mode: 'javascript',
        theme: 'default',
        lineNumbers: true,
        matchBrackets: true,
        autoCloseBrackets: true,
        styleActiveLine: true,
        indentUnit: 4,
        tabSize: 4,
        indentWithTabs: false,
        smartIndent: true,
        extraKeys: {
          'Ctrl-Enter': () => studentNS.runQuery(),
          'Enter': (cm) => {
            const cursor = cm.getCursor();
            const line = cm.getLine(cursor.line);
            if (cursor.ch > 0 && cursor.ch <= line.length) {
              const before = line.charAt(cursor.ch - 1);
              const after = line.charAt(cursor.ch);
              if (before === '{' && after === '}') {
                cm.replaceRange('\n\n', cursor);
                cm.setCursor({ line: cursor.line + 1, ch: 0 });
                cm.indentLine(cursor.line + 1, 'smart');
                cm.indentLine(cursor.line + 2, 'smart');
                const middleLine = cm.getLine(cursor.line + 1);
                cm.setCursor({ line: cursor.line + 1, ch: middleLine.length });
                return;
              }
            }
            return CodeMirror.Pass;
          }
        },
      });
      cm.setSize('100%', '100%');
      cm.on('change', () => {
        const currentQ = state.student.questions[state.student.currentQIdx];
        if (currentQ) {
          studentNS.saveCurrentActiveDraft();
          if (state.student.status[currentQ.id] !== 'submitted') {
            state.student.status[currentQ.id] = 'draft';
            studentNS._renderQNav();
          }
          setStudentSaveState('Unsaved', 'dirty');
          studentNS._saveSoon(currentQ.id);
        }
      });
      cm.on('paste', (instance, e) => {
        if (state.student.roomId && state.student.blockCopyPaste) {
          const pastedText = (e.clipboardData || window.clipboardData).getData('text') || "";
          const cleanPasted = pastedText.replace(/\r/g, '').trim();
          const cleanInternal = (state.student.lastInternalCopiedText || "").replace(/\r/g, '').trim();

          if (state.student.copiedFromEditor && cleanPasted && cleanPasted === cleanInternal) {
            return;
          }

          // Mark as pasting to block inside beforeChange in case preventDefault is bypassed
          state.student.isPasting = true;
          setTimeout(() => { state.student.isPasting = false; }, 100);

          // Cancel the paste event inside CodeMirror
          e.preventDefault();
          e.stopPropagation();
          return true;
        }
      });
      cm.on('beforeChange', (instance, change) => {
        if (change.origin === 'paste' || state.student.isPasting) {
          if (state.student.roomId && state.student.blockCopyPaste) {
            const pastedText = change.text.join('\n');
            const cleanPasted = pastedText.replace(/\r/g, '').trim();
            const cleanInternal = (state.student.lastInternalCopiedText || '').replace(/\r/g, '').trim();

            if (state.student.copiedFromEditor && cleanPasted && cleanPasted === cleanInternal) {
              // Allow pasting text that was copied from the code editor itself
              return;
            }

            // Otherwise block it!
            change.cancel();
            state.student.isPasting = false;
          }
        }
      });
      state.student.examEditor = cm;
      if (typeof attachCodexaKeywordHints === 'function') {
        attachCodexaKeywordHints(cm, () => codexaModeLanguage(cm.getOption('mode')) || 'mongodb');
      }
      attachCodexaKeywordHints(cm, () => {
        const q = state.student.questions[state.student.currentQIdx];
        return q && q.type === 'sql' ? 'sql' : (q && q.type === 'query' ? 'mongodb' : ((q && q.language) || 'python'));
      });
      
      // Initialize styling settings (restore saved preferences first)
      studentNS.loadEditorSettings();
      studentNS.updateEditorSettings();

      // If a question was selected before editor initialization, load its value now
      if (state.student.currentQIdx !== null) {
        const q = state.student.questions[state.student.currentQIdx];
        if (q) {
          if (isDataQuestion(q)) {
            cm.setOption('mode', q.type === 'sql' ? 'text/x-sql' : 'javascript');
            cm.setValue(q._studentDraft !== undefined ? q._studentDraft : (q.type === 'sql' ? 'SELECT * FROM users LIMIT 10;' : `// Write your MongoDB query here\ndb.collection.find({})`));
            cm.clearHistory();
          } else if (q.type === 'coding') {
            let currentCode = q._studentDrafts ? q._studentDrafts[q.language] : undefined;
            if (currentCode === undefined) {
              currentCode = ((q.templates && q.templates[q.language]) ? q.templates[q.language].starterCode : null) || q.starterCode || '';
            }
            let cmMode = 'python';
            if (q.language === 'cpp' || q.language === 'c') cmMode = 'text/x-c++src';
            if (q.language === 'java') cmMode = 'text/x-java';
            if (q.language === 'javascript') cmMode = 'javascript';
            cm.setOption('mode', cmMode);
            cm.setValue(currentCode);
            cm.clearHistory();
          }
        }
      }
    },

    _renderQNav() {
      const body = el('student-qnav-body');
      const qs = state.student.questions;
      if (!body) return;
      if (qs.length === 0) {
        body.innerHTML = '<div class="exam-participants-empty">// No questions</div>';
        return;
      }
      if (el('student-q-progress')) el('student-q-progress').textContent = `Q ${state.student.currentQIdx !== null ? state.student.currentQIdx + 1 : 0}/${qs.length}`;
      const questionCount = el('student-question-count');
      if (questionCount) questionCount.textContent = qs.length;
      const footerProgress = el('student-footer-progress');
      if (footerProgress) footerProgress.textContent = `Question ${state.student.currentQIdx !== null ? state.student.currentQIdx + 1 : 0} of ${qs.length}`;
      const progressFill = el('student-progress-fill');
      if (progressFill) progressFill.style.width = `${state.student.currentQIdx !== null ? ((state.student.currentQIdx + 1) / qs.length) * 100 : 0}%`;
      const prevBtn = el('student-prev-btn');
      const nextBtn = el('student-next-btn');
      if (prevBtn) prevBtn.disabled = state.student.currentQIdx === null || state.student.currentQIdx <= 0;
      if (nextBtn) nextBtn.disabled = state.student.currentQIdx === null || state.student.currentQIdx >= qs.length - 1;
      body.innerHTML = qs.map((q, i) => {
        const statusKey = state.student.status[q.id] || 'unattempted';
        const dotClass = statusKey === 'submitted' ? 'exam-q-status-submitted'
          : statusKey === 'draft' ? 'exam-q-status-draft'
          : 'exam-q-status-unattempted';
        let typeLabel = 'QUERY';
        let typeClass = 'exam-q-type-query';
        if (q.type === 'sql') {
          typeLabel = 'SQL';
          typeClass = 'exam-q-type-sql';
        } else if (q.type === 'mcq') {
          typeLabel = 'MCQ';
          typeClass = 'exam-q-type-mcq';
        } else if (q.type === 'coding') {
          typeLabel = 'CODING';
          typeClass = 'exam-q-type-coding';
        }
        return `
          <button type="button" class="exam-qnav-card exam-qnav-tile is-${statusKey} ${state.student.currentQIdx === i ? 'active' : ''}"
               onclick="ExamPortal.student.selectQuestion(${i})"
               title="Q${i + 1} · ${typeLabel} · ${q.marks} pts · ${statusKey === 'submitted' ? 'Submitted' : statusKey === 'draft' ? 'Draft saved' : 'Not attempted'}"
               aria-label="Question ${i + 1}, ${typeLabel}, ${q.marks} points, ${statusKey === 'submitted' ? 'submitted' : statusKey === 'draft' ? 'draft saved' : 'not attempted'}"
               ${state.student.currentQIdx === i ? 'aria-current="true"' : ''}>
            <span class="exam-q-num">${i + 1}</span>
            <span class="exam-q-status-dot ${dotClass}" aria-hidden="true"></span>
          </button>
        `;
      }).join('');
    },

    previousQuestion() {
      const current = Number(state.student.currentQIdx);
      if (!Number.isFinite(current) || current <= 0) return;
      studentNS.selectQuestion(current - 1);
    },

    nextQuestion() {
      const current = Number(state.student.currentQIdx);
      if (!Number.isFinite(current) || current >= state.student.questions.length - 1) return;
      studentNS.selectQuestion(current + 1);
    },

    selectQuestion(idx) {
      const qs = state.student.questions;
      if (!qs || !qs[idx]) return;
      const selectedQuestion = qs[idx];
      const examPanel = el('exam-student-exam-panel');
      if (examPanel) examPanel.classList.toggle('exam-mcq-active', selectedQuestion.type === 'mcq');

      // Preserve current draft before switching
      const currentQ = state.student.currentQIdx !== null ? state.student.questions[state.student.currentQIdx] : null;
      if (currentQ && state.student.examEditor) {
        if (currentQ.type === 'coding') {
          currentQ._studentDrafts = currentQ._studentDrafts || {};
          currentQ._studentDrafts[currentQ.language || 'python'] = state.student.examEditor.getValue();
          currentQ._studentDraft = state.student.examEditor.getValue();
        } else {
          currentQ._studentDraft = state.student.examEditor.getValue();
        }
      }

      state.student.currentQIdx = idx;
      const q = qs[idx];
      studentNS.resetConsoleForQuestion();

      // Update header
      let typeLabel = 'QUERY';
      let typeClass = 'exam-q-type-query';
      if (q.type === 'sql') {
        typeLabel = 'SQL';
        typeClass = 'exam-q-type-sql';
      } else if (q.type === 'mcq') {
        typeLabel = 'MCQ';
        typeClass = 'exam-q-type-mcq';
      } else if (q.type === 'coding') {
        typeLabel = 'CODING';
        typeClass = 'exam-q-type-coding';
      }

      el('student-q-number').textContent = `Q${idx + 1}`;
      el('student-q-type-chip').textContent = typeLabel;
      el('student-q-type-chip').className = `exam-q-type-chip ${typeClass}`;
      el('student-q-marks').textContent = `${q.marks} marks`;

      // Render Markdown question description
      const descHtml = renderQuestionHtml(q);
      el('student-q-text').innerHTML = descHtml;
      el('student-no-q-selected').style.display = 'none';

      if (el('student-q-progress')) el('student-q-progress').textContent = `Q ${idx + 1}/${qs.length}`;

      // Reset default student activeTab to README for query/coding
      state.student.activeTab = 'readme';

      // Show/hide areas
      if (isDataQuestion(q) || q.type === 'coding') {
        el('student-mcq-area').style.display = 'none';
        el('resizer-student-description').style.display = 'block';
        el('exam-student-exam-panel').querySelector('.exam-student-main').style.gridTemplateColumns = '';

        const isQuery = isDataQuestion(q);
        el('btn-inspect-dataset').style.display = isQuery ? 'flex' : 'none';
        el('student-lang-selector-wrap').style.display = isQuery ? 'none' : 'flex';
        const editorWrap = document.querySelector('#student-query-area .exam-editor-wrap');
        if (editorWrap) editorWrap.classList.toggle('exam-sql-editor-wrap', isSqlQuestion(q));

        if (isQuery) {
          el('student-console-title-text').textContent = 'Query Output Comparison';
          el('student-console-title-text').style.display = '';
          el('student-console-tabs-bar').style.display = 'none';
          el('student-pane-left-title').textContent = 'Your Output';
          el('student-pane-right-title').textContent = 'Expected Output (Preview)';
          el('student-pane-expected').style.display = 'block';
          el('student-pane-yours').style.display = 'block';
          el('student-stdin-input').style.display = 'none';
          state.student.sqlResult = null;
          state.student.lastRunOutput = null;

          // Set editor content
          const cm = state.student.examEditor;
          if (cm) {
            cm.setOption('mode', q.type === 'sql' ? 'text/x-sql' : 'javascript');
            cm.setValue(q._studentDraft !== undefined ? q._studentDraft : (q.type === 'sql' ? 'SELECT * FROM users LIMIT 10;' : `// Question ${idx + 1}\ndb.`));
            cm.clearHistory();
          }

          // Reset console
          el('student-pane-yours').innerHTML = '<span style="color:var(--text3)">// Run a query to see output here</span>';
          el('student-console-status').textContent = '— Ready';
          el('student-console-status').style.color = 'var(--text3)';
          state.student.hasRunOnce = false;

          if (state.student.status[q.id] === 'submitted') {
            el('student-submit-query-btn').disabled = false;
            el('student-submit-query-btn').style.opacity = '1';
          } else {
            el('student-submit-query-btn').disabled = true;
            el('student-submit-query-btn').style.opacity = '0.4';
          }

          studentNS._showQueryVerdict(q._studentVerdict);
          // Automatically fetch expected preview on question select
          studentNS._fetchExpectedPreview(q.id);
        } else {
          // Coding question
          // The tabs (Test Result / Case N / Custom Input) are the console's
          // header; a "Coding Console" title next to them only repeated it.
          el('student-console-title-text').textContent = '';
          el('student-console-title-text').style.display = 'none';
          el('student-console-tabs-bar').style.marginLeft = '0';
          el('student-console-tabs-bar').style.display = 'flex';

          // Populate allowed languages select dropdown
          const langSelect = el('student-lang-select');
          const allowed = q.allowedLanguages || ['python', 'cpp', 'c', 'java', 'javascript'];
          const labels = { python: 'Python 3', cpp: 'C++', c: 'C', java: 'Java', javascript: 'JavaScript' };
          langSelect.innerHTML = allowed.map(lang => `
            <option value="${lang}">${labels[lang]}</option>
          `).join('');

          // Select first allowed language or keep active if allowed
          if (!q.language || !allowed.includes(q.language)) {
            q.language = allowed[0] || 'python';
          }
          langSelect.value = q.language;

          if (!q.templates) {
            q.templates = {
              python: { starterCode: q.starterCode || '# write your Python 3 code here\nimport sys\n\nfor line in sys.stdin:\n    print(int(line) * 2)\n', driverCode: '' },
              cpp: { starterCode: '#include <iostream>\nusing namespace std;\n\nint main() {\n    int n;\n    while (cin >> n) {\n        cout << n * 2 << endl;\n    }\n    return 0;\n}', driverCode: '' },
              c: { starterCode: '#include <stdio.h>\n\nint main() {\n    int n;\n    while (scanf("%d", &n) != EOF) {\n        printf("%d\\n", n * 2);\n    }\n    return 0;\n}', driverCode: '' },
              java: { starterCode: 'import java.util.Scanner;\n\npublic class Solution {\n    public static void main(String[] args) {\n        Scanner sc = new Scanner(System.in);\n        while (sc.hasNextInt()) {\n            int n = sc.nextInt();\n            System.out.println(n * 2);\n        }\n    }\n}', driverCode: '' },
              javascript: { starterCode: 'const value = Number(readline());\nconsole.log(value * 2);\n', driverCode: '' }
            };
          }

          // Set editor content based on active language draft or template
          q._studentDrafts = q._studentDrafts || {};
          let currentCode = q._studentDrafts[q.language];
          if (currentCode === undefined) {
            currentCode = ((q.templates && q.templates[q.language]) ? q.templates[q.language].starterCode : null) || q.starterCode || '';
          }

          const cm = state.student.examEditor;
          if (cm) {
            let cmMode = 'python';
            if (q.language === 'cpp' || q.language === 'c') cmMode = 'text/x-c++src';
            if (q.language === 'java') cmMode = 'text/x-java';
            if (q.language === 'javascript') cmMode = 'javascript';
            cm.setOption('mode', cmMode);
            cm.setValue(currentCode);
            cm.clearHistory();
          }

          // Reset console
          el('student-console-status').textContent = '— Ready';
          el('student-console-status').style.color = 'var(--text3)';
          state.student.hasRunOnce = false;

          // Initialize case tabs & select first tab
          studentNS.initConsoleTabs(q);

          // Always enable submit button for coding questions
          el('student-submit-query-btn').disabled = false;
          el('student-submit-query-btn').style.opacity = '1';
        }

        // Show tabs & select README by default
        studentNS.selectWorkspaceTab('readme');

      } else {
        // MCQ type
        el('student-workspace-tabs').style.display = 'none';
        el('student-question-display').style.display = 'none';
        el('student-query-area').style.display = 'none';
        el('student-no-q-selected').style.display = 'none';
        el('resizer-student-description').style.display = 'none';
        el('exam-student-exam-panel').querySelector('.exam-student-main').style.gridTemplateColumns = '1fr';
        el('student-mcq-area').style.display = 'flex';
        el('btn-inspect-dataset').style.display = 'none';
        
        el('student-mcq-q-number').textContent = `Q${idx + 1}`;
        el('student-mcq-q-marks').textContent = `${q.marks} marks`;
        const descHtml = renderQuestionHtml(q);
        el('student-mcq-question-text').innerHTML = descHtml;
        
        if (q.isMultiSelect) {
          state.student.selectedOptions = q._studentSelectedOptions !== undefined && q._studentSelectedOptions !== null ? [...q._studentSelectedOptions] : [];
        } else {
          state.student.selectedOption = q._studentSelectedOption !== undefined && q._studentSelectedOption !== null ? q._studentSelectedOption : null;
        }

        if (state.student.status[q.id] === 'submitted') {
          el('student-mcq-status').textContent = '// Answer submitted.';
          el('student-mcq-status').style.color = 'var(--green3)';
        } else {
          el('student-mcq-status').textContent = '';
        }
        studentNS._renderMCQOptions(q);
      }

      studentNS._renderQNav();
    },

    _renderMCQOptions(q) {
      const container = el('student-mcq-options');
      const labels = ['A', 'B', 'C', 'D', 'E', 'F'];
      const isMulti = q.isMultiSelect;

      container.innerHTML = (q.options || []).map((opt, i) => {
        const isSelected = isMulti
          ? (state.student.selectedOptions || []).includes(i)
          : state.student.selectedOption === i;

        const optTextHtml = typeof marked !== 'undefined' ? marked.parse(opt) : opt;

        const checkMark = isMulti
          ? (isSelected ? '[x]' : '[ ]')
          : (isSelected ? '[x]' : `[${labels[i] || i}]`);

        return `
          <div class="exam-mcq-option-item ${isSelected ? 'selected' : ''}"
               data-idx="${i}"
               tabindex="0"
               onclick="ExamPortal.student.selectMCQOption(${i})"
               onkeydown="ExamPortal.student.mcqKeyNav(event,${i},${(q.options || []).length})">
            <span class="exam-mcq-option-indicator">${checkMark}</span>
            <span class="exam-mcq-option-text">${optTextHtml}</span>
          </div>
        `;
      }).join('');
    },

    mcqKeyNav(event, currentIdx, total) {
      if (!total || total <= 0) return;
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        const next = (currentIdx + 1) % total;
        studentNS.selectMCQOption(next);
        const nextEl = document.querySelector(`.exam-mcq-option-item[data-idx="${next}"]`);
        if (nextEl) nextEl.focus();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        const prev = (currentIdx - 1 + total) % total;
        studentNS.selectMCQOption(prev);
        const prevEl = document.querySelector(`.exam-mcq-option-item[data-idx="${prev}"]`);
        if (prevEl) prevEl.focus();
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        studentNS.selectMCQOption(currentIdx);
      }
    },

    selectMCQOption(idx) {
      const q = state.student.questions[state.student.currentQIdx];
      if (!q) return;

      state.student.status[q.id] = 'draft';

      if (q.isMultiSelect) {
        state.student.selectedOptions = state.student.selectedOptions || [];
        const pos = state.student.selectedOptions.indexOf(idx);
        if (pos > -1) {
          state.student.selectedOptions.splice(pos, 1);
        } else {
          state.student.selectedOptions.push(idx);
        }
        q._studentSelectedOptions = [...state.student.selectedOptions];
      } else {
        state.student.selectedOption = idx;
        q._studentSelectedOption = idx;
      }

      studentNS._renderMCQOptions(q);
      studentNS._renderQNav();
      setStudentSaveState('Saving…', 'saving');
      studentNS._saveSoon(q.id);
    },

    // The console is fully hidden when closed (panel and resize handle), opens
    // automatically for Run and Submit, and can be toggled from the toolbar.
    setConsoleOpen(open) {
      const area = el('student-query-area');
      if (!area) return;
      area.classList.toggle('is-console-closed', !open);
      const button = el('student-console-toggle');
      if (button) {
        button.classList.toggle('active', !!open);
        button.setAttribute('aria-pressed', open ? 'true' : 'false');
      }
      if (state.student.examEditor) setTimeout(() => state.student.examEditor.refresh(), 30);
    },

    toggleConsole() {
      const area = el('student-query-area');
      studentNS.setConsoleOpen(!!(area && area.classList.contains('is-console-closed')));
    },

    toggleFocusMode() {
      const panel = el('exam-student-exam-panel');
      if (!panel) return;
      const active = panel.classList.toggle('exam-focus-mode-active');
      const button = el('student-focus-button');
      if (button) {
        button.setAttribute('aria-pressed', String(active));
        button.title = active ? 'Exit focus mode' : 'Toggle focus mode';
        button.classList.toggle('active', active);
      }
      setTimeout(() => {
        if (state.student.examEditor) state.student.examEditor.refresh();
      }, 60);
    },

    changeLanguage(newLang) {
      const q = state.student.questions[state.student.currentQIdx];
      if (!q || q.type !== 'coding') return;
      
      // Save current code to active language draft
      if (state.student.examEditor) {
        q._studentDrafts = q._studentDrafts || {};
        q._studentDrafts[q.language || 'python'] = state.student.examEditor.getValue();
      }
      
      q.language = newLang;
      let nextCode = q._studentDrafts ? q._studentDrafts[newLang] : undefined;
      if (nextCode === undefined) {
        nextCode = ((q.templates && q.templates[newLang]) ? q.templates[newLang].starterCode : null) || q.starterCode || '';
      }
      
      const cm = state.student.examEditor;
      if (cm) {
        let cmMode = 'python';
        if (newLang === 'cpp' || newLang === 'c') cmMode = 'text/x-c++src';
        if (newLang === 'java') cmMode = 'text/x-java';
        if (newLang === 'javascript') cmMode = 'javascript';
        cm.setOption('mode', cmMode);
        cm.setValue(nextCode);
        cm.clearHistory();
      }
      
      // Auto-save the new draft immediately
      studentNS.autoSaveSingleQuestion(q.id);
    },

    setConsoleTab(tab) {
      ['yours', 'expected'].forEach(function(t) {
        const tabBtn = el(`student-ctab-${t}`);
        if (tabBtn) tabBtn.classList.toggle('active', t === tab);
        const pane = el(`student-pane-${t}`);
        if (pane) pane.classList.toggle('active', t === tab);
      });
    },

    async runQuery() {
      if (state.student.executionController) {
        stopStudentExecution();
        return;
      }
      studentNS.setConsoleOpen(true);
      const execution = beginStudentExecution();
      try {
        return await studentNS._runQuery(execution);
      } finally {
        finishStudentExecution(execution);
      }
    },

    async _runQuery(execution) {
      const cm = state.student.examEditor;
      if (!cm) return;
      const query = cm.getValue();
      const q = state.student.questions[state.student.currentQIdx];
      if (!q) return;

      if (q.type === 'sql') {
        const datasetIds = q.datasetIds || (q.datasetId ? [q.datasetId] : []);
        if (datasetIds.length === 0) {
          el('student-pane-yours').innerHTML = '<span style="color:var(--red)">// No dataset linked to this question</span>';
          return;
        }
        setStudentRunButton(true);
        const progress = startExamProgress('query');
        const res = await runExamSql(state.student.roomId, datasetIds, query, 10000,
          { signal: execution.controller.signal, onProgress: progress.onProgress });
        if (studentExecutionStopped(execution)) return;
        setStudentRunButton(false);
        if (res.status === 'ok') {
          const count = (res.rows || []).length;
          progress.finish('done', { label: `${count} row${count === 1 ? '' : 's'}`, engine: examEngine(q) });
        } else failExamProgress(progress, res, 'The query failed');
        if (!studentNS.isCurrentQ(q)) return;
        if (res.status === 'ok') {
          state.student.sqlResult = res;
          q._studentResult = res;
          state.student.lastRunOutput = { columns: res.columns || [], rows: res.rows || [] };
          el('student-pane-yours').innerHTML = renderExamSqlResult(res);
          state.student.hasRunOnce = true;
          el('student-submit-query-btn').disabled = false;
          el('student-submit-query-btn').style.opacity = '1';
        } else {
          el('student-pane-yours').innerHTML = `<div class="run-error">${escapeExamHtml(res.error || 'The query failed')}</div>`;
        }
        studentNS._fetchExpectedPreview(q.id);
        return;
      }

      if (q.type === 'coding') {
        const customInputVal = el('student-stdin-input') ? el('student-stdin-input').value : '';
        // Input typed in the Custom Input tab is checked on its own; otherwise
        // Run executes the sample cases. Neither is graded: hidden cases are
        // only ever run by Submit.
        const hasCustomInput = state.student.activeConsoleTab === 'custom' && customInputVal.trim().length > 0;

        setStudentRunButton(true);
        state.student.runResults = state.student.runResults || {};
        state.student.testResults = state.student.testResults || {};

        if (hasCustomInput) {
          // The student's code (with the hidden driver code) and the
          // reference solution both run on this input; the outputs are compared.
          const customProgress = startExamProgress('program');
          const customResult = await apiStream(`/api/exam/room/${state.student.roomId}/question/${q.id}/custom-verify`, {
            studentId: state.student.studentId,
            language: q.language,
            code: query,
            stdin: customInputVal
          }, { signal: execution.controller.signal, onProgress: customProgress.onProgress });
          if (studentExecutionStopped(execution)) return;
          setStudentRunButton(false);
          if (customResult.status === 'ok' && customResult.results && customResult.results[0]) {
            state.student.runResults[`${q.id}-custom`] = {
              ...customResult.results[0],
              customVerdict: customResult.verdict,
              expectedOutput: customResult.expectedOutput || ''
            };
            state.student.hasRunOnce = true;
            customProgress.finish(...customRunEnding(customResult, q));
            if (studentNS.isCurrentQ(q)) {
              studentNS.initConsoleTabs();
              studentNS.selectConsoleTab('custom');
            }
          } else {
            failExamProgress(customProgress, customResult, 'The run could not be completed');
            if (!customResult.aborted && customResult.code !== 'RATE_LIMITED') showExamAlert('Failed to run: ' + (customResult.error || 'Unknown error'), { title: 'Run Failed', danger: true });
          }
          return;
        }

        const runProgress = startExamProgress('program');
        const sampled = await apiStream(`/api/exam/room/${state.student.roomId}/run`, {
          studentId: state.student.studentId,
          questionId: q.id,
          language: q.language,
          code: query,
          mode: 'samples'
        }, { signal: execution.controller.signal, onProgress: runProgress.onProgress });
        if (studentExecutionStopped(execution)) return;
        setStudentRunButton(false);
        if (sampled.status !== 'ok') {
          failExamProgress(runProgress, sampled, 'The run could not be completed');
          if (!sampled.aborted && sampled.code !== 'RATE_LIMITED') showExamAlert('Failed to run: ' + (sampled.error || 'Unknown error'), { title: 'Run Failed', danger: true });
          return;
        }
        state.student.hasRunOnce = true;
        if (!sampled.cases || !sampled.cases.length) {
          // No sample cases: just show what the program printed.
          state.student.runResults[`${q.id}-custom`] = sampled.plain || { stdout: '', stderr: '', code: 0 };
          runProgress.finish('done', { label: 'Finished', engine: examEngine(q) });
          if (studentNS.isCurrentQ(q)) {
            studentNS.initConsoleTabs();
            studentNS.selectConsoleTab('custom');
          }
          return;
        }
        state.student.testResults[q.id] = { ...sampled, graded: false };
        sampled.cases.forEach((c, i) => {
          state.student.runResults[`${q.id}-case-${i}`] = {
            stdout: c.stdout || '', stderr: c.stderr || '',
            code: c.verdict === 'Accepted' || c.verdict === 'Wrong Answer' ? 0 : 1
          };
        });
        const matched = sampled.passed === sampled.total;
        runProgress.finish(matched ? 'done' : 'error', {
          label: `${sampled.passed} of ${sampled.total} sample ${sampled.total === 1 ? 'case matches' : 'cases match'}`, engine: examEngine(q),
          verdict: matched ? 'accepted' : 'wrong'
        });
        if (studentNS.isCurrentQ(q)) {
          studentNS.initConsoleTabs();
          studentNS.selectConsoleTab('result');
        }
        return;
      }

      const datasetIds = q.datasetIds || (q.datasetId ? [q.datasetId] : []);
      if (datasetIds.length === 0) {
        el('student-pane-yours').innerHTML = '<span style="color:var(--red)">// No dataset linked to this question</span>';
        return;
      }

      setStudentRunButton(true);
      const progress = startExamProgress('query');
      const res = await apiStream(`/api/exam/room/${state.student.roomId}/query`, {
        datasetIds,
        query,
        limit: 100,
      }, { signal: execution.controller.signal, onProgress: progress.onProgress });

      if (studentExecutionStopped(execution)) return;

      setStudentRunButton(false);
      const found = res.results !== undefined ? res.results : (res.data || []);
      if (res.status === 'ok') {
        progress.finish('done', { label: `${found.length} document${found.length === 1 ? '' : 's'}`, engine: examEngine(q) });
      } else failExamProgress(progress, res, 'The query failed');
      if (!studentNS.isCurrentQ(q)) return;

      if (res.status === 'ok' || res.data || res.results) {
        state.student.lastRunOutput = found;
        el('student-pane-yours').innerHTML = `<pre style="color:var(--text);font-size:11px;white-space:pre-wrap">${escapeExamHtml(JSON.stringify(found, null, 2))}</pre>`;
        state.student.hasRunOnce = true;
        el('student-submit-query-btn').disabled = false;
        el('student-submit-query-btn').style.opacity = '1';
      } else {
        el('student-pane-yours').innerHTML = `<div class="run-error">${escapeExamHtml(res.error || 'The query failed')}</div>`;
      }

      // Run only shows the output next to the expected-output preview; the
      // verdict comes from Submit.
      studentNS._fetchExpectedPreview(q.id);
    },

    clearEditor() {
      if (state.student.examEditor) {
        state.student.examEditor.setValue('');
        state.student.examEditor.focus();
      }
    },

    async inspectDataset() {
      const q = state.student.questions[state.student.currentQIdx];
      if (!q) return;
      const datasetIds = q.datasetIds || (q.datasetId ? [q.datasetId] : []);
      if (datasetIds.length === 0) return;

      el('exam-schema-content').textContent = 'Loading schema details...';
      openModal('exam-schema-modal');

      const loadedDatasets = [];
      for (const dId of datasetIds) {
        const res = await apiCall(`/api/exam/room/${state.student.roomId}/dataset/${dId}/schema`);
        if (res.status === 'ok') {
          loadedDatasets.push({
            id: dId,
            name: res.collection || dId,
            collection: res.collection,
            docCount: res.docCount,
            schema: res.schema || {},
            sampleDocs: res.sampleDocs || [],
          });
        }
      }

      if (loadedDatasets.length === 0) {
        el('exam-schema-content').innerHTML = '<span style="color:var(--red)">// Failed to load schemas</span>';
        return;
      }

      window._inspectDatasets = loadedDatasets;
      window._activeInspectTabIdx = 0;
      studentNS.renderInspectModal();
    },

    renderInspectModal() {
      const datasets = window._inspectDatasets || [];
      const idx = window._activeInspectTabIdx || 0;
      const ds = datasets[idx];
      if (!ds) return;

      const tabs = datasets.map((d, i) => `
        <div class="exam-console-tab ${i === idx ? 'active' : ''}" style="height:28px"
             onclick="window._activeInspectTabIdx = ${i}; ExamPortal.student.renderInspectModal();">
          ${d.name}
        </div>
      `).join('');

      const rows = Object.entries(ds.schema).map(([field, type]) =>
        `<div style="display:flex;justify-content:space-between;padding:4px 0;border-bottom:1px solid rgba(255,255,255,0.04)">
          <span style="color:var(--cyan)">${field}</span>
          <span style="color:var(--green2)">${type}</span>
        </div>`
      ).join('') || '<div style="color:var(--text3);font-size:11px">// No fields inferred</div>';

      const firstDoc = (ds.sampleDocs && ds.sampleDocs.length > 0) ? ds.sampleDocs[0] : null;
      const previewHTML = firstDoc 
        ? `<pre style="font-size:11px;color:var(--text);white-space:pre-wrap;background:var(--bg);padding:8px;border-radius:4px;max-height:220px;overflow-y:auto;text-align:left">${JSON.stringify(firstDoc, null, 2)}</pre>`
        : '<div style="color:var(--text3);font-size:11px">// No documents in this dataset</div>';

      el('exam-schema-content').innerHTML = `
        <div class="exam-console-hdr" style="margin-bottom:12px;background:none;border-bottom:1px solid var(--border)">
          ${tabs}
        </div>
        <div style="margin-bottom:12px;color:var(--text2)">Collection name: <span style="color:var(--cyan);font-weight:700">${ds.collection}</span> — ${ds.docCount} documents</div>
        <div style="display:flex;gap:20px;flex-wrap:wrap">
          <div style="flex:1;min-width:200px;text-align:left">
            <div style="font-size:10px;font-weight:600;color:var(--text3);text-transform:uppercase;letter-spacing:.4px;margin-bottom:6px">Field Schema</div>
            <div style="max-height:220px;overflow-y:auto;padding-right:6px">${rows}</div>
          </div>
          <div style="flex:1.2;min-width:260px;text-align:left">
            <div style="font-size:10px;font-weight:600;color:var(--text3);text-transform:uppercase;letter-spacing:.4px;margin-bottom:6px">First Document Entry</div>
            ${previewHTML}
          </div>
        </div>
      `;
    },

    async submitAnswer() {
      if (window.Auth && !Auth.user) {
        Auth.require(() => ExamPortal.student.submitAnswer());
        return;
      }
      const q = state.student.questions[state.student.currentQIdx];
      if (!q) return;
      if (q.type !== 'mcq') studentNS.setConsoleOpen(true);

      let body = {
        studentId: state.student.studentId,
        questionId: q.id,
        type: q.type,
        marks: q.marks,
      };

      const isMCQ = q.type === 'mcq';
      const submitBtn = isMCQ ? el('student-submit-mcq-btn') : el('student-submit-query-btn');
      if (submitBtn) {
        submitBtn.disabled = true;
        submitBtn.textContent = 'Submitting...';
      }

      if (isMCQ) {
        if (q.isMultiSelect) {
          if (!state.student.selectedOptions || state.student.selectedOptions.length === 0) {
            el('student-mcq-status').textContent = '// Select at least one option first';
            el('student-mcq-status').style.color = 'var(--red)';
            if (submitBtn) {
              submitBtn.disabled = false;
              submitBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="white"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg> Submit Answer';
            }
            return;
          }
          body.selectedOptions = state.student.selectedOptions;
        } else {
          if (state.student.selectedOption === null) {
            el('student-mcq-status').textContent = '// Select an option first';
            el('student-mcq-status').style.color = 'var(--red)';
            if (submitBtn) {
              submitBtn.disabled = false;
              submitBtn.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="white"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg> Submit Answer';
            }
            return;
          }
          body.selectedOption = state.student.selectedOption;
        }
      } else if (q.type === 'coding') {
        const cm = state.student.examEditor;
        body.code = cm ? cm.getValue() : '';
        body.language = q.language;

        // The server compiles and grades the submission against its private
        // test cases; the browser never receives hidden inputs or outputs.
        if (submitBtn) submitBtn.textContent = 'Grading on server...';
      } else {
        const cm = state.student.examEditor;
        body.query = cm ? cm.getValue() : '';
        body.datasetIds = q.datasetIds || (q.datasetId ? [q.datasetId] : []);
        if (q.type === 'sql') {
          body.queryType = 'sql';
          body.studentResult = state.student.sqlResult || state.student.lastRunOutput || { columns: [], rows: [] };
        } else {
          body.studentOutput = state.student.lastRunOutput || [];
        }
      }

      // Optimistic UI: immediately mark as submitted
      state.student.status[q.id] = 'submitted';
      studentNS._renderQNav();
      if (isMCQ) {
        el('student-mcq-status').textContent = '// Submitting...';
        el('student-mcq-status').style.color = 'var(--text3)';
      }

      const gradeProgress = isMCQ ? null : startExamProgress('answer');
      if (!isMCQ) body.submissionKey = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      let res = gradeProgress
        ? await apiStream(`/api/exam/room/${state.student.roomId}/submit`, body, { onProgress: gradeProgress.onProgress })
        : await apiCall(`/api/exam/room/${state.student.roomId}/submit`, 'POST', body);
      if (res && res.status === 'queued') res = await waitForGrading(res, gradeProgress && gradeProgress.onProgress);
      if (gradeProgress) {
        if (res.status === 'ok') {
          gradeProgress.finish(res.correct ? 'done' : 'error', {
            label: res.correct ? 'Accepted' : 'Wrong answer', engine: examEngine(q), verdict: res.correct ? 'accepted' : 'wrong'
          });
        } else failExamProgress(gradeProgress, res, 'The answer was not submitted');
      }

      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="white"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg> Submit Answer';
      }

      if (res.status === 'ok') {
        const isCorrect = res.correct;
        // Work typed while this was graded stays. A server of the previous version has just written the
        // submitted answer over it: send it again.
        const save = state.student.saves[q.id];
        if (!isMCQ && save && answerKey(studentNS._draftBody(q)) !== answerKey(body)) {
          save.stored = null;
          studentNS._saveSoon(q.id);
        }
        if (isMCQ) {
          el('student-mcq-status').textContent = '// Answer submitted.';
          el('student-mcq-status').style.color = 'var(--green3)';
          if (q.isMultiSelect) {
            q._studentSelectedOptions = [...state.student.selectedOptions];
          } else {
            q._studentSelectedOption = state.student.selectedOption;
          }
        } else if (q.type === 'coding') {
          const passed = res.passedCount !== undefined ? res.passedCount : (isCorrect ? (q.testCases || []).length : 0);
          const total = res.totalCount !== undefined ? res.totalCount : (q.testCases || []).length;

          if (Array.isArray(res.cases) && res.cases.length) {
            state.student.testResults = state.student.testResults || {};
            state.student.testResults[q.id] = {
              ...res,
              graded: true,
              maxMarks: q.marks,
              passed: res.passedCount !== undefined ? res.passedCount : res.cases.filter(c => c.passed).length,
              total: res.totalCount !== undefined ? res.totalCount : res.cases.length
            };
            if (studentNS.isCurrentQ(q)) {
              studentNS.initConsoleTabs();
              studentNS.selectConsoleTab('result');
            }
          } else {
            // A question without test cases: nothing to list.
            const outputArea = studentNS.isCurrentQ(q) ? el('student-pane-expected') : null;
            if (outputArea) outputArea.innerHTML = `<div style="color:var(--green3);font-weight:bold;font-size:12px">Submitted</div><div style="margin-top:6px;font-size:11px;color:var(--text3)">Score: ${res.score} / ${q.marks}</div>`;
          }
        } else {
          q._studentVerdict = { correct: !!isCorrect, score: res.score, marks: q.marks };
          if (studentNS.isCurrentQ(q)) {
            studentNS._showQueryVerdict(q._studentVerdict);
            studentNS._fetchExpectedPreview(q.id);
          }
        }
        state.student.status[q.id] = 'submitted';
      } else {
        if (res.error === 'kicked' || res.status === 403) {
          studentNS.handleKicked(res.message, res.kickedBy);
          return;
        }
        // Revert optimistic update on error
        state.student.status[q.id] = 'draft';
        if (isMCQ) {
          el('student-mcq-status').textContent = res.error || '// Submission failed';
          el('student-mcq-status').style.color = 'var(--red)';
        }
      }
      studentNS._renderQNav();
    },

    saveCurrentActiveDraft() {
      if (state.student.currentQIdx === null || state.student.currentQIdx === undefined) return;
      const q = state.student.questions[state.student.currentQIdx];
      if (!q) return;
      const cm = state.student.examEditor;
      if (!cm) return;
      
      if (isDataQuestion(q)) {
        q._studentDraft = cm.getValue();
      } else if (q.type === 'coding') {
        q._studentDrafts = q._studentDrafts || {};
        q._studentDrafts[q.language || 'python'] = cm.getValue();
        q._studentDraft = cm.getValue();
      }
    },

    // The student's own answer to `q` as an autosave request; null when there is nothing to save.
    _draftBody(q) {
      const body = {
        studentId: state.student.studentId,
        questionId: q.id,
        type: q.type,
        marks: q.marks,
        isAutoSave: true
      };
      if (q.type === 'mcq') {
        if (q.isMultiSelect) {
          // An empty list is saved too: the student cleared every option again.
          return Array.isArray(q._studentSelectedOptions) ? { ...body, selectedOptions: q._studentSelectedOptions } : null;
        }
        const option = q._studentSelectedOption;
        return option !== null && option !== undefined ? { ...body, selectedOption: option } : null;
      }
      if (q.type === 'coding') {
        const draft = q._studentDrafts ? q._studentDrafts[q.language] : q._studentDraft;
        return draft && draft.trim() ? { ...body, code: draft, language: q.language } : null;
      }
      if (!isDataQuestion(q) || !(q._studentDraft || '').trim()) return null;
      const open = state.student.currentQIdx === state.student.questions.indexOf(q);
      Object.assign(body, { query: q._studentDraft, datasetIds: q.datasetIds || (q.datasetId ? [q.datasetId] : []) });
      if (q.type === 'sql') {
        body.queryType = 'sql';
        body.studentResult = q._studentResult || (open ? state.student.sqlResult : null) || { columns: [], rows: [] };
      } else {
        body.studentOutput = open ? (state.student.lastRunOutput || []) : [];
      }
      return body;
    },

    // Resolves to false when the server did not get every answer.
    async autoSaveAllResponses() {
      studentNS.saveCurrentActiveDraft();
      const saved = await Promise.all((state.student.questions || []).map(q => studentNS.autoSaveSingleQuestion(q.id)));
      return saved.every(Boolean);
    },

    // Every question has its own timer: an answer to the next question must not cancel this one's save.
    _saveSoon(id, delay = 500) {
      const save = state.student.saves[id] = state.student.saves[id] || {};
      clearTimeout(save.timer);
      save.timer = setTimeout(() => studentNS.autoSaveSingleQuestion(id), delay);
    },

    // Saves the newest answer to a question, unless the server has it already. One request at a time per
    // question, so an older answer never lands after a newer one. Resolves to false when it could not be
    // saved; it is then tried again in the background.
    autoSaveSingleQuestion(id) {
      const { saves } = state.student;
      const save = saves[id] = saves[id] || {};
      clearTimeout(save.timer);
      save.timer = null;
      save.sending = save.sending || studentNS._sendAnswer(id, save, saves).then(saved => {
        save.sending = null;
        save.failed = !saved;
        if (state.student.saves !== saves) return saved;   // left the exam meanwhile
        if (!saved && !save.timer) studentNS._saveSoon(id, 4000 + Math.random() * 3000);
        studentNS._showSaveState();
        return saved;
      });
      return save.sending;
    },

    async _sendAnswer(id, save, saves) {
      for (let failures = 0; state.student.saves === saves;) {
        save.refused = false;
        const q = state.student.questions.find(question => question.id === id);
        const body = q && studentNS._draftBody(q);
        const answer = answerKey(body);
        if (!body || answer === save.stored) return true;
        setStudentSaveState('Saving…', 'saving');
        const res = await apiCall(`/api/exam/room/${state.student.roomId}/submit`, 'POST', body, answerRequest());
        if (res.status === 'ok') {
          save.stored = answer;
          save.loaded = false;
          failures = 0;
          if (save.timer) return true;   // still typing: that timer saves the rest
        } else if (res.httpStatus >= 400 && res.httpStatus < 500 && ![401, 408, 429].includes(res.httpStatus)
            && res.code !== 'IDEMPOTENCY_IN_PROGRESS') {
          save.refused = true;
          return true;   // for good (the exam is over, the question was removed): asking again cannot help
        } else {
          failures += 1;
          if (failures > 2) return false;
          await new Promise(resolve => setTimeout(resolve, 1000 * failures));
        }
      }
      return true;
    },

    _showSaveState() {
      const saves = state.student.questions.map(q => state.student.saves[q.id]).filter(Boolean);
      if (saves.some(save => save.failed)) setStudentSaveState('Not saved, trying again', 'error');
      else if (saves.some(save => save.refused)) setStudentSaveState('Not saved', 'error');
      else if (saves.some(save => save.sending || save.timer)) setStudentSaveState('Saving…', 'saving');
      else setStudentSaveState('Saved', 'saved');
    },

    // The page is being left or reloaded: send what still waits for its timer or behind a running save.
    _saveBeforeLeaving() {
      Object.entries(state.student.saves).filter(([, save]) => save.timer || save.sending || save.failed).forEach(([id, save]) => {
        const q = state.student.questions.find(question => question.id === id);
        const body = q && studentNS._draftBody(q);
        if (!body || answerKey(body) === save.stored) return;
        apiCall(`/api/exam/room/${state.student.roomId}/submit`, 'POST', body, { ...answerRequest(), keepalive: true });
      });
    },

    // `by`: who removed the student (mentor, admin, proctoring, self); a violation reported here has only a reason.
    handleKicked(reason, by) {
      const strict = STRICT_REASONS.test(reason || '');
      // The fullscreen gate sits above every panel; a blocked student must see
      // the blocked screen, never "Enter Fullscreen & Begin" again.
      hideFullscreenGate();
      resetStudentState();
      window.onbeforeunload = null;
      state.student.ignoreFullscreenChange = true;

      const isSystem = by ? by !== 'mentor' && by !== 'admin' : reason && reason !== 'Removed by Mentor';

      if (by === 'admin') {
        if (el('kicked-status-chip')) el('kicked-status-chip').textContent = 'REMOVED BY AN ADMINISTRATOR';
        if (el('kicked-title')) el('kicked-title').textContent = 'Removed From The Exam';
        if (el('kicked-message')) {
          const given = reason && !/^removed by an administrator$/i.test(reason);
          el('kicked-message').innerHTML = `
            <strong style="color:#ffffff;font-size:15px;display:block;margin-bottom:8px">An administrator removed you from this exam</strong>
            ${given ? `Reason: ${esc(reason)}<br>` : ''}Please contact your mentor if you have questions.
          `;
        }
      } else if (isSystem) {
        if (el('kicked-status-chip')) {
          el('kicked-status-chip').textContent = 'BLOCKED BY SYSTEM';
          el('kicked-status-chip').style.background = 'rgba(255, 77, 77, 0.15)';
          el('kicked-status-chip').style.color = '#ff4d4d';
          el('kicked-status-chip').style.borderColor = 'rgba(255, 77, 77, 0.4)';
        }
        if (el('kicked-title')) {
          el('kicked-title').textContent = 'Access Blocked';
          el('kicked-title').style.color = '#ff4d4d';
        }
        if (el('kicked-message')) {
          el('kicked-message').innerHTML = strict ? `
            <strong style="color:#ffffff;font-size:15px;display:block;margin-bottom:8px">Your exam was ended by strict proctoring</strong>
            Reason: ${esc(reason)}<br>Your saved answers are kept. Please contact your mentor.
          ` : `
            <strong style="color:#ffffff;font-size:15px;display:block;margin-bottom:8px">Test Blocked by System</strong>
            Your test has been blocked by the proctoring system due to multiple violations (tab exits or copy-paste attempts). Please contact your mentor for further actions.
          `;
        }
      } else {
        if (el('kicked-status-chip')) {
          el('kicked-status-chip').textContent = 'BLOCKED BY MENTOR';
          el('kicked-status-chip').style.background = 'rgba(255, 77, 77, 0.15)';
          el('kicked-status-chip').style.color = '#ff4d4d';
          el('kicked-status-chip').style.borderColor = 'rgba(255, 77, 77, 0.4)';
        }
        if (el('kicked-title')) {
          el('kicked-title').textContent = 'Access Blocked';
          el('kicked-title').style.color = '#ff4d4d';
        }
        if (el('kicked-message')) {
          el('kicked-message').innerHTML = `
            <strong style="color:#ffffff;font-size:15px;display:block;margin-bottom:8px">Test Blocked by Mentor</strong>
            Your test has been blocked by the mentor. Please contact your mentor for further actions.
          `;
        }
      }

      // Exit fullscreen if active
      if (document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement || document.msFullscreenElement) {
        if (document.exitFullscreen) {
          document.exitFullscreen().catch(() => {});
        } else if (document.webkitExitFullscreen) {
          document.webkitExitFullscreen();
        } else if (document.mozCancelFullScreen) {
          document.mozCancelFullScreen();
        } else if (document.msExitFullscreen) {
          document.msExitFullscreen();
        }
      }

      showPanel('exam-student-kicked-panel');
      setTimeout(() => {
        state.student.ignoreFullscreenChange = false;
      }, 1000);
    },

    // Strict proctoring: cover the exam, save the answers, report (until the server has it), then send the pictures.
    async stopForViolation(kind, shots) {
      const { roomId, studentId } = state.student;
      if (!roomId || !studentId || state.student.strictStopped || examPanelIsClosed()) return;
      state.student.strictStopped = true;
      saveStrictStop(roomId, studentId, kind);
      clearInterval(state.student.pollInterval);
      clearInterval(state.student.timerInterval);
      showGate();
      await Promise.race([studentNS.autoSaveAllResponses().catch(() => {}), new Promise(resolve => setTimeout(resolve, 2500))]);
      const path = `/api/exam/room/${roomId}/student/${studentId}/violation`;
      let res;
      for (;;) {
        res = await apiCall(path, 'POST', { violationType: kind }, { keepalive: true });
        if (state.student.roomId !== roomId) return;   // left meanwhile; the note makes the next visit report it
        const refused = res && res.httpStatus >= 400 && res.httpStatus < 500 && ![401, 408, 429].includes(res.httpStatus);
        if ((res && res.status === 'ok') || refused) break;
        await new Promise(resolve => setTimeout(resolve, 2000));
      }
      clearStrictStop();
      const images = (await Promise.race([shots, new Promise(resolve => setTimeout(() => resolve([]), 4000))])).filter(Boolean);
      if (res.status === 'ok') images.reduce((sent, image, at) => sent.then(() => sendEvidence(roomId, studentId, `${kind}-${at + 1}.jpg`, image)), Promise.resolve());
      if (res.status !== 'ok') {   // removed, handed in or ended already: the server says which
        state.student.strictStopped = false;
        ExamGuard.release();
        hideFullscreenGate();
        if (!(await resumeStudentSession())) exitToHome();
        return;
      }
      studentNS.handleKicked(res.blockedReason || 'Strict proctoring violation.');
    },

    // The gate's button: first the share (strict proctoring), then fullscreen. Each needs its own click.
    async passGate() {
      if (!state.student.strict || ExamGuard.sharing()) { studentNS.requestFullscreen(); return; }
      const button = el('exam-gate-button'), error = el('exam-gate-error');
      button.disabled = true;
      const problem = await ExamGuard.share();
      button.disabled = false;
      error.hidden = !problem;
      error.textContent = problem;
      if (!state.student.roomId || examPanelIsClosed()) { ExamGuard.release(); hideFullscreenGate(); return; }
      syncFullscreenEnforcement(false);
    },

    async forceSubmitAndBlock(reason) {
      clearInterval(state.student.pollInterval);
      clearInterval(state.student.timerInterval);
      state.student.ignoreFullscreenChange = true;

      // Auto save all current responses first!
      await studentNS.autoSaveAllResponses();

      // Submit the exam
      try {
        await apiCall(`/api/exam/room/${state.student.roomId}/student/${state.student.studentId}/self-kick`, 'POST', { reason });
      } catch (err) {
        console.error("Self-kick submission failed:", err);
      }

      studentNS.handleKicked(reason);
    },

    requestFullscreen() {
      if (!state.student.roomId || examPanelIsClosed()) {
        hideFullscreenGate();
        return;
      }
      const docEl = document.documentElement;
      const requestFs = docEl.requestFullscreen || docEl.mozRequestFullScreen || docEl.webkitRequestFullscreen || docEl.msRequestFullscreen;
      if (requestFs) {
        if (state.student.strict) ExamGuard.lockKeys();
        requestFs.call(docEl).then(() => {
          syncFullscreenEnforcement(false);
        }).catch(err => {
          console.error("Fullscreen request failed:", err);
          showExamAlert("Fullscreen mode is required to start the exam. Please click the button again or allow browser fullscreen permissions.", { title: 'Fullscreen Required', danger: true });
        });
      } else {
        state.student.fullscreenActive = false;
        const overlay = el('student-fullscreen-overlay');
        if (overlay) overlay.style.display = 'flex';
        showExamAlert("This browser does not support fullscreen enforcement. Please use an up-to-date browser to start the exam.", { title: 'Fullscreen Unsupported', danger: true });
      }
    },

    async _fetchExpectedPreview(questionId) {
      const pane = el('student-pane-expected');
      if (!pane) return;
      pane.innerHTML = '<span style="color:var(--text3)">// Fetching expected output preview...</span>';

      const res = await apiCall(`/api/exam/room/${state.student.roomId}/question/${questionId}/expected-preview`);
      // The student may have moved to another question while this loaded.
      const stillHere = studentNS.isCurrentQ({ id: questionId });
      if (res.status === 'ok') {
        const docs = res.preview || [];
        const count = res.docCount || 0;
        state.student.expectedPreview[questionId] = docs;
        if (!stillHere) return;
        pane.innerHTML = `
          <pre style="color:var(--text);font-size:11px;white-space:pre-wrap">${JSON.stringify(docs, null, 2)}</pre>
          <div class="exam-console-hint">// Showing first ${docs.length} of ${count} documents — full result hidden</div>
        `;
      } else {
        delete state.student.expectedPreview[questionId];
        if (stillHere) pane.innerHTML = '<span style="color:var(--text3)">// Expected output preview not available</span>';
      }
    },

    // How the submitted query was graded, above its output: green when accepted, red when wrong.
    _showQueryVerdict(verdict) {
      const box = el('student-query-verdict');
      if (!box) return;
      box.hidden = !verdict;
      if (!verdict) { box.textContent = ''; return; }
      box.className = `exam-query-result ${verdict.correct ? 'is-accepted' : 'is-wrong'}`;
      const score = verdict.score !== undefined ? `<span>Score ${escapeExamHtml(String(verdict.score))} / ${escapeExamHtml(String(verdict.marks))}</span>` : '';
      box.innerHTML = `<b>${verdict.correct ? '✓ Accepted' : '✗ Wrong answer'}</b>${score}`;
    },

    async finishExam() {
      if (window.Auth && !Auth.user) {
        Auth.require(() => ExamPortal.student.finishExam());
        return;
      }
      const modal = el('exam-confirm-submit-modal');
      if (modal) {
        state.student.ignoreFullscreenChange = true;
        const total = state.student.questions.length;
        const answered = state.student.questions.filter(q => {
          if (state.student.status[q.id] === 'submitted') return true;
          if (q.type === 'mcq') return q.isMultiSelect
            ? Array.isArray(q._studentSelectedOptions) && q._studentSelectedOptions.length > 0
            : q._studentSelectedOption !== null && q._studentSelectedOption !== undefined;
          return Boolean((q._studentDraft || '').trim() || (q._studentDrafts && Object.values(q._studentDrafts).some(value => String(value || '').trim())));
        }).length;
        const summary = el('student-submit-summary');
        if (summary) {
          summary.innerHTML = `
            <div class="exam-submit-count"><strong>${answered}</strong><span>Answered</span></div>
            <div class="exam-submit-count is-pending"><strong>${Math.max(0, total - answered)}</strong><span>Unanswered</span></div>
            <div class="exam-submit-total"><span>Total questions</span><strong>${total}</strong></div>
          `;
        }
        
        const okBtn = el('confirm-submit-ok-btn');
        if (okBtn) {
          okBtn.onclick = async (event) => {
            // Final submission must originate from this visible confirmation
            // button. Do not allow synthetic/programmatic clicks to submit an
            // assessment while the student is still working.
            if (event && event.isTrusted === false) return;
            if (state.student.finalSubmissionInFlight) return;
            state.student.finalSubmissionConfirmed = true;
            closeModal('exam-confirm-submit-modal');
            await studentNS._executeSubmission();
          };
        }
        
        const closeBtn = modal.querySelector('.modal-close-btn');
        const cancelBtn = modal.querySelector('.exam-btn-secondary');
        
        const onCancel = () => {
          state.student.ignoreFullscreenChange = false;
        };
        
        if (closeBtn) closeBtn.onclick = () => { closeModal('exam-confirm-submit-modal'); onCancel(); };
        if (cancelBtn) cancelBtn.onclick = () => { closeModal('exam-confirm-submit-modal'); onCancel(); };
        
        modal.classList.add('open');
      }
    },

    async _executeSubmission() {
      // This method is intentionally guarded: only the explicit confirmation
      // action above may finalize an exam. Timer/proctoring/autosave paths must
      // never be able to enter the final submission state.
      if (!state.student.finalSubmissionConfirmed || state.student.finalSubmissionInFlight) return;
      state.student.finalSubmissionConfirmed = false;
      state.student.finalSubmissionInFlight = true;
      state.student.ignoreFullscreenChange = true;
      const btn = el('btn-student-submit-exam');
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Submitting...';
      }

      // Auto save all responses (including current active question's draft)! What is stored is what counts, so
      // the exam is not handed in while an answer is missing.
      // An answer read when the page loaded may have been replaced since by a slow save from before the reload:
      // send what the student sees.
      Object.values(state.student.saves).forEach(save => { if (save.loaded) save.stored = null; });
      const saved = await studentNS.autoSaveAllResponses();
      const res = !saved ? { error: 'Your latest answers could not be saved, so the exam was not submitted. Your work is still here: please try again in a moment.' } : await apiCall(`/api/exam/room/${state.student.roomId}/student/${state.student.studentId}/finish`, 'POST');
      if (res.status === 'ok') {
        studentNS._lockExam();
      } else {
        showExamAlert(res.error || 'Failed to submit final exam. Please try again.', { title: 'Submission Failed', danger: true });
        restoreHandInButton();
        state.student.finalSubmissionInFlight = false;
        state.student.ignoreFullscreenChange = false;
      }
    },

    renderWorkspaceTabs(q) {
      const tabsBar = el('student-workspace-tabs');
      if (!tabsBar) return;
      // Keep the statement and editor visible together; the old file tabs
      // consume vertical space and imply a separate document workspace.
      tabsBar.innerHTML = '';
      tabsBar.style.display = 'none';
      return;
      tabsBar.style.display = 'flex';

      const activeTab = state.student.activeTab || 'readme';

      // Find code file extension name
       let codeFilename = q.type === 'sql' ? 'query.sql' : 'query.mongo';
      if (q.type === 'coding') {
        const ext = { python: 'py', cpp: 'cpp', c: 'c', java: 'java' }[q.language || 'python'] || 'py';
        const name = q.language === 'java' ? 'Solution' : 'solution';
        codeFilename = `${name}.${ext}`;
      }

      tabsBar.innerHTML = `
        <div class="workspace-tab ${activeTab === 'readme' ? 'active' : ''}" onclick="ExamPortal.student.selectWorkspaceTab('readme')">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" style="margin-right:2px"><path d="M14 2H6c-1.1 0-1.99.9-1.99 2L4 20c0 1.1.89 2 1.99 2H18c1.1 0 2-.9 2-2V8l-6-6zm2 16H8v-2h8v2zm0-4H8v-2h8v2zm-3-5V3.5L18.5 9H13z"/></svg>
          README.md
        </div>
        <div class="workspace-tab ${activeTab === 'code' ? 'active' : ''}" onclick="ExamPortal.student.selectWorkspaceTab('code')">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" style="margin-right:2px"><path d="M9.4 16.6L4.8 12l4.6-4.6L8 6l-6 6 6 6 1.4-1.4zm5.2 0l4.6-4.6-4.6-4.6L16 6l6 6-6 6-1.4-1.4z"/></svg>
          ${codeFilename}
        </div>
      `;
    },

    selectWorkspaceTab(tabId) {
      state.student.activeTab = tabId;
      const q = state.student.questions[state.student.currentQIdx];
      if (!q) return;

      studentNS.renderWorkspaceTabs(q);

      // Keep the problem statement and editor visible together, matching a
      // professional assessment workspace. The tabs remain useful as a
      // context indicator, but changing them no longer hides the statement.
      el('student-question-display').style.display = 'block';
      el('student-question-display').classList.add('workspace-readme-active');
      el('student-query-area').style.display = 'flex';
      setTimeout(() => {
        if (state.student.examEditor) state.student.examEditor.refresh();
      }, 50);
    },

    changeLanguage(newLang) {
      const q = state.student.questions[state.student.currentQIdx];
      if (!q || q.type !== 'coding') return;

      q._studentDrafts = q._studentDrafts || {};
      const currentCode = state.student.examEditor ? state.student.examEditor.getValue() : '';
      q._studentDrafts[q.language || 'python'] = currentCode;

      q.language = newLang;

      let newCode = q._studentDrafts[newLang];
      if (newCode === undefined) {
        newCode = ((q.templates && q.templates[newLang]) ? q.templates[newLang].starterCode : null) || q.starterCode || '';
      }

      let cmMode = 'python';
      if (newLang === 'cpp' || newLang === 'c') cmMode = 'text/x-c++src';
      if (newLang === 'java') cmMode = 'text/x-java';
      if (newLang === 'javascript') cmMode = 'javascript';

      const cm = state.student.examEditor;
      if (cm) {
        cm.setOption('mode', cmMode);
        cm.setValue(newCode);
        cm.clearHistory();
        setTimeout(() => cm.refresh(), 50);
      }

      studentNS.renderWorkspaceTabs(q);
    },

    // True while `q` is still the question on screen. Runs, submissions and
    // preview fetches finish asynchronously; their results are kept per
    // question but only drawn when the student is still looking at it.
    isCurrentQ(q) {
      const cur = state.student.questions[state.student.currentQIdx];
      return !!q && !!cur && cur.id === (q.id || q);
    },

    // The console belongs to one question at a time. Switching questions
    // clears every piece of console state so nothing from the previous
    // question (a coding result, a custom input, a verdict) can show up on
    // the next one.
    resetConsoleForQuestion() {
      state.student.activeConsoleTab = null;
      state.student.sampleCases = [];
      state.student.customStdin = '';
      state.student.sqlResult = null;
      state.student.lastRunOutput = null;
      state.student.hasRunOnce = false;
      state.student.runLog = [];
      renderExamRunLog();
      showExamRunLog(false);
      const results = el('student-test-results');
      if (results) { results.hidden = true; results.innerHTML = ''; }
      const panes = el('student-console-panes-box');
      if (panes) panes.style.display = 'flex';
      const tabs = el('student-console-tabs-bar');
      if (tabs) { tabs.innerHTML = ''; tabs.style.display = 'none'; tabs.style.marginLeft = '16px'; }
      const title = el('student-console-title-text');
      if (title) { title.style.display = ''; }
      const stdin = el('student-stdin-input');
      if (stdin) { stdin.value = ''; stdin.readOnly = false; stdin.style.opacity = '1'; }
      const yours = el('student-pane-yours');
      if (yours) yours.innerHTML = '<span style="color:var(--text3)">// Run a query to see output here</span>';
      const expected = el('student-pane-expected');
      if (expected) expected.innerHTML = '';
      const status = el('student-console-status');
      if (status) {
        status.textContent = '— Ready';
        status.style.color = 'var(--text3)';
        delete status.dataset.verdict;
      }
      studentNS._showQueryVerdict(null);
    },

    // Result of Run (sample cases, ungraded) or Submit (every case, graded).
    // Hidden cases only ever appear as "Hidden case N" with a verdict; their
    // details exist here only when the server chose to send them.
    _renderTestResults() {
      const box = el('student-test-results');
      const q = state.student.questions[state.student.currentQIdx];
      const tested = q && state.student.testResults && state.student.testResults[q.id];
      if (!box) return;
      if (!tested) {
        box.innerHTML = '<div class="exam-tr-empty">Run to check the sample cases, or Submit to grade every test case.</div>';
        return;
      }
      const e = escapeExamHtml;
      const graded = !!tested.graded;
      const ok = graded ? tested.verdict === 'Accepted' : tested.passed === tested.total;
      // A sample run is not a grade: its cases "match" or "don't match".
      const word = c => (graded ? c.verdict : (c.verdict === 'Accepted' ? 'Matches' : c.verdict === 'Wrong Answer' ? "Doesn't match" : c.verdict));

      // The verdict and counts appear once, in the graded header below; a
      // sample run needs none because each case carries its own mark.
      const statusEl = el('student-console-status');
      if (statusEl && !state.student.progressBarActive && !statusEl.querySelector('.run-line')) {
        statusEl.style.color = '';
        statusEl.textContent = '';   // the result below already leads with the verdict
      }

      const block = (label, value, cls = '') => `
        <div class="exam-tr-field">
          <div class="exam-tr-label">${label}</div>
          <pre class="exam-tr-pre ${cls}">${value ? e(value) : '<span class="exam-tr-none">(empty)</span>'}</pre>
        </div>`;
      const cards = tested.cases.map((c, i) => {
        const tone = c.passed ? 'is-pass' : 'is-fail';
        const titleHtml = `<span class="exam-tr-case-title">${e(c.label)}</span><span class="exam-tr-badge ${tone}">${c.passed ? '✓' : '✗'} ${e(word(c))}</span>`;
        if (c.kind !== 'sample') {
          // Hidden case: click to expand. Only what the server sent is shown.
          const d = c.detail;
          const body = d
            ? `${block('Expected output', d.expected)}${block('Your output', d.stdout, c.passed ? '' : 'is-diff')}${d.truncated ? '<div class="exam-tr-hidden-note">Long output is shortened.</div>' : ''}`
            : `<div class="exam-tr-hidden-note">${c.passed ? 'Your output matched the expected output.' : 'This hidden test case failed. Its input and expected output are not shared.'}</div>`;
          return `<details class="exam-tr-case ${tone} is-hidden" id="exam-tr-case-${i}">
            <summary class="exam-tr-case-head">${titleHtml}<span class="exam-tr-chevron" aria-hidden="true"></span></summary>
            <div class="exam-tr-hidden-body">${body}</div>
          </details>`;
        }
        return `<section class="exam-tr-case ${tone}" id="exam-tr-case-${i}">
          <header class="exam-tr-case-head">${titleHtml}</header>
          ${block('Input', c.input)}
          ${block('Expected output', c.expected)}
          ${block('Your output', c.stdout, c.passed ? '' : 'is-diff')}
          ${c.stderr ? block('Errors', c.stderr, 'is-err') : ''}
        </section>`;
      }).join('');
      const score = graded && tested.score !== undefined ? ` · Score ${tested.score} / ${tested.maxMarks}` : '';
      const head = graded ? `
        <div class="exam-tr-head">
          <span class="exam-tr-verdict ${ok ? 'is-pass' : 'is-fail'}">${e(tested.verdict)}</span>
          <span class="exam-tr-meta">${tested.passed}/${tested.total} passed${score}${tested.runtimeMs ? ` · ${tested.runtimeMs} ms` : ''}</span>
        </div>` : '';
      box.innerHTML = `
        ${head}
        ${tested.error ? `<pre class="exam-tr-pre is-err exam-tr-shared-error">${e(tested.error)}</pre>` : ''}
        <div class="exam-tr-cases">${cards}</div>`;
    },

    initConsoleTabs(q) {
      if (!q) {
        q = state.student.questions[state.student.currentQIdx];
      }
      if (!q || q.type !== 'coding') return;

      // Only explicitly marked sample cases are exposed in the student UI.
      // Never fall back to the first hidden cases: their inputs must remain
      // undisclosed until an authenticated submission is being prepared.
      const sampleCases = (q.testCases || []).filter(tc => tc.isSample);
      state.student.sampleCases = sampleCases;

      const tabsBar = el('student-console-tabs-bar');
      if (tabsBar) {
        const tested = state.student.testResults && state.student.testResults[q.id];
        let tabsHtml = tested
          ? `<div class="console-tabbar-item" id="c-tab-result" onclick="ExamPortal.student.selectConsoleTab('result')" style="display:flex;align-items:center">Test Result</div>`
          : '';
        sampleCases.forEach((tc, i) => {
          const cached = state.student.runResults && state.student.runResults[`${q.id}-case-${i}`];
          let statusBadge = '';
          if (cached) {
            const expected = (tc.expectedOutput || '').trim();
            const actual = (cached.stdout || '').trim();
            const exitCode = cached.code !== undefined ? cached.code : 0;
            const isError = isExecutionFailure(cached);

            const actualLines = actual.split('\n').map(l => l.trim()).filter(Boolean);
            const expectedLines = expected.split('\n').map(l => l.trim()).filter(Boolean);
            const matched = (actualLines.join('\n') === expectedLines.join('\n')) && !isError;

            statusBadge = matched 
              ? '<span style="color:var(--green3);margin-left:6px;font-size:10px;font-weight:bold">✓</span>' 
              : '<span style="color:var(--red);margin-left:6px;font-size:10px;font-weight:bold">✗</span>';
          }

          tabsHtml += `<div class="console-tabbar-item" id="c-tab-case-${i}" onclick="ExamPortal.student.selectConsoleTab('case-${i}')" style="display:flex;align-items:center">Case ${i+1}${statusBadge}</div>`;
        });

        const customCached = state.student.runResults && state.student.runResults[`${q.id}-custom`];
        let customBadge = '';
        if (customCached) {
          const customExitCode = customCached.code !== undefined ? customCached.code : 0;
          const customIsError = isExecutionFailure(customCached);
          customBadge = customIsError
            ? '<span style="color:var(--red);margin-left:6px;font-size:10px;font-weight:bold">✗</span>'
            : '<span style="color:var(--green3);margin-left:6px;font-size:10px;font-weight:bold">✓</span>';
        }

        tabsHtml += `<div class="console-tabbar-item" id="c-tab-custom" onclick="ExamPortal.student.selectConsoleTab('custom')" style="display:flex;align-items:center">Custom Input${customBadge}</div>`;
        tabsBar.innerHTML = tabsHtml;
      }

      // Land on a tab that exists for this question: the graded/sample result
      // when there is one, otherwise the first sample case (or custom input).
      const hasResult = !!(state.student.testResults && state.student.testResults[q.id]);
      const fallback = hasResult ? 'result' : (sampleCases.length > 0 ? 'case-0' : 'custom');
      let defaultTab = state.student.activeConsoleTab || fallback;
      if (defaultTab === 'result' && !hasResult) defaultTab = fallback;
      if (defaultTab.startsWith('case-') && !sampleCases[parseInt(defaultTab.split('-')[1], 10)]) defaultTab = fallback;
      studentNS.selectConsoleTab(defaultTab);
    },

    selectConsoleTab(tabId) {
      state.student.activeConsoleTab = tabId;
      showExamRunLog(false);   // it would cover the tab

      document.querySelectorAll('.console-tabbar-item').forEach(el => el.classList.remove('active'));
      const tabEl = el(`c-tab-${tabId}`);
      if (tabEl) tabEl.classList.add('active');

      // "Test Result" uses the whole console; other tabs use the two panes.
      const resultsBox = el('student-test-results');
      const panesBox = el('student-console-panes-box');
      const showResults = tabId === 'result';
      if (resultsBox) resultsBox.hidden = !showResults;
      if (panesBox) panesBox.style.display = showResults ? 'none' : 'flex';
      if (showResults) {
        studentNS._renderTestResults();
        return;
      }

      const stdinArea = el('student-stdin-input');
      const outputArea = el('student-pane-expected');

      if (stdinArea) {
        stdinArea.style.display = 'block';
        if (!stdinArea._boundOninput) {
          stdinArea._boundOninput = true;
          stdinArea.addEventListener('input', (e) => {
            if (state.student.activeConsoleTab === 'custom') {
              state.student.customStdin = e.target.value;
            }
          });
        }
      }
      const yoursPane = el('student-pane-yours');
      if (yoursPane) yoursPane.style.display = 'none';

      if (outputArea) outputArea.style.display = 'block';

      const leftH = el('student-pane-left-title');
      if (leftH) leftH.textContent = tabId.startsWith('case-') ? 'Sample Input' : 'Custom Input (stdin)';
      const rightH = el('student-pane-right-title');
      if (rightH) rightH.textContent = 'Console Output';

      if (tabId.startsWith('case-')) {
        const idx = parseInt(tabId.split('-')[1]);
        const tc = state.student.sampleCases[idx];
        if (tc && stdinArea) {
          stdinArea.value = tc.input || '';
          stdinArea.readOnly = true;
          stdinArea.style.opacity = '0.8';
        }
      } else {
        if (stdinArea) {
          stdinArea.readOnly = false;
          stdinArea.style.opacity = '1';
          stdinArea.value = state.student.customStdin || '';
        }
      }

      const q = state.student.questions[state.student.currentQIdx];
      if (!q) return;

      const cmt = langCommentPrefix(q.language || 'python');

      const cached = state.student.runResults && state.student.runResults[`${q.id}-${tabId}`];
      
      const statusEl = el('student-console-status');
      if (statusEl && !statusEl.querySelector('.run-line')) {   // the last run's line stays until the next one
        if (cached) {
          if (tabId.startsWith('case-')) {
            const idx = parseInt(tabId.split('-')[1]);
            const tc = state.student.sampleCases[idx];
            const expected = tc ? (tc.expectedOutput || '').trim() : '';
            const actual = (cached.stdout || '').trim();
            const exitCode = cached.code !== undefined ? cached.code : 0;
            const isError = isExecutionFailure(cached);

            const actualLines = actual.split('\n').map(l => l.trim()).filter(Boolean);
            const expectedLines = expected.split('\n').map(l => l.trim()).filter(Boolean);
            const matched = (actualLines.join('\n') === expectedLines.join('\n')) && !isError;

            let resultTitle = '';
            let resultColor = '';
            if (isError) {
              resultTitle = cached.stderr.includes('compile') ? 'Compilation Error' : 'Runtime Error';
              resultColor = 'var(--red)';
            } else {
              resultTitle = matched ? 'Accepted' : 'Wrong Answer';
              resultColor = matched ? 'var(--green3)' : 'var(--red)';
            }

            const verdictClass = isError ? 'error' : matched ? 'accepted' : 'wrong';
            statusEl.innerHTML = `— <span class="exam-verdict exam-verdict-${verdictClass}">${resultTitle}</span>`;
            statusEl.style.color = '';
          } else {
            if (cached.customVerdict) {
              const accepted = cached.customVerdict === 'accepted';
              const verdictClass = accepted ? 'accepted' : 'wrong';
              const title = accepted ? 'Accepted' : (cached.customVerdict === 'runtime_error' ? 'Runtime Error' : 'Wrong Answer');
              statusEl.innerHTML = `— <span class="exam-verdict exam-verdict-${verdictClass}">${title}</span>`;
              statusEl.style.color = '';
            } else {
              const exitCode = cached.code !== undefined ? cached.code : 0;
              const isError = isExecutionFailure(cached);
              statusEl.textContent = `— Exit Code: ${exitCode}`;
              statusEl.style.color = isError ? 'var(--red)' : 'var(--text3)';
            }
          }
        } else {
          statusEl.textContent = '';
        }
      }

      if (cached) {
        studentNS.renderRunResult(cached, tabId);
      } else {
        if (outputArea) {
          if (tabId.startsWith('case-')) {
            const idx = parseInt(tabId.split('-')[1]);
            const tc = state.student.sampleCases[idx];
            const expected = tc ? (tc.expectedOutput || '').trim() : '';
            outputArea.innerHTML = `
              <div class="exam-console-preview-label">Expected output</div>
              <pre class="exam-console-preview-value">${expected || `${cmt} No expected output configured`}</pre>
              <div class="exam-console-hint">${cmt} Run the sample to compare your output</div>
            `;
          } else {
            outputArea.innerHTML = `<span style="color:var(--text3)">${cmt} Run the program to see console output</span>`;
          }
        }
      }
    },

    renderRunResult(res, tabId) {
      const outputArea = el('student-pane-expected');
      if (!outputArea) return;

      const curQ = state.student.questions[state.student.currentQIdx];
      const cmt = langCommentPrefix((curQ && curQ.language) || 'python');

      const stderr = (res.stderr || '').trim();
      const stdout = (res.stdout || '').trim();
      const exitCode = res.code !== undefined ? res.code : 0;
      const isError = isExecutionFailure(res);

      if (tabId.startsWith('case-')) {
        const idx = parseInt(tabId.split('-')[1]);
        const tc = state.student.sampleCases[idx];
        const expected = tc ? (tc.expectedOutput || '').trim() : '';

        const actualLines = stdout.split('\n').map(l => l.trim()).filter(Boolean);
        const expectedLines = expected.split('\n').map(l => l.trim()).filter(Boolean);
        const matched = (actualLines.join('\n') === expectedLines.join('\n')) && !isError;

        let resultTitle = '';
        let resultColor = '';
        if (isError) {
          resultTitle = stderr.includes('compile') ? 'Compilation Error' : 'Runtime Error';
          resultColor = 'var(--red)';
        } else {
          resultTitle = matched ? 'Accepted' : 'Wrong Answer';
          resultColor = matched ? 'var(--green3)' : 'var(--red)';
        }

        outputArea.innerHTML = `
          <div style="color:${resultColor};font-weight:bold;margin-bottom:8px;font-size:12px;text-transform:uppercase">${resultTitle}</div>
          
          ${isError ? `
            <div style="margin-bottom:12px;border:1px solid var(--red);border-radius:4px;background:rgba(239, 68, 68, 0.08);padding:10px;overflow-x:auto">
              <div style="color:var(--red);font-weight:700;font-size:10px;margin-bottom:4px;text-transform:uppercase">Error Output:</div>
              <pre style="color:#fca5a5;font-family:monospace;white-space:pre-wrap;font-size:11px;margin:0">${escapeExamHtml(stderr)}</pre>
            </div>
          ` : ''}

          <div style="margin-bottom:6px"><strong>Expected Output:</strong><pre style="background:var(--bg3);padding:6px;border-radius:4px;font-family:monospace;margin:4px 0">${escapeExamHtml(expected || `${cmt} No output`)}</pre></div>
          <div style="margin-bottom:6px"><strong>Your Output:</strong><pre style="background:var(--bg3);padding:6px;border-radius:4px;font-family:monospace;margin:4px 0;color:${isError ? 'var(--red)' : matched ? 'var(--green2)' : 'var(--red)'}">${escapeExamHtml(stdout || `${cmt} No output`)}</pre></div>
        `;
      } else {
        if (res.customVerdict) {
          const accepted = res.customVerdict === 'accepted';
          const title = accepted ? 'Accepted' : (res.customVerdict === 'runtime_error' ? 'Runtime Error' : 'Wrong Answer');
          const color = accepted ? 'var(--green3)' : 'var(--red)';
          outputArea.innerHTML = `
            <div style="color:${color};font-weight:bold;margin-bottom:8px;font-size:12px;text-transform:uppercase">${title}</div>
            <div style="margin-bottom:6px"><strong>Reference output:</strong><pre style="background:var(--bg3);padding:6px;border-radius:4px;font-family:monospace;margin:4px 0;white-space:pre-wrap">${escapeExamHtml(res.expectedOutput || `${cmt} No output`)}</pre></div>
            <div style="margin-bottom:6px"><strong>Your output:</strong><pre style="background:var(--bg3);padding:6px;border-radius:4px;font-family:monospace;margin:4px 0;white-space:pre-wrap;color:${color}">${escapeExamHtml(stdout || `${cmt} No output`)}</pre></div>
          `;
          return;
        }
        if (isError) {
          outputArea.innerHTML = `
            <div style="color:var(--red);font-weight:bold;margin-bottom:8px;font-size:12px;text-transform:uppercase">Execution Error</div>
            <div style="margin-bottom:12px;border:1px solid var(--red);border-radius:4px;background:rgba(239, 68, 68, 0.08);padding:10px;overflow-x:auto">
              <div style="color:var(--red);font-weight:700;font-size:10px;margin-bottom:4px;text-transform:uppercase">Error Output:</div>
              <pre style="color:#fca5a5;font-family:monospace;white-space:pre-wrap;font-size:11px;margin:0">${escapeExamHtml(stderr)}</pre>
            </div>
            ${stdout ? `<div><strong>Stdout:</strong><pre style="background:var(--bg3);padding:6px;border-radius:4px;font-family:monospace;margin:4px 0">${escapeExamHtml(stdout)}</pre></div>` : ''}
          `;
        } else {
          outputArea.innerHTML = `
            <div style="margin-bottom:6px"><strong>Stdout:</strong><pre style="background:var(--bg3);padding:6px;border-radius:4px;font-family:monospace;margin:4px 0">${escapeExamHtml(stdout || `${cmt} No output`)}</pre></div>
          `;
        }
      }
    },

    updateEditorSettings() {
      const fontEl = el('editor-font-family');
      const sizeEl = el('editor-font-size');
      const themeEl = el('editor-theme');
      if (!fontEl || !sizeEl || !themeEl) return;

      const font = fontEl.value;
      const size = sizeEl.value;
      const theme = themeEl.value;

      // Keep the exam controls and the normal workspace settings in sync.
      // This also means a preference chosen in the main Settings dialog is
      // reflected by the exam editor on its next refresh.
      const numericSize = parseInt(size, 10);
      if (window.S && S.settings && font) {
        S.settings.fontFamily = font;
        if (Number.isFinite(numericSize)) {
          S.settings.fontSizeVal = numericSize;
          S.settings.fontSizeUnit = 'px';
          S.settings.fontSize = `${numericSize}px`;
        }
        try { localStorage.setItem(accountStorageKey('mongosandbox_settings'), JSON.stringify(S.settings)); } catch (err) { /* storage unavailable */ }
      }

      try {
        localStorage.setItem('codexa.editor.font', font);
        localStorage.setItem('codexa.editor.fontSize', size);
        localStorage.setItem('codexa.editor.theme', theme);
      } catch (err) { /* storage unavailable */ }

      const cm = state.student.examEditor;
      if (cm) {
        const wrapper = cm.getWrapperElement();
        wrapper.className = wrapper.className.replace(/\bcm-theme-\S+/g, '');
        wrapper.classList.add(`cm-theme-${theme}`);
        studentNS._applyEditorTypography(cm, font, size);
        wrapper.dataset.editorFont = font;
        wrapper.dataset.editorFontSize = size;
        cm.refresh();
      }
    },

    // Font settings go into one stylesheet (not inline styles), so they also
    // apply to lines CodeMirror renders later, and its selectors outrank the
    // workspace's global editor font rule.
    _applyEditorTypography(cm, font, size) {
      if (!cm) return;
      const safeFont = String(font || 'Consolas').replace(/[;{}<>]/g, '');
      const safeSize = /^\d{1,2}px$/.test(String(size)) ? size : '13px';
      let styleEl = el('exam-editor-typography');
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = 'exam-editor-typography';
      }
      document.body.appendChild(styleEl); // keep it last in the cascade
      const scope = 'html body #exam-student-exam-panel .exam-editor-wrap .CodeMirror';
      styleEl.textContent = `
        ${scope}, ${scope} pre, ${scope} pre.CodeMirror-line, ${scope} pre.CodeMirror-line-like,
        ${scope} .CodeMirror-lines, ${scope} .CodeMirror-code, ${scope} .CodeMirror-line span,
        ${scope} .CodeMirror-linenumber, ${scope} .CodeMirror-hints {
          font-family: ${safeFont}, 'JetBrains Mono', monospace !important;
          font-size: ${safeSize} !important;
        }`;
      const wrapper = cm.getWrapperElement();
      wrapper.dataset.editorFont = font;
      wrapper.dataset.editorFontSize = size;
    },

    applySharedEditorSettings() {
      const cm = state.student.examEditor;
      const settings = window.S && S.settings;
      if (!cm || !settings) return;

      const fontEl = el('editor-font-family');
      const sizeEl = el('editor-font-size');
      if (fontEl && settings.fontFamily) fontEl.value = settings.fontFamily;
      if (sizeEl && settings.fontSizeVal) {
        const preferred = `${settings.fontSizeVal}${settings.fontSizeUnit || 'px'}`;
        const option = [...sizeEl.options].find(item => item.value === preferred);
        if (option) sizeEl.value = preferred;
      }
      studentNS.updateEditorSettings();
    },

    loadEditorSettings() {
      const fontEl = el('editor-font-family');
      const sizeEl = el('editor-font-size');
      const themeEl = el('editor-theme');
      if (!fontEl || !sizeEl || !themeEl) return;
      try {
        // Prefer the canonical normal-workspace preference so opening an exam
        // never resets the exam editor back to its own control defaults.
        const sharedSettings = window.S && S.settings ? S.settings : {};
        const font = sharedSettings.fontFamily || localStorage.getItem('codexa.editor.font');
        const sharedSize = sharedSettings.fontSizeVal && sharedSettings.fontSizeUnit
          ? `${sharedSettings.fontSizeVal}${sharedSettings.fontSizeUnit}`
          : '';
        const size = sharedSize || localStorage.getItem('codexa.editor.fontSize');
        const theme = localStorage.getItem('codexa.editor.theme');
        if (font) {
          const normalizeFont = value => String(value).split(',')[0].trim().replace(/^['"]|['"]$/g, '').toLowerCase();
          let match = [...fontEl.options].find(o => normalizeFont(o.value) === normalizeFont(font));
          if (!match) {
            match = document.createElement('option');
            match.value = font;
            match.textContent = normalizeFont(font).replace(/\b\w/g, char => char.toUpperCase());
            fontEl.appendChild(match);
          }
          fontEl.value = match.value;
        }
        if (size) {
          let match = [...sizeEl.options].find(o => o.value === size);
          if (!match) {
            match = document.createElement('option');
            match.value = size;
            match.textContent = size;
            sizeEl.appendChild(match);
          }
          sizeEl.value = size;
        }
        if (theme && [...themeEl.options].some(o => o.value === theme)) themeEl.value = theme;
      } catch (err) { /* storage unavailable */ }
    },

    toggleEditorSettingsPopover(event) {
      if (event) {
        event.stopPropagation();
      }
      const popover = el('editor-settings-popover');
      const button = el('editor-settings-btn');
      if (!popover) return;
      const opening = popover.style.display === 'none';
      popover.style.display = opening ? 'flex' : 'none';
      if (button) button.setAttribute('aria-expanded', opening ? 'true' : 'false');
      if (!opening) return;
      studentNS.loadEditorSettings();
      // Clicks inside the popover (the dropdowns) keep it open; a click
      // anywhere else or Escape closes it.
      const close = () => {
        popover.style.display = 'none';
        if (button) button.setAttribute('aria-expanded', 'false');
        document.removeEventListener('mousedown', onOutside, true);
        document.removeEventListener('keydown', onKey, true);
      };
      const onOutside = e => {
        if (!popover.contains(e.target) && !(button && button.contains(e.target))) close();
      };
      const onKey = e => { if (e.key === 'Escape') { close(); if (button) button.focus(); } };
      document.addEventListener('mousedown', onOutside, true);
      document.addEventListener('keydown', onKey, true);
    },

    _lockExam() {
      ExamGuard.release();
      state.student.ignoreFullscreenChange = true;
      // Lock editor
      if (state.student.examEditor) {
        state.student.examEditor.setOption('readOnly', 'nocursor');
      }
      // Redirect to thank you card panel
      showPanel('exam-thankyou-panel');
    },
  }; // end student namespace
  window.addEventListener('pagehide', () => studentNS._saveBeforeLeaving());

  // ── Public API ─────────────────────────────────────────────────────────────
  // ── Drag Resizers Initializer ──────────────────────────────────────────────
  function initResizers() {
    initVerticalResizer('resizer-mentor-left', '.exam-dash-left', 180, 500);
    initVerticalResizer('resizer-mentor-qlist', '#mentor-pane-questions .exam-qlist', 180, 560);
    initDescriptionResizer('resizer-student-description');
    initHorizontalResizer('resizer-student-console', '.exam-student-console', 100, 600);
    initPaneSplitter('resizer-student-panes', 'box-pane-left', 'box-pane-right');
    
    // Mentor submission panels
    initVerticalResizer('resizer-mentor-sub-qnav', '#exam-mentor-submission-panel .exam-qnav', 180, 500);
    initMentorSubSplitter('resizer-mentor-sub-console', 'mentor-sub-question-display');
  }

  function initVerticalResizer(handleId, leftElSelector, minWidth, maxWidth) {
    const handle = el(handleId);
    if (!handle) return;
    let startX, startWidth;

    const onMouseMove = (e) => {
      const leftEl = document.querySelector(leftElSelector);
      if (!leftEl) return;
      const dx = e.clientX - startX;
      const newWidth = Math.min(Math.max(startWidth + dx, minWidth), maxWidth);
      leftEl.style.width = newWidth + 'px';
    };

    const onMouseUp = () => {
      handle.classList.remove('dragging');
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      document.body.style.userSelect = '';
      window.dispatchEvent(new Event('resize'));  // CodeMirror editors re-measure
    };

    handle.addEventListener('mousedown', (e) => {
      e.preventDefault();
      document.body.style.userSelect = 'none';
      const leftEl = document.querySelector(leftElSelector);
      if (!leftEl) return;
      startX = e.clientX;
      startWidth = leftEl.getBoundingClientRect().width;
      handle.classList.add('dragging');
      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
    });
  }

  function initDescriptionResizer(handleId) {
    const handle = el(handleId);
    if (!handle) return;
    let startX;
    let startLeft;

    const onMouseMove = (event) => {
      const grid = handle.parentElement;
      if (!grid) return;
      const delta = event.clientX - startX;
      const total = grid.getBoundingClientRect().width;
      const left = Math.max(280, Math.min(total - 500, startLeft + delta));
      const right = Math.max(420, total - left - 1);
      grid.style.gridTemplateColumns = `${left}px 1px ${right}px`;
    };

    const onMouseUp = () => {
      handle.classList.remove('dragging');
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
    };

    handle.addEventListener('mousedown', (event) => {
      const grid = handle.parentElement;
      const columns = grid ? getComputedStyle(grid).gridTemplateColumns.split(' ') : [];
      if (!grid || columns.length < 3) return;
      startX = event.clientX;
      startLeft = parseFloat(columns[0]) || grid.getBoundingClientRect().width * 0.45;
      handle.classList.add('dragging');
      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
    });
  }

  function initHorizontalResizer(handleId, bottomElSelector, minHeight, maxHeight) {
    const handle = el(handleId);
    if (!handle) return;
    let startY, startHeight;

    const onMouseMove = (e) => {
      const bottomEl = document.querySelector(bottomElSelector);
      if (!bottomEl) return;
      const dy = startY - e.clientY;
      const newHeight = Math.min(Math.max(startHeight + dy, minHeight), maxHeight);
      bottomEl.style.setProperty('height', newHeight + 'px', 'important');
      bottomEl.style.setProperty('flex', '0 0 auto', 'important');
    };

    const onMouseUp = () => {
      handle.classList.remove('dragging');
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
    };

    handle.addEventListener('mousedown', (e) => {
      const bottomEl = document.querySelector(bottomElSelector);
      if (!bottomEl) return;
      startY = e.clientY;
      startHeight = bottomEl.getBoundingClientRect().height;
      handle.classList.add('dragging');
      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
    });
  }

  function initPaneSplitter(handleId, leftBoxId, rightBoxId) {
    const handle = el(handleId);
    if (!handle) return;
    let startX, startLeftFlex, startRightFlex;

    const onMouseMove = (e) => {
      const leftBox = el(leftBoxId);
      const rightBox = el(rightBoxId);
      const container = handle.parentElement;
      if (!leftBox || !rightBox || !container) return;
      const dx = e.clientX - startX;
      const containerWidth = container.getBoundingClientRect().width;
      const deltaRatio = dx / containerWidth;
      const newLeftFlex = Math.max(0.1, Math.min(0.9, startLeftFlex + deltaRatio));
      const newRightFlex = Math.max(0.1, Math.min(0.9, startRightFlex - deltaRatio));
      leftBox.style.flex = newLeftFlex;
      rightBox.style.flex = newRightFlex;
    };

    const onMouseUp = () => {
      handle.classList.remove('dragging');
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
    };

    handle.addEventListener('mousedown', (e) => {
      const leftBox = el(leftBoxId);
      const rightBox = el(rightBoxId);
      if (!leftBox || !rightBox) return;
      startX = e.clientX;
      const leftW = leftBox.getBoundingClientRect().width;
      const rightW = rightBox.getBoundingClientRect().width;
      const total = leftW + rightW;
      startLeftFlex = leftW / total;
      startRightFlex = rightW / total;
      handle.classList.add('dragging');
      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
    });
  }

  function initMentorSubSplitter(handleId, topBoxId) {
    const handle = el(handleId);
    if (!handle) return;
    let startY, startTopFlex, startBottomFlex, activeBottomBox;

    const onMouseMove = (e) => {
      const topBox = el(topBoxId);
      const bottomBox = activeBottomBox;
      const container = handle.parentElement;
      if (!topBox || !bottomBox || !container) return;
      const dy = e.clientY - startY;
      const containerHeight = container.getBoundingClientRect().height;
      const deltaRatio = dy / containerHeight;
      const newTopFlex = Math.max(0.1, Math.min(0.9, startTopFlex + deltaRatio));
      const newBottomFlex = Math.max(0.1, Math.min(0.9, startBottomFlex - deltaRatio));
      topBox.style.flex = newTopFlex;
      bottomBox.style.flex = newBottomFlex;
    };

    const onMouseUp = () => {
      handle.classList.remove('dragging');
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
    };

    handle.addEventListener('mousedown', (e) => {
      const topBox = el(topBoxId);
      let bottomBox = el('mentor-sub-query-area');
      if (bottomBox && bottomBox.style.display === 'none') {
        bottomBox = el('mentor-sub-mcq-area');
      }
      if (!topBox || !bottomBox || bottomBox.style.display === 'none') return;

      activeBottomBox = bottomBox;
      startY = e.clientY;
      const topH = topBox.getBoundingClientRect().height;
      const bottomH = bottomBox.getBoundingClientRect().height;
      const total = topH + bottomH;
      startTopFlex = topH / (total || 1);
      startBottomFlex = bottomH / (total || 1);
      handle.classList.add('dragging');
      document.addEventListener('mousemove', onMouseMove);
      document.addEventListener('mouseup', onMouseUp);
    });
  }

  // ── PROCTORING EVENT HANDLERS ────────────────────────────────────────────────
  function isDocumentFullscreen() {
    return !!(document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement || document.msFullscreenElement);
  }

  function hideFullscreenGate() {
    const overlay = el('student-fullscreen-overlay');
    if (overlay) overlay.style.display = 'none';
  }

  // The gate over the exam: share the screen (strict proctoring), enter fullscreen, or "ended" after a violation.
  function showGate() {
    const overlay = el('student-fullscreen-overlay');
    if (!overlay) return;
    const { strict, strictStopped } = state.student;
    const shared = strict && ExamGuard.sharing();
    const stage = strictStopped ? 'ended' : strict && !shared ? 'share' : 'fullscreen';
    const exits = Number(state.student.maxFullscreenExits) || 5;
    const [title, text, button] = {
      ended: ['Your exam has ended', 'Strict proctoring noticed a violation. Your answers are being saved and your mentor is being told. Keep this page open.', ''],
      share: ['Share your screen', 'Choose “Entire screen” in the next window. Your mentor only receives a picture of it if a rule is broken.', 'Share entire screen'],
      fullscreen: ['Enter fullscreen', strict ? 'If the browser shows a bar saying that it shares your screen, press Hide on it first. The rules apply from the next click.'
        : `This exam runs in fullscreen. Each time you leave it is recorded, and after ${exits} exits you are blocked.`, 'Enter fullscreen and begin'],
    }[stage];
    setText(el('exam-gate-room'), (el('student-exam-room-title') || {}).textContent || 'Exam');
    setText(el('exam-gate-state'), stage === 'ended' ? 'Ended' : 'Setup');
    setText(el('exam-gate-title'), title);
    setText(el('exam-gate-text'), text);
    setText(el('exam-gate-button'), button);
    setText(el('exam-gate-foot'), stage === 'ended' ? 'Reporting to your mentor' : strict ? 'Strict proctoring' : 'Fullscreen required');
    el('exam-gate-button').hidden = !button;
    el('exam-gate-steps').hidden = !strict || strictStopped;
    if (stage !== 'share') el('exam-gate-error').hidden = true;
    if (overlay.dataset.stage !== stage + !!strict) {
      overlay.dataset.stage = stage + !!strict;
      const step = (number, name, done, now) => `<li class="${done ? 'is-done' : now ? 'is-now' : ''}"${now ? ' aria-current="step"' : ''}><i>${number}</i><b>${name}</b><span>${done ? 'Done' : now ? 'Now' : 'Next'}</span></li>`;
      el('exam-gate-steps').innerHTML = step(1, 'Share your entire screen', shared, !shared) + step(2, 'Enter fullscreen', false, shared);
      const list = (name, items) => `<section><h2>${name}</h2><ul class="ewr-rules">${items.map(item => `<li>${item}</li>`).join('')}</ul></section>`;
      el('exam-gate-side').innerHTML = strict
        ? list('Close before you begin', ['Screenshot and screen recording tools', 'Remote access and screen sharing programs', 'AI assistants and overlays', 'Chat programs and notifications'])
          + list('Ends your exam at once', ['Switching to another tab or window', 'Taking a screenshot', 'Opening anything over the exam', 'Stopping the screen share', 'Connecting another display'])
        : list('During the exam', ['Your answers are saved as you work.', 'A reload continues where you left off.']);
    }
    if (overlay.style.display !== 'flex') overlay.style.display = 'flex';
  }

  // A violation that is not reported yet survives a closed or reloaded page.
  const STRICT_STOP_KEY = 'codeleaf.exam.strictStop';
  function saveStrictStop(roomId, studentId, kind) {
    try { localStorage.setItem(STRICT_STOP_KEY, JSON.stringify({ roomId, studentId, kind })); } catch (e) { /* storage unavailable */ }
  }
  function loadStrictStop(roomId, studentId) {
    try {
      const stop = JSON.parse(localStorage.getItem(STRICT_STOP_KEY) || 'null');
      return stop && stop.roomId === roomId && stop.studentId === studentId ? stop.kind : '';
    } catch (e) { return ''; }
  }
  function clearStrictStop() {
    try { localStorage.removeItem(STRICT_STOP_KEY); } catch (e) { /* storage unavailable */ }
  }

  async function sendEvidence(roomId, studentId, name, image) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const form = new FormData();
      form.append('scopeKind', 'proctoring');
      form.append('scopeId', `${String(roomId).replace(/\D/g, '')}:${studentId}`);
      form.append('file', image, name);
      try {
        const res = await fetch('/api/v1/media', { method: 'POST', body: form });
        if (res.ok || (res.status >= 400 && res.status < 500 && res.status !== 429)) return;
      } catch (e) { /* offline: try again */ }
      await new Promise(resolve => setTimeout(resolve, 2000 * (attempt + 1)));
    }
  }

  function examPanelIsClosed() {
    return ['exam-student-kicked-panel', 'exam-thankyou-panel'].some(id => {
      const panel = el(id);
      return panel && panel.classList.contains('active');
    });
  }

  function syncFullscreenEnforcement(initialCheck) {
    if (!state.student.roomId || !state.student.fullscreenMode || state.student.blockedPending || examPanelIsClosed()) {
      hideFullscreenGate();
      return;
    }
    if (state.student.strictStopped || (state.student.strict && !ExamGuard.sharing() && !ExamGuard.armed)) {
      showGate();
      return;
    }
    const isFs = isDocumentFullscreen();
    if (isFs) {
      if (state.student.strict) ExamGuard.arm((kind, shots) => studentNS.stopForViolation(kind, shots));
      state.student.fullscreenActive = true;
      state.student.fullscreenWarningOpen = false;
      const overlay = el('student-fullscreen-overlay');
      if (overlay) overlay.style.display = 'none';
      return;
    }

    // Keep the entry gate visible whenever the exam has not successfully
    // entered fullscreen yet. This closes the gap where a rejected/unsupported
    // request could leave the exam usable in a normal browser window.
    if (!state.student.fullscreenActive) {
      showGate();
      return;
    }

    handleFullscreenChange();
  }

  async function handleFullscreenChange() {
    if (!state.student.roomId || !state.student.fullscreenMode || state.student.strictStopped) return;
    if (state.student.strict && !ExamGuard.armed) {   // not begun yet
      state.student.fullscreenActive = false;
      syncFullscreenEnforcement(false);
      return;
    }

    const isFs = isDocumentFullscreen();
    if (isFs) {
      state.student.fullscreenActive = true;
      state.student.fullscreenWarningOpen = false;
      return;
    }
    if (!isFs) {
      // Exited fullscreen!
      // Fullscreen enforcement starts with an entry overlay. That initial
      // non-fullscreen state is not an exit and must not trigger a warning.
      if (!state.student.fullscreenActive) return;
      state.student.fullscreenActive = false;
      if (state.student.ignoreFullscreenChange) {
        return;
      }
      const panelKicked = el('exam-student-kicked-panel');
      const kickedActive = panelKicked ? panelKicked.classList.contains('active') : false;
      const panelThankYou = el('exam-thankyou-panel');
      const thankYouActive = panelThankYou ? panelThankYou.classList.contains('active') : false;
      if (kickedActive || thankYouActive) {
        return;
      }

      // Browsers can emit fullscreenchange and a vendor-prefixed event for
      // the same transition. Keep one acknowledgement modal per exit.
      if (state.student.fullscreenWarningOpen) return;
      state.student.fullscreenWarningOpen = true;

      state.student.fullscreenExitCount = (state.student.fullscreenExitCount || 0) + 1;
      const limit = state.student.maxFullscreenExits || 5;

      state.student.blockedPending = true;   // keep the gate down until the server answers
      let violation;
      try {
        violation = await studentNS.reportFlaggedViolation('fullscreen_exit');
      } finally {
        state.student.blockedPending = false;
      }
      if (violation && violation.status === 'ok') {
        state.student.fullscreenExitCount = Number(violation.fullscreenExits || state.student.fullscreenExitCount);
        state.student.maxFullscreenExits = Number(violation.fullscreenLimit || limit);
        if (violation.blocked) {
          clearInterval(state.student.pollInterval);
          clearInterval(state.student.timerInterval);
          studentNS.handleKicked(violation.blockedReason || `Fullscreen exit limit reached (${state.student.maxFullscreenExits}).`);
          return;
        }
      } else if (state.student.fullscreenExitCount >= limit) {
        studentNS.forceSubmitAndBlock(`You crossed the fullscreen exits threshold (${state.student.fullscreenExitCount}/${limit}). Your assessment has been auto-submitted and access has been terminated.`);
        return;
      }

      if (state.student.fullscreenExitCount >= state.student.maxFullscreenExits) {
        studentNS.forceSubmitAndBlock(`You crossed the fullscreen exits threshold (${state.student.fullscreenExitCount}/${state.student.maxFullscreenExits}). Your assessment has been auto-submitted and access has been terminated.`);
      } else {
        // Themed acknowledgement modal (blocks the whole screen until the student returns)
        showExamModal({
          title: 'Access Terminated',
          message: `You exited fullscreen mode! Exit ${state.student.fullscreenExitCount} of ${state.student.maxFullscreenExits}. You must return to fullscreen immediately or your access will be terminated.`,
          danger: true,
          buttons: [{ label: 'Return to Fullscreen', value: true, danger: true }],
        }).then(() => studentNS.requestFullscreen());
      }
    }
  }

  function handleCopy(e) {
    if (!state.student.roomId) return;
    
    // Check if the copy is coming from a CodeMirror instance (or editor wrapper)
    const activeEl = document.activeElement;
    const insideEditor = activeEl && (activeEl.closest('.CodeMirror') || activeEl.closest('.cm-editor'));
    
    if (insideEditor) {
      const text = window.getSelection().toString() || 
                   (state.student.examEditor && state.student.examEditor.getSelection()) || "";
      if (text) {
        state.student.lastInternalCopiedText = text;
        state.student.copiedFromEditor = true;
      }
    } else {
      state.student.lastInternalCopiedText = "";
      state.student.copiedFromEditor = false;
    }
  }

  function handlePaste(e) {
    if (state.student.roomId && state.student.blockCopyPaste) {
      const pastedText = (e.clipboardData || window.clipboardData).getData('text') || "";
      const cleanPasted = pastedText.replace(/\r/g, '').trim();
      const cleanInternal = (state.student.lastInternalCopiedText || "").replace(/\r/g, '').trim();

      if (state.student.copiedFromEditor && cleanPasted && cleanPasted === cleanInternal) {
        // Allow pasting text that was copied from the code editor itself
        return;
      }

      // Block external or non-editor clipboard paste immediately
      e.preventDefault();
      e.stopPropagation();

      // Mark as pasting to block inside beforeChange in case preventDefault is bypassed
      state.student.isPasting = true;
      setTimeout(() => { state.student.isPasting = false; }, 100);
      
      // One paste = one attempt: a held key, a repeated shortcut or a second
      // event from the same gesture within 1.5 s is blocked but not counted again.
      const now = Date.now();
      if (state.student.pasteReportInFlight || now - (state.student.lastPasteReportAt || 0) < 1500) return;
      state.student.pasteReportInFlight = true;
      state.student.lastPasteReportAt = now;

      // Report violation and show modal asynchronously to avoid blocking browser's event loop
      setTimeout(async () => {
        let violation;
        try {
          violation = await studentNS.reportFlaggedViolation('copy_paste_attempt');
        } finally {
          state.student.pasteReportInFlight = false;
          state.student.lastPasteReportAt = Date.now();
        }
        if (!violation || !violation.blocked) {
          showAppWarningModal(
            "Paste Restricted",
            "Copying and pasting is only allowed for text copied directly from within the code editor."
          );
        }
      }, 50);
    }
  }

  document.addEventListener('fullscreenchange', handleFullscreenChange);
  document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
  document.addEventListener('mozfullscreenchange', handleFullscreenChange);
  document.addEventListener('MSFullscreenChange', handleFullscreenChange);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') setTimeout(() => syncFullscreenEnforcement(false), 0);
  });
  window.addEventListener('focus', () => syncFullscreenEnforcement(false));
  window.addEventListener('pageshow', () => syncFullscreenEnforcement(false));

  document.addEventListener('copy', handleCopy, true);
  document.addEventListener('cut', handleCopy, true);
  document.addEventListener('paste', handlePaste, true);

  // Initialize resizers once DOM is ready
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initResizers);
  } else {
    setTimeout(initResizers, 100);
  }

  return {
    showRoleSelection,
    exitToHome,
    selectRole,
    tryResume,
    openInvite,
    mentor,
    student: studentNS,
  };
})(); // end ExamPortal IIFE

window.ExamPortal = ExamPortal;

;
