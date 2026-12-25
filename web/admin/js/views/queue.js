/**
 * Queue settings: slots, lease, attempts and the on/off switch, changed live
 * (every instance picks them up within seconds, no redeploy).
 */
import { $, on } from '../../../js/core/dom.js';
import { runAction } from '../actions.js';
import { ago, num } from '../format.js';
import { QUEUE_FIELDS as FIELDS, planQueueReset, planQueueSubmit } from '../presenters/queue-settings.js';
import { h, mount, pill } from '../ui.js';
import { drainButton, drainNow } from '../widgets/queue-drain.js';

export default {
  id: 'queue',
  title: 'Queue settings',
  live: false,

  /** @param {import('../shell.js').ViewContext} ctx */
  create(ctx) {
    const { api, host, signal } = ctx;
    let settings = null;
    const paint = (s) => {
      settings = s;
      mount(host, render(s, ctx.admin.canOperate));
    };
    const save = ({ body, success, confirm }, button) => runAction({
      run: () => api.updateQueueSettings(body), success, button, confirm, after: paint,
    });

    ctx.onCleanup(on(host, 'submit', 'form[data-form=queue]', (event, form) => {
      event.preventDefault();
      const plan = planQueueSubmit(settings, readQueueForm(form));
      $('[data-error]', form).textContent = plan.error ?? '';
      if (!plan.error) save(plan, form.querySelector('[type=submit]'));
    }));
    ctx.onCleanup(on(host, 'click', '[data-action=drain]', (event, button) => drainNow(api, button)));
    ctx.onCleanup(on(host, 'click', '[data-reset]', (event, button) => save(planQueueReset(button.dataset.reset), button)));

    return {
      async refresh() {
        paint(await api.queueSettings({ signal }));
      },
    };
  },
};

/** The form as {enabled, slots, leaseSeconds, maxAttempts}. */
function readQueueForm(form) {
  const edited = { enabled: form.enabled.checked };
  for (const [key] of FIELDS) edited[key] = Number(form[key].value);
  return edited;
}

function render(s, canOperate) {
  const lock = canOperate ? '' : 'disabled';
  const source = (key) => (s.source?.[key] === 'admin' ? pill('custom', 'info') : pill('default', ''));
  return h`
    <div class="card">
      <h3>Live queue settings <span class="muted">${s.updatedBy ? `last changed by ${s.updatedBy} ${ago(s.updatedAt)}` : 'using deployment defaults'}</span></h3>
      <p class="muted">Changes reach every server instance within about 10 seconds. No redeploy.
        ${canOperate ? '' : h`<b>Your role is read-only.</b>`}</p>
      <form data-form="queue" class="settings-form" novalidate>
        ${FIELDS.map(([key, label, hint]) => h`
          <div class="setting">
            <label class="field"><span class="field-label">${label} ${source(key)}</span>
              <input class="input" type="number" name="${key}" value="${s[key]}" step="1"
                min="${s.limits?.[key]?.min ?? ''}" max="${s.limits?.[key]?.max ?? ''}" ${lock}/></label>
            <span class="field-hint">${hint} Default ${num(s.defaults?.[key])}; allowed ${num(s.limits?.[key]?.min)}\u2013${num(s.limits?.[key]?.max)}.</span>
            ${canOperate && s.source?.[key] === 'admin' ? h`<button type="button" class="btn btn-sm btn-ghost" data-reset="${key}">Use default</button>` : ''}
          </div>`)}
        <div class="setting">
          <label class="checkbox"><input type="checkbox" name="enabled" ${s.enabled ? 'checked' : ''} ${lock}/> Queue on ${source('enabled')}</label>
          <span class="field-hint">Off: runs execute at once with no limit (emergency use only). Default ${s.defaults?.enabled ? 'on' : 'off'}.</span>
        </div>
        ${canOperate ? h`<div class="toolbar">
          <button type="submit" class="btn btn-primary btn-sm">Apply</button>
          <button type="button" class="btn btn-sm" data-reset="*">Reset all to defaults</button>
          <span class="field-error" data-error role="alert"></span>
        </div>` : h`<span data-error></span>`}
      </form>
    </div>
    <div class="card"><h3>How queued runs start</h3>
      <p class="muted">A submission runs right away when a slot is free; otherwise the caller waits up to
        ${num(s.startWindowSeconds, 1)} s for one before getting a queued job to poll.</p>
      <p class="muted">If jobs sit waiting while slots are free (for example after an instance was frozen mid-run),
        an operator can start them on this instance right away.</p>
      <div class="toolbar">${canOperate ? drainButton() : ''}<a href="/admin/jobs" data-goto="jobs">See the jobs in the queue</a></div>
    </div>`;
}
