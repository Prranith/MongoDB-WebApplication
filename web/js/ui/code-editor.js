/**
 * The one code editor every feature uses (workspace, exam paper, mentor
 * authoring, meetings). It wraps CodeMirror 5, which index.html loads before
 * the app starts, and gives VS Code Dark+ colouring plus word/keyword hints.
 *
 *   const editor = createCodeEditor(host, { language: 'python', value, onChange });
 *   editor.value; editor.value = '...'; editor.setLanguage('java'); editor.destroy();
 *
 * Features with richer completion (the Mongo playground) pass their own `hint`.
 */

/** Languages the app knows, with their CodeMirror mode and file extension. */
export const LANGUAGES = Object.freeze({
  python:     { label: 'Python',     mode: 'python',          ext: 'py' },
  c:          { label: 'C',          mode: 'text/x-csrc',     ext: 'c' },
  cpp:        { label: 'C++',        mode: 'text/x-c++src',   ext: 'cpp' },
  java:       { label: 'Java',       mode: 'text/x-java',     ext: 'java' },
  javascript: { label: 'JavaScript', mode: 'javascript',      ext: 'js' },
  sql:        { label: 'SQL',        mode: 'text/x-sql',      ext: 'sql' },
  mongodb:    { label: 'MongoDB',    mode: 'javascript',      ext: 'mongodb' },
  json:       { label: 'JSON',       mode: { name: 'javascript', json: true }, ext: 'json' },
  plain:      { label: 'Plain text', mode: null,              ext: 'txt' },
});

const KEYWORDS = {
  mongodb: ['db', 'find', 'findOne', 'aggregate', 'countDocuments', 'distinct', 'sort', 'limit', 'skip', 'match', 'group', 'project', 'lookup', 'unwind'],
  javascript: ['async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default', 'delete', 'do', 'else', 'export', 'extends', 'false', 'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof', 'let', 'new', 'null', 'return', 'static', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'undefined', 'var', 'void', 'while', 'yield', 'console', 'log'],
  python: ['and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del', 'elif', 'else', 'except', 'False', 'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'None', 'not', 'or', 'pass', 'raise', 'return', 'True', 'try', 'while', 'with', 'yield', 'print', 'input', 'range', 'len'],
  cpp: ['auto', 'bool', 'break', 'case', 'catch', 'class', 'const', 'continue', 'delete', 'do', 'else', 'false', 'for', 'if', 'include', 'namespace', 'new', 'nullptr', 'private', 'protected', 'public', 'return', 'std', 'struct', 'switch', 'template', 'this', 'throw', 'true', 'try', 'using', 'vector', 'string', 'cout', 'cin', 'endl', 'virtual', 'void', 'while'],
  c: ['auto', 'break', 'case', 'char', 'const', 'continue', 'default', 'do', 'double', 'else', 'enum', 'extern', 'float', 'for', 'if', 'include', 'int', 'long', 'printf', 'scanf', 'return', 'short', 'signed', 'sizeof', 'static', 'struct', 'switch', 'typedef', 'union', 'unsigned', 'void', 'volatile', 'while'],
  java: ['abstract', 'boolean', 'break', 'byte', 'case', 'catch', 'class', 'continue', 'default', 'do', 'double', 'else', 'enum', 'extends', 'final', 'finally', 'float', 'for', 'if', 'implements', 'import', 'instanceof', 'int', 'interface', 'new', 'null', 'package', 'private', 'protected', 'public', 'return', 'static', 'String', 'System', 'super', 'switch', 'this', 'throw', 'throws', 'try', 'void', 'while'],
  sql: ['SELECT', 'FROM', 'WHERE', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'CROSS', 'ON', 'GROUP BY', 'HAVING', 'ORDER BY', 'LIMIT', 'OFFSET', 'DISTINCT', 'AS', 'AND', 'OR', 'NOT', 'NULL', 'IS', 'IN', 'BETWEEN', 'LIKE', 'UNION', 'WITH', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'INSERT INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE', 'CREATE TABLE', 'PRIMARY KEY'],
};

const CONTROL = {
  common: ['if', 'else', 'for', 'while', 'do', 'switch', 'case', 'default', 'break', 'continue', 'return', 'try', 'catch', 'finally', 'throw', 'goto'],
  python: ['elif', 'except', 'raise', 'with', 'yield', 'import', 'from', 'as', 'pass', 'await', 'async', 'del', 'assert'],
  javascript: ['import', 'export', 'from', 'await', 'yield', 'of', 'in'],
  mongodb: [],
  java: ['import', 'package', 'throws', 'yield'],
  cpp: ['co_return', 'co_await', 'co_yield'],
  c: [],
};
const NOT_CALLS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'sizeof', 'typeof', 'function', 'def', 'class',
  'elif', 'and', 'or', 'not', 'in', 'is', 'with', 'except', 'new', 'super', 'this', 'throw', 'await', 'yield', 'lambda']);

/** Words already in the document, most used first (like VS Code's word-based suggestions). */
function documentWords(cm, skipLine, skipFrom) {
  const counts = new Map();
  const pattern = /[A-Za-z_$][\w$]*/g;
  const first = Math.max(0, skipLine - 4000);
  const last = Math.min(cm.lineCount(), skipLine + 4000);
  for (let n = first; n < last; n += 1) {
    const text = cm.getLine(n);
    if (!text) continue;
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(text))) {
      if ((n === skipLine && match.index === skipFrom) || match[0].length < 2) continue;
      counts.set(match[0], (counts.get(match[0]) ?? 0) + 1);
    }
  }
  return counts;
}

/** Default hint: words from the document, then the language's keywords. */
export function wordHint(cm, language) {
  const cursor = cm.getCursor();
  const before = cm.getLine(cursor.line).slice(0, cursor.ch);
  const match = before.match(/[A-Za-z_$][\w$]*$/);
  if (!match) return null;
  const typed = match[0];
  const lower = typed.toLowerCase();
  const start = cursor.ch - typed.length;
  const keywords = KEYWORDS[language] ?? [];
  const keywordSet = new Set(keywords);
  const seen = new Set();
  const list = [];
  const words = [...documentWords(cm, cursor.line, start)]
    .filter(([word]) => word !== typed && word.toLowerCase().startsWith(lower))
    .sort((a, b) => b[1] - a[1] || a[0].length - b[0].length || a[0].localeCompare(b[0]));
  for (const [word] of words) {
    if (keywordSet.has(word)) continue;
    seen.add(word);
    list.push({ text: word, className: 'cx-hint-word' });
  }
  for (const keyword of keywords) {
    if (seen.has(keyword) || keyword === typed || !keyword.toLowerCase().startsWith(lower)) continue;
    seen.add(keyword);
    list.push({ text: keyword, className: 'cx-hint-kw' });
  }
  if (!list.length) return null;
  return { list: list.slice(0, 40), from: window.CodeMirror.Pos(cursor.line, start), to: cursor };
}

/** Dark+ extras on top of CodeMirror's modes: control keywords, calls, class names. */
function syntaxOverlay(getLanguage) {
  const sets = {};
  const controlFor = (lang) => sets[lang] ??= new Set([...CONTROL.common, ...(CONTROL[lang] ?? [])]);
  return {
    token(stream) {
      const lang = getLanguage();
      if (!CONTROL[lang]) { stream.skipToEnd(); return null; }
      if (stream.match(/^[A-Za-z_$][\w$]*/)) {
        const word = stream.current();
        if (stream.string.charAt(stream.start - 1) !== '.' && controlFor(lang).has(word)) return 'ctl';
        if (/^\s*\(/.test(stream.string.slice(stream.pos)) && !NOT_CALLS.has(word)) {
          return /^[A-Z][a-z]/.test(word) && lang !== 'python' ? 'cls' : 'fn';
        }
        if (lang !== 'python' && /^[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)*$/.test(word)) return 'cls';
        return null;
      }
      if (!stream.match(/^\d[\w.]*/)) stream.next();
      return null;
    },
  };
}

/** CodeMirror options: 4-space indents, bracket helpers, hint and comment keys, then the caller's overrides. */
function editorOptions(options, mode, showHint) {
  return {
    value: options.value ?? '',
    mode,
    readOnly: options.readOnly ? 'nocursor' : false,
    lineNumbers: options.lineNumbers ?? true,
    indentUnit: 4,
    tabSize: 4,
    indentWithTabs: false,
    matchBrackets: true,
    autoCloseBrackets: true,
    styleActiveLine: !options.readOnly,
    lineWrapping: false,
    extraKeys: {
      'Ctrl-Space': showHint,
      'Cmd-Space': showHint,
      'Ctrl-/': 'toggleComment',
      'Cmd-/': 'toggleComment',
      Tab: (instance) => (instance.somethingSelected() ? instance.indentSelection('add') : instance.replaceSelection('    ')),
      ...(options.extraKeys ?? {}),
    },
    ...(options.cmOptions ?? {}),
  };
}

/**
 * @param {HTMLElement} host
 * @param {object} [options]
 * @param {string}  [options.language='plain']  a key of LANGUAGES
 * @param {string}  [options.value='']
 * @param {boolean} [options.readOnly=false]
 * @param {boolean} [options.lineNumbers=true]
 * @param {(value: string) => void} [options.onChange]
 * @param {(cm, language: string) => object|null} [options.hint]  completion provider
 * @param {object}  [options.extraKeys]        CodeMirror key map, e.g. {'Ctrl-Enter': run}
 * @param {object}  [options.cmOptions]        any other CodeMirror option
 */
export function createCodeEditor(host, options = {}) {
  const CM = window.CodeMirror;
  if (!CM) throw new Error('CodeMirror is not loaded (see index.html)');
  let language = LANGUAGES[options.language] ? options.language : 'plain';
  const hint = options.hint ?? wordHint;
  const showHint = (cm) => cm.showHint({ hint: (instance) => hint(instance, language), completeSingle: false });

  const cm = CM(host, editorOptions(options, LANGUAGES[language].mode, showHint));
  cm.addOverlay(syntaxOverlay(() => language), { opaque: false });

  cm.on('inputRead', (instance, change) => {
    if (options.readOnly || instance.state.completionActive) return;
    if (/^[A-Za-z_$.]$/.test(change?.text?.[0] ?? '')) showHint(instance);
  });
  if (options.onChange) cm.on('change', () => options.onChange(cm.getValue()));

  // CodeMirror measures on creation; refresh once it is actually laid out.
  requestAnimationFrame(() => cm.refresh());

  return {
    cm,
    get value() { return cm.getValue(); },
    set value(text) { if (text !== cm.getValue()) cm.setValue(text ?? ''); },
    get language() { return language; },
    setLanguage(next) {
      language = LANGUAGES[next] ? next : 'plain';
      cm.setOption('mode', LANGUAGES[language].mode);
    },
    setReadOnly(readOnly) { cm.setOption('readOnly', readOnly ? 'nocursor' : false); },
    focus() { cm.focus(); },
    refresh() { cm.refresh(); },
    destroy() { cm.getWrapperElement().remove(); },
  };
}
