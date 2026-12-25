/**
 * Workspace path helpers (pure). Paths are relative, "/"-separated, without
 * leading or trailing slashes: "src/main.py".
 */

const FORBIDDEN = /[<>:"|?*\u0000-\u001f]/;
const MAX_NAME = 120;

/** Collapse separators, drop "." segments and surrounding slashes. */
export function normalizePath(path) {
  return String(path ?? '')
    .replace(/\\/g, '/')
    .split('/')
    .filter((part) => part && part !== '.')
    .join('/');
}

/** Last segment: "src/main.py" -> "main.py". */
export const basename = (path) => normalizePath(path).split('/').pop() ?? '';

/** Parent folder: "src/main.py" -> "src"; top-level items -> "". */
export function dirname(path) {
  const parts = normalizePath(path).split('/');
  parts.pop();
  return parts.join('/');
}

/** Lower-case extension without the dot ("" when there is none). */
export function extension(path) {
  const name = basename(path);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** Name without its extension: "Main.java" -> "Main". */
export function stem(path) {
  const name = basename(path);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

export const joinPath = (parent, name) => normalizePath(parent ? `${parent}/${name}` : name);

/** Nesting depth: top-level items are 0. */
export const depthOf = (path) => Math.max(0, normalizePath(path).split('/').length - 1);

/** True when `path` is `ancestor` itself or lies inside it. */
export function isWithin(path, ancestor) {
  const target = normalizePath(path);
  const root = normalizePath(ancestor);
  return target === root || target.startsWith(`${root}/`);
}

/** Move `path` from under `from` to under `to` ("a/x" with a -> b gives "b/x"). */
export function rebase(path, from, to) {
  const target = normalizePath(path);
  const source = normalizePath(from);
  if (!isWithin(target, source)) return target;
  return normalizePath(normalizePath(to) + target.slice(source.length));
}

/**
 * Validate one file or folder name (not a path).
 * @returns {string|null} a user-facing problem, or null when the name is fine
 */
export function validateName(name) {
  const value = String(name ?? '');
  if (!value.trim()) return 'Enter a name.';
  if (value !== value.trim()) return 'Names cannot start or end with spaces.';
  if (value.includes('/') || value.includes('\\')) return 'Names cannot contain slashes.';
  if (value === '.' || value === '..') return 'That name is reserved.';
  if (FORBIDDEN.test(value)) return 'Names cannot contain < > : " | ? * or control characters.';
  if (value.length > MAX_NAME) return `Names can be at most ${MAX_NAME} characters.`;
  return null;
}
