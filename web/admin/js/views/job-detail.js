/** One job in the drawer: timing, error, program, payload and result; retry failed jobs. */
import { bindRecordActions, loadRecord } from '../drawer-record.js';
import { dash, ms, num, when } from '../format.js';
import { JOB_ACTIONS } from '../presenters/record-actions.js';
import { h, json, kpi, kv, openLink, pill } from '../ui.js';
import { ownerCell } from '../widgets/job-table.js';

const RETRYABLE = new Set(['failed', 'superseded']);

/**
 * @param {{api: import('../api.js').AdminApi, drawer: import('../drawer.js').Drawer,
 *          admin: {canOperate: boolean}, changed: () => void}} ctx
 * @param {string} id job id
 */
export async function openJob(ctx, id) {
  const { api, drawer } = ctx;
  const loaded = await loadRecord(drawer, `Job ${id}`, (signal) => api.job(id, { signal }));
  if (!loaded) return;
  const { view, data: j } = loaded;
  drawer.setTitle(`${j.kind} job \u00b7 ${id}`);
  drawer.render(render(j, ctx.admin.canOperate));
  view.onClose(bindRecordActions(ctx, view, 'job-action', JOB_ACTIONS, { ...j, id }, () => openJob(ctx, id)));
}

function render(j, canOperate) {
  const p = j.payload ?? {};
  const program = p.code ?? p.query ?? p.source ?? p.body?.code ?? p.body?.query;
  const input = p.stdin ?? (Array.isArray(p.stdins) && p.stdins.length ? JSON.stringify(p.stdins, null, 2) : null);
  const error = j.error?.message ? `${j.error.code ? `${j.error.code}: ` : ''}${j.error.message}` : j.lastError;
  return h`
    <div class="grid kpis">
      ${kpi('State', pill(j.state))}
      ${kpi('Kind', j.kind)}
      ${kpi('Wait', ms(j.waitMs))}
      ${kpi('Run', ms(j.runMs))}
      ${kpi('Attempts', num(j.attempts))}
    </div>
    <div class="toolbar">
      <span class="muted">Owner ${ownerCell(j.owner)} \u00b7 created ${when(j.createdAt)}</span>
      <span class="grow"></span>
      ${canOperate && RETRYABLE.has(j.state) ? h`<button type="button" class="btn btn-sm" data-job-action="retry">Retry</button>` : ''}
    </div>
    ${error ? h`<div class="card notice notice-bad"><h3>Error</h3><pre class="code">${error}</pre></div>` : ''}
    ${program ? h`<div class="card"><h3>Program / query ${p.language ?? p.body?.language ?? ''}</h3><pre class="code">${program}</pre></div>` : ''}
    ${input ? h`<div class="card"><h3>Input</h3><pre class="code">${input}</pre></div>` : ''}
    <div class="grid two">
      <div class="card"><h3>Timeline</h3>${kv([
        ['Created', when(j.createdAt)], ['Available at', when(j.availableAt)], ['Started', when(j.startedAt)],
        ['Finished', when(j.finishedAt)], ['Lease until', when(j.leaseUntil)], ['Expires', when(j.expireAt)],
      ])}</div>
      <div class="card"><h3>Scheduling</h3>${kv([
        ['Priority', dash(j.priority)], ['Worker', h`<span class="mono">${dash(j.worker)}</span>`],
        ['Serial key', h`<span class="mono">${dash(j.serialKey)}</span>`],
        ['Supersede scope', h`<span class="mono">${dash(j.supersedeScope)}</span>`],
        ['Superseded by', j.supersededBy ? openLink('job', j.supersededBy) : '\u2014'],
        ['Room', j.meta?.roomId ? openLink('exam', j.meta.roomId) : '\u2014'],
      ])}</div>
    </div>
    <div class="card"><h3>Result</h3>${j.result === null || j.result === undefined ? h`<div class="muted">No stored result.</div>` : json(j.result)}</div>
    <details class="card"><summary>Payload</summary>${json(p)}</details>
    <details class="card"><summary>Operator metadata</summary>${json(j.meta ?? {})}</details>`;
}
