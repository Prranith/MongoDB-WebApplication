import assert from 'node:assert/strict';
import { test } from 'node:test';

import { EventBus } from '../events.js';
import { ApiError, HttpClient } from '../http.js';
import { JobPoller, defaultDescribeJob } from '../http/job-poller.js';
import { RetryPolicy } from '../http/retry-policy.js';

const json = (status, body, headers = {}) => new Response(body === null ? null : JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json', ...headers },
});
const ndjson = (lines) => new Response(lines.map((line) => JSON.stringify(line)).join('\n'), {
  status: 200, headers: { 'Content-Type': 'application/x-ndjson' },
});
const offline = () => Promise.reject(new TypeError('fetch failed'));
const fastRetry = () => new RetryPolicy({ networkDelayMs: 0, inProgressDelayMs: 0 });
const noSleep = async () => {};

/** A fetch double answering from a list of responders, recording each call. */
function scripted(...answers) {
  const calls = [];
  const impl = async (url, init = {}) => {
    calls.push({ url, init });
    const next = answers.length > 1 ? answers.shift() : answers[0];
    return typeof next === 'function' ? next(url, init) : next;
  };
  return { impl, calls };
}

function client(fetchImpl, extra = {}) {
  const events = new EventBus();
  const seen = [];
  events.on('http:unauthorized', (e) => seen.push(['401', e.code]));
  events.on('http:rate-limited', (e) => seen.push(['429', e.code]));
  const jobPoller = new JobPoller({ fetchImpl, sleep: noSleep, ...extra.poller });
  return { http: new HttpClient({ events, fetchImpl, retryPolicy: fastRetry(), jobPoller }), seen };
}

test('objects are sent as JSON; writes carry an Idempotency-Key', async () => {
  const { impl, calls } = scripted(() => json(200, { ok: true }));
  const { http } = client(impl);
  assert.deepEqual(await http.post('/api/v1/x', { a: 1 }, { query: { q: 'v', skip: '' } }), { ok: true });
  const { url, init } = calls[0];
  assert.equal(url, '/api/v1/x?q=v');
  assert.equal(init.headers.get('Content-Type'), 'application/json');
  assert.equal(init.body, '{"a":1}');
  assert.ok(init.headers.get('Idempotency-Key'));
});

test('FormData passes through without a JSON content type', async () => {
  const { impl, calls } = scripted(() => json(200, {}));
  const { http } = client(impl);
  const form = new FormData();
  form.set('f', 'v');
  await http.post('/api/v1/upload', form);
  assert.equal(calls[0].init.body, form);
  assert.equal(calls[0].init.headers.has('Content-Type'), false);
});

test('a network failure retries a write with the same Idempotency-Key', async () => {
  const { impl, calls } = scripted(offline, () => json(201, { id: 1 }));
  const { http } = client(impl);
  assert.deepEqual(await http.post('/api/v1/x', {}), { id: 1 });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.headers.get('Idempotency-Key'), calls[1].init.headers.get('Idempotency-Key'));
});

test('GETs retry twice then fail as NETWORK; a keyless non-GET is not retried', async () => {
  const { impl, calls } = scripted(offline);
  const { http } = client(impl);
  await assert.rejects(http.get('/api/v1/x'), (e) => e instanceof ApiError && e.isNetwork && e.code === 'NETWORK');
  assert.equal(calls.length, 3);
  const policy = new RetryPolicy();
  assert.equal(policy.canRetryNetwork({ method: 'OPTIONS', headers: new Headers() }), false);
  assert.deepEqual([0, 1, 2].map((n) => policy.networkDelay(n)), [600, 1200, null]);
  assert.deepEqual([0, 4, 5].map((n) => policy.inProgressDelay(n)), [800, 4000, null]);
});

test('409 IDEMPOTENCY_IN_PROGRESS is asked again; other 409s are errors', async () => {
  const busy = () => json(409, { error: { code: 'IDEMPOTENCY_IN_PROGRESS', message: 'busy' } });
  const { impl, calls } = scripted(busy, busy, () => json(200, { done: true }));
  const { http } = client(impl);
  assert.deepEqual(await http.put('/api/v1/x', {}), { done: true });
  assert.equal(calls.length, 3);
  const conflict = scripted(() => json(409, { error: { code: 'CONFLICT', message: 'no' } }));
  await assert.rejects(client(conflict.impl).http.put('/api/v1/x', {}), { code: 'CONFLICT', status: 409 });
});

test('NDJSON progress is reported and the result line is the answer', async () => {
  const { impl, calls } = scripted(() => ndjson([
    { type: 'progress', percent: 10, stage: 'compile' }, { type: 'result', status: 200, body: { out: 'hi' } },
  ]));
  const { http } = client(impl);
  const progress = [];
  const result = await http.post('/api/v1/run', {}, { stream: true, onProgress: (e) => progress.push(e.stage) });
  assert.deepEqual(result, { out: 'hi' });
  assert.deepEqual(progress, ['compile']);
  assert.equal(calls[0].init.headers.get('Accept'), 'application/x-ndjson');
});

test('a stream that ends without a result is STREAM_INTERRUPTED', async () => {
  const { impl } = scripted(() => ndjson([{ type: 'progress', percent: 5 }]));
  await assert.rejects(client(impl).http.post('/api/v1/run', {}, { stream: true }), { code: 'STREAM_INTERRUPTED', status: 502 });
});

test('a queued job is followed with the default progress labels', async () => {
  const { impl, calls } = scripted(
    () => json(202, { job: { id: 'j/1', state: 'queued', position: 2 } }),
    () => json(503, {}),
    () => json(202, { job: { id: 'j/1', state: 'running' } }),
    () => json(200, { answer: 42 }),
  );
  const { http } = client(impl);
  const labels = [];
  assert.deepEqual(await http.post('/api/v1/run', {}, { onProgress: (e) => labels.push(e.label) }), { answer: 42 });
  assert.equal(calls[1].url, '/api/v1/jobs/j%2F1');
  assert.deepEqual(labels, ['Queued: 2 ahead of yours', 'Queued: 2 ahead of yours', 'Running on the server']);
  assert.equal(defaultDescribeJob({ state: 'queued', position: 0 }).label, 'Queued: yours is next');
  assert.equal(defaultDescribeJob({ state: 'running' }).percent, 50);
});

test('a job that loses the server stops with a NETWORK error after the cap', async () => {
  const { impl, calls } = scripted(() => json(202, { job: { id: 'j1', state: 'queued' } }), offline);
  const { http } = client(impl, { poller: { maxTransientFailures: 3 } });
  await assert.rejects(http.post('/api/v1/run', {}), (e) => e.code === 'NETWORK' && e.status === 0);
  assert.equal(calls.length, 1 + 4);
});

test('a job that recovers after blips returns normally; maxWaitMs opts into a timeout', async () => {
  const recovering = scripted(() => json(202, { job: { id: 'j1' } }), offline, offline, () => json(200, { ok: 1 }));
  assert.deepEqual(await client(recovering.impl).http.post('/api/v1/run', {}), { ok: 1 });
  let clock = 0;
  const slow = scripted(() => json(202, { job: { id: 'j1' } }), () => json(202, { job: { id: 'j1' } }));
  const poller = { maxWaitMs: 1000, sleep: async () => { clock += 600; }, now: () => clock };
  await assert.rejects(client(slow.impl, { poller }).http.post('/api/v1/run', {}), { code: 'JOB_TIMEOUT', status: 0 });
});

test('error envelopes become ApiError with the correlation id; 401/429 are broadcast', async () => {
  const { impl } = scripted(
    () => json(404, { error: { code: 'NOT_FOUND', message: 'gone', details: { id: 1 } } }, { 'X-Correlation-ID': 'abc123' }),
    () => json(401, { error: { code: 'UNAUTHENTICATED', message: 'sign in' } }),
    () => json(429, { error: { code: 'RATE_LIMITED', message: 'slow' } }),
    () => new Response('<html>', { status: 500 }),
  );
  const { http, seen } = client(impl);
  await assert.rejects(http.get('/a'), { code: 'NOT_FOUND', message: 'gone', correlationId: 'abc123', status: 404 });
  await assert.rejects(http.get('/b'), { status: 401 });
  await assert.rejects(http.get('/c'), { status: 429 });
  await assert.rejects(http.get('/d'), { code: 'BAD_RESPONSE', status: 500 });
  assert.deepEqual(seen, [['401', 'UNAUTHENTICATED'], ['429', 'RATE_LIMITED']]);
});
