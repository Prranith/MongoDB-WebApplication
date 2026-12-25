/**
 * View-side wiring for CursorList "Load older" buttons (Template Method for
 * the one paging interaction every list repeats): disable the button, append
 * the next page, then repaint, or re-enable the button when nothing came back.
 */
import { on } from '../../js/core/dom.js';
import { quietly } from './actions.js';

/**
 * @param {HTMLElement} host            delegated listener root
 * @param {{more: () => Promise<boolean>}} list  a CursorList
 * @param {() => void} paint            repaints the list after rows were appended
 * @param {string} [action]             the button's data-action value
 * @returns {() => void} unbind
 */
export function bindMoreButton(host, list, paint, action = 'more') {
  return on(host, 'click', `[data-action=${action}]`, async (event, button) => {
    button.disabled = true;
    if (await quietly(list.more())) paint();
    else if (button.isConnected) button.disabled = false;
  });
}
