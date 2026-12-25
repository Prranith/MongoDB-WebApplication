import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ExamDetailPresenter } from '../presenters/exam-detail.js';
import { EXAM_RECORD_ACTIONS, JOB_ACTIONS, MEETING_ACTIONS, USER_ACTIONS } from '../presenters/record-actions.js';
import { RECORD_KIND_SET } from '../routes.js';

/** An api double whose every method records its call. */
const recorder = () => {
  const calls = [];
  return { calls, api: new Proxy({}, { get: (target, name) => (...args) => { calls.push([name, ...args]); return Promise.resolve({}); } }) };
};

test('user actions: revoke and status reopen, delete closes', async () => {
  const { api, calls } = recorder();
  const u = { id: 'u1', email: 'a@x.io', status: 'active' };
  const revoke = USER_ACTIONS.revoke(api, u);
  assert.equal(revoke.after, 'reopen');
  assert.equal(revoke.success({ revoked: 3 }), 'Signed out of 3 session(s)');
  assert.equal(revoke.confirm.body, 'a@x.io will need to sign in again on every device.');
  await revoke.run();
  const del = USER_ACTIONS.delete(api, u);
  assert.equal(del.after, 'close');
  assert.equal(del.confirm.danger, true);
  await del.run();
  assert.deepEqual(calls, [['revokeUserSessions', 'u1'], ['deleteUser', 'u1']]);
});

test('user status flips between suspend and reactivate', async () => {
  const { api, calls } = recorder();
  const suspend = USER_ACTIONS.status(api, { id: 'u1', email: 'a@x.io', status: 'active' });
  assert.equal(suspend.success, 'User suspended and signed out');
  assert.equal(suspend.confirm.confirmLabel, 'Suspend');
  assert.equal(suspend.confirm.danger, true);
  const reactivate = USER_ACTIONS.status(api, { id: 'u1', email: 'a@x.io', status: 'suspended' });
  assert.equal(reactivate.success, 'User reactivated');
  assert.equal(reactivate.confirm.confirmLabel, 'Reactivate');
  await suspend.run();
  await reactivate.run();
  assert.deepEqual(calls, [['setUserStatus', 'u1', 'suspended'], ['setUserStatus', 'u1', 'active']]);
});

test('meeting close and job retry specs keep their texts and follow-ups', async () => {
  const { api, calls } = recorder();
  const close = MEETING_ACTIONS.close(api, { roomId: 'r1' });
  assert.equal(close.success, 'Meeting closed');
  assert.equal(close.after, 'close');
  assert.equal(close.confirm.title, 'Close this meeting room?');
  const retry = JOB_ACTIONS.retry(api, { id: 'j1' });
  assert.equal(retry.success, 'Job re-queued');
  assert.equal(retry.after, 'reopen');
  assert.equal(retry.confirm.confirmLabel, 'Retry');
  await close.run();
  await retry.run();
  assert.deepEqual(calls, [['closeMeeting', 'r1'], ['retryJob', 'j1']]);
});

test('exam record actions adapt the presenter and expose only end and delete', async () => {
  const { api, calls } = recorder();
  const exam = new ExamDetailPresenter({ api, roomId: 'e1', signal: null });
  assert.deepEqual(Object.keys(EXAM_RECORD_ACTIONS), ['end', 'delete']);
  const end = EXAM_RECORD_ACTIONS.end(api, exam);
  assert.equal(end.after, 'reopen');
  await end.run();
  assert.equal(EXAM_RECORD_ACTIONS.delete(api, exam).after, 'close');
  assert.deepEqual(calls, [['endExam', 'e1']]);
});

test('RECORD_KIND_SET lists every drawer kind', () => {
  assert.deepEqual([...RECORD_KIND_SET].sort(), ['exam', 'job', 'meeting', 'user']);
});
