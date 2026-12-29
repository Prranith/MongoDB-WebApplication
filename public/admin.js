// ═══════════════════════════════════════════════════════════════════
// ADMIN CONSOLE: start
// ═══════════════════════════════════════════════════════════════════
// Loaded last: the commands every view shares, then the console opens. The rest is in web/admin/:
// core.js (elements, API), ui.js (controls), shell.js (the window), parts.js and views-*.js.
(() => {
  const { act, address, prefs } = Adm;
  Adm.command({ label: 'Refresh now', icon: 'refresh', keys: 'Alt R', run: () => Adm.refreshAll() });
  Adm.command({ label: 'Pause or resume the live refresh', icon: 'pause', run: () => Adm.setRefresh(prefs.refresh ? 0 : 5) });
  Adm.command({ label: 'Write an announcement', icon: 'megaphone', need: 'operate', run: () => Adm.go(address('features', { section: 'announcement' })) });
  Adm.command({ label: 'Export users', icon: 'download', need: 'operate', run: () => act(() => Adm.download('/exports/users.csv'), (t) => t) });
  Adm.command({ label: 'Export exams', icon: 'download', need: 'operate', run: () => act(() => Adm.download('/exports/exams.csv'), (t) => t) });
  Adm.command({ label: 'Export the audit trail', icon: 'download', need: 'operate', run: () => act(() => Adm.download('/exports/events.csv', { source: 'admin' }), (t) => t) });
  Adm.command({ label: 'Sign out', icon: 'signout', run: () => Adm.signOut() });

  Adm.start();
})();
