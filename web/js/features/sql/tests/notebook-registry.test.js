import assert from 'node:assert/strict';
import { test } from 'node:test';

import { NotebookRegistry } from '../services/notebook-registry.js';

test('outputs are kept per file across remounts and cleared on demand', () => {
  const notebooks = new NotebookRegistry();
  const outputs = notebooks.outputsFor('a.sql');
  outputs[0] = { kind: 'result' };
  assert.equal(notebooks.outputsFor('a.sql'), outputs, 'the same live array');
  assert.deepEqual(notebooks.outputsFor('b.sql'), []);

  let redraws = 0;
  const notebook = { redrawOutputs: () => { redraws += 1; } };
  notebooks.add('a.sql', notebook);
  assert.equal(notebooks.get('a.sql'), notebook);
  notebooks.clearOutputs('a.sql');
  assert.deepEqual(notebooks.outputsFor('a.sql'), []);
  assert.equal(redraws, 1);

  notebooks.outputsFor('a.sql')[0] = { kind: 'stopped' };
  notebooks.forgetOutputs('a.sql');
  assert.deepEqual(notebooks.outputsFor('a.sql'), []);
  assert.equal(redraws, 1, 'forgetting does not redraw');

  notebooks.delete('a.sql', {});
  assert.equal(notebooks.get('a.sql'), notebook, 'only the mounted notebook unregisters itself');
  notebooks.delete('a.sql', notebook);
  assert.equal(notebooks.get('a.sql'), null);
  notebooks.clearOutputs('a.sql');
});
