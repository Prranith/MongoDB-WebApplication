/**
 * Pure helpers for the live-settings forms (queue settings, rate limits):
 * reading inputs and sending only what actually changed.
 */

/**
 * The fields of `edited` whose value differs from `original`.
 * @param {object} original e.g. {slots: 8, enabled: true}
 * @param {object} edited   same keys, values from the form
 * @returns {object} only the changed keys
 */
export function changedFields(original, edited) {
  const changes = {};
  for (const [key, value] of Object.entries(edited)) {
    if (value !== undefined && !Object.is(original?.[key], value)) changes[key] = value;
  }
  return changes;
}

/**
 * Validate an integer setting against {min, max}.
 * @returns {string} an error message, or '' when valid
 */
export function checkInt(label, value, { min, max } = {}) {
  if (!Number.isInteger(value)) return `${label} must be a whole number`;
  if (min !== undefined && value < min) return `${label} must be at least ${min}`;
  if (max !== undefined && value > max) return `${label} must be at most ${max}`;
  return '';
}

/** Rate rule bounds, mirrored from the server (RuleIn / RateRule.validated). */
export const RULE_LIMITS = { burst: { min: 1, max: 100 }, every: { min: 0.5, max: 600 } };

/**
 * Rule edits that differ from the current rules, validated.
 * @param {Object<string, {burst: number, every: number}>} current
 * @param {Object<string, {burst: number, every: number}>} edited
 * @returns {{changes: Object<string, {burst: number, every: number}>, errors: string[]}}
 */
export function ruleChanges(current, edited) {
  const changes = {};
  const errors = [];
  for (const [name, rule] of Object.entries(edited)) {
    const { burst, every } = rule;
    if (!Number.isInteger(burst) || burst < RULE_LIMITS.burst.min || burst > RULE_LIMITS.burst.max) {
      errors.push(`${name}: burst must be a whole number from ${RULE_LIMITS.burst.min} to ${RULE_LIMITS.burst.max}`);
      continue;
    }
    if (!Number.isFinite(every) || every < RULE_LIMITS.every.min || every > RULE_LIMITS.every.max) {
      errors.push(`${name}: refill must be between ${RULE_LIMITS.every.min} and ${RULE_LIMITS.every.max} seconds`);
      continue;
    }
    const before = current?.[name];
    if (!before || before.burst !== burst || Number(before.every) !== every) changes[name] = { burst, every };
  }
  return { changes, errors };
}

/** Whether a rule differs from its default (i.e. an operator override is active). */
export const isCustomRule = (rule, defaults) =>
  Boolean(rule && defaults && (rule.burst !== defaults.burst || Number(rule.every) !== Number(defaults.every)));
