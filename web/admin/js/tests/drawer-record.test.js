import assert from 'node:assert/strict';
import { test } from 'node:test';

import { bindRecordActions, loadRecord } from '../drawer-record.js';
import { bindMoreButton } from '../paging-view.js';
import { fakeButton, fakeHost, flush } from './fakes.js';

function fakeDrawer() {
  const drawer = { opened: [], rendered: [], closed: 0 };
  drawer.open = (title, markup) => {
    drawer.opened.push({ title, markup: String(markup) });
    return { signal: 'sig', body: null, onClose() {} };
  };
  drawer.render = (markup) => drawer.rendered.push(String(markup));
  drawer.close = () => { drawer.closed += 1; };
  return drawer;
}

test('loadRecord shows a placeholder and returns the data loaded with the drawer signal', async () => {
  const drawer = fakeDrawer();
  let seen;
  const loaded = await loadRecord(drawer, 'User', async (signal) => { seen = signal; return { id: 1 }; });
  assert.equal(drawer.opened[0].title, 'User');
  assert.match(drawer.opened[0].markup, /spinner/);
  assert.equal(seen, 'sig');
  assert.deepEqual(loaded.data, { id: 1 });
  assert.equal(drawer.rendered.length, 0);
});

test('loadRecord stays silent on abort and paints an error panel otherwise', async () => {
  const drawer = fakeDrawer();
  const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
  assert.equal(await loadRecord(drawer, 'Job', async () => { throw abort; }), null);
  assert.equal(drawer.rendered.length, 0);
  assert.equal(await loadRecord(drawer, 'Job', async () => { throw new Error('Job not found'); }), null);
  assert.match(drawer.rendered[0], /notice-bad/);
  assert.match(drawer.rendered[0], /Job not found/);
});

test('bindRecordActions runs a known action and reopens or closes afterwards', async () => {
  const host = fakeHost();
  const ran = [];
  const ctx = { api: { tag: 'api' }, drawer: { close: () => ran.push('close') }, changed: () => ran.push('changed') };
  const registry = {
    redo: (api, record) => ({ run: () => `${api.tag}:${record.id}`, success: 'ok', confirm: null, after: 'reopen' }),
    drop: () => ({ run: () => null, success: 'gone', after: 'close' }),
  };
  const run = (spec) => { ran.push(spec.run()); return spec.after(); };
  const unbind = bindRecordActions(ctx, { body: host }, 'x-action', registry, { id: 7 }, () => ran.push('reopen'), { run });
  host.fire('click', fakeButton({ 'data-x-action': 'redo' }));
  assert.deepEqual(ran, ['api:7', 'changed', 'reopen']);
  ran.length = 0;
  host.fire('click', fakeButton({ 'data-x-action': 'drop' }));
  assert.deepEqual(ran, [null, 'changed', 'close']);
  unbind();
  assert.equal(host.listeners.length, 0);
});

test('bindRecordActions ignores unknown and inherited action names', () => {
  const host = fakeHost();
  let calls = 0;
  bindRecordActions({ api: {} }, { body: host }, 'x-action', { known: () => ({}) }, {}, () => {}, { run: () => { calls += 1; } });
  host.fire('click', fakeButton({ 'data-x-action': 'lock' }));
  host.fire('click', fakeButton({ 'data-x-action': 'toString' }));
  host.fire('click', fakeButton({ 'data-x-action': '' }));
  assert.equal(calls, 0);
});

test('bindMoreButton disables the button, repaints on new rows and re-enables when none came', async () => {
  const host = fakeHost();
  let more = true;
  let painted = 0;
  const selectors = [];
  bindMoreButton(host, { more: async () => more }, () => { painted += 1; }, 'exam-jobs-more');
  const button = fakeButton();
  host.fire('click', button, (selector) => { selectors.push(selector); return true; });
  assert.equal(button.disabled, true);
  await flush();
  assert.equal(painted, 1);
  assert.deepEqual(selectors, ['[data-action=exam-jobs-more]']);
  more = false;
  const again = fakeButton();
  host.fire('click', again);
  await flush();
  assert.equal(painted, 1);
  assert.equal(again.disabled, false);
});
