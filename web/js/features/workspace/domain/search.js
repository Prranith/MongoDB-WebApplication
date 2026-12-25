/**
 * Search across workspace files (pure): names, contents, or both.
 */
import { basename } from './paths.js';

const DEFAULT_LIMIT = 300;
const SNIPPET_CHARS = 160;

/**
 * @param {Array<{path: string, type: string, content?: string}>} entries files and folders
 * @param {string} query
 * @param {{scope?: 'all'|'names'|'content', matchCase?: boolean, regex?: boolean, limit?: number}} [options]
 * @returns {{results: Array<{path: string, kind: 'file'|'folder'|'content', line: number, column: number, snippet: string}>,
 *            fileCount: number, truncated: boolean, error: string|null}}
 */
export function searchFiles(entries, query, { scope = 'all', matchCase = false, regex = false, limit = DEFAULT_LIMIT } = {}) {
  const empty = { results: [], fileCount: 0, truncated: false, error: null };
  const needle = String(query ?? '');
  if (!needle.trim()) return empty;

  let find;
  try {
    find = makeMatcher(needle, { matchCase, regex });
  } catch (error) {
    return { ...empty, error: error.message };
  }

  const results = [];
  let truncated = false;
  const push = (result) => {
    if (results.length >= limit) { truncated = true; return false; }
    results.push(result);
    return true;
  };

  outer:
  for (const entry of entries) {
    const name = basename(entry.path);
    if (scope !== 'content' && find(name) >= 0) {
      if (!push({ path: entry.path, kind: entry.type === 'folder' ? 'folder' : 'file', line: 0, column: 0, snippet: entry.path })) break;
    }
    if (entry.type === 'folder' || scope === 'names') continue;
    const lines = String(entry.content ?? '').split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      const column = find(lines[index]);
      if (column < 0) continue;
      if (!push({ path: entry.path, kind: 'content', line: index + 1, column, snippet: snippetAround(lines[index], column) })) break outer;
    }
  }
  return { results, fileCount: new Set(results.map((r) => r.path)).size, truncated, error: null };
}

/** Returns a function giving the first match index in a string, or -1. */
function makeMatcher(needle, { matchCase, regex }) {
  if (regex) {
    const pattern = new RegExp(needle, matchCase ? '' : 'i');
    return (text) => {
      const match = pattern.exec(text);
      return match ? match.index : -1;
    };
  }
  const wanted = matchCase ? needle : needle.toLowerCase();
  return (text) => (matchCase ? text : text.toLowerCase()).indexOf(wanted);
}

function snippetAround(line, column) {
  const text = line.trim() ? line : ' ';
  if (text.length <= SNIPPET_CHARS) return text.trim() || ' ';
  const start = Math.max(0, column - 40);
  return `${start > 0 ? '…' : ''}${text.slice(start, start + SNIPPET_CHARS).trim()}…`;
}
