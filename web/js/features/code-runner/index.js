/**
 * Program runner inside the workspace: Python, C, C++, Java and JavaScript
 * files run on the server sandbox with stdin from the console's Input tab.
 */
import { EXTENSION_POINTS } from '../../contracts/extensions.js';
import { defineFeature } from '../../core/features.js';
import { createCodeRunner } from './runner.js';
import { Readiness } from './services/readiness.js';

export default defineFeature({
  name: 'code-runner',
  requires: ['execution'],
  styles: [new URL('./code-runner.css', import.meta.url).pathname],

  setup(ctx) {
    const registry = ctx.extensions.get(EXTENSION_POINTS.WORKSPACE_RUNNERS);
    if (!registry) {
      console.warn('[code-runner] the workspace feature is not available; nothing to contribute to');
      return;
    }
    const api = ctx.api.executions;
    registry.register(createCodeRunner({ api, readiness: new Readiness({ api }) }));
  },
});
