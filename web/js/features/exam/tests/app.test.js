import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createExamApp } from '../app.js';
import { ServiceCatalog } from '../../../core/services.js';
import { Store } from '../../../core/store.js';

function fakeCtx(services) {
  const listeners = [];
  return {
    services,
    api: { exams: {}, notifications: {}, media: {}, proctoring: {}, roomIds: {} },
    session: new Store({ user: null, ready: true }),
    events: { on: (name, fn) => listeners.push([name, fn]), emit() {}, once() {} },
    router: { navigate() {} },
    listeners,
  };
}

describe('createExamApp', () => {
  it('answers has() from the ctx.services catalog, before app:ready', () => {
    const ctx = fakeCtx(new ServiceCatalog(['exam', 'media']));
    const app = createExamApp(ctx);
    assert.equal(app.has('media'), true);
    assert.equal(app.has('proctoring'), false);
    assert.equal(app.media.available ?? app.has('media'), true);
    assert.deepEqual(ctx.listeners, [], 'no app:ready capture is needed any more');
  });

  it('assumes optional services are available when no catalog is given', () => {
    const app = createExamApp(fakeCtx(undefined));
    assert.equal(app.has('notification'), true);
  });
});
