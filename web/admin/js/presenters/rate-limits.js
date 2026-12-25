/**
 * Rate-limit form rules (Presenter logic, MVP, no DOM). The view reads the
 * form into plain values and asks for a plan; a plan is either {error}
 * (show it), {notice} (toast it, nothing to send) or an action spec
 * {body, success, confirm} ready for runAction().
 */
import { isCustomRule, ruleChanges } from '../forms.js';

const TURN_OFF = { title: 'Turn rate limiting off?', body: 'No rule is enforced for anyone until it is turned back on.', confirmLabel: 'Turn off', danger: true };
const RESET_ALL = { title: 'Reset every rate limit?', body: 'Every rule returns to its default and rate limiting is turned on.', confirmLabel: 'Reset' };

/**
 * What "Apply" should send.
 * @param {{rules: object, enabled: boolean}} snapshot the settings on screen
 * @param {Object<string, {burst: number, every: number}>} edited rule inputs by name
 * @param {boolean} enabled the master switch
 * @returns {{error: string} | {body: object, success: string, confirm: object|null}}
 */
export function planRuleSubmit(snapshot, edited, enabled) {
  const { changes, errors } = ruleChanges(snapshot.rules, edited);
  const body = {};
  if (enabled !== snapshot.enabled) body.enabled = enabled;
  if (Object.keys(changes).length) body.rules = changes;
  if (errors.length) return { error: errors.join('. ') };
  if (!Object.keys(body).length) return { error: 'Nothing changed.' };
  const n = Object.keys(changes).length;
  return {
    body,
    success: n ? `${n} rule(s) updated` : `Rate limiting ${enabled ? 'on' : 'off'}`,
    confirm: body.enabled === false ? TURN_OFF : null,
  };
}

/**
 * What "Use default" (one rule) or "Reset all" ('*') should send.
 * @param {{rules: object, defaults: object, enabled: boolean}} snapshot
 * @param {string} name a rule name or '*'
 * @returns {{notice: string} | {body: object, success: string, confirm: object|null}}
 */
export function planRuleReset(snapshot, name) {
  if (name !== '*') return { body: { rules: { [name]: null } }, success: `${name} back to its default`, confirm: null };
  const rules = Object.fromEntries(Object.keys(snapshot.rules)
    .filter((k) => isCustomRule(snapshot.rules[k], snapshot.defaults[k])).map((k) => [k, null]));
  if (!Object.keys(rules).length && snapshot.enabled) {
    return { notice: 'Every rule already uses its default and rate limiting is on.' };
  }
  return { body: { enabled: true, rules }, success: 'All rate limits back to defaults', confirm: RESET_ALL };
}
