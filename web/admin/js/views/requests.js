/**
 * Requests: server-side summaries (timelines, slowest endpoints, failures by
 * user and endpoint) above the API request log (kept 7 days), which is
 * filtered by caller, path and minimum status and shows each failure's error.
 */
import { on } from '../../../js/core/dom.js';
import { quietly } from '../actions.js';
import { CursorList } from '../paging.js';
import { bindMoreButton } from '../paging-view.js';
import { h, mount, moreButton, options, slot } from '../ui.js';
import { insightsSkeleton, paintFailures, paintSummary } from './request-insights.js';
import { requestTable } from '../widgets/request-table.js';

const STATUSES = [['', 'All statuses'], ['400', 'Failures (4xx + 5xx)'], ['429', '429 and up'], ['500', 'Server errors (5xx)']];
const filters = { minStatus: '400', subject: '', path: '' };
const insight = { window: '3600', hours: '24' };
const PAGE_SIZE = 100;

export default {
  id: 'requests',
  title: 'Requests',
  live: true,

  /** @param {import('../shell.js').ViewContext} ctx */
  create(ctx) {
    const { api, host, signal } = ctx;
    const list = new CursorList((cursor) => api.requests({
      limit: PAGE_SIZE, cursor, minStatus: filters.minStatus || undefined,
      subject: filters.subject, path: filters.path,
    }, { signal }));
    const paint = () => slot(host, 'r-log', h`${requestTable(list.items)}${moreButton(list)}`);
    const loadSummary = async () => paintSummary(host, await api.requestSummary({ window: Number(insight.window) }, { signal }));
    const loadFailures = async () => paintFailures(host, await api.requestFailures({ hours: Number(insight.hours) }, { signal }));
    const reloadLog = async () => {
      if (await quietly(list.load({ reset: true }))) paint();
    };

    ctx.onCleanup(on(host, 'change', '[data-insight]', (event, select) => {
      insight[select.dataset.insight] = select.value;
      quietly(select.dataset.insight === 'window' ? loadSummary() : loadFailures());
    }));
    ctx.onCleanup(on(host, 'submit', 'form[data-form=filters]', (event, form) => {
      event.preventDefault();
      const path = form.path.value.trim();
      const error = host.querySelector('[data-error]');
      if (path && !path.startsWith('/')) {
        error.textContent = 'Path must start with /';
        return;
      }
      error.textContent = '';
      Object.assign(filters, { minStatus: form.minStatus.value, subject: form.subject.value.trim(), path });
      reloadLog();
    }));
    ctx.onCleanup(on(host, 'change', 'select[name=minStatus]', (event, select) => select.form.requestSubmit()));
    ctx.onCleanup(bindMoreButton(host, list, paint));
    ctx.onCleanup(on(host, 'click', '[data-filter-subject]', (event, link) => {
      event.preventDefault();
      filters.subject = link.dataset.filterSubject;
      const input = host.querySelector('input[name=subject]');
      input.value = filters.subject;
      input.scrollIntoView({ block: 'center', behavior: 'smooth' });
      reloadLog();
    }));

    return {
      async refresh({ first, reset }) {
        if (first) mount(host, skeleton());
        const [, , changed] = await Promise.all([loadSummary(), loadFailures(), list.load({ reset })]);
        if (changed) paint();
      },
    };
  },
};

function skeleton() {
  return h`
    ${insightsSkeleton(insight)}
    <div class="card"><h3>Request log <span class="muted">newest first, kept 7 days</span></h3>
      <form class="toolbar" data-form="filters" novalidate>
        <select class="select auto" name="minStatus" aria-label="Minimum status">${options(STATUSES, filters.minStatus)}</select>
        <input class="input" name="subject" value="${filters.subject}" placeholder="Caller: user:&lt;id&gt; or ip:&lt;address&gt;" maxlength="120" aria-label="Caller"/>
        <input class="input" name="path" value="${filters.path}" placeholder="Path starts with /api/v1/\u2026" maxlength="300" aria-label="Path prefix"/>
        <button type="submit" class="btn btn-sm">Filter</button>
        <span class="field-error" data-error role="alert"></span>
      </form>
    </div>
    <div id="r-log"></div>`;
}
