// ═══════════════════════════════════════════════════════════════════
// ADMIN CONSOLE: the window
// ═══════════════════════════════════════════════════════════════════
// Activity bar, explorer, editor tabs, bottom panel, status bar, command palette, sign-in and live refresh.
//
// An area is a place in the activity bar; a kind is something that opens in a tab. Both register here
// (Adm.area, Adm.kind) from views-*.js. An address is #/kind[/id][/section][?filters], so every tab, record
// and filter can be linked, and the browser's Back and Forward move between them.
(() => {
  const { h, paint, api, address, icon, btn, num, plural, prefs, savePrefs, menu, notify, ask, ROLES, link } = Adm;
  const $ = (id) => document.getElementById(id);

  const areas = [], kinds = {}, commands = [];
  Adm.area = (definition) => areas.push(definition);
  Adm.kind = (name, definition) => { kinds[name] = { name, ...definition }; };
  Adm.command = (definition) => commands.push(definition);

  // ── Addresses ────────────────────────────────────────────────────
  function parse(hash) {
    const [path, search = ''] = String(hash || '').replace(/^#\/?/, '').split('?');
    const parts = path.split('/').filter(Boolean).map((p) => { try { return decodeURIComponent(p); } catch (_) { return p; } });
    const old = { audit: 'events' }[parts[0]];
    const kind = kinds[old || parts[0]] || kinds.overview, single = kind.single;
    const id = single ? '' : parts[1] || '';
    if (!single && !id) return parse(`#/${kind.area}`);
    return { kind, id, key: single ? kind.name : `${kind.name}:${id}`, section: parts[single ? 1 : 2] || '', params: Object.fromEntries(new URLSearchParams(search)) };
  }
  function go(hash, { replace = false } = {}) {
    if (hash === window.location.hash) { route(); return; }
    if (replace) { window.history.replaceState(null, '', hash); route(); } else window.location.hash = hash;
  }
  Adm.go = go;

  // ── Tabs ─────────────────────────────────────────────────────────
  const tabs = [];
  let active = null;

  class Tab {
    constructor(at, hash, title) {
      Object.assign(this, { key: at.key, kind: at.kind, id: at.id, hash, known: title || '', at: 0, loading: false, loaded: false, error: null, turn: 0 });
      this.view = at.kind.create(this);
      this.el = h('section.pane', { hidden: true, tabindex: '-1', 'data-kind': at.kind.name });
      $('panes').append(this.el);
    }
    get title() { return (this.loaded && this.view.title) || this.known || this.kind.label; }
    get dirty() { return !!this.view.dirty; }
    go(section, params, options) { go(address(this.kind.name, { id: this.id, section, params }), options); }
    async refresh(quiet = false) {
      if (quiet && this.loading) return;
      const turn = this.turn += 1;
      this.loading = true; this.quiet = quiet;
      if (!quiet) this.paint();
      try {
        const data = await this.view.load(quiet);
        if (turn !== this.turn) return;
        this.view.data = data;
        if (this.view.arrived) this.view.arrived(data);
        this.loaded = true; this.error = null; this.at = Date.now();
      } catch (error) {
        if (turn !== this.turn) return;
        this.error = error; this.at = Date.now();
      }
      this.loading = false;
      this.paint();
      if (this.loaded && this.title !== this.known) { this.known = this.title; remember(this); drawTabs(); rememberTabs(); }
    }
    paint() {
      if (this.el.hidden && this !== active) return;
      paint(this.el,
        this.loading && !this.quiet && this.loaded && h('div.progress', { key: 'progress', role: 'progressbar', 'aria-label': 'Loading' }),
        this.error && this.loaded && h('div.banner', { key: 'stale' }, icon('warn'), `Not refreshed: ${this.error.message} What you see is from ${new Date(this.seen || this.at).toLocaleTimeString('en-GB')}.`, btn('Try again', { kind: 'quiet', onclick: () => this.refresh() })),
        this.loaded ? this.view.render() : this.error ? this.failed() : Adm.skeleton(12));
      if (!this.error) this.seen = this.at;
      const on = this.el.querySelector('.sections .is-active');
      if (on && on !== this.shown) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      this.shown = on;
      if (this.dirty !== this.wasDirty) { this.wasDirty = this.dirty; drawTabs(); }
    }
    failed() {
      const gone = this.error.status === 404;
      return Adm.empty(gone ? `This ${this.kind.label.toLowerCase()} no longer exists` : 'This could not be loaded', gone ? 'It was deleted or has expired.' : this.error.message,
        h('div.row', !gone && btn('Try again', { onclick: () => this.refresh() }), !this.kind.single && btn('Close tab', { onclick: () => closeTab(this) })));
    }
  }
  const remember = (tab) => {
    if (tab.kind.single || !tab.kind.recent) return;
    const item = { hash: address(tab.kind.name, { id: tab.id }), title: tab.title, kind: tab.kind.name };
    savePrefs({ recent: [item, ...prefs.recent.filter((r) => r.hash !== item.hash)].slice(0, 12) });
    drawSide();
  };
  const rememberTabs = () => savePrefs({ tabs: tabs.map((t) => ({ hash: t.hash, title: t.known })) });

  function route() {
    if (!Adm.me) return;
    const at = parse(window.location.hash);
    let tab = tabs.find((t) => t.key === at.key);
    if (!tab) { tab = new Tab(at, window.location.hash); tabs.splice(active ? tabs.indexOf(active) + 1 : tabs.length, 0, tab); }
    tab.hash = window.location.hash || address('overview');
    const reload = tab.view.route ? tab.view.route(at.section, at.params) : false, changed = tab !== active;
    active = tab;
    tabs.forEach((t) => { t.el.hidden = t !== tab; });
    if (!tab.loaded || reload) tab.refresh(); else { tab.paint(); if (changed && Date.now() - tab.at > 5000) tab.refresh(true); }
    if (changed) document.body.classList.remove('side-over');
    rememberTabs();
    drawTabs(); drawRail(); drawSide();
    document.title = `${tab.title} · CodeLeaf admin`;
  }
  async function closeTab(tab, force = false) {
    if (!force && tab.dirty && !(await ask({ title: `Close ${tab.title}?`, text: 'It has changes that were not saved.', confirm: 'Discard changes', danger: true, run: async () => true }))) return;
    const at = tabs.indexOf(tab);
    if (at < 0) return;
    tabs.splice(at, 1);
    tab.el.remove();
    if (tab === active) { active = null; const next = tabs[at] || tabs[at - 1]; go(next ? next.hash : address('overview')); }
    rememberTabs(); drawTabs();
  }
  Adm.closeTab = (key) => { const tab = tabs.find((t) => t.key === key); if (tab) closeTab(tab, true); };      // its record is gone
  Adm.repaint = () => { if (active) active.paint(); };
  Adm.isActive = (tab) => tab === active;

  function drawTabs() {
    paint($('tabs'), tabs.map((tab) => h('div.tab', { key: tab.key, class: tab === active && 'is-active', role: 'presentation', onauxclick: (e) => { if (e.button === 1) { e.preventDefault(); closeTab(tab); } }, oncontextmenu: (e) => { e.preventDefault(); menu([
      { label: 'Close', icon: 'close', run: () => closeTab(tab), hint: 'Alt+W' }, { label: 'Close others', run: async () => { for (const t of tabs.filter((o) => o !== tab)) await closeTab(t); } },
      { label: 'Close all', run: async () => { for (const t of [...tabs]) await closeTab(t); } }, null, { label: 'Copy link', icon: 'copy', run: () => Adm.copy(window.location.href.split('#')[0] + tab.hash) }], { x: e.clientX, y: e.clientY }); } },
    h('button.tab-open', { type: 'button', role: 'tab', 'aria-selected': String(tab === active), tabindex: tab === active ? '0' : '-1', title: tab.title, onclick: () => go(tab.hash),
      onkeydown: (e) => { const by = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (by) { e.preventDefault(); stepTab(by); setTimeout(() => { const on = $('tabs').querySelector('[aria-selected="true"]'); if (on) on.focus(); }); } else if (e.key === 'Delete') closeTab(tab); } },
    icon(tab.kind.icon), h('span', tab.title), tab.dirty && h('i.tab-dirty', { title: 'Unsaved changes' })),
    h('button.tab-close', { type: 'button', tabindex: '-1', 'aria-label': `Close ${tab.title}`, onclick: () => closeTab(tab) }, icon('close')))));
    const on = $('tabs').querySelector('.is-active');
    if (on && (on !== drawTabs.shown || active.title !== drawTabs.title)) { drawTabs.shown = on; drawTabs.title = active.title; on.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
  }
  const stepTab = (by) => { if (tabs.length) go(tabs[(tabs.indexOf(active) + by + tabs.length) % tabs.length].hash); };

  // ── Activity bar and explorer ────────────────────────────────────
  const areaOf = (tab) => areas.find((a) => a.key === (tab && tab.kind.area)) || areas[0];
  function drawRail() {
    const here = areaOf(active), draw = (a) => {
      const flag = a.flag && a.flag();
      return h('a.rail-item', { key: a.key, href: address(a.key), class: a === here && 'is-active', 'aria-current': a === here ? 'page' : null, 'aria-label': flag ? `${a.label}, ${flag.text}` : a.label, 'data-tip': a.label,
        onclick: (e) => {
          const narrow = window.matchMedia('(max-width: 900px)').matches;
          if (a !== here) { const kept = tabs.find((t) => t.key === a.key); if (kept) { e.preventDefault(); go(kept.hash); } return; }
          e.preventDefault();
          if (active.key !== a.key) { const kept = tabs.find((t) => t.key === a.key); go(kept ? kept.hash : address(a.key)); } else if (narrow) document.body.classList.toggle('side-over'); else toggleSide();
        } }, icon(a.icon), flag && h('i.rail-flag', { class: `flag-${flag.tone}` }));
    };
    paint($('rail'), h('div.rail-group', areas.filter((a) => !a.foot).map(draw)), h('div.rail-group', areas.filter((a) => a.foot).map(draw)));
    if (here !== drawRail.shown) { drawRail.shown = here; const on = $('rail').querySelector('.is-active'); if (on) on.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
  }
  // An area's explorer() returns groups: { title, items: [{ label, hash, icon, count, tone, on, menu }], none, tools }
  function drawSide() {
    if (!active) return;
    const area = areaOf(active), groups = area.explorer().filter(Boolean);
    const recent = prefs.recent.filter((r) => kinds[r.kind] && kinds[r.kind].area === area.key);
    if (recent.length) groups.push({ title: 'Recently opened', items: recent.slice(0, 6).map((r) => ({ label: r.title, hash: r.hash, icon: kinds[r.kind].icon })) });
    const here = window.location.hash || address('overview');
    paint($('side'), h('header.side-head', { key: 'head' }, h('h2', area.label), area.tools && area.tools(), btn('Hide the explorer', { icon: 'side', iconOnly: true, onclick: () => { document.body.classList.remove('side-over'); if (!window.matchMedia('(max-width: 900px)').matches) toggleSide(false); } })),
      h('div.side-body', { key: `body-${area.key}`, onkeydown: sideKey }, groups.map((group) => {
        const name = `${area.key}/${group.title}`, shut = prefs.collapsed.includes(name);
        return h('section.group', { key: name },
          h('h3', h('button', { type: 'button', 'aria-expanded': String(!shut), onclick: () => { savePrefs({ collapsed: shut ? prefs.collapsed.filter((c) => c !== name) : [...prefs.collapsed, name] }); drawSide(); } }, icon(shut ? 'right' : 'down'), group.title), group.count !== undefined && h('span.count', num(group.count))),
          !shut && (group.items.length ? group.items.map((item) => h('a.leaf', { key: item.hash + item.label, href: item.hash, class: (item.on !== undefined ? item.on : item.hash === here) && 'is-active', 'aria-current': (item.on !== undefined ? item.on : item.hash === here) ? 'true' : null, title: item.title || item.label,
            onclick: () => document.body.classList.remove('side-over'), oncontextmenu: item.menu && ((e) => { e.preventDefault(); menu(item.menu, { x: e.clientX, y: e.clientY }); }) },
          item.tone ? h('i.dot', { class: `dot-${item.tone}` }) : icon(item.icon || 'file'), h('span', item.label), item.count !== undefined && h('span.count', typeof item.count === 'number' ? num(item.count) : item.count)))
            : h('p.side-none', group.none || 'None')));
      })));
  }
  function sideKey(e) {
    const by = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!by) return;
    const all = [...e.currentTarget.querySelectorAll('a.leaf, h3 button')], next = all[all.indexOf(document.activeElement) + by];
    e.preventDefault();
    if (next) next.focus();
  }
  function toggleSide(open = !prefs.sideOpen) { savePrefs({ sideOpen: open }); layout(); }
  function togglePanel(open = !prefs.panelOpen) { savePrefs({ panelOpen: open }); layout(); drawPanel(); if (open) readPanel(); }
  Adm.layout = layout;
  Adm.refreshSide = drawSide;
  function layout() {
    const root = $('app');
    root.classList.toggle('no-side', !prefs.sideOpen);
    root.classList.toggle('no-panel', !prefs.panelOpen);
    root.style.setProperty('--side', `${prefs.side}px`);
    root.style.setProperty('--panel', `${prefs.panel}px`);
    $('side-grip').setAttribute('aria-valuenow', prefs.side);
    $('panel-grip').setAttribute('aria-valuenow', prefs.panel);
  }
  // Drag, or arrows when focused.
  function grip(node, name, low, high, size) {
    const set = (value) => { savePrefs({ [name]: Math.round(Math.max(low, Math.min(high(), value))) }); layout(); };
    node.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      node.setPointerCapture(e.pointerId);
      const start = size(e), from = prefs[name], move = (m) => set(from + size(m) - start);
      node.classList.add('is-moving');
      node.addEventListener('pointermove', move);
      node.addEventListener('pointerup', () => { node.classList.remove('is-moving'); node.removeEventListener('pointermove', move); }, { once: true });
    });
    node.addEventListener('keydown', (e) => { const by = { ArrowRight: 16, ArrowLeft: -16, ArrowUp: 16, ArrowDown: -16 }[e.key]; if (by) { e.preventDefault(); set(prefs[name] + by); } });
    node.addEventListener('dblclick', () => set(name === 'side' ? 236 : 190));
  }

  // ── Bottom panel ─────────────────────────────────────────────────
  const PANELS = {
    events: { label: 'Events', load: () => api('/events?limit=60'), none: 'No events yet' },
    requests: { label: 'Requests', load: () => api('/requests/log?limit=60'), none: 'No requests recorded yet' },
    failures: { label: 'Failures', load: () => api('/requests/log?limit=60&minStatus=400'), none: 'No failed requests' },
  };
  const panel = { data: {}, error: '', loading: false, at: 0, find: '', grids: {} };
  function panelGrid(name) {
    if (!panel.grids[name]) panel.grids[name] = name === 'events'
      ? new Adm.Grid({ label: 'Latest events', dense: true, onchange: drawPanel, columns: Adm.eventColumns(true), onopen: (e) => go(address('events', { params: { target: e.target, ...(e.target ? {} : { source: e.source }) } })) })
      : new Adm.Grid({ label: name === 'requests' ? 'Latest requests' : 'Latest failed requests', dense: true, onchange: drawPanel, columns: Adm.requestColumns(true), onopen: (r) => go(address('requests', { section: name === 'requests' ? 'all' : 'failed', params: r.userId ? { userId: r.userId } : {} })) });
    return panel.grids[name];
  }
  async function readPanel(quiet = false) {
    if (!prefs.panelOpen || (quiet && panel.loading)) return;
    const name = PANELS[prefs.panelTab] ? prefs.panelTab : 'events';
    panel.loading = true;
    try {
      const { items } = await PANELS[name].load();
      items.forEach((item) => (item.actor ? item.actor.kind === 'user' && Adm.meet(item.actor.id, item.actor) : Adm.meet(item.userId, item)));
      panel.data[name] = items; panel.error = '';
    } catch (error) { panel.error = error.message; }
    panel.loading = false; panel.at = Date.now();
    drawPanel();
  }
  function drawPanel() {
    if (!prefs.panelOpen) { paint($('panel')); return; }
    const name = PANELS[prefs.panelTab] ? prefs.panelTab : 'events', all = panel.data[name], find = panel.find.trim().toLowerCase();
    const rows = all && find ? all.filter((row) => JSON.stringify(row).toLowerCase().includes(find)) : all;
    paint($('panel'), h('header.panel-head', { key: 'head' },
      h('div.panel-tabs', { role: 'tablist' }, Object.entries(PANELS).map(([key, p]) => h('button.panel-tab', { key, type: 'button', role: 'tab', 'aria-selected': String(key === name), class: key === name && 'is-active', onclick: () => { savePrefs({ panelTab: key }); drawPanel(); readPanel(); } }, p.label))),
      panel.error && h('span.bad', { title: panel.error }, 'Not refreshed'),
      h('input.ide-input', { type: 'search', placeholder: 'Filter these rows', 'aria-label': 'Filter the panel', value: panel.find, oninput: (e) => { panel.find = e.target.value; drawPanel(); } }),
      btn('Hide the panel', { icon: 'close', iconOnly: true, onclick: () => togglePanel(false) })),
    h('div.panel-body', { key: `body-${name}` }, panelGrid(name).view({ rows, loading: !all && !panel.error, none: find ? 'No row matches' : PANELS[name].none })));
  }

  // ── Status bar ───────────────────────────────────────────────────
  const slow = { live: null, limits: null, at: 0 };       // read every 30 s: the last 15 minutes and the load
  Adm.slow = slow;
  const LEVELS = { quiet: 'quiet', normal: 'normal', busy: 'busy', very_busy: 'very busy' };
  function drawStatus() {
    const { pulse } = Adm, q = pulse && pulse.queue, on = pulse && pulse.platform, r = slow.live && slow.live.requests, load = slow.limits && slow.limits.load;
    const item = (label, hash, tone, title) => h('a.stat', { href: hash, class: tone && `stat-${tone}`, title }, label);
    paint($('status'),
      h('button.stat', { type: 'button', class: link.ok ? '' : 'stat-bad', title: prefs.refresh ? 'Pause the live refresh' : 'Resume the live refresh', onclick: () => setRefresh(prefs.refresh ? 0 : 5) },
        h('i.dot', { class: !link.ok ? 'dot-bad' : prefs.refresh ? 'dot-good' : 'dot-off' }), !link.ok ? 'Not connected, retrying' : !prefs.refresh ? 'Paused' : `Live, every ${prefs.refresh} s`),
      load && load.available && item(`Load ${LEVELS[load.level] || load.level}`, address('limits'), load.level === 'busy' ? 'warn' : load.level === 'very_busy' ? 'bad' : '', 'How busy the platform is right now'),
      q && item(q.enabled ? `Queue ${num(q.queued)} waiting, ${num(q.running)} of ${num(q.slots)} running` : 'Queue off', address('queue'), !q.enabled || q.oldestWaitingSeconds > 30 ? 'warn' : ''),
      r && item(`${plural(r.serverErrors || 0, 'server error')} in 15 min`, address('requests', { section: 'failed', params: { status: '5xx' } }), r.serverErrors ? 'bad' : '', `${num(r.errors)} of ${num(r.requests)} requests failed or were refused`),
      on && (on.maintenance ? item('Maintenance is on', address('features'), 'bad') : on.disabledFeatures.length ? item(`${plural(Adm.switchedOff(on).length, 'feature')} off`, address('features'), 'warn') : item('All features on', address('features'))),
      h('span.stat-gap'),
      h('a.stat', { href: address('settings') }, icon('user'), `${Adm.me.email}, ${(ROLES[Adm.role] || Adm.role).toLowerCase()}`),
      h('button.stat', { type: 'button', 'aria-pressed': String(prefs.panelOpen), title: 'Events, requests and failures (Ctrl+J)', onclick: () => togglePanel() }, icon('panel'), h('span.wide', 'Panel')));
  }
  function setRefresh(seconds) { savePrefs({ refresh: seconds }); drawStatus(); drawBar(); if (seconds) tick(); Adm.repaint(); }
  Adm.setRefresh = setRefresh;

  // ── Title bar ────────────────────────────────────────────────────
  function drawBar() {
    paint($('bar'), h('button.bar-menu.ide-btn.ide-btn-icon', { type: 'button', 'aria-label': 'Show the explorer', onclick: () => document.body.classList.toggle('side-over') }, icon('side')),
      h('span.bar-name', h('img', { src: $('emblem').src, alt: '', width: '16', height: '16' }), 'CodeLeaf admin'),
      h('button.bar-find', { type: 'button', onclick: () => palette() }, icon('search'), h('span', 'Search or run a command'), h('kbd.ide-kbd', 'Ctrl K')),
      h('span.bar-tools', btn(prefs.refresh ? 'Pause the live refresh' : 'Resume the live refresh', { icon: prefs.refresh ? 'pause' : 'play', iconOnly: true, onclick: () => setRefresh(prefs.refresh ? 0 : 5) }), btn('Refresh now (Alt+R)', { icon: 'refresh', iconOnly: true, onclick: () => Adm.refreshAll() })));
  }

  // ── Live refresh ─────────────────────────────────────────────────
  // Only what can be seen is read: the open tab, the panel when it is open, and the status bar. Nothing is
  // read while the browser tab is hidden, while paused, or while the sign-in window waits.
  let pulseAt = 0, pulsing = false;
  async function readPulse() {
    if (pulsing) return;
    pulsing = true;
    try {
      const pulse = await api('/pulse');
      Adm.pulse = pulse;
      ((pulse.exams && pulse.exams.live) || []).forEach((e) => Adm.meet(e.mentorId, e.mentor));
      ((pulse.meetings && pulse.meetings.open) || []).forEach((m) => Adm.meet(m.ownerAccountId, m.owner));
    } catch (_) { /* the status bar says so */ }
    pulsing = false; pulseAt = Date.now();
    drawStatus(); drawRail(); drawSide();
    if (active && active.view.pulse) active.paint();
  }
  async function readSlow() {
    slow.at = Date.now();
    const [live, limits] = await Promise.allSettled([api('/live?window=15'), api('/rate-limits')]);
    if (live.status === 'fulfilled') slow.live = live.value;
    if (limits.status === 'fulfilled') slow.limits = limits.value;
    drawStatus();
  }
  function tick() {
    if (!Adm.me || document.hidden || Adm.signingIn || !prefs.refresh) return;
    const now = Date.now() + 500, step = prefs.refresh * 1000;      // the clock below ticks once a second
    if (now - pulseAt >= step) readPulse();
    if (now - slow.at >= Math.max(30000, step)) readSlow();
    if (prefs.panelOpen && now - panel.at >= step) readPanel(true);
    if (active && active.view.every && now - active.at >= Math.max(step, active.view.every * 1000)) active.refresh(true);
  }
  Adm.refreshAll = () => { if (active) active.refresh(); readPulse(); readPanel(); };

  // Run a change, say how it went, and show its effect at once. Returns the answer, or undefined when it failed.
  Adm.act = async (run, done) => {
    try {
      const result = await run();
      const text = typeof done === 'function' ? done(result) : done;
      if (text) notify(text);
      Adm.refreshAll();
      return result;
    } catch (error) { notify(error.message, 'bad'); return undefined; }
  };

  Adm.done = (text) => { notify(text); Adm.refreshAll(); };

  // ── Command palette ──────────────────────────────────────────────
  // Views, saved filters and actions at once; users from the server; running exams, open meetings and
  // recent records from what is loaded; an exam, meeting or job number opens directly.
  const rooms = { exams: [], meetings: [], at: 0 };
  async function readRooms() {
    if (Date.now() - rooms.at < 15000) return;
    rooms.at = Date.now();
    const [exams, meetings] = await Promise.allSettled([api('/exams?status=&limit=100'), api('/meetings?status=open&limit=50')]);
    if (exams.status === 'fulfilled') rooms.exams = exams.value.items;
    if (meetings.status === 'fulfilled') rooms.meetings = meetings.value.items;
  }
  function palette(start = '') {
    if (document.querySelector('.palette')) return;
    const origin = document.activeElement;
    let text = start, at = 0, found = [], people = [], turn = 0, waiting = 0, searching = false;
    const box = h('dialog.palette', { 'aria-label': 'Search or run a command' });
    const close = (run) => { clearTimeout(waiting); box.close(); box.remove(); if (run) run(); else if (origin && origin.isConnected) origin.focus({ preventScroll: true }); };
    const words = () => text.replace(/^>/, '').trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matches = (label) => { const l = label.toLowerCase(); return words().every((w) => l.includes(w)); };
    const list = () => {
      const only = text.startsWith('>'), term = text.trim(), out = [];
      const add = (group, items) => items.forEach((item, i) => out.push({ ...item, group: i ? '' : group }));
      if (!only && /^\d{11}$/.test(term.replace(/\s/g, ''))) { const id = term.replace(/\s/g, ''); add('Open by number', [{ label: `Exam ${id}`, icon: 'exam', run: () => go(address('exam', { id })) }, { label: `Meeting ${id}`, icon: 'meeting', run: () => go(address('meeting', { id })) }]); }
      if (!only && /^job_\w+$/.test(term)) add('Open by number', [{ label: `Job ${term}`, icon: 'queue', run: () => go(address('job', { id: term })) }]);
      if (!only && !term) add('Recently opened', prefs.recent.slice(0, 5).map((r) => ({ label: r.title, note: kinds[r.kind] && kinds[r.kind].label, icon: (kinds[r.kind] || {}).icon, run: () => go(r.hash) })));
      if (!only && term) {
        add('People', people.map((u) => ({ label: u.name || u.email, note: u.email, icon: 'user', run: () => go(address('user', { id: u.id })) })));
        add('Exams', rooms.exams.filter((e) => matches(`${e.title} ${e.id} ${e.mentor.name || ''} ${e.mentor.email || ''}`)).slice(0, 6).map((e) => ({ label: e.title, note: `${e.status}, ${e.id}`, icon: 'exam', run: () => go(address('exam', { id: e.id })) })));
        add('Meetings', rooms.meetings.filter((m) => matches(`${m.title} ${m.id} ${m.hostName || ''}`)).slice(0, 6).map((m) => ({ label: m.title, note: m.id, icon: 'meeting', run: () => go(address('meeting', { id: m.id })) })));
      }
      if (!only) add('Go to', [...areas.map((a) => ({ label: a.label, icon: a.icon, run: () => go(address(a.key)) })), ...areas.flatMap((a) => (a.places ? a.places().map((p) => ({ label: `${a.label}: ${p.label}`, icon: a.icon, run: () => go(p.hash) })) : []))].filter((c) => matches(c.label) && (term || !c.label.includes(':'))));
      add('Commands', commands.filter((c) => matches(c.label)).map((c) => ({ ...c, off: Adm.refusal(c.need) })));
      return out;
    };
    const search = () => {
      clearTimeout(waiting);
      const term = text.trim(), mine = turn += 1;
      if (term.length < 2 || term.startsWith('>')) { people = []; searching = false; return; }
      searching = true;
      waiting = setTimeout(async () => {
        // People as soon as they are found; rooms whenever their lists arrive.
        readRooms().then(() => mine === turn && box.isConnected && draw());
        const [reply] = await Promise.allSettled([api(`/users${Adm.query({ q: term, limit: 8 })}`)]);
        if (mine !== turn || !box.isConnected) return;
        people = reply.status === 'fulfilled' ? reply.value.items : [];
        searching = false;
        draw();
      }, 180);
    };
    const run = (item) => { if (item && !item.off) close(item.run); };
    const draw = () => {
      found = list();
      at = Math.max(0, Math.min(at, found.length - 1));
      paint(box, h('div.palette-in', icon('search'), h('input', { type: 'text', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'palette-list', 'aria-activedescendant': found.length ? `pal-${at}` : null, 'aria-label': 'Search or run a command', placeholder: 'A name, e-mail, exam, meeting, job or command', autocomplete: 'off', spellcheck: 'false', value: text,
        oninput: (e) => { text = e.target.value; at = 0; search(); draw(); },
        onkeydown: (e) => {
          const moves = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 };
          if (moves[e.key]) { e.preventDefault(); at = Math.max(0, Math.min(found.length - 1, at + moves[e.key])); draw(); const on = box.querySelector('.is-on'); if (on) on.scrollIntoView({ block: 'nearest' }); } else if (e.key === 'Enter') { e.preventDefault(); run(found[at]); }
        } }), searching && h('span.dim', 'Searching…')),
      h('div.palette-list', { id: 'palette-list', role: 'listbox' }, found.length ? found.map((item, i) => [item.group && h('div.palette-group', item.group),
        h('div.palette-item', { id: `pal-${i}`, role: 'option', 'aria-selected': String(i === at), 'aria-disabled': item.off ? 'true' : null, class: i === at && 'is-on', onclick: () => run(item), onpointermove: () => { if (at !== i) { at = i; draw(); } } }, icon(item.icon || 'right'), h('span', item.label), h('small', item.off || item.note), item.keys && h('kbd.ide-kbd', item.keys))]) : h('p.side-none', searching ? 'Searching…' : 'Nothing found')));
    };
    box.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
    box.addEventListener('pointerdown', (e) => { if (e.target === box) close(); });
    document.body.append(box);
    draw();
    readRooms().then(() => box.isConnected && draw());
    box.showModal();
    const input = box.querySelector('input');
    input.focus();
    input.setSelectionRange(text.length, text.length);
  }
  Adm.palette = palette;

  // ── Sign-in ──────────────────────────────────────────────────────
  // The same window opens at the start and over the page when the session ends; the page behind it stays.
  Adm.askSignIn = ({ expired = false } = {}) => new Promise((resolve) => {
    let email = (Adm.me && Adm.me.email) || '', password = '', shown = false, busy = false, error = '', caps = false;
    const box = h('dialog.signin', { 'aria-labelledby': 'signin-title', class: expired && 'signin-over' });
    const submit = async () => {
      if (busy) return;
      if (!email.trim() || !password) { error = 'Enter your e-mail address and password.'; draw(); return; }
      busy = true; error = ''; draw();
      try {
        const session = await api('/auth/login', { method: 'POST', signingIn: true, body: { email: email.trim(), password } });
        Adm.adopt(session);
        box.close(); box.remove();
        if (expired) { drawStatus(); drawTabs(); Adm.repaint(); notify('Signed in again.'); }
        resolve();
      } catch (e) {
        busy = false; password = ''; error = e.message.replace('Invalid administrator credentials.', 'The e-mail address or password is wrong.');
        draw();
        box.querySelector('#signin-password').focus();
      }
    };
    const draw = () => paint(box, h('div.win',
      h('header.win-bar', h('img', { src: $('emblem').src, alt: '', width: '15', height: '15' }), 'CodeLeaf admin'),
      h('aside.win-side', h('h2', 'In this console'), [['overview', 'Control room', 'Servers, databases, exams and meetings as they are now'], ['users', 'People and rooms', 'Edit, stop or remove any account, exam or meeting'], ['features', 'Features and limits', 'Switch parts of CodeLeaf on or off, and set how fast people may work'], ['events', 'Audit', 'Every change made here is recorded with your name']].map(([name, title, text]) => h('div.win-item', icon(name), h('div', h('strong', title), h('span', text))))),
      h('div.win-tabs', h('span.ide-tab.is-active', 'Sign in')),
      h('form.win-form', { novalidate: true, onsubmit: (e) => { e.preventDefault(); submit(); } },
        h('h1', { id: 'signin-title' }, expired ? 'Your session ended' : 'Administrator sign-in'),
        h('p.dim', expired ? 'Sign in again to go on. Your open tabs and unsaved changes are still here.' : 'This account is separate from the ones students and mentors use.'),
        h('div.win-row', h('label', { for: 'signin-email' }, 'Email'), h('input.ide-input', { id: 'signin-email', type: 'email', autocomplete: 'username', value: email, disabled: busy, 'aria-invalid': error ? 'true' : null, oninput: (e) => { email = e.target.value; } })),
        h('div.win-row', h('label', { for: 'signin-password' }, 'Password'), h('span.win-pass', h('input.ide-input', { id: 'signin-password', type: shown ? 'text' : 'password', key: 'pw', autocomplete: 'current-password', value: password, disabled: busy, 'aria-invalid': error ? 'true' : null, 'aria-describedby': 'signin-error',
          oninput: (e) => { password = e.target.value; }, onkeyup: (e) => { const on = e.getModifierState && e.getModifierState('CapsLock'); if (on !== caps) { caps = on; draw(); } } }), h('button.lnk', { type: 'button', 'aria-pressed': String(shown), onclick: () => { shown = !shown; draw(); box.querySelector('#signin-password').focus(); } }, shown ? 'Hide' : 'Show'))),
        h('div.win-row', h('span'), h('div', h('p.bad', { id: 'signin-error', role: 'alert' }, error), caps && !error && h('p.dim', 'Caps Lock is on'),
          h('button.ide-btn.ide-btn-primary', { type: 'submit', disabled: busy, 'aria-busy': busy ? 'true' : null }, busy ? 'Signing in…' : 'Sign in')))),
      h('footer.win-foot', h('span', window.location.host), h('span', h('kbd.ide-kbd', 'Enter'), ' Sign in'))));
    draw();
    box.addEventListener('cancel', (e) => e.preventDefault());
    document.body.append(box);
    box.showModal();
    box.querySelector(email ? '#signin-password' : '#signin-email').focus();
  });
  Adm.signOut = async () => {
    if (tabs.some((t) => t.dirty) && !(await ask({ title: 'Sign out?', text: 'Some tabs have changes that were not saved.', confirm: 'Sign out', danger: true, run: async () => true }))) return;
    try { await api('/auth/logout', { method: 'POST', signingIn: true }); } catch (_) { /* the session may have ended already */ }
    Adm.leaving = true;
    window.location.reload();
  };

  // ── Keyboard ─────────────────────────────────────────────────────
  document.addEventListener('keydown', (e) => {
    if (!Adm.me || Adm.signingIn) return;
    const ctrl = e.ctrlKey || e.metaKey, name = e.key.toLowerCase(), modal = document.querySelector('dialog[open]');
    const stop = (run) => { e.preventDefault(); run(); };
    if (ctrl && e.shiftKey && name === 'p') { if (!modal) stop(() => palette('>')); else e.preventDefault(); return; }
    if (ctrl && name === 'k') { if (!modal) stop(() => palette()); else e.preventDefault(); return; }
    if (modal) return;
    if (ctrl && name === 'b') stop(() => (window.matchMedia('(max-width: 900px)').matches ? document.body.classList.toggle('side-over') : toggleSide()));
    else if (ctrl && (name === 'j' || name === '`')) stop(() => togglePanel());
    else if (ctrl && name === 's') stop(() => { const forms = [...active.el.querySelectorAll('form.props[data-dirty]')], mine = forms.find((f) => f.contains(document.activeElement)) || forms[0]; if (mine) mine.requestSubmit(); });
    else if (e.altKey && name === 'w') stop(() => active && closeTab(active));
    else if (e.altKey && name === 'r') stop(() => Adm.refreshAll());
    else if (e.altKey && (name === 'pagedown' || name === 'pageup')) stop(() => stepTab(name === 'pagedown' ? 1 : -1));
    else if (name === 'escape' && document.body.classList.contains('side-over')) document.body.classList.remove('side-over');
    else if (name === '/' && !e.target.closest('input, textarea, select')) { const find = active && active.el.querySelector('input[type="search"]'); if (find) stop(() => { find.focus(); find.select(); }); }
  });

  // ── Start ────────────────────────────────────────────────────────
  Adm.start = async () => {
    try { Adm.adopt(await api('/auth/me', { signingIn: true })); } catch (error) { await Adm.askSignIn(); }
    $('app').hidden = false;
    layout();
    grip($('side-grip'), 'side', 170, () => Math.min(480, window.innerWidth * 0.4), (e) => e.clientX);
    grip($('panel-grip'), 'panel', 90, () => window.innerHeight * 0.65, (e) => -e.clientY);
    for (const kept of prefs.tabs) { const at = parse(kept.hash); if (!tabs.some((t) => t.key === at.key)) tabs.push(new Tab(at, kept.hash, kept.title)); }
    if (!window.location.hash) window.history.replaceState(null, '', address('overview'));
    window.addEventListener('hashchange', route);
    window.addEventListener('beforeunload', (e) => { if (!Adm.leaving && tabs.some((t) => t.dirty)) e.preventDefault(); });
    document.addEventListener('visibilitychange', tick);
    $('scrim').addEventListener('click', () => document.body.classList.remove('side-over'));
    drawBar(); drawStatus(); route(); drawPanel();
    readPulse(); readSlow(); readPanel();
    setInterval(tick, 1000);
  };
})();
