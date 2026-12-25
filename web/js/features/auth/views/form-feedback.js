/**
 * Small helpers for showing validation and status on auth/account forms.
 * Inputs are matched by name; an element `[data-error-for="<name>"]` holds
 * the field's message.
 */

/** Remove every field error and status from a form. */
export function clearProblems(form) {
  for (const input of form.querySelectorAll('[aria-invalid="true"]')) input.removeAttribute('aria-invalid');
  for (const slot of form.querySelectorAll('[data-error-for]')) slot.textContent = '';
}

/**
 * Mark fields and show the summary message.
 * @param {HTMLFormElement} form
 * @param {{message?: string, fields?: Record<string, string>}} problems
 * @param {HTMLElement} [status] where the summary goes
 */
export function showProblems(form, { message = '', fields = {} }, status) {
  clearProblems(form);
  let first = null;
  for (const [name, text] of Object.entries(fields)) {
    const input = form.querySelector(`[name="${CSS.escape(name)}"]`);
    if (input) {
      input.setAttribute('aria-invalid', 'true');
      first ??= input;
    }
    const slot = form.querySelector(`[data-error-for="${CSS.escape(name)}"]`);
    if (slot && text !== message) slot.textContent = text;
  }
  if (status) setStatus(status, message, 'error');
  first?.focus();
}

/**
 * @param {HTMLElement} el
 * @param {string} text
 * @param {'info'|'error'|'success'} [kind]
 */
export function setStatus(el, text, kind = 'info') {
  if (!el) return;
  el.textContent = text || '';
  el.dataset.kind = kind;
}

/**
 * Disable a form's controls while a request runs, relabelling its submit button.
 * @returns {() => void} restores the form
 */
export function setBusy(form, label) {
  const controls = [...form.querySelectorAll('button, input, select, textarea')].filter((c) => !c.disabled);
  const submit = form.querySelector('[type="submit"]');
  const original = submit?.textContent;
  controls.forEach((c) => { c.disabled = true; });
  if (submit && label) {
    submit.textContent = label;
    submit.setAttribute('aria-busy', 'true');
  }
  return () => {
    controls.forEach((c) => { c.disabled = false; });
    if (submit) {
      submit.textContent = original;
      submit.removeAttribute('aria-busy');
    }
  };
}

/**
 * The form half of a presenter's view port (Adapter) for a form and its status line.
 * @param {() => HTMLFormElement|null} getForm
 * @param {() => HTMLElement|null} getStatus
 */
export function formPort(getForm, getStatus) {
  return {
    showProblems: (problems) => showProblems(getForm(), problems, getStatus()),
    clearProblems: () => clearProblems(getForm()),
    busy: (label) => setBusy(getForm(), label),
    status: (text, kind) => setStatus(getStatus(), text, kind),
  };
}
