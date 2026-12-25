import assert from 'node:assert/strict';
import { test } from 'node:test';

import { cardMarkup } from '../views/auth-dialog-markup.js';

const draft = { name: 'Ana', email: 'ana@example.com', password: 'secret-pass' };
const names = (markup) => [...String(markup).matchAll(/name="(\w+)"/g)].map((m) => m[1]);

test('each mode asks for its own fields', () => {
  assert.deepEqual(names(cardMarkup('signin', draft, '')), ['email', 'password']);
  assert.deepEqual(names(cardMarkup('signup', draft, '')), ['name', 'email', 'password']);
  assert.deepEqual(names(cardMarkup('verify', draft, '')), ['code']);
  assert.deepEqual(names(cardMarkup('forgot', draft, '')), ['email']);
});

test('fields keep the draft and the right autocomplete hints', () => {
  const signup = String(cardMarkup('signup', draft, ''));
  assert.match(signup, /data-college-slot/);
  assert.match(signup, /value="Ana"/);
  assert.match(signup, /autocomplete="new-password"/);
  const signin = String(cardMarkup('signin', draft, ''));
  assert.match(signin, /autocomplete="current-password"/);
  assert.match(signin, /data-auth-action="mode:forgot"/);
  assert.match(String(cardMarkup('verify', draft, '')), /autocomplete="one-time-code"/);
});
