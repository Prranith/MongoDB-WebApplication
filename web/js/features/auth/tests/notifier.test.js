import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createNotifier } from '../views/notifier.js';

function recordingUi() {
  const calls = [];
  return {
    calls,
    toast: (...args) => calls.push(['toast', ...args]),
    toastError: (...args) => calls.push(['toastError', ...args]),
    confirm: async (...args) => { calls.push(['confirm', ...args]); return true; },
  };
}

describe('notifiers over the shared UiPort', () => {
  it('auth: message maps the kind to toast options; failure forwards the fallback', () => {
    const ui = recordingUi();
    const notify = createNotifier(ui);
    notify.message('Saved');
    notify.message('Careful', 'warning');
    notify.failure('boom', 'Could not save');
    assert.deepEqual(ui.calls, [
      ['toast', 'Saved', { kind: 'info' }],
      ['toast', 'Careful', { kind: 'warning' }],
      ['toastError', 'boom', 'Could not save'],
    ]);
  });
});
