import assert from 'node:assert/strict';
import { test } from 'node:test';

import { mediaErrorMessage } from '../services/local-media.js';

const named = (name, message = '') => Object.assign(new Error(message), { name });

test('each getUserMedia failure gets a message a person can act on', () => {
  for (const name of ['NotAllowedError', 'PermissionDeniedError', 'SecurityError']) {
    assert.equal(mediaErrorMessage(named(name), 'camera'), 'Access to the camera was blocked. Allow it from the camera icon in the address bar, then try again.');
  }
  assert.equal(mediaErrorMessage(named('NotFoundError'), 'microphone'), 'No microphone was found. Connect one or check your system privacy settings.');
  for (const name of ['NotReadableError', 'AbortError']) {
    assert.equal(mediaErrorMessage(named(name), 'camera'), 'The camera is in use by another app. Close apps using it and try again.');
  }
  assert.equal(mediaErrorMessage(named('OverconstrainedError'), 'camera'), 'The camera does not support the requested settings. Try another device.');
});

test('unknown failures fall back to the browser message', () => {
  assert.equal(mediaErrorMessage(named('TypeError', 'bad'), 'screen'), 'Could not use the screen: bad');
  assert.equal(mediaErrorMessage(named('toString'), 'screen'), 'Could not use the screen.');
  assert.equal(mediaErrorMessage(null, 'screen'), 'Could not use the screen.');
});
