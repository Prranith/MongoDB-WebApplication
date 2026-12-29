/* CodeLeaf AI: colours code outside the editor (added lines, code blocks, the diff view) with the
   editor's own CodeMirror modes, so it looks the same as the file. Returns DOM nodes, never HTML text. */
const AssistantHighlight = (() => {
  const MODES = {
    python: 'python', py: 'python', c: 'text/x-csrc', cpp: 'text/x-c++src', 'c++': 'text/x-c++src', cc: 'text/x-c++src',
    java: 'text/x-java', javascript: 'javascript', js: 'javascript', typescript: 'text/typescript', ts: 'text/typescript',
    json: 'application/json', sql: 'text/x-sql', mongodb: 'javascript', mongo: 'javascript',
  };

  const modeFor = language => MODES[String(language || '').toLowerCase()] || null;

  function paint(styles, stream, step) {
    let guard = 0;
    while (!stream.eol()) {
      const style = step(stream);
      if (stream.pos === stream.start) {
        guard += 1;
        if (guard > 10) stream.next();
        continue;
      }
      guard = 0;
      if (style) for (let i = stream.start; i < stream.pos; i += 1) styles[i] = styles[i] ? `${styles[i]} ${style}` : style;
      stream.start = stream.pos;
    }
  }

  /** The CodeMirror style of every character of every line. `state` continues from code above, if given. */
  function styles(lines, spec, state) {
    const plain = lines.map(line => new Array(line.length).fill(''));
    if (!spec || typeof CodeMirror === 'undefined' || !CodeMirror.StringStream) return plain;
    try {
      const mode = CodeMirror.getMode({ indentUnit: 4 }, spec);
      const current = state || CodeMirror.startState(mode);
      const overlay = typeof editor !== 'undefined' && editor ? editor._codexaOverlay : null;
      const sameMode = overlay && JSON.stringify(editor.getOption('mode')) === JSON.stringify(spec);
      lines.forEach((line, index) => {
        if (!line) { if (mode.blankLine) mode.blankLine(current); return; }
        paint(plain[index], new CodeMirror.StringStream(line, 4), stream => mode.token(stream, current));
        if (sameMode) paint(plain[index], new CodeMirror.StringStream(line, 4), stream => overlay.token(stream));
      });
    } catch (_) { /* unknown mode: plain text */ }
    return plain;
  }

  /** One line as spans; the characters inside `ranges` also get `rangeClass`. */
  function line(text, style, ranges, rangeClass) {
    const fragment = document.createDocumentFragment();
    const inRange = i => Boolean(ranges && ranges.some(([from, to]) => i >= from && i < to));
    let at = 0;
    while (at < text.length) {
      const className = style[at];
      const marked = inRange(at);
      let end = at + 1;
      while (end < text.length && style[end] === className && inRange(end) === marked) end += 1;
      const span = document.createElement('span');
      span.textContent = text.slice(at, end);
      span.className = `${className ? className.split(/\s+/).map(name => `cm-${name}`).join(' ') : ''}${marked ? ` ${rangeClass}` : ''}`.trim();
      fragment.appendChild(span);
      at = end;
    }
    return fragment;
  }

  function block(text, language) {
    const lines = String(text).split('\n');
    const style = styles(lines, modeFor(language));
    const fragment = document.createDocumentFragment();
    lines.forEach((value, index) => {
      if (index) fragment.appendChild(document.createTextNode('\n'));
      fragment.appendChild(line(value, style[index]));
    });
    return fragment;
  }

  return { styles, line, block, modeFor };
})();
