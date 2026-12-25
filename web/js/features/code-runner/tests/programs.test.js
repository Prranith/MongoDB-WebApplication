import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeResult, languageForPath, progressLine, readsInput, runCommand } from '../domain/programs.js';

test('languages and command lines', () => {
  assert.equal(languageForPath('src/Main.java'), 'java');
  assert.equal(languageForPath('a.CC'), 'cpp');
  assert.equal(languageForPath('notes.txt'), null);
  assert.equal(languageForPath('.py'), null);
  assert.equal(runCommand('python', 'dir/hello.py'), 'python3 hello.py');
  assert.equal(runCommand('cpp', 'a.cpp'), 'g++ a.cpp -o main && ./main');
  assert.equal(runCommand('java', ''), 'java Main.java');
});

test('progress lines', () => {
  assert.equal(progressLine({ percent: 42.4, stage: 'compile', label: 'Compiling', detail: 'a.c' }), '[ 42%] COMPILE · Compiling — a.c');
  assert.equal(progressLine({ percent: 100, stage: 'done' }), '[100%] DONE');
});

test('result statuses read correctly', () => {
  const ok = describeResult({ status: 'ok', exitCode: 0, durationMs: 1234 });
  assert.equal(ok.ok, true);
  assert.equal(ok.exitLine, '[Process exited with code 0 in 1.23 s]');
  const exit = describeResult({ status: 'ok', exitCode: 3 });
  assert.equal(exit.ok, false);
  assert.equal(exit.title, 'Exited with code 3');
  const compile = describeResult({ status: 'compile_error', exitCode: 1 });
  assert.equal(compile.errorsLabel, 'Compiler output:');
  assert.equal(compile.exitLine, null);
  assert.equal(describeResult({ status: 'unavailable' }).kind, 'warning');
  assert.equal(describeResult({ status: 'weird' }).title, 'Runtime error');
});

test('input hint only when the program reads input and none was given', () => {
  assert.equal(readsInput('n = int(input())'), true);
  assert.equal(readsInput('print(1)'), false);
  const failed = { status: 'runtime_error', exitCode: 1 };
  assert.equal(describeResult(failed, { source: 'input()', stdin: '' }).inputHint, true);
  assert.equal(describeResult(failed, { source: 'input()', stdin: '5' }).inputHint, false);
  assert.equal(describeResult({ status: 'ok', exitCode: 0 }, { source: 'input()' }).inputHint, false);
});

test('request failures: the first matching rule describes the error', async () => {
  const { describeRequestFailure } = await import('../domain/failures.js');
  assert.equal(describeRequestFailure({ isNetwork: true }).status, 'unavailable');
  assert.deepEqual(describeRequestFailure({ status: 429, message: '' }), { status: 'rate_limited', kind: 'warning', title: 'Slow down',
    message: 'Too many runs in a short time. Your code was not run; try again shortly.' });
  assert.equal(describeRequestFailure({ code: 'RATE_LIMITED', message: 'Wait 3 s' }).message, 'Wait 3 s');
  assert.equal(describeRequestFailure({ status: 413 }).status, 'too_large');
  assert.equal(describeRequestFailure({ status: 503 }).kind, 'warning');
  assert.deepEqual(describeRequestFailure(null), { status: 'error', kind: 'error', title: 'Run failed', message: 'The program could not be run.' });
});
