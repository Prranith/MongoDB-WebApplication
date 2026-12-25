/**
 * Analytics feature: counts the visit and keeps the visitor "active".
 *
 * It renders nothing itself; it publishes "analytics:summary" so whichever
 * feature shows counters (the home page) can display them. Remove this
 * feature and the home page simply shows no counters.
 */
import { defineFeature } from '../../core/features.js';
import { LocalStore } from '../../core/storage.js';
import { APP_EVENTS } from '../../contracts/events.js';

const HEARTBEAT_MS = 30_000;

function clientId(storage) {
  let id = storage.get('clientId');
  if (!id) {
    id = `c_${(globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2)).replace(/-/g, '')}`.slice(0, 40);
    storage.set('clientId', id);
  }
  return id;
}

export default defineFeature({
  name: 'analytics',
  requires: ['analytics'],

  setup(ctx) {
    const id = clientId(new LocalStore('analytics'));
    const publish = (summary) => ctx.events.emit(APP_EVENTS.ANALYTICS_SUMMARY, summary);

    ctx.events.once(APP_EVENTS.APP_READY, () => {
      ctx.api.analytics.recordLaunch(id).then(publish).catch(() => {});
    });

    setInterval(() => {
      if (document.visibilityState === 'visible') ctx.api.analytics.heartbeat(id).catch(() => {});
    }, HEARTBEAT_MS);

    ctx.events.on('analytics:refresh', () => ctx.api.analytics.summary().then(publish).catch(() => {}));
  },
});
