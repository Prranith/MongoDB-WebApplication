/**
 * Where the old app's paths lead now. DOM-free.
 *
 * `/<studentId>/submission` was the mentor's view of one student's answers in
 * the room open in that browser. The id alone does not name the room, so the
 * room comes from this browser's memory: the mentor's current room opens on
 * its Results tab with that student's answers; a student's current room
 * opens normally; anything else goes to the exam portal ("Your exams").
 */

const STUDENT_ID = /^[0-9a-f]{12}$/;

/**
 * @param {string} studentId
 * @param {{mentorRoom?: string|null, participantRoom?: string|null}} remembered  active room ids for the account
 * @returns {string} the path to go to
 */
export function legacySubmissionTarget(studentId, { mentorRoom = null, participantRoom = null } = {}) {
  const id = String(studentId ?? '').trim().toLowerCase();
  if (mentorRoom && STUDENT_ID.test(id)) return `/exams/${encodeURIComponent(mentorRoom)}?tab=results&student=${id}`;
  if (participantRoom) return `/exams/${encodeURIComponent(participantRoom)}`;
  return '/exams';
}
