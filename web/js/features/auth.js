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
