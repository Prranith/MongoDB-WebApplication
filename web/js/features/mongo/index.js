/**
 * MongoDB playground inside the workspace: the .mongodb runner, the
 * collections explorer (Databases panel), snippets (Guide panel) and
 * Mongo-aware completion.
 */
import { EXTENSION_POINTS } from '../../contracts/extensions.js';
import { defineFeature } from '../../core/features.js';
import { createMongoRunner } from './runner.js';
import { MongoCatalog } from './services/catalog.js';
import { SnippetLibrary } from './services/snippets.js';
import { createExplorerSection } from './views/explorer-section.js';
import { createSnippetsSection } from './views/snippets-section.js';

export default defineFeature({
  name: 'mongo',
  requires: ['mongo_playground'],
  styles: [new URL('./mongo.css', import.meta.url).pathname],

  setup(ctx) {
    const registry = ctx.extensions.get(EXTENSION_POINTS.WORKSPACE_RUNNERS);
    if (!registry) {
      console.warn('[mongo] the workspace feature is not available; nothing to contribute to');
      return;
    }
    const api = ctx.api.mongo;
    const catalog = new MongoCatalog({ api });
    const snippets = new SnippetLibrary({ api });
    registry.register(createMongoRunner({ api, catalog, snippets }));
    registry.addSection('databases', createExplorerSection({ catalog }));
    registry.addSection('guide', createSnippetsSection({ snippets }));
  },
});
