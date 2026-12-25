import assert from 'node:assert/strict';
import { test } from 'node:test';

import { RunHistoryService } from '../app/run-history-service.js';
import { SaveScheduler } from '../app/save-scheduler.js';
import { MAX_STDIN_CHARS, SessionState } from '../app/session-state.js';
import { FileTree } from '../domain/file-tree.js';
import { isPreviewPath, previewPath, renamedTabs, restoredTabs, storableTabs, withoutTab, withTab } from '../domain/tabs.js';
import { mountContribution } from '../views/contribution.js';
import { EditorDocuments } from '../views/editor-documents.js';

/** Timers the test fires by hand. */
function manualTimers() {
  const pending = new Map();
  let next = 1;
  return {
    set: (fn) => { pending.set(next, fn); return next++; },
    clear: (id) => pending.delete(id),
    fire: () => { const fns = [...pending.values()]; pending.clear(); fns.forEach((fn) => fn()); },
    get size() { return pending.size; },
  };
}

/** A FileSource whose save result the test chooses. */
function fakeSource(result = true) {
  return { kind: 'local', saves: [], result, save(tree, paths) { this.saves.push(paths); return typeof this.result === 'function' ? this.result() : this.result; } };
}

/** A WorkspaceStore stand-in that keeps what it is given. */
function memoryStore(initial = {}) {
  const data = { ...initial };
  return {
    data,
    loadSession: (key = 'session') => ({ tabs: [], active: null, views: {}, stdin: {}, ...data[key] }),
    saveSession: (session, key = 'session') => { data[key] = structuredClone(session); },
    loadHistory: () => data.history ?? [],
    saveHistory: (history) => { data.history = history.toJSON(); },
  };
}

// ── tabs ──────────────────────────────────────────────────────────────────

test('tabs: open once, close focuses the neighbour, follow renames, restore and store without previews', () => {
  assert.deepEqual(withTab(['a'], 'b'), ['a', 'b']);
  assert.deepEqual(withTab(['a', 'b'], 'a'), ['a', 'b']);
  assert.deepEqual(withoutTab({ tabs: ['a', 'b', 'c'], active: 'b' }, 'b'), { tabs: ['a', 'c'], active: 'c', wasActive: true });
  assert.deepEqual(withoutTab({ tabs: ['a', 'b'], active: 'b' }, 'b'), { tabs: ['a'], active: 'a', wasActive: true });
  assert.deepEqual(withoutTab({ tabs: ['a', 'b'], active: 'a' }, 'b'), { tabs: ['a'], active: 'a', wasActive: false });
  assert.deepEqual(withoutTab({ tabs: ['a'], active: 'a' }, 'a'), { tabs: [], active: null, wasActive: true });
  assert.equal(withoutTab({ tabs: ['a'], active: 'a' }, 'x'), null);
  assert.deepEqual(renamedTabs({ tabs: ['a', 'b'], active: 'a' }, new Map([['a', 'z']])), { tabs: ['z', 'b'], active: 'z' });
  assert.deepEqual(restoredTabs({ tabs: ['a', 'gone', 'b'], active: 'gone' }, (p) => p !== 'gone'), { tabs: ['a', 'b'], active: 'b' });
  const preview = previewPath('sample');
  assert.ok(isPreviewPath(preview));
  assert.deepEqual(storableTabs({ tabs: ['a', preview], active: preview }), { tabs: ['a'], active: null });
});

// ── SaveScheduler ─────────────────────────────────────────────────────────

test('save scheduler: debounces edits, reports dirty files and clears them once saved', () => {
  const timers = manualTimers();
  const dirty = [];
  const saves = new SaveScheduler({ timers, onDirty: (list) => dirty.push(list) });
  const source = fakeSource();
  saves.attach(source, new FileTree([{ path: 'a.py', content: '' }, { path: 'b.py', content: '' }]));
  saves.markDirty('a.py');
  saves.markDirty('a.py');
  saves.markDirty('b.py');
  assert.deepEqual(dirty, [['a.py'], ['a.py', 'b.py']]);
  assert.equal(timers.size, 1);
  timers.fire();
  assert.deepEqual(source.saves, [['a.py', 'b.py']]);
  assert.deepEqual(saves.dirty, []);
  assert.deepEqual(dirty.at(-1), []);
});

test('save scheduler: a refused save keeps files dirty, warns once per streak and retries them', async () => {
  const failures = [];
  const saves = new SaveScheduler({ timers: manualTimers(), onFailure: (detail) => failures.push(detail) });
  const source = fakeSource(false);
  saves.attach(source, new FileTree([{ path: 'a.py', content: '' }]));
  saves.markDirty('a.py');
  assert.equal(saves.flush(), false);
  assert.equal(saves.flush(), false);
  assert.deepEqual(failures.map((f) => f.source), ['local']);
  assert.deepEqual(saves.dirty, ['a.py']);
  source.result = () => Promise.resolve(true);
  assert.equal(await saves.saveNow(), true);
  assert.deepEqual(source.saves.at(-1), ['a.py']);
  assert.deepEqual(saves.dirty, []);
});

test('save scheduler: renames and deletes follow pending paths; track reports refused changes', async () => {
  const failures = [];
  const saves = new SaveScheduler({ timers: manualTimers(), onFailure: (detail) => failures.push(detail) });
  const source = fakeSource();
  saves.attach(source, new FileTree());
  saves.markDirty('a.py');
  saves.markDirty('b.py');
  saves.rename(new Map([['a.py', 'z.py']]));
  saves.forget(['b.py']);
  assert.deepEqual(saves.dirty, ['z.py']);
  saves.flush();
  assert.deepEqual(source.saves, [['z.py']]);
  const original = console.error;
  console.error = () => {};
  try {
    assert.equal(await saves.track(Promise.reject(new Error('denied'))), false);
  } finally {
    console.error = original;
  }
  assert.equal(await saves.track(Promise.resolve()), true);
  assert.equal(failures.length, 1);
});

// ── SessionState ──────────────────────────────────────────────────────────

test('session state: per-file view and stdin, saved with the open tabs per source', () => {
  const store = memoryStore({ folder: { tabs: ['a.sql'], active: 'a.sql', views: { 'a.sql': 'notebook' }, stdin: {} } });
  let open = { tabs: ['a.sql', previewPath('x')], active: 'a.sql' };
  const session = new SessionState({ openTabs: () => open });
  assert.deepEqual(session.load(store, 'folder'), { tabs: ['a.sql'], active: 'a.sql' });

  const runner = { views: [{ id: 'notebook' }], defaultView: 'notebook' };
  assert.equal(session.viewFor('a.sql', runner), 'notebook');
  assert.equal(session.viewFor('a.sql', null), 'editor');
  assert.equal(session.viewFor('new.sql', runner), 'notebook');

  session.setStdin('a.sql', 'x'.repeat(MAX_STDIN_CHARS + 5));
  assert.equal(session.stdinFor('a.sql').length, MAX_STDIN_CHARS);
  assert.deepEqual(store.data.folder.tabs, ['a.sql']);

  session.rename(new Map([['a.sql', 'b.sql']]));
  open = { tabs: ['b.sql'], active: 'b.sql' };
  session.setView('b.sql', 'editor');
  assert.deepEqual(store.data.folder.views, { 'b.sql': 'editor' });
  assert.equal(session.stdinFor('b.sql').length, MAX_STDIN_CHARS);
  session.forget(['b.sql']);
  session.save();
  assert.deepEqual([store.data.folder.views, store.data.folder.stdin], [{}, {}]);
});

// ── RunHistoryService ─────────────────────────────────────────────────────

test('run history service: persists every change and bumps its version', () => {
  const versions = [];
  const store = memoryStore();
  const runs = new RunHistoryService({ onChange: (version) => versions.push(version) });
  runs.load(store);
  assert.equal(runs.version, 1);
  const entry = runs.record({ path: 'a.py', runner: 'code', source: 'print(1)', ok: true });
  runs.toggleFavorite(entry.id);
  runs.rename([{ from: 'a.py', to: 'b.py' }]);
  assert.equal(store.data.history[0].path, 'b.py');
  assert.equal(store.data.history[0].favorite, true);
  runs.clear({ keepFavorites: true });
  assert.equal(runs.history.list().length, 1);
  runs.remove(entry.id);
  assert.deepEqual(store.data.history, []);
  assert.deepEqual(versions, [2, 3, 4, 5, 6]);
});

// ── Views without a DOM ───────────────────────────────────────────────────

test('editor documents: one document per file, synced, renamed and dropped', () => {
  const created = [];
  const docs = new EditorDocuments((content, mode) => {
    let value = content;
    const doc = { mode, getValue: () => value, setValue: (next) => { value = next; } };
    created.push(doc);
    return doc;
  });
  const doc = docs.open({ path: 'a.py', content: '1' }, 'python');
  assert.equal(docs.open({ path: 'a.py', content: '2' }, 'python'), doc);
  assert.equal(doc.getValue(), '2');
  docs.sync('a.py', '3');
  assert.equal(doc.getValue(), '3');
  assert.equal(docs.rename('a.py', 'b.py'), true);
  assert.equal(docs.get('b.py'), doc);
  assert.equal(docs.rename('a.py', 'c.py'), false);
  docs.drop('b.py');
  assert.equal(docs.get('b.py'), undefined);
  assert.equal(docs.blank().getValue(), '');
  assert.equal(created.length, 2);
});

test('mountContribution: a failing mount shows the fallback; cleanup errors are contained', () => {
  const original = console.error;
  const logged = [];
  console.error = (message) => logged.push(message);
  try {
    const host = {};
    mountContribution(host, () => { throw new Error('boom'); }, { name: 'tool "x"', fallback: (h) => { h.failed = true; } })();
    assert.equal(host.failed, true);
    let cleaned = 0;
    mountContribution({}, () => () => { cleaned += 1; }, { name: 'view "y"', fallback: () => {} })();
    assert.equal(cleaned, 1);
    mountContribution({}, () => () => { throw new Error('late'); }, { name: 'section "z"', fallback: () => {} })();
  } finally {
    console.error = original;
  }
  assert.deepEqual(logged, ['[workspace] tool "x" failed to mount', '[workspace] section "z" cleanup failed']);
});
