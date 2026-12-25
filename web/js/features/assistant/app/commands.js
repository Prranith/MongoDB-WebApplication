/**
 * Panel commands (Command + Registry): what each `data-ai` button does. The
 * panel looks the id up here instead of branching, so a new button is one
 * entry. Quick requests (Review / Explain / Optimize) are data in
 * domain/review.js PRESETS and go through `AssistantPresenter.usePreset`.
 */

/** @type {Readonly<Record<string, (presenter: import('./presenter.js').AssistantPresenter) => unknown>>} */
export const PANEL_COMMANDS = Object.freeze({
  send: (presenter) => presenter.ask(),
  apply: (presenter) => presenter.apply(),
  undo: (presenter) => presenter.undo(),
  close: (presenter) => presenter.close(),
  new: (presenter) => presenter.reset(),
  autofix: (presenter) => presenter.toggleAutoFix(),
});

/**
 * Run the command `id` against the presenter; unknown ids do nothing.
 * @returns {Promise<unknown>}
 */
export function runPanelCommand(id, presenter) {
  const command = Object.hasOwn(PANEL_COMMANDS, id) ? PANEL_COMMANDS[id] : null;
  try {
    return Promise.resolve(command?.(presenter)); // run now (inside the click), settle later
  } catch (error) {
    return Promise.reject(error);
  }
}
