/**
 * Answering a coding question (view): pick a language, write code (drafts
 * are kept per language and autosaved), run the sample cases or your own
 * input, and submit for grading. Ctrl+Enter runs, Ctrl+Shift+Enter submits.
 * The answer state and actions live in the CodeAnswer presenter
 * (presenters/answer-actions.js); this file renders and wires events.
 */
import { html, on, render } from '../../../../core/dom.js';
import { createCodeEditor } from '../../../../ui/code-editor.js';
import { LANGUAGE_LABELS } from '../../model/questions.js';
import { CodeAnswer } from '../../presenters/answer-actions.js';
import { browserUi } from '../shared/ui-port.js';
import { withBusy } from '../shared/ui.js';
import { gradeResult, outcomeMarkup } from './result-panel.js';

const ACTIONS = '[data-exam-run="run"],[data-exam-run="check"],[data-exam-run="submit"]';

function samplesMarkup(samples) {
  return samples.length ? samples.map((s, i) => html`
    <div class="exam-sample"><span class="exam-io-label">Sample ${i + 1}</span>
      <div class="exam-case-grid"><pre class="exam-code">${s.input || ' '}</pre><pre class="exam-code">${s.expectedOutput || ' '}</pre></div></div>`)
    : html`<p class="muted">This question has no sample cases; use custom input to try your code.</p>`;
}

/** The answer area of a coding question. */
export function codeRunnerMarkup(q, language) {
  const allowed = q.coding?.allowedLanguages ?? [];
  const samples = q.coding?.sampleCases ?? [];
  return html`
    <div class="exam-code-run">
      <div class="exam-code-toolbar">
        <label class="exam-inline-field">Language
          <select class="select" data-exam-run="language">${allowed.map((lang) => html`
            <option value="${lang}" ${lang === language ? 'selected' : ''}>${LANGUAGE_LABELS[lang] ?? lang}</option>`)}</select>
        </label>
        ${q.coding?.templateType === 'solve_function' ? html`<span class="muted exam-small">Complete the function: input and output are handled for you.</span>` : html`<span class="muted exam-small">Read from standard input, print to standard output.</span>`}
        <span class="exam-grow"></span>
        <button type="button" class="btn btn-ghost btn-sm" data-exam-run="reset">Reset code</button>
      </div>
      <div class="exam-code-editor exam-code-editor-tall" data-exam-run="editor" data-exam-editor></div>
      <div class="exam-console-io">
        <div class="exam-code-tabs" role="tablist">
          <button type="button" role="tab" class="exam-tab is-active" data-exam-run="mode" data-mode="samples">Sample cases (${samples.length})</button>
          <button type="button" role="tab" class="exam-tab" data-exam-run="mode" data-mode="custom">Custom input</button>
        </div>
        <div data-exam-run="mode-body">
          <div data-exam-mode="samples">${samplesMarkup(samples)}</div>
          <div data-exam-mode="custom" hidden>
            <textarea class="textarea mono" rows="4" data-exam-run="stdin" placeholder="Input for your program"></textarea>
          </div>
        </div>
        <div class="exam-run-actions">
          <button type="button" class="btn btn-secondary" data-exam-run="run" data-rate-limited title="Ctrl+Enter">Run</button>
          <button type="button" class="btn btn-ghost" data-exam-run="check" data-rate-limited title="Grade without recording a submission">Check</button>
          <button type="button" class="btn btn-primary" data-exam-run="submit" data-rate-limited title="Ctrl+Shift+Enter">Submit</button>
        </div>
        <div data-exam-run="progress"></div>
        <div class="exam-run-output" data-exam-run="output" aria-live="polite"></div>
      </div>
    </div>`;
}

/**
 * Run one of the runner's actions: every action button is disabled while it
 * runs, and its outcome is shown in the output pane.
 * @returns {(button: HTMLButtonElement, label: string, task: () => Promise<object>) => Promise<void>}
 */
function runAction(host, output) {
  const setActionsDisabled = (disabled) => host.querySelectorAll(ACTIONS).forEach((b) => { b.disabled = disabled; });
  return (button, label, task) => withBusy(button, async () => {
    setActionsDisabled(true);
    try {
      const markup = outcomeMarkup(await task());
      if (markup && host.isConnected) output.innerHTML = markup;
    } finally {
      setActionsDisabled(false);
    }
  }, label);
}

/**
 * @param {HTMLElement} host
 * @param {{q: object, book: object, work: object, changed: (q: object) => void, setEditor: (editor: object|null) => void}} options
 * @returns {() => void}
 */
export function mountCodeRunner(host, { q, book, work, changed, setEditor }) {
  const answer = new CodeAnswer({ q, book, work, changed, confirm: browserUi.confirm });
  render(host, codeRunnerMarkup(q, answer.language));
  const $ = (name) => host.querySelector(`[data-exam-run="${name}"]`);
  const output = $('output');
  if (answer.lastGrade) output.innerHTML = gradeResult(answer.lastGrade);

  const editor = createCodeEditor($('editor'), {
    language: answer.language, value: answer.code,
    onChange: (value) => answer.setCode(value),
    extraKeys: {
      'Ctrl-Enter': () => $('run').click(), 'Cmd-Enter': () => $('run').click(),
      'Shift-Ctrl-Enter': () => $('submit').click(), 'Shift-Cmd-Enter': () => $('submit').click(),
    },
  });
  setEditor(editor);

  const act = runAction(host, output);
  const showMode = (button) => {
    answer.setMode(button.dataset.mode);
    host.querySelectorAll('[data-exam-run="mode"]').forEach((b) => b.classList.toggle('is-active', b === button));
    host.querySelectorAll('[data-exam-mode]').forEach((panel) => { panel.hidden = panel.dataset.examMode !== answer.mode; });
  };

  const offs = [
    on(host, 'change', '[data-exam-run="language"]', (event, select) => {
      editor.setLanguage(select.value);
      editor.value = answer.setLanguage(select.value);
    }),
    on(host, 'click', '[data-exam-run="reset"]', async () => {
      const starter = await answer.reset();
      if (starter !== null) editor.value = starter;
    }),
    on(host, 'click', '[data-exam-run="mode"]', (event, button) => showMode(button)),
    on(host, 'click', '[data-exam-run="run"]', (event, button) => act(button, 'Running…', () => answer.run($('stdin').value, $('progress')))),
    on(host, 'click', '[data-exam-run="check"]', (event, button) => act(button, 'Checking…', () => answer.check($('progress')))),
    on(host, 'click', '[data-exam-run="submit"]', (event, button) => act(button, 'Submitting…', () => answer.submit($('progress')))),
  ];
  return () => {
    offs.forEach((off) => off());
    setEditor(null);
    editor.destroy();
  };
}
