import assert from 'node:assert/strict';
import { test } from 'node:test';

import { RULE_LIMITS, ruleChanges } from '../forms.js';
import { QUEUE_FIELDS, planQueueReset, planQueueSubmit } from '../presenters/queue-settings.js';
import { planRuleReset, planRuleSubmit } from '../presenters/rate-limits.js';

const snapshot = () => ({
  enabled: true,
  rules: { run: { burst: 10, every: 2 }, query: { burst: 5, every: 1 } },
  defaults: { run: { burst: 10, every: 2 }, query: { burst: 20, every: 1 } },
});

test('rule submit: no change, a bad burst, a changed rule', () => {
  const s = snapshot();
  assert.deepEqual(planRuleSubmit(s, { run: { burst: 10, every: 2 } }, true), { error: 'Nothing changed.' });
  assert.deepEqual(planRuleSubmit(s, { run: { burst: 0, every: 2 }, query: { burst: 5, every: 9999 } }, true), {
    error: 'run: burst must be a whole number from 1 to 100. query: refill must be between 0.5 and 600 seconds',
  });
  const plan = planRuleSubmit(s, { run: { burst: 12, every: 2 } }, true);
  assert.deepEqual(plan.body, { rules: { run: { burst: 12, every: 2 } } });
  assert.equal(plan.success, '1 rule(s) updated');
  assert.equal(plan.confirm, null);
});

test('turning rate limiting off asks for a danger confirmation', () => {
  const plan = planRuleSubmit(snapshot(), {}, false);
  assert.deepEqual(plan.body, { enabled: false });
  assert.equal(plan.success, 'Rate limiting off');
  assert.equal(plan.confirm.danger, true);
  assert.equal(plan.confirm.confirmLabel, 'Turn off');
  assert.equal(planRuleSubmit({ ...snapshot(), enabled: false }, {}, true).success, 'Rate limiting on');
});

test('rule reset: one rule, all (custom only, switched on), and nothing to do', () => {
  const s = snapshot();
  assert.deepEqual(planRuleReset(s, 'run'), { body: { rules: { run: null } }, success: 'run back to its default', confirm: null });
  const all = planRuleReset(s, '*');
  assert.deepEqual(all.body, { enabled: true, rules: { query: null } });
  assert.equal(all.success, 'All rate limits back to defaults');
  assert.equal(all.confirm.title, 'Reset every rate limit?');
  const clean = { ...s, rules: { run: { burst: 10, every: 2 } }, defaults: { run: { burst: 10, every: 2 } } };
  assert.deepEqual(planRuleReset(clean, '*'), { notice: 'Every rule already uses its default and rate limiting is on.' });
  assert.deepEqual(planRuleReset({ ...clean, enabled: false }, '*').body, { enabled: true, rules: {} });
});

const queue = () => ({
  enabled: true, slots: 8, leaseSeconds: 60, maxAttempts: 3,
  limits: { slots: { min: 1, max: 64 }, leaseSeconds: { min: 10, max: 600 }, maxAttempts: { min: 1, max: 10 } },
});

test('queue submit: out-of-range values, no change, a change and turning off', () => {
  const edited = (over) => ({ enabled: true, slots: 8, leaseSeconds: 60, maxAttempts: 3, ...over });
  assert.deepEqual(planQueueSubmit(queue(), edited({ slots: 100, maxAttempts: 1.5 })), {
    error: 'Slots must be at most 64. Max attempts must be a whole number',
  });
  assert.deepEqual(planQueueSubmit(queue(), edited({})), { error: 'Nothing changed.' });
  assert.deepEqual(planQueueSubmit(queue(), edited({ slots: 4 })), { body: { slots: 4 }, success: 'Queue settings applied', confirm: null });
  const off = planQueueSubmit(queue(), edited({ enabled: false }));
  assert.deepEqual(off.body, { enabled: false });
  assert.equal(off.confirm.danger, true);
});

test('queue reset: one field, or every field plus the switch', () => {
  assert.deepEqual(planQueueReset('slots'), { body: { slots: null }, success: 'Back to the default', confirm: null });
  const all = planQueueReset('*');
  assert.deepEqual(all.body, { slots: null, leaseSeconds: null, maxAttempts: null, enabled: null });
  assert.equal(all.success, 'All queue settings back to defaults');
  assert.equal(all.confirm.title, 'Reset every queue setting?');
  assert.deepEqual(QUEUE_FIELDS.map(([key]) => key), ['slots', 'leaseSeconds', 'maxAttempts']);
});

test('rule error messages are built from RULE_LIMITS', () => {
  assert.deepEqual(RULE_LIMITS, { burst: { min: 1, max: 100 }, every: { min: 0.5, max: 600 } });
  assert.deepEqual(ruleChanges({}, { a: { burst: 101, every: 1 } }).errors, ['a: burst must be a whole number from 1 to 100']);
  assert.deepEqual(ruleChanges({}, { a: { burst: 1, every: 0.1 } }).errors, ['a: refill must be between 0.5 and 600 seconds']);
});
