import assert from 'node:assert/strict';
import { test } from 'node:test';

import { LeaderboardBrowser } from '../presenters/leaderboard-browser.js';

const rows = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ studentId: `s${from + i}`, rank: from + i + 1 }));

function memorySource(total, seen = []) {
  return {
    async load(query) {
      seen.push(query);
      return { items: rows(Math.min(query.limit, total - query.offset), query.offset), total, offset: query.offset, maxScore: 10 };
    },
  };
}

test('pages forward and back and reports the visible range', async () => {
  const browser = new LeaderboardBrowser({ source: memorySource(25), pageSize: 10 });
  await browser.refresh();
  assert.deepEqual(browser.range(), { first: 1, last: 10, total: 25, atStart: true, atEnd: false });
  await browser.last();
  assert.deepEqual(browser.range(), { first: 21, last: 25, total: 25, atStart: false, atEnd: true });
  await browser.previous();
  assert.equal(browser.state.get('offset'), 10);
  await browser.first();
  assert.equal(browser.rows()[0].studentId, 's0');
});

test('search and sort restart from the first page with the new query', async () => {
  const seen = [];
  const browser = new LeaderboardBrowser({ source: memorySource(25, seen), pageSize: 10 });
  await browser.next();
  await browser.search('  bea ');
  await browser.sortBy('roll');
  assert.deepEqual(seen.slice(1).map(({ sort, q, offset }) => ({ sort, q, offset })),
    [{ sort: 'score', q: 'bea', offset: 0 }, { sort: 'roll', q: 'bea', offset: 0 }]);
  assert.deepEqual(browser.query(), { sort: 'roll', q: 'bea' });
});

test('a newer load cancels the one in flight', async () => {
  let release;
  const source = {
    load({ offset, signal }) {
      if (offset === 0) {
        return new Promise((resolve, reject) => {
          release = () => resolve({ items: rows(1), total: 1, offset: 0 });
          signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
        });
      }
      return Promise.resolve({ items: rows(1, offset), total: 50, offset });
    },
  };
  const browser = new LeaderboardBrowser({ source, pageSize: 10 });
  const slow = browser.refresh();
  await browser.go(10);
  release();
  await slow;
  assert.equal(browser.rows()[0].studentId, 's10');
  assert.equal(browser.state.get('error'), '');
});

test('load failures become an error message', async () => {
  const browser = new LeaderboardBrowser({ source: { load: async () => { throw new Error('offline'); } } });
  await browser.refresh();
  assert.equal(browser.state.get('error'), 'offline');
});
