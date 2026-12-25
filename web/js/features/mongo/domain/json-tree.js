/**
 * Turning query results (Extended JSON) into display models (pure):
 * tree nodes, a flat table, highlighted JSON and type inference.
 */

/** BSON-ish type of a value as shown in the result tree. */
export function typeOf(value) {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'object') {
    if ('$oid' in value) return 'objectid';
    if ('$date' in value) return 'date';
    if ('$numberDecimal' in value || '$numberLong' in value || '$numberInt' in value || '$numberDouble' in value) return 'number';
    return 'object';
  }
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'string') return 'string';
  return 'unknown';
}

/** Short display text for a value. */
export function displayValue(value) {
  const type = typeOf(value);
  return Object.hasOwn(DISPLAY, type) ? DISPLAY[type](value) : String(value);
}

/** Value type -> its short display text. */
const DISPLAY = Object.freeze({
  null: () => 'null',
  objectid: (value) => `ObjectId("${value.$oid}")`,
  date: (value) => formatDate(value.$date),
  array: (value) => `Array [${value.length}]`,
  object: (value) => `Object {${Object.keys(value).length}}`,
  string: (value) => `"${value}"`,
  number: (value) => (typeof value === 'object' ? String(Object.values(value)[0]) : String(value)),
});

function formatDate(raw) {
  const value = typeof raw === 'object' && raw !== null ? raw.$numberLong ?? '' : raw;
  const date = new Date(typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toISOString();
}

/** Children of a value as [key, value] pairs (empty for scalars). */
export function childrenOf(value) {
  const type = typeOf(value);
  if (type === 'array') return value.map((item, index) => [`[${index}]`, item]);
  if (type === 'object') return Object.entries(value);
  return [];
}

/**
 * Documents as a table: columns are top-level keys in first-seen order ("_id" first).
 * Nested values are shown as compact JSON.
 * @returns {{columns: string[], rows: string[][]}}
 */
export function toTable(documents, { maxColumns = 40, maxCell = 120 } = {}) {
  const docs = documents.map((doc) => (typeOf(doc) === 'object' ? doc : { value: doc }));
  const columns = [];
  for (const doc of docs.slice(0, 500)) {
    for (const key of Object.keys(doc)) if (!columns.includes(key)) columns.push(key);
  }
  columns.sort((a, b) => (a === '_id' ? -1 : b === '_id' ? 1 : 0));
  const shown = columns.slice(0, maxColumns);
  const cell = (value) => {
    if (value === undefined) return '';
    const type = typeOf(value);
    const text = type === 'object' || type === 'array' ? JSON.stringify(value) : type === 'string' ? value : displayValue(value);
    return text.length > maxCell ? `${text.slice(0, maxCell - 1)}…` : text;
  };
  return { columns: shown, rows: docs.map((doc) => shown.map((key) => cell(doc[key]))) };
}

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (text) => text.replace(/[&<>"']/g, (ch) => ESCAPES[ch]);
const TOKEN = /("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;

/**
 * Syntax-highlight JSON text. Every piece is escaped before it is wrapped,
 * so the result is safe to insert as HTML.
 */
export function highlightJson(text) {
  const source = String(text ?? '');
  let out = '';
  let last = 0;
  for (const match of source.matchAll(TOKEN)) {
    out += escape(source.slice(last, match.index));
    const token = match[0];
    let kind = 'num';
    if (token.startsWith('"')) kind = match[2] ? 'key' : 'str';
    else if (token === 'true' || token === 'false') kind = 'bool';
    else if (token === 'null') kind = 'null';
    out += `<span class="mongo-json-${kind}">${escape(token)}</span>`;
    last = match.index + token.length;
  }
  return out + escape(source.slice(last));
}
