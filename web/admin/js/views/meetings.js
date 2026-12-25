/** Meeting rooms: open (occupied) by default, closed or all, newest first; a row opens the room's record. */
import { on } from '../../../js/core/dom.js';
import { quietly } from '../actions.js';
import { ago, dash, num, when } from '../format.js';
import { CursorList } from '../paging.js';
import { bindMoreButton } from '../paging-view.js';
import { MEETING_STATUSES } from '../model/meetings.js';
import { countLabel, h, mount, moreButton, openLink, options, pill, slot, table } from '../ui.js';

const filters = { status: MEETING_STATUSES[0][0] };

export default {
  id: 'meetings',
  title: 'Meeting rooms',
  live: true,

  /** @param {import('../shell.js').ViewContext} ctx */
  create(ctx) {
    const { api, host, signal } = ctx;
    const list = new CursorList((cursor) => api.meetings({ status: filters.status, cursor, limit: 50 }, { signal }));
    const paint = () => {
      slot(host, 'm-count', `${countLabel(list.items.length, null, 'rooms')}${list.hasMore ? ' (more available)' : ''}`);
      slot(host, 'm-list', h`${table([
        { h: 'Room', f: (m) => h`<span class="mono">${m.display || m.roomId}</span>` },
        { h: 'Title', wrap: true, f: (m) => h`<b>${dash(m.title)}</b>` },
        { h: 'State', f: (m) => (m.isOpen ? pill('open', 'good') : pill('closed', '')) },
        { h: 'Owner', f: (m) => openLink('user', m.ownerAccountId) },
        { h: 'Participants', num: true, f: (m) => num(m.participantCount) },
        { h: 'Last active', f: (m) => ago(m.activeAt) },
        { h: 'Created', f: (m) => when(m.createdAt) },
      ], list.items, { empty: 'No meeting rooms in this state.', rowAttrs: (m) => ({ open: `meeting:${m.roomId}` }) })}${moreButton(list)}`);
    };

    ctx.onCleanup(on(host, 'change', '[data-filter=status]', async (event, select) => {
      filters.status = select.value;
      if (await quietly(list.load({ reset: true }))) paint();
    }));
    ctx.onCleanup(bindMoreButton(host, list, paint));

    return {
      async refresh({ first, reset }) {
        if (first) {
          mount(host, h`<div class="toolbar">
            <select class="select auto" data-filter="status" aria-label="State">${options(MEETING_STATUSES, filters.status)}</select>
            <span class="muted" id="m-count"></span>
            <span class="grow"></span><span class="muted small">Closing a room removes it for everyone.</span></div>
            <div id="m-list"></div>`);
        }
        if (await list.load({ reset })) paint();
      },
    };
  },
};
