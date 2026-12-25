import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { AUTH_STATES, AuthFlow } from '../presenters/auth-flow.js';

/** A passive dialog view that records what the presenter asked of it. */
function fakeView({ college = 'MIT', code = '123456' } = {}) {
  const log = [];
  const view = {
    log,
    isOpen: false,
    formShown: true,
    college,
    code,
    ensureOpen() { if (!view.isOpen) { view.isOpen = true; log.push(['open']); } },
    teardown() { view.isOpen = false; log.push(['teardown']); },
    render: (mode) => log.push(['render', mode]),
    status: (text, kind) => log.push(['status', text, kind]),
    showProblems: (problems) => log.push(['problems', problems.message]),
    clearProblems: () => log.push(['clear']),
    busy: (label) => {
      log.push(['busy', label]);
      return { restore: () => log.push(['restore']), get current() { return view.formShown; } };
    },
    startCooldown: () => log.push(['cooldown']),
    collegeValue: () => view.college,
    codeValue: () => view.code,
  };
  return view;
}

function fakeAuthenticator(overrides = {}) {
  const calls = [];
  const record = (name, result) => async (...args) => { calls.push([name, ...args]); return result; };
  return {
    calls,
    signIn: record('signIn', { id: 'u1' }),
    startSignup: record('startSignup', 'server@b.co'),
    verifySignup: record('verifySignup', { id: 'u2' }),
    forgotPassword: record('forgotPassword'),
    resendCode: record('resendCode'),
    ...overrides,
  };
}

const kinds = (log) => log.map(([kind]) => kind);

describe('AuthFlow states', () => {
  it('declares the dialog steps and their transitions', () => {
    assert.deepEqual(Object.keys(AUTH_STATES), ['signin', 'signup', 'verify', 'forgot']);
    assert.deepEqual(AUTH_STATES.signin.next, ['signup', 'forgot']);
    assert.deepEqual(AUTH_STATES.verify.next, ['signup']);
  });

  it('opens in a mode, shows a message and keeps the notice', () => {
    const view = fakeView();
    const flow = new AuthFlow({ authenticator: fakeAuthenticator(), view });
    flow.open({ mode: 'signin', notice: 'Sign in to run code.', message: 'Password updated.' });
    assert.equal(flow.mode, 'signin');
    assert.equal(flow.notice, 'Sign in to run code.');
    assert.deepEqual(view.log, [['open'], ['render', 'signin'], ['status', 'Password updated.', 'success']]);
  });

  it('only follows transitions the current state allows', () => {
    const view = fakeView();
    const flow = new AuthFlow({ authenticator: fakeAuthenticator(), view });
    flow.open();
    flow.go('verify');
    assert.equal(flow.mode, 'signin');
    flow.go('forgot');
    assert.equal(flow.mode, 'forgot');
    flow.go('signup');
    assert.equal(flow.mode, 'forgot');
    flow.go('signin');
    assert.equal(flow.mode, 'signin');
  });

  it('starts the resend cooldown on entering verify', () => {
    const view = fakeView();
    const flow = new AuthFlow({ authenticator: fakeAuthenticator(), view });
    flow.open({ mode: 'verify' });
    assert.deepEqual(view.log.slice(-2), [['render', 'verify'], ['cooldown']]);
  });

  it('shows validation problems without sending anything', async () => {
    const auth = fakeAuthenticator();
    const view = fakeView();
    const flow = new AuthFlow({ authenticator: auth, view });
    flow.open();
    await flow.submit();
    assert.deepEqual(view.log.at(-1), ['problems', 'Enter your email and password.']);
    assert.deepEqual(auth.calls, []);
  });
});

describe('AuthFlow submissions', () => {
  it('signs in, closes, then runs the pending action once', async () => {
    const auth = fakeAuthenticator();
    const view = fakeView();
    const flow = new AuthFlow({ authenticator: auth, view });
    let ran = 0;
    flow.open({ then: () => { ran += 1; } });
    flow.input('email', ' ada@example.com ');
    flow.input('password', 'longenough1');
    flow.input('unknown', 'ignored');
    view.formShown = false; // closing the dialog detaches the form
    await flow.submit();
    assert.deepEqual(auth.calls, [['signIn', { email: 'ada@example.com', password: 'longenough1' }]]);
    assert.equal(ran, 1);
    assert.equal(flow.draft.password, '');
    assert.ok(!('unknown' in flow.draft));
    assert.deepEqual(kinds(view.log).slice(-4), ['clear', 'status', 'busy', 'teardown']);
  });

  it('moves from sign-up to verify with the email the server used, then verifies', async () => {
    const auth = fakeAuthenticator();
    const view = fakeView({ college: 'MIT', code: ' 123456 ' });
    const flow = new AuthFlow({ authenticator: auth, view });
    flow.open({ mode: 'signup' });
    Object.assign(flow.draft, { name: ' Ada ', email: 'Ada@Example.com', password: 'longenough1' });
    await flow.submit();
    assert.deepEqual(auth.calls[0], ['startSignup', { name: 'Ada', email: 'Ada@Example.com', password: 'longenough1', college: 'MIT' }]);
    assert.equal(flow.mode, 'verify');
    assert.equal(flow.draft.email, 'server@b.co');
    assert.ok(view.log.some(([k, text]) => k === 'status' && text === 'We sent a verification code to your email.'));

    view.formShown = false;
    await flow.submit();
    assert.deepEqual(auth.calls[1], ['verifySignup', { email: 'server@b.co', code: '123456' }]);
    assert.equal(view.isOpen, false);
  });

  it('reports a failed request on the form and restores it', async () => {
    const error = Object.assign(new Error('Wrong email or password.'), { code: 'INVALID_CREDENTIALS' });
    const auth = fakeAuthenticator({ signIn: async () => { throw error; } });
    const view = fakeView();
    const flow = new AuthFlow({ authenticator: auth, view });
    let ran = 0;
    flow.open({ then: () => { ran += 1; } });
    Object.assign(flow.draft, { email: 'a@b.co', password: 'pw' });
    await flow.submit();
    assert.deepEqual(kinds(view.log).slice(-2), ['problems', 'restore']);
    assert.equal(view.isOpen, true);
    assert.equal(ran, 0);
  });

  it('confirms a reset email and resends codes with a cooldown', async () => {
    const auth = fakeAuthenticator();
    const view = fakeView();
    const flow = new AuthFlow({ authenticator: auth, view });
    flow.open({ mode: 'forgot' });
    flow.input('email', 'a@b.co ');
    await flow.submit();
    assert.deepEqual(auth.calls, [['forgotPassword', 'a@b.co']]);
    assert.deepEqual(view.log.slice(-2), [['status', 'If an account exists for that email, a reset link has been sent.', 'success'], ['restore']]);

    await flow.resend();
    assert.deepEqual(auth.calls.at(-1), ['resendCode', 'a@b.co']);
    assert.deepEqual(view.log.slice(-2), [['status', 'A new verification code was sent.', 'success'], ['cooldown']]);
  });

  it('dismissing drops the pending action and the password', () => {
    const view = fakeView();
    const flow = new AuthFlow({ authenticator: fakeAuthenticator(), view });
    let ran = 0;
    flow.open({ then: () => { ran += 1; } });
    flow.input('password', 'secret');
    flow.dismiss();
    flow.dismiss();
    flow.complete();
    assert.equal(ran, 0);
    assert.equal(flow.draft.password, '');
    assert.equal(kinds(view.log).filter((k) => k === 'teardown').length, 1);
  });
});
