/**
 * Rate limits: the master switch and each token-bucket rule (burst / refill),
 * retuned live; plus who was rate-limited in the last hour.
 */
import { $, $$, on } from '../../../js/core/dom.js';
import { toast } from '../../../js/ui/toast.js';
import { runAction } from '../actions.js';
import { ago, num, perMinute, when } from '../format.js';
import { RULE_LIMITS, isCustomRule } from '../forms.js';
import { planRuleReset, planRuleSubmit } from '../presenters/rate-limits.js';
import { h, mount, pill, table } from '../ui.js';
import { subjectCell } from '../widgets/request-table.js';

export default {
  id: 'rate-limits',
  title: 'Rate limits',
  live: false,

  /** @param {import('../shell.js').ViewContext} ctx */
  create(ctx) {
    const { api, host, signal } = ctx;
    let snapshot = null;
    const paint = (s) => {
      snapshot = s;
      mount(host, render(s, ctx.admin.canOperate));
    };
    const save = ({ body, success, confirm }, button) => runAction({
      run: () => api.updateRateLimits(body), success, button, confirm, after: paint,
    });

    ctx.onCleanup(on(host, 'submit', 'form[data-form=limits]', (event, form) => {
      event.preventDefault();
      const plan = planRuleSubmit(snapshot, readRuleInputs(form), form.enabled.checked);
      $('[data-error]', form).textContent = plan.error ?? '';
      if (!plan.error) save(plan, form.querySelector('[type=submit]'));
    }));
    ctx.onCleanup(on(host, 'click', '[data-reset]', (event, button) => {
      const plan = planRuleReset(snapshot, button.dataset.reset);
      if (plan.notice) toast(plan.notice);
      else save(plan, button);
    }));

    return {
      async refresh() {
        paint(await api.rateLimits({ signal }));
      },
    };
  },
};

/** The rule inputs as {name: {burst, every}}. */
function readRuleInputs(form) {
  const edited = {};
  for (const input of $$('input[data-rule]', form)) {
    (edited[input.dataset.rule] ??= {})[input.dataset.field] = Number(input.value);
  }
  return edited;
}

/** A burst / refill number input bounded by RULE_LIMITS[field]. */
function ruleInput(n, field, value, step, label, lock) {
  const { min, max } = RULE_LIMITS[field];
  return h`<input class="input input-num" type="number" min="${min}" max="${max}" step="${step}" data-rule="${n}" data-field="${field}" value="${value}" aria-label="${label}" ${lock}/>`;
}

function render(s, canOperate) {
  const lock = canOperate ? '' : 'disabled';
  const names = Object.keys(s.rules ?? {}).sort();
  return h`
    <div class="card">
      <h3>Token-bucket rules ${s.enabled ? pill('enforced', 'good') : pill('off', 'warn')}
        <span class="muted">${s.updatedBy ? `last changed by ${s.updatedBy} ${ago(s.updatedAt)}` : 'using deployment defaults'}</span></h3>
      <p class="muted">Each caller (signed-in user, or IP when anonymous) gets a bucket of <b>burst</b> requests that refills
        one token every <b>refill</b> seconds. When it is empty the request is refused with a countdown.
        Changes apply on every instance within about 10 seconds.</p>
      ${s.envEnabled === false ? h`<p class="notice">Rate limiting is disabled by the <span class="mono">RATE_LIMITS</span>
        environment variable; the switch below has no effect until that is changed.</p>` : ''}
      <form data-form="limits" novalidate>
        ${table([
          { h: 'Rule', wrap: true, f: (n) => h`<b>${s.rules[n].description || n}</b><div class="mono muted small">${n}</div>` },
          { h: 'Burst', f: (n) => ruleInput(n, 'burst', s.rules[n].burst, 1, `${n} burst`, lock) },
          { h: 'Refill (s / token)', f: (n) => ruleInput(n, 'every', s.rules[n].every, 0.5, `${n} refill seconds`, lock) },
          { h: 'Sustained', num: true, f: (n) => `${num(perMinute(s.rules[n].every), 1)} / min` },
          { h: 'Default', f: (n) => h`<span class="muted">${num(s.defaults?.[n]?.burst)} \u00b7 every ${num(s.defaults?.[n]?.every, 2)} s</span>` },
          { h: '', f: (n) => (isCustomRule(s.rules[n], s.defaults?.[n])
            ? h`${pill('custom', 'info')} ${canOperate ? h`<button type="button" class="btn btn-sm btn-ghost" data-reset="${n}">Use default</button>` : ''}`
            : '') },
        ], names, { empty: 'No rate limits are defined by the enabled services.' })}
        <div class="toolbar">
          <label class="checkbox"><input type="checkbox" name="enabled" ${s.enabled ? 'checked' : ''} ${lock}/> Rate limiting on</label>
          ${canOperate ? h`<button type="submit" class="btn btn-primary btn-sm">Apply</button>
            <button type="button" class="btn btn-sm" data-reset="*">Reset all to defaults</button>` : h`<span class="muted">Read-only role</span>`}
          <span class="field-error" data-error role="alert"></span>
        </div>
      </form>
    </div>
    <div class="card"><h3>Rate-limited in the last hour</h3>${table([
      { h: 'Caller', f: (b) => subjectCell(b.subject) },
      { h: 'Endpoint', wrap: true, f: (b) => h`<span class="mono">${b.route}</span>` },
      { h: 'Refused', num: true, f: (b) => num(b.count) },
      { h: 'Last', f: (b) => h`<span title="${when(b.last)}">${ago(b.last)}</span>` },
    ], s.blockedLastHour ?? [], { empty: 'Nobody was rate-limited in the last hour.' })}</div>`;
}
