import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { DESTINATIONS, availableDestinations, formatCount, homeCounters } from '../model/home-content.js';
import { NavRegistry, activeNavId } from '../model/nav-registry.js';

describe('NavRegistry', () => {
  it('sorts by order then label and notifies listeners', () => {
    const nav = new NavRegistry();
    const seen = [];
    nav.subscribe((items) => seen.push(items.map((i) => i.id)));
    nav.add({ id: 'meetings', label: 'Meetings', href: '/meetings', order: 30 });
    nav.add({ id: 'workspace', label: 'Workspace', href: '/workspace', order: 10 });
    nav.add({ id: 'zeta', label: 'Zeta', href: '/zeta' });
    assert.deepEqual(nav.items.map((i) => i.id), ['workspace', 'meetings', 'zeta']);
    assert.equal(seen.length, 3);
  });

  it('replaces an entry with the same id', () => {
    const nav = new NavRegistry();
    nav.add({ id: 'exams', label: 'Exams', href: '/exams', order: 20 });
    nav.add({ id: 'exams', label: 'Exam portal', href: '/exams', order: 20 });
    assert.equal(nav.items.length, 1);
    assert.equal(nav.items[0].label, 'Exam portal');
  });

  it('rejects incomplete items and stops notifying after unsubscribe', () => {
    const nav = new NavRegistry();
    assert.throws(() => nav.add({ id: 'x', label: 'X' }));
    let calls = 0;
    const off = nav.subscribe(() => { calls += 1; });
    off();
    nav.add({ id: 'a', label: 'A', href: '/a' });
    assert.equal(calls, 0);
  });
});

describe('activeNavId', () => {
  const items = [
    { id: 'workspace', href: '/workspace' },
    { id: 'exams', href: '/exams' },
    { id: 'new-exam', href: '/exams/new' },
  ];

  it('matches the exact path and nested paths', () => {
    assert.equal(activeNavId(items, '/workspace'), 'workspace');
    assert.equal(activeNavId(items, '/workspace/databases/'), 'workspace');
    assert.equal(activeNavId(items, '/exams/12345678901'), 'exams');
  });

  it('prefers the longest matching href', () => {
    assert.equal(activeNavId(items, '/exams/new'), 'new-exam');
  });

  it('does not match a mere string prefix or unrelated paths', () => {
    assert.equal(activeNavId(items, '/examsx'), null);
    assert.equal(activeNavId(items, '/'), null);
    assert.equal(activeNavId([{ id: 'home', href: '/' }], '/'), 'home');
    assert.equal(activeNavId([{ id: 'home', href: '/' }], '/exams'), null);
  });
});

describe('home content', () => {
  it('formats counters compactly', () => {
    assert.equal(formatCount(0), '0');
    assert.equal(formatCount(999), '999');
    assert.equal(formatCount(1000), '1K');
    assert.equal(formatCount(1250), '1.3K');
    assert.equal(formatCount(152_000), '152K');
    assert.equal(formatCount(2_400_000), '2.4M');
    assert.equal(formatCount(undefined), '—');
    assert.equal(formatCount('abc'), '—');
    assert.equal(formatCount(-3), '—');
  });

  it('builds counters only when a summary exists', () => {
    assert.deepEqual(homeCounters(null), []);
    const counters = homeCounters({ activeUsers: 3, uniqueVisitors: 1200, launches: 5000 });
    assert.deepEqual(counters.map((c) => c.value), ['3', '1.2K', '5K']);
    assert.equal(counters[0].live, true);
  });

  it('shows destinations only for enabled features', () => {
    assert.equal(availableDestinations(() => true).length, DESTINATIONS.length);
    const only = availableDestinations((name) => name === 'exam');
    assert.deepEqual(only.map((d) => d.href), ['/exams']);
  });
});
