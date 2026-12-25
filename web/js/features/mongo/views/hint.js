/**
 * CodeMirror hint provider for .mongodb files: collections (practice and the
 * user's own), methods, $operators and snippet prefixes; falls back to the
 * shared word hint elsewhere.
 */
import { wordHint } from '../../../ui/code-editor.js';
import { mongoCompletions } from '../domain/completion.js';

/**
 * @param {{catalog: import('../services/catalog.js').MongoCatalog, snippets: import('../services/snippets.js').SnippetLibrary}} deps
 * @returns {(cm: object, language: string) => object|null}
 */
export function createMongoHint({ catalog, snippets }) {
  // Warm the lists so the first popup has them; failures just mean fewer suggestions.
  const warm = () => {
    if (!catalog.practiceLoaded.length) catalog.practice().catch(() => {});
    if (!snippets.loaded.length) snippets.load().catch(() => {});
  };
  return (cm, language) => {
    warm();
    const cursor = cm.getCursor();
    const before = cm.getLine(cursor.line).slice(0, cursor.ch);
    const result = mongoCompletions(before, { collections: catalog.collections(), snippets: snippets.loaded });
    if (!result) return wordHint(cm, language);
    return {
      list: result.items.map((item) => ({ text: item.text, displayText: item.label, className: `mongo-hint mongo-hint-${item.kind}` })),
      from: { line: cursor.line, ch: result.start },
      to: cursor,
    };
  };
}
