/**
 * The shared lifecycle of a record drawer (user, exam, meeting, job).
 *
 * loadRecord() is the Template Method step every opener repeats: show a
 * loading placeholder, fetch with the drawer's AbortSignal, and paint an
 * error panel on failure (silently when the drawer was replaced or closed).
 *
 * bindRecordActions() wires operator buttons to a Command registry: each
 * entry is (api, record) => {run, success, confirm, after: 'reopen'|'close'}.
 * Unknown keys are ignored, so a typo can never fall through to another
 * (possibly destructive) action.
 */
import { on } from '../../js/core/dom.js';
import { runAction } from './actions.js';
import { errorPanel, loading } from './ui.js';

/**
 * @template T
 * @param {{open: Function, render: Function}} drawer
 * @param {string} placeholderTitle shown while loading
 * @param {(signal: AbortSignal) => Promise<T>} load
 * @returns {Promise<{view: {signal: AbortSignal, body: HTMLElement, onClose: Function}, data: T}|null>}
 *          null when the load failed or was aborted
 */
export async function loadRecord(drawer, placeholderTitle, load) {
  const view = drawer.open(placeholderTitle, loading());
  try {
    return { view, data: await load(view.signal) };
  } catch (error) {
    if (error?.name !== 'AbortError') drawer.render(errorPanel(error));
    return null;
  }
}

/**
 * @typedef {(api: object, record: any) => {run: () => Promise<any>, success: string|((r: any) => string),
 *   confirm?: object|null, after: 'reopen'|'close'}} RecordActionFactory
 */

/**
 * Wire `[data-<attr>]` buttons in the drawer to the registry.
 * @param {{api: object, drawer: {close: () => void}, changed: () => void}} ctx
 * @param {{body: HTMLElement}} view
 * @param {string} attr e.g. "user-action" for data-user-action="revoke"
 * @param {Readonly<Record<string, RecordActionFactory>>} registry
 * @param {*} record passed to the factory
 * @param {() => any} reopen reloads the drawer after an 'reopen' action
 * @param {{run?: typeof runAction}} [deps] injectable runner (tests)
 * @returns {() => void} unbind
 */
export function bindRecordActions(ctx, view, attr, registry, record, reopen, { run = runAction } = {}) {
  return on(view.body, 'click', `[data-${attr}]`, (event, button) => {
    const key = button.getAttribute(`data-${attr}`);
    const make = Object.hasOwn(registry, key) ? registry[key] : null;
    if (!make) return undefined;
    const { after, ...spec } = make(ctx.api, record);
    return run({
      ...spec,
      button,
      after: () => {
        ctx.changed();
        return after === 'close' ? ctx.drawer.close() : reopen();
      },
    });
  });
}
