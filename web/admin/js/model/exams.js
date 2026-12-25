/** Pure exam view models (no DOM): list filters, media kinds and question titles. */

/** Exam list filters; "live,waiting" is the server's comma list for active rooms. */
export const EXAM_STATUSES = [['live,waiting', 'Active (live + waiting)'], ['live', 'Live'], ['waiting', 'Waiting'],
  ['ended', 'Ended'], ['', 'All exams']];

/** How the media tab shows a file. */
export function mediaKind(mimeType) {
  const type = String(mimeType ?? '');
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('video/')) return 'video';
  return 'file';
}

/** Question title by id, for media and audit tables. */
export const questionTitles = (paper) =>
  Object.fromEntries((paper?.questions ?? []).map((q) => [String(q.id), q.title || q.id]));
