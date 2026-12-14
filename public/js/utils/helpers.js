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
    timeout: '30 s',
    runTimeLimit: 60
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
  document.getElementById('set-timeout').value = String(programTimeLimit());
}

// Seconds a program may run in the terminal: default 60, at most 180.
function programTimeLimit() {
  const value = parseInt(S && S.settings ? S.settings.runTimeLimit : 60, 10);
  return Math.max(5, Math.min(180, Number.isFinite(value) ? value : 60));
}

function saveSettings() {
  S.settings.fontFamily = document.getElementById('set-font-family').value;
  S.settings.fontSizeVal = parseInt(document.getElementById('set-font-size-val').value) || 11;
  S.settings.fontSizeUnit = document.getElementById('set-font-size-unit').value;
  S.settings.tabWidth = document.getElementById('set-tab-width').value;
  S.settings.maxResults = Math.max(1, Math.min(100000, parseInt(document.getElementById('set-max-results').value) || 10000));
  S.settings.fontSizeVal = Math.max(8, Math.min(40, S.settings.fontSizeVal));
  S.settings.runTimeLimit = parseInt(document.getElementById('set-timeout').value, 10) || 60;
  S.settings.timeout = `${S.settings.runTimeLimit} s`;
  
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
