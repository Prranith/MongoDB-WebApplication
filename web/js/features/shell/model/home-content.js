/**
 * What the home page shows: destinations (gated by enabled features),
 * visitor counters and footer links. Pure data and formatting.
 */

/** Hero buttons and feature cards. `feature` is the frontend feature that serves the page. */
export const DESTINATIONS = Object.freeze([
  {
    feature: 'workspace', href: '/workspace', action: 'Enter Workspace', tone: 'primary', title: 'Workspace',
    text: 'Write and run Python, C, C++ and Java, and practise SQL and MongoDB on bundled datasets.',
  },
  {
    feature: 'meeting', href: '/meetings', action: 'Meet', tone: 'meet', title: 'Meetings',
    text: 'Talk through an exercise with video, chat and a shared editor in one room.',
  },
  {
    feature: 'exam', href: '/exams', action: 'Exam Portal', tone: 'exam', title: 'Exams',
    text: 'Build question papers, run proctored exams and follow the live leaderboard.',
  },
]);

/** Server-rendered pages linked from the footer (plain links, not app routes). */
export const FOOTER_LINKS = Object.freeze([
  { href: '/about', label: 'About' },
  { href: '/guides/sql-playground', label: 'SQL guide' },
  { href: '/guides/mongodb-playground', label: 'MongoDB guide' },
  { href: '/faq', label: 'FAQ' },
  { href: '/privacy', label: 'Privacy' },
  { href: '/terms', label: 'Terms' },
  { href: '/contact', label: 'Contact' },
]);

/**
 * Destinations whose feature is enabled.
 * @param {(name: string) => boolean} isEnabled
 */
export function availableDestinations(isEnabled) {
  return DESTINATIONS.filter((destination) => isEnabled(destination.feature));
}

/**
 * Compact counter text: 999 -> "999", 1250 -> "1.3K", 2400000 -> "2.4M".
 * @param {unknown} value
 * @returns {string} "—" for missing or invalid values
 */
export function formatCount(value) {
  const n = Number(value);
  if (value === null || value === undefined || !Number.isFinite(n) || n < 0) return '—';
  if (n < 1000) return String(Math.round(n));
  const [divisor, suffix] = n < 1e6 ? [1e3, 'K'] : n < 1e9 ? [1e6, 'M'] : [1e9, 'B'];
  const scaled = n / divisor;
  return `${scaled >= 100 ? Math.round(scaled) : scaled.toFixed(1).replace(/\.0$/, '')}${suffix}`;
}

/**
 * The counters shown on the home page, from an "analytics:summary" payload.
 * @param {object|null} summary
 * @returns {{id: string, label: string, value: string, live?: boolean}[]} empty when there is no summary
 */
export function homeCounters(summary) {
  if (!summary || typeof summary !== 'object') return [];
  return [
    { id: 'active', label: 'Active now', value: formatCount(summary.activeUsers), live: true },
    { id: 'visitors', label: 'Visitors', value: formatCount(summary.uniqueVisitors) },
    { id: 'visits', label: 'Total visits', value: formatCount(summary.launches) },
  ];
}
