import assert from 'node:assert/strict';
import { test } from 'node:test';

import { OverviewPresenter, OverviewTrend, overviewModel } from '../presenters/overview.js';

test('error-rate tone: none at 0%, warn above 1%, bad above 5%', () => {
  const tone = (serverErrors) => overviewModel({ requests: { requests: 1000, serverErrors, windowSeconds: 900 } }, 900).tones.errors;
  assert.equal(tone(0), '');
  assert.equal(tone(15), 'warn');
  assert.equal(tone(60), 'bad');
  assert.equal(overviewModel({ requests: { requests: 0, serverErrors: 0 } }, 900).errorRate, 0, 'no requests is 0%');
});

test('busy and oldest-waiting tones', () => {
  const jobs = (running, oldestWaitingSeconds) => overviewModel({ jobs: { running, slots: 4, oldestWaitingSeconds } }, 900);
  assert.equal(jobs(2, 30).busy, 0.5);
  assert.equal(jobs(2, 30).tones.jobs, '');
  assert.equal(jobs(4, 30).tones.jobs, 'warn');
  assert.equal(jobs(2, 30).tones.oldest, '');
  assert.equal(jobs(2, 90).tones.oldest, 'warn');
});

test('rate-limit tone warns when limiting is off', () => {
  assert.equal(overviewModel({ rateLimits: { enabled: true } }, 900).tones.limits, '');
  assert.equal(overviewModel({ rateLimits: { enabled: false } }, 900).tones.limits, 'warn');
});

test('per-minute rate uses the server window, else the selected one', () => {
  assert.equal(overviewModel({ requests: { requests: 600, windowSeconds: 600 } }, 900).perMinute, 60);
  assert.equal(overviewModel({ requests: { requests: 600 } }, '300').perMinute, 120);
  assert.equal(overviewModel({}, 900).perMinute, null);
});

test('load() asks for the selected window and records job samples', async () => {
  const calls = [];
  const api = { overview: async (query, options) => { calls.push({ query, options }); return { jobs: { running: 3, queued: 7 } }; } };
  const trend = new OverviewTrend();
  const presenter = new OverviewPresenter({ api, trend });
  presenter.setWindow('3600');
  const signal = new AbortController().signal;
  const data = await presenter.load(signal);
  assert.deepEqual(calls[0].query, { window: 3600 });
  assert.equal(calls[0].options.signal, signal);
  assert.equal(data.jobs.running, 3);
  assert.deepEqual(trend.running.values, [3]);
  assert.deepEqual(trend.queued.values, [7]);
  await new OverviewPresenter({ api: { overview: async () => ({}) }, trend }).load();
  assert.deepEqual(trend.running.values, [3], 'missing job counts are skipped');
  assert.equal(new OverviewPresenter({ api, trend }).window, '3600', 'the trend (and window) is shared across visits');
});
