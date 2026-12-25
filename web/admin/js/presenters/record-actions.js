/**
 * Operator actions on records (Command registry, no DOM). Every entry has the
 * same contract, (api, record) => {run, success, confirm, after}, where
 * `after` is 'reopen' (reload the drawer) or 'close' (the record is gone).
 * drawer-record.js bindRecordActions() runs them.
 */
import { EXAM_ACTIONS } from './exam-detail.js';

/** User drawer actions; the record is the user summary ({id, email, status}). */
export const USER_ACTIONS = Object.freeze({
  revoke: (api, u) => ({
    run: () => api.revokeUserSessions(u.id),
    success: (r) => `Signed out of ${r?.revoked ?? 0} session(s)`,
    confirm: { title: 'Sign this user out everywhere?', body: `${u.email} will need to sign in again on every device.`, confirmLabel: 'Sign out' },
    after: 'reopen',
  }),
  status: (api, u) => {
    const suspend = u.status !== 'suspended';
    return {
      run: () => api.setUserStatus(u.id, suspend ? 'suspended' : 'active'),
      success: suspend ? 'User suspended and signed out' : 'User reactivated',
      confirm: suspend
        ? { title: 'Suspend this account?', body: `${u.email} is signed out everywhere and cannot sign in until reactivated.`, confirmLabel: 'Suspend', danger: true }
        : { title: 'Reactivate this account?', body: `${u.email} will be able to sign in again.`, confirmLabel: 'Reactivate' },
      after: 'reopen',
    };
  },
  delete: (api, u) => ({
    run: () => api.deleteUser(u.id),
    success: 'User deleted',
    confirm: { title: 'Permanently delete this user?', body: `${u.email} and their data are removed. This cannot be undone.`, confirmLabel: 'Delete user', danger: true },
    after: 'close',
  }),
});

/** Meeting drawer actions; the record is the meeting detail ({roomId}). */
export const MEETING_ACTIONS = Object.freeze({
  close: (api, m) => ({
    run: () => api.closeMeeting(m.roomId),
    success: 'Meeting closed',
    confirm: { title: 'Close this meeting room?', body: 'Everyone in the room is disconnected and the room is removed.', confirmLabel: 'Close room', danger: true },
    after: 'close',
  }),
});

/** Job drawer actions; the record is the job ({id}). */
export const JOB_ACTIONS = Object.freeze({
  retry: (api, j) => ({
    run: () => api.retryJob(j.id),
    success: 'Job re-queued',
    confirm: { title: 'Retry this job?', body: 'It is queued again and runs with its original payload.', confirmLabel: 'Retry' },
    after: 'reopen',
  }),
});

/**
 * Exam drawer actions (Adapter over EXAM_ACTIONS): the record is the
 * ExamDetailPresenter, which already builds the spec for its room.
 */
export const EXAM_RECORD_ACTIONS = Object.freeze(Object.fromEntries(
  Object.keys(EXAM_ACTIONS).map((kind) => [kind, (api, exam) => exam.action(kind)]),
));
