import assert from 'node:assert/strict';
import { test } from 'node:test';

import { WorkspaceController } from '../app/controller.js';
import { SourceManager } from '../app/sources.js';
import { FileTree } from '../domain/file-tree.js';
import { RunnerRegistry } from '../domain/runner-registry.js';
import { FolderAccess } from '../services/folder-access.js';
import { BrowserFileSource } from '../services/sources/browser-source.js';
import { LocalFolderSource } from '../services/sources/local-folder-source.js';
import { SnapshotSource, snapshotFromFileList } from '../services/sources/snapshot-source.js';
import { WorkspaceStore } from '../services/workspace-store.js';
import { FakeDirectoryHandle, FakeKeyValue, FakeLocalStore } from './fake-fs.js';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function browserSource(account = 'alice', legacy = () => null) {
  const store = new FakeLocalStore();
  const blobs = new FakeKeyValue();
  return { source: new BrowserFileSource(account, { store, blobs, legacy }), store, blobs };
}

function controllerWith(source, tree) {
  const controller = new WorkspaceController({ registry: new RunnerRegistry() });
  controller.load(new WorkspaceStore('alice'), source, tree);
  return controller;
}

// ── BrowserFileSource ─────────────────────────────────────────────────────

test('browser source: migrates the old workspace once, then reads its own entry', async () => {
  const { source, store } = browserSource('alice', (key) => (key === 'mongosandbox_files:alice'
    ? [{ path: 'old.py', type: 'file', content: 'print(1)' }, { path: 'kishor.mongo', type: 'file', content: 'x' }] : null));
  const tree = source.loadNow();
  assert.deepEqual(tree.files().map((f) => f.path), ['old.py']);
  assert.ok(Array.isArray(store.get('files')));
  assert.equal((await source.load()).get('old.py').content, 'print(1)');
  assert.equal(source.writable, true);
  assert.equal(source.sessionKey, 'session');
});

test('browser source: binaries live in the blob store per account and follow renames and deletes', async () => {
  const { source, blobs } = browserSource('alice');
  await source.writeBlob('img/a.png', new Blob([PNG]));
  assert.equal((await source.readBlob('img/a.png')).size, PNG.length);
  assert.ok(blobs.map.has(JSON.stringify(['alice', 'img/a.png'])));

  await source.apply({ op: 'rename', from: 'img', to: 'pics', type: 'folder',
    moved: [{ from: 'img', to: 'pics', binary: false }, { from: 'img/a.png', to: 'pics/a.png', binary: true }] });
  assert.equal(await source.readBlob('img/a.png'), null);
  assert.equal((await source.readBlob('pics/a.png')).size, PNG.length);

  await source.apply({ op: 'remove', path: 'pics', type: 'folder', removed: ['pics', 'pics/a.png'] });
  assert.equal(await source.readBlob('pics/a.png'), null);
});

test('browser source: save stores the tree (binary entries without content) and reports quota failures', () => {
  const { source, store } = browserSource();
  const tree = new FileTree([{ path: 'a.txt', content: 'hi' }, { path: 'b.png', binary: true, size: 12 }]);
  assert.equal(source.save(tree), true);
  assert.deepEqual(store.get('files'), [{ path: 'a.txt', type: 'file', content: 'hi' }, { path: 'b.png', type: 'file', binary: true, size: 12 }]);
  store.fail = true;
  assert.equal(source.save(tree), false);
});

// ── LocalFolderSource ─────────────────────────────────────────────────────

test('local source: load reads text, keeps binaries as entries, sniffs unknown types and skips dependencies', async () => {
  const root = FakeDirectoryHandle.from('demo', {
    'main.py': 'print("hi")',
    'logo.png': PNG,
    'notes.weird': 'plain text after all',
    'blob.weird': new Uint8Array([1, 0, 2, 3]),
    src: { 'util.js': 'export {}' },
    node_modules: { 'dep.js': 'nope' },
    'bad:name.txt': 'skipped',
  });
  const source = new LocalFolderSource(root);
  const tree = await source.load();
  assert.equal(source.label, 'demo');
  assert.equal(source.sessionKey, 'session:local:demo');
  assert.equal(tree.get('main.py').content, 'print("hi")');
  assert.deepEqual([tree.get('logo.png').binary, tree.get('logo.png').size], [true, PNG.length]);
  assert.equal(tree.get('notes.weird').binary, false);
  assert.equal(tree.get('blob.weird').binary, true);
  assert.equal(tree.get('src/util.js').content, 'export {}');
  assert.equal(tree.get('src').expanded, false);
  assert.equal(tree.has('node_modules'), false);
  assert.equal(tree.has('bad:name.txt'), false);
});

test('local source: stops listing at maxFiles and says so', async () => {
  const root = FakeDirectoryHandle.from('big', { 'a.txt': '1', 'b.txt': '2', 'c.txt': '3' });
  const source = new LocalFolderSource(root, { maxFiles: 2 });
  const tree = await source.load();
  assert.equal(tree.files().length, 2);
  assert.equal(source.truncated, true);
});

test('local source: create, write, rename (copy fallback) and delete go to disk in order', async () => {
  const root = FakeDirectoryHandle.from('demo', { src: { 'a.py': 'x = 1' } });
  const source = new LocalFolderSource(root);
  const tree = await source.load();

  // fire without awaiting: the queue keeps the order
  const create = source.apply({ op: 'create', path: 'lib/new.py', type: 'file', content: 'print(2)' });
  tree.createFile('lib/new.py', 'print(2)');
  tree.write('lib/new.py', 'print(3)');
  const save = source.save(tree, ['lib/new.py']);
  await Promise.all([create, save]);
  assert.equal(await root.read('lib/new.py'), 'print(3)');

  await source.apply({ op: 'create', path: 'empty', type: 'folder' });
  assert.ok(root.has('empty'));

  await source.apply({ op: 'rename', from: 'src', to: 'source', type: 'folder', moved: [] });
  assert.equal(root.has('src'), false);
  assert.equal(await root.read('source/a.py'), 'x = 1');

  await source.apply({ op: 'rename', from: 'source/a.py', to: 'source/b.py', type: 'file', moved: [] });
  assert.equal(await root.read('source/b.py'), 'x = 1');
  assert.equal(root.has('source/a.py'), false);

  await source.apply({ op: 'remove', path: 'source', type: 'folder', removed: [] });
  assert.equal(root.has('source'), false);
});

test('local source: rename uses FileSystemHandle.move() when the browser has it', async () => {
  const root = FakeDirectoryHandle.from('demo', { 'a.txt': 'A' }, { supportsMove: true });
  const source = new LocalFolderSource(root);
  await source.load();
  await source.apply({ op: 'rename', from: 'a.txt', to: 'b.txt', type: 'file', moved: [] });
  assert.equal(await root.read('b.txt'), 'A');
  assert.ok(root.log.includes('move b.txt'));
  assert.ok(!root.log.some((line) => line.startsWith('rm ')));
});

test('local source: blobs are read from and written to disk', async () => {
  const root = FakeDirectoryHandle.from('demo', { img: { 'logo.png': PNG } });
  const source = new LocalFolderSource(root);
  await source.load();
  assert.equal((await source.readBlob('img/logo.png')).size, PNG.length);
  await source.writeBlob('drops/x.bin', new Blob([PNG]));
  assert.ok(root.has('drops/x.bin'));
  await assert.rejects(source.readBlob('missing.png'), { name: 'NotFoundError' });
});

// ── SnapshotSource ────────────────────────────────────────────────────────

test('snapshot source: webkitdirectory files become a read-only tree', async () => {
  const files = [
    Object.assign(new File(['print(1)'], 'a.py'), { }),
    new File([PNG], 'p.png'),
  ];
  Object.defineProperty(files[0], 'webkitRelativePath', { value: 'proj/src/a.py' });
  Object.defineProperty(files[1], 'webkitRelativePath', { value: 'proj/p.png' });
  const { name, files: list } = snapshotFromFileList(files);
  assert.equal(name, 'proj');
  assert.deepEqual(list.map((f) => f.path), ['src/a.py', 'p.png']);

  const source = new SnapshotSource(name, list);
  const tree = await source.load();
  assert.equal(source.writable, false);
  assert.equal(tree.get('src/a.py').content, 'print(1)');
  assert.equal(tree.get('p.png').binary, true);
  assert.equal((await source.readBlob('p.png')).size, PNG.length);
  await assert.rejects(source.apply({ op: 'create', path: 'x', type: 'file' }), { name: 'ReadOnlySourceError' });
  await assert.rejects(source.writeBlob('x', new Blob([])), { name: 'ReadOnlySourceError' });
});

// ── FolderAccess ──────────────────────────────────────────────────────────

test('folder access: picks with read-write permission, remembers per account and adopts the old handle once', async () => {
  const handles = new FakeKeyValue();
  const legacy = new FakeKeyValue();
  const folder = new FakeDirectoryHandle('demo');
  const win = { showDirectoryPicker: async (options) => { assert.equal(options.mode, 'readwrite'); return folder; } };
  const access = new FolderAccess({ win, handles, legacy });
  assert.equal(access.supported, true);
  assert.equal(await access.pick(), folder);

  await legacy.put('primary', new FakeDirectoryHandle('old'));
  const adopted = await access.stored('bob');
  assert.equal(adopted.name, 'old');
  assert.equal(await legacy.get('primary'), null);
  assert.equal((await access.stored('bob')).name, 'old');

  await access.remember('alice', folder);
  assert.equal(await access.stored('alice'), folder);
  await access.forget('alice');
  assert.equal(await access.stored('alice'), null);
});

test('folder access: denied permission fails the pick; unsupported browsers say so', async () => {
  const denied = new FakeDirectoryHandle('demo', { permission: 'denied' });
  const access = new FolderAccess({ win: { showDirectoryPicker: async () => denied }, handles: new FakeKeyValue(), legacy: null });
  await assert.rejects(access.pick(), { name: 'NotAllowedError' });
  assert.equal(new FolderAccess({ win: {}, handles: new FakeKeyValue(), legacy: null }).supported, false);

  const prompt = new FakeDirectoryHandle('demo', { permission: 'prompt' });
  assert.equal(await access.ensurePermission(prompt, { request: false }), false);
  prompt.grantOnRequest = true;
  assert.equal(await access.ensurePermission(prompt), true);
});

// ── Controller + sources ──────────────────────────────────────────────────

test('controller: edits in a local folder are written to disk; binaries are previews, not editable', async () => {
  const root = FakeDirectoryHandle.from('demo', { 'a.py': 'x = 1', 'logo.png': PNG });
  const source = new LocalFolderSource(root);
  const controller = controllerWith(source, await source.load());

  const png = controller.file('logo.png');
  assert.deepEqual([png.binary, png.readOnly, png.previewKind], [true, true, 'image']);
  assert.equal(controller.updateContent('logo.png', 'nope'), false);
  assert.equal((await controller.readBlob('logo.png')).type, 'image/png');

  controller.updateContent('a.py', 'x = 2');
  assert.deepEqual(controller.ui.get('dirty'), ['a.py']);
  assert.equal(await controller.saveNow(), true);
  assert.equal(await root.read('a.py'), 'x = 2');
  assert.deepEqual(controller.ui.get('dirty'), []);

  controller.createFile('pkg/new.py', 'print(1)');
  controller.rename('pkg', 'lib');
  await controller.saveNow();
  await settle();
  assert.equal(await root.read('lib/new.py'), 'print(1)');
  controller.remove('lib');
  await controller.saveNow();
  await settle();
  assert.equal(root.has('lib'), false);
});

test('controller: imported binaries go to the browser blob store; text into the tree', async () => {
  const { source, blobs } = browserSource();
  const controller = controllerWith(source, source.loadNow());
  const created = await controller.importFiles([{ path: 'a.txt', content: 'hello' }, { path: 'pic.png', blob: new Blob([PNG]) }], 'in');
  assert.deepEqual(created, ['in/a.txt', 'in/pic.png']);
  assert.equal(controller.file('in/a.txt').content, 'hello');
  assert.equal(controller.file('in/pic.png').binary, true);
  assert.equal(blobs.map.size, 1);
  assert.equal((await controller.readBlob('in/pic.png')).size, PNG.length);
  const again = await controller.importFiles([{ path: 'pic.png', blob: new Blob([PNG]) }], 'in');
  assert.deepEqual(again, ['in/pic-2.png']);
});

test('controller: a read-only snapshot refuses changes; switching sources swaps the tree and tabs', async () => {
  const { source: browser } = browserSource();
  const controller = controllerWith(browser, browser.loadNow());
  controller.createFile('mine.py', 'x');
  const events = [];
  controller.events.on('source:changed', (s) => events.push(s.kind));

  const snapshot = new SnapshotSource('proj', [{ path: 'a.py', file: new File(['1'], 'a.py') }]);
  controller.useSource(snapshot, await snapshot.load());
  assert.deepEqual(events, ['snapshot']);
  assert.equal(controller.ui.get('source').writable, false);
  assert.equal(controller.file('a.py').readOnly, true);
  assert.equal(controller.file('mine.py'), null);
  assert.throws(() => controller.createFile('x.py'), /read-only/);
  assert.throws(() => controller.rename('a.py', 'b.py'), /read-only/);
  await assert.rejects(controller.importFiles([{ path: 'z.txt', content: '' }]), /read-only/);

  controller.useSource(browser, await browser.load());
  assert.ok(controller.file('mine.py'));
});

test('controller: a failed disk write is reported and retried on the next save', async () => {
  const root = FakeDirectoryHandle.from('demo', { 'a.py': 'x' });
  const source = new LocalFolderSource(root);
  const controller = controllerWith(source, await source.load());
  const failures = [];
  controller.events.on('storage:failed', (detail) => failures.push(detail.source));
  const original = root.children.get('a.py').createWritable;
  root.children.get('a.py').createWritable = async () => { throw Object.assign(new Error('denied'), { name: 'NotAllowedError' }); };
  controller.updateContent('a.py', 'y');
  assert.equal(await controller.saveNow(), false);
  assert.deepEqual(failures, ['local']);
  assert.deepEqual(controller.ui.get('dirty'), ['a.py']);
  root.children.get('a.py').createWritable = original;
  assert.equal(await controller.saveNow(), true);
  assert.equal(await root.read('a.py'), 'y');
});

// ── SourceManager ─────────────────────────────────────────────────────────

test('source manager: reopens a granted folder, offers reconnect when permission must be asked again', async () => {
  const { source: browser } = browserSource();
  const controller = controllerWith(browser, browser.loadNow());
  const handles = new FakeKeyValue();
  const folder = FakeDirectoryHandle.from('demo', { 'a.py': '1' });
  const access = new FolderAccess({ win: { showDirectoryPicker: async () => folder }, handles, legacy: null });
  const manager = new SourceManager({ controller, access });

  await manager.start('alice', browser);
  assert.equal(controller.source.kind, 'browser');

  assert.equal(await manager.openFolder(), true);
  assert.equal(controller.source.kind, 'local');
  assert.equal(controller.file('a.py').content, '1');

  folder.permission = 'prompt';
  controller.load(new WorkspaceStore('alice'), browser, browser.loadNow());
  await manager.start('alice', browser);
  assert.equal(controller.source.kind, 'browser');
  assert.deepEqual(controller.ui.get('reconnect'), { name: 'demo' });

  folder.grantOnRequest = true;
  assert.equal(await manager.reconnect(), true);
  assert.equal(controller.source.kind, 'local');
  assert.equal(controller.ui.get('reconnect'), null);

  await manager.closeFolder();
  assert.equal(controller.source.kind, 'browser');
  assert.equal(await handles.get('alice'), null);
});

test('source manager: without the API, Open Folder makes a snapshot that can be copied into the browser', async () => {
  const { source: browser } = browserSource();
  const controller = controllerWith(browser, browser.loadNow());
  const access = new FolderAccess({ win: {}, handles: new FakeKeyValue(), legacy: null });
  access.pickSnapshot = async () => ({ name: 'proj', files: [{ path: 'a.py', file: new File(['print(1)'], 'a.py') },
    { path: 'p.png', file: new File([PNG], 'p.png') }] });
  const manager = new SourceManager({ controller, access });
  await manager.start('alice', browser);
  assert.equal(manager.canWriteFolders, false);
  assert.equal(await manager.openFolder(), true);
  assert.equal(controller.source.kind, 'snapshot');
  assert.equal(await manager.copySnapshotToBrowser(), 2);
  assert.equal(controller.source.kind, 'browser');
  assert.equal(controller.file('proj/a.py').content, 'print(1)');
  assert.equal(controller.file('proj/p.png').binary, true);
});
