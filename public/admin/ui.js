// ═══════════════════════════════════════════════════════════════════
// ADMIN CONSOLE: controls
// ═══════════════════════════════════════════════════════════════════
// Icons, buttons, context menus, dialogs, results, the property grid (Form), tables (Grid) and line charts.
(() => {
  const { h, paint, can, refusal, exact, num, NONE, isBlank, toDate } = Adm;

  // ── Icons: 16px strokes ──────────────────────────────────────────
  const DRAWINGS = {
    overview: '<path d="M1.5 8.5h3l2-5 3 9 2-4h3"/>',
    users: '<circle cx="6" cy="5.5" r="2.5"/><path d="M1.5 13.5c0-2.5 2-4 4.5-4s4.5 1.5 4.5 4M10.5 3.2a2.5 2.5 0 0 1 0 4.6M12.2 9.9c1.4.6 2.3 1.8 2.3 3.6"/>',
    user: '<circle cx="8" cy="5.2" r="2.7"/><path d="M2.8 13.8c0-2.7 2.3-4.3 5.2-4.3s5.2 1.6 5.2 4.3"/>',
    exam: '<rect x="3" y="2.5" width="10" height="11.5" rx="1"/><path d="M6 2.5V1.6h4v.9M5.6 8.3l1.6 1.6 3.2-3.4"/>',
    meeting: '<rect x="1.5" y="4" width="8.5" height="8" rx="1"/><path d="m10 7 4.5-2.2v6.4L10 9"/>',
    queue: '<path d="M2 4h12M2 8h12M2 12h7"/><path d="m11.5 10.5 3 1.5-3 1.5z"/>',
    requests: '<path d="M4.5 13V3M2 5.5 4.5 3 7 5.5M11.5 3v10M9 10.5l2.5 2.5 2.5-2.5"/>',
    limits: '<path d="M2 11.5a6 6 0 1 1 12 0"/><path d="m8 11 2.6-3.8"/><circle cx="8" cy="11.3" r=".8"/>',
    features: '<rect x="1.5" y="3" width="13" height="4.4" rx="2.2"/><circle cx="4" cy="5.2" r="1"/><rect x="1.5" y="9" width="13" height="4.4" rx="2.2"/><circle cx="12" cy="11.2" r="1"/>',
    services: '<rect x="2" y="2.5" width="12" height="4.5" rx="1"/><rect x="2" y="9" width="12" height="4.5" rx="1"/><path d="M4.5 4.8h.1M4.5 11.3h.1M7 4.8h4.5M7 11.3h4.5"/>',
    database: '<ellipse cx="8" cy="3.8" rx="5" ry="2"/><path d="M3 3.8v8.4c0 1.1 2.2 2 5 2s5-.9 5-2V3.8M3 8c0 1.1 2.2 2 5 2s5-.9 5-2"/>',
    events: '<path d="M2.2 8a5.8 5.8 0 1 0 1.7-4.1L2.2 5.6M2.2 2.4v3.2h3.2"/><path d="M8 5v3.2l2.2 1.3"/>',
    settings: '<circle cx="8" cy="8" r="2"/><path d="M8 1.8v1.7M8 12.5v1.7M1.8 8h1.7M12.5 8h1.7M3.6 3.6l1.2 1.2M11.2 11.2l1.2 1.2M12.4 3.6l-1.2 1.2M4.8 11.2l-1.2 1.2"/>',
    search: '<circle cx="7" cy="7" r="4.3"/><path d="m10.2 10.2 3.8 3.8"/>',
    refresh: '<path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9l1.6 1.5M13.5 2.4v3.2h-3.2"/>',
    pause: '<path d="M5.5 3.5v9M10.5 3.5v9"/>', play: '<path d="M4.5 3v10l8-5z"/>',
    close: '<path d="m4 4 8 8M12 4l-8 8"/>', more: '<path d="M3.5 8h.1M8 8h.1M12.5 8h.1" stroke-width="2"/>',
    right: '<path d="m6 3.5 4.5 4.5L6 12.5"/>', down: '<path d="M3.5 6 8 10.5 12.5 6"/>', up: '<path d="M3.5 10 8 5.5l4.5 4.5"/>',
    check: '<path d="m3 8.5 3.2 3.2L13 5"/>', plus: '<path d="M8 3v10M3 8h10"/>',
    info: '<circle cx="8" cy="8" r="6"/><path d="M8 7.3v3.5M8 5.1v.1"/>',
    warn: '<path d="M8 2.2 14.3 13.2H1.7z"/><path d="M8 6.6v3M8 11.3v.1"/>',
    error: '<circle cx="8" cy="8" r="6"/><path d="M8 4.9v3.7M8 10.9v.1"/>',
    lock: '<rect x="3" y="7" width="10" height="7" rx="1"/><path d="M5.2 7V5a2.8 2.8 0 0 1 5.6 0v2"/>',
    unlock: '<rect x="3" y="7" width="10" height="7" rx="1"/><path d="M5.2 7V5a2.8 2.8 0 0 1 5.4-1"/>',
    trash: '<path d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4M6.7 6.5v4.5M9.3 6.5v4.5"/>',
    key: '<circle cx="5" cy="11" r="2.8"/><path d="m7 9 6-6M10.8 5.2l2 2"/>',
    download: '<path d="M8 2.5v7.8M4.8 7.3 8 10.5l3.2-3.2M2.5 13.5h11"/>',
    signout: '<path d="M6.5 13.5h-4v-11h4M6.5 8h7.5M11 5l3 3-3 3"/>',
    mail: '<rect x="1.8" y="3.5" width="12.4" height="9" rx="1"/><path d="m2 4.3 6 4.6 6-4.6"/>',
    stop: '<rect x="3.8" y="3.8" width="8.4" height="8.4" rx="1"/>', clock: '<circle cx="8" cy="8" r="6"/><path d="M8 4.6V8l2.4 1.5"/>',
    edit: '<path d="m3 10.6-.5 2.9 2.9-.5 7.8-7.8-2.4-2.4z"/>', copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1"/><path d="M10.5 5.5v-3h-8v8h3"/>',
    open: '<path d="M9.5 2.5h4v4M13.5 2.5 8 8M11.5 9.5v4h-9v-9h4"/>', megaphone: '<path d="M2.5 6.2v3.6h2.4l6.6 3.2V3L4.9 6.2zM13.5 6.5v3M5 9.8l.8 3.7h1.7L7 10.8"/>',
    side: '<rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1"/><path d="M6 2.8v10.4"/>',
    panel: '<rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1"/><path d="M1.8 9.3h12.4"/>',
    file: '<path d="M4 1.8h5.3L12.5 5v9.2H4zM9.2 1.8V5h3.3"/>', star: '<path d="m8 2 1.8 3.8 4.2.5-3.1 2.9.8 4.1L8 11.3l-3.7 2 .8-4.1L2 6.3l4.2-.5z"/>',
  };
  function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('class', 'ico');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = DRAWINGS[name] || DRAWINGS.info;
    return svg;
  }

  // ── Small pieces ─────────────────────────────────────────────────
  // btn('Suspend', { icon, need: 'operate', off: 'why not', kind: 'primary'|'danger'|'quiet', onclick })
  // A refused button stays focusable so its reason can be read.
  function btn(label, { icon: name, need, off, kind = '', onclick, busy, iconOnly, class: extra, ...rest } = {}) {
    const why = refusal(need) || off || '';
    return h(`button.ide-btn${kind ? `.ide-btn-${kind}` : ''}${iconOnly ? '.ide-btn-icon' : ''}`, {
      type: 'button', class: extra, title: why || (iconOnly ? label : null), 'aria-label': iconOnly ? label : null,
      'aria-disabled': why || busy ? 'true' : null, 'aria-busy': busy ? 'true' : null,
      onclick: (event) => { if (!why && !busy && onclick) onclick(event); }, ...rest,
    }, name && icon(name), !iconOnly && label);
  }
  // A state: a coloured dot and the word for it.
  const TONES = { live: 'good', running: 'good', active: 'good', open: 'good', healthy: 'good', success: 'good', online: 'good', done: 'good', waiting: 'info', queued: 'info', scheduled: 'info', degraded: 'warn', suspended: 'warn', superseded: 'warn', denied: 'warn', failed: 'bad', down: 'bad', critical: 'bad' };
  const state = (label, tone) => h('span.st', { class: `st-${tone || TONES[String(label).toLowerCase()] || 'off'}` }, h('i'), String(label).charAt(0).toUpperCase() + String(label).slice(1));
  const toLink = (hash, ...children) => h('a.lnk', { href: hash }, ...children);
  const code = (text) => h('span.mono', String(text));
  const copyable = (text) => h('span.copy', h('span.mono', String(text)), h('button.copy-btn', { type: 'button', 'aria-label': `Copy ${text}`, title: 'Copy', onclick: (e) => { e.stopPropagation(); copy(text); } }, icon('copy')));
  async function copy(text) {
    try { await navigator.clipboard.writeText(String(text)); notify('Copied.'); } catch (_) { notify('The browser did not allow copying.', 'bad'); }
  }
  const meter = (fraction, tone = '') => h('span.meter', { class: tone && `meter-${tone}`, 'aria-hidden': 'true' }, h('i', { style: `width:${Math.max(0, Math.min(100, fraction * 100)).toFixed(1)}%` }));
  const note = (name, tone, ...children) => h('div.note', { class: `note-${tone}`, role: tone === 'bad' ? 'alert' : null }, icon(name), h('div', ...children));
  const empty = (title, hint, action) => h('div.empty', h('p', title), hint && h('p.dim', hint), action);
  const skeleton = (rows = 8) => h('div.skeleton', { 'aria-label': 'Loading' }, Array.from({ length: rows }, (_, i) => h('i', { style: `width:${[62, 84, 48, 73, 90, 55][i % 6]}%` })));

  // ── Results: short messages above the status bar ─────────────────
  function notify(text, tone = 'good', action) {
    const box = document.getElementById('notices');
    const node = h('div.notice', { class: `notice-${tone}`, role: tone === 'bad' ? 'alert' : 'status' }, icon(tone === 'bad' ? 'error' : tone === 'warn' ? 'warn' : 'check'), h('span', text),
      action && h('button.lnk', { type: 'button', onclick: () => { node.remove(); action.run(); } }, action.label),
      h('button.notice-x', { type: 'button', 'aria-label': 'Dismiss', onclick: () => node.remove() }, icon('close')));
    while (box.children.length > 3) box.firstChild.remove();
    box.append(node);
    if (tone !== 'bad') setTimeout(() => node.remove(), 5000);
  }

  // ── Context menu ─────────────────────────────────────────────────
  // items: [{ label, icon, run, need, off, danger, hint } | null (a divider)]
  let openMenu = null;
  function menu(items, at) {
    closeMenu();
    const origin = document.activeElement;
    items = items.filter((item, i, all) => item !== undefined && item !== false && !(item === null && (i === 0 || i === all.length - 1 || all[i - 1] === null)));
    const choose = (item) => { closeMenu(); item.run(); };
    const node = h('div.menu', { role: 'menu' }, items.map((item) => {
      if (!item) return h('div.menu-line', { role: 'separator' });
      const why = refusal(item.need) || item.off || '';
      return h('button.menu-item', { type: 'button', role: 'menuitem', tabindex: '-1', class: item.danger && 'menu-danger', 'aria-disabled': why ? 'true' : null, onclick: () => { if (!why) choose(item); } },
        item.icon ? icon(item.icon) : h('span.ico'), h('span', item.label, why && h('small', why)), item.hint && h('span.ide-kbd', item.hint));
    }));
    document.body.append(node);
    const box = at.getBoundingClientRect ? at.getBoundingClientRect() : { left: at.x, right: at.x, top: at.y, bottom: at.y };
    const { offsetWidth: w, offsetHeight: height } = node;
    node.style.left = `${Math.max(4, Math.min(at.getBoundingClientRect ? box.right - w : box.left, window.innerWidth - w - 4))}px`;
    node.style.top = `${Math.max(4, box.bottom + height + 4 > window.innerHeight ? box.top - height : box.bottom + 2)}px`;
    const buttons = [...node.querySelectorAll('.menu-item')];
    const step = (by) => { const i = buttons.indexOf(document.activeElement); buttons[(i + by + buttons.length) % buttons.length].focus(); };
    node.addEventListener('keydown', (e) => {
      const moves = { ArrowDown: () => step(1), ArrowUp: () => step(-1), Home: () => buttons[0].focus(), End: () => buttons[buttons.length - 1].focus(), Escape: () => closeMenu(), Tab: () => closeMenu() };
      if (moves[e.key]) { e.preventDefault(); e.stopPropagation(); moves[e.key](); }
    });
    openMenu = { node, origin };
    buttons[0].focus();
  }
  function closeMenu() {
    if (!openMenu) return;
    const { node, origin } = openMenu, inside = node.contains(document.activeElement);
    openMenu = null;
    node.remove();
    if (inside && origin && origin.isConnected) origin.focus({ preventScroll: true });
  }
  document.addEventListener('pointerdown', (e) => { if (openMenu && !openMenu.node.contains(e.target)) closeMenu(); }, true);
  window.addEventListener('resize', closeMenu);

  // ── Dialogs ──────────────────────────────────────────────────────
  // ask({ title, text, fields, confirm, danger, type, run }) -> what run returned, or null when closed.
  // type: the word that has to be typed first, for what cannot be undone. An error of run stays in the dialog.
  function ask({ title, text, fields = [], confirm = 'OK', danger = false, type = '', run = async (v) => v, wide = false, body }) {
    return new Promise((resolve) => {
      const origin = document.activeElement;
      const form = fields.length ? new Form() : null;
      if (form) form.sync(Object.fromEntries(fields.map((f) => [f.key, f.value ?? (f.kind === 'bool' ? false : '')])));
      let busy = false, error = '', typed = '';
      const dialog = h('dialog.dlg', { 'aria-labelledby': 'dlg-title', class: wide && 'dlg-wide' });
      const close = (result) => { dialog.close(); dialog.remove(); if (origin && origin.isConnected) origin.focus({ preventScroll: true }); resolve(result); };
      const submit = async () => {
        if (busy || (type && typed.trim() !== type)) return;
        if (form && !form.check(fields)) { draw(); return; }
        busy = true; error = ''; draw();
        try { close(await run(form ? form.values() : {})); } catch (e) {
          busy = false; error = e.message;
          if (form) { form.refuse(e); error = form.failure; }
          draw();
        }
      };
      const draw = () => paint(dialog, h('form', { method: 'dialog', novalidate: true, onsubmit: (e) => { e.preventDefault(); submit(); } },
        h('header', h('h2', { id: 'dlg-title' }, title), h('button.ide-btn.ide-btn-icon', { type: 'button', 'aria-label': 'Close', onclick: () => !busy && close(null) }, icon('close'))),
        h('div.dlg-body',
          (Array.isArray(text) ? text : [text]).filter(Boolean).map((line) => (line.nodeType ? line.cloneNode(true) : h('p', line))),
          body && body(form ? form.values() : {}),
          form && form.view(fields.map((f) => (typeof f.show === 'function' && !f.show(form.values()) ? null : f)).filter(Boolean), { stacked: true, onchange: draw }),
          type && h('label.dlg-type', h('span', 'Type ', h('b.mono', type), ' to confirm'), h('input.ide-input.mono', { value: typed, autocomplete: 'off', spellcheck: 'false', 'data-first': true, oninput: (e) => { typed = e.target.value; draw(); } })),
          error && note('error', 'bad', error)),
        h('footer', h('button.ide-btn', { type: 'button', onclick: () => !busy && close(null) }, 'Cancel'),
          h(`button.ide-btn.${danger ? 'ide-btn-danger' : 'ide-btn-primary'}`, { type: 'submit', disabled: busy || (!!type && typed.trim() !== type), 'aria-busy': busy ? 'true' : null }, busy ? 'Working…' : confirm))));
      draw();
      dialog.addEventListener('cancel', (e) => { e.preventDefault(); if (!busy) close(null); });
      document.body.append(dialog);
      dialog.showModal();
      const first = dialog.querySelector('[data-first], .prop input, .prop textarea, .prop select') || dialog.querySelector('footer button');
      first.focus();
      if (first.select) first.select();
    });
  }

  // ── Property grid ────────────────────────────────────────────────
  // Holds the server's values and the unsaved changes on top of them. A refresh calls sync(), which never
  // touches a change that was not saved.
  // field: { key, label, kind: text|number|bool|select|area|moment|fixed, help, unit, min, max, step, options, off, need,
  //          required, max length as maxlength, check: (value, all) => 'what is wrong' }
  class Form {
    constructor() { this.base = {}; this.draft = {}; this.errors = {}; this.busy = false; this.savedAt = 0; this.failure = ''; }
    sync(values) {
      this.base = { ...values };
      for (const key of Object.keys(this.draft)) if (this.same(this.draft[key], values[key])) delete this.draft[key];
    }
    same(a, b) { return String(a ?? '') === String(b ?? ''); }
    get(key) { return key in this.draft ? this.draft[key] : this.base[key]; }
    set(key, value) {
      if (this.same(value, this.base[key])) delete this.draft[key]; else this.draft[key] = value;
      delete this.errors[key];
      this.failure = '';
    }
    get dirty() { return Object.keys(this.draft).length > 0; }
    values() { return { ...this.base, ...this.draft }; }
    discard() { this.draft = {}; this.errors = {}; this.failure = ''; }
    check(fields) {
      this.errors = {};
      const all = this.values();
      for (const f of fields) {
        const value = all[f.key], blank = isBlank(value) || (typeof value === 'string' && !value.trim());
        let wrong = '';
        if (f.kind === 'fixed' || (typeof f.show === 'function' && !f.show(all))) continue;
        if (blank && f.kind !== 'bool') wrong = f.required || f.kind === 'number' ? `${f.kind === 'number' ? 'Enter a number' : 'This is needed'}` : '';
        else if (f.kind === 'number') {
          const n = Number(value);
          if (Number.isNaN(n)) wrong = 'Enter a number';
          else if ((f.min !== undefined && n < f.min) || (f.max !== undefined && n > f.max)) wrong = `Between ${num(f.min, 2)} and ${num(f.max, 2)}`;
          else if ((f.step === undefined || f.step === 1) && !Number.isInteger(n)) wrong = 'A whole number';
        }
        if (!wrong && f.check) wrong = f.check(value, all) || '';
        if (wrong) this.errors[f.key] = wrong;
      }
      return !Object.keys(this.errors).length;
    }
    // Put a server refusal next to the fields it names.
    refuse(error) {
      const named = [].concat((error.details && (error.details.fields || error.details.field)) || []);
      for (const item of named) {
        const key = typeof item === 'string' ? item : (item && (item.field || item.name)) || '';
        const known = Object.keys(this.base).find((k) => key === k || key.endsWith(`.${k}`));
        if (known) this.errors[known] = (item && item.message) || error.message;
      }
      this.failure = Object.keys(this.errors).length ? '' : error.message;
    }
    async save(fields, run, onchange) {
      if (this.busy) return;
      if (!this.check(fields)) { onchange(); return; }
      this.busy = true; this.failure = ''; onchange();
      try { await run({ ...this.draft }, this.values()); this.discard(); this.savedAt = Date.now(); } catch (error) { this.refuse(error); } finally { this.busy = false; onchange(); }
    }
    // The rows; with save, also the bar that appears once something changed.
    view(fields, { stacked = false, onchange, save, need = '', confirm = 'Save' } = {}) {
      const change = (key, value) => { this.set(key, value); onchange(); };
      const rows = fields.map((f) => this.row(f, change, need));
      if (!save) return h('div.props', { class: stacked && 'props-stacked' }, rows);
      const count = Object.keys(this.draft).length, submit = () => this.save(fields, save, onchange);
      return h('form.props', { novalidate: true, onsubmit: (e) => { e.preventDefault(); submit(); }, 'data-dirty': count ? 'true' : null }, rows, refusal(need) && h('p.dim', `${refusal(need)}.`),
        (count || this.failure || Date.now() - this.savedAt < 6000) && h('div.savebar', { 'aria-live': 'polite' },
          this.failure ? note('error', 'bad', this.failure) : h('span', count ? `${num(count)} unsaved ${count === 1 ? 'change' : 'changes'}` : 'Saved'),
          count > 0 && h('span.savebar-actions',
            h('button.ide-btn', { type: 'button', disabled: this.busy, onclick: () => { this.discard(); onchange(); } }, 'Discard'),
            h('button.ide-btn.ide-btn-primary', { type: 'submit', disabled: this.busy, 'aria-busy': this.busy ? 'true' : null }, this.busy ? 'Saving…' : confirm))));
    }
    row(f, change, need) {
      const id = `f-${f.key.replace(/[^\w-]/g, '-')}`, why = refusal(f.need || need) || f.off || '', error = this.errors[f.key], changed = f.key in this.draft;
      return h('div.prop', { key: f.key, class: changed && 'is-changed' },
        h(f.kind === 'fixed' ? 'span.prop-name' : 'label.prop-name', { for: f.kind === 'fixed' ? null : id }, f.label),
        h('div.prop-value', this.control(f, id, why, error, change), f.unit && h('span.dim', f.unit)),
        h('div.prop-help', { id: `${id}-help` }, error ? h('span.bad', error) : f.off && f.kind !== 'fixed' && !f.offSaid && !refusal(f.need || need) ? [f.help && `${f.help} `, `${why}.`] : f.help));
    }
    control(f, id, why, error, change) {
      const value = this.get(f.key), common = { id, name: f.key, disabled: !!why || this.busy, 'aria-invalid': error ? 'true' : null, 'aria-describedby': `${id}-help` };
      if (f.kind === 'fixed') return h('span.prop-fixed', f.view ? f.view(value) : isBlank(value) ? NONE : String(value));
      if (f.kind === 'bool') return h('label.switch', h('input', { ...common, type: 'checkbox', role: 'switch', checked: !!value, onchange: (e) => change(f.key, e.target.checked) }), h('i'), h('span', value ? f.on || 'On' : f.offLabel || 'Off'));
      if (f.kind === 'select') return h('select.ide-input', { ...common, value: value ?? '', onchange: (e) => change(f.key, e.target.value) }, f.options.map(([v, label]) => h('option', { value: v }, label)));
      if (f.kind === 'area') return h('textarea.ide-input', { ...common, rows: f.rows || 2, maxlength: f.maxlength, placeholder: f.placeholder, value: value ?? '', oninput: (e) => change(f.key, e.target.value) });
      if (f.kind === 'moment') return h('input.ide-input', { ...common, type: 'datetime-local', value: value ?? '', oninput: (e) => change(f.key, e.target.value) });
      const type = f.kind === 'number' ? 'number' : f.input || 'text';
      return h('input.ide-input', { ...common, type, class: f.kind === 'number' && 'in-num', min: f.min, max: f.max, step: f.kind === 'number' ? f.step || 1 : null, maxlength: f.maxlength, placeholder: f.placeholder, autocomplete: 'off', value: value ?? '', oninput: (e) => change(f.key, f.kind === 'number' && e.target.value !== '' ? Number(e.target.value) : e.target.value) });
    }
  }
  // Facts that cannot be edited, in the same grid.
  const facts = (rows) => h('dl.facts', rows.filter(Boolean).map(([name, value, help]) => [h('dt', name), h('dd', isBlank(value) ? NONE : value, help && h('span.dim', help))]));
  // datetime-local text <-> ISO, in this browser's time zone
  const toLocalInput = (iso) => { const d = toDate(iso); return d ? new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16) : ''; };
  const fromLocalInput = (text) => (text ? new Date(text).toISOString() : null);

  // ── Tables ───────────────────────────────────────────────────────
  // columns: [{ key, label, cell: (row) => node, num, sort: (row) => value, server: 'name', low (hidden on a phone), rest (gets the space the others leave), width }]
  // Keyboard: arrows, Home, End and Page keys move, Enter opens, Space selects, Shift+F10 opens the menu, Esc clears.
  class Grid {
    constructor({ label, columns, id = (row) => row.id, onopen, menu: actions, bulk, onchange, sort = null, dense = false, active }) {
      Object.assign(this, { label, columns, id, onopen, actions, bulk, onchange, sort, dense, current: null, active });
      this.selected = new Set();
      this.rows = [];
    }
    sorted(rows) {
      const column = this.sort && this.columns.find((c) => c.key === this.sort.key);
      if (!column || !column.sort) return rows;
      const flip = this.sort.dir === 'desc' ? -1 : 1;
      const value = (row) => { const v = column.sort(row); return typeof v === 'string' ? v.toLowerCase() : v; };
      return [...rows].sort((a, b) => { const x = value(a), y = value(b); if (isBlank(x) || isBlank(y)) return isBlank(x) - isBlank(y); return x < y ? -flip : x > y ? flip : 0; });
    }
    clear() { this.selected.clear(); }
    chosen() { return this.rows.filter((row) => this.selected.has(this.id(row))); }
    view({ rows, loading = false, none = 'Nothing here yet', hint, foot, fill = false }) {
      if (!rows && loading) return skeleton();
      this.rows = this.sorted(rows || []);
      const known = new Set(this.rows.map(this.id));
      for (const id of [...this.selected]) if (!known.has(id)) this.selected.delete(id);
      if (!known.has(this.current)) this.current = null;
      const tools = this.actions ? 1 : 0;
      return h('div.grid', { class: `${fill ? 'grid-fill' : ''} ${this.dense ? 'grid-dense' : ''}` },
        this.rows.length ? h('div.grid-scroll', { key: 'rows', onkeydown: (e) => this.key(e) },
          h('table', { role: 'grid', 'aria-label': this.label, 'aria-rowcount': this.rows.length, 'aria-multiselectable': this.bulk ? 'true' : null },
            h('thead', h('tr', this.bulk && h('th.col-check', { scope: 'col' }, h('input', { type: 'checkbox', 'aria-label': 'Select all rows', checked: this.selected.size === this.rows.length, indeterminate: this.selected.size > 0 && this.selected.size < this.rows.length, onchange: (e) => { this.rows.forEach((r) => (e.target.checked ? this.selected.add(this.id(r)) : this.selected.delete(this.id(r)))); this.onchange(); } })),
              this.columns.map((c) => this.head(c)), tools > 0 && h('th.col-more', { scope: 'col' }, h('span.sr', 'Actions')))),
            h('tbody', this.rows.map((row, i) => this.line(row, i)))))
          : h('div.grid-none', { key: 'none' }, loading ? skeleton() : empty(none, hint)),
        foot);
    }
    head(c) {
      const on = this.sort && this.sort.key === c.key, dir = on ? this.sort.dir : '';
      if (!c.sort && !c.server) return h('th', { scope: 'col', class: `${c.num ? 'num' : ''} ${c.low ? 'low' : ''}`, style: c.width && `width:${c.width}` }, c.label);
      return h('th', { scope: 'col', class: `${c.num ? 'num' : ''} ${c.low ? 'low' : ''}`, style: c.width && `width:${c.width}`, 'aria-sort': on ? (dir === 'asc' ? 'ascending' : 'descending') : null },
        h('button', { type: 'button', onclick: () => { this.sort = { key: c.key, dir: on ? (dir === 'asc' ? 'desc' : 'asc') : c.first || (c.num ? 'desc' : 'asc') }; if (c.server) c.server(this.sort.dir); this.onchange(); } }, c.label, on && icon(dir === 'asc' ? 'up' : 'down')));
    }
    line(row, i) {
      const id = this.id(row), focusable = this.current ? this.current === id : i === 0, picked = this.selected.has(id);
      return h('tr', { key: id, tabindex: focusable ? '0' : '-1', 'data-id': id, class: `${this.onopen ? 'can-open' : ''} ${this.active && this.active() === id ? 'is-open' : ''}`, 'aria-selected': this.bulk ? String(picked) : null,
        onfocus: () => { this.current = id; }, onclick: (e) => { if (this.onopen && !e.target.closest('a, button, input, label') && !String(window.getSelection())) this.onopen(row); },
        oncontextmenu: (e) => { if (!this.actions || e.target.closest('a[href]')) return; e.preventDefault(); this.current = id; e.currentTarget.focus({ preventScroll: true }); menu(this.actions(row), { x: e.clientX, y: e.clientY }); } },
        this.bulk && h('td.col-check', h('input', { type: 'checkbox', tabindex: '-1', 'aria-label': 'Select row', checked: picked, onclick: (e) => this.toggle(id, e.shiftKey) })),
        this.columns.map((c) => h('td', { class: `${c.num ? 'num' : ''} ${c.low ? 'low' : ''} ${c.wrap ? 'wrap' : ''} ${c.rest ? 'rest' : ''}` }, c.cell(row))),
        this.actions && h('td.col-more', h('button.row-more', { type: 'button', tabindex: '-1', 'aria-label': 'Actions', onclick: (e) => menu(this.actions(row), e.currentTarget) }, icon('more'))));
    }
    toggle(id, range) {
      const on = !this.selected.has(id);
      if (range && this.anchor) {
        const ids = this.rows.map(this.id), [a, b] = [ids.indexOf(this.anchor), ids.indexOf(id)].sort((x, y) => x - y);
        if (a >= 0) ids.slice(a, b + 1).forEach((one) => (on ? this.selected.add(one) : this.selected.delete(one)));
      }
      if (on) this.selected.add(id); else this.selected.delete(id);
      this.anchor = id;
      this.onchange();
    }
    key(e) {
      const line = e.target.closest('tr[data-id]');
      if (!line || e.target !== line) return;
      const lines = [...line.parentNode.children], at = lines.indexOf(line), page = 12;
      const go = (i) => { const next = lines[Math.max(0, Math.min(lines.length - 1, i))]; line.tabIndex = -1; next.tabIndex = 0; next.focus(); next.scrollIntoView({ block: 'nearest' }); };
      const row = this.rows[at];
      const keys = {
        ArrowDown: () => go(at + 1), ArrowUp: () => go(at - 1), Home: () => go(0), End: () => go(lines.length - 1), PageDown: () => go(at + page), PageUp: () => go(at - page),
        Enter: () => this.onopen && this.onopen(row), ' ': () => this.bulk && this.toggle(this.id(row), e.shiftKey),
        Escape: () => { if (this.selected.size) { this.clear(); this.onchange(); } else if (this.onescape) this.onescape(); },
        ContextMenu: () => this.actions && menu(this.actions(row), line.querySelector('.row-more')), F10: () => e.shiftKey && this.actions && menu(this.actions(row), line.querySelector('.row-more')),
      };
      if (e.ctrlKey && e.key.toLowerCase() === 'a' && this.bulk) { e.preventDefault(); this.rows.forEach((r) => this.selected.add(this.id(r))); this.onchange(); return; }
      if (keys[e.key] && !e.ctrlKey && !e.altKey && !e.metaKey) { e.preventDefault(); keys[e.key](); }
    }
  }

  // ── Line chart: one series, a crosshair that reads the nearest minute ──
  const PLOT_H = 72;
  function chart(points, { key, label, tone = 'plain', format = (v) => num(v) }) {
    const values = points.map((p) => (isBlank(p[key]) ? null : Number(p[key]))), top = Math.max(1, ...values.filter((v) => v !== null));
    const last = [...values].reverse().find((v) => v !== null), x = (i) => (i * 100) / Math.max(1, points.length - 1), y = (v) => PLOT_H - (v / top) * (PLOT_H - 6);
    let line = '', pen = false;
    values.forEach((v, i) => { if (v === null) { pen = false; return; } line += `${pen ? 'L' : 'M'}${x(i).toFixed(2)},${y(v).toFixed(2)}`; pen = true; });
    const alone = values.map((v, i) => (v !== null && isBlank(values[i - 1]) && isBlank(values[i + 1]) ? `M${x(i).toFixed(2)},${y(v).toFixed(2)}h.01` : '')).join('');
    const svg = svgNode('svg', { viewBox: `0 0 100 ${PLOT_H}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' },
      svgNode('path', { class: 'chart-line', d: line + alone, 'vector-effect': 'non-scaling-stroke' }));
    const hour = (p) => { const d = p && toDate(p.t); return d ? d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : ''; };
    const read = (e) => {
      const plot = e.currentTarget, box = plot.getBoundingClientRect(), i = Math.max(0, Math.min(points.length - 1, Math.round(((e.clientX - box.left) / box.width) * (points.length - 1))));
      const cursor = plot.querySelector('.chart-cursor'), tip = plot.querySelector('.chart-tip');
      cursor.hidden = tip.hidden = false;
      cursor.style.left = `${x(i)}%`;
      tip.textContent = `${hour(points[i])}  ${values[i] === null ? 'no data' : format(values[i])}`;
      tip.style.left = `${x(i)}%`;
      tip.dataset.edge = x(i) > 70 ? 'right' : 'left';
    };
    const leave = (e) => { e.currentTarget.querySelectorAll('.chart-cursor, .chart-tip').forEach((n) => { n.hidden = true; }); };
    return h('figure.chart', { class: `chart-${tone}`, role: 'img', 'aria-label': `${label}. Latest ${isBlank(last) ? 'none' : format(last)}, highest ${format(top)}.` },
      h('figcaption', label, h('b', isBlank(last) ? NONE : format(last))),
      h('div.chart-plot', { onpointermove: read, onpointerleave: leave }, svg, h('span.chart-top', format(top)), h('i.chart-cursor', { hidden: true }), h('span.chart-tip', { hidden: true })),
      h('div.chart-axis', h('span', hour(points[0])), h('span', hour(points[points.length - 1]))));
  }
  function svgNode(name, attributes, ...children) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [k, v] of Object.entries(attributes)) node.setAttribute(k, v);
    node.append(...children);
    return node;
  }

  Object.assign(Adm, { icon, btn, state, toLink, code, copyable, copy, meter, note, empty, skeleton, notify, menu, closeMenu, ask, Form, facts, toLocalInput, fromLocalInput, Grid, chart });
})();
