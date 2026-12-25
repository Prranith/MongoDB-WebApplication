import assert from 'node:assert/strict';
import { test } from 'node:test';

import { eventKey, shortcutMap } from '../app/commands.js';
import { RunnerRegistry } from '../domain/runner-registry.js';
import { SessionHub } from '../domain/session-hub.js';
import { matchScore } from '../views/command-palette.js';

const runner = (id, extensions, extra = {}) => ({ id, label: id, extensions, run: async () => ({ ok: true }), ...extra });

test('registry: runners by extension, conflicts rejected', () => {
  const registry = new RunnerRegistry();
  const off = registry.register(runner('mongo', ['mongodb', '.Mongo']));
  assert.equal(registry.runnerFor('q/a.MONGO').id, 'mongo');
  assert.equal(registry.runnerFor('notes.txt'), null);
  assert.equal(registry.runnerFor('.mongodb'), null, 'dotfiles have no extension');
  assert.throws(() => registry.register(runner('other', ['mongodb'])), /already run/);
  assert.throws(() => registry.register(runner('mongo', ['x'])), /already registered/);
  assert.throws(() => registry.register({ id: 'bad', extensions: ['x'] }), /run/);
  assert.throws(() => registry.register(runner('empty', [])), /no extensions/);
  off();
  assert.equal(registry.runnerFor('a.mongodb'), null);
});

test('registry: sections, tools, change notifications, attach', () => {
  const registry = new RunnerRegistry();
  let changes = 0;
  registry.onChange(() => { changes += 1; });
  registry.addSection('databases', { id: 'sql', title: 'SQL', order: 20, mount() {} });
  const removeMongo = registry.addSection('databases', { id: 'mongo', title: 'Mongo', order: 10, mount() {} });
  assert.deepEqual(registry.sections('databases').map((s) => s.id), ['mongo', 'sql']);
  assert.throws(() => registry.addSection('nope', { id: 'x', mount() {} }), /Unknown section slot/);
  registry.addTool({ id: 'assistant', label: 'AI', mount() {} });
  assert.throws(() => registry.addTool({ id: 'assistant', label: 'AI', mount() {} }), /already/);
  removeMongo();
  assert.deepEqual(registry.sections('databases').map((s) => s.id), ['sql']);
  assert.equal(changes, 4);

  const attached = [];
  registry.register(runner('early', ['a'], { attach: (wb) => attached.push(['early', wb]) }));
  registry.setWorkbench('WB');
  registry.register(runner('late', ['b'], { attach: (wb) => attached.push(['late', wb]) }));
  assert.deepEqual(attached, [['early', 'WB'], ['late', 'WB']]);
});

test('session hub: live source wins, fallback otherwise, listeners notified', () => {
  const hub = new SessionHub();
  const seen = [];
  const off = hub.api.subscribe((snapshot) => seen.push(snapshot?.fileName ?? null));
  hub.setFallback(() => ({ fileName: 'saved.py' }));
  hub.setLive(() => ({ fileName: 'live.py' }));
  assert.equal(hub.api.snapshot().fileName, 'live.py');
  hub.setLive(null);
  assert.equal(hub.api.snapshot().fileName, 'saved.py');
  hub.setLive(() => { throw new Error('boom'); });
  assert.equal(hub.api.snapshot(), null);
  off();
  hub.notify();
  assert.deepEqual(seen, ['saved.py', 'live.py', 'saved.py', null]);
  assert.throws(() => hub.subscribe('x'));
});

test('shortcuts: key normalisation and lookup', () => {
  const key = (init) => eventKey({ ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, code: '', ...init });
  assert.equal(key({ ctrlKey: true, key: 'Enter' }), 'Ctrl+Enter');
  assert.equal(key({ metaKey: true, key: 's' }), 'Ctrl+S');
  assert.equal(key({ altKey: true, key: 'ƒ', code: 'KeyF' }), 'Alt+F');
  assert.equal(key({ ctrlKey: true, shiftKey: true, key: 'F' }), 'Ctrl+Shift+F');
  assert.equal(key({ key: 'Shift', shiftKey: true }), '');
  const map = shortcutMap([{ id: 'a', key: 'Ctrl+S', run() {} }, { id: 'b', key: 'Ctrl+A', shortcut: false, run() {} },
    { id: 'c', key: 'Ctrl+K', keys: ['F1'], run() {} }]);
  assert.equal(map.get('CTRL+S').id, 'a');
  assert.equal(map.get('CTRL+A'), undefined);
  assert.equal(map.get('F1').id, 'c');
});

test('palette: substring beats scattered match, misses are -1', () => {
  assert.ok(matchScore('Toggle Sidebar', 'side') > matchScore('Toggle Sidebar', 'tgsb'));
  assert.ok(matchScore('Toggle Sidebar', 'tgsb') >= 0);
  assert.equal(matchScore('Run File', 'xyz'), -1);
  assert.equal(matchScore('anything', ''), 0);
});
