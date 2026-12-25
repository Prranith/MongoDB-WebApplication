import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { AccountService } from '../services/account-service.js';
import { Authenticator } from '../services/authenticator.js';
import { collegeLoader } from '../services/college-directory.js';
import { PEOPLE_PAGE_SIZE, PeopleDirectory } from '../services/people-directory.js';
import { SessionController } from '../session.js';
import { Store } from '../../../core/store.js';

/** A session double that records what it was told. */
function fakeSession(user = null) {
  const calls = [];
  return {
    calls,
    user,
    signedIn: (u, options) => calls.push(['signedIn', u, options]),
    updated: (u) => calls.push(['updated', u]),
    cleared: () => calls.push(['cleared']),
    signOut: async () => calls.push(['signOut']),
  };
}

describe('Authenticator', () => {
  it('signs in and records the user', async () => {
    const session = fakeSession();
    const auth = new Authenticator({ auth: { signIn: async (body) => ({ user: { id: 'u1', body } }) }, session });
    const user = await auth.signIn({ email: 'a@b.co', password: 'pw' });
    assert.deepEqual(user.body, { email: 'a@b.co', password: 'pw' });
    assert.deepEqual(session.calls, [['signedIn', user, { created: false }]]);
  });

  it('returns the email a sign-up code went to, falling back to the one typed', async () => {
    const session = fakeSession();
    const withEmail = new Authenticator({ auth: { signup: async () => ({ email: 'norm@b.co' }) }, session });
    const without = new Authenticator({ auth: { signup: async () => null }, session });
    assert.equal(await withEmail.startSignup({ name: 'A', email: 'Norm@b.co', password: 'x', college: 'C' }), 'norm@b.co');
    assert.equal(await without.startSignup({ name: 'A', email: 'typed@b.co', password: 'x', college: 'C' }), 'typed@b.co');
    assert.deepEqual(session.calls, []);
  });

  it('marks a verified sign-up as a new account', async () => {
    const session = fakeSession();
    const auth = new Authenticator({ auth: { verifySignup: async ({ email, code }) => ({ user: { id: 'u2', email, code } }) }, session });
    const user = await auth.verifySignup({ email: 'a@b.co', code: '123456' });
    assert.equal(user.code, '123456');
    assert.deepEqual(session.calls, [['signedIn', user, { created: true }]]);
  });

  it('forgets the session after a password reset, not before', async () => {
    const session = fakeSession();
    const sent = [];
    const auth = new Authenticator({ auth: { resetPassword: async (body) => { sent.push(body); } }, session });
    await auth.resetPassword({ token: 't', newPassword: 'n' });
    assert.deepEqual(sent, [{ token: 't', newPassword: 'n' }]);
    assert.deepEqual(session.calls, [['cleared']]);

    const failing = new Authenticator({ auth: { resetPassword: async () => { throw new Error('bad'); } }, session: fakeSession() });
    await assert.rejects(failing.resetPassword({ token: 't', newPassword: 'n' }), /bad/);
  });

  it('passes resend and forgot straight through', async () => {
    const seen = [];
    const auth = new Authenticator({
      auth: { resendCode: async (e) => seen.push(['resend', e]), forgotPassword: async (e) => seen.push(['forgot', e]) },
      session: fakeSession(),
    });
    await auth.resendCode('a@b.co');
    await auth.forgotPassword('c@d.co');
    assert.deepEqual(seen, [['resend', 'a@b.co'], ['forgot', 'c@d.co']]);
  });
});

describe('AccountService', () => {
  const build = () => {
    const session = fakeSession({ id: 'me' });
    const sent = [];
    const users = {
      updateMe: async (changes) => { sent.push(changes); return { id: 'me', ...changes }; },
      deleteMe: async () => { sent.push('deleted'); },
    };
    const auth = { changePassword: async (body) => { sent.push(body); } };
    return { session, sent, account: new AccountService({ users, auth, session }) };
  };

  it('writes every profile change back to the session', async () => {
    const { session, sent, account } = build();
    await account.updateProfile({ name: 'Ada' });
    await account.savePreferences({ emailNotifications: false });
    await account.saveLinks([{ label: 'GH', url: 'https://github.com/a' }]);
    await account.saveImage('avatar', '');
    assert.deepEqual(sent, [
      { name: 'Ada' },
      { preferences: { emailNotifications: false } },
      { links: [{ label: 'GH', url: 'https://github.com/a' }] },
      { avatar: '' },
    ]);
    assert.deepEqual(session.calls.map(([kind]) => kind), ['updated', 'updated', 'updated', 'updated']);
    assert.equal(account.user.id, 'me');
  });

  it('does not touch the session when a save fails', async () => {
    const session = fakeSession({ id: 'me' });
    const account = new AccountService({ users: { updateMe: async () => { throw new Error('nope'); } }, auth: {}, session });
    await assert.rejects(account.updateProfile({ name: 'x' }), /nope/);
    assert.deepEqual(session.calls, []);
  });

  it('changes the password without touching the session', async () => {
    const { session, sent, account } = build();
    await account.changePassword({ currentPassword: 'a', newPassword: 'b', confirm: 'ignored' });
    assert.deepEqual(sent, [{ currentPassword: 'a', newPassword: 'b' }]);
    assert.deepEqual(session.calls, []);
  });

  it('clears the session after deleting the account and signs out through the session', async () => {
    const { session, sent, account } = build();
    await account.deleteAccount();
    await account.signOut();
    assert.deepEqual(sent, ['deleted']);
    assert.deepEqual(session.calls, [['cleared'], ['signOut']]);
  });
});

describe('PeopleDirectory and colleges', () => {
  it('searches a page at a time and reads profiles', async () => {
    const seen = [];
    const people = new PeopleDirectory({
      search: async (q, options) => { seen.push([q, options]); return { items: [], nextCursor: null }; },
      get: async (id) => ({ id }),
    });
    await people.search('ada', { cursor: 'c1' });
    assert.deepEqual(seen, [['ada', { limit: PEOPLE_PAGE_SIZE, cursor: 'c1' }]]);
    assert.deepEqual(await people.profile('u9'), { id: 'u9' });
  });

  it('shares one college request and retries after a failure', async () => {
    let calls = 0;
    let fail = true;
    const load = collegeLoader({
      colleges: async () => {
        calls += 1;
        if (fail) throw new Error('offline');
        return { items: ['MIT'], otherValue: 'Other' };
      },
    });
    await assert.rejects(load(), /offline/);
    fail = false;
    const [a, b] = await Promise.all([load(), load()]);
    assert.equal(a, b);
    assert.equal(calls, 2);
  });
});

describe('SessionController', () => {
  /** A real store, a scripted auth client and a recording event bus. */
  function harness({ session = async () => ({ authenticated: false }), signOut = async () => {} } = {}) {
    const emitted = [];
    const store = new Store({ user: null, ready: false });
    const controller = new SessionController({
      store,
      auth: { session, signOut },
      events: { emit: (type, payload) => emitted.push([type, payload?.user?.id ?? null]) },
    });
    return { controller, store, emitted };
  }

  /** Run `fn` with console.warn silenced (the controller logs failures). */
  async function quietly(fn) {
    const warn = console.warn;
    console.warn = () => {};
    try { return await fn(); } finally { console.warn = warn; }
  }

  it('restores a signed-in session and announces it', async () => {
    const { controller, store, emitted } = harness({ session: async () => ({ authenticated: true, user: { id: 'u1' } }) });
    await controller.load();
    await controller.whenReady();
    assert.deepEqual([store.get('user'), store.get('ready')], [{ id: 'u1' }, true]);
    assert.equal(controller.user.id, 'u1');
    assert.deepEqual(emitted, [['auth:changed', 'u1']]);
  });

  it('treats a failed restore as signed out, still marks ready and announces', async () => {
    const { controller, store, emitted } = harness({ session: async () => { throw new Error('offline'); } });
    await quietly(() => controller.load());
    await controller.whenReady();
    assert.deepEqual([store.get('user'), store.get('ready')], [null, true]);
    assert.deepEqual(emitted, [['auth:changed', null]]);
  });

  it('announces sign-in, and a created account separately', () => {
    const { controller, emitted } = harness();
    controller.signedIn({ id: 'u2' }, { created: true });
    assert.deepEqual(emitted, [['auth:changed', 'u2'], ['auth:account-created', 'u2']]);
  });

  it('stays quiet on a profile update or a repeated clear', () => {
    const { controller, store, emitted } = harness();
    controller.signedIn({ id: 'u3', name: 'A' });
    controller.updated({ id: 'u3', name: 'B' });
    assert.equal(store.get('user').name, 'B');
    controller.cleared();
    controller.cleared();
    assert.deepEqual(emitted, [['auth:changed', 'u3'], ['auth:changed', null]]);
  });

  it('clears the local session even when the sign-out request fails', async () => {
    const { controller, store, emitted } = harness({ signOut: async () => { throw new Error('down'); } });
    controller.signedIn({ id: 'u4' });
    await quietly(() => controller.signOut());
    assert.equal(store.get('user'), null);
    assert.deepEqual(emitted, [['auth:changed', 'u4'], ['auth:changed', null]]);
  });
});
