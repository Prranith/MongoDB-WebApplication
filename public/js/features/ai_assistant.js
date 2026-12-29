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
