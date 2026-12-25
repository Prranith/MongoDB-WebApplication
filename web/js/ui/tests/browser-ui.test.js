import assert from 'node:assert/strict';
import { test } from 'node:test';

import { UI_PORT_MEMBERS } from '../../contracts/ui.js';
import { browserUi } from '../browser-ui.js';

test('browserUi is frozen and implements every UiPort member', () => {
  assert.ok(Object.isFrozen(browserUi));
  for (const member of UI_PORT_MEMBERS) assert.equal(typeof browserUi[member], 'function', member);
});
