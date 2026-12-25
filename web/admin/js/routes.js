/**
 * Console navigation: history paths under /admin (the web service serves
 * index.html for any /admin/** path that is not a file).
 *
 *   /admin                 overview
 *   /admin/<section>       a section, e.g. /admin/rate-limits
 *   /admin/<section>/<id>  a section with one record open in the drawer
 *                          (users, exams, meetings, jobs)
 */

export const ROOT = '/admin';

/** Section id -> nav label, in sidebar order. */
export const SECTIONS = [
  ['overview', 'Overview'],
  ['users', 'Users'],
  ['exams', 'Exam rooms'],
  ['meetings', 'Meeting rooms'],
  ['jobs', 'Jobs'],
  ['queue', 'Queue settings'],
  ['rate-limits', 'Rate limits'],
  ['requests', 'Requests'],
  ['services', 'Services'],
  ['audit', 'Audit log'],
];

const SECTION_IDS = new Set(SECTIONS.map(([id]) => id));

/** Sections whose /<id> suffix opens a record, and the record kind. */
export const RECORD_KINDS = { users: 'user', exams: 'exam', meetings: 'meeting', jobs: 'job' };

/** Every record kind a drawer can open ("user", "exam", ...). */
export const RECORD_KIND_SET = new Set(Object.values(RECORD_KINDS));

/**
 * Where a pathname points.
 * @param {string} pathname e.g. "/admin/users/abc"
 * @returns {{section: string, record: {kind: string, id: string}|null}}
 */
export function parsePath(pathname) {
  const rest = String(pathname ?? '').replace(/\/+$/, '').slice(ROOT.length).split('/').filter(Boolean);
  const [first = 'overview', second] = rest.map(safeDecode);
  if (!SECTION_IDS.has(first)) return { section: 'overview', record: null };
  const kind = RECORD_KINDS[first];
  return { section: first, record: kind && second ? { kind, id: second } : null };
}

/**
 * The pathname for a section (and optionally one record).
 * @param {string} section
 * @param {string} [id]
 */
export function pathFor(section, id) {
  if (!SECTION_IDS.has(section) || section === 'overview') return ROOT;
  const base = `${ROOT}/${section}`;
  return id && RECORD_KINDS[section] ? `${base}/${encodeURIComponent(id)}` : base;
}

/** The section that lists records of `kind` ("user" -> "users"). */
export const sectionOfKind = (kind) =>
  Object.entries(RECORD_KINDS).find(([, k]) => k === kind)?.[0] ?? null;

function safeDecode(part) {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
}
