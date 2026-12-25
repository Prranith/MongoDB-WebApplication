/**
 * CodeLeaf AI in the workspace: a docked tool that reviews the active file
 * (summary, suggestion, line notes, corrected code). Needs sign-in.
 */
import { EXTENSION_POINTS } from '../../contracts/extensions.js';
import { defineFeature } from '../../core/features.js';
import { mountAssistantPanel } from './views/panel.js';
import { APP_EVENTS } from '../../contracts/events.js';

export default defineFeature({
  name: 'assistant',
  requires: ['assistant'],
  styles: [new URL('./assistant.css', import.meta.url).pathname],

  setup(ctx) {
    const registry = ctx.extensions.get(EXTENSION_POINTS.WORKSPACE_RUNNERS);
    if (!registry) {
      console.warn('[assistant] the workspace feature is not available; nothing to contribute to');
      return;
    }
    registry.addTool({
      id: 'assistant',
      label: 'CodeLeaf AI',
      icon: '/assets/branding/codeleaf-emblem.png',
      order: 10,
      launcher: true, // floating, draggable button in the IDE (as in the old app) besides the toolbar toggle
      mount: (host, workbench) => mountAssistantPanel(host, workbench, {
        api: ctx.api.assistant,
        signedIn: () => Boolean(ctx.session.get('user')),
        requireSignIn: (then) => ctx.events.emit(APP_EVENTS.AUTH_REQUIRED, { reason: 'Sign in to use the AI assistant.', then }),
      }),
    });
  },
});
