/** Pointer-driven resize handles for the sidebar, tool dock and console. */

/**
 * @param {HTMLElement} handle
 * @param {{axis: 'x'|'y', start: () => number, apply: (size: number) => void, end?: (size: number) => void,
 *          min: number, max: () => number, invert?: boolean}} options
 *   invert: dragging left/up grows the target (tool dock, console)
 * @returns {() => void} detach
 */
export function attachResize(handle, { axis, start, apply, end, min, max, invert = false }) {
  const down = (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const origin = axis === 'x' ? event.clientX : event.clientY;
    const initial = start();
    let size = initial;
    handle.classList.add('is-dragging');
    handle.setPointerCapture?.(event.pointerId);
    document.body.classList.add('ws-resizing');
    const move = (moveEvent) => {
      const delta = (axis === 'x' ? moveEvent.clientX : moveEvent.clientY) - origin;
      size = Math.round(Math.min(max(), Math.max(min, initial + (invert ? -delta : delta))));
      apply(size);
    };
    const up = () => {
      handle.classList.remove('is-dragging');
      document.body.classList.remove('ws-resizing');
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      end?.(size);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  };
  handle.addEventListener('pointerdown', down);
  return () => handle.removeEventListener('pointerdown', down);
}
