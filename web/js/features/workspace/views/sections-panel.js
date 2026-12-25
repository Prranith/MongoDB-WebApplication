/**
 * A side panel made of contributed sections (RunnerRegistry slots):
 * "databases" (Mongo/SQL explorers) and "guide" (guides + snippets).
 * Each section mounts once into its own collapsible block.
 */
import { html, on, raw, render } from '../../../core/dom.js';
import { mountContribution } from './contribution.js';
import { ICONS } from './icons.js';

const GUIDE_LINKS = [
  { group: 'Learn', items: [
    { href: '/about', label: 'About CodeLeaf', hint: 'Platform overview' },
    { href: '/faq', label: 'FAQ', hint: 'Common questions' },
  ] },
  { group: 'Playgrounds', items: [
    { href: '/guides/sql-playground', label: 'SQL Playground', hint: 'Relational queries' },
    { href: '/guides/mongodb-playground', label: 'MongoDB Playground', hint: 'Document queries' },
  ] },
  { group: 'Policies & support', items: [
    { href: '/privacy', label: 'Privacy', hint: 'Data handling' },
    { href: '/terms', label: 'Terms', hint: 'Use of CodeLeaf' },
    { href: '/contact', label: 'Contact', hint: 'Get support' },
  ] },
];

/** Built-in section listing the server-rendered guide pages (plain links). */
export const GUIDES_SECTION = Object.freeze({
  id: 'guides',
  title: 'Guides & information',
  order: 0,
  mount(host) {
    render(host, html`
      <nav class="ws-guides" aria-label="Guides and information">
        ${GUIDE_LINKS.map(({ group, items }) => html`
          <p class="ws-guides-group">${group}</p>
          ${items.map((item) => html`<a class="ws-guides-link" href="${item.href}"><strong>${item.label}</strong><small>${item.hint}</small></a>`)}`)}
      </nav>`);
  },
});

export class SectionsPanel {
  #host;
  #sections;
  #workbench;
  #mounted = new Map();
  #collapsed = new Set();
  #emptyText;
  #off;

  /**
   * @param {HTMLElement} host
   * @param {{sections: () => import('../domain/runner-registry.js').Section[], workbench: object, emptyText: string}} deps
   */
  constructor(host, { sections, workbench, emptyText }) {
    this.#host = host;
    this.#sections = sections;
    this.#workbench = workbench;
    this.#emptyText = emptyText;
    this.#off = on(host, 'click', '[data-toggle-section]', (_, button) => this.#toggle(button.dataset.toggleSection));
  }

  /** Mount new sections and drop removed ones; mounted sections keep their state. */
  render() {
    const sections = this.#sections();
    for (const [id, entry] of this.#mounted) {
      if (!sections.some((s) => s.id === id)) {
        this.#unmount(entry);
        this.#mounted.delete(id);
      }
    }
    if (!sections.length) {
      render(this.#host, html`<p class="ws-empty">${this.#emptyText}</p>`);
      return;
    }
    this.#host.querySelector(':scope > .ws-empty')?.remove();
    sections.forEach((section, index) => {
      let entry = this.#mounted.get(section.id);
      if (!entry) {
        entry = this.#mountSection(section);
        this.#mounted.set(section.id, entry);
      }
      if (this.#host.children[index] !== entry.element) this.#host.insertBefore(entry.element, this.#host.children[index] ?? null);
    });
  }

  destroy() {
    this.#off();
    this.#mounted.forEach((entry) => this.#unmount(entry));
    this.#mounted.clear();
  }

  #mountSection(section) {
    const element = document.createElement('section');
    element.className = 'ws-section';
    element.dataset.section = section.id;
    render(element, html`
      <button type="button" class="ws-section-head" data-toggle-section="${section.id}" aria-expanded="true">
        <span class="ws-chevron is-open" aria-hidden="true">${raw(ICONS.chevron)}</span>
        <span>${section.title}</span>
      </button>
      <div class="ws-section-body"></div>`);
    const unmount = mountContribution(element.querySelector('.ws-section-body'), (body) => section.mount(body, this.#workbench), {
      name: `section "${section.id}"`,
      fallback: (body) => render(body, html`<p class="ws-empty">This section could not load.</p>`),
    });
    return { element, unmount };
  }

  #unmount(entry) {
    entry.unmount();
    entry.element.remove();
  }

  #toggle(id) {
    const element = this.#mounted.get(id)?.element;
    if (!element) return;
    const collapsed = !this.#collapsed.has(id);
    if (collapsed) this.#collapsed.add(id); else this.#collapsed.delete(id);
    element.classList.toggle('is-collapsed', collapsed);
    element.querySelector('.ws-section-head').setAttribute('aria-expanded', String(!collapsed));
    element.querySelector('.ws-chevron').classList.toggle('is-open', !collapsed);
  }
}
