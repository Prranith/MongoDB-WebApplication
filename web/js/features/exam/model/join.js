/** The student's join form: validation (mirrors the server) and error wording. */

const NAME = /^[A-Za-z .'-]{3,60}$/;
const ROLL = /^[A-Z0-9-]{3,20}$/;
const SECTION = /^[A-Z0-9-]{1,10}$/;

/**
 * Clean and check the form.
 * @param {{name?: string, rollNo?: string, branch?: string, section?: string}} form
 * @returns {{profile: {name: string, rollNo: string, branch: string, section: string}, errors: Record<string, string>}}
 */
export function validateJoin(form) {
  const profile = {
    name: String(form.name ?? '').trim().replace(/\s+/g, ' '),
    rollNo: String(form.rollNo ?? '').trim().toUpperCase(),
    branch: String(form.branch ?? '').trim().replace(/\s+/g, ' ').toUpperCase(),
    section: String(form.section ?? '').trim().toUpperCase() || 'A',
  };
  const errors = {};
  if (!NAME.test(profile.name)) errors.name = 'Use 3–60 letters (spaces, dots, apostrophes and hyphens allowed).';
  if (!ROLL.test(profile.rollNo)) errors.rollNo = 'Use 3–20 letters, digits or hyphens.';
  if (!profile.branch) errors.branch = 'Enter your branch.';
  else if (profile.branch.length > 60) errors.branch = 'At most 60 characters.';
  if (!SECTION.test(profile.section)) errors.section = 'Use 1–10 letters, digits or hyphens.';
  return { profile, errors };
}

const MESSAGES = {
  IDENTITY_MISMATCH: 'You already joined this exam with different details. Use the same name and roll number as before.',
  EXAM_LOCKED: 'The mentor has locked this exam: new students cannot join right now.',
  PARTICIPANT_REMOVED: 'You were removed from this exam. Contact your mentor.',
  EXAM_FULL: 'This exam is full.',
  MENTOR_CANNOT_JOIN: 'You are the mentor of this exam, so you cannot join it as a student.',
  ALREADY_SUBMITTED: 'You have already finished this exam.',
  EXAM_ENDED: 'This exam has ended.',
  NOT_FOUND: 'No exam has this room number. Check the number with your mentor.',
};

/** A sentence for a failed join (ApiError). */
export function joinErrorMessage(error) {
  if (error?.code && MESSAGES[error.code]) return MESSAGES[error.code];
  if (error?.status === 404) return MESSAGES.NOT_FOUND;
  const fields = error?.details?.fields;
  if (error?.code === 'VALIDATION_FAILED' && error?.message) return error.message;
  return error?.message || (fields ? 'Check the highlighted fields.' : 'Could not join the exam.');
}
