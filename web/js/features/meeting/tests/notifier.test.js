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

describe('meeting notifier over the shared UiPort', () => {
  it('meeting: options pass through and confirm delegates to the port', async () => {
    const ui = recordingUi();
    const notify = createNotifier(ui);
    notify.message('Copied', { kind: 'success', timeout: 1500 });
    assert.equal(await notify.confirm('End?', 'Everyone leaves.', { danger: true }), true);
    assert.deepEqual(ui.calls, [
      ['toast', 'Copied', { kind: 'success', timeout: 1500 }],
      ['confirm', 'End?', 'Everyone leaves.', { danger: true }],
    ]);
  });
});
