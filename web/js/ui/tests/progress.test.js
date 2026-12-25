import assert from 'node:assert/strict';
import { test } from 'node:test';

import { clampTarget, easeToward, elapsed, stageLabel } from '../progress.js';

test('easing moves a quarter of the gap and snaps when close', () => {
  assert.equal(easeToward(0, 40), 10);
  assert.equal(easeToward(39.9, 40), 40);
  let shown = 0;
  for (let i = 0; i < 60 && shown !== 100; i += 1) shown = easeToward(shown, 100);
  assert.equal(shown, 100);
});

test('the target never moves backwards and is capped at 99', () => {
  assert.equal(clampTarget(30, 20), 30);
  assert.equal(clampTarget(30, 45), 45);
  assert.equal(clampTarget(30, 150), 99);
  assert.equal(clampTarget(0, 'x'), 0);
  assert.equal(clampTarget(0, undefined), 0);
});

test('elapsed shows tenths below ten seconds, whole seconds after', () => {
  assert.equal(elapsed(0), '0.0s');
  assert.equal(elapsed(9999), '10.0s');
  assert.equal(elapsed(10000), '10s');
  assert.equal(elapsed(12600), '13s');
});

test('stage labels are upper-cased, RUN when missing', () => {
  assert.equal(stageLabel('compile'), 'COMPILE');
  assert.equal(stageLabel('Queued'), 'QUEUED');
  assert.equal(stageLabel('custom'), 'CUSTOM');
  assert.equal(stageLabel(''), 'RUN');
  assert.equal(stageLabel(undefined), 'RUN');
});
