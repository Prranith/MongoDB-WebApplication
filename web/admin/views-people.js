// ═══════════════════════════════════════════════════════════════════
// ADMIN CONSOLE: users
// ═══════════════════════════════════════════════════════════════════
// The list (server-side search, filters, sort and paging, changes to several at once) and one account.
(() => {
  const { h, api, btn, state, num, time, exact, plural, address, part, facts, copyable, toLink, examLink, Grid, Pages, Form, ask, act } = Adm;
  const at = (id, rest = '') => `/users/${encodeURIComponent(id)}${rest}`;
  const PROVIDERS = { password: 'Password', google: 'Google', github: 'GitHub' };
  const accountState = (u) => (u.status === 'suspended' ? state('Suspended') : u.emailVerified === false ? state('Not verified', 'warn') : u.online ? state('Online') : state('Active', 'off'));

  // ── Changes ──────────────────────────────────────────────────────
  const who = (u) => u.name || u.email;
  const suspend = (u) => ask({ title: `Suspend ${who(u)}?`, text: `${u.email} is signed out everywhere and cannot sign in until you activate the account again. Exams and meetings they made stay.`, confirm: 'Suspend', danger: true, run: async () => { await api(at(u.id, '/status'), { method: 'POST', body: { status: 'suspended' } }); return true; } }).then((ok) => ok && Adm.done('The account is suspended.'));
  const activate = (u) => act(() => api(at(u.id, '/status'), { method: 'POST', body: { status: 'active' } }), 'The account is active again.');
  const signOut = (u) => ask({ title: `Sign ${who(u)} out everywhere?`, text: 'Every browser they use has to sign in again. A running exam asks them to sign in before they can go on.', confirm: 'Sign out', run: async () => api(at(u.id, '/sign-out'), { method: 'POST' }) }).then((done) => done && Adm.done(`Signed out of ${plural(done.sessions, 'session')}.`));
  const sendReset = (u) => act(() => api(at(u.id, '/password-reset'), { method: 'POST' }), (r) => `A reset link was sent to ${r.sentTo}.`);
  const remove = (u) => ask({ title: `Delete ${who(u)}?`, text: ['The account, its profile and its sessions are erased. This cannot be undone.', 'To only keep them out, suspend the account instead.'], confirm: 'Delete account', danger: true, type: u.email, run: async () => { await api(at(u.id), { method: 'DELETE' }); return true; } }).then((ok) => { if (ok) { Adm.closeTab(`user:${u.id}`); Adm.done(`${u.email} was deleted.`); } });
  async function create() {
    const made = await ask({ title: 'Add a user', confirm: 'Add user', fields: [
      { key: 'name', label: 'Full name', required: true, maxlength: 200 }, { key: 'email', label: 'E-mail address', input: 'email', required: true, maxlength: 254, check: (v) => (/^\S+@\S+\.\S+$/.test(v) ? '' : 'Not an e-mail address') }, { key: 'college', label: 'College', required: true, maxlength: 300 },
      { key: 'invite', label: 'Invitation', kind: 'bool', value: true, on: 'E-mail a link to choose a password', offLabel: 'Do not e-mail now', help: 'The link works for 3 days. You can send another later.' }],
      run: (v) => api('/users', { method: 'POST', body: { name: v.name.trim(), email: v.email.trim(), college: v.college.trim(), invite: !!v.invite } }) });
    if (!made) return;
    Adm.done(made.invited ? `${made.user.email} was added and invited.` : `${made.user.email} was added. No invitation was sent.`);
    Adm.go(address('user', { id: made.user.id }));
  }
  Adm.command({ label: 'Add a user', icon: 'plus', need: 'operate', run: create });

  const actionsOf = (u) => [
    { label: 'Send a reset link', icon: 'mail', need: 'operate', off: u.status === 'suspended' && 'The account is suspended', run: () => sendReset(u) },
    { label: 'Sign out everywhere', icon: 'signout', need: 'operate', off: u.activeSessions === 0 && 'Not signed in anywhere', run: () => signOut(u) },
    u.status === 'suspended' ? { label: 'Activate', icon: 'check', need: 'operate', run: () => activate(u) } : { label: 'Suspend', icon: 'stop', need: 'operate', run: () => suspend(u) }, null,
    { label: 'Their requests', icon: 'requests', run: () => Adm.go(address('requests', { section: 'all', params: { userId: u.id } })) },
    { label: 'Their events', icon: 'events', run: () => Adm.go(address('events', { params: { target: u.id } })) },
    { label: 'Copy e-mail address', icon: 'copy', run: () => Adm.copy(u.email) }, null,
    { label: 'Delete…', icon: 'trash', danger: true, need: 'operate', run: () => remove(u) }];

  // ── The list ─────────────────────────────────────────────────────
  const FILTERS = ['q', 'status', 'verified', 'online', 'college', 'createdAfter', 'createdBefore', 'sort'];
  const daysAgo = (days) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - days); return d.toISOString(); };
  const day = (iso) => (iso ? new Date(iso).toLocaleDateString('en-CA') : '');

  Adm.kind('users', { single: true, area: 'users', label: 'Users', icon: 'users', create(tab) {
    let filters = {}, typing = 0;
    const read = async (limit, cursor) => { const d = await api(`/users${Adm.query({ ...filters, limit, cursor })}`); d.items.forEach((u) => Adm.meet(u.id, u)); return { items: d.items, next: d.meta.nextCursor, meta: d.meta }; };
    const pages = new Pages(read, { size: 100, most: 200 });
    const set = (changes) => tab.go('', { ...filters, ...changes }, { replace: true });
    const later = (changes) => { Object.assign(filters, changes); tab.paint(); clearTimeout(typing); typing = setTimeout(() => set({}), 250); };
    const sorts = { newest: ['joined', 'desc'], oldest: ['joined', 'asc'], name: ['name', 'asc'], email: ['email', 'asc'] };
    const grid = new Grid({ label: 'Users', bulk: true, onchange: () => tab.paint(), onopen: (u) => Adm.go(address('user', { id: u.id })), menu: (u) => [{ label: 'Open', icon: 'open', hint: 'Enter', run: () => Adm.go(address('user', { id: u.id })) }, null, ...actionsOf(u)], columns: [
      { key: 'name', label: 'Name', cell: (u) => toLink(address('user', { id: u.id }), u.name || 'No name'), server: () => set({ sort: 'name' }) },
      { key: 'email', label: 'E-mail', cell: (u) => u.email, server: () => set({ sort: 'email' }) },
      { key: 'state', label: 'State', cell: accountState },
      { key: 'college', label: 'College', low: true, cell: (u) => h('span.cut', { title: u.college || null }, u.college || '') },
      { key: 'sessions', label: 'Sessions', num: true, cell: (u) => num(u.activeSessions) },
      { key: 'requests', label: 'Requests, 7 d (no polling)', num: true, low: true, cell: (u) => num(u.requests7d) },
      { key: 'failed', label: 'Failed, 7 d', num: true, low: true, cell: (u) => h('span', { class: u.failed7d && 'warn' }, num(u.failed7d)) },
      { key: 'seen', label: 'Last seen', cell: (u) => time(u.lastSeenAt || u.lastRequestAt) },
      { key: 'joined', label: 'Joined', cell: (u) => time(u.createdAt), first: 'desc', server: (dir) => set({ sort: dir === 'asc' ? 'oldest' : '' }) }] });
    async function many(action, verb, text) {
      const chosen = grid.chosen(), ids = chosen.map((u) => u.id);
      if (ids.length > 100) { Adm.notify('Select at most 100 accounts at a time.', 'warn'); return; }
      const result = await ask({ title: `${verb} ${plural(ids.length, 'account')}?`, text: [text, h('p.dim', chosen.slice(0, 6).map((u) => u.email).join(', ') + (chosen.length > 6 ? ` and ${chosen.length - 6} more` : ''))], confirm: verb, danger: action === 'suspend', run: () => api('/users/bulk', { method: 'POST', body: { action, userIds: ids } }) });
      if (!result) return;
      grid.clear();
      if (result.done.length) Adm.done(`${plural(result.done.length, 'account')} ${{ suspend: 'suspended', activate: 'activated', sign_out: 'signed out' }[action]}.`); else Adm.refreshAll();
      if (result.failed.length) Adm.notify(`Not done for ${plural(result.failed.length, 'account')}: ${result.failed[0].message}`, 'bad');
    }
    return { every: 15,
      route(section, params) {
        const next = Object.fromEntries(FILTERS.filter((k) => params[k]).map((k) => [k, params[k]])), same = JSON.stringify(next) === JSON.stringify(this.asked);
        this.asked = next; filters = { ...next };
        const [key, dir] = sorts[filters.sort || 'newest'] || sorts.newest;
        grid.sort = { key, dir };
        if (!same) { pages.reset(); grid.clear(); }
        return !same;
      },
      load: () => pages.refresh(), arrived: (commit) => commit(),
      render() {
        const { total, matched } = pages.meta, filtered = FILTERS.some((k) => k !== 'sort' && filters[k]), count = grid.selected.size;
        return h('div.fill', { key: 'list' },
          h('div.tools', { key: 'tools' }, Adm.searchBox('Name, e-mail or college', filters.q || '', (q) => later({ q })),
            Adm.choice('State', filters.status || { true: 'verified', false: 'unverified' }[filters.verified], [['', 'Any'], ['active', 'Active'], ['suspended', 'Suspended'], ['verified', 'Verified'], ['unverified', 'Not verified']], (to) => { const verified = { verified: 'true', unverified: 'false' }[to] || ''; set({ status: verified ? '' : to, verified }); }),
            h('label.check', h('input', { type: 'checkbox', checked: filters.online === 'true', onchange: (e) => set({ online: e.target.checked ? 'true' : '' }) }), 'Online now'),
            h('label.pick', h('span', 'Joined'), h('input.ide-input', { type: 'date', value: day(filters.createdAfter), onchange: (e) => set({ createdAfter: e.target.value ? new Date(`${e.target.value}T00:00`).toISOString() : '' }) })),
            h('label.pick', h('span', 'to'), h('input.ide-input', { type: 'date', value: day(filters.createdBefore), onchange: (e) => set({ createdBefore: e.target.value ? new Date(`${e.target.value}T23:59:59`).toISOString() : '' }) })),
            filters.college && btn(`College: ${filters.college}`, { icon: 'close', kind: 'quiet', title: 'Remove this filter', onclick: () => set({ college: '' }) }),
            filtered && btn('Clear', { kind: 'quiet', onclick: () => tab.go('', {}, { replace: true }) }), filtered && btn('Save this filter', { icon: 'star', iconOnly: true, onclick: () => Adm.saveFilter('users', window.location.hash) }),
            h('span.tools-gap'), btn('Save these users as a CSV file', { icon: 'download', iconOnly: true, need: 'operate', onclick: () => act(() => Adm.download('/exports/users.csv', filters), (t) => t) }), btn('Add user', { icon: 'plus', need: 'operate', onclick: create })),
          count > 0 && h('div.picked', { key: 'picked' }, h('b', `${num(count)} selected`),
            btn('Sign out', { need: 'operate', onclick: () => many('sign_out', 'Sign out', 'Every browser they use has to sign in again.') }), btn('Suspend', { need: 'operate', onclick: () => many('suspend', 'Suspend', 'They are signed out and cannot sign in until you activate them again.') }), btn('Activate', { need: 'operate', onclick: () => many('activate', 'Activate', 'Suspended accounts can sign in again.') }), btn('Clear selection', { kind: 'quiet', onclick: () => { grid.clear(); tab.paint(); } })),
          grid.view({ fill: true, rows: pages.rows, loading: tab.loading, none: 'No user matches', hint: filtered && 'Try fewer filters.', foot: pages.rows && Adm.loadMore(pages.rows.length, matched ?? total, pages.next && (() => pages.grow(() => tab.paint())), pages.more, 'user') }));
      } };
  } });

  // ── One account ──────────────────────────────────────────────────
  Adm.kind('user', { area: 'users', label: 'User', icon: 'user', recent: true, create(tab) {
    let section = 'profile';
    const form = new Form(), id = tab.id, table = (options) => new Grid({ onchange: () => tab.paint(), ...options });
    const sessions = table({ label: 'Sessions', columns: [
      { key: 'seen', label: 'Last seen', cell: (s) => time(s.lastSeenAt) }, { key: 'device', label: 'Browser', wrap: true, cell: (s) => h('span', { title: s.userAgent }, browser(s.userAgent)) }, { key: 'ip', label: 'Address', cell: (s) => h('span.mono', s.ip || '') }, { key: 'from', label: 'Signed in', cell: (s) => time(s.createdAt) }, { key: 'to', label: 'Ends', low: true, cell: (s) => time(s.expiresAt) },
      { key: 'end', label: '', cell: (s) => btn('End', { need: 'operate', kind: 'quiet', onclick: () => act(() => api(at(id, `/sessions/${encodeURIComponent(s.id)}`), { method: 'DELETE' }), 'The session was ended.') }) }] });
    const hosted = table({ label: 'Exams they made', onopen: (e) => Adm.go(address('exam', { id: e.id })), columns: [{ key: 'title', label: 'Exam', cell: (e) => examLink(e.id, e.title) }, { key: 'id', label: 'Room', low: true, cell: (e) => h('span.mono', e.id) }, { key: 'status', label: 'State', cell: (e) => state(e.status) }, { key: 'made', label: 'Created', cell: (e) => time(e.createdAt) }] });
    const joined = table({ label: 'Exams they took', id: (e) => `${e.roomId}/${e.studentId}`, onopen: (e) => Adm.go(address('student', { id: `${e.roomId}~${e.studentId}` })), columns: [
      { key: 'room', label: 'Exam', cell: (e) => examLink(e.roomId) }, { key: 'name', label: 'Wrote as', cell: (e) => toLink(address('student', { id: `${e.roomId}~${e.studentId}` }), `${e.name}, ${e.rollNo}`) }, { key: 'score', label: 'Score', num: true, cell: (e) => num(e.score, 2) }, { key: 'answered', label: 'Answered', num: true, cell: (e) => num(e.answered) }, { key: 'state', label: 'State', cell: (e) => (e.kicked ? state('Removed', 'bad') : e.finished ? state('Submitted', 'off') : state('Not submitted', 'info')) }, { key: 'at', label: 'Joined', cell: (e) => time(e.joinedAt) }] });
    const meetings = table({ label: 'Meetings', onopen: (m) => Adm.go(address('meeting', { id: m.id })), columns: [{ key: 'title', label: 'Meeting', cell: (m) => toLink(address('meeting', { id: m.id }), m.title || m.id) }, { key: 'id', label: 'Room', cell: (m) => h('span.mono', m.id) }, { key: 'state', label: 'State', cell: (m) => (m.isOpen ? state('Open') : state('Closed')) }, { key: 'made', label: 'Created', cell: (m) => time(m.createdAt) }] });
    const jobs = table({ label: 'Runs', onopen: Adm.openJob, menu: Adm.jobMenu, columns: Adm.jobColumns().filter((c) => c.key !== 'owner') });
    const requests = table({ label: 'Requests', id: (r) => r.correlationId + r.at, columns: Adm.requestColumns().filter((c) => c.key !== 'who') });
    const signins = table({ label: 'Sign-ins', columns: [{ key: 'at', label: 'Time', cell: (e) => time(e.createdAt) }, { key: 'kind', label: 'What', cell: (e) => Adm.actionName(`auth.${e.kind}`) }, { key: 'ok', label: 'Result', cell: (e) => state(e.success ? 'Success' : 'Failed') }, { key: 'ip', label: 'Address', cell: (e) => h('span.mono', e.ip || '') }, { key: 'browser', label: 'Browser', low: true, cell: (e) => h('span', { title: e.userAgent }, browser(e.userAgent)) }, { key: 'why', label: 'Reason', low: true, cell: (e) => (e.reason ? Adm.plain(e.reason) : '') }] });
    const events = table({ label: 'Events', columns: Adm.eventColumns() });
    const save = async (draft) => { const body = {}; if ('name' in draft) body.name = draft.name.trim(); if ('college' in draft) body.college = draft.college.trim(); if ('emailVerified' in draft) body.emailVerified = !!draft.emailVerified; await api(at(id), { method: 'PATCH', body }); Adm.done('The account was saved.'); };

    return { every: 10, form, get title() { return this.data && (this.data.user.name || this.data.user.email); }, get dirty() { return form.dirty; },
      route(next) { const before = section; section = next || 'profile'; return section === 'events' && before !== section; },
      async load() {
        const [detail, log] = await Promise.all([api(at(id)), section === 'events' ? api(`/events${Adm.query({ target: id, limit: 100 })}`) : null]);
        return { ...detail, log: log ? log.items : this.data && this.data.log };
      },
      arrived(d) { Adm.meet(id, d.user); form.sync({ name: d.user.name || '', college: d.user.college || '', emailVerified: !!d.user.emailVerified }); },
      render() {
        const d = this.data, u = { ...d.user, id, activeSessions: d.activeSessions }, a = d.activity;
        const more = Object.entries(d.user).filter(([k, v]) => !['_id', 'name', 'email', 'college', 'emailVerified', 'status', 'createdAt', 'updatedAt', 'providers', 'avatar', 'cover'].includes(k) && !Adm.isBlank(v));
        const body = {
          profile: () => [
            part('Account', { key: 'edit' }, form.view([
              { key: 'name', label: 'Full name', required: true, maxlength: 200, help: 'Shown to everyone they meet or write an exam for.' }, { key: 'college', label: 'College', required: true, maxlength: 300 },
              { key: 'emailVerified', label: 'E-mail verified', kind: 'bool', on: 'Verified', offLabel: 'Not verified', help: 'An unverified person cannot sign in. Switching this off signs them out everywhere.' }], { need: 'operate', save, onchange: () => tab.paint() })),
            part('Details', { key: 'facts' }, facts([['E-mail', copyable(u.email)], ['Account ID', copyable(id)], ['State', accountState(u)], ['Joined', exact(u.createdAt)], ['Last changed', exact(u.updatedAt)], ['Signs in with', (u.providers || []).map((p) => PROVIDERS[p] || p).join(', ')], ['Open sessions', num(d.activeSessions)], ['Requests, 7 days', num(a.totals.requests7d), `${num(a.totals.failed7d)} failed. Pages refreshing by themselves are not counted.`],
              ...more.map(([k, v]) => [Adm.words(k), typeof v === 'object' ? h('span.mono.break', JSON.stringify(v)) : String(v)])]))],
          sessions: () => part('Sessions', { hint: 'Browsers where this person is signed in.', tools: btn('End all', { need: 'operate', off: !d.sessions.length && 'No session is open', onclick: () => signOut(u) }) }, sessions.view({ rows: d.sessions, none: 'Not signed in anywhere' })),
          exams: () => [part('Made as mentor', {}, hosted.view({ rows: d.examsHosted, none: 'No exam made' })), part('Taken as student', {}, joined.view({ rows: d.examsJoined, none: 'No exam taken' }))],
          meetings: () => part('Meetings they own', {}, meetings.view({ rows: d.meetingsHosted, none: 'No meeting' })),
          runs: () => part('Latest runs', {}, jobs.view({ rows: d.jobs, none: 'No runs' })),
          requests: () => part('Latest requests', { tools: toLink(address('requests', { section: 'all', params: { userId: id } }), 'Open in Requests') }, requests.view({ rows: a.recent, none: 'No requests' })),
          signins: () => part('Sign-ins and password changes', {}, signins.view({ rows: d.authEvents, none: 'No sign-ins recorded' })),
          events: () => part('Changes and events about this account', {}, events.view({ rows: d.log, loading: !d.log, none: 'No events' })),
        };
        return Adm.record({ tab, title: u.name || u.email, sub: u.email, status: accountState(u), section, sections: [['profile', 'Profile'], ['sessions', 'Sessions', d.sessions.length], ['exams', 'Exams', d.examsHosted.length + d.examsJoined.length], ['meetings', 'Meetings', d.meetingsHosted.length], ['runs', 'Runs', d.jobs.length], ['requests', 'Requests'], ['signins', 'Sign-ins'], ['events', 'Events']],
          actions: [btn('Send reset link', { icon: 'mail', need: 'operate', off: u.status === 'suspended' && 'The account is suspended', onclick: () => sendReset(u) }), u.status === 'suspended' ? btn('Activate', { icon: 'check', need: 'operate', onclick: () => activate(u) }) : btn('Suspend', { icon: 'stop', need: 'operate', onclick: () => suspend(u) }), btn('More actions', { icon: 'more', iconOnly: true, onclick: (e) => Adm.menu(actionsOf(u), e.currentTarget) })] }, (body[section] || body.profile)());
      } };
  } });
  // "Chrome 131 on Windows" out of a user agent
  function browser(agent) {
    const text = String(agent || ''), name = /(Edg|OPR|Firefox|Chrome|Version)\/(\d+)/.exec(text), system = /Windows|Android|iPhone|iPad|Mac OS X|CrOS|Linux/.exec(text);
    if (!name) return text || 'Unknown';
    return `${{ Edg: 'Edge', OPR: 'Opera', Version: 'Safari' }[name[1]] || name[1]} ${name[2]}${system ? ` on ${{ 'Mac OS X': 'macOS', CrOS: 'ChromeOS' }[system[0]] || system[0]}` : ''}`;
  }

  const places = () => [{ label: 'Everyone', hash: address('users'), icon: 'users' }, { label: 'Online now', hash: address('users', { params: { online: 'true' } }), icon: 'user' }, { label: 'Suspended', hash: address('users', { params: { status: 'suspended' } }), icon: 'lock' }, { label: 'Not verified', hash: address('users', { params: { verified: 'false' } }), icon: 'mail' }, { label: 'Joined today', hash: address('users', { params: { createdAfter: daysAgo(0) } }), icon: 'plus' }, { label: 'Joined in 7 days', hash: address('users', { params: { createdAfter: daysAgo(7) } }), icon: 'clock' }];
  Adm.area({ key: 'users', label: 'Users', icon: 'users', places, tools: () => btn('Add a user', { icon: 'plus', iconOnly: true, need: 'operate', onclick: create }), explorer: () => [{ title: 'Filters', items: places() }, Adm.savedGroup('users')] });
})();
