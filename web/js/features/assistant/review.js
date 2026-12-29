/* CodeLeaf AI: review of proposed changes inside the editor.

   The proposal never enters the document. Lines it would remove are only coloured and lines it would add
   are drawn in line widgets, so saving, running, tabs and meeting sharing keep seeing the user's own code.
   Keeping a change is one ordinary, undoable edit; undoing it only takes the drawing away.

   A change set: { path, name, before, after, hunks: [{ at, del, add, state }] } where `at` is a line of
   `before` and state is pending | kept | undone | dropped (the user edited those lines, or a newer answer
   replaced it). One change set per file can be open. */
const AssistantReview = (() => {
  const open = new Map();          // path -> { set, text, lines: hunk -> line in `text` }
  let shown = null;                // the review drawn in the editor now: { path, review, drawn: Map(hunk -> parts) }
  let current = 0;                 // index among the pending hunks
  let applying = false;
  let bar = null;
  const listeners = [];

  const { element } = AssistantMarkdown;
  const activePath = () => (typeof S !== 'undefined' && S.activeFile) || '';
  const ready = () => typeof editor !== 'undefined' && Boolean(editor);
  const pending = set => set.hunks.filter(hunk => hunk.state === 'pending');
  const inNotebook = () => Boolean(document.getElementById('ide-panel')?.classList.contains('sql-notebook-mode'));
  const announce = set => listeners.forEach(listener => listener(set));

  function icon(path) {
    const box = document.createElement('span');
    box.className = 'asst-icon';
    box.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${path}"/></svg>`;   // fixed paths below only
    return box;
  }

  function button(label, title, className, action) {
    const node = element('button', className, label);
    node.type = 'button';
    node.title = title;
    if (typeof label !== 'string') node.setAttribute('aria-label', title);
    // The editor must not take the press as a click into the code.
    node.addEventListener('mousedown', event => { event.preventDefault(); event.stopPropagation(); });
    node.addEventListener('click', event => { event.stopPropagation(); action(); });
    return node;
  }

  // Files --------------------------------------------------------------------------------
  function textOf(path) {
    if (path === activePath() && ready() && !editor.getOption('readOnly')) return editor.getValue();
    const file = typeof S !== 'undefined' && S.files.find(item => item.path === path);
    return file ? AssistantDiff.splitLines(file.content || '').join('\n') : null;
  }

  function start(set) {
    const text = textOf(set.path);
    const previous = open.get(set.path);
    if (previous && previous.set !== set) drop(previous.set, pending(previous.set));
    if (text === null) { drop(set, pending(set)); return; }
    detach();
    open.set(set.path, { set, text: AssistantDiff.splitLines(set.before).join('\n'), lines: new Map(set.hunks.map(hunk => [hunk, hunk.at])) });
    current = 0;
    attach();
    announce(set);
  }

  /** Take a proposal out of the editor, because its question is asked again. */
  function withdraw(set) {
    const review = open.get(set.path);
    if (review && review.set === set) {
      if (shown && shown.review === review) finish();
      open.delete(set.path);
      renderBar();
    }
    drop(set, pending(set));
  }

  function drop(set, hunks) {
    hunks.forEach(hunk => { hunk.state = 'dropped'; });
    if (hunks.length) announce(set);
  }

  /** Move every pending change to where its lines are in `text`; drop those the user has edited since. */
  function relocate(review, text) {
    if (review.text === text) return;
    const hunks = pending(review.set);
    const placed = AssistantDiff.follow(hunks.map(hunk => ({ at: review.lines.get(hunk), del: hunk.del })), review.text, text);
    hunks.forEach((hunk, index) => review.lines.set(hunk, placed[index]));
    review.text = text;
    drop(review.set, hunks.filter(hunk => review.lines.get(hunk) < 0));
  }

  // Drawing --------------------------------------------------------------------------------
  function attach() {
    const path = activePath();
    const review = open.get(path);
    if (shown || !review || !ready() || editor.getOption('readOnly')) { renderBar(); return; }
    relocate(review, editor.getValue());
    const hunks = pending(review.set);
    if (!hunks.length) { open.delete(path); renderBar(); return; }
    shown = { path, review, drawn: new Map() };
    editor.getWrapperElement().classList.add('asst-reviewing');      // room below the last line for the bar
    editor.operation(() => hunks.forEach(draw));
    editor.refresh();
    current = Math.min(current, hunks.length - 1);
    markCurrent();
    renderBar();
  }

  function detach() {
    if (!shown) return;
    const { review, drawn } = shown;
    editor.operation(() => drawn.forEach((parts, hunk) => {
      const line = lineOf(parts);
      review.lines.set(hunk, line);
      erase(parts);
    }));
    review.text = editor.getValue();
    leave();
    renderBar();
  }

  function leave() {
    shown = null;
    editor.getWrapperElement().classList.remove('asst-reviewing');
  }

  /** The line a drawn change starts at now, or -1 when its lines are no longer as they were. */
  function lineOf(parts) {
    if (!parts.lines.length) {
      if (!parts.anchor) return 0;
      const anchor = editor.getLineNumber(parts.anchor);
      return anchor === null ? -1 : anchor + 1;
    }
    const first = editor.getLineNumber(parts.lines[0]);
    if (first === null) return -1;
    const intact = parts.lines.every((handle, index) => editor.getLineNumber(handle) === first + index && handle.text === parts.hunk.del[index]);
    return intact ? first : -1;
  }

  function erase(parts) {
    parts.lines.forEach(handle => {
      editor.removeLineClass(handle, 'background', 'asst-line-del');
      editor.removeLineClass(handle, 'gutter', 'asst-line-del');
    });
    parts.marks.forEach(mark => mark.clear());
    if (parts.widget) parts.widget.clear();
  }

  function draw(hunk) {
    const line = shown.review.lines.get(hunk);
    unfold(line, line + hunk.del.length);
    const parts = { hunk, lines: [], marks: [], anchor: null, widget: null, node: null };
    const words = AssistantDiff.wordRanges(hunk);
    hunk.del.forEach((_, index) => {
      const handle = editor.addLineClass(line + index, 'background', 'asst-line-del');
      editor.addLineClass(line + index, 'gutter', 'asst-line-del');
      parts.lines.push(handle);
      (words.del[index] || []).forEach(([from, to]) => parts.marks.push(editor.markText(
        { line: line + index, ch: from }, { line: line + index, ch: to }, { className: 'asst-word-del' })));
    });
    const above = line + hunk.del.length === 0;
    if (!hunk.del.length && !above) parts.anchor = editor.getLineHandle(line - 1);
    parts.node = addedLines(hunk, words.add, line);
    parts.widget = editor.addLineWidget(above ? 0 : line + hunk.del.length - 1, parts.node,
      { above, coverGutter: true, noHScroll: true, handleMouseEvents: false });
    shown.drawn.set(hunk, parts);
  }

  function addedLines(hunk, words, line) {
    const spec = editor.getOption('mode');
    let state = null;
    try { if (line > 0) state = CodeMirror.copyState(editor.getMode(), editor.getStateAfter(line - 1, true)); } catch (_) { state = null; }
    const styles = AssistantHighlight.styles(hunk.add, spec, state);
    const controls = element('span', 'asst-hunk-actions',
      button('Undo', 'Undo this change (Alt+N)', 'asst-mini', () => settle([hunk], 'undone')),
      button('Keep', 'Keep this change (Alt+Y)', 'asst-mini asst-mini-keep', () => settle([hunk], 'kept')));
    const node = element('div', `asst-added${hunk.add.length ? '' : ' is-empty'}`, controls);
    node.addEventListener('mousedown', () => { select(hunk); });
    hunk.add.forEach((text, index) => {
      node.append(element('div', 'asst-added-line', AssistantHighlight.line(text || '\u200b', text ? styles[index] : [''], words[index], 'asst-word-add')));
    });
    const gutter = editor.getGutterElement().offsetWidth;
    node.style.setProperty('--asst-gutter', `${gutter}px`);
    node.style.setProperty('--asst-editor-bg', getComputedStyle(editor.getWrapperElement()).backgroundColor);
    return node;
  }

  /** A folded section would hide the change: open it. */
  function unfold(from, to) {
    if (!editor._codexaFolding) return;
    editor.getAllMarks().filter(mark => mark.collapsed).forEach(mark => {
      const range = mark.find();
      if (range && range.from && range.from.line <= to && range.to.line >= from) editor._codexaFolding.toggle(range.from.line);
    });
  }

  // Deciding --------------------------------------------------------------------------------
  /** Edits are saved to the active file. A click on a folder in the Explorer leaves none, while the editor still
      shows this one: make it active again, without loading it anew, so nothing typed since is lost.
      False when the file itself is gone. */
  function activateShown() {
    if (!S.files.some(file => file.path === shown.path)) return false;
    if (activePath() === shown.path) return true;
    S.activeFile = shown.path;
    S.activeFolder = null;
    if (typeof renderFileTree === 'function') renderFileTree();
    if (typeof updateActiveTabStyle === 'function') updateActiveTabStyle();
    return true;
  }

  function settle(hunks, state) {
    if (!shown) return;
    const exists = activateShown();
    const { review } = shown;
    const { set } = review;
    const place = pending(set).indexOf(hunks[0]);
    // From the bottom up, so the lines above keep their numbers.
    const placed = hunks.filter(hunk => shown.drawn.has(hunk))
      .map(hunk => ({ hunk, line: exists ? lineOf(shown.drawn.get(hunk)) : -1 }))
      .sort((a, b) => b.line - a.line);
    applying = true;
    editor.operation(() => placed.forEach(({ hunk, line }) => {
      erase(shown.drawn.get(hunk));
      shown.drawn.delete(hunk);
      if (state === 'kept' && line >= 0) apply(hunk, line);
      hunk.state = line < 0 ? 'dropped' : state;
    }));
    applying = false;
    if (state === 'kept' && inNotebook() && typeof initializeSqlNotebook === 'function') initializeSqlNotebook(editor.getValue());
    if (!pending(set).length) finish();
    else {
      current = Math.min(Math.max(place, 0), pending(set).length - 1);
      if (hunks.length === 1) reveal();
    }
    markCurrent();
    renderBar();
    announce(set);
  }

  function apply(hunk, line) {
    const last = editor.lineCount();
    const text = hunk.add.join('\n');
    const end = line + hunk.del.length;
    if (hunk.del.length && hunk.add.length) {
      editor.replaceRange(text, { line, ch: 0 }, { line: end - 1, ch: editor.getLine(end - 1).length }, 'assistantKeep');
    } else if (hunk.add.length) {
      if (line === 0) editor.replaceRange(`${text}\n`, { line: 0, ch: 0 }, undefined, 'assistantKeep');
      else editor.replaceRange(`\n${text}`, { line: line - 1, ch: editor.getLine(line - 1).length }, undefined, 'assistantKeep');
    } else if (end < last) {
      editor.replaceRange('', { line, ch: 0 }, { line: end, ch: 0 }, 'assistantKeep');
    } else {
      const from = line > 0 ? { line: line - 1, ch: editor.getLine(line - 1).length } : { line: 0, ch: 0 };
      editor.replaceRange('', from, { line: last - 1, ch: editor.getLine(last - 1).length }, 'assistantKeep');
    }
  }

  function finish() {
    if (!shown) return;
    const { path, drawn } = shown;
    editor.operation(() => drawn.forEach(erase));
    leave();
    open.delete(path);
  }

  /** Bring a file's review on screen: opens its tab when needed. False when there is nothing left to show. */
  function show(path) {
    if (!open.has(path)) return false;
    if (shown && shown.path === path) activateShown();
    if (activePath() !== path && typeof openFileInTab === 'function') openFileInTab(path);
    detach();
    attach();
    return Boolean(shown && shown.path === path);
  }

  function decideAll(set, state) {
    const review = open.get(set.path);
    if (!review || review.set !== set || !show(set.path)) return;
    settle(pending(set), state);
  }

  /** A change set from an earlier visit, or one whose tab was closed: put its undecided changes up again. */
  function resume(set) {
    const review = open.get(set.path);
    if (!review || review.set !== set) {
      if (textOf(set.path) === null) return false;
      start(set);
    }
    return show(set.path);
  }

  // Moving around -----------------------------------------------------------------------------
  function markCurrent() {
    if (!shown) return;
    const hunks = pending(shown.review.set);
    shown.drawn.forEach((parts, hunk) => parts.node.classList.toggle('is-current', hunk === hunks[current]));
  }

  function select(hunk) {
    if (!shown) return;
    const at = pending(shown.review.set).indexOf(hunk);
    if (at < 0 || at === current) return;
    current = at;
    markCurrent();
    renderBar();
  }

  function reveal() {
    if (!shown) return;
    const hunk = pending(shown.review.set)[current];
    if (AssistantDiffView.isOpen()) { AssistantDiffView.reveal(hunk); return; }
    const parts = shown.drawn.get(hunk);
    if (!parts) return;
    const line = Math.max(lineOf(parts), 0);
    unfold(line, line + hunk.del.length);
    const top = editor.charCoords({ line, ch: 0 }, 'local').top;
    const height = Math.max(parts.node.offsetHeight, 0) + (hunk.del.length + 1) * editor.defaultTextHeight();
    const view = editor.getScrollInfo();
    const margin = Math.max(24, (view.clientHeight - height) / 3);
    if (top - 12 < view.top || top + height + 56 > view.top + view.clientHeight) editor.scrollTo(null, Math.max(0, top - margin));
    editor.setCursor({ line: Math.min(line, editor.lineCount() - 1), ch: 0 }, null, { scroll: false });
  }

  function go(step) {
    if (!shown) return;
    const total = pending(shown.review.set).length;
    current = (current + step + total) % total;
    markCurrent();
    renderBar();
    reveal();
  }

  function goTo(hunk) {
    if (!shown) return;
    current = Math.max(0, pending(shown.review.set).indexOf(hunk));
    markCurrent();
    renderBar();
    reveal();
  }

  const decideCurrent = state => shown && settle([pending(shown.review.set)[current]], state);

  function renderBar() {
    const host = document.getElementById('cm-wrap');
    if (!host) return;
    if (!shown) { if (bar) bar.hidden = true; return; }
    if (!bar) {
      bar = element('div', 'asst-bar');
      bar.setAttribute('role', 'toolbar');
      bar.setAttribute('aria-label', 'Proposed changes');
      const count = element('span', 'asst-bar-count');
      count.setAttribute('aria-live', 'polite');
      bar.append(
        button(icon('M4 10l4-4 4 4'), 'Previous change (Alt+K)', 'asst-iconbtn asst-bar-move', () => go(-1)),
        button(icon('M4 6l4 4 4-4'), 'Next change (Alt+J)', 'asst-iconbtn asst-bar-move', () => go(1)),
        count,
        button('Undo all', 'Undo all changes (Alt+Shift+N)', 'ide-btn ide-btn-quiet asst-bar-undo', () => shown && settle(pending(shown.review.set), 'undone')),
        button('Keep all', 'Keep all changes (Alt+Shift+Y)', 'ide-btn ide-btn-primary asst-bar-keep', () => shown && settle(pending(shown.review.set), 'kept')));
      host.appendChild(bar);
    }
    const total = pending(shown.review.set).length;
    bar.hidden = false;
    bar.classList.toggle('is-single', total === 1);
    bar.querySelector('.asst-bar-count').textContent = total === 1 ? '1 change' : `Change ${current + 1} of ${total}`;
    bar.querySelector('.asst-bar-undo').textContent = total === 1 ? 'Undo' : 'Undo all';
    bar.querySelector('.asst-bar-keep').textContent = total === 1 ? 'Keep' : 'Keep all';
  }

  function onKey(event) {
    if (!shown || !event.altKey || event.ctrlKey || event.metaKey || event.repeat) return;
    if (document.querySelector('.exam-overlay.active') || !document.getElementById('cm-wrap')?.offsetParent) return;
    const all = pending(shown.review.set);
    const action = {
      KeyJ: () => go(1),
      KeyK: () => go(-1),
      KeyY: () => (event.shiftKey ? settle(all, 'kept') : decideCurrent('kept')),
      KeyN: () => (event.shiftKey ? settle(all, 'undone') : decideCurrent('undone')),
    }[event.code];
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    action();
  }

  // Following the editor -------------------------------------------------------------------------
  function onChange(change) {
    if (change.origin === 'setValue') { setTimeout(attach, 0); return; }     // a tab switch, or a tool rewrote the file
    if (applying || !shown) return;
    const lost = [...shown.drawn.values()].filter(parts => lineOf(parts) < 0);
    if (!lost.length) return;
    lost.forEach(parts => { erase(parts); shown.drawn.delete(parts.hunk); });
    const { set } = shown.review;
    drop(set, lost.map(parts => parts.hunk));
    if (!pending(set).length) finish();
    current = Math.min(current, Math.max(pending(set).length - 1, 0));
    markCurrent();
    renderBar();
  }

  /** The paths of some change sets were changed, because their files were renamed. */
  function rekey() {
    const reviews = [...open.values()];
    open.clear();
    reviews.forEach(review => open.set(review.set.path, review));
    if (shown) shown.path = shown.review.set.path;
  }

  function init() {
    if (!ready()) return;
    // The document is about to be replaced: remember where the changes are while the old one is still there.
    editor.on('beforeChange', (_, change) => { if (change.origin === 'setValue') detach(); });
    editor.on('change', (_, change) => onChange(change));
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('codeleaf:auth-changed', event => { if (!event.detail) { detach(); open.clear(); } });
  }

  return {
    init, start, show, resume, withdraw, rekey, goTo, settle, decideAll, inNotebook, activePath, textOf, button, icon,
    onUpdate: listener => listeners.push(listener),
    get sets() { return [...open.values()].map(review => review.set); },
    isShown: set => Boolean(shown && shown.review.set === set),
  };
})();
