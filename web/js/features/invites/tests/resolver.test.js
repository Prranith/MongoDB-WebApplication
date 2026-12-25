import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { parseInvite } from '../model/invite.js';
import { InviteResolver } from '../services/invite-resolver.js';

const resolverWith = (lookup) => new InviteResolver({ roomIds: { lookup } });

describe('InviteResolver', () => {
  it('redirects to the page of the room kind', async () => {
    const outcome = await resolverWith(async (roomId) => ({ roomId, kind: 'meeting' })).resolve(parseInvite('123 4567 8901'));
    assert.deepEqual(outcome, { target: '/meetings/12345678901' });
  });

  it('reports invalid numbers without asking the registry', async () => {
    let asked = false;
    const outcome = await resolverWith(async () => { asked = true; }).resolve(parseInvite('nope'));
    assert.equal(outcome.failure, 'invalid');
    assert.equal(asked, false);
  });

  it('reports rooms nobody owns, offline errors and stays quiet when aborted', async () => {
    const invite = parseInvite('12345678901');
    assert.deepEqual(await resolverWith(async () => ({ roomId: '12345678901', kind: null, display: '123 4567 8901' })).resolve(invite),
      { failure: 'missing', display: '123 4567 8901' });
    const offline = await resolverWith(async () => { throw Object.assign(new Error('x'), { status: 0 }); }).resolve(invite);
    assert.equal(offline.failure, 'offline');
    const controller = new AbortController();
    controller.abort();
    assert.equal(await resolverWith(async () => ({ roomId: '1', kind: 'exam' })).resolve(invite, { signal: controller.signal }), null);
  });
});
