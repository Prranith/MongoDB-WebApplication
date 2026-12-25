/** Accessible modal dialogs returning promises: confirm, prompt, alert. */
import { escapeHtml } from '../core/dom.js';

function open({ title, body, actions, input }) {
  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'dialog-backdrop';
    backdrop.innerHTML = `
      <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title">
        <h2 id="dialog-title" class="dialog-title">${escapeHtml(title)}</h2>
        ${body ? `<div class="dialog-body">${escapeHtml(body)}</div>` : ''}
        ${input ? `<input class="dialog-input" type="${input.type || 'text'}" value="${escapeHtml(input.value || '')}"
                 placeholder="${escapeHtml(input.placeholder || '')}" aria-label="${escapeHtml(title)}"/>` : ''}
        <div class="dialog-actions">
          ${actions.map((a, i) => `<button class="btn ${a.primary ? 'btn-primary' : 'btn-secondary'}${a.danger ? ' btn-danger' : ''}"
             data-index="${i}">${escapeHtml(a.label)}</button>`).join('')}
        </div>
      </div>`;
    const previouslyFocused = document.activeElement;
    const field = backdrop.querySelector('.dialog-input');
    const close = (value) => {
      backdrop.remove();
      document.removeEventListener('keydown', onKey);
      previouslyFocused?.focus?.();
      resolve(value);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') close(actions.find((a) => a.cancel)?.value ?? null);
      if (event.key === 'Enter' && field && document.activeElement === field) close(field.value);
    };
    backdrop.addEventListener('click', (event) => {
      const button = event.target.closest('[data-index]');
      if (button) {
        const action = actions[Number(button.dataset.index)];
        close(action.value === 'input' ? field?.value ?? '' : action.value);
      } else if (event.target === backdrop) {
        close(actions.find((a) => a.cancel)?.value ?? null);
      }
    });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(backdrop);
    (field ?? backdrop.querySelector('.btn-primary') ?? backdrop.querySelector('button'))?.focus();
  });
}

export const confirmDialog = (title, body = '', { confirmLabel = 'Confirm', danger = false } = {}) =>
  open({ title, body, actions: [
    { label: 'Cancel', value: false, cancel: true },
    { label: confirmLabel, value: true, primary: true, danger },
  ] });

export const promptDialog = (title, { value = '', placeholder = '', confirmLabel = 'OK' } = {}) =>
  open({ title, input: { value, placeholder }, actions: [
    { label: 'Cancel', value: null, cancel: true },
    { label: confirmLabel, value: 'input', primary: true },
  ] });

export const alertDialog = (title, body = '') =>
  open({ title, body, actions: [{ label: 'OK', value: true, primary: true, cancel: true }] });
