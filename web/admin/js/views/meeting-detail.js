/** One meeting room in the drawer: participants, activity counts and the event log; close the room. */
import { bindRecordActions, loadRecord } from '../drawer-record.js';
import { ago, dash, num, when } from '../format.js';
import { eventText } from '../model/meetings.js';
import { MEETING_ACTIONS } from '../presenters/record-actions.js';
import { bindTabs, h, kpi, kv, openLink, pill, table, tabs } from '../ui.js';

/**
 * @param {{api: import('../api.js').AdminApi, drawer: import('../drawer.js').Drawer,
 *          admin: {canOperate: boolean}, changed: () => void}} ctx
 * @param {string} roomId
 */
export async function openMeeting(ctx, roomId) {
  const { api, drawer } = ctx;
  const loaded = await loadRecord(drawer, `Meeting ${roomId}`, (signal) => api.meeting(roomId, { signal }));
  if (!loaded) return;
  const { view, data: m } = loaded;
  const events = Object.entries(m.eventCounts ?? {});
  drawer.setTitle(`${m.title || 'Meeting'} \u00b7 ${m.display || m.roomId}`);
  drawer.render(body(m, events, ctx.admin.canOperate));
  view.onClose(bindTabs(view.body, (key) => TABS[key](m, events)));
  view.onClose(bindRecordActions(ctx, view, 'meeting-action', MEETING_ACTIONS, { ...m, roomId }, () => openMeeting(ctx, roomId)));
}

/** Summary KPIs, owner toolbar and the tab strip. */
function body(m, events, canOperate) {
  return h`
    <div class="grid kpis">
      ${kpi('Participants', num(m.participantCount))}
      ${kpi('Host', m.hostPeerId ? h`<span class="mono small">${m.hostPeerId}</span>` : '\u2014',
        m.creatorActive ? 'creator present' : 'creator away')}
      ${kpi('State', m.isOpen === false ? pill('closed', '') : pill('open', 'good'))}
      ${kpi('Last active', ago(m.activeAt))}
      ${kpi('Events', num(events.reduce((sum, [, n]) => sum + n, 0)))}
    </div>
    <div class="toolbar">
      <span class="muted">Owner ${openLink('user', m.ownerAccountId)} \u00b7 created ${when(m.createdAt)}</span>
      <span class="grow"></span>
      ${canOperate ? h`<button type="button" class="btn btn-sm btn-danger" data-meeting-action="close">Close room</button>` : ''}
    </div>
    <div class="card">${tabs([['people', `Participants (${num((m.participants ?? []).length)})`],
      ['events', `Event log (${num((m.events ?? []).length)})`], ['kinds', 'Activity by kind']])}</div>`;
}

const TABS = {
  people: (m) => table([
    { h: 'Name', f: (p) => h`<b>${dash(p.name)}</b>` },
    { h: 'Account', f: (p) => openLink('user', p.accountId) },
    { h: 'Role', f: (p) => h`${p.isHost ? pill('host', 'info') : 'guest'}${p.isCreator ? h` ${pill('creator', '')}` : ''}` },
    { h: 'Peer', f: (p) => h`<span class="mono small">${p.peerId}</span>` },
    { h: 'Joined', f: (p) => when(p.joinedAt) },
    { h: 'Last seen', f: (p) => ago(p.lastSeen) },
  ], m.participants ?? [], { empty: 'Nobody is in the room.' }),
  events: (m) => h`<div class="event-log">${table([
    { h: 'When', f: (e) => h`<span title="${when(e.createdAt)}">${ago(e.createdAt)}</span>` },
    { h: 'Kind', f: (e) => pill(e.kind, 'info') },
    { h: 'From', f: (e) => h`${dash(e.senderName)} <span class="mono muted small">${e.peerId ?? ''}</span>` },
    { h: 'Details', wrap: true, f: (e) => h`<span class="small">${eventText(e)}</span>` },
  ], m.events ?? [], { empty: 'No events recorded.' })}
    <p class="muted small">Newest first; the most recent 500 events are shown.</p></div>`,
  kinds: (m, events) => (events.length ? kv(events.map(([kind, n]) => [kind, num(n)])) : h`<div class="muted">No activity recorded.</div>`),
};
