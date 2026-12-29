// ═══════════════════════════════════════════════════════════════════
// ADMIN CONSOLE: pieces shared by the views
// ═══════════════════════════════════════════════════════════════════
// Links between records, the record header, filter bars, the inspector, and the event, request and job columns.
(() => {
  const { h, api, icon, btn, state, toLink, code, copyable, clock, time, exact, ms, num, plural, isBlank, NONE, people, meet, facts, address } = Adm;

  // ── Links ────────────────────────────────────────────────────────
  const short = (id) => (String(id).length > 14 ? `${String(id).slice(0, 12)}…` : String(id));
  // A person by id, with their name when it is known.
  function person(id, known) {
    if (!id) return h('span.dim', 'Not signed in');
    meet(id, known);
    const who = people.get(id);
    return h('a.lnk', { href: address('user', { id }), title: who ? `${who.name || ''} ${who.email}`.trim() : id }, who ? who.name || who.email : short(id));
  }
  const examLink = (id, title) => toLink(address('exam', { id }), title || h('span.mono', id));
  const ownerOf = (job) => { const id = String(job.owner || '').startsWith('user:') ? job.owner.slice(5) : ''; return id ? person(id, job.user) : h('span.dim', job.owner || 'System'); };

  // ── Events ───────────────────────────────────────────────────────
  const ACTIONS = {
    'admin.sign_in': 'Administrator signed in', 'admin.sign_out': 'Administrator signed out', 'access.denied': 'Refused: the role does not allow it',
    'platform.feature': 'Switched a feature', 'platform.maintenance': 'Changed maintenance', 'platform.announcement': 'Published an announcement', 'platform.announcement_clear': 'Removed the announcement',
    'user.update': 'Edited an account', 'user.create': 'Created an account', 'user.password_reset': 'Sent a reset link', 'user.revoke_session': 'Ended a session', 'user.revoke_sessions': 'Signed a person out', 'user.set_status': 'Changed an account status', 'user.delete': 'Deleted an account',
    'exam.update': 'Edited an exam', 'exam.schedule': 'Changed the schedule', 'exam.start': 'Started an exam', 'exam.extend': 'Added time', 'exam.lock': 'Closed an exam to new students', 'exam.unlock': 'Opened an exam to new students', 'exam.remove_participant': 'Removed a student', 'exam.reinstate_participant': 'Let a student back in', 'exam.submit_for_participant': 'Submitted for a student', 'exam.end': 'Ended an exam', 'exam.purge': 'Deleted an exam',
    'meeting.remove_participant': 'Removed someone from a meeting', 'meeting.close': 'Ended a meeting', 'meeting.delete': 'Deleted a meeting',
    'job.retry': 'Ran a job again', 'job.cancel': 'Cancelled a job', 'queue.retry_all': 'Ran failed jobs again', 'queue.cancel_all': 'Cancelled waiting jobs', 'queue.purge': 'Deleted finished jobs', 'queue.drain': 'Ran waiting jobs now', 'queue.update_settings': 'Changed queue settings', 'rate_limits.update': 'Changed rate limits',
    'auth.signup': 'Signed up', 'auth.login': 'Signed in', 'auth.logout': 'Signed out', 'auth.password_reset': 'Reset the password', 'auth.password_change': 'Changed the password', 'auth.account_deleted': 'Account deleted',
    'account.registered': 'Account registered', 'account.deleted': 'Account deleted', 'exam.scheduled': 'Exam scheduled', 'exam.started': 'Exam started', 'exam.ended': 'Exam ended', 'exam.purged': 'Exam removed', 'exam.participant_reinstated': 'Student let back in', 'exam.violation_limit': 'Student reached a rule limit', 'meeting.closed': 'Meeting closed',
  };
  const words = (key) => { if (key === 'ip') return 'IP address'; const text = String(key).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[._]/g, ' ').toLowerCase(); return text.charAt(0).toUpperCase() + text.slice(1); };
  const actionName = (action) => ACTIONS[action] || (String(action).startsWith('export.') ? `Exported ${words(action.slice(7)).toLowerCase()}` : words(action));
  function target(event) {
    const id = event.target, group = String(event.action).split('.')[0];
    if (!id) return '';
    if (group === 'exam') return h('a.lnk.mono', { href: address('exam', { id }) }, id);
    if (group === 'meeting') return h('a.lnk.mono', { href: address('meeting', { id }) }, id);
    if (group === 'job') return h('a.lnk.mono', { href: address('job', { id }), title: id }, short(id));
    if (group === 'user' || group === 'account' || group === 'auth') return id.includes('@') ? id : person(id, event.targetUser);
    if (group === 'export') return /^\d{11}$/.test(id) ? examLink(id) : '';
    if (group === 'platform') return toLink(address('features'), words(id));
    if (group === 'rate_limits') return toLink(address('limits'), 'Rate limits');
    return h('span', { title: id }, id === 'queue' ? '' : id);
  }
  const nothing = (value) => isBlank(value) || (typeof value === 'object' && !Object.keys(value).length);
  // What is off, without the parts that are only off with their whole.
  const switchedOff = (platform) => platform.disabledFeatures.filter((k) => !platform.disabledFeatures.some((o) => k.startsWith(`${o}_`)))
    .map((k) => (/^code_runs_/.test(k) ? `${LANGUAGES[k.slice(10)] || words(k.slice(10))} runs` : words(k)));
  // Any recorded value as words: a list by commas, an object as "name value".
  const plain = (value) => (nothing(value) ? 'empty' : typeof value === 'boolean' ? (value ? 'on' : 'off') : Array.isArray(value) ? value.map(plain).join(', ')
    : typeof value === 'object' ? Object.entries(value).map(([k, v]) => `${words(k).toLowerCase()} ${plain(v)}`).join(', ') : /^\d{4}-\d\d-\d\dT/.test(value) ? exact(value) : /^[a-z]+(_[a-z]+)+$/i.test(value) ? value.replace(/_/g, ' ').toLowerCase() : String(value));
  function gist(event) {
    const { before, after, correlationId, ...rest } = event.details || {};
    const changed = Object.keys(after || {}).filter((k) => !nothing(after[k]) || (before && !nothing(before[k]))).map((k) => (before && k in before ? `${words(k)}: ${plain(before[k])} → ${plain(after[k])}` : `${words(k)}: ${plain(after[k])}`));
    const text = [...changed, ...Object.entries(rest).filter(([k, v]) => !nothing(v) && k !== 'userAgent' && !(k === 'fields' && after)).map(([k, v]) => `${words(k)}: ${plain(v)}`)].join(', ');
    return /^(rate_limits|queue)\.update/.test(event.action) ? text.replace(/ empty\b/g, ' default') : text;
  }
  const actor = ({ actor: a }) => (a.kind === 'user' ? person(a.id, a) : a.kind === 'admin' ? a.email : h('span.dim', 'System'));
  const SOURCES = { admin: 'Administrator', auth: 'Sign-in', platform: 'Platform' };
  const eventColumns = (dense) => [
    { key: 'at', label: 'Time', cell: (e) => (dense ? clock(e.at) : time(e.at)), width: dense ? '72px' : '92px' },
    { key: 'action', label: 'What happened', cell: (e) => h('span', { class: e.outcome !== 'success' && 'bad', title: e.action }, actionName(e.action), e.outcome === 'failed' ? ' (failed)' : '') },
    { key: 'target', label: 'On', cell: target },
    { key: 'actor', label: 'By', cell: actor },
    { key: 'source', label: 'Source', low: true, cell: (e) => h('span.dim', SOURCES[e.source] || e.source) },
    { key: 'details', label: 'Details', wrap: !dense, low: true, cell: (e) => h('span.cut.dim', { title: gist(e) }, gist(e)) },
  ];
  function eventDetail(event) {
    const { before = {}, after, correlationId, ...rest } = event.details || {};
    return [facts([['When', exact(event.at)], ['Action', code(event.action)], ['Result', state(event.outcome)], ['Done by', actor(event), event.actor.kind === 'user' ? event.actor.email : ''], event.actor.kind === 'admin' && ['Role', Adm.ROLES[event.actor.name] || event.actor.name], ['On', target(event)],
      ...Object.entries(rest).map(([k, v]) => [words(k), plain(v)]), correlationId && ['Request', copyable(correlationId)]]),
    after && Object.keys(after).length > 0 && h('table.diff', h('thead', h('tr', h('th', 'Changed'), h('th', 'Before'), h('th', 'After'))), h('tbody', Object.keys(after).map((k) => h('tr', h('td', words(k)), h('td', h('del', plain(before[k]))), h('td', h('ins', plain(after[k])))))))];
  }

  // ── Requests ─────────────────────────────────────────────────────
  const statusTone = (status) => (status >= 500 ? 'bad' : status >= 400 ? 'warn' : 'good');
  const httpStatus = (status) => h('span.num-tag', { class: `tag-${statusTone(status)}` }, String(status));
  const requestColumns = (dense) => [
    { key: 'at', label: 'Time', cell: (r) => (dense ? clock(r.at) : time(r.at)), width: dense ? '72px' : '92px' },
    { key: 'status', label: 'Status', cell: (r) => httpStatus(r.status), width: '56px' },
    { key: 'path', label: 'Request', cell: (r) => h('span.mono.cut', { title: `${r.method} ${r.path}` }, h('span.dim', r.method), ` ${r.path}`) },
    { key: 'ms', label: 'Took', num: true, cell: (r) => ms(r.ms), width: '76px' },
    { key: 'who', label: 'Who', cell: (r) => (r.userId ? person(r.userId, r) : h('span.dim', r.ip || 'Not signed in')) },
    { key: 'error', label: 'Answer', low: true, cell: (r) => h('span.cut', { title: r.error || null, class: 'dim' }, r.error || '') },
  ];
  const requestDetail = (r) => [facts([['When', exact(r.at)], ['Status', httpStatus(r.status)], ['Request', h('span.mono.break', `${r.method} ${r.path}`)], ['Route', h('span.mono.break', r.route)], ['Took', ms(r.ms)], ['Who', r.userId ? person(r.userId, r) : 'Not signed in', r.email], ['Address', r.ip], ['Server', code(r.instance || NONE)], ['Request ID', r.correlationId ? copyable(r.correlationId) : '']]),
    r.error && h('div.inspect-text', h('h4', 'Answer'), h('p', r.error)),
    r.userId && h('div.row', btn('Everything from this person', { onclick: () => Adm.go(address('requests', { section: 'all', params: { userId: r.userId } })) }))];

  // ── Jobs ─────────────────────────────────────────────────────────
  const KIND_NAMES = { 'execution.run': 'Workspace run', 'exam.run': 'Exam run', 'exam.grade': 'Exam submission' };
  const LANGUAGES = { python: 'Python', c: 'C', cpp: 'C++', java: 'Java', javascript: 'JavaScript', sql: 'SQL', mongodb: 'MongoDB', mongo: 'MongoDB', mcq: 'Multiple choice', query: 'MongoDB' };
  const jobKind = (kind) => KIND_NAMES[kind] || kind;
  const WAITING = { queued: 'Waiting', superseded: 'Replaced' };
  const jobState = (status) => state(WAITING[status] || status, { queued: 'info', superseded: 'off' }[status]);
  const jobColumns = () => [
    { key: 'status', label: 'State', cell: (j) => jobState(j.status), sort: (j) => j.status },
    { key: 'kind', label: 'Work', cell: (j) => jobKind(j.kind), sort: (j) => jobKind(j.kind) },
    { key: 'language', label: 'Language', cell: (j) => { const { language, type } = j.meta || {}; return LANGUAGES[language || type] || language || type || NONE; }, sort: (j) => (j.meta || {}).language || (j.meta || {}).type || '' },
    { key: 'owner', label: 'For', cell: ownerOf },
    { key: 'room', label: 'Exam', low: true, cell: (j) => ((j.meta || {}).roomId ? examLink(j.meta.roomId) : '') },
    { key: 'wait', label: 'Waited', num: true, cell: (j) => ms(j.waitMs), sort: (j) => j.waitMs },
    { key: 'run', label: 'Ran', num: true, cell: (j) => ms(j.runMs), sort: (j) => j.runMs },
    { key: 'attempts', label: 'Tries', num: true, low: true, cell: (j) => num(j.attempts), sort: (j) => j.attempts },
    { key: 'created', label: 'Asked for', cell: (j) => time(j.createdAt), sort: (j) => Date.parse(j.createdAt) },
    { key: 'error', label: 'Problem', low: true, cell: (j) => h('span.cut.bad', { title: j.error || j.lastError || null }, j.error || j.lastError || '') },
  ];
  const jobPath = (id) => `/jobs/${encodeURIComponent(id)}`;
  const retryJob = (job) => Adm.act(() => api(`${jobPath(job.id)}/retry`, { method: 'POST' }), 'The job is waiting to run again.');
  const cancelJob = (job) => Adm.act(() => api(`${jobPath(job.id)}/cancel`, { method: 'POST' }), 'The job was cancelled.');
  const jobMenu = (job) => [
    { label: 'Open', icon: 'open', run: () => Adm.go(address('job', { id: job.id })), hint: 'Enter' }, null,
    { label: 'Run again', icon: 'refresh', need: 'operate', off: !['failed', 'superseded'].includes(job.status) && 'Only for a failed or replaced job', run: () => retryJob(job) },
    { label: 'Cancel', icon: 'stop', need: 'operate', off: job.status !== 'queued' && 'Only while it waits', run: () => cancelJob(job) }, null,
    { label: 'Copy job ID', icon: 'copy', run: () => Adm.copy(job.id) },
  ];
  const openJob = (job) => Adm.go(address('job', { id: job.id }));

  // ── Layout pieces ────────────────────────────────────────────────
  // The top of a record: what it is, its state, what can be done; then its sections.
  function record({ title, sub, status, actions, sections, section, tab }, ...content) {
    return [h('header.rec', { key: 'rec' }, h('div.rec-title', h('h1', title), status, sub && h('span.dim', sub)), h('div.rec-actions', actions)),
      sections && sectionBar(tab, sections, section), h('div.rec-body', { key: `sec-${section}` }, ...content)];
  }
  const sectionBar = (tab, sections, section) => h('nav.sections', { key: 'sections', 'aria-label': 'Sections' }, sections.map(([key, label, count]) => h('a', { key, href: address(tab.kind.name, { id: tab.id, section: key }), class: key === section && 'is-active', 'aria-current': key === section ? 'page' : null }, label, count !== undefined && h('span.count', num(count)))));
  // A part of a page: a heading, what it means, and its controls on the right.
  const part = (title, { hint, tools, id, key } = {}, ...content) => h('section.part', { id, key: key || title }, h('header', h('h2', title), hint && h('p.dim', hint), tools && h('div.part-tools', tools)), ...content);
  const searchBox = (label, value, onchange) => h('label.find', icon('search'), h('input.ide-input', { type: 'search', placeholder: label, 'aria-label': label, value, oninput: (e) => onchange(e.target.value) }));
  const choice = (label, value, options, onchange) => h('label.pick', h('span', label), h('select.ide-input', { value: value || '', onchange: (e) => onchange(e.target.value) }, options.map(([v, name]) => h('option', { value: v }, name))));
  const loadMore = (shown, total, more, busy, what) => h('footer.grid-foot', h('span', total > shown ? `${num(shown)} of ${plural(total, what)}` : `${plural(shown, what)}${more ? ' loaded' : ''}`), more && btn('Load more', { kind: 'quiet', onclick: more, busy }));
  // Beside a table: the selected row in full.
  const inspector = (title, onclose, ...content) => h('aside.inspect', { key: 'inspect', 'aria-label': title, onkeydown: (e) => { if (e.key === 'Escape') onclose(); } }, h('header', h('h2', title), btn('Close details', { icon: 'close', iconOnly: true, onclick: onclose })), h('div.inspect-body', ...content));
  const codeBlock = (text) => h('pre.source', { tabindex: '0' }, String(text));
  const jsonBlock = (value) => codeBlock(JSON.stringify(value, null, 2));

  // ── Lists that page by cursor ────────────────────────────────────
  // A refresh asks again for as many rows as are loaded, so nothing jumps; past the most one answer can hold,
  // the first rows are renewed and the older ones stay below them.
  const MOST_ARRIVED = 1000;      // a long list left open while rows pour in starts again from the newest
  class Pages {
    constructor(read, { size = 50, most = 200, id = (row) => row.id } = {}) { Object.assign(this, { read, size, most, id, rows: null, next: null, more: false, loaded: 0, meta: {} }); }
    reset() { this.stale = true; }
    async refresh() {
      const { rows } = this, held = this.stale || !rows ? 0 : rows.length, answer = await this.read(Math.min(this.most, Math.max(this.size, held)), null);
      return () => {
        this.meta = answer.meta || {};
        // More were loaded meanwhile, and this answer ends before them: the next refresh covers them.
        if (held && (this.more || rows !== this.rows)) return;
        const older = held > this.most && answer.next ? this.below(answer.items) : [], fits = answer.items.length + older.length <= this.loaded + MOST_ARRIVED;
        this.rows = fits ? [...answer.items, ...older] : answer.items;
        if (!older.length || !fits) this.next = answer.next;
        this.stale = false;
      };
    }
    // The held rows that follow an answer. New rows push others out of it, so it ends anywhere among them.
    below(items) {
      const at = new Map(this.rows.map((row, i) => [this.id(row), i])), seen = items.map(this.id).filter((id) => at.has(id));
      return seen.length ? this.rows.slice(at.get(seen[seen.length - 1]) + 1).filter((row) => !seen.includes(this.id(row))) : [];
    }
    async grow(repaint) {
      if (!this.next || this.more) return;
      this.more = true; repaint();
      const { rows } = this;
      try {
        const answer = await this.read(this.size, this.next), seen = new Set(rows.map(this.id));
        if (rows === this.rows) { this.rows = [...rows, ...answer.items.filter((row) => !seen.has(this.id(row)))]; this.next = answer.next; this.loaded = this.rows.length; }
      } catch (error) { Adm.notify(error.message, 'bad'); }
      this.more = false; repaint();
    }
  }

  // ── Saved filters of a list ──────────────────────────────────────
  const saved = (kind) => Adm.prefs.saved.filter((s) => s.kind === kind);
  async function saveFilter(kind, hash) {
    await Adm.ask({ title: 'Save this filter', text: 'It is added to the explorer, in this browser only.', confirm: 'Save', fields: [{ key: 'name', label: 'Name', required: true, maxlength: 40 }],
      run: async ({ name }) => { Adm.savePrefs({ saved: [...Adm.prefs.saved.filter((s) => s.hash !== hash), { kind, hash, name: name.trim() }] }); } });
    Adm.refreshSide();
  }
  // The live rooms of the pulse in the explorer. The pulse lists the first few and counts them all.
  const roomGroup = (title, kind, part, rows, none) => {
    const list = (part && part[rows]) || [], total = part && part.counts ? part.counts[rows] : list.length;
    return { title, count: total, none, items: [...list.map((r) => ({ label: r.title || r.roomId, hash: address(kind, { id: r.roomId }), tone: 'good', count: r.participantCount })),
      ...(total > list.length && list.length ? [{ label: `${num(total - list.length)} more`, hash: address(`${kind}s`, { params: kind === 'exam' ? { status: 'live' } : {} }), icon: 'more', on: false }] : [])] };
  };
  const savedGroup = (kind) => (saved(kind).length ? { title: 'Saved filters', items: saved(kind).map((s) => ({ label: s.name, hash: s.hash, icon: 'star', menu: [{ label: 'Remove', icon: 'trash', run: () => { Adm.savePrefs({ saved: Adm.prefs.saved.filter((o) => o !== s) }); Adm.refreshSide(); } }] })) } : null);

  Object.assign(Adm, { person, examLink, switchedOff, ownerOf, short, words, plain, actionName, ACTIONS, SOURCES, eventColumns, eventDetail, requestColumns, requestDetail, httpStatus, jobKind, jobState, jobColumns, jobMenu, openJob, retryJob, cancelJob, LANGUAGES, record, sectionBar, part, searchBox, choice, loadMore, inspector, codeBlock, jsonBlock, Pages, saveFilter, savedGroup, roomGroup });
})();
