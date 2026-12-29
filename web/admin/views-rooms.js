// ═══════════════════════════════════════════════════════════════════
// ADMIN CONSOLE: exams, students and meetings
// ═══════════════════════════════════════════════════════════════════
(() => {
  const { h, api, btn, state, num, time, exact, plural, address, part, facts, copyable, toLink, examLink, person, Grid, Pages, Form, ask, act, bytes, NONE, toLocalInput, fromLocalInput } = Adm;
  const examPath = (id, rest = '') => `/exams/${encodeURIComponent(id)}${rest}`;
  const TYPES = { coding: 'Coding', mcq: 'Multiple choice', query: 'MongoDB', sql: 'SQL', mongodb: 'MongoDB' };
  const typeName = (t) => TYPES[t] || t;
  const examState = (status) => state(status, { live: 'good', waiting: 'info', ended: 'off' }[status]);
  const settle = (promise, text) => promise.then((result) => { if (result) Adm.done(typeof text === 'function' ? text(result) : text); return result; });

  // ── Exam changes ─────────────────────────────────────────────────
  const startExam = (e) => settle(ask({ title: `Start ${e.title}?`, text: [`The clock starts for ${plural(e.participantCount || 0, 'student')} waiting in the room, and new students can go straight in.`, e.schedule && 'This replaces the scheduled start.'], confirm: 'Start exam', run: () => api(examPath(e.id, '/start'), { method: 'POST' }) }), (r) => (r.alreadyLive ? 'The exam was already running.' : 'The exam is running.'));
  const extendExam = (e) => settle(ask({ title: `Add time to ${e.title}`, text: 'Every student gets the extra minutes. The countdown on their page follows within half a minute.', confirm: 'Add time', fields: [{ key: 'minutes', label: 'Minutes', kind: 'number', min: 1, max: 300, value: 10, help: 'An exam can last 300 minutes in all.' }], run: ({ minutes }) => api(examPath(e.id, '/extend'), { method: 'POST', body: { minutes: Number(minutes) } }) }), (r) => `The exam now lasts ${plural(r.settings.durationMinutes, 'minute')}.`);
  const lockExam = (e, locked) => act(() => api(examPath(e.id, '/lock'), { method: 'PUT', body: { locked } }), locked ? 'New students can no longer join. Those inside go on.' : 'New students can join again.');
  const endExam = (e) => settle(ask({ title: `End ${e.title}?`, text: 'Writing stops for everybody. The answers submitted so far count, and results become final. An ended exam cannot be started again.', confirm: 'End exam', danger: true, type: e.status === 'live' && e.participantCount ? 'END' : '', run: () => api(examPath(e.id, '/complete'), { method: 'POST' }) }), 'The exam has ended.');
  const deleteExam = (e) => ask({ title: `Delete ${e.title}?`, text: `The room ${e.id}, its questions, files, ${plural(e.participantCount || 0, 'student')} and all answers are erased. This cannot be undone. Export the results first if you need them.`, confirm: 'Delete exam', danger: true, type: e.id, run: async () => { await api(examPath(e.id), { method: 'DELETE' }); return true; } }).then((ok) => { if (ok) { Adm.closeTab(`exam:${e.id}`); Adm.done(`${e.title} was deleted.`); } });
  const exportResults = (e) => act(() => Adm.download(`/exports/exams/${encodeURIComponent(e.id)}/results.csv`), (t) => t);
  const over = 'The exam has ended';
  const examActions = (e) => [
    { label: 'Start now', icon: 'play', need: 'operate', off: e.status === 'live' ? 'It is running' : e.status === 'ended' && over, run: () => startExam(e) },
    { label: 'Add time', icon: 'clock', need: 'operate', off: e.status !== 'live' ? 'Only while it runs' : e.timed === false && 'It has no time limit', run: () => extendExam(e) },
    e.lockedByMentor ? { label: 'Open to new students', icon: 'unlock', need: 'operate', off: e.status === 'ended' && over, run: () => lockExam(e, false) } : { label: 'Close to new students', icon: 'lock', need: 'operate', off: e.status === 'ended' && over, run: () => lockExam(e, true) }, null,
    { label: 'Export results', icon: 'download', need: 'operate', run: () => exportResults(e) },
    { label: 'Events', icon: 'events', run: () => Adm.go(address('events', { params: { target: e.id } })) }, { label: 'Copy room number', icon: 'copy', run: () => Adm.copy(e.id) }, null,
    { label: 'End exam…', icon: 'stop', danger: true, need: 'operate', off: e.status === 'ended' && over, run: () => endExam(e) }, { label: 'Delete…', icon: 'trash', danger: true, need: 'operate', run: () => deleteExam(e) }];

  // ── Exam list ────────────────────────────────────────────────────
  const statusChoices = [['active', 'Running and waiting'], ['live', 'Running'], ['waiting', 'Waiting'], ['ended', 'Ended'], ['all', 'All']];
  // Exams and meetings are found by title among the loaded rows; the server pages them by date only.
  function roomList(tab, { what, columns, read, onopen, menu, choices, first, exportTo, find }) {
    let status = first, text = '';
    const pages = new Pages((limit, before) => read(status, limit, before).then((d) => ({ items: d.items, next: d.meta.nextBefore, meta: d.meta })), { size: 50, most: 200 });
    const grid = new Grid({ label: what, onchange: () => tab.paint(), onopen, menu, columns });
    return { every: 15,
      route(section, params) { const next = params.status || first, same = this.asked === next; this.asked = status = next; if (!same) pages.reset(); return !same; },
      load: () => pages.refresh(), arrived: (commit) => commit(),
      render() {
        const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean), all = pages.rows, rows = all && all.filter((r) => { const line = find(r).toLowerCase(); return words.every((w) => line.includes(w)); });
        const number = /^\d{11}$/.test(text.replace(/\s/g, '')) && text.replace(/\s/g, '');
        return h('div.fill', { key: 'list' }, h('div.tools', { key: 'tools' }, Adm.searchBox('Title, person or room number', text, (v) => { text = v; tab.paint(); }),
          Adm.choice('Show', status, choices, (v) => tab.go('', v === first ? {} : { status: v }, { replace: true })), number && !rows.length && btn(`Open ${number}`, { icon: 'open', onclick: () => onopen({ id: number }) }),
          h('span.tools-gap'), exportTo && btn('Export', { icon: 'download', kind: 'quiet', need: 'operate', title: 'Save this list as a CSV file', onclick: () => act(() => Adm.download(exportTo, { status: status === 'all' ? '' : status === 'active' ? 'live,waiting' : status }), (t) => t) })),
        grid.view({ fill: true, rows, loading: tab.loading, none: words.length ? 'No loaded room matches' : `No ${what.toLowerCase()} here`, hint: words.length && pages.next ? 'Only the loaded rooms are searched. Load more below, or type a full room number.' : '',
          foot: rows && Adm.loadMore(rows.length, null, pages.next && (() => pages.grow(() => tab.paint())), pages.more, what === 'Exams' ? 'exam' : 'meeting') }));
      } };
  }
  Adm.kind('exams', { single: true, area: 'exams', label: 'Exams', icon: 'exam', create: (tab) => roomList(tab, { what: 'Exams', first: 'active', choices: statusChoices, exportTo: '/exports/exams.csv', onopen: (e) => Adm.go(address('exam', { id: e.id })), find: (e) => `${e.title} ${e.id} ${e.mentor.name || ''} ${e.mentor.email || ''}`,
    menu: (e) => [{ label: 'Open', icon: 'open', hint: 'Enter', run: () => Adm.go(address('exam', { id: e.id })) }, null, ...examActions(e).filter((a) => !a || !/new students/.test(a.label))],
    read: (status, limit, before) => api(`/exams${Adm.query({ status: status === 'all' ? '' : status, limit, before })}`).then((d) => { d.items.forEach((e) => Adm.meet(e.mentorId, e.mentor)); return d; }), columns: [
      { key: 'title', label: 'Exam', cell: (e) => examLink(e.id, e.title), sort: (e) => e.title }, { key: 'status', label: 'State', cell: (e) => examState(e.status), sort: (e) => e.status }, { key: 'id', label: 'Room', cell: (e) => h('span.mono', e.id) },
      { key: 'mentor', label: 'Mentor', cell: (e) => person(e.mentorId, e.mentor), sort: (e) => e.mentor.name || '' }, { key: 'students', label: 'Students', num: true, cell: (e) => num(e.participantCount), sort: (e) => e.participantCount }, { key: 'answers', label: 'Answers', num: true, low: true, cell: (e) => num(e.submissions), sort: (e) => e.submissions },
      { key: 'removed', label: 'Removed', num: true, low: true, cell: (e) => h('span', { class: e.kicked && 'warn' }, num(e.kicked)), sort: (e) => e.kicked }, { key: 'questions', label: 'Questions', num: true, low: true, cell: (e) => h('span', { title: e.questionTypes.map(typeName).join(', ') || null }, num(e.questionCount)), sort: (e) => e.questionCount },
      { key: 'minutes', label: 'Minutes', num: true, cell: (e) => (e.duration ? num(e.duration) : NONE), sort: (e) => e.duration }, { key: 'start', label: 'Start', cell: (e) => (e.startedAt ? time(e.startedAt) : e.scheduledStart ? h('span', { title: exact(e.scheduledStart) }, 'Planned ', time(e.scheduledStart)) : h('span.dim', 'By the mentor')), sort: (e) => Date.parse(e.startedAt || e.scheduledStart || '') || null },
      { key: 'created', label: 'Created', low: true, cell: (e) => time(e.createdAt), sort: (e) => Date.parse(e.createdAt) }] }) });

  // ── Students of an exam ──────────────────────────────────────────
  const studentPath = (room, id, rest = '') => examPath(room, `/participants/${encodeURIComponent(id)}${rest}`);
  const studentState = (p, ended) => (p.removed ? state('Removed', 'bad') : p.finished ? state('Submitted', 'off') : ended ? state('Not submitted', 'off') : state('Writing', 'good'));
  const strikes = (p) => { const v = p.violations || {}; return [v.fullscreenExits && plural(v.fullscreenExits, 'full-screen exit'), v.copyPasteAttempts && plural(v.copyPasteAttempts, 'paste')].filter(Boolean).join(', '); };
  const ENDED = { admin: 'by an administrator', timer: 'when the time was up', mentor: 'by the mentor' };
  const BY = { mentor: 'the mentor', proctoring: 'the exam rules', self: 'themselves', admin: 'an administrator' };
  const removeStudent = (room, p) => settle(ask({ title: `Remove ${p.name}?`, text: `${p.rollNo}. Their exam page closes and they cannot come back unless you let them in again.`, confirm: 'Remove', danger: true, fields: [{ key: 'reason', label: 'Reason', maxlength: 200, help: 'The student sees this.' }, { key: 'keepScore', label: 'Score', kind: 'bool', value: true, on: 'Keep the score', offLabel: 'Do not count it' }], run: (v) => api(studentPath(room, p.studentId, '/remove'), { method: 'POST', body: { reason: v.reason.trim(), keepScore: !!v.keepScore } }) }), `${p.name} was removed.`);
  const readmit = (room, p) => settle(ask({ title: `Let ${p.name} back in?`, text: 'They go on with the answers they had. They have to reload the exam page.', confirm: 'Let back in', run: () => api(studentPath(room, p.studentId, '/reinstate'), { method: 'POST' }) }), `${p.name} can go on writing.`);
  const submitFor = (room, p) => settle(ask({ title: `Submit for ${p.name}?`, text: 'Their exam page closes. The answers they submitted so far count.', confirm: 'Submit', run: () => api(studentPath(room, p.studentId, '/submit'), { method: 'POST' }) }), `The exam of ${p.name} was submitted.`);
  const studentActions = (room, p, ended) => [
    p.accountId && { label: 'Open the account', icon: 'user', run: () => Adm.go(address('user', { id: p.accountId })) }, null,
    { label: 'Submit for them', icon: 'check', need: 'operate', off: ended ? over : p.removed ? 'They were removed' : p.finished && 'Already submitted', run: () => submitFor(room, p) },
    { label: 'Let back in', icon: 'unlock', need: 'operate', off: ended ? over : !p.removed && !p.finished && 'They are still writing', run: () => readmit(room, p) },
    { label: 'Remove…', icon: 'stop', danger: true, need: 'operate', off: p.removed && 'Already removed', run: () => removeStudent(room, p) }];
  const openStudent = (room, p) => Adm.go(address('student', { id: `${room}~${p.studentId}` }));

  // ── One exam ─────────────────────────────────────────────────────
  Adm.kind('exam', { area: 'exams', label: 'Exam', icon: 'exam', recent: true, create(tab) {
    const id = tab.id, form = new Form(), plan = new Form(), table = (options) => new Grid({ onchange: () => tab.paint(), ...options });
    const SIZE = 100, isOver = () => !!tab.view.data && tab.view.data.exam.status === 'ended';
    let section = 'settings', filter = { state: '', q: '', page: 1, sort: 'score' }, typing = 0;
    const roster = table({ label: 'Students', id: (p) => p.studentId, onopen: (p) => openStudent(id, p), menu: (p) => [{ label: 'Open answers', icon: 'open', hint: 'Enter', run: () => openStudent(id, p) }, ...studentActions(id, p, isOver())], sort: { key: 'score', dir: 'desc' }, columns: [
      { key: 'name', label: 'Student', cell: (p) => toLink(address('student', { id: `${id}~${p.studentId}` }), p.name), server: () => page({ sort: 'name' }) }, { key: 'roll', label: 'Roll no.', cell: (p) => h('span.mono', p.rollNo || ''), server: () => page({ sort: 'roll' }) }, { key: 'class', label: 'Class', low: true, cell: (p) => [p.branch, p.section].filter(Boolean).join(' ') },
      { key: 'state', label: 'State', cell: (p) => studentState(p, isOver()) }, { key: 'score', label: 'Score', num: true, cell: (p) => num(p.score, 2), server: () => page({ sort: 'score' }), first: 'desc' }, { key: 'answered', label: 'Answered', num: true, cell: (p) => num(p.answered) },
      { key: 'rules', label: 'Broken rules', cell: (p) => h('span', { class: strikes(p) ? 'warn' : 'dim' }, strikes(p) || 'None') }, { key: 'last', label: 'Last answer', low: true, cell: (p) => time(p.lastSubmissionAt) }, { key: 'joined', label: 'Joined', cell: (p) => time(p.joinedAt), server: () => page({ sort: 'joined' }) }] });
    // The server sorts each column one way only.
    const page = (changes) => { filter = { ...filter, page: 1, ...changes }; if (changes.sort) roster.sort = { key: changes.sort, dir: changes.sort === 'score' ? 'desc' : 'asc' }; tab.refresh(); };
    const results = table({ label: 'Results', id: (r) => r.studentId, onopen: (r) => openStudent(id, r), sort: { key: 'rank', dir: 'asc' }, columns: [
      { key: 'rank', label: 'Rank', num: true, cell: (r) => num(r.rank), sort: (r) => r.rank, first: 'asc' }, { key: 'name', label: 'Student', cell: (r) => toLink(address('student', { id: `${id}~${r.studentId}` }), r.name), sort: (r) => r.name }, { key: 'roll', label: 'Roll no.', cell: (r) => h('span.mono', r.rollNo || ''), sort: (r) => r.rollNo }, { key: 'class', label: 'Class', low: true, cell: (r) => [r.branch, r.section].filter(Boolean).join(' '), sort: (r) => `${r.branch} ${r.section}` },
      { key: 'score', label: 'Score', num: true, cell: (r) => num(r.score, 2), sort: (r) => r.score }, { key: 'correct', label: 'Correct', num: true, cell: (r) => num(r.correct), sort: (r) => r.correct }, { key: 'answered', label: 'Answered', num: true, cell: (r) => num(r.answered), sort: (r) => r.answered }, { key: 'state', label: 'State', cell: (r) => studentState(r, isOver()) }, { key: 'why', label: 'Removed because', low: true, cell: (r) => r.removedReason || '' }] });
    const jobs = table({ label: 'Runs', onopen: Adm.openJob, menu: Adm.jobMenu, columns: Adm.jobColumns().filter((c) => c.key !== 'room') });
    const events = table({ label: 'Events', columns: Adm.eventColumns() });
    const media = table({ label: 'Files', columns: [{ key: 'name', label: 'File', cell: (m) => h('a.lnk', { href: m.url, target: '_blank', rel: 'noopener' }, m.filename || m.id) }, { key: 'question', label: 'Used in', cell: (m) => m.questionTitle || 'No question' }, { key: 'type', label: 'Type', cell: (m) => m.contentType }, { key: 'size', label: 'Size', num: true, cell: (m) => bytes(m.size) }, { key: 'at', label: 'Added', cell: (m) => time(m.createdAt) }] });
    const paper = table({ label: 'Changes to the paper', id: (p) => p.at + p.paperVersion, columns: [{ key: 'at', label: 'Time', cell: (p) => time(p.at) }, { key: 'by', label: 'By', cell: (p) => person(p.by) }, { key: 'n', label: 'Questions', num: true, cell: (p) => num(p.questionCount) }, { key: 'changed', label: 'Changed', cell: (p) => (p.changedQuestionIds || []).join(', ') || 'None' }, { key: 'gone', label: 'Removed', cell: (p) => (p.removedQuestionIds || []).join(', ') || 'None' }] });
    const open = new Set();

    const saveSettings = async (draft) => {
      const { title, ...settings } = draft, body = {};
      if (title !== undefined) body.title = title.trim();
      Object.entries(settings).forEach(([k, v]) => { (body.settings || (body.settings = {}))[k] = ['maxFullscreenExits', 'maxCopyPasteAttempts', 'durationMinutes'].includes(k) ? Number(v) : v; });
      await api(examPath(id), { method: 'PATCH', body });
      Adm.done('The exam was saved.');
    };
    const setPlan = async (startAt, confirmed) => {
      const zone = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' }).formatToParts(startAt ? new Date(startAt) : new Date()).find((p) => p.type === 'timeZoneName');
      await api(examPath(id, '/schedule'), { method: 'PUT', body: { startAt, confirmed, tzOffsetMinutes: -(startAt ? new Date(startAt) : new Date()).getTimezoneOffset(), tzLabel: zone ? zone.value : 'UTC' } });
      Adm.done(startAt ? 'The schedule was saved.' : 'The schedule was removed.');
    };
    return { every: 5, form, get title() { return this.data && this.data.exam.title; }, get dirty() { return form.dirty || plan.dirty; },
      route(next, params) { const to = next || 'settings', changed = to !== section; section = to; if (params.state !== undefined) filter = { ...filter, state: params.state, page: 1 }; return changed || params.state !== undefined; },
      async load() {
        const need = { students: () => api(examPath(id, `/participants${Adm.query({ ...filter, limit: SIZE })}`)), results: () => api(examPath(id, '/results')), events: () => api(`/events${Adm.query({ target: id, limit: 100 })}`),
          questions: () => api(examPath(id, '?limit=1')), files: () => api(examPath(id, '?limit=1')), runs: () => api(examPath(id, '?limit=1')) }[section];
        // The paper does not move while it is read: once loaded it is kept.
        const kept = this.data && this.data.at === section && ['questions', 'files'].includes(section) && tab.quiet ? this.data.more : null;
        const [exam, totals, more] = await Promise.all([api(examPath(id, '/control')), section === 'settings' ? api(examPath(id, '/participants?limit=1')) : null, kept || (need ? need() : null)]);
        return { exam: { ...exam, id }, totals: totals ? totals.totals : this.data && this.data.totals, more, at: section };
      },
      arrived({ exam }) { form.sync({ title: exam.title || '', ...exam.settings }); plan.sync({ startAt: toLocalInput(exam.schedule && exam.schedule.startAt), confirmed: !!(exam.schedule && exam.schedule.confirmed) }); },
      render() {
        const { exam: e, totals: t, more, at } = this.data, ready = at === section && more, ended = e.status === 'ended', live = e.status === 'live', fixed = ended ? over : live ? 'Fixed once the exam has started' : '', left = Adm.minutesLeft({ ...e, timed: e.settings.timed, durationMinutes: e.settings.durationMinutes });
        const mentor = person(e.mentorId), repaint = () => tab.paint(), timed = !!form.get('timed');
        const body = {
          settings: () => [
            part('Settings', { key: 'edit', hint: ended ? 'The exam has ended, so nothing here can change.' : live ? 'While the exam runs, only the limits for broken rules can change. To change the time, add minutes.' : '' }, form.view([
              { key: 'title', label: 'Title', required: true, maxlength: 120, off: fixed, offSaid: !!fixed }, { key: 'timed', label: 'Time limit', kind: 'bool', off: fixed, offSaid: !!fixed, help: 'Without one the exam runs until it is ended.' },
              { key: 'durationMinutes', label: 'Length', kind: 'number', unit: 'min', min: 1, max: 300, offSaid: !!fixed, off: fixed || (!timed && 'The exam has no time limit') }, { key: 'fullscreenRequired', label: 'Full screen', kind: 'bool', on: 'Required', offLabel: 'Not required', off: fixed, offSaid: !!fixed, help: 'Leaving full screen counts as a broken rule.' },
              { key: 'maxFullscreenExits', label: 'Full-screen exit limit', kind: 'number', min: 1, max: 20, off: ended && over, offSaid: ended, help: 'The student is removed on reaching it.' }, { key: 'blockCopyPaste', label: 'Copy and paste', kind: 'bool', on: 'Blocked', offLabel: 'Allowed', off: fixed, offSaid: !!fixed },
              { key: 'maxCopyPasteAttempts', label: 'Paste attempt limit', kind: 'number', min: 1, max: 50, off: ended && over, offSaid: ended, help: 'The student is removed on reaching it.' }, { key: 'revealHiddenFailures', label: 'Hidden test cases', kind: 'bool', on: 'Show what failed', offLabel: 'Keep secret', off: ended && over, offSaid: ended, help: 'Whether a student sees the input of a hidden case they failed.' }], { need: 'operate', save: saveSettings, onchange: repaint })),
            !live && !ended && part('Planned start', { key: 'plan', hint: 'Your local time. A confirmed exam starts by itself.', tools: e.schedule && btn('Remove the plan', { need: 'operate', kind: 'quiet', onclick: () => { plan.discard(); act(() => setPlan(null, false)); } }) }, plan.view([
              { key: 'startAt', label: 'Start', kind: 'moment', required: true, check: (v) => (new Date(v) > new Date() ? '' : 'Choose a time in the future') }, { key: 'confirmed', label: 'Confirmed', kind: 'bool', on: 'Starts by itself', offLabel: 'Only a proposal' }], { need: 'operate', onchange: repaint, save: (draft, all) => setPlan(fromLocalInput(all.startAt), !!all.confirmed) })),
            part('Details', { key: 'facts' }, facts([['Room number', copyable(id)], ['State', examState(e.status), left !== null && live ? (left > 0 ? `${left} min left` : 'Time is up') : e.endReason ? ENDED[e.endReason] || Adm.words(e.endReason) : ''], ['Mentor', mentor], ['New students', e.lockedByMentor ? 'Closed' : ended ? 'Closed, the exam has ended' : 'Can join'], ['Questions', num(e.questionCount), `${num(e.totalMarks, 1)} marks. ${e.questionTypes.map(typeName).join(', ')}`], e.languages.length && ['Languages', e.languages.map((l) => Adm.LANGUAGES[l] || l).join(', ')], ['Created', exact(e.createdAt)], ['Started', exact(e.startedAt)], ['Ended', exact(e.endedAt)],
              t && ['Students', toLink(address('exam', { id, section: 'students' }), num(t.participants)), `${num(t.finished)} submitted, ${num(t.removed)} removed`], t && ['Answers', num(t.answered), t.averageScore === null || t.averageScore === undefined ? '' : `average score ${num(t.averageScore, 2)}`], t && ['Broken rules', toLink(address('exam', { id, section: 'students' }), `${plural(t.flagged, 'student')}`), `${plural(t.fullscreenExits, 'full-screen exit')}, ${plural(t.copyPasteAttempts, 'paste')}`]]))],
          students: () => { const pagesOf = ready ? Math.max(1, Math.ceil(more.total / SIZE)) : 1; return h('div.fill.fill-in', h('div.tools', Adm.searchBox('Name or roll number', filter.q, (q) => { filter = { ...filter, q, page: 1 }; tab.paint(); clearTimeout(typing); typing = setTimeout(() => tab.refresh(), 250); }), Adm.choice('Show', filter.state, [['', 'All students'], ['active', 'Writing'], ['finished', 'Submitted'], ['removed', 'Removed'], ['flagged', 'Broke a rule']], (v) => page({ state: v })), h('span.tools-gap'), ready && h('span.dim', plural(more.total, 'student')), btn('Previous page', { icon: 'up', iconOnly: true, off: filter.page <= 1 && 'This is the first page', onclick: () => page({ page: filter.page - 1 }) }), pagesOf > 1 && h('span.dim', `${filter.page} of ${pagesOf}`), btn('Next page', { icon: 'down', iconOnly: true, off: filter.page >= pagesOf && 'This is the last page', onclick: () => page({ page: filter.page + 1 }) })),
            roster.view({ fill: true, rows: ready ? more.items : null, loading: !ready, none: filter.q || filter.state ? 'No student matches' : 'Nobody has joined yet' })); },
          results: () => part('Ranking', { hint: ready ? `Out of ${num(more.maxScore, 2)} marks for ${plural(more.questionCount, 'question')}.` : '', tools: btn('Export', { icon: 'download', need: 'operate', onclick: () => exportResults(e) }) }, results.view({ rows: ready ? more.items : null, loading: !ready, none: 'No results yet' })),
          questions: () => (ready ? [part(`Questions`, { key: 'q' }, more.questions.length ? more.questions.map((q, i) => foldout(`q${q.id}`, `${i + 1}. ${q.title || q.name || q.id}`, `${typeName(q.type)}, ${num(q.marks, 1)} marks`, () => question(q, more.frozenAnswers[q.id]))) : Adm.empty('No questions yet')),
            more.datasets.length > 0 && part('Data sets', { key: 'd' }, more.datasets.map((d) => foldout(`d${d.id}`, d.name || d.id, plural(d.docCount, 'document'), () => Adm.jsonBlock(d.sample)))),
            part('Changes to the paper', { key: 'p' }, paper.view({ rows: more.room.paperAudit || [], none: 'No changes recorded' }))] : Adm.skeleton()),
          files: () => part('Files in the questions', {}, media.view({ rows: ready ? more.media : null, loading: !ready, none: 'No files' })),
          runs: () => part('Latest runs and submissions', {}, jobs.view({ rows: ready ? more.jobs : null, loading: !ready, none: 'Nothing has run' })),
          events: () => part('Changes and events of this exam', {}, events.view({ rows: ready ? more.items : null, loading: !ready, none: 'No events' })),
        };
        const foldout = (key, title, sub, inside) => h('div.fold', { key }, h('button', { type: 'button', 'aria-expanded': String(open.has(key)), onclick: () => { if (open.has(key)) open.delete(key); else open.add(key); tab.paint(); } }, Adm.icon(open.has(key) ? 'down' : 'right'), h('b', title), h('span.dim', sub)), open.has(key) && h('div.fold-body', inside()));
        return Adm.record({ tab, title: e.title, sub: `Room ${id}`, status: [examState(e.status), e.lockedByMentor && !ended && h('span.dim', 'Closed to new students')], section, sections: [['settings', 'Settings'], ['students', 'Students', e.participantCount], ['results', 'Results'], ['questions', 'Questions', e.questionCount], ['files', 'Files'], ['runs', 'Runs'], ['events', 'Events']],
          actions: [e.status === 'waiting' && btn('Start now', { icon: 'play', need: 'operate', onclick: () => startExam(e) }), live && btn('Add time', { icon: 'clock', need: 'operate', off: !e.settings.timed && 'It has no time limit', onclick: () => extendExam(e) }), !ended && btn(e.lockedByMentor ? 'Open to new students' : 'Close to new students', { icon: e.lockedByMentor ? 'unlock' : 'lock', need: 'operate', onclick: () => lockExam(e, !e.lockedByMentor) }), !ended && btn('End exam', { icon: 'stop', kind: 'danger', need: 'operate', onclick: () => endExam(e) }), btn('More actions', { icon: 'more', iconOnly: true, onclick: (ev) => Adm.menu(examActions({ ...e, timed: e.settings.timed }), ev.currentTarget) })] }, (body[section] || body.settings)());
      } };
  } });
  function question(q, frozen) {
    const known = ['id', 'type', 'title', 'name', 'text', 'marks', 'options', 'correctOption', 'correctOptions', 'testCases', 'expectedQuery', 'starterCode', 'media', 'allowedLanguages', 'language'], right = new Set([].concat(q.correctOptions || q.correctOption || (q.correctOption === 0 ? 0 : [])));
    const rest = Object.entries(q).filter(([k, v]) => !known.includes(k) && !Adm.isBlank(v) && !(Array.isArray(v) && !v.length));
    return [q.text && h('p.prose', q.text), q.options && q.options.length > 0 && h('ol.options', q.options.map((o, i) => h('li', { class: right.has(i) && 'is-right' }, String(o), right.has(i) && h('span.dim', 'Correct')))),
      q.expectedQuery && [h('h4', 'Expected query'), Adm.codeBlock(q.expectedQuery)], q.starterCode && [h('h4', 'Starter code'), Adm.codeBlock(q.starterCode)],
      q.testCases && q.testCases.length > 0 && [h('h4', 'Test cases'), h('table.cases', h('thead', h('tr', h('th', 'Input'), h('th', 'Expected output'), h('th', 'Shown to students'))), h('tbody', q.testCases.map((c) => h('tr', h('td', h('pre', c.input ?? c.stdin ?? '')), h('td', h('pre', c.expectedOutput ?? c.expected ?? c.output ?? '')), h('td', c.hidden || c.isHidden ? 'No' : 'Yes')))))],
      frozen && [h('h4', 'Fixed answer'), Adm.codeBlock(frozen)], facts([q.allowedLanguages && ['Languages', q.allowedLanguages.map((l) => Adm.LANGUAGES[l] || l).join(', ')], ...rest.map(([k, v]) => [Adm.words(k), Adm.plain(v)])])];
  }

  // ── One student in an exam ───────────────────────────────────────
  const VERDICTS = { accepted: 'Correct', wrong_answer: 'Wrong', partial: 'Partly correct', runtime_error: 'Crashed', compile_error: 'Did not compile', time_limit: 'Too slow' };
  Adm.kind('student', { area: 'exams', label: 'Student', icon: 'user', recent: true, create(tab) {
    const [room, id] = tab.id.split('~');
    return { every: 10, get title() { return this.data && this.data.participant.name; },
      load: async () => { const [work, exam] = await Promise.all([api(studentPath(room, id, '/submissions')), api(examPath(room, '/control'))]); return { ...work, exam }; },
      render() {
        const { participant: p, items, exam } = this.data, v = p.violations || {};
        return Adm.record({ tab, title: p.name, sub: p.rollNo, status: studentState(p, exam.status === 'ended'), actions: [p.finished || p.removed ? btn('Let back in', { icon: 'unlock', need: 'operate', off: exam.status === 'ended' && over, onclick: () => readmit(room, p) }) : btn('Submit for them', { icon: 'check', need: 'operate', off: exam.status === 'ended' && over, onclick: () => submitFor(room, p) }), !p.removed && btn('Remove', { icon: 'stop', kind: 'danger', need: 'operate', onclick: () => removeStudent(room, p) }), btn('More actions', { icon: 'more', iconOnly: true, onclick: (e) => Adm.menu(studentActions(room, p, exam.status === 'ended'), e.currentTarget) })] },
          part('Details', { key: 'facts' }, facts([['Exam', examLink(room, exam.title), `Room ${room}`], ['Account', person(p.accountId, p.account), p.account && p.account.email], ['Class', [p.branch, p.section].filter(Boolean).join(', section ')], ['Score', `${num(p.score, 2)} of ${num(exam.totalMarks, 2)}`, `${num(p.answered)} answered, ${num(p.correct)} correct`], ['Joined', exact(p.joinedAt)], ['Last answer', exact(p.lastSubmissionAt)], ['Submitted', p.finished ? exact(p.finishedAt) : 'Not yet'],
            ['Full-screen exits', `${num(v.fullscreenExits || 0)} of ${num(exam.settings.maxFullscreenExits)}`, v.lastFullscreenExitAt ? `last ${exact(v.lastFullscreenExitAt)}` : ''], ['Paste attempts', `${num(v.copyPasteAttempts || 0)} of ${num(exam.settings.maxCopyPasteAttempts)}`, v.lastCopyPasteAt ? `last ${exact(v.lastCopyPasteAt)}` : ''],
            p.removed && ['Removed', `${exact(p.removed.at)} by ${BY[p.removed.by] || p.removed.by}`, `${p.removed.reason || 'No reason given'}. ${p.removed.keepScore ? 'The score counts.' : 'The score does not count.'}`]])),
          part('Answers', { key: 'answers' }, items.length ? items.map((s) => {
            const g = s.graded || {}, a = s.answer || {}, text = a.code || a.query;
            return h('article.answer', { key: s.questionId }, h('header', h('b', s.questionTitle || s.questionId), g.verdict && state(VERDICTS[g.verdict] || Adm.words(g.verdict), g.correct ? 'good' : g.score > 0 ? 'warn' : 'bad'), h('span.dim', `${num(g.score, 2)} of ${num(g.maxScore, 2)}${g.total ? `, ${num(g.passed)} of ${num(g.total)} cases` : ''}${a.language ? `, ${Adm.LANGUAGES[a.language] || a.language}` : ''}`), h('span.dim', s.submittedAt ? time(s.submittedAt) : 'Draft only')),
              text ? Adm.codeBlock(text) : (a.selectedOptions || []).length ? h('p.prose', `Chose option ${a.selectedOptions.map((o) => o + 1).join(', ')}`) : h('p.dim', 'No answer saved'), g.error && Adm.note('error', 'bad', g.error));
          }) : Adm.empty('No answers yet')));
      } };
  } });

  // ── Meetings ─────────────────────────────────────────────────────
  const meetingPath = (id, rest = '') => `/meetings/${encodeURIComponent(id)}${rest}`;
  const endMeeting = (m) => settle(ask({ title: `End ${m.title}?`, text: `The call stops for ${plural(m.participantCount || 0, 'person', 'people')}, and nobody can join again.`, confirm: 'End meeting', danger: true, run: () => api(meetingPath(m.id, '/complete'), { method: 'POST' }) }), 'The meeting has ended.');
  const deleteMeeting = (m) => ask({ title: `Delete ${m.title}?`, text: `The room ${m.id}, its people and its chat are erased. This cannot be undone.`, confirm: 'Delete meeting', danger: true, type: m.id, run: async () => { await api(meetingPath(m.id), { method: 'DELETE' }); return true; } }).then((ok) => { if (ok) { Adm.closeTab(`meeting:${m.id}`); Adm.done(`${m.title} was deleted.`); } });
  const meetingActions = (m) => [{ label: 'Events', icon: 'events', run: () => Adm.go(address('events', { params: { target: m.id } })) }, { label: 'Copy room number', icon: 'copy', run: () => Adm.copy(m.id) }, null, { label: 'End meeting…', icon: 'stop', danger: true, need: 'operate', off: !m.isOpen && 'It is closed', run: () => endMeeting(m) }, { label: 'Delete…', icon: 'trash', danger: true, need: 'operate', run: () => deleteMeeting(m) }];
  const meetingState = (m) => state(m.isOpen ? 'Open' : 'Closed');

  Adm.kind('meetings', { single: true, area: 'meetings', label: 'Meetings', icon: 'meeting', create: (tab) => roomList(tab, { what: 'Meetings', first: 'open', choices: [['open', 'Open'], ['closed', 'Closed'], ['all', 'All']], onopen: (m) => Adm.go(address('meeting', { id: m.id })), find: (m) => `${m.title} ${m.id} ${m.hostName || ''} ${m.owner.email || ''}`,
    menu: (m) => [{ label: 'Open', icon: 'open', hint: 'Enter', run: () => Adm.go(address('meeting', { id: m.id })) }, null, ...meetingActions(m)],
    read: (status, limit, before) => api(`/meetings${Adm.query({ status: status === 'all' ? '' : status, limit, before })}`).then((d) => { d.items.forEach((m) => Adm.meet(m.ownerAccountId, m.owner)); return d; }), columns: [
      { key: 'title', label: 'Meeting', cell: (m) => toLink(address('meeting', { id: m.id }), m.title), sort: (m) => m.title }, { key: 'state', label: 'State', cell: meetingState, sort: (m) => (m.isOpen ? 0 : 1) }, { key: 'id', label: 'Room', cell: (m) => h('span.mono', m.id) }, { key: 'owner', label: 'Owner', cell: (m) => person(m.ownerAccountId, m.owner), sort: (m) => m.owner.name || '' },
      { key: 'people', label: 'People', num: true, cell: (m) => num(m.participantCount), sort: (m) => m.participantCount }, { key: 'who', label: 'In the call', low: true, cell: (m) => { const names = m.participants.map((p) => p.name).join(', '); return h('span.cut.dim', { title: names || null }, names); } }, { key: 'active', label: 'Last activity', cell: (m) => time(m.activeAt), sort: (m) => Date.parse(m.activeAt) }, { key: 'created', label: 'Created', low: true, cell: (m) => time(m.createdAt), sort: (m) => Date.parse(m.createdAt) }] }) });

  const MEETING_EVENTS = { chat: 'Chat message', reaction: 'Reaction', activity: 'Activity' };
  Adm.kind('meeting', { area: 'meetings', label: 'Meeting', icon: 'meeting', recent: true, create(tab) {
    const id = tab.id;
    let section = 'people', kind = '';
    const remove = (p) => settle(ask({ title: `Remove ${p.name || 'this person'}?`, text: 'Their call ends at once and this browser cannot join again.', confirm: 'Remove', danger: true, fields: [{ key: 'barAccount', label: 'Their account', kind: 'bool', value: false, on: 'Cannot join either', offLabel: 'May join from another browser' }], run: (v) => api(meetingPath(id, `/participants/${encodeURIComponent(p.peerId)}/remove`), { method: 'POST', body: { barAccount: !!v.barAccount } }) }), `${p.name || 'The person'} was removed.`);
    const people = new Grid({ label: 'People in the call', id: (p) => p.peerId, onchange: () => tab.paint(), menu: (p) => [p.accountId && { label: 'Open the account', icon: 'user', run: () => Adm.go(address('user', { id: p.accountId })) }, { label: 'Remove…', icon: 'stop', danger: true, need: 'operate', run: () => remove(p) }], columns: [
      { key: 'name', label: 'Name', cell: (p) => p.name || 'No name' }, { key: 'role', label: 'Role', cell: (p) => (p.isHost ? 'Host' : p.isCreator ? 'Creator' : 'Guest') }, { key: 'account', label: 'Account', cell: (p) => (p.accountId ? toLink(address('user', { id: p.accountId }), p.account.email || Adm.short(p.accountId)) : h('span.dim', 'None')) },
      { key: 'joined', label: 'Joined', cell: (p) => time(p.joinedAt) }, { key: 'seen', label: 'Last seen', cell: (p) => time(p.lastSeen) }, { key: 'peer', label: 'Browser ID', low: true, cell: (p) => h('span.mono.dim', p.peerId) }] });
    const log = new Grid({ label: 'What happened in the call', onchange: () => tab.paint(), columns: [{ key: 'at', label: 'Time', cell: (e) => time(e.createdAt) }, { key: 'kind', label: 'What', cell: (e) => MEETING_EVENTS[e.kind] || Adm.words(e.kind) }, { key: 'who', label: 'By', cell: (e) => e.senderName || Adm.short(e.peerId || '') }, { key: 'text', label: 'Content', wrap: true, cell: (e) => { const p = e.payload || {}; return p.message || p.text || p.emoji || Object.entries(p).map(([k, v]) => `${Adm.words(k)}: ${Adm.plain(v)}`).join(', '); } }] });
    return { every: 10, get title() { return this.data && (this.data.room.roomTitle || id); },
      route(next) { const to = next || 'people', changed = to !== section; section = to; return changed; },
      async load() { const [detail, events] = await Promise.all([api(meetingPath(id)), section === 'activity' ? api(meetingPath(id, `/events${Adm.query({ kind, limit: 200 })}`)) : null]); detail.participants.forEach((p) => Adm.meet(p.accountId, p.account)); return { ...detail, log: events || (this.data && this.data.log) }; },
      render() {
        const { room: r, owner, participants: inside, log: events } = this.data, m = { id, title: r.roomTitle || id, isOpen: r.isOpen, participantCount: inside.length };
        const body = {
          people: () => part('In the call now', { hint: r.isOpen ? '' : 'The meeting is closed.' }, people.view({ rows: inside, none: 'Nobody is in the call' })),
          activity: () => part('Chat and activity', { tools: events && Adm.choice('Show', kind, [['', 'Everything'], ...Object.entries(events.counts).map(([k, n]) => [k, `${MEETING_EVENTS[k] || Adm.words(k)} (${num(n)})`])], (v) => { kind = v; tab.refresh(); }) }, log.view({ rows: events && events.items, loading: !events, none: 'Nothing recorded' })),
          details: () => part('Details', {}, facts([['Room number', copyable(id)], ['State', meetingState(m)], ['Owner', person(r.ownerAccountId, owner), owner.email], ['Created', exact(r.createdAt)], ['Last activity', exact(r.activeAt)], ['Ended', exact(r.endedAt)], ['Host browser', r.hostPeerId ? h('span.mono', r.hostPeerId) : '']])),
        };
        return Adm.record({ tab, title: m.title, sub: `Room ${id}`, status: meetingState(m), section, sections: [['people', 'People', inside.length], ['activity', 'Activity'], ['details', 'Details']], actions: [r.isOpen && btn('End meeting', { icon: 'stop', kind: 'danger', need: 'operate', onclick: () => endMeeting(m) }), btn('More actions', { icon: 'more', iconOnly: true, onclick: (e) => Adm.menu(meetingActions(m), e.currentTarget) })] }, (body[section] || body.people)());
      } };
  } });

  // ── Explorer ─────────────────────────────────────────────────────
  const examPlaces = () => statusChoices.map(([v, label]) => ({ label, hash: address('exams', { params: v === 'active' ? {} : { status: v } }), icon: { live: 'play', waiting: 'clock', ended: 'check' }[v] || 'exam' }));
  Adm.area({ key: 'exams', label: 'Exams', icon: 'exam', places: examPlaces, explorer: () => [{ title: 'Show', items: examPlaces() }, Adm.roomGroup('Running now', 'exam', (Adm.pulse || {}).exams, 'live', 'No exam is running')] });
  const meetingPlaces = () => [['open', 'Open', 'meeting'], ['closed', 'Closed', 'check'], ['all', 'All', 'clock']].map(([v, label, icon]) => ({ label, icon, hash: address('meetings', { params: v === 'open' ? {} : { status: v } }) }));
  Adm.area({ key: 'meetings', label: 'Meetings', icon: 'meeting', places: meetingPlaces, explorer: () => [{ title: 'Show', items: meetingPlaces() }, Adm.roomGroup('Open now', 'meeting', (Adm.pulse || {}).meetings, 'open', 'No meeting is open')] });
})();
