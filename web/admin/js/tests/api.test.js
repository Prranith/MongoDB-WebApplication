import assert from 'node:assert/strict';
import { test } from 'node:test';

import { HttpClient } from '../../../js/core/http.js';
import { AdminApi, canOperate } from '../api.js';
import { CursorList } from '../paging.js';
import { h, table } from '../ui.js';

/** A fetch double: answers from `routes` ("METHOD /path" -> [status, body]) and records calls. */
function fakeFetch(routes) {
  const calls = [];
  const impl = async (url, init) => {
    const key = `${init.method} ${url}`;
    calls.push({ key, headers: init.headers, body: init.body });
    const queue = routes[key];
    const [status, body] = Array.isArray(queue?.[0]) ? queue.shift() : (queue ?? [404, { error: { code: 'NOT_FOUND', message: key } }]);
    return new Response(status === 204 ? null : JSON.stringify(body), {
      status, headers: { 'Content-Type': 'application/json' },
    });
  };
  return { impl, calls };
}

const session = (csrf, role = 'super_admin') => ({ admin: { email: 'a@x.io', role }, csrfToken: csrf, expiresAt: '2030-01-01T00:00:00Z' });

test('sign-in stores the CSRF token and writes send it with an Idempotency-Key', async () => {
  const { impl, calls } = fakeFetch({
    'POST /api/v1/admin/auth/sessions': [201, session('tok-1')],
    'PUT /api/v1/admin/users/u%2F1/status': [200, { id: 'u/1', status: 'suspended' }],
  });
  const api = new AdminApi({ http: new HttpClient({ fetchImpl: impl }) });
  await api.signIn('a@x.io', 'pw');
  assert.equal(api.csrfToken, 'tok-1');
  const user = await api.setUserStatus('u/1', 'suspended');
  assert.equal(user.status, 'suspended');
  const write = calls.at(-1);
  assert.equal(write.headers.get('X-CSRF-Token'), 'tok-1');
  assert.ok(write.headers.get('Idempotency-Key'));
  assert.deepEqual(JSON.parse(write.body), { status: 'suspended' });
});

test('reads pass query parameters and skip empty ones', async () => {
  const { impl, calls } = fakeFetch({
    'GET /api/v1/admin/requests?limit=100&minStatus=500': [200, { items: [], nextCursor: null }],
  });
  const api = new AdminApi({ http: new HttpClient({ fetchImpl: impl }) });
  await api.requests({ limit: 100, cursor: null, subject: '', path: '', minStatus: 500 });
  assert.equal(calls[0].key, 'GET /api/v1/admin/requests?limit=100&minStatus=500');
});

test('a rejected CSRF token is refreshed once and the write retried with the same key', async () => {
  const { impl, calls } = fakeFetch({
    'POST /api/v1/admin/jobs/j1/retry': [
      [403, { error: { code: 'ADMIN_CSRF_FAILED', message: 'csrf' } }],
      [200, { id: 'j1', state: 'queued' }],
    ],
    'GET /api/v1/admin/auth/session': [200, session('tok-2')],
  });
  const api = new AdminApi({ http: new HttpClient({ fetchImpl: impl }) });
  const job = await api.retryJob('j1');
  assert.equal(job.state, 'queued');
  assert.equal(api.csrfToken, 'tok-2');
  const [first, , retry] = calls;
  assert.equal(retry.headers.get('X-CSRF-Token'), 'tok-2');
  assert.equal(retry.headers.get('Idempotency-Key'), first.headers.get('Idempotency-Key'));
});

test('401 calls onUnauthorized, except for wrong credentials', async () => {
  const { impl } = fakeFetch({
    'GET /api/v1/admin/overview?window=900': [401, { error: { code: 'ADMIN_AUTH_REQUIRED', message: 'sign in' } }],
    'POST /api/v1/admin/auth/sessions': [401, { error: { code: 'ADMIN_INVALID_CREDENTIALS', message: 'bad' } }],
  });
  const seen = [];
  const api = new AdminApi({ http: new HttpClient({ fetchImpl: impl }), onUnauthorized: (e) => seen.push(e.code) });
  await assert.rejects(api.overview({ window: 900 }), { status: 401 });
  await assert.rejects(api.signIn('a@x.io', 'nope'), { code: 'ADMIN_INVALID_CREDENTIALS' });
  assert.deepEqual(seen, ['ADMIN_AUTH_REQUIRED']);
});

test('204 responses resolve to null; sign-out forgets the token', async () => {
  const { impl } = fakeFetch({
    'POST /api/v1/admin/auth/sessions': [201, session('tok')],
    'DELETE /api/v1/admin/auth/sessions/current': [204, null],
  });
  const api = new AdminApi({ http: new HttpClient({ fetchImpl: impl }) });
  await api.signIn('a@x.io', 'pw');
  assert.equal(await api.signOut(), undefined);
  assert.equal(api.csrfToken, '');
});

test('canOperate follows the role', () => {
  assert.equal(canOperate(session('t', 'operations_admin')), true);
  assert.equal(canOperate(session('t', 'auditor')), false);
  assert.equal(canOperate(null), false);
});

test('CursorList: live reload leaves an extended list alone until reset', async () => {
  const pages = { null: { items: [1, 2], nextCursor: 'c2', total: 3 }, c2: { items: [3], nextCursor: null } };
  let loads = 0;
  const list = new CursorList(async (cursor) => { loads += 1; return pages[cursor]; });
  assert.equal(await list.load(), true);
  assert.deepEqual(list.items, [1, 2]);
  assert.equal(list.hasMore, true);
  assert.equal(list.total, 3);
  assert.equal(await list.more(), true);
  assert.deepEqual(list.items, [1, 2, 3]);
  assert.equal(list.extended, true);
  assert.equal(await list.load(), false); // live refresh: untouched
  assert.equal(loads, 2);
  assert.equal(await list.load({ reset: true }), true);
  assert.deepEqual(list.items, [1, 2]);
  assert.equal(await new CursorList(async () => ({ items: [] })).more(), false);
});

test('ui.table escapes data and keeps trusted markup', () => {
  const markup = table([
    { h: 'Name', f: (r) => r.name },
    { h: 'Bold', f: (r) => h`<b>${r.name}</b>` },
  ], [{ id: 'x"1', name: '<img src=x onerror=alert(1)>' }], { rowAttrs: (r) => ({ open: `user:${r.id}` }) });
  const text = String(markup);
  assert.ok(!text.includes('<img'));
  assert.ok(text.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(text.includes('<b>&lt;img'));
  assert.ok(text.includes('data-open="user:x&quot;1"'));
});
