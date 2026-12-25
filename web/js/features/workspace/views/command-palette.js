/**
 * Command palette (Ctrl+K): run any command or jump to a file by name.
 * View of domain/palette.js PaletteModel (ranking and selection live there).
 */
import { html, render } from '../../../core/dom.js';
import { PaletteModel } from '../domain/palette.js';

export { matchScore } from '../domain/palette.js';

const KEY_MOVES = { ArrowDown: 1, ArrowUp: -1 };

const overlayMarkup = () => html`
    <div class="ws-palette" role="dialog" aria-modal="true" aria-label="Command palette">
      <input class="ws-palette-input" placeholder="Type a command or a file name…" aria-label="Command or file" autocomplete="off" spellcheck="false"/>
      <div class="ws-palette-list" role="listbox"></div>
    </div>`;

const itemsMarkup = ({ items, selected }) => (items.length ? html`${items.map((item, index) => html`
      <button type="button" class="ws-palette-item${index === selected ? ' is-selected' : ''}" role="option"
              aria-selected="${String(index === selected)}" data-index="${index}">
        <span class="ws-palette-kind">${item.kind === 'file' ? 'File' : '›'}</span>
        <span class="ws-palette-label">${item.label}</span>
        <kbd>${item.hint ?? ''}</kbd>
      </button>`)}` : html`<p class="ws-palette-empty">No matching commands or files.</p>`);

/**
 * @param {{commands: import('../app/commands.js').Command[], files: Array<{path: string}>, onFile: (path: string) => void}} options
 * @returns {() => void} close
 */
export function openCommandPalette(options) {
  const model = new PaletteModel(options);
  const overlay = document.createElement('div');
  overlay.className = 'ws-palette-backdrop';
  overlay.dataset.wsKeys = 'local';
  render(overlay, overlayMarkup());
  document.body.appendChild(overlay);
  const input = overlay.querySelector('input');
  const list = overlay.querySelector('.ws-palette-list');
  const previousFocus = document.activeElement;

  const paint = () => {
    render(list, itemsMarkup(model));
    list.querySelector('.is-selected')?.scrollIntoView({ block: 'nearest' });
  };
  const draw = () => { model.filter(input.value); paint(); };
  const close = () => {
    overlay.remove();
    previousFocus?.focus?.();
  };
  const choose = (index) => {
    const item = model.at(index);
    if (!item) return;
    close();
    item.run();
  };

  input.addEventListener('input', () => { model.search(input.value); paint(); });
  overlay.addEventListener('keydown', (event) => onKey(event, { model, draw, close, choose }));
  overlay.addEventListener('click', (event) => {
    const button = event.target.closest('[data-index]');
    if (button) choose(Number(button.dataset.index));
    else if (event.target === overlay) close();
  });
  draw();
  input.focus();
  return close;
}

function onKey(event, { model, draw, close, choose }) {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    close();
  } else if (Object.hasOwn(KEY_MOVES, event.key)) {
    event.preventDefault();
    model.move(KEY_MOVES[event.key]);
    draw();
  } else if (event.key === 'Enter') {
    event.preventDefault();
    choose(model.selected);
  }
}
