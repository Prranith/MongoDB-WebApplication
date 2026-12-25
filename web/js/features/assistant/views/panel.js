/**
 * The CodeLeaf AI panel (a workspace tool), the Passive View of
 * AssistantPresenter: it draws the shell once, implements `AssistantView`
 * (what to show) and forwards clicks and keys to the presenter. Buttons map
 * to commands in app/commands.js; the answer markup is views/answer.js.
 */
import { html, on, render } from '../../../core/dom.js';
import { confirmDialog } from '../../../ui/dialog.js';
import { toast, toastError } from '../../../ui/toast.js';
import { runPanelCommand } from '../app/commands.js';
import { AssistantPresenter } from '../app/presenter.js';
import { PRESETS } from '../domain/review.js';
import { markdownRenderer, sanitize } from '../services/markdown.js';
import { busyMarkup, emptyMarkup, errorMarkup, reviewMarkup } from './answer.js';

const EMBLEM = '/assets/branding/codeleaf-emblem.png';

const shellMarkup = () => html`<section class="assistant" aria-label="CodeLeaf AI assistant">
    <header class="assistant-head">
      <img class="assistant-emblem" src="${EMBLEM}" alt=""/>
      <div class="assistant-brand"><strong>CodeLeaf AI</strong><small>Editor assistant</small></div>
      <button type="button" class="assistant-icon" data-ai="new" title="New request" aria-label="New request">＋</button>
      <button type="button" class="assistant-icon" data-ai="close" title="Close" aria-label="Close assistant">×</button>
    </header>
    <div class="assistant-context"><span class="assistant-dot" aria-hidden="true"></span><span class="assistant-file"></span></div>
    <div class="assistant-body" aria-live="polite"></div>
    <footer class="assistant-composer">
      <div class="assistant-presets" role="group" aria-label="Quick requests">
        ${PRESETS.map((p) => html`<button type="button" class="assistant-chip" data-preset="${p.id}">${p.label}</button>`)}
      </div>
      <div class="assistant-input">
        <textarea class="assistant-textarea" rows="3" maxlength="2000" placeholder="Ask CodeLeaf AI about the active file…" aria-label="Request"></textarea>
        <div class="assistant-input-tools">
          <button type="button" class="assistant-toggle" data-ai="autofix" aria-pressed="false" title="Also prepare corrected code">Suggest fix</button>
          <span class="assistant-spacer"></span>
          <button type="button" class="btn btn-primary btn-sm assistant-send" data-ai="send" data-rate-limited>Ask</button>
        </div>
      </div>
    </footer>
  </section>`;

/**
 * Implements AssistantView over the rendered shell.
 * @param {HTMLElement} host
 * @returns {import('../app/presenter.js').AssistantView}
 */
function createPanelView(host) {
  const body = host.querySelector('.assistant-body');
  const textarea = host.querySelector('.assistant-textarea');
  const sendButton = host.querySelector('.assistant-send');
  const autoFixButton = host.querySelector('[data-ai="autofix"]');
  return {
    textarea,
    instruction: () => textarea.value,
    setInstruction: (text) => { textarea.value = text; },
    focusComposer: () => textarea.focus(),
    setBusy: (busy) => {
      sendButton.disabled = busy;
      sendButton.textContent = busy ? 'Thinking…' : 'Ask';
    },
    setAutoFix: (enabled) => {
      autoFixButton.setAttribute('aria-pressed', String(enabled));
      autoFixButton.classList.toggle('is-active', enabled);
    },
    showContext: (label) => { host.querySelector('.assistant-file').textContent = label; },
    showEmpty: () => render(body, emptyMarkup()),
    showBusy: (instruction) => render(body, busyMarkup(instruction)),
    showError: (instruction, message) => render(body, errorMarkup(instruction, message)),
    showReview: async (review) => {
      const md = await markdownRenderer();
      render(body, reviewMarkup(review, (text) => sanitize(md(text))));
    },
  };
}

/**
 * @param {HTMLElement} host
 * @param {object} workbench WorkbenchApi
 * @param {{api: import('../../../api/assistant.js').AssistantApi, signedIn: () => boolean,
 *          requireSignIn: (then: () => void) => void}} deps
 * @returns {() => void} cleanup
 */
export function mountAssistantPanel(host, workbench, { api, signedIn, requireSignIn }) {
  render(host, shellMarkup());
  const view = createPanelView(host);
  const presenter = new AssistantPresenter({ api, workbench, auth: { signedIn, requireSignIn }, feedback: { toast, confirm: confirmDialog } });

  const offs = [
    on(host, 'click', '[data-preset]', (_e, button) => presenter.usePreset(button.dataset.preset)),
    on(host, 'click', '[data-line]', (_e, button) => presenter.revealLine(button.dataset.line)),
    on(host, 'click', '[data-ai]', (_e, button) => {
      runPanelCommand(button.dataset.ai, presenter).catch((error) => toastError(error));
    }),
    workbench.on('active', () => presenter.activeChanged()),
  ];
  const onKey = (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      event.stopPropagation();
      presenter.ask();
    }
  };
  view.textarea.addEventListener('keydown', onKey);

  presenter.attach(view);
  return () => {
    presenter.dispose();
    view.textarea.removeEventListener('keydown', onKey);
    offs.forEach((off) => off());
  };
}
