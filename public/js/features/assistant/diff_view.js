/* CodeLeaf AI: the whole proposal as a diff, over the editor. Your version and the AI's version side by side,
   or in one column. Undecided changes can be kept or undone here too (SQL notebooks are reviewed only here). */
const AssistantDiffView = (() => {
  const CONTEXT = 3;
  const NARROW = 760;
  const LAYOUT_KEY = 'codeleaf-ai-diff-layout';
  let node = null;
  let set = null;
  let expanded = new Set();
  let returnFocus = null;

  const { element } = AssistantMarkdown;
  const isOpen = () => Boolean(set);
  const STATE = { kept: 'Kept', undone: 'Undone', dropped: 'Out of date' };

  function wantsSplit() {
    try { return localStorage.getItem(LAYOUT_KEY) !== 'unified'; } catch (_) { return true; }
  }

  /** What the diff covers must not take the keyboard: keys would change the file unseen, and Esc would not reach the diff. */
  function setCovered(covered) {
    [typeof editor !== 'undefined' && editor && editor.getWrapperElement(), document.getElementById('sql-notebook')]
      .forEach(under => { if (under) under.inert = covered; });
  }

  function open(changeSet) {
    if (changeSet.before == null) return;
    const host = document.getElementById('cm-wrap');
    if (!host) return;
    if (!isOpen()) returnFocus = document.activeElement;
    set = changeSet;
    expanded = new Set();
    if (!node) {
      node = element('section', 'asst-diff');
      node.addEventListener('keydown', event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
      });
      new ResizeObserver(() => {
        if (!set) return;
        const narrow = node.clientWidth < NARROW;
        if (narrow !== (node.dataset.narrow === 'true')) render();
      }).observe(node);
      host.appendChild(node);
    }
    node.hidden = false;
    setCovered(true);
    node.setAttribute('aria-label', `Changes to ${set.name}`);
    render();
    node.querySelector('.asst-diff-body').focus({ preventScroll: true });
    const first = set.hunks.find(hunk => hunk.state === 'pending') || set.hunks[0];
    if (first) reveal(first);
  }

  function close() {
    if (!isOpen()) return;
    set = null;
    node.hidden = true;
    node.replaceChildren();
    setCovered(false);
    if (returnFocus && returnFocus.isConnected) returnFocus.focus({ preventScroll: true });
    if (typeof editor !== 'undefined' && editor) editor.refresh();
  }

  function render() {
    const scroll = node.querySelector('.asst-diff-body')?.scrollTop || 0;
    const focused = node.contains(document.activeElement);
    const narrow = node.clientWidth < NARROW;
    const split = wantsSplit() && !narrow;
    const total = AssistantDiff.count(set.hunks);
    node.dataset.narrow = String(narrow);
    const layout = element('span', 'asst-seg asst-diff-layout');
    layout.setAttribute('role', 'group');
    layout.setAttribute('aria-label', 'Diff layout');
    [['Side by side', true], ['Unified', false]].forEach(([label, value]) => {
      const choice = AssistantReview.button(label, label, 'asst-seg-btn', () => {
        try { localStorage.setItem(LAYOUT_KEY, value ? 'split' : 'unified'); } catch (_) { /* private browsing */ }
        render();
      });
      choice.setAttribute('aria-pressed', String(split === value));
      layout.append(choice);
    });
    const head = element('header', 'asst-diff-head',
      element('span', 'asst-diff-name', set.name),
      element('span', 'asst-add', `+${total.add}`), element('span', 'asst-del', `\u2212${total.del}`),
      element('span', 'asst-space'),
      narrow ? null : layout,
      AssistantReview.button(AssistantReview.icon('M4 4l8 8M12 4l-8 8'), 'Close diff (Esc)', 'asst-iconbtn asst-diff-close', close));
    const body = element('div', `asst-diff-body cm-s-default ${split ? 'is-split' : 'is-unified'}`);
    body.tabIndex = 0;
    body.append(split ? element('div', 'asst-diff-titles', element('span', '', 'Your version'), element('span', '', 'CodeLeaf AI')) : '');
    body.append(rows(split));
    if (typeof editor !== 'undefined' && editor) {
      const look = getComputedStyle(editor.getWrapperElement());
      body.style.fontFamily = look.fontFamily;
      body.style.fontSize = look.fontSize;
    }
    node.replaceChildren(head, body);
    body.scrollTop = scroll;
    if (focused) body.focus({ preventScroll: true });
  }

  function rows(split) {
    const fragment = document.createDocumentFragment();
    const before = AssistantDiff.splitLines(set.before);
    const after = AssistantDiff.splitLines(set.after);
    const spec = set.mode === undefined ? AssistantHighlight.modeFor(set.language) : set.mode;
    const old = { text: before, style: AssistantHighlight.styles(before, spec), kind: 'del' };
    const next = { text: after, style: AssistantHighlight.styles(after, spec), kind: 'add' };
    let a = 0;                         // next line of `before` to show
    let shift = 0;                     // line of `after` minus line of `before`
    const same = (from, to) => { for (let i = from; i < to; i += 1) fragment.append(row(split, [old, i], [next, i + shift])); };
    const gap = (from, to, key, atStart, atEnd) => {
      const hideFrom = atStart ? from : from + CONTEXT;
      const hideTo = atEnd ? to : to - CONTEXT;
      if (expanded.has(key) || hideTo - hideFrom < 2) { same(from, to); return; }
      same(from, hideFrom);
      const more = AssistantReview.button(`${hideTo - hideFrom} unchanged lines`, 'Show these lines', 'asst-diff-more', () => { expanded.add(key); render(); });
      fragment.append(more);
      same(hideTo, to);
    };
    set.hunks.forEach((hunk, index) => {
      gap(a, hunk.at, index, index === 0, false);
      fragment.append(title(hunk, index));
      const words = AssistantDiff.wordRanges(hunk);
      if (split) {
        for (let i = 0; i < Math.max(hunk.del.length, hunk.add.length); i += 1) {
          fragment.append(row(true, i < hunk.del.length ? [old, hunk.at + i, words.del[i]] : null,
            i < hunk.add.length ? [next, hunk.at + shift + i, words.add[i]] : null, true));
        }
      } else {
        hunk.del.forEach((_, i) => fragment.append(row(false, [old, hunk.at + i, words.del[i]], null, true)));
        hunk.add.forEach((_, i) => fragment.append(row(false, null, [next, hunk.at + shift + i, words.add[i]], true)));
      }
      a = hunk.at + hunk.del.length;
      shift += hunk.add.length - hunk.del.length;
    });
    gap(a, before.length, 'end', set.hunks.length === 0, true);
    return fragment;
  }

  function title(hunk, index) {
    const head = element('div', 'asst-diff-hunk', element('span', '', `Change ${index + 1} of ${set.hunks.length}`), element('span', 'asst-space'));
    head.dataset.hunk = index;
    if (hunk.state === 'pending') {
      const decide = state => { if (AssistantReview.resume(set)) AssistantReview.settle([hunk], state); };
      head.append(
        AssistantReview.button('Undo', 'Undo this change (Alt+N)', 'asst-mini', () => decide('undone')),
        AssistantReview.button('Keep', 'Keep this change (Alt+Y)', 'asst-mini asst-mini-keep', () => decide('kept')));
    } else head.append(element('span', 'asst-diff-state', STATE[hunk.state] || ''));
    return head;
  }

  function code([side, index, ranges], changed) {
    const text = side.text[index];
    const cell = element('span', `asst-diff-code${changed ? ` is-${side.kind}` : ''}`);
    cell.append(text ? AssistantHighlight.line(text, side.style[index], ranges, `asst-word-${side.kind}`) : '\u200b');
    return cell;
  }

  function number(entry, changed) {
    return element('span', `asst-diff-no${entry && changed ? ` is-${entry[0].kind}` : ''}`, entry ? String(entry[1] + 1) : '');
  }

  function row(split, left, right, changed = false) {
    if (split) {
      return element('div', 'asst-diff-row',
        number(left, changed), left ? code(left, changed) : element('span', 'asst-diff-none'),
        number(right, changed), right ? code(right, changed) : element('span', 'asst-diff-none'));
    }
    const shown = right || left;
    const sign = !changed ? '' : left ? '\u2212' : '+';
    return element('div', 'asst-diff-row', number(left, changed), number(right, changed),
      element('span', `asst-diff-sign${changed ? ` is-${shown[0].kind}` : ''}`, sign), code(shown, changed));
  }

  function reveal(hunk) {
    if (!isOpen()) return;
    const head = node.querySelector(`[data-hunk="${set.hunks.indexOf(hunk)}"]`);
    const body = node.querySelector('.asst-diff-body');
    if (!head || !body) return;
    const top = head.getBoundingClientRect().top - body.getBoundingClientRect().top;
    if (top < 30 || top > body.clientHeight / 2) body.scrollTop += top - 48;
  }

  AssistantReview.onUpdate(changed => { if (changed === set) render(); });

  return { open, close, reveal, isOpen, shows: changeSet => set === changeSet };
})();
