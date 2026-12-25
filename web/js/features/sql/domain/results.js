/**
 * SQL result rules (pure): when the sandbox snapshot must be kept, how to
 * summarise a result and how to show cell values.
 */

const LEADING_COMMENTS = /^\s*(?:(?:--[^\r\n]*(?:\r?\n|$))|(?:\/\*[\s\S]*?\*\/\s*))*/;
const MUTATION = /^(?:(?:with\b[\s\S]*?\b(?:insert|update|delete|replace)\b)|(?:insert|update|delete|replace|create|alter|drop|truncate)\b)/i;

/** Whether a statement changes data or schema (comments and leading whitespace ignored). */
export function isMutation(statement) {
  return MUTATION.test(String(statement ?? '').replace(LEADING_COMMENTS, '').trim());
}

/** Whether any `;`-separated statement of a script mutates (rough, quote-unaware is fine here). */
export const scriptMutates = (script) => String(script ?? '').split(';').some(isMutation);

/**
 * A file needs its own snapshot once it changed the data; plain reads of the
 * practice tables do not (so they don't fill browser storage).
 * @param {{hadSnapshot: boolean, operation?: string, query: string}} input
 */
export function shouldKeepSnapshot({ hadSnapshot, operation, query }) {
  if (hadSnapshot) return true;
  if (!operation || operation === 'select') return false;
  if (operation === 'script') return scriptMutates(query);
  return true;
}

/**
 * One-line summary: "12 rows", "UPDATE · 3 rows affected", "3 statements · 5 rows".
 * @param {{operation?: string, rowCount?: number, rows?: any[], affectedRows?: number, statements?: number}} result
 */
export function summarize(result) {
  const rows = Number.isFinite(result.rowCount) ? result.rowCount : (result.rows ?? []).length;
  const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
  const parts = [];
  if ((result.statements ?? 1) > 1) parts.push(plural(result.statements, 'statement'));
  if (result.operation && !['select', 'script'].includes(result.operation)) {
    parts.push(result.operation.toUpperCase(), `${plural(result.affectedRows ?? 0, 'row')} affected`);
  } else {
    if (result.operation === 'script' && result.affectedRows) parts.push(`${plural(result.affectedRows, 'row')} affected`);
    parts.push(plural(rows, 'row'));
  }
  return parts.join(' · ');
}

/** The count shown in the console meta: affected rows for writes, returned rows otherwise. */
export function resultCount(result) {
  if (result.operation && !['select', 'script'].includes(result.operation)) return result.affectedRows ?? 0;
  return Number.isFinite(result.rowCount) ? result.rowCount : (result.rows ?? []).length;
}

/** Display text of one cell value. */
export function cellText(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/**
 * Tables summary for the explorer from a snapshot {name: {schema, rows}}.
 * @returns {{name: string, rowCount: number, columns: {name: string, type: string, pk?: boolean, notnull?: boolean}[]}[]}
 */
export function tablesFromSnapshot(snapshot) {
  return Object.entries(snapshot ?? {}).map(([name, table]) => ({
    name,
    rowCount: Array.isArray(table?.rows) ? table.rows.length : 0,
    columns: (table?.schema ?? []).map((c) => ({ name: c.name, type: c.type || 'ANY', pk: Boolean(c.pk), notnull: Boolean(c.notnull) })),
  })).sort((a, b) => a.name.localeCompare(b.name));
}

/** "Statement 2: no such table: x" -> "no such table: x" (the statement number is shown separately). */
export const stripStatementPrefix = (message) => String(message ?? '').replace(/^Statement \d+:\s*/, '');

/** A double-quoted SQL identifier. */
export const quoteIdent = (name) => `"${String(name).replace(/"/g, '""')}"`;

/** An identifier as typed by hand: bare when it is a plain word, else quoted. */
export const bareIdent = (name) => (/^[A-Za-z_]\w*$/.test(name) ? name : quoteIdent(name));

/** Result rows ({columns, rows: any[][]}) as objects keyed by column name. */
export const rowObjects = (result) => result.rows.map((row) => Object.fromEntries(result.columns.map((c, i) => [c, row[i]])));
