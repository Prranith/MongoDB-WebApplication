import assert from 'node:assert/strict';
import { test } from 'node:test';

import { FileTree, TreeError } from '../domain/file-tree.js';
import { EditorCommands } from '../views/editor-commands.js';
import { TreeNameInput } from '../views/tree-name-input.js';

function fakeEditor() {
  const calls = [];
  const cm = {
    selection: 'sel', selected: true,
    getSelection: () => cm.selection,
    somethingSelected: () => cm.selected,
    getCursor: (which) => (which === 'from' ? { line: 4, ch: 0 } : { line: 2, ch: 3 }),
    replaceSelection: (text) => calls.push(['insert', text]),
    execCommand: (name) => calls.push(['command', name]),
    setCursor: (target) => calls.push(['cursor', target]),
    scrollIntoView: () => {},
    getScrollInfo: () => ({ top: 10, left: 0 }),
  };
  return { calls, cm, focus: () => calls.push(['focus']) };
}

function fakeDoc(text) {
  const doc = {
    text, undone: 0,
    lastLine: () => 0, getLine: () => doc.text,
    replaceRange: (next) => { doc.text = next; },
    undo: () => { doc.undone += 1; doc.text = 'before'; },
    getValue: () => doc.text,
  };
  return doc;
}

test('EditorCommands act only while the code editor shows a file', () => {
  const editor = fakeEditor();
  const doc = fakeDoc('old');
  const updates = [];
  const views = [];
  let state = { path: 'a.py', editing: true };
  const controller = {
    activeFile: () => ({ path: 'a.py', readOnly: false }),
    file: (path) => (path ? { path, language: 'python', content: 'x' } : null),
    updateContent: (...args) => updates.push(args),
    viewFor: () => 'notebook',
    setView: (...args) => views.push(args),
  };
  const commands = new EditorCommands({ editor, docs: { get: () => doc }, controller, active: () => state });

  assert.equal(commands.selection(), 'sel');
  assert.equal(commands.selectionLine(), 4);
  commands.insertText('hi');
  commands.command('toggleComment');
  assert.equal(commands.replaceContent('new'), true);
  assert.deepEqual(updates, [], 'the editor reports its own change while editing');
  assert.deepEqual(commands.snapshot(), { fileName: 'a.py', language: 'python', content: 'x', cursor: { line: 2, ch: 3 }, scroll: { top: 10, left: 0 } });
  commands.revealLine(3, 2);
  assert.deepEqual(views, [['a.py', 'editor']]);

  state = { path: 'a.py', editing: false };
  assert.equal(commands.selection(), '');
  assert.equal(commands.selectionLine(), 0);
  assert.equal(commands.undo(), true);
  assert.deepEqual(updates, [['a.py', 'before', 'api']], 'another view is open: the change is saved directly');
  const before = editor.calls.length;
  commands.insertText('ignored');
  commands.focus();
  assert.equal(editor.calls.length, before);

  state = { path: null, editing: false };
  assert.equal(commands.snapshot(), null);
});

test('TreeNameInput commits a rename, a folder or a file, and keeps refused names open', () => {
  const finished = [];
  const tree = new FileTree();
  tree.createFile('src/a.py', '');
  const controller = {
    tree,
    rename: (path, name) => ({ to: `src/${name}` }),
    createFolder: (path) => path,
    createFile: (path) => { if (path.endsWith('bad')) throw new TreeError('Bad name'); return path; },
  };
  const names = new TreeNameInput({}, { controller, onFinish: (selected) => finished.push(selected) });
  const input = (value) => ({ value, dataset: {}, setAttribute() {}, focus() {} });

  names.beginRename('src/a.py');
  assert.equal(names.active, true);
  names.commit(input('a.py'));
  assert.deepEqual(finished, [undefined], 'the same name changes nothing');

  names.beginRename('src/a.py');
  names.commit(input('b.py'));
  names.beginCreate('folder', 'src');
  names.commit(input('lib'));
  names.beginCreate('file', '');
  names.commit(input('main.py'));
  assert.deepEqual(finished, [undefined, 'src/b.py', 'src/lib', 'main.py']);
  assert.equal(names.active, false);

  names.beginCreate('file', 'src');
  const refused = input('bad');
  const toasts = [];
  const node = () => ({
    className: '', isConnected: true, classList: { add() {} }, setAttribute() {}, appendChild() {}, remove() {},
    set innerHTML(markup) { toasts.push(markup); }, querySelector: () => ({ addEventListener() {} }),
  });
  globalThis.document = { createElement: node, body: { appendChild() {} } };
  try {
    names.commit(refused);
  } finally {
    delete globalThis.document;
  }
  assert.equal(names.active, true, 'a refused name keeps editing');
  assert.equal(refused.dataset.busy, undefined);
  assert.equal(refused.title, 'Bad name');
  assert.match(toasts.join(''), /Bad name/);
  assert.deepEqual(finished, [undefined, 'src/b.py', 'src/lib', 'main.py']);
});
