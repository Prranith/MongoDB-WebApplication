/**
 * Workspace feature: the browser IDE (files, tabs, editor, console, panels).
 *
 * It knows nothing about MongoDB, SQL or compilers. Other features plug in
 * through two extension points (contracts in core/context.js, README.md):
 *   "workspace.runners"  RunnerRegistry   runners, side-panel sections, tools
 *   "workspace.session"  WorkspaceSession active file snapshot (meetings share it)
 *
 * setup() is the Composition Root; the factories live in composition.js.
 */
import { defineFeature } from '../../core/features.js';
import {
  PageSlot, bindAccounts, bindSession, bindTour, createPageRoutes, createWorkspaceCore, provideExtensions, registerRoutes,
} from './composition.js';

export default defineFeature({
  name: 'workspace',
  requires: [],
  styles: [
    new URL('./workspace.css', import.meta.url).pathname,
    new URL('./workspace-panels.css', import.meta.url).pathname,
    new URL('./workspace-preview.css', import.meta.url).pathname,
  ],

  setup(ctx) {
    const slot = new PageSlot();
    const core = createWorkspaceCore(ctx, slot);
    bindAccounts(ctx, core, slot);
    bindSession(core, slot);
    const takePendingTour = bindTour(ctx, core, slot);
    provideExtensions(ctx, core);
    registerRoutes(ctx, createPageRoutes(ctx, core, slot, takePendingTour));
  },
});
