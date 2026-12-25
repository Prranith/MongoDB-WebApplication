/** Account page logic that needs no DOM: completion, diffs, links, images. */

/** Data-URL limits enforced by the identity service (ProfilePolicy). */
export const IMAGE_LIMITS = Object.freeze({
  avatar: { label: 'Profile photo', maxFileBytes: 1_000_000, maxDataUrl: 1_500_000, hint: '1 MB' },
  cover: { label: 'Cover image', maxFileBytes: 1_800_000, maxDataUrl: 2_500_000, hint: '1.8 MB' },
});

/** Name to greet a user by. */
export function displayName(user) {
  return String(user?.name || user?.email?.split('@')[0] || 'CodeLeaf member');
}

/**
 * How complete a profile is, and what is missing.
 * @param {object} user UserOut
 * @returns {{percent: number, checklist: {id: string, label: string, done: boolean}[]}}
 */
export function profileCompletion(user) {
  const checklist = [
    { id: 'name', label: 'Add your name', done: Boolean(user?.name?.trim()) },
    { id: 'college', label: 'Add your college', done: Boolean(user?.college?.trim()) },
    { id: 'avatar', label: 'Upload a profile photo', done: Boolean(user?.avatar) },
    { id: 'bio', label: 'Write a short bio', done: Boolean(user?.bio?.trim()) },
    { id: 'links', label: 'Link a developer profile', done: (user?.links?.length ?? 0) > 0 },
    { id: 'verified', label: 'Verify your email', done: Boolean(user?.emailVerified) },
  ];
  const done = checklist.filter((item) => item.done).length;
  return { percent: Math.round((done / checklist.length) * 100), checklist };
}

/**
 * "Member since" text.
 * @param {string|null} createdAt ISO timestamp
 * @param {string} [locale]
 */
export function memberSince(createdAt, locale) {
  const date = createdAt ? new Date(createdAt) : null;
  if (!date || Number.isNaN(date.getTime())) return '—';
  return date.toLocaleDateString(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/**
 * Only the fields whose (trimmed) value changed.
 * @param {object} original
 * @param {object} edited
 * @returns {object} a PATCH body (possibly empty)
 */
export function changedFields(original, edited) {
  const patch = {};
  for (const [key, value] of Object.entries(edited)) {
    const next = typeof value === 'string' ? value.trim() : value;
    const before = typeof original?.[key] === 'string' ? original[key].trim() : (original?.[key] ?? '');
    if (next !== before) patch[key] = next;
  }
  return patch;
}

/**
 * Clean link rows from the form: trimmed, empty URLs dropped, default label.
 * @param {{label?: string, url?: string}[]} rows
 */
export function normalizeLinks(rows) {
  return rows
    .map((row) => ({ label: String(row.label ?? '').trim(), url: String(row.url ?? '').trim() }))
    .filter((row) => row.url)
    .map((row) => ({ label: row.label || 'Website', url: row.url }));
}

/** The URL if it is safe to put in an href (http/https only), otherwise null. */
export function safeLinkUrl(url) {
  const text = String(url ?? '').trim();
  return /^https?:\/\/[^\s]+$/i.test(text) ? text : null;
}

/**
 * Why a chosen image file cannot be used, or null.
 * @param {{type: string, size: number}} file
 * @param {'avatar'|'cover'} kind
 */
export function imageFileProblem(file, kind) {
  const limit = IMAGE_LIMITS[kind];
  if (!file || !String(file.type).startsWith('image/')) return `${limit.label} must be an image file.`;
  if (file.size > limit.maxFileBytes) return `${limit.label} must be smaller than ${limit.hint}.`;
  return null;
}

/** Whether an encoded image fits the server's limit. */
export function dataUrlFits(dataUrl, kind) {
  return String(dataUrl).startsWith('data:image/') && dataUrl.length <= IMAGE_LIMITS[kind].maxDataUrl;
}
