// ═══════════════════════════════════════════════════════════════════
// ADMIN CONSOLE: events and settings
// ═══════════════════════════════════════════════════════════════════
(() => {
  const { h, api, btn, num, address, part, facts, Grid, Pages, act, prefs, savePrefs, ROLES } = Adm;

  // ── Events and audit ─────────────────────────────────────────────
  const FILTERS = ['source', 'action', 'actor', 'target', 'outcome', 'since', 'until'];
  const GROUPS = [['', 'Anything'], ['user.', 'Changes to accounts'], ['auth.', 'Sign-ins and passwords'], ['account.', 'Accounts made and deleted'], ['exam.', 'Exams'], ['meeting.', 'Meetings'], ['job.', 'Single jobs'], ['queue.', 'The queue'], ['platform.', 'Features and maintenance'], ['rate_limits.', 'Rate limits'], ['export.', 'Exports'], ['admin.', 'Administrator sign-ins'], ['access.', 'Refused by role']];
  Adm.kind('events', { single: true, area: 'events', label: 'Events', icon: 'events', create(tab) {
    let f = {}, open = null, typing = 0;
    const pages = new Pages(async (limit, cursor) => { const d = await api(`/events${Adm.query({ ...f, limit, cursor })}`); d.items.forEach((e) => e.actor.kind === 'user' && Adm.meet(e.actor.id, e.actor)); return { items: d.items, next: d.nextCursor }; }, { size: 100, most: 200 });
    const shut = () => { open = null; tab.paint(); }, set = (changes) => tab.go('', { ...f, ...changes }, { replace: true });
    const later = (changes) => { Object.assign(f, changes); tab.paint(); clearTimeout(typing); typing = setTimeout(() => set({}), 350); };
    const grid = new Grid({ label: 'Events', onchange: () => tab.paint(), onopen: (e) => { open = e; tab.paint(); }, columns: Adm.eventColumns(), active: () => open && open.id });
    grid.onescape = shut;
    const local = (iso) => Adm.toLocalInput(iso);
    return { every: 5,
      route(section, params) { const next = Object.fromEntries(FILTERS.filter((k) => params[k]).map((k) => [k, params[k]])), key = JSON.stringify(next), moved = key !== this.asked; this.asked = key; f = next; if (moved) { pages.reset(); open = null; } return moved; },
      load: () => pages.refresh(), arrived: (commit) => commit(),
      render() {
        const some = FILTERS.some((k) => f[k]), known = Object.keys(Adm.ACTIONS), exactAction = f.action && !GROUPS.some(([v]) => v === f.action);
        return h('div.split', { key: 'events', class: open && 'has-side' }, h('div.fill.fill-in',
          h('div.tools', Adm.choice('Source', f.source, [['', 'Any'], ['admin', 'Administrators'], ['auth', 'Sign-ins'], ['platform', 'The platform']], (source) => set({ source })),
            Adm.choice('Result', f.outcome, [['', 'Any'], ['success', 'Success'], ['failed', 'Failed'], ['denied', 'Refused']], (outcome) => set({ outcome })), Adm.choice('What', f.action, [...GROUPS, ...(exactAction ? [[f.action, Adm.actionName(f.action)]] : []), ...known.map((a) => [a, `  ${Adm.actionName(a)}`])].filter(([v], i, all) => all.findIndex(([o]) => o === v) === i), (action) => set({ action })),
            Adm.searchBox('Done by: e-mail or ID', f.actor || '', (actor) => later({ actor: actor.trim() })), Adm.searchBox('On: account, room or job ID', f.target || '', (target) => later({ target: target.trim() })),
            h('label.pick', h('span', 'Between'), h('input.ide-input', { type: 'datetime-local', value: local(f.since), onchange: (e) => set({ since: Adm.fromLocalInput(e.target.value) }) })), h('label.pick', h('span', 'and'), h('input.ide-input', { type: 'datetime-local', value: local(f.until), onchange: (e) => set({ until: Adm.fromLocalInput(e.target.value) }) })),
            some && btn('Clear', { kind: 'quiet', onclick: () => tab.go('', {}, { replace: true }) }), some && btn('Save this filter', { icon: 'star', iconOnly: true, onclick: () => Adm.saveFilter('events', window.location.hash) }), h('span.tools-gap'), btn('Export', { icon: 'download', kind: 'quiet', need: 'operate', title: 'Save these events as a CSV file, up to 5,000 rows', onclick: () => act(() => Adm.download('/exports/events.csv', f), (t) => t) })),
          grid.view({ fill: true, rows: pages.rows, loading: tab.loading, none: 'No event matches', hint: some ? 'Try fewer filters.' : '', foot: pages.rows && Adm.loadMore(pages.rows.length, null, pages.next && (() => pages.grow(() => tab.paint())), pages.more, 'event') })),
        open && Adm.inspector(Adm.actionName(open.action), shut, Adm.eventDetail(open)));
      } };
  } });
  const eventPlaces = () => [['Everything', {}, 'events'], ['Done by administrators', { source: 'admin' }, 'key'], ['Sign-ins', { source: 'auth' }, 'user'], ['Failed sign-ins', { source: 'auth', outcome: 'failed' }, 'error'], ['The platform', { source: 'platform' }, 'services'], ['Refused by role', { outcome: 'denied' }, 'lock'], ['Exports', { action: 'export.' }, 'download']].map(([label, params, icon]) => ({ label, icon, hash: address('events', { params }) }));
  Adm.area({ key: 'events', label: 'Events', icon: 'events', places: eventPlaces, explorer: () => [{ title: 'Show', items: eventPlaces() }, Adm.savedGroup('events')] });

  // ── Settings ─────────────────────────────────────────────────────
  const KEYS = [['Ctrl K', 'Search or run a command'], ['Ctrl Shift P', 'Commands only'], ['Ctrl S', 'Save the open form'], ['Ctrl B', 'Show or hide the explorer'], ['Ctrl J', 'Show or hide the panel'], ['Alt W', 'Close the tab'], ['Alt PageUp, Alt PageDown', 'Previous or next tab'], ['Alt R', 'Refresh now'], ['/', 'Go to the search field'], ['Arrows, Enter', 'Move in a table, open the row'], ['Space, Ctrl A', 'Select a row, select all'], ['Shift F10', 'Actions of the row'], ['Esc', 'Clear the selection or close the details']];
  Adm.kind('settings', { single: true, area: 'settings', label: 'Settings', icon: 'settings', create(tab) {
    return { every: 60, load: () => api('/settings'), render() {
      const s = this.data.settings;
      const may = Adm.can('administer') ? 'Look at and change everything' : Adm.can('operate') ? 'Change accounts, exams, meetings, the queue, rate limits and the announcement, and export. Not features or maintenance, and not delete finished jobs.' : 'Look at every view, and change nothing';
      const pick = Adm.choice('', String(prefs.refresh), [['5', 'Every 5 seconds'], ['10', 'Every 10 seconds'], ['30', 'Every 30 seconds'], ['0', 'Paused']], (v) => { Adm.setRefresh(Number(v)); tab.paint(); });
      return h('div.page', { key: 'settings' },
        part('Your account', { tools: btn('Sign out', { icon: 'signout', onclick: Adm.signOut }) }, facts([['Signed in as', Adm.me.email], ['Role', ROLES[Adm.role] || Adm.role], ['May', may]]), h('p.dim', 'The address, password and role are set on the server (ADMIN_EMAIL, ADMIN_PASSWORD_HASH and ADMIN_ROLE).')),
        part('This console', { hint: 'Kept in this browser.' }, facts([['Live refresh', pick], ['Layout', btn('Reset the layout', { onclick: () => { Adm.resetPrefs(); Adm.layout(); Adm.setRefresh(prefs.refresh); Adm.refreshSide(); Adm.notify('The layout is back to the start.'); } })], ['Saved filters', num(prefs.saved.length), prefs.saved.map((f) => f.name).join(', ')], ['Recently opened', btn('Forget them', { off: !prefs.recent.length && 'There are none', onclick: () => { savePrefs({ recent: [] }); Adm.refreshSide(); tab.paint(); } })]])),
        part('Server', {}, facts([['Environment', s.environment], ['Signing in', s.authRequired ? 'Needed to run code' : 'Not needed to run code'], ['Request log', s.requestMetrics === '0' ? 'Off' : 'On']])),
        part('Keyboard', {}, h('dl.keys', KEYS.map(([k, what]) => [h('dt', k.split(', ').map((one, i) => [i > 0 && ', ', one.split(' ').map((part_, j) => [j > 0 && ' ', h('kbd.ide-kbd', part_)])])), h('dd', what)]))));
    } };
  } });
  Adm.area({ key: 'settings', label: 'Settings', icon: 'settings', foot: true, explorer: () => [{ title: 'Settings', items: [{ label: 'Account and console', icon: 'user', hash: address('settings') }] }, Adm.savedGroup('users'), Adm.savedGroup('events')] });
})();
