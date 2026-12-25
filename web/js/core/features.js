/**
 * Feature plugins.
 *
 * A feature is a module exporting a definition:
 *
 *   export default defineFeature({
 *     name: 'exam',
 *     requires: ['exam'],                 // backend services it needs
 *     styles: ['/css/features/exam.css'], // loaded only when enabled
 *     setup(ctx) { ctx.router.add('/exams/:id', ...); }
 *   });
 *
 * The registry enables a feature only when every backend service it
 * requires is running (from GET /api/v1/health), mirroring the backend's
 * pluggable services: switch a service off and its UI disappears with it.
 *
 * Pattern: Plug-in Registry (Microkernel). The stylesheet loader is injected
 * (Dependency Inversion) so boot() runs in node tests without a DOM.
 */
import { loadStylesheet } from './assets.js';

/** Kept for existing imports; the loaders live in ./assets.js. */
export { loadStylesheet, loadScript } from './assets.js';

export function defineFeature(definition) {
  if (!definition?.name || typeof definition.setup !== 'function') {
    throw new Error('A feature needs a name and a setup(ctx) function');
  }
  return { requires: [], styles: [], ...definition };
}

export class FeatureRegistry {
  #features = [];
  #enabled = [];
  #loadStyles;

  /** @param {{loadStyles?: (href: string) => void}} [options] */
  constructor({ loadStyles = loadStylesheet } = {}) {
    this.#loadStyles = loadStyles;
  }

  register(...features) {
    this.#features.push(...features);
    return this;
  }

  get enabled() {
    return this.#enabled.map((feature) => feature.name);
  }

  isEnabled(name) {
    return this.enabled.includes(name);
  }

  /** Set up every feature whose backend services are available. */
  async boot(ctx, availableServices) {
    const available = new Set(availableServices);
    for (const feature of this.#features) {
      const missing = feature.requires.filter((service) => !available.has(service));
      if (missing.length) {
        console.info(`[features] ${feature.name} disabled (missing services: ${missing.join(', ')})`);
        continue;
      }
      feature.styles.forEach((href) => this.#loadStyles(href));
      try {
        await feature.setup(ctx);
        this.#enabled.push(feature);
      } catch (error) {
        console.error(`[features] ${feature.name} failed to start`, error);
      }
    }
    return this.enabled;
  }
}
