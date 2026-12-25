/**
 * Users: search and page through accounts with presence, sign-in providers,
 * sessions and the last 7 days of requests; a row opens the user's record.
 */
import { debounce, on } from '../../../js/core/dom.js';
import { quietly } from '../actions.js';
import { ago, dash, num, when } from '../format.js';
import { lastActivity, providerLabel } from '../model/people.js';
import { CursorList } from '../paging.js';
import { bindMoreButton } from '../paging-view.js';
import { countLabel, h, mount, moreButton, options, pill, slot, table } from '../ui.js';
import { personCell, presenceCell } from '../widgets/people.js';

const STATUSES = [['', 'All statuses'], ['active', 'Active'], ['suspended', 'Suspended']];
const PAGE_SIZE = 100;

/** Filters survive switching sections. */
const filters = { q: '', status: '' };

const toolbarMarkup = () => h`
            <div class="toolbar">
              <input class="input grow" type="search" data-filter="q" value="${filters.q}"
                placeholder="Search name or email" aria-label="Search users" maxlength="80"/>
              <select class="select auto" data-filter="status" aria-label="Status">${options(STATUSES, filters.status)}</select>
              <span class="muted" id="u-count"></span>
            </div>
            <div id="u-list"></div>`;

const USER_COLUMNS = [
  { h: 'User', f: (u) => personCell(u) },
  { h: 'Presence', f: (u) => presenceCell(u) },
  { h: 'Status', f: (u) => pill(u.status) },
  { h: 'Sign-in', f: (u) => providerLabel(u.providers) },
  { h: 'Verified', f: (u) => (u.emailVerified ? pill('yes', 'good') : pill('no', '')) },
  { h: 'Sessions', num: true, f: (u) => num(u.activeSessions ?? 0) },
  { h: 'Requests 7d', num: true, f: (u) => num(u.requests7d ?? 0) },
  { h: 'Failed 7d', num: true, f: (u) => (u.failures7d ? h`<span class="text-bad">${num(u.failures7d)}</span>` : '0') },
  { h: 'Last seen', f: (u) => lastSeen(u) },
  { h: 'College', f: (u) => dash(u.college) },
  { h: 'Joined', f: (u) => when(u.createdAt) },
];

export default {
  id: 'users',
  title: 'Users',
  live: false,

  /** @param {import('../shell.js').ViewContext} ctx */
  create(ctx) {
    const { api, host, signal } = ctx;
    const list = new CursorList((cursor) => api.users({ ...filters, cursor, limit: PAGE_SIZE }, { signal }));
    const paint = () => {
      slot(host, 'u-count', countLabel(list.items.length, list.total, 'users'));
      slot(host, 'u-list', h`${table(USER_COLUMNS, list.items, { empty: 'No users match.', rowAttrs: (u) => ({ open: `user:${u.id}` }) })}${moreButton(list)}`);
    };
    const reload = async () => {
      if (await list.load({ reset: true })) paint();
    };
    const search = debounce(() => quietly(reload()), 300);

    ctx.onCleanup(on(host, 'input', '[data-filter=q]', (event, input) => {
      filters.q = input.value.trim();
      search();
    }));
    ctx.onCleanup(on(host, 'change', '[data-filter=status]', (event, select) => {
      filters.status = select.value;
      quietly(reload());
    }));
    ctx.onCleanup(bindMoreButton(host, list, paint));

    return {
      async refresh({ first }) {
        if (first) {
          mount(host, toolbarMarkup());
        }
        await list.load({ reset: true });
        paint();
      },
    };
  },
};

/** The later of the newest session activity and the newest request. */
function lastSeen(u) {
  const latest = lastActivity(u);
  return latest ? h`<span title="${when(latest)}">${ago(latest)}</span>` : h`<span class="muted">never</span>`;
}
