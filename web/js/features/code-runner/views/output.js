/**
 * Program output in the console: the command line, stdout, stderr, hints
 * and the exit line, styled by result status.
 */
import { html, render } from '../../../core/dom.js';

/**
 * @param {HTMLElement} host
 * @param {{command: string, result: object, view: ReturnType<import('../domain/programs.js').describeResult>}} data
 */
export function renderOutput(host, { command, result, view }) {
  const stdout = String(result.stdout ?? '');
  const stderr = String(result.stderr ?? '').replace(/\s+$/, '');
  render(host, html`<div class="code-runner-out" data-kind="${view.kind}">
    <div class="code-runner-cmd">$ ${command}</div>
    ${stdout ? html`<pre class="code-runner-stdout">${stdout}</pre>` : ''}
    ${!stdout && !stderr && view.ok ? html`<p class="code-runner-quiet">(no output)</p>` : ''}
    ${stderr ? html`<div class="code-runner-stderr"><strong>${view.errorsLabel}</strong><pre>${stderr}</pre></div>` : ''}
    ${view.note ? html`<p class="code-runner-note">${view.title}: ${view.note}</p>` : ''}
    ${view.inputHint ? html`<p class="code-runner-hint">This program reads input, but the Input tab is empty. Type all of its input there (one value per line), then run again.</p>` : ''}
    ${view.exitLine ? html`<div class="code-runner-exit${view.ok ? '' : ' is-bad'}">${view.exitLine}</div>` : ''}
  </div>`);
}

/**
 * A request that never produced a result (network, rate limit, validation).
 * @param {HTMLElement} host
 * @param {{command: string, title: string, message: string, kind?: string}} data
 */
export function renderRequestFailure(host, { command, title, message, kind = 'error' }) {
  render(host, html`<div class="code-runner-out" data-kind="${kind}">
    <div class="code-runner-cmd">$ ${command}</div>
    <div class="code-runner-stderr"><strong>${title}</strong><pre>${message}</pre></div>
  </div>`);
}
