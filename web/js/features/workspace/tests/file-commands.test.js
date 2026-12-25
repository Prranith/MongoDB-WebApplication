import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FILE_COMMANDS, bindFileCommands, createFileCommandRegistry, importSummary } from '../app/file-commands.js';
import { CommandRegistry } from '../domain/command-registry.js';
import { FileTree } from '../domain/file-tree.js';

function fakeContext({ writable = true, picked = [], kind = 'browser' } = {}) {
  const log = [];
  const tree = new FileTree([{ path: 'src/a.py', content: 'print(1)' }]);
  const controller = {
    tree,
    source: { writable, label: 'proj', kind },
    ui: { get: () => ({ label: 'proj', writable }) },
    importFiles: async (files, parent) => { log.push(['import', files.map((f) => f.path), parent]); return files.map((f) => `${parent ? `${parent}/` : ''}${f.path}`); },
    open: (path) => log.push(['open', path]),
    saveNow: async () => { log.push(['save']); return true; },
    readBlob: async (path) => (tree.get(path) ? new Blob([tree.get(path).content]) : null),
  };
  const sources = {
    openFolder: async () => true, reconnect: async () => false, forgetFolder: async () => log.push(['forget']),
    reload: async () => log.push(['reload']), closeFolder: async () => log.push(['close']), copySnapshotToBrowser: async () => 3,
  };
  const archive = {
    pickFiles: async () => picked,
    readFiles: async (files) => ({ files: files.map((f) => ({ path: f.name, content: '' })), skipped: 1 }),
    readZip: async () => ({ files: [{ path: 'from-zip.txt', content: '' }], skipped: 0 }),
    exportZip: async (_tree, name, options) => log.push(['zip', name, options.folder ?? null]),
    downloadBlob: (_blob, name) => log.push(['download', name]),
  };
  const feedback = { toast: (message, options) => log.push(['toast', message, options?.kind]), confirm: async () => true };
  return { log, context: { controller, sources, archive, feedback, now: () => new Date('2026-01-02T10:00:00Z') } };
}

const bound = (context, errors = []) => bindFileCommands(createFileCommandRegistry(), context, (error, failure) => errors.push([error.message, failure]));

test('registry: unique ids, lookup, unregister and binding', () => {
  const registry = new CommandRegistry();
  const off = registry.register({ id: 'x', label: 'X', execute: (receiver, n) => receiver.base + n });
  assert.throws(() => registry.register({ id: 'x', label: 'again', execute() {} }), /already registered/);
  assert.throws(() => registry.register({ id: 'y' }), /execute/);
  assert.equal(registry.bind({ base: 40 }).x(2), 42);
  off();
  assert.equal(registry.has('x'), false);
});

test('every file command has a label, a failure text and a method name', () => {
  const ids = new Set();
  for (const command of FILE_COMMANDS) {
    assert.ok(command.label && command.failure && command.name, command.id);
    assert.ok(!ids.has(command.id));
    ids.add(command.id);
  }
  assert.equal(importSummary(1, 0), 'Imported 1 file');
  assert.equal(importSummary(2, 3), 'Imported 2 files, skipped 3 (too large or unsupported)');
});

test('import: one picked .zip is unpacked, other files are read; the first import opens', async () => {
  const zip = fakeContext({ picked: [{ name: 'Project.ZIP' }] });
  await bound(zip.context).importFiles();
  assert.deepEqual(zip.log.slice(0, 2), [['import', ['from-zip.txt'], ''], ['open', 'from-zip.txt']]);
  assert.deepEqual(zip.log[2], ['toast', 'Imported 1 file', 'success']);

  const files = fakeContext({ picked: [{ name: 'a.txt' }, { name: 'b.txt' }] });
  await bound(files.context).importDropped([{ name: 'c.txt' }], 'src');
  assert.deepEqual(files.log[0], ['import', ['c.txt'], 'src']);
  assert.match(files.log.at(-1)[1], /skipped 1/);
});

test('read-only sources refuse imports with a warning', async () => {
  const { context, log } = fakeContext({ writable: false, picked: [{ name: 'a.txt' }] });
  await bound(context).importFiles();
  assert.deepEqual(log.map(([kind, , level]) => [kind, level]), [['toast', 'warning']]);
});

test('export and download: workspace and folder ZIPs, single files as blobs', async () => {
  const { context, log } = fakeContext();
  const actions = bound(context);
  await actions.exportZip();
  assert.deepEqual(log.slice(0, 2), [['save'], ['zip', 'codeleaf-workspace-2026-01-02.zip', null]]);
  await actions.download('src');
  assert.deepEqual(log.at(-1), ['zip', 'src.zip', 'src']);
  await actions.download('src/a.py');
  assert.deepEqual(log.at(-1), ['download', 'a.py']);
});

test('failures are reported with the command\'s text instead of thrown', async () => {
  const { context } = fakeContext();
  context.controller.readBlob = async () => null;
  const errors = [];
  assert.equal(await bound(context, errors).download('src/a.py'), undefined);
  assert.deepEqual(errors, [['The contents of this file are not available.', 'Could not download']]);
});

test('folder commands and menu entries', async () => {
  const { context, log } = fakeContext({ kind: 'local' });
  const actions = bound(context);
  await actions.closeFolder();
  assert.deepEqual(log.slice(-2), [['save'], ['close']]);
  await actions.reconnectFolder();
  assert.match(log.at(-1)[1], /not granted/);
  await actions.copySnapshot();
  assert.match(log.at(-1)[1], /Copied 3 files/);
  const entry = actions.command('file.import');
  assert.equal(entry.label, 'Import Files…');
  assert.equal(typeof entry.run, 'function');
  assert.equal(actions.command('nope'), null);
});
