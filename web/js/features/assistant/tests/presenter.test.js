import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PANEL_COMMANDS, runPanelCommand } from '../app/commands.js';
import { AssistantPresenter, OWNER } from '../app/presenter.js';
import { PRESETS } from '../domain/review.js';
import { busyMarkup, errorMarkup, reviewMarkup } from '../views/answer.js';

function fakeView() {
  const calls = [];
  let text = '';
  return {
    calls,
    last: (name) => calls.filter(([n]) => n === name).at(-1)?.slice(1),
    instruction: () => text,
    setInstruction: (value) => { text = value; calls.push(['setInstruction', value]); },
    focusComposer: () => calls.push(['focus']),
    setBusy: (busy) => calls.push(['busy', busy]),
    setAutoFix: (on) => calls.push(['autofix', on]),
    showContext: (label) => calls.push(['context', label]),
    showEmpty: () => calls.push(['empty']),
    showBusy: (instruction) => calls.push(['showBusy', instruction]),
    showError: (instruction, message) => calls.push(['error', instruction, message]),
    showReview: (review) => { calls.push(['review', review]); },
  };
}

function fakeWorkbench(files = { 'a.py': 'print(1)\nprint(2)' }) {
  const marks = [];
  const state = { active: 'a.py', files: { ...files }, undone: 0, closed: null, revealed: null };
  return {
    state,
    marks,
    activeFile: () => (state.active ? { path: state.active, name: state.active, content: state.files[state.active], language: 'python', readOnly: false } : null),
    readFile: (path) => (path in state.files ? { path, content: state.files[path] } : null),
    openFile: (path) => { if (!(path in state.files)) return false; state.active = path; return true; },
    replaceContent: (text) => { state.files[state.active] = text; return true; },
    undo: () => { state.undone += 1; },
    markLines: (owner, markers) => marks.push([owner, markers]),
    revealLine: (line) => { state.revealed = line; },
    closeTool: (id) => { state.closed = id; },
  };
}

function setup({ answer, signedIn = true, confirm = true } = {}) {
  const view = fakeView();
  const workbench = fakeWorkbench();
  const toasts = [];
  const requests = [];
  const signIns = [];
  const api = { review: async (request) => { requests.push(request); if (answer instanceof Error) throw answer; return answer; } };
  const presenter = new AssistantPresenter({
    api, workbench,
    auth: { signedIn: () => signedIn, requireSignIn: (then) => signIns.push(then) },
    feedback: { toast: (message, options) => toasts.push([message, options]), confirm: async () => confirm },
  });
  presenter.attach(view);
  return { presenter, view, workbench, toasts, requests, signIns };
}

const ANSWER = { summary: 'Looks fine', suggestion: 'Use a loop', correctedCode: 'for i in (1, 2):\n    print(i)', provider: 'test',
  lineNotes: [{ line: 2, note: 'repeated' }, { line: null, note: 'general' }] };

test('attach draws the context line and the empty state', () => {
  const { view } = setup();
  assert.deepEqual(view.calls.slice(0, 2), [['context', 'Whole file: a.py'], ['empty']]);
});

test('ask sends the file, marks line notes and shows the review', async () => {
  const { presenter, view, workbench, requests } = setup({ answer: ANSWER });
  view.setInstruction('Why?');
  await presenter.ask();
  assert.equal(requests[0].code, 'print(1)\nprint(2)');
  assert.equal(requests[0].instruction, 'Why?');
  assert.deepEqual(view.last('showBusy'), ['Why?']);
  assert.deepEqual(workbench.marks.at(-1), [OWNER, [{ line: 2, message: 'repeated', kind: 'info' }]]);
  const [review] = view.last('review');
  assert.equal(review.applied, false);
  assert.deepEqual(review.general, ['general']);
  assert.equal(view.instruction(), '', 'the composer is cleared after an answer');
  assert.deepEqual(view.calls.filter(([n]) => n === 'busy').map(([, b]) => b), [true, false]);
});

test('ask refuses empty files and asks for sign-in first', async () => {
  const guest = setup({ answer: ANSWER, signedIn: false });
  await guest.presenter.ask();
  assert.equal(guest.requests.length, 0);
  assert.equal(guest.signIns.length, 1);

  const empty = setup({ answer: ANSWER });
  empty.workbench.state.files['a.py'] = '   ';
  await empty.presenter.ask();
  assert.equal(empty.requests.length, 0);
  assert.match(empty.toasts[0][0], /empty/);
});

test('failures: 401 asks for sign-in again, other errors are shown, aborts are silent', async () => {
  const unauthorized = setup({ answer: Object.assign(new Error('no'), { status: 401 }) });
  await unauthorized.presenter.ask();
  assert.equal(unauthorized.signIns.length, 1);
  assert.equal(unauthorized.view.calls.at(-2)[0], 'empty');

  const broken = setup({ answer: new Error('Provider down') });
  await broken.presenter.ask();
  assert.equal(broken.view.last('error')[1], 'Provider down');

  const aborted = setup({ answer: Object.assign(new Error('stop'), { name: 'AbortError' }) });
  await aborted.presenter.ask();
  assert.equal(aborted.view.last('error'), undefined);
});

test('apply replaces the file, clears markers and undo restores them', async () => {
  const { presenter, view, workbench, toasts } = setup({ answer: ANSWER });
  await presenter.ask();
  await presenter.apply();
  assert.equal(workbench.state.files['a.py'], ANSWER.correctedCode);
  assert.deepEqual(workbench.marks.at(-1), [OWNER, []]);
  assert.equal(view.last('review')[0].applied, true);
  assert.equal(toasts.at(-1)[1].kind, 'success');
  await presenter.undo();
  assert.equal(workbench.state.undone, 1);
  assert.equal(view.last('review')[0].applied, false);
  assert.equal(workbench.marks.at(-1)[1].length, 1);
});

test('apply stops when declined or when the reviewed file is gone', async () => {
  const declined = setup({ answer: ANSWER, confirm: false });
  await declined.presenter.ask();
  await declined.presenter.apply();
  assert.equal(declined.workbench.state.files['a.py'], 'print(1)\nprint(2)');

  const gone = setup({ answer: ANSWER });
  await gone.presenter.ask();
  delete gone.workbench.state.files['a.py'];
  gone.workbench.state.active = null;
  await gone.presenter.apply();
  assert.match(gone.toasts.at(-1)[0], /no longer exists/);
});

test('reset, presets, auto-fix and close', async () => {
  const { presenter, view, workbench } = setup({ answer: ANSWER });
  await presenter.ask();
  presenter.reset();
  assert.equal(presenter.review, null);
  assert.equal(view.instruction(), PRESETS[0].instruction);
  presenter.usePreset('explain');
  assert.equal(view.instruction(), PRESETS[1].instruction);
  presenter.toggleAutoFix();
  assert.deepEqual(view.last('autofix'), [true]);
  presenter.close();
  assert.equal(workbench.state.closed, OWNER);
});

test('panel commands are a registry; unknown ids are ignored', async () => {
  assert.deepEqual(Object.keys(PANEL_COMMANDS).sort(), ['apply', 'autofix', 'close', 'new', 'send', 'undo']);
  const seen = [];
  const presenter = { toggleAutoFix: () => seen.push('autofix'), close: () => seen.push('close') };
  await runPanelCommand('autofix', presenter);
  await runPanelCommand('close', presenter);
  await runPanelCommand('toString', presenter);
  assert.deepEqual(seen, ['autofix', 'close']);
});

test('answer markup escapes the instruction and shows the diff with Apply/Undo', () => {
  assert.match(String(busyMarkup('<b>')), /&lt;b&gt;/);
  assert.match(String(errorMarkup('', 'down')), /Assistant unavailable/);
  const review = { instruction: 'x', original: 'a\nb', data: { ...ANSWER, correctedCode: 'a\nc' }, markers: [], general: [], applied: false };
  const markup = String(reviewMarkup(review, (text) => `<p>${text}</p>`));
  assert.match(markup, /data-ai="apply"/);
  assert.match(markup, /\+1 −1/);
  assert.match(String(reviewMarkup({ ...review, applied: true }, String)), /data-ai="undo"/);
});
