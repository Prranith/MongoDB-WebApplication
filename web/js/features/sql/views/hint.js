/**
 * CodeMirror hint provider for SQL: tables and columns of the active file's
 * sandbox first, then the shared word/keyword hints.
 */
import { wordHint } from '../../../ui/code-editor.js';
import { sqlCompletions } from '../domain/completion.js';

/**
 * @param {{tables: import('../services/tables.js').SqlTables, activePath: () => string|null}} deps
 * @returns {(cm: object, language: string) => object|null}
 */
export function createSqlHint({ tables, activePath }) {
  return (cm, language) => {
    if (!tables.practiceLoaded.length) tables.practice().catch(() => {});
    const cursor = cm.getCursor();
    const before = cm.getLine(cursor.line).slice(0, cursor.ch);
    const result = sqlCompletions(before, tables.forFile(activePath()));
    const words = wordHint(cm, language);
    if (!result) return words;
    const list = result.items.map((item) => ({ text: item.text, displayText: item.label, className: `sql-hint sql-hint-${item.kind}` }));
    const from = { line: cursor.line, ch: result.start };
    // Keep keyword/word suggestions that replace the same range, after ours.
    if (words && words.from?.ch === from.ch && Array.isArray(words.list)) {
      const taken = new Set(result.items.map((item) => item.text));
      for (const entry of words.list) {
        const text = typeof entry === 'string' ? entry : entry.text;
        if (!taken.has(text)) list.push(entry);
      }
    }
    return { list, from, to: cursor };
  };
}
