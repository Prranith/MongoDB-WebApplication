/**
 * SQL completion (pure): table names after FROM/JOIN/INTO/UPDATE/TABLE,
 * column names after `table.`, otherwise tables and columns that match the
 * word being typed. The CodeMirror adapter merges these with word hints.
 */

const TABLE_CONTEXT = /\b(?:from|join|into|update|table|describe)\s+["`]?(\w*)$/i;

/**
 * @param {string} before line text up to the cursor
 * @param {{name: string, columns: {name: string, type?: string}[]}[]} tables
 * @returns {{start: number, items: {text: string, label: string, kind: 'table'|'column'}[]} | null}
 */
export function sqlCompletions(before, tables) {
  const text = String(before ?? '');
  const list = Array.isArray(tables) ? tables : [];

  const dotted = text.match(/\b(\w+)\.(\w*)$/);
  if (dotted) {
    const table = list.find((t) => t.name.toLowerCase() === dotted[1].toLowerCase());
    if (!table) return null;
    const typed = dotted[2].toLowerCase();
    const items = table.columns
      .filter((c) => c.name.toLowerCase().startsWith(typed))
      .map((c) => ({ text: c.name, label: `${c.name} — ${c.type || 'column'}`, kind: 'column' }));
    return items.length ? { start: text.length - dotted[2].length, items } : null;
  }

  const tableContext = text.match(TABLE_CONTEXT);
  if (tableContext) {
    const typed = tableContext[1].toLowerCase();
    const items = list
      .filter((t) => t.name.toLowerCase().startsWith(typed))
      .map((t) => ({ text: t.name, label: `${t.name} — table${t.rowCount != null ? ` · ${t.rowCount} rows` : ''}`, kind: 'table' }));
    return items.length ? { start: text.length - tableContext[1].length, items } : null;
  }

  const word = text.match(/(?:^|[^\w.])(\w+)$/);
  if (!word) return null;
  const typed = word[1].toLowerCase();
  const seen = new Set();
  const items = [];
  for (const table of list) {
    if (table.name.toLowerCase().startsWith(typed) && !seen.has(table.name)) {
      seen.add(table.name);
      items.push({ text: table.name, label: `${table.name} — table`, kind: 'table' });
    }
  }
  for (const table of list) {
    for (const column of table.columns) {
      if (column.name.toLowerCase().startsWith(typed) && !seen.has(column.name)) {
        seen.add(column.name);
        items.push({ text: column.name, label: `${column.name} — ${table.name}.${column.type || 'column'}`, kind: 'column' });
      }
    }
  }
  return items.length ? { start: text.length - word[1].length, items } : null;
}
