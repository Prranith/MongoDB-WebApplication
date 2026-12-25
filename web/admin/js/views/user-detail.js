/** One user's record in the drawer: profile, sessions, sign-ins, rooms, jobs, requests; operator actions. */
import { bindRecordActions, loadRecord } from '../drawer-record.js';
import { ago, dash, num, when } from '../format.js';
import { providerLabel } from '../model/people.js';
import { USER_ACTIONS } from '../presenters/record-actions.js';
import { bindTabs, empty, h, json, kv, openLink, pill, table, tabs } from '../ui.js';
import { authEventsTable } from '../widgets/auth-events-table.js';
import { jobsTable } from '../widgets/job-table.js';
import { avatar } from '../widgets/people.js';
import { requestTable } from '../widgets/request-table.js';

/**
 * @param {{api: import('../api.js').AdminApi, drawer: import('../drawer.js').Drawer,
 *          admin: {canOperate: boolean}, open: Function, changed: () => void}} ctx
 * @param {string} id user id
 */
export async function openUser(ctx, id) {
  const { api, drawer } = ctx;
  const loaded = await loadRecord(drawer, 'User', (signal) => api.user(id, { signal }));
  if (!loaded) return;
  const { view, data } = loaded;
  const u = data.user;
  drawer.setTitle(u.name || u.email || 'User');
  drawer.render(h`${header(data, ctx.admin.canOperate)}${tabs(tabNames(data))}`);
  view.onClose(bindTabs(view.body, (key) => TABS[key](data)));
  view.onClose(bindRecordActions(ctx, view, 'user-action', USER_ACTIONS, u, () => openUser(ctx, id)));
}

function header(data, canOperate) {
  const u = data.user;
  const p = data.profile ?? {};
  const totals = data.totals ?? {};
  return h`<div class="card record-head">
    ${avatar({ ...u, avatar: p.avatar }, { large: true })}
    <div class="grow">
      <div class="record-title">${dash(u.name)}</div>
      <div class="muted">${u.email}</div>
      <div class="pills">${pill(u.status)} <span class="muted">joined ${when(u.createdAt)}</span>
        <span class="mono muted">${u.id}</span></div>
      <div class="muted small">${providerLabel(p.providers)} \u00b7 ${num(data.sessions.length)} active sessions
        \u00b7 ${num(totals.requests7d ?? 0)} requests in 7 days \u00b7
        <span class="${totals.failures7d ? 'text-bad' : ''}">${num(totals.failures7d ?? 0)} failed</span></div>
    </div>
    ${canOperate ? h`<div class="toolbar">
      <button type="button" class="btn btn-sm" data-user-action="revoke">Sign out everywhere</button>
      <button type="button" class="btn btn-sm" data-user-action="status">${u.status === 'suspended' ? 'Reactivate' : 'Suspend'}</button>
      <button type="button" class="btn btn-sm btn-danger" data-user-action="delete">Delete user</button>
    </div>` : h`<span class="muted">Read-only role</span>`}
  </div>`;
}

function tabNames(d) {
  const names = [['profile', 'Profile'], ['sessions', `Sessions (${d.sessions.length})`],
    ['auth', `Sign-in events (${d.authEvents.length})`]];
  if (d.examsHosted !== null && d.examsHosted !== undefined) {
    names.push(['exams', `Exams (${d.examsHosted.length + (d.examsJoined?.length ?? 0)})`]);
  }
  if (d.meetings !== null && d.meetings !== undefined) names.push(['meetings', `Meetings (${d.meetings.length})`]);
  if (d.jobs !== null && d.jobs !== undefined) names.push(['jobs', `Jobs (${d.jobs.length})`]);
  names.push(['activity', `Requests (${d.activity.length})`]);
  return names;
}

const TABS = {
  profile: (d) => {
    const p = d.profile ?? {};
    const prefs = p.preferences ?? {};
    return kv([
      ['College', dash(p.college ?? d.user.college)], ['Phone', dash(p.phone)], ['Bio', dash(p.bio)],
      ['Email verified', p.emailVerified ? pill('yes', 'good') : pill('no')],
      ['Sign-in providers', dash((p.providers ?? []).join(', '))],
      ['Links', (p.links ?? []).length ? json(p.links) : '\u2014'],
      ['Profile visibility', dash(prefs.profileVisibility)],
      ['E-mail notifications', prefs.emailNotifications ? 'on' : 'off'],
      ['Assessment reminders', prefs.assessmentReminders ? 'on' : 'off'],
      ['Profile updated', when(p.updatedAt)],
    ]);
  },
  sessions: (d) => table([
    { h: 'Session', f: (s) => h`<span class="mono">${s.id}</span>` },
    { h: 'Created', f: (s) => when(s.createdAt) },
    { h: 'Last seen', f: (s) => ago(s.lastSeenAt) },
    { h: 'Expires', f: (s) => when(s.expiresAt) },
    { h: 'IP', f: (s) => h`<span class="mono">${dash(s.ip)}</span>` },
    { h: 'Device', wrap: true, f: (s) => h`<span class="muted small">${dash(s.userAgent)}</span>` },
  ], d.sessions, { empty: 'No active sessions.' }),
  auth: (d) => authEventsTable(d.authEvents),
  exams: (d) => h`<h4>Hosted</h4>${table([
    { h: 'Room', f: (r) => openLink('exam', r.roomId) },
    { h: 'Title', f: (r) => r.title },
    { h: 'Status', f: (r) => pill(r.status) },
    { h: 'Students', num: true, f: (r) => r.participantCount },
    { h: 'Created', f: (r) => when(r.createdAt) },
  ], d.examsHosted, { empty: 'None.' })}
    <h4>Joined as a student</h4>${table([
    { h: 'Room', f: (r) => openLink('exam', r.roomId) },
    { h: 'Title', f: (r) => dash(r.title) },
    { h: 'Roll no', f: (r) => dash(r.rollNo) },
    { h: 'Score', num: true, f: (r) => dash(r.score) },
    { h: 'State', f: (r) => (r.removed ? pill('removed', 'bad') : r.finished ? pill('finished', '') : pill('writing', 'good')) },
    { h: 'Exam', f: (r) => pill(r.status) },
    { h: 'Joined', f: (r) => when(r.joinedAt) },
  ], d.examsJoined ?? [], { empty: 'None.' })}`,
  meetings: (d) => table([
    { h: 'Room', f: (m) => openLink('meeting', m.roomId, m.display || m.roomId) },
    { h: 'Title', f: (m) => dash(m.title) },
    { h: 'Role', f: (m) => (m.ownerAccountId === d.user.id ? pill('owner', 'info') : 'guest') },
    { h: 'People', num: true, f: (m) => m.participantCount },
    { h: 'Last active', f: (m) => ago(m.activeAt) },
  ], d.meetings, { empty: 'None.' }),
  jobs: (d) => jobsTable(d.jobs ?? []),
  activity: (d) => (d.activity.length ? requestTable(d.activity, { showSubject: false }) : empty('No recorded requests.')),
};
