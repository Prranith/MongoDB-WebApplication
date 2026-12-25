import assert from 'node:assert/strict';
import { test } from 'node:test';

import { WorkspaceController } from '../app/controller.js';
import { RunnerRegistry } from '../domain/runner-registry.js';
import { BrowserFileSource } from '../services/sources/browser-source.js';
import { WorkspaceStore } from '../services/workspace-store.js';
import { FakeKeyValue, FakeLocalStore } from './fake-fs.js';

function workspace(entries = []) {
  const source = new BrowserFileSource('alice', { store: new FakeLocalStore(), blobs: new FakeKeyValue(), legacy: () => null });
  const tree = source.loadNow();
  for (const { path, content } of entries) tree.createFile(path, content);
  const controller = new WorkspaceController({ registry: new RunnerRegistry() });
  controller.load(new WorkspaceStore('alice'), source, tree);
  const events = [];
  for (const name of ['active:changed', 'file:changed', 'file:renamed', 'file:deleted']) {
    controller.events.on(name, (detail) => events.push([name, detail]));
  }
  return { controller, events };
}

test('facade tabs: open, close and focus the neighbour (DocumentTabs)', () => {
  const { controller, events } = workspace([{ path: 'a.py', content: '1' }, { path: 'b.py', content: '2' }]);
  assert.equal(controller.open('a.py'), true);
  assert.equal(controller.open('missing.py'), false);
  controller.open('b.py');
  assert.deepEqual(controller.ui.get('tabs'), ['a.py', 'b.py']);
  assert.equal(controller.activeFile().path, 'b.py');
  controller.close('b.py');
  assert.equal(controller.ui.get('active'), 'a.py');
  assert.deepEqual(events.filter(([n]) => n === 'active:changed').map(([, d]) => d.path), ['a.py', 'b.py', 'a.py']);
});

test('facade previews: read-only tabs that never reach the file source', () => {
  const { controller } = workspace();
  const path = controller.openPreview({ id: 'mongo:users', title: 'users (sample).json', content: '[]' });
  const file = controller.file(path);
  assert.equal(file.readOnly, true);
  assert.equal(file.language, 'json');
  assert.equal(controller.updateContent(path, 'x'), false);
  assert.equal(controller.tree.get(path), null);
  controller.close(path);
  assert.equal(controller.file(path), null);
});

test('facade files: rename moves open tabs and announces the move (FileOperations)', () => {
  const { controller, events } = workspace();
  controller.createFile('pkg/a.py', 'x');
  controller.rename('pkg', 'lib');
  assert.deepEqual(controller.ui.get('tabs'), ['lib/a.py']);
  assert.equal(controller.ui.get('active'), 'lib/a.py');
  assert.ok(events.some(([n, d]) => n === 'file:renamed' && d.from === 'pkg/a.py' && d.to === 'lib/a.py'));
});

test('facade files: remove closes tabs; edits mark the file unsaved until flushed', () => {
  const { controller, events } = workspace();
  controller.createFile('a.py', 'x');
  assert.equal(controller.updateContent('a.py', 'y'), true);
  assert.deepEqual(controller.ui.get('dirty'), ['a.py']);
  assert.ok(events.some(([n, d]) => n === 'file:changed' && d.content === 'y' && d.source === 'editor'));
  controller.flush();
  assert.deepEqual(controller.ui.get('dirty'), []);
  controller.remove('a.py');
  assert.deepEqual(controller.ui.get('tabs'), []);
  assert.ok(events.some(([n, d]) => n === 'file:deleted' && d.path === 'a.py'));
});

test('facade files: unique names and starter content', () => {
  const { controller } = workspace([{ path: 'q.mongodb', content: '' }]);
  const path = controller.createUniqueFile('q.mongodb', 'db.x.find()');
  assert.equal(path, 'q-2.mongodb');
  assert.equal(controller.file(path).content, 'db.x.find()');
  controller.createFile('Main.java');
  assert.match(controller.file('Main.java').content, /class Main/);
});
