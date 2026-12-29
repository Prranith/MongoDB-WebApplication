// ═══════════════════════════════════════════════════════════════════
// PLATFORM NOTICE
// ═══════════════════════════════════════════════════════════════════
// A slim bar at the top of the window with what an administrator wants everyone to know: maintenance,
// an announcement and paused features. The text comes from GET /api/platform/status, a small answer
// cached at the edge, read on load, when the tab is shown again and every few minutes while it is.
// PlatformNotice.refresh() reads it at once.
window.PlatformNotice = (() => {
  const STATUS_URL = '/api/platform/status';
  const EVERY_MS = 5 * 60 * 1000;
  const ON_RETURN_MS = 60 * 1000;      // a tab shown again sooner than this keeps what it has
  const DISMISSED_KEY = 'codeleaf_notice_dismissed';
  const LONGEST_TIMER = 6 * 60 * 60 * 1000;
  const ICONS = {
    info: '<circle cx="8" cy="8" r="6.25"/><path d="M8 7.25v3.5M8 5.1v.1"/>',
    warning: '<path d="M8 2.2 14.3 13.2H1.7L8 2.2z"/><path d="M8 6.6v3M8 11.3v.1"/>',
    critical: '<circle cx="8" cy="8" r="6.25"/><path d="M8 4.9v3.7M8 10.9v.1"/>',
  };

  let status = null, readAt = 0, reading = null, edgeTimer = 0, bar = null, sizes = null;

  // What was closed. An announcement stays closed on this browser; the others for this visit, because
  // the same maintenance message may come back another day.
  const store = (kind) => (kind === 'announcement' ? window.localStorage : window.sessionStorage);
  function closed(notice) {
    try { return store(notice.kind).getItem(`${DISMISSED_KEY}.${notice.kind}`) === notice.key; } catch (_) { return false; }
  }
  function close(notice) {
    try { store(notice.kind).setItem(`${DISMISSED_KEY}.${notice.kind}`, notice.key); } catch (_) { notice.gone = true; }
  }

  function announcementNow(announcement) {
    if (!announcement || !announcement.text) return null;
    const now = Date.now(), starts = Date.parse(announcement.startsAt), ends = Date.parse(announcement.endsAt);
    const next = [starts, ends].filter((at) => at > now).sort((a, b) => a - b)[0];
    clearTimeout(edgeTimer);
    if (next) edgeTimer = setTimeout(render, Math.min(next - now + 500, LONGEST_TIMER));
    return starts > now || ends <= now ? null : announcement;
  }

  function notices() {
    if (!status) return [];
    const found = [];
    const { maintenance, disabledFeatures } = status;
    if (maintenance && maintenance.enabled) {
      // Whoever is inside a running exam or call must not take the message for them and leave.
      const goesOn = maintenance.includeRunning === false, message = maintenance.message || 'CodeLeaf is being updated. Try again soon.';
      found.push({
        kind: 'maintenance', key: `${goesOn ? 'on' : 'all'}:${message}`, level: goesOn ? 'warning' : 'critical', title: 'Maintenance',
        text: goesOn ? `If you are in an exam or a call, go on as normal. Everyone else: ${message}` : message,
      });
    }
    const announcement = announcementNow(status.announcement);
    if (announcement) {
      const level = ICONS[announcement.level] ? announcement.level : 'info';
      found.push({ kind: 'announcement', key: String(announcement.id || announcement.text), level, title: '', text: announcement.text });
    }
    if (!(maintenance && maintenance.enabled) && Array.isArray(disabledFeatures) && disabledFeatures.length) {
      const one = disabledFeatures.length === 1 ? disabledFeatures[0] : null;
      found.push({
        kind: 'paused', key: disabledFeatures.map((f) => `${f.feature}:${f.message}`).join('|'), level: 'warning',
        title: 'Paused',
        text: one ? `${one.label}. ${one.message || ''}`.trim() : disabledFeatures.map((f) => f.label).join(', '),
        details: one ? '' : disabledFeatures.map((f) => `${f.label}: ${f.message}`).join('\n'),
      });
    }
    return found.filter((notice) => !closed(notice));
  }

  function row(notice) {
    const line = document.createElement('div');
    line.className = `pn-row is-${notice.level}`;
    line.innerHTML = `<svg class="pn-kind" viewBox="0 0 16 16" aria-hidden="true">${ICONS[notice.level]}</svg>`
      + '<p class="pn-text"></p>'
      + '<button type="button" class="pn-close"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg></button>';
    const text = line.querySelector('.pn-text');
    if (notice.title) {
      const title = document.createElement('strong');
      title.textContent = notice.title;
      text.append(title, ' ');
    }
    text.append(notice.text);
    if (notice.details) text.title = notice.details;
    const button = line.querySelector('.pn-close');
    button.title = 'Dismiss';
    button.setAttribute('aria-label', `Dismiss: ${notice.title || 'announcement'}`);
    button.addEventListener('click', () => { close(notice); render(notice); });
    return line;
  }

  function measure() {
    const height = bar && bar.isConnected ? bar.offsetHeight : 0;
    document.documentElement.classList.toggle('pn-open', height > 0);
    document.documentElement.style.setProperty('--pn-height', `${height}px`);
  }

  function render(justClosed) {
    const shown = notices().filter((n) => !(justClosed && justClosed.gone && n.key === justClosed.key));
    const signature = JSON.stringify(shown);
    if (bar ? bar.dataset.shown === signature : !shown.length) return;   // an unchanged bar is not announced again
    const hadFocus = bar && bar.contains(document.activeElement);
    if (!bar) {
      bar = document.createElement('section');
      bar.className = 'pn-bar';
      bar.setAttribute('aria-label', 'Platform notices');
      bar.setAttribute('aria-live', 'polite');
      if (window.ResizeObserver) { sizes = new ResizeObserver(measure); sizes.observe(bar); }
      document.body.prepend(bar);
    }
    bar.dataset.shown = signature;
    bar.replaceChildren(...shown.map(row));
    measure();
    if (hadFocus) { const next = bar.querySelector('.pn-close'); if (next) next.focus(); }
    // Editors size themselves on a window resize only.
    window.dispatchEvent(new Event('resize'));
  }

  function refresh() {
    if (reading) return reading;
    readAt = Date.now();
    // no-cache: the edge answers, never this browser's own older copy.
    reading = fetch(STATUS_URL, { headers: { Accept: 'application/json' }, cache: 'no-cache' })
      .then((response) => (response.ok ? response.json() : null))
      .then((body) => { if (body && body.status) { status = body; render(); } })
      .catch(() => {})   // the bar is a courtesy: without an answer the last one stays
      .finally(() => { reading = null; });
    return reading;
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Date.now() - readAt > ON_RETURN_MS) refresh();
  });
  setInterval(() => { if (!document.hidden) refresh(); }, EVERY_MS);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', refresh);
  else refresh();

  return { refresh };
})();
