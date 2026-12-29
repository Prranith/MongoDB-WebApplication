// ═══════════════════════════════════════════════════════════════════
// ADMIN CONSOLE: queue, jobs and requests
// ═══════════════════════════════════════════════════════════════════
(() => {
  const { h, api, btn, num, time, exact, ms, percent, span, plural, address, part, facts, copyable, examLink, ownerOf, jobKind, jobState, Grid, Pages, Form, ask, act, chart, meter, toLink } = Adm;

  // ── Queue ────────────────────────────────────────────────────────
  const KINDS = [['', 'Every kind'], ['execution.run', 'Workspace runs'], ['exam.run', 'Exam runs'], ['exam.grade', 'Exam submissions']];
  const STATES = [['', 'All'], ['queued', 'Waiting'], ['running', 'Running'], ['failed', 'Failed'], ['done', 'Done'], ['superseded', 'Replaced']];
  const drain = () => act(() => api('/queue/drain', { method: 'POST' }), (r) => (r.ran ? `Ran ${plural(r.ran, 'waiting job')}.` : 'No job was waiting.'));
  const everyJob = async (action) => {
    const retry = action === 'retry';
    const r = await ask({ title: retry ? 'Run failed jobs again?' : 'Cancel waiting jobs?', text: retry ? 'Failed jobs join the end of the queue. Exam submissions are graded again, but never replace an answer the student handed in later.' : 'Jobs that have not started are dropped. The person who asked sees an error and has to run again.', confirm: retry ? 'Run again' : 'Cancel jobs', danger: !retry, fields: [{ key: 'kind', label: 'Which', kind: 'select', options: KINDS, value: '' }, { key: 'limit', label: 'At most', kind: 'number', unit: 'jobs', min: 1, max: 500, value: 100 }],
      run: (v) => api('/jobs/bulk', { method: 'POST', body: { action, kind: v.kind, limit: Number(v.limit) } }) });
    if (r) Adm.done(r.count ? `${plural(r.count, 'job')} ${retry ? 'will run again' : 'cancelled'}.` : retry ? 'No failed job was found.' : 'No job was waiting.');
  };
  const purge = async () => {
    const r = await ask({ title: 'Delete finished jobs', text: 'Their programs, output and timings are erased. Exam answers and scores stay. This cannot be undone.', confirm: 'Delete jobs', danger: true, fields: [{ key: 'hours', label: 'Finished more than', kind: 'number', unit: 'hours ago', min: 0, max: 8760, value: 24 }, { key: 'done', label: 'Done jobs', kind: 'bool', value: true, on: 'Delete', offLabel: 'Keep' }, { key: 'superseded', label: 'Replaced jobs', kind: 'bool', value: true, on: 'Delete', offLabel: 'Keep' }, { key: 'failed', label: 'Failed jobs', kind: 'bool', value: false, on: 'Delete', offLabel: 'Keep' }],
      run: (v) => { const states = ['done', 'superseded', 'failed'].filter((s) => v[s]); if (!states.length) throw new Error('Choose at least one kind of job to delete.'); return api('/jobs/purge', { method: 'POST', body: { olderThanHours: Number(v.hours), states } }); } });
    if (r) Adm.done(r.purged ? `${plural(r.purged, 'job')} deleted.` : 'No finished job was old enough.');
  };
  Adm.command({ label: 'Run waiting jobs now', icon: 'play', need: 'operate', run: drain });
  Adm.command({ label: 'Run failed jobs again', icon: 'refresh', need: 'operate', run: () => everyJob('retry') });
  Adm.command({ label: 'Cancel waiting jobs', icon: 'stop', need: 'operate', run: () => everyJob('cancel') });
  Adm.command({ label: 'Delete finished jobs', icon: 'trash', need: 'administer', run: purge });

  Adm.kind('queue', { single: true, area: 'queue', label: 'Queue', icon: 'queue', create(tab) {
    let section = 'jobs', status = '';
    const form = new Form(), pages = new Pages(async (limit, before) => { const d = await api(`/queue${Adm.query({ status, limit, before, window: 60 })}`); d.jobs.forEach((j) => String(j.owner).startsWith('user:') && Adm.meet(j.owner.slice(5), j.user)); return { items: d.jobs, next: d.hasMore ? d.nextBefore : null, meta: d }; }, { size: 50, most: 200 });
    const grid = new Grid({ label: 'Jobs', bulk: true, onchange: () => tab.paint(), onopen: Adm.openJob, menu: Adm.jobMenu, columns: Adm.jobColumns() }), work = new Grid({ label: 'Work by kind', onchange: () => tab.paint(), columns: Adm.workColumns });
    const many = async (action) => {
      const ids = grid.chosen().map((j) => j.id);
      if (ids.length > 100) { Adm.notify('Select at most 100 jobs at a time.', 'warn'); return; }
      const r = await act(() => api('/jobs/bulk', { method: 'POST', body: { action, ids } }), (x) => x.done.length > 0 && `${plural(x.done.length, 'job')} ${action === 'retry' ? 'will run again' : 'cancelled'}.`);
      if (r && r.failed.length) Adm.notify(`${plural(r.failed.length, 'job')} not changed: ${r.failed[0].message}`, 'warn');
      grid.clear(); tab.paint();
    };
    const save = async (draft) => {
      const body = Object.fromEntries(Object.entries(draft).map(([k, v]) => [k, k === 'enabled' ? !!v : Number(v)]));
      if (body.enabled === false && !(await ask({ title: 'Turn the queue off?', text: 'Every run starts at once, with no limit on how many run together. A busy exam can then overload the servers.', confirm: 'Turn off', danger: true, run: async () => true }))) throw new Error('The queue was left on.');
      await api('/queue/settings', { method: 'POST', body });
      Adm.done('The queue settings were saved. Every server follows within 10 seconds.');
    };
    return { every: 5, form, get dirty() { return form.dirty; },
      route(next, params) { const to = next || 'jobs', wanted = params.status || '', moved = wanted !== status; section = to; status = wanted; if (moved) { pages.reset(); grid.clear(); } return moved; },
      async load() { const [commit, settings] = await Promise.all([pages.refresh(), section === 'settings' || !this.data ? api('/queue/settings') : null]); return { commit, settings: settings || this.data.settings }; },
      arrived(d) { d.commit(); const s = d.settings.settings; form.sync({ slots: s.slots, leaseSeconds: s.leaseSeconds, maxAttempts: s.maxAttempts, enabled: s.enabled }); },
      render() {
        const q = pages.meta.stats || {}, { settings: s, limits } = this.data.settings, bound = (k) => ({ min: limits[k][0], max: limits[k][1] }), count = grid.selected.size, waiting = q.queued || 0, set = (k) => s.source && s.source[k] !== 'default';
        const line = h('div.facts-line', { key: 'line' }, h('span', h('b', `${num(q.runningNow)} of ${num(q.slots)}`), ' slots busy ', meter(q.slots ? q.runningNow / q.slots : 0, q.runningNow >= q.slots && waiting ? 'warn' : '')), h('span', h('b', num(waiting)), ' waiting', q.oldestWaitingSeconds ? `, the oldest for ${span(q.oldestWaitingSeconds)}` : ''), h('span', h('b', num(q.finishedInWindow)), ' finished in the last hour'), h('span', h('b', num((q.byStatus || {}).failed || 0)), ' failed and kept'), !s.enabled && h('span.warn', 'The queue is off'));
        const body = {
          jobs: () => h('div.fill.fill-in', h('div.tools', Adm.choice('Show', status, STATES, (v) => tab.go('jobs', { status: v }, { replace: true })), h('span.tools-gap'), btn('Run waiting now', { icon: 'play', need: 'operate', onclick: drain }), btn('More', { icon: 'more', iconOnly: true, onclick: (e) => Adm.menu([{ label: 'Run failed jobs again…', icon: 'refresh', need: 'operate', run: () => everyJob('retry') }, { label: 'Cancel waiting jobs…', icon: 'stop', danger: true, need: 'operate', run: () => everyJob('cancel') }, null, { label: 'Delete finished jobs…', icon: 'trash', danger: true, need: 'administer', run: purge }], e.currentTarget) })),
            count > 0 && h('div.picked', { key: 'picked' }, h('b', `${num(count)} selected`), btn('Run again', { need: 'operate', onclick: () => many('retry') }), btn('Cancel', { need: 'operate', onclick: () => many('cancel') }), btn('Clear selection', { kind: 'quiet', onclick: () => { grid.clear(); tab.paint(); } })),
            grid.view({ fill: true, rows: pages.rows, loading: tab.loading, none: status ? 'No job in this state' : 'Nothing has run yet', hint: 'Finished jobs are kept for 3 days.', foot: pages.rows && Adm.loadMore(pages.rows.length, null, pages.next && (() => pages.grow(() => tab.paint())), pages.more, 'job') })),
          numbers: () => part('By kind of work', { hint: 'Waiting and running now, and what finished in the last hour.' }, work.view({ rows: Adm.workRows(q), none: 'Nothing ran in the last hour' })),
          settings: () => part('Queue settings', { hint: 'Every server follows within 10 seconds.', tools: btn('Back to defaults', { need: 'operate', off: !['slots', 'leaseSeconds', 'maxAttempts', 'enabled'].some(set) && 'These are the defaults', onclick: async () => { const ok = await ask({ title: 'Use the default queue settings?', text: 'Slots, time per try, tries and the switch go back to what the deployment sets.', confirm: 'Use defaults', run: async () => { await api('/queue/settings', { method: 'POST', body: { slots: null, leaseSeconds: null, maxAttempts: null, enabled: null } }); return true; } }); if (ok) { form.discard(); Adm.done('The queue uses the defaults.'); } } }) }, form.view([
            { key: 'slots', label: 'Runs at once', kind: 'number', ...bound('slots'), help: `Across all servers. More slots shorten the wait but share the same machines.${set('slots') ? '' : ' Default.'}` }, { key: 'leaseSeconds', label: 'Time per try', kind: 'number', unit: 's', ...bound('leaseSeconds'), help: `A run that says nothing for this long is taken over by another server.${set('leaseSeconds') ? '' : ' Default.'}` },
            { key: 'maxAttempts', label: 'Tries', kind: 'number', ...bound('maxAttempts'), help: `After this many the job fails.${set('maxAttempts') ? '' : ' Default.'}` }, { key: 'enabled', label: 'Queue', kind: 'bool', help: 'Off: every run starts at once, with no limit.' }], { need: 'operate', save, onchange: () => tab.paint() }), s.updatedBy && h('p.dim', 'Last changed by ', s.updatedBy, ' ', time(s.updatedAt), '.')),
        };
        return h('div.fill', { key: 'queue' }, line, Adm.sectionBar(tab, [['jobs', 'Jobs'], ['numbers', 'By kind'], ['settings', 'Settings']], section), h('div.rec-body', { key: section }, (body[section] || body.jobs)()));
      } };
  } });

  Adm.kind('job', { area: 'queue', label: 'Job', icon: 'queue', recent: true, create(tab) {
    return { every: 5, get title() { const j = this.data && this.data.job; return j && `${jobKind(j.kind)} ${j.id.slice(-6)}`; }, load: () => api(`/jobs/${encodeURIComponent(tab.id)}`), render() {
      const { job: j, result: r } = this.data, p = j.payload || {}, inner = p.body || {}, program = p.source || p.code || p.query || inner.source || inner.code || inner.query, input = p.stdin || inner.stdin || (p.stdins || []).join('\n'), language = (j.meta || {}).language || p.language || inner.language;
      const output = r && [r.stdout, r.output].find((t) => t), wrong = j.error || j.lastError || (r && r.stderr);
      return Adm.record({ tab, title: `${jobKind(j.kind)}${language ? ` in ${Adm.LANGUAGES[language] || language}` : ''}`, sub: h('span.mono', j.id), status: jobState(j.status), actions: [btn('Run again', { icon: 'refresh', need: 'operate', off: !['failed', 'superseded'].includes(j.status) && 'Only for a failed or replaced job', onclick: () => Adm.retryJob(j) }), btn('Cancel', { icon: 'stop', need: 'operate', off: j.status !== 'queued' && 'Only while it waits', onclick: () => Adm.cancelJob(j) })] },
        part('Details', { key: 'facts' }, facts([['For', ownerOf(j), j.user && j.user.email], (j.meta || {}).roomId && ['Exam', examLink(j.meta.roomId), j.meta.studentId && h('a.lnk', { href: address('student', { id: `${j.meta.roomId}~${j.meta.studentId}` }) }, 'The student')], ['Asked for', exact(j.createdAt)], ['Waited', ms(j.waitMs)], ['Ran', ms(j.runMs), j.startedAt ? `from ${exact(j.startedAt)}` : ''], ['Finished', exact(j.finishedAt)], ['Tries', num(j.attempts)], j.supersededBy && ['Replaced by', toLink(address('job', { id: j.supersededBy }), j.supersededBy)], ['Server', j.worker && h('span.mono', j.worker)], ['Kept until', exact(j.expireAt)]])),
        wrong && part('Problem', { key: 'problem' }, Adm.codeBlock(wrong)), program && part('Program', { key: 'program' }, Adm.codeBlock(program)), input && part('Input', { key: 'input' }, Adm.codeBlock(input)), output && output !== wrong && part('Output', { key: 'output' }, Adm.codeBlock(output)),
        r && part('Stored result', { key: 'result' }, Adm.jsonBlock(r)), !program && Object.keys(p).length > 0 && part('Request', { key: 'payload' }, Adm.jsonBlock(p)));
    } };
  } });

  // ── Requests and failures ────────────────────────────────────────
  Adm.kind('requests', { single: true, area: 'requests', label: 'Requests', icon: 'requests', create(tab) {
    let section = 'failed', f = {}, open = null, typing = 0;
    const query = () => ({ status: f.status, path: f.path, userId: f.userId, hours: f.hours || 24, window: 60 });
    const failed = new Pages(async (limit, before) => { const d = await api(`/requests${Adm.query({ ...query(), limit, before })}`); d.failures.items.forEach((r) => Adm.meet(r.userId, r)); return { items: d.failures.items, next: d.failures.nextBefore, meta: d }; }, { size: 100, most: 500, id: (r) => `${r.correlationId}${r.at}${r.path}` });
    const all = new Pages(async (limit, before) => { const d = await api(`/requests/log${Adm.query({ userId: f.userId, minStatus: { '4xx': 400, '5xx': 500 }[f.status], limit, before })}`); d.items.forEach((r) => Adm.meet(r.userId, r)); return { items: d.items, next: d.nextBefore }; }, { size: 100, most: 500 });
    const pick = (r) => { open = r; tab.paint(); }, shut = () => { open = null; tab.paint(); };
    const log = new Grid({ label: 'Requests', id: (r) => `${r.correlationId}${r.at}${r.path}`, onchange: () => tab.paint(), onopen: pick, columns: Adm.requestColumns(), active: () => open && `${open.correlationId}${open.at}${open.path}` });
    log.onescape = shut;
    const make = (label, columns, more) => new Grid({ label, columns, onchange: () => tab.paint(), ...more });
    const byUser = make('Failed requests by person', [{ key: 'who', label: 'Who', cell: (u) => (u.userId ? Adm.person(u.userId, u) : h('span.dim', 'Not signed in')) }, { key: 'email', label: 'E-mail', low: true, rest: true, cell: (u) => h('span', { title: u.email }, u.email) }, { key: 'n', label: 'Failed', num: true, cell: (u) => num(u.count), sort: (u) => u.count }, { key: 's', label: 'By the server', num: true, cell: (u) => h('span', { class: u.serverErrors && 'bad' }, num(u.serverErrors)), sort: (u) => u.serverErrors }, { key: 'last', label: 'Last', cell: (u) => time(u.last), sort: (u) => Date.parse(u.last) }], { id: (u) => u.userId || 'nobody', onopen: (u) => u.userId && Adm.go(address('requests', { section: 'failed', params: { userId: u.userId } })) });
    // 503 is also the answer of a switched-off feature, which the list of server errors leaves out.
    const byRoute = make('Failed requests by address', [{ key: 'route', label: 'Request', rest: true, cell: (r) => h('span.mono.cut', { title: r.route }, r.route), sort: (r) => r.route }, { key: 'status', label: 'Status', cell: (r) => Adm.httpStatus(r.status), sort: (r) => r.status }, { key: 'n', label: 'Count', num: true, cell: (r) => num(r.count), sort: (r) => r.count }, { key: 'last', label: 'Last', cell: (r) => time(r.last), sort: (r) => Date.parse(r.last) }], { id: (r) => `${r.status} ${r.route}`, onopen: (r) => Adm.go(address('requests', { section: 'failed', params: { path: r.route.split('<')[0], status: r.status === 503 ? '' : r.status >= 500 ? '5xx' : '4xx' } })) });
    const busiest = make('Busiest requests', Adm.routeColumns, { id: (r) => r.route, sort: { key: 'count', dir: 'desc' } }), slowest = make('Slowest requests', Adm.routeColumns, { id: (r) => r.route, sort: { key: 'p95', dir: 'desc' } });
    const set = (changes) => tab.go(section, { ...f, ...changes }, { replace: true });
    return { every: 5,
      route(next, params) { const to = next || 'failed', key = JSON.stringify([to === 'all', params]), moved = key !== this.asked; this.asked = key; if (to !== section || moved) open = null; section = to; f = { ...params }; if (moved) { failed.reset(); all.reset(); } return moved; },
      async load() { return Promise.all([section === 'all' ? all.refresh() : failed.refresh()]); }, arrived: ([commit]) => commit(),
      render() {
        const list = section === 'all' ? all : failed, d = failed.meta, s = d.summary || {}, reported = d.failures || {}, tl = s.timeline || [], who = f.userId && (Adm.people.get(f.userId) || { name: f.userId });
        const table = () => h('div.split', { class: open && 'has-side' }, h('div.fill.fill-in', h('div.tools', section === 'failed' && Adm.choice('In the last', f.hours || '24', [['1', 'Hour'], ['6', '6 hours'], ['24', '24 hours'], ['72', '3 days'], ['168', '7 days']], (hours) => set({ hours: hours === '24' ? '' : hours })),
          Adm.choice('Status', f.status, [['', section === 'all' ? 'Any' : 'Any failure'], ['4xx', section === 'all' ? 'Failed (400 and up)' : 'Refused (4xx)'], ['5xx', 'Server error (5xx)']], (status) => set({ status })), section === 'failed' && Adm.searchBox('Address contains', f.path || '', (path) => { f.path = path; tab.paint(); clearTimeout(typing); typing = setTimeout(() => set({}), 300); }),
          who && btn(`Person: ${who.name || who.email}`, { icon: 'close', kind: 'quiet', title: 'Remove this filter', onclick: () => set({ userId: '' }) }), h('span.tools-gap'),
          btn('Export', { icon: 'download', kind: 'quiet', need: 'operate', title: 'Save as a CSV file, up to 10,000 rows. The period is not applied.', onclick: () => act(() => Adm.download('/exports/requests.csv', { subject: f.userId ? `user:${f.userId}` : '', path: section === 'failed' ? f.path : '', minStatus: { '4xx': 400, '5xx': 500 }[f.status] || (section === 'failed' ? 400 : '') }), (t) => t) })),
        log.view({ fill: true, rows: list.rows, loading: tab.loading, none: section === 'all' ? 'No requests recorded' : 'No failed requests here', foot: list.rows && Adm.loadMore(list.rows.length, null, list.next && (() => list.grow(() => tab.paint())), list.more, 'request') })), open && Adm.inspector('Request', shut, Adm.requestDetail(open)));
        const body = { failed: table, all: table,
          groups: () => h('div.halves', part('By person', { hint: 'Last 24 hours.' }, byUser.view({ rows: reported.byUser, loading: !d.failures, none: 'Nobody had a failed request' })), part('By address', { hint: 'Last 24 hours.' }, byRoute.view({ rows: reported.byRoute, loading: !d.failures, none: 'No failed requests' }))),
          traffic: () => (d.summary ? [part('Last hour', { key: 'traffic' }, s.available === false ? Adm.empty('No requests recorded yet') : [h('div.charts', chart(tl, { key: 'requests', label: 'Requests per minute' }), chart(tl, { key: 'errors', label: 'Refused or failed', tone: 'warn' }), chart(tl, { key: 'avg', label: 'Average answer', format: ms }), chart(tl, { key: 'p95', label: 'Slowest 5% take', format: ms })),
            facts([['Requests', num(s.requests), `${num(s.requestsPerMinute, 1)} per minute`], ['People', num(s.activeUsers)], ['Failed or refused', percent(s.errorRate), `${num(s.errors)}, of which ${num(s.serverErrors)} by the server`], ['Answer time', ms(s.avgMs), `half within ${ms(s.p50Ms)}, 95% within ${ms(s.p95Ms)}, 99% within ${ms(s.p99Ms)}`], ['Status codes', h('span.codes', Object.entries(s.statuses || {}).sort().map(([c, n]) => h('span', Adm.httpStatus(Number(c) || 0), ` ${num(n)}`)))]])]),
          part('Busiest', { key: 'busy' }, busiest.view({ rows: s.routes, none: 'No requests' })), part('Slowest', { key: 'slow' }, slowest.view({ rows: s.slowest, none: 'No requests' }))] : Adm.skeleton()) };
        return h('div.fill', { key: 'requests' }, Adm.sectionBar(tab, [['failed', 'Failed'], ['all', 'All'], ['groups', 'Who and where'], ['traffic', 'Traffic']], section), h('div.rec-body', { key: section }, (body[section] || body.failed)()));
      } };
  } });

  const queuePlaces = () => [...STATES.map(([v, label]) => ({ label: v ? label : 'All jobs', icon: { queued: 'clock', running: 'play', failed: 'error', done: 'check', superseded: 'refresh' }[v] || 'queue', hash: address('queue', { section: v ? 'jobs' : '', params: { status: v } }) })), { label: 'By kind', icon: 'overview', hash: address('queue', { section: 'numbers' }) }, { label: 'Settings', icon: 'settings', hash: address('queue', { section: 'settings' }) }];
  Adm.area({ key: 'queue', label: 'Queue', icon: 'queue', places: queuePlaces, flag: () => { const q = Adm.pulse && Adm.pulse.queue; return q && (!q.enabled || q.oldestWaitingSeconds > 30) ? { tone: 'warn', text: q.enabled ? 'runs are waiting' : 'off' } : null; }, explorer: () => { const places = queuePlaces(); return [{ title: 'Jobs', items: places.slice(0, 6) }, { title: 'Queue', items: places.slice(6) }]; } });
  const requestPlaces = () => [['Failed, 24 hours', 'failed', {}, 'warn'], ['Server errors', 'failed', { status: '5xx' }, 'error'], ['Failed, last hour', 'failed', { hours: 1 }, 'clock'], ['Rate-limited or refused', 'failed', { status: '4xx' }, 'limits'], ['All requests', 'all', {}, 'requests'], ['Who and where', 'groups', {}, 'users'], ['Traffic', 'traffic', {}, 'overview']].map(([label, section, params, icon]) => ({ label, icon, hash: address('requests', { section, params }) }));
  Adm.area({ key: 'requests', label: 'Requests', icon: 'requests', places: requestPlaces, flag: () => { const live = Adm.slow.live; return live && live.requests && live.requests.serverErrors ? { tone: 'bad', text: 'server errors' } : null; }, explorer: () => { const p = requestPlaces(); return [{ title: 'Failures', items: p.slice(0, 4) }, { title: 'Traffic', items: p.slice(4) }]; } });
})();
