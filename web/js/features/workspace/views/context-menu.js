/** A small right-click menu, closed by Escape, scrolling or any outside click. */
import { html, raw, render } from '../../../core/dom.js';

let closeCurrent = null;

/**
 * @param {{x: number, y: number}} at          viewport coordinates
 * @param {Array<{label: string, run: () => void, danger?: boolean, separatorBefore?: boolean}>} items
 * @returns {() => void} close
 */
export function openContextMenu({ x, y }, items) {
  closeCurrent?.();
  const menu = document.createElement('div');
  menu.className = 'ws-ctx-menu';
  menu.setAttribute('role', 'menu');
  render(menu, html`${items.map((item, index) => html`
    ${item.separatorBefore ? raw('<div class="ws-menu-sep" role="separator"></div>') : ''}
    <button type="button" class="ws-menu-item${item.danger ? ' is-danger' : ''}" role="menuitem" data-index="${index}">
      <span>${item.label}</span>
    </button>`)}`);
  document.body.appendChild(menu);
  const { innerWidth, innerHeight } = window;
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, innerWidth - rect.width - 4)}px`;
  menu.style.top = `${Math.min(y, innerHeight - rect.height - 4)}px`;

  const close = () => {
    menu.remove();
    document.removeEventListener('mousedown', outside, true);
    document.removeEventListener('keydown', escape, true);
    window.removeEventListener('blur', close);
    window.removeEventListener('resize', close);
    if (closeCurrent === close) closeCurrent = null;
  };
  const outside = (event) => { if (!menu.contains(event.target)) close(); };
  const escape = (event) => { if (event.key === 'Escape') { event.stopPropagation(); close(); } };
  menu.addEventListener('click', (event) => {
    const button = event.target.closest('[data-index]');
    if (!button) return;
    close();
    items[Number(button.dataset.index)].run();
  });
  document.addEventListener('mousedown', outside, true);
  document.addEventListener('keydown', escape, true);
  window.addEventListener('blur', close);
  window.addEventListener('resize', close);
  menu.querySelector('button')?.focus();
  closeCurrent = close;
  return close;
}

/** Close any open context menu (used on unmount). */
export const closeContextMenu = () => closeCurrent?.();
