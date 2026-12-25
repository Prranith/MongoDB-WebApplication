import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MAX_ITEMS, PaletteModel } from '../domain/palette.js';

const commands = [
  { id: 'file.new', label: 'New File', key: 'Ctrl+N', menu: 'File', run: () => 'new' },
  { id: 'run.stop', label: 'Stop', menu: 'Run', enabled: () => false, run: () => 'stop' },
  { id: 'view.search', label: 'Search Workspace', menu: 'View', run: () => 'search' },
];

test('palette model: enabled commands first, files below until a query is typed', () => {
  const opened = [];
  const model = new PaletteModel({ commands, files: [{ path: 'src/new.py' }], onFile: (path) => opened.push(path) });
  assert.deepEqual(model.items.map((i) => i.label), ['New File', 'Search Workspace', 'src/new.py']);
  assert.equal(model.items[0].hint, 'Ctrl+N');
  assert.equal(model.items[1].hint, 'View');
  model.search('new.py');
  assert.equal(model.at(0).label, 'src/new.py');
  model.at(0).run();
  assert.deepEqual(opened, ['src/new.py']);
});

test('palette model: selection moves within the list and resets on a new search', () => {
  const files = Array.from({ length: MAX_ITEMS + 10 }, (_, i) => ({ path: `f${i}.txt` }));
  const model = new PaletteModel({ commands, files, onFile: () => {} });
  assert.equal(model.items.length, MAX_ITEMS);
  model.move(-1);
  assert.equal(model.selected, 0);
  model.move(1);
  model.move(1);
  assert.equal(model.selected, 2);
  model.search('zzz');
  assert.equal(model.items.length, 0);
  assert.equal(model.selected, 0);
  assert.equal(model.at(model.selected), null);
});
