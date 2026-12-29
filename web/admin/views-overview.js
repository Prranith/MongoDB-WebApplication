// ═══════════════════════════════════════════════════════════════════
// ADMIN CONSOLE: overview
// ═══════════════════════════════════════════════════════════════════
// The control room: what needs attention first, then traffic, servers, databases, rooms and runs.
// Fed by GET /pulse (shared with the status bar) and GET /live (the last hour of traffic).
(() => {
  const { h, api, state, toLink, code, num, ms, percent, bytes, span, time, plural, meter, chart, address, examLink, person, part, facts, icon, jobKind, NONE } = Adm;

  const PROJECTS = { core: 'Core: accounts, admin', exam: 'Exams', engine: 'Code runs and grading', collab: 'Meetings', app: 'CodeLeaf server' };
  const minutesLeft = (e) => (e.timed && e.durationMinutes && e.startedAt ? Math.round((Date.parse(e.startedAt) + e.durationMinutes * 60000 - Date.now()) / 60000) : null);

  // Each problem: what is wrong, what it means, where to act.
  function problems(p, slow) {
    const out = [], add = (tone, text, hint, hash, action) => out.push({ tone, text, hint, hash, action });
    const limits = slow.limits && slow.limits.load;
    if (p.platform) {
      if (p.platform.maintenance) add('bad', 'Maintenance is on', 'Students and mentors see the maintenance message.', address('features'), 'Features');
      if (p.platform.disabledFeatures.length) add('warn', `Switched off: ${Adm.switchedOff(p.platform).join(', ')}`, 'People who use these are told they are paused.', address('features'), 'Features');
    }
    (p.clusters || []).filter((c) => c.status === 'down').forEach((c) => add('bad', `Database cluster ${c.name} does not answer`, c.detail || 'Whatever keeps its data there cannot work.', address('services'), 'Services'));
    (p.clusters || []).filter((c) => c.usedPercent >= 80).forEach((c) => add(c.usedPercent >= 95 ? 'bad' : 'warn', `Database cluster ${c.name} is ${percent(c.usedPercent, 0)} full`, `${bytes(c.usedBytes)} of ${bytes(c.limitBytes)}. Writes stop when it is full.`, address('services', { section: 'data' }), 'Storage'));
    (p.projects || []).filter((s) => s.status === 'degraded').forEach((s) => add('bad', `${PROJECTS[s.project] || s.project} is failing`, `${percent(s.serverErrorPercent)} of its answers in the last 5 minutes were server errors.`, address('requests', { section: 'failed', params: { status: '5xx' } }), 'Failures'));
    if (p.traffic && p.traffic.serverErrors) add('bad', `${plural(p.traffic.serverErrors, 'server error')} in the last 5 minutes`, `Of ${plural(p.traffic.requests, 'request')}.`, address('requests', { section: 'failed', params: { status: '5xx' } }), 'Failures');
    if (p.traffic && p.traffic.requests >= 20 && p.traffic.failurePercent >= 25) add('warn', `${percent(p.traffic.failurePercent, 0)} of requests were refused or failed in the last 5 minutes`, 'Wrong passwords, missing rooms, rate limits and paused features count as well.', address('requests', { section: 'failed' }), 'Failures');
    if (p.queue && !p.queue.enabled) add('warn', 'The run queue is off', 'Every run starts at once, with no limit.', address('queue', { section: 'settings' }), 'Queue settings');
    if (p.queue && p.queue.oldestWaitingSeconds > 30) add(p.queue.oldestWaitingSeconds > 120 ? 'bad' : 'warn', `A run has waited ${span(p.queue.oldestWaitingSeconds)}`, `${num(p.queue.queued)} are waiting for ${plural(p.queue.slots, 'slot')}.`, address('queue'), 'Queue');
    if (p.traffic && p.traffic.rateLimited) add('info', `${plural(p.traffic.rateLimited, 'request')} rate-limited in the last 5 minutes`, limits && limits.multiplier < 1 ? 'Limits are tighter than set because the platform is busy.' : 'Someone is going faster than the limits allow.', address('limits', { section: 'blocked' }), 'Rate limits');
    ['projects', 'clusters', 'exams', 'meetings', 'traffic', 'queue'].filter((k) => p[k] === null).forEach((k) => add('warn', `The state of the ${k === 'projects' ? 'servers' : k} could not be read`, 'It is tried again in a few seconds.'));
    return out.sort((a, b) => ['bad', 'warn', 'info'].indexOf(a.tone) - ['bad', 'warn', 'info'].indexOf(b.tone));
  }

  Adm.kind('overview', { single: true, area: 'overview', label: 'Overview', icon: 'overview', create(tab) {
    const grid = (options) => new Adm.Grid({ onchange: () => tab.paint(), ...options });
    const servers = grid({ label: 'Servers', id: (r) => r.project, onopen: () => Adm.go(address('services')), columns: [
      { key: 'name', label: 'Server', cell: (s) => PROJECTS[s.project] || s.project },
      { key: 'state', label: 'State', cell: (s) => state(s.status, s.status === 'idle' ? 'off' : undefined) },
      { key: 'instances', label: 'Running', num: true, cell: (s) => num(s.instances) },
      { key: 'served', label: 'Answered', num: true, cell: (s) => num(s.requestsServed) },
      { key: 'errors', label: 'Errors', num: true, cell: (s) => h('span', { class: s.serverErrors && 'bad' }, num(s.serverErrors)) },
      { key: 'avg', label: 'Average', num: true, cell: (s) => ms(s.avgMs) },
      { key: 'memory', label: 'Memory', num: true, low: true, cell: (s) => bytes(s.maxMemoryBytes) },
      { key: 'cpu', label: 'CPU', num: true, low: true, cell: (s) => percent(s.maxCpuPercent, 0) },
      { key: 'seen', label: 'Last seen', low: true, cell: (s) => time(s.lastSeenAt) }] });
    const clusters = grid({ label: 'Database clusters', id: (r) => r.name, onopen: () => Adm.go(address('services', { section: 'data' })), columns: [
      { key: 'name', label: 'Cluster', cell: (c) => c.name },
      { key: 'state', label: 'State', cell: (c) => (c.status === 'memory' ? state('In memory', 'info') : state(c.status)) },
      { key: 'ping', label: 'Answers in', num: true, cell: (c) => ms(c.pingMs) },
      { key: 'used', label: 'Used', cell: (c) => (c.usedPercent === null ? h('span.dim', c.usedBytes === null ? 'Not measured' : bytes(c.usedBytes)) : h('span.used', meter(c.usedPercent / 100, c.usedPercent >= 95 ? 'bad' : c.usedPercent >= 80 ? 'warn' : ''), `${bytes(c.usedBytes)} of ${bytes(c.limitBytes)}`)) },
      { key: 'data', label: 'Databases', low: true, cell: (c) => h('span.cut.dim', (c.databases || []).map((d) => d.name.replace('codeleaf_', '')).join(', ') || NONE) }] });
    const exams = grid({ label: 'Live exams', id: (r) => r.roomId, onopen: (e) => Adm.go(address('exam', { id: e.roomId })), columns: [
      { key: 'title', label: 'Exam', cell: (e) => examLink(e.roomId, e.title) }, { key: 'mentor', label: 'Mentor', cell: (e) => person(e.mentorId, e.mentor) },
      { key: 'people', label: 'Students', num: true, cell: (e) => num(e.participantCount) }, { key: 'started', label: 'Started', cell: (e) => time(e.startedAt) },
      { key: 'left', label: 'Time left', num: true, cell: (e) => { const left = minutesLeft(e); return left === null ? h('span.dim', 'No limit') : left <= 0 ? 'Ending' : `${num(left)} min`; } }] });
    const meetings = grid({ label: 'Open meetings', id: (r) => r.roomId, onopen: (m) => Adm.go(address('meeting', { id: m.roomId })), columns: [
      { key: 'title', label: 'Meeting', cell: (m) => toLink(address('meeting', { id: m.roomId }), m.title || m.roomId) }, { key: 'owner', label: 'Owner', cell: (m) => person(m.ownerAccountId, m.owner) },
      { key: 'people', label: 'People', num: true, cell: (m) => num(m.participantCount) }, { key: 'opened', label: 'Opened', cell: (m) => time(m.createdAt) }, { key: 'active', label: 'Last activity', low: true, cell: (m) => time(m.activeAt) }] });
    const routes = grid({ label: 'Busiest requests', id: (r) => r.route, columns: Adm.routeColumns, sort: { key: 'count', dir: 'desc' } });
    const workGrid = grid({ label: 'Work by kind', onopen: () => Adm.go(address('queue')), columns: Adm.workColumns });

    return { every: 5, pulse: true, load: () => api('/live?window=60'), render() {
      const live = this.data, p = Adm.pulse, r = live.requests, c = live.counts, q = live.queue, tl = r.timeline || [];
      if (!p) return Adm.skeleton(12);
      const found = problems(p, Adm.slow);
      return h('div.page', { key: 'page' },
        part('Needs attention', { key: 'attention', tools: found.length > 0 && h('span.dim', plural(found.length, 'item')) }, found.length ? h('ul.issues', found.map((f) => h('li', { key: f.text, class: `issue-${f.tone}` }, icon(f.tone === 'bad' ? 'error' : f.tone === 'warn' ? 'warn' : 'info'), h('span', h('b', f.text), ' ', h('span.dim', f.hint)), f.hash && toLink(f.hash, f.action)))) : h('p.fine', icon('check'), 'Everything answers normally.')),
        h('div.now', { key: 'now' },
          part('Traffic, last hour', { key: 'traffic', tools: toLink(address('requests', { section: 'traffic' }), 'Details') }, r.available ? h('div.charts',
            chart(tl, { key: 'requests', label: 'Requests per minute' }), chart(tl, { key: 'errors', label: 'Refused or failed', tone: 'warn' }), chart(tl, { key: 'p95', label: 'Slowest 5% take', format: ms })) : Adm.empty('No requests recorded yet')),
          part('Right now', { key: 'now' }, facts([
            ['People online', toLink(address('users', { params: { online: 'true' } }), num(c.onlineUsers)), `${plural(c.activeSessions || 0, 'session')} open`],
            ['Accounts', toLink(address('users'), num(c.users)), `${num(c.newUsers24h)} new in 24 h`],
            ['Live exams', toLink(address('exams', { params: { status: 'live' } }), num(c.liveExams)), `${num(c.waitingExams)} waiting, ${num(c.examRooms)} in all`],
            ['Open meetings', toLink(address('meetings'), num(c.openMeetings)), `${plural(c.meetingParticipants || 0, 'person', 'people')} in them`],
            ['Runs', toLink(address('queue'), `${num(q.runningNow)} of ${num(q.slots)} slots`), `${num(q.queued)} waiting`],
            ['Runs finished', num(q.finishedInWindow), 'in the last hour'],
            ['Failed or refused', toLink(address('requests', { section: 'failed' }), percent(r.errorRate)), `${num(r.errors)} of ${num(r.requests)}, ${num(r.serverErrors)} by the server`],
            ['Half of answers in', ms(r.p50Ms), `99% in ${ms(r.p99Ms)}`]]))),
        h('div.halves', { key: 'rooms' },
          part('Live exams', { key: 'exams', tools: toLink(address('exams'), 'All exams') }, exams.view({ rows: p.exams && p.exams.live, none: p.exams ? 'No exam is running' : 'Could not be read' })),
          part('Open meetings', { key: 'meetings', tools: toLink(address('meetings'), 'All meetings') }, meetings.view({ rows: p.meetings && p.meetings.open, none: p.meetings ? 'No meeting is open' : 'Could not be read' }))),
        h('div.halves', { key: 'machines' },
          part('Servers', { key: 'servers', tools: toLink(address('services'), 'Services') }, servers.view({ rows: p.projects, none: 'No server has reported yet' })),
          part('Database clusters', { key: 'clusters', tools: toLink(address('services', { section: 'data' }), 'Storage') }, clusters.view({ rows: p.clusters, none: 'Could not be read' }))),
        h('div.halves', { key: 'work' },
          part('Busiest requests, last hour', { key: 'routes' }, routes.view({ rows: (r.routes || []).slice(0, 8), none: 'No requests in this hour' })),
          part('Work in the queue, last hour', { key: 'queue', tools: toLink(address('queue', { section: 'numbers' }), 'Queue') }, workGrid.view({ rows: Adm.workRows(q), none: 'Nothing ran in this hour' }))));
    } };
  } });

  // Shared with the Requests and Queue views.
  Adm.routeColumns = [
    { key: 'route', label: 'Request', cell: (r) => h('span.mono.cut', { title: r.route }, r.route), sort: (r) => r.route },
    { key: 'count', label: 'Count', num: true, cell: (r) => num(r.count), sort: (r) => r.count },
    { key: 'errors', label: 'Failed', num: true, cell: (r) => h('span', { class: r.errors && 'warn' }, num(r.errors)), sort: (r) => r.errors },
    { key: 'avg', label: 'Average', num: true, cell: (r) => ms(r.avgMs), sort: (r) => r.avgMs },
    { key: 'p95', label: 'Slowest 5%', num: true, low: true, cell: (r) => ms(r.p95Ms), sort: (r) => r.p95Ms },
    { key: 'max', label: 'Longest', num: true, low: true, cell: (r) => ms(r.maxMs), sort: (r) => r.maxMs }];
  // One row per kind of work: waiting and running now, and what finished in the window.
  Adm.workRows = (q) => {
    const kinds = new Map(), of = (kind) => kinds.get(kind) || kinds.set(kind, { id: kind, waiting: 0, running: 0, done: 0, failed: 0, waitMs: null, runMs: null, maxRunMs: null }).get(kind);
    Object.entries(q.activeByKind || {}).forEach(([kind, n]) => Object.assign(of(kind), { waiting: n.queued || 0, running: n.running || 0 }));
    (q.recent || []).forEach((r) => { const row = of(r.kind); if (r.status === 'done') Object.assign(row, { done: r.count, waitMs: r.avgWaitMs, runMs: r.avgRunMs, maxRunMs: r.maxRunMs }); else if (r.status === 'failed') row.failed = r.count; });
    return [...kinds.values()];
  };
  Adm.workColumns = [
    { key: 'kind', label: 'Work', cell: (w) => jobKind(w.id) }, { key: 'waiting', label: 'Waiting', num: true, cell: (w) => num(w.waiting) }, { key: 'running', label: 'Running', num: true, cell: (w) => num(w.running) },
    { key: 'done', label: 'Done', num: true, cell: (w) => num(w.done) }, { key: 'failed', label: 'Failed', num: true, cell: (w) => h('span', { class: w.failed && 'bad' }, num(w.failed)) },
    { key: 'wait', label: 'Average wait', num: true, low: true, cell: (w) => ms(w.waitMs) }, { key: 'run', label: 'Average run', num: true, cell: (w) => ms(w.runMs) }, { key: 'max', label: 'Longest run', num: true, low: true, cell: (w) => ms(w.maxRunMs) }];

  Adm.area({ key: 'overview', label: 'Overview', icon: 'overview', flag: () => {
    const p = Adm.pulse, down = p && ((p.clusters || []).some((c) => c.status === 'down') || (p.platform && p.platform.maintenance));
    return down ? { tone: 'bad', text: 'needs attention' } : null;
  }, explorer: () => {
    const p = Adm.pulse || {};
    return [
      Adm.roomGroup('Live exams', 'exam', p.exams, 'live', 'No exam is running'),
      Adm.roomGroup('Open meetings', 'meeting', p.meetings, 'open', 'No meeting is open'),
      { title: 'Servers', none: 'Not reported yet', items: (p.projects || []).map((s) => ({ label: PROJECTS[s.project] || s.project, hash: address('services'), on: false, tone: { healthy: 'good', degraded: 'bad' }[s.status] || 'off' })) },
      { title: 'Database clusters', none: 'Not measured yet', items: (p.clusters || []).map((c) => ({ label: c.name, hash: address('services', { section: 'data' }), on: false, tone: { healthy: 'good', down: 'bad', memory: 'info' }[c.status] || 'off', count: c.usedPercent === null ? undefined : percent(c.usedPercent, 0) })) },
    ];
  } });
  Adm.PROJECTS = PROJECTS;
  Adm.minutesLeft = minutesLeft;
})();
