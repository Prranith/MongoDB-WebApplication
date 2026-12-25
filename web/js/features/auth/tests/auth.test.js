import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { collegeOptions, collegeSelection, resolveCollege } from '../model/college.js';
import { authErrorMessage, fieldErrors } from '../model/errors.js';
import {
  changedFields, dataUrlFits, displayName, imageFileProblem, memberSince, normalizeLinks, profileCompletion, safeLinkUrl,
} from '../model/profile.js';
import {
  passwordProblem, validateCode, validateEmailOnly, validateLinks, validatePasswordChange, validateProfile, validateReset,
  validateSignIn, validateSignUp,
} from '../model/validation.js';

describe('validation', () => {
  it('requires email and password to sign in', () => {
    assert.equal(validateSignIn({ email: '', password: 'x' }).message, 'Enter your email and password.');
    assert.equal(validateSignIn({ email: 'a@b.co', password: '' }).fields.password, 'Enter your email and password.');
    assert.equal(validateSignIn({ email: 'nope', password: 'x' }).fields.email, 'Enter a valid email address.');
    assert.equal(validateSignIn({ email: ' a@b.co ', password: 'x' }), null);
  });

  it('checks every sign-up field like the server', () => {
    const ok = { name: 'Ada', college: 'MIT', email: 'ada@example.com', password: 'longenough1' };
    assert.equal(validateSignUp(ok), null);
    assert.equal(validateSignUp({ ...ok, college: ' ' }).message, 'Enter your name, college, email, and password.');
    assert.equal(validateSignUp({ ...ok, college: ' ' }).fields.college, 'Enter your name, college, email, and password.');
    assert.equal(validateSignUp({ ...ok, name: 'A' }).fields.name, 'Name must be between 2 and 100 characters.');
    assert.equal(validateSignUp({ ...ok, password: 'short' }).message, 'Password must contain at least 10 characters.');
    assert.equal(validateSignUp({ ...ok, email: 'x@y' }).fields.email, 'Enter a valid email address.');
  });

  it('checks passwords, codes and emails', () => {
    assert.equal(passwordProblem('a'.repeat(10)), null);
    assert.match(passwordProblem('a'.repeat(1025)), /at most 1024/);
    assert.equal(validateCode('123456'), null);
    assert.equal(validateCode('12345a').message, 'Enter the 6-digit verification code.');
    assert.equal(validateEmailOnly('').message, 'Enter your email address.');
    assert.equal(validateEmailOnly('a@b.io'), null);
  });

  it('checks reset and change-password forms', () => {
    assert.equal(validateReset({ token: '', password: 'x', confirm: 'x' }).message, 'This reset link is missing or invalid.');
    assert.equal(validateReset({ token: 't', password: 'a'.repeat(10), confirm: 'b'.repeat(10) }).message, 'Passwords do not match.');
    assert.equal(validateReset({ token: 't', password: 'a'.repeat(10), confirm: 'a'.repeat(10) }), null);
    assert.equal(validatePasswordChange({ currentPassword: '', newPassword: '', confirm: '' }).fields.currentPassword, 'Enter your current password.');
    assert.equal(validatePasswordChange({ currentPassword: 'x', newPassword: 'a'.repeat(10), confirm: 'nope' }).message, 'New passwords do not match.');
  });

  it('checks only the profile fields present', () => {
    assert.equal(validateProfile({}), null);
    assert.equal(validateProfile({ phone: '' }), null);
    assert.equal(validateProfile({ phone: 'abc' }).fields.phone, 'Enter a valid phone number.');
    assert.equal(validateProfile({ phone: '+91 (98) 765-43210' }), null);
    assert.equal(validateProfile({ college: '' }).message, 'College or university is required.');
    assert.match(validateProfile({ bio: 'x'.repeat(501) }).message, /at most 500/);
  });

  it('checks links', () => {
    assert.equal(validateLinks([{ label: 'GitHub', url: 'https://github.com/a' }]), null);
    assert.deepEqual(Object.keys(validateLinks([{ label: '', url: 'https://ok.io' }, { label: '', url: 'ftp://x' }]).fields), ['links.1.url']);
    assert.match(validateLinks(Array.from({ length: 21 }, () => ({ url: 'https://a.io' }))).message, /at most 20/);
  });
});

describe('errors', () => {
  it('maps field errors from the envelope', () => {
    assert.deepEqual(fieldErrors({ details: { fields: [{ field: 'email', message: 'Bad' }] } }), { email: 'Bad' });
    assert.deepEqual(fieldErrors({}), {});
  });

  it('explains remaining verification attempts', () => {
    assert.equal(authErrorMessage({ code: 'INVALID_CODE', message: 'x', details: { attemptsRemaining: 2 } }),
      'Incorrect verification code. 2 attempts left.');
    assert.equal(authErrorMessage({ code: 'INVALID_CODE', message: 'x', details: { attemptsRemaining: 1 } }),
      'Incorrect verification code. 1 attempt left.');
    assert.match(authErrorMessage({ code: 'INVALID_CODE', details: { attemptsRemaining: 0 } }), /Request a new code/);
    assert.equal(authErrorMessage({ code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' }), 'Invalid email or password.');
    assert.equal(authErrorMessage(null), 'Something went wrong. Please try again.');
  });
});

describe('college picker', () => {
  const items = ['IIT Madras', 'MIT'];
  it('builds options with a placeholder and Other', () => {
    const options = collegeOptions(items, '__other__');
    assert.equal(options[0].value, '');
    assert.deepEqual(options.at(-1), { value: '__other__', label: 'Other college' });
    assert.equal(options.length, 4);
  });

  it('maps stored values to the picker and back', () => {
    assert.deepEqual(collegeSelection('mit', items), { select: 'MIT', other: '' });
    assert.deepEqual(collegeSelection('My College', items), { select: '__other__', other: 'My College' });
    assert.deepEqual(collegeSelection('', items), { select: '', other: '' });
    assert.equal(resolveCollege('__other__', '  My College '), 'My College');
    assert.equal(resolveCollege('MIT', 'ignored'), 'MIT');
  });
});

describe('profile helpers', () => {
  it('computes completion', () => {
    assert.equal(profileCompletion({}).percent, 0);
    const full = { name: 'A', college: 'B', avatar: 'data:image/png;base64,x', bio: 'hi', links: [{ url: 'https://a' }], emailVerified: true };
    assert.equal(profileCompletion(full).percent, 100);
    assert.equal(profileCompletion({ ...full, bio: '' }).percent, 83);
  });

  it('formats member since and names', () => {
    assert.equal(memberSince(null), '—');
    assert.equal(memberSince('garbage'), '—');
    assert.equal(memberSince('2026-03-15T10:00:00Z', 'en-US'), 'March 2026');
    assert.equal(displayName({ email: 'ada@example.com' }), 'ada');
    assert.equal(displayName(null), 'CodeLeaf member');
  });

  it('diffs only changed, trimmed fields', () => {
    const user = { name: 'Ada', phone: '', college: 'MIT', bio: 'hi' };
    assert.deepEqual(changedFields(user, { name: ' Ada ', phone: '', college: 'MIT', bio: 'hello' }), { bio: 'hello' });
    assert.deepEqual(changedFields(user, { name: 'Ada', phone: '', college: 'MIT', bio: 'hi' }), {});
  });

  it('cleans links and refuses unsafe URLs', () => {
    assert.deepEqual(normalizeLinks([{ label: ' ', url: ' https://a.io ' }, { label: 'x', url: '' }]), [{ label: 'Website', url: 'https://a.io' }]);
    assert.equal(safeLinkUrl('javascript:alert(1)'), null);
    assert.equal(safeLinkUrl('https://github.com/a'), 'https://github.com/a');
  });

  it('checks images against the server limits', () => {
    assert.equal(imageFileProblem({ type: 'image/png', size: 900_000 }, 'avatar'), null);
    assert.equal(imageFileProblem({ type: 'image/png', size: 1_200_000 }, 'avatar'), 'Profile photo must be smaller than 1 MB.');
    assert.equal(imageFileProblem({ type: 'text/plain', size: 10 }, 'cover'), 'Cover image must be an image file.');
    assert.ok(dataUrlFits('data:image/png;base64,AAAA', 'avatar'));
    assert.ok(!dataUrlFits(`data:image/png;base64,${'A'.repeat(1_500_000)}`, 'avatar'));
  });
});
