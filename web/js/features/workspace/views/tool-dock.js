/**
 * Right-docked tool panels (RunnerRegistry tools, e.g. the AI assistant).
 * A tool mounts the first time it opens and keeps its state while hidden.
 */
import { mountContribution } from './contribution.js';

export class ToolDock {
  #host;
  #resizer;
  #workbench;
  #mounted = new Map();
  #openId = null;

  /** @param {HTMLElement} host @param {HTMLElement} resizer @param {{workbench: object}} deps */
  constructor(host, resizer, { workbench }) {
    this.#host = host;
    this.#resizer = resizer;
    this.#workbench = workbench;
  }

  get openId() { return this.#openId; }

  /** Show one tool (or none with null). Unknown ids close the dock. */
  show(tool) {
    this.#openId = tool?.id ?? null;
    for (const [id, entry] of this.#mounted) entry.element.hidden = id !== this.#openId;
    if (tool && !this.#mounted.has(tool.id)) this.#mount(tool);
    this.#host.hidden = !tool;
    this.#resizer.hidden = !tool;
  }

  setWidth(width) {
    this.#host.style.width = `${width}px`;
  }

  /** Drop tools that were unregistered. */
  prune(tools) {
    for (const [id, entry] of this.#mounted) {
      if (tools.some((tool) => tool.id === id)) continue;
      this.#unmount(entry);
      this.#mounted.delete(id);
      if (this.#openId === id) this.show(null);
    }
  }

  destroy() {
    this.#mounted.forEach((entry) => this.#unmount(entry));
    this.#mounted.clear();
  }

  #mount(tool) {
    const element = document.createElement('div');
    element.className = 'ws-tool-pane';
    element.dataset.tool = tool.id;
    this.#host.appendChild(element);
    const unmount = mountContribution(element, (host) => tool.mount(host, this.#workbench), {
      name: `tool "${tool.id}"`,
      fallback: (host) => { host.textContent = 'This tool could not start.'; },
    });
    this.#mounted.set(tool.id, { element, unmount });
  }

  #unmount(entry) {
    entry.unmount();
    entry.element.remove();
  }
}
