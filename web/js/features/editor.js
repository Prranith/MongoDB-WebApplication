// ═══════════════════════════════════════════════════════════════════
// MONGO INTELLISENSE AUTOCOMPLETION PROVIDER
// ═══════════════════════════════════════════════════════════════════
const CODEX_KEYWORDS = {
  mongodb: ['db', 'find', 'findOne', 'aggregate', 'countDocuments', 'distinct', 'sort', 'limit', 'skip', 'match', 'group', 'project', 'lookup', 'unwind'],
  javascript: ['async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do', 'else', 'export', 'extends', 'false', 'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof', 'let', 'new', 'null', 'return', 'static', 'switch', 'this', 'throw', 'true', 'try', 'typeof', 'undefined', 'var', 'void', 'while', 'yield', 'console', 'log'],
  python: ['and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del', 'elif', 'else', 'except', 'False', 'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'None', 'not', 'or', 'pass', 'raise', 'return', 'True', 'try', 'while', 'with', 'yield'],
  cpp: ['alignas', 'auto', 'bool', 'break', 'case', 'catch', 'class', 'const', 'continue', 'delete', 'do', 'else', 'false', 'for', 'if', 'include', 'namespace', 'new', 'nullptr', 'private', 'protected', 'public', 'return', 'std', 'struct', 'switch', 'template', 'this', 'throw', 'true', 'try', 'using', 'virtual', 'void', 'while'],
  c: ['auto', 'break', 'case', 'char', 'const', 'continue', 'default', 'do', 'double', 'else', 'enum', 'extern', 'float', 'for', 'if', 'include', 'int', 'long', 'return', 'short', 'signed', 'sizeof', 'static', 'struct', 'switch', 'typedef', 'union', 'unsigned', 'void', 'volatile', 'while'],
  java: ['abstract', 'boolean', 'break', 'byte', 'case', 'catch', 'class', 'const', 'continue', 'default', 'do', 'double', 'else', 'enum', 'extends', 'final', 'finally', 'float', 'for', 'if', 'implements', 'import', 'instanceof', 'int', 'interface', 'new', 'null', 'package', 'private', 'protected', 'public', 'return', 'static', 'super', 'switch', 'this', 'throw', 'throws', 'try', 'void', 'while'],
  sql: ['SELECT', 'FROM', 'WHERE', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'CROSS', 'ON', 'GROUP BY', 'HAVING', 'ORDER BY', 'LIMIT', 'OFFSET', 'DISTINCT', 'AS', 'AND', 'OR', 'NOT', 'NULL', 'IS', 'IN', 'BETWEEN', 'LIKE', 'UNION', 'WITH', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'COUNT', 'SUM', 'AVG', 'MIN', 'MAX']
};

// Words already typed in the file (variables, functions, classes), most used first,
// the way HackerRank/VS Code suggest them. `skipAt` excludes the word being typed.
function codexaDocumentWords(cm, skipLine, skipFrom) {
  const counts = new Map();
  const re = /[A-Za-z_$][\w$]*/g;
  const total = cm.lineCount();
  const first = Math.max(0, skipLine - 4000), last = Math.min(total, skipLine + 4000);
  for (let n = first; n < last; n++) {
    const text = cm.getLine(n);
    if (!text) continue;
    let m;
    re.lastIndex = 0;
    while ((m = re.exec(text))) {
      if (n === skipLine && m.index === skipFrom) continue;
      if (m[0].length < 2) continue;
      counts.set(m[0], (counts.get(m[0]) || 0) + 1);
    }
  }
  return counts;
}

function codexaKeywordHint(cm, language) {
  const lang = typeof language === 'string' ? language : (typeof language === 'function' ? language() : 'mongodb');
  const keywords = lang === 'plain' ? [] : (CODEX_KEYWORDS[lang] || CODEX_KEYWORDS.mongodb);
  const cur = cm.getCursor();
  const line = cm.getLine(cur.line).slice(0, cur.ch);
  const match = line.match(/[A-Za-z_$][\w$]*$/);
  if (!match) return null;
  const typedRaw = match[0];
  const typed = typedRaw.toLowerCase();
  const start = cur.ch - typedRaw.length;
  const seen = new Set();
  const list = [];
  const words = [...codexaDocumentWords(cm, cur.line, start).entries()]
    .filter(([word]) => word !== typedRaw && word.toLowerCase().startsWith(typed))
    .sort((a, b) => b[1] - a[1] || a[0].length - b[0].length || a[0].localeCompare(b[0]));
  const keywordSet = new Set(keywords);
  for (const [word] of words) {
    if (keywordSet.has(word)) continue;
    seen.add(word);
    list.push({ text: word, displayText: word, className: 'cx-hint-word' });
  }
  for (const keyword of keywords) {
    if (seen.has(keyword) || keyword === typedRaw || !keyword.toLowerCase().startsWith(typed)) continue;
    seen.add(keyword);
    list.push({ text: keyword, displayText: keyword, className: 'cx-hint-kw' });
  }
  if (!list.length) return null;
  return { list: list.slice(0, 40), from: CodeMirror.Pos(cur.line, start), to: cur };
}

// ── VS Code Dark+ style colouring on top of the CodeMirror modes ─────────────
// Control-flow keywords purple, function calls yellow, class names teal.
const CODEX_CONTROL = {
  common: ['if', 'else', 'for', 'while', 'do', 'switch', 'case', 'default', 'break', 'continue', 'return', 'try', 'catch', 'finally', 'throw', 'goto'],
  python: ['elif', 'except', 'raise', 'with', 'yield', 'import', 'from', 'as', 'pass', 'await', 'async', 'del', 'assert'],
  javascript: ['import', 'export', 'from', 'await', 'yield', 'of', 'in'],
  java: ['import', 'package', 'throws', 'yield'],
  cpp: ['co_return', 'co_await', 'co_yield'],
  c: [],
  sql: [],
};
const CODEX_NOT_CALLS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'sizeof', 'typeof', 'function', 'def', 'class', 'elif', 'and', 'or', 'not', 'in', 'is', 'with', 'except', 'print_function', 'new', 'super', 'this', 'throw', 'await', 'yield', 'lambda', 'SELECT', 'FROM', 'WHERE', 'VALUES', 'IN', 'INTO', 'EXISTS', 'ON', 'AS', 'AND', 'OR', 'NOT']);

function codexaModeLanguage(mode) {
  const name = typeof mode === 'string' ? mode : (mode && mode.name) || '';
  if (/python/.test(name)) return 'python';
  if (/java$|x-java/.test(name)) return 'java';
  if (/x-c\+\+|c\+\+src/.test(name)) return 'cpp';
  if (/x-csrc/.test(name)) return 'c';
  if (/sql/.test(name)) return 'sql';
  if (/javascript|typescript|json/.test(name)) return 'javascript';
  return '';
}

function attachCodexaSyntaxOverlay(cm) {
  if (!cm || cm._codexaOverlay) return;
  const sets = {};
  const controlFor = lang => sets[lang] || (sets[lang] = new Set([...CODEX_CONTROL.common, ...(CODEX_CONTROL[lang] || [])]));
  const overlay = {
    token(stream) {
      const lang = codexaModeLanguage(cm.getOption('mode'));
      if (!lang || lang === 'sql') { stream.skipToEnd(); return null; }
      if (stream.match(/^[A-Za-z_$][\w$]*/)) {
        const word = stream.current();
        const before = stream.string.charAt(stream.start - 1);
        if (before !== '.' && controlFor(lang).has(word)) return 'ctl';
        if (/^\s*\(/.test(stream.string.slice(stream.pos)) && !CODEX_NOT_CALLS.has(word)) {
          return /^[A-Z][a-z]/.test(word) && lang !== 'python' ? 'cls' : 'fn';
        }
        if (lang !== 'python' && /^[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)*$/.test(word)) return 'cls';
        return null;
      }
      if (stream.match(/^\d[\w.]*/)) return null;
      stream.next();
      return null;
    },
  };
  cm._codexaOverlay = overlay;
  cm.addOverlay(overlay, { opaque: false });
}

if (typeof CodeMirror !== 'undefined' && CodeMirror.defineInitHook) {
  CodeMirror.defineInitHook(cm => { try { attachCodexaSyntaxOverlay(cm); } catch (_) {} });
}

CodeMirror.registerHelper('hint', 'codexaKeywords', cm => codexaKeywordHint(cm, cm._codexaKeywordLanguage));

function attachCodexaKeywordHints(cm, languageGetter) {
  if (!cm || cm._codexaKeywordHintsAttached) return;
  cm._codexaKeywordHintsAttached = true;
  cm._codexaKeywordLanguage = languageGetter || 'mongodb';
  const show = () => cm.showHint({ hint: CodeMirror.hint.codexaKeywords, completeSingle: false });
  const keys = Object.assign({}, cm.getOption('extraKeys') || {}, {
    'Ctrl-Space': show,
    'Cmd-Space': show
  });
  cm.setOption('extraKeys', keys);
  cm.on('inputRead', (instance, change) => {
    if (!change || !change.text || !/^[A-Za-z_$]$/.test(change.text[0] || '')) return;
    const lang = typeof cm._codexaKeywordLanguage === 'function' ? cm._codexaKeywordLanguage() : cm._codexaKeywordLanguage;
    if (lang === 'mongodb' && cm.getOption('mode') === 'javascript' && cm === (typeof editor !== 'undefined' ? editor : null)) return; // Mongo hints below
    if (instance.state.completionActive) return;
    show();
  });
}

function setupMongoIntelliSense() {
  if (typeof CodeMirror === 'undefined') return;

  const COLLECTIONS_INFO = [
    { text: "users", displayText: "users — Customer profile accounts" },
    { text: "orders", displayText: "orders — System purchase orders" },
    { text: "inventory", displayText: "inventory — Product stock levels" },
    { text: "shipments", displayText: "shipments — Logistical delivery tracking" },
    { text: "elite", displayText: "elite — Premium subscriber transactions" }
  ];

  const METHODS_INFO = [
    { text: "find", displayText: "find(query) — Queries documents in collection" },
    { text: "findOne", displayText: "findOne(query) — Finds first matching document" },
    { text: "aggregate", displayText: "aggregate(pipeline) — Multi-stage aggregation" },
    { text: "countDocuments", displayText: "countDocuments(query) — Counts matching documents" },
    { text: "distinct", displayText: "distinct(field, query) — Gets unique values of a field" },
    { text: "insertOne", displayText: "insertOne(doc) — Inserts a document" },
    { text: "updateOne", displayText: "updateOne(filter, update) — Modifies a document" },
    { text: "sort", displayText: "sort(spec) — Sorts results cursor" },
    { text: "limit", displayText: "limit(num) — Restricts maximum result count" },
    { text: "skip", displayText: "skip(num) — Skips starting results" }
  ];

  const OPERATORS_INFO = [
    // Stages
    { text: "$match", displayText: "$match — Filters input documents" },
    { text: "$group", displayText: "$group — Groups documents and computes aggregates" },
    { text: "$project", displayText: "$project — Reshapes or projects document fields" },
    { text: "$sort", displayText: "$sort — Reorders document stream" },
    { text: "$limit", displayText: "$limit — Restricts stream to first N documents" },
    { text: "$skip", displayText: "$skip — Skips first N documents" },
    { text: "$lookup", displayText: "$lookup — Performs left outer join to another collection" },
    { text: "$unwind", displayText: "$unwind — Deconstructs array field into document stream" },
    { text: "$addFields", displayText: "$addFields — Adds new fields to documents" },
    { text: "$facet", displayText: "$facet — Processes multiple parallel pipelines" },
    // Aggregation/Query Operators
    { text: "$sum", displayText: "$sum — Computes sum of values" },
    { text: "$avg", displayText: "$avg — Computes average of values" },
    { text: "$min", displayText: "$min — Finds minimum value" },
    { text: "$max", displayText: "$max — Finds maximum value" },
    { text: "$gt", displayText: "$gt — Greater-than comparison operator" },
    { text: "$gte", displayText: "$gte — Greater-than-or-equal comparison" },
    { text: "$lt", displayText: "$lt — Less-than comparison operator" },
    { text: "$lte", displayText: "$lte — Less-than-or-equal comparison" },
    { text: "$in", displayText: "$in — Checks if value is in array" },
    { text: "$exists", displayText: "$exists — Matches documents with specified field" }
  ];

  const KEYWORDS_INFO = [
    { text: "db", displayText: "db — The database instance object" }
  ];

  function getCollectionsSuggestions() {
    const colls = [...COLLECTIONS_INFO];
    try {
      const custom = JSON.parse(localStorage.getItem(accountStorageKey('mongosandbox_custom_collections')) || '{}');
      Object.keys(custom).forEach(name => {
        if (!colls.some(c => c.text === name)) {
          colls.push({ text: name, displayText: `${name} — Custom uploaded dataset` });
        }
      });
    } catch(e) {}
    return colls;
  }

  CodeMirror.registerHelper("hint", "javascript", function(cm) {
    const cur = cm.getCursor();
    const lineText = cm.getLine(cur.line);
    const textBefore = lineText.substring(0, cur.ch);
    
    let list = [];
    let from = cur;
    let to = cur;
    
    // Check if we are typing a collection name (right after "db." or "db.xyz")
    const dbMatch = textBefore.match(/db\.([a-zA-Z0-9_]*)$/);
    // Check if we are typing a method name (after "db.collectionName." or chaining)
    const methodMatch = textBefore.match(/(?:\.[a-zA-Z0-9_]+|[)]+)\.([a-zA-Z0-9_]*)$/);
    // Check if we are typing an operator (starting with $)
    const operatorMatch = textBefore.match(/\$([a-zA-Z0-9_]*)$/);
    // Otherwise general word matching
    const generalMatch = textBefore.match(/([a-zA-Z0-9_]+)$/);
    
    if (dbMatch) {
      const typed = dbMatch[1].toLowerCase();
      const allColls = getCollectionsSuggestions();
      list = allColls.filter(c => c.text.toLowerCase().includes(typed));
      from = CodeMirror.Pos(cur.line, cur.ch - dbMatch[1].length);
    } else if (methodMatch) {
      const typed = methodMatch[1].toLowerCase();
      list = METHODS_INFO.filter(m => m.text.toLowerCase().includes(typed));
      from = CodeMirror.Pos(cur.line, cur.ch - methodMatch[1].length);
    } else if (operatorMatch) {
      const typed = operatorMatch[1].toLowerCase();
      list = OPERATORS_INFO.filter(o => o.text.toLowerCase().includes(typed));
      from = CodeMirror.Pos(cur.line, cur.ch - operatorMatch[0].length); // replace starting from '$'
    } else if (generalMatch) {
      const typed = generalMatch[1].toLowerCase();
      from = CodeMirror.Pos(cur.line, cur.ch - generalMatch[1].length);
      const words = [...codexaDocumentWords(cm, cur.line, from.ch).entries()]
        .filter(([w]) => w !== generalMatch[1] && w.toLowerCase().startsWith(typed))
        .sort((a, b) => b[1] - a[1])
        .map(([w]) => ({ text: w, displayText: w }));
      list = [...KEYWORDS_INFO.filter(k => k.text.toLowerCase().startsWith(typed)), ...words.filter(w => w.text !== 'db')];
    }
    
    if (!list.length) return null;
    
    return {
      list: list.map(item => ({
        text: item.text,
        displayText: item.displayText
      })),
      from: from,
      to: to
    };
  });
}
