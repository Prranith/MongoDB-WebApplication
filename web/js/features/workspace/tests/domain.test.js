import assert from 'node:assert/strict';
import { test } from 'node:test';

import { classifyImport, isTextPath, stripCommonRoot } from '../domain/archive-entries.js';
import { FileTree, TreeError } from '../domain/file-tree.js';
import { formatSource } from '../domain/format.js';
import { iconForPath, javaClassName, languageForPath, starterContent } from '../domain/languages.js';
import { basename, dirname, extension, isWithin, normalizePath, rebase, stem, validateName } from '../domain/paths.js';
import { RunHistory } from '../domain/run-history.js';
import { searchFiles } from '../domain/search.js';

test('paths: normalise, split and rebase', () => {
  assert.equal(normalizePath('/a//b/./c/'), 'a/b/c');
  assert.equal(normalizePath('a\\b'), 'a/b');
  assert.equal(basename('src/main.py'), 'main.py');
  assert.equal(dirname('src/main.py'), 'src');
  assert.equal(dirname('main.py'), '');
  assert.equal(extension('Main.JAVA'), 'java');
  assert.equal(extension('.gitignore'), '');
  assert.equal(stem('a/Main.java'), 'Main');
  assert.ok(isWithin('a/b/c', 'a/b'));
  assert.ok(!isWithin('a/bc', 'a/b'));
  assert.equal(rebase('a/b/c.py', 'a/b', 'x'), 'x/c.py');
});

test('paths: validateName rejects unsafe names', () => {
  assert.equal(validateName('ok.py'), null);
  for (const bad of ['', ' a', 'a/b', '..', 'a:b', 'x'.repeat(121)]) assert.ok(validateName(bad), bad);
});

test('languages: editor language, icons and starters', () => {
  assert.equal(languageForPath('q.mongodb'), 'mongodb');
  assert.equal(languageForPath('x.cc'), 'cpp');
  assert.equal(languageForPath('notes.txt'), 'plain');
  assert.match(iconForPath('a.py'), /python\.svg$/);
  assert.match(iconForPath('x', { folder: true, open: true }), /folder-base-open\.svg$/);
  assert.equal(javaClassName('my-app.java'), 'my_app');
  assert.equal(javaClassName('1st.java'), 'Main1st');
  assert.match(starterContent('Solution.java'), /public class Solution/);
  assert.match(starterContent('q.sql'), /SELECT/);
  assert.equal(starterContent('notes.txt'), '');
});

test('file tree: create, nest, sort folders first', () => {
  const tree = new FileTree();
  tree.createFile('src/b.py', 'b');
  tree.createFile('a.txt');
  tree.createFolder('docs');
  tree.createFile('src/a10.py');
  tree.createFile('src/a2.py');
  const rows = tree.visibleRows().map((r) => r.path);
  assert.deepEqual(rows, ['docs', 'src', 'src/a2.py', 'src/a10.py', 'src/b.py', 'a.txt']);
  assert.throws(() => tree.createFile('a.txt'), TreeError);
  assert.throws(() => tree.createFile('a.txt/x.py'), TreeError);
  tree.toggle('src');
  assert.deepEqual(tree.visibleRows().map((r) => r.path), ['docs', 'src', 'a.txt']);
  assert.equal(tree.files().length, 4);
});

test('file tree: rename moves children and refuses clashes', () => {
  const tree = new FileTree([{ path: 'p/x.py', content: '1' }, { path: 'p/y.py', content: '2' }, { path: 'q.py' }]);
  const result = tree.rename('p', 'pkg');
  assert.deepEqual(result.moved.map((m) => m.to).sort(), ['pkg', 'pkg/x.py', 'pkg/y.py']);
  assert.equal(tree.get('pkg/x.py').content, '1');
  assert.throws(() => tree.rename('q.py', 'pkg'), TreeError);
  assert.throws(() => tree.rename('q.py', 'bad/name'), TreeError);
  assert.deepEqual(tree.remove('pkg').sort(), ['pkg', 'pkg/x.py', 'pkg/y.py']);
  assert.equal(tree.size, 1);
});

test('file tree: write, uniqueName, JSON round trip, legacy import', () => {
  const tree = new FileTree([{ path: 'a.py', content: '' }]);
  assert.equal(tree.write('a.py', 'x'), true);
  assert.equal(tree.write('a.py', 'x'), false);
  assert.equal(tree.uniqueName('', 'a.py'), 'a-2.py');
  const copy = new FileTree(tree.toJSON());
  assert.equal(copy.get('a.py').content, 'x');
  const legacy = FileTree.fromLegacy([{ name: 'k', path: 'kishor.mongo', type: 'file', content: '' },
    { name: 'm', path: 'mine.mongo', type: 'file', content: 'db.x.find()' }, { path: '../evil', type: 'file' }, null]);
  assert.deepEqual(legacy.toJSON().map((e) => e.path), ['mine.mongo']);
});

test('search: names, contents, case, regex and limits', () => {
  const entries = [
    { path: 'src', type: 'folder' },
    { path: 'src/Main.java', type: 'file', content: 'class Main {\n  // TODO fix\n}' },
    { path: 'notes.txt', type: 'file', content: 'todo: tests\nnothing' },
  ];
  assert.equal(searchFiles(entries, 'todo').results.length, 2);
  assert.equal(searchFiles(entries, 'TODO', { matchCase: true }).results.length, 1);
  assert.equal(searchFiles(entries, 'main', { scope: 'names' }).results[0].kind, 'file');
  const regex = searchFiles(entries, '^\\s*//', { regex: true });
  assert.equal(regex.results[0].line, 2);
  assert.ok(searchFiles(entries, '(', { regex: true }).error);
  const limited = searchFiles(entries, 'o', { limit: 2 });
  assert.equal(limited.results.length, 2);
  assert.ok(limited.truncated);
  assert.deepEqual(searchFiles(entries, '   ').results, []);
});

test('history: newest first, cap keeps favourites, rename follows', () => {
  let tick = 0;
  const history = new RunHistory([], { max: 3, now: () => new Date(1_700_000_000_000 + (tick += 1000)) });
  const first = history.add({ path: 'a.py', runner: 'code', source: 'print(1)', ok: true });
  history.toggleFavorite(first.id);
  for (let i = 0; i < 4; i += 1) history.add({ path: `f${i}.py`, runner: 'code', source: String(i), ok: i % 2 === 0 });
  const list = history.list();
  assert.equal(list.length, 3);
  assert.ok(list.some((e) => e.id === first.id), 'favourite survives the cap');
  assert.equal(list[0].path, 'f3.py');
  history.renamePath('a.py', 'b.py');
  assert.equal(history.get(first.id).path, 'b.py');
  history.clear({ keepFavorites: true });
  assert.deepEqual(history.list().map((e) => e.id), [first.id]);
});

test('import rules: text only, skip folders, strip shared root', () => {
  assert.ok(isTextPath('Makefile'));
  assert.ok(!isTextPath('photo.png'));
  assert.deepEqual(classifyImport('proj/node_modules/x.js', 10), { keep: false, reason: 'skipped folder' });
  assert.equal(classifyImport('proj/a.py', 2_000_000).keep, false);
  assert.deepEqual(classifyImport('proj/a.py', 10), { keep: true, path: 'proj/a.py', kind: 'text' });
  assert.deepEqual(stripCommonRoot(['proj/a.py', 'proj/src/b.py']), ['a.py', 'src/b.py']);
  assert.deepEqual(stripCommonRoot(['a.py', 'proj/b.py']), ['a.py', 'proj/b.py']);
});

test('format: whitespace, tabs, blank lines, final newline', () => {
  assert.equal(formatSource('\n\n\tx = 1   \n\n\n\ny\n\n'), '    x = 1\n\ny\n');
  assert.equal(formatSource('a\r\nb', { tabWidth: 2 }), 'a\nb\n');
  assert.equal(formatSource('   \n'), '');
});
