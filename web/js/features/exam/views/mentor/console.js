/**
 * The mentor's exam console at /exams/:roomId (view of MentorConsole,
 * presenters/mentor-console.js): top bar with lifecycle controls and three
 * tabs (Paper, Monitor, Results). The view repaints the bar and tabs when the
 * presenter's Store changes (Observer), mounts the open tab's panel from the
 * PANELS registry, and routes each bar button either to a lifecycle command
 * (Command, presenters/mentor-commands.js) or to a dialog. The exam state is
 * polled so the bar, the timer and the tabs follow the server.
 */
import { html, on, render } from '../../../../core/dom.js';
import { inviteUrl } from '../../../../contracts/room-ids.js';
import { copyText } from '../../../../ui/clipboard.js';
import { toast } from '../../../../ui/toast.js';
import { CONSOLE_TABS, MentorConsole } from '../../presenters/mentor-console.js';
import { createMentorCommands } from '../../presenters/mentor-commands.js';
import { createPoller } from '../../services/poller.js';
import { browserUi } from '../shared/ui-port.js';
import { consoleBar, tickTexts } from './console-bar.js';
import { openMailDialog, openScheduleDialog, openSettingsDialog } from './dialogs.js';
import { mountMonitor } from './monitor.js';
import { mountPaperBuilder } from './paper-builder.js';
import { readyToOpen } from './prepare.js';
import { mountResults, openParticipantAnswers } from './results.js';

/** Bar buttons that run a lifecycle command through the presenter. */
const COMMANDS = new Set(['start', 'start-now', 'confirm', 'end', 'lock']);

/** The panel of each tab (Strategy): mount(target, options) returns {destroy, refresh?}. */
const PANELS = Object.freeze({
  paper: (target, options, presenter) => mountPaperBuilder(target, {
    ...options, store: presenter.paper,
    setDatasets: (datasets) => presenter.patchExam({ datasets }),
    reload: () => presenter.reload(),
  }),
  monitor: (target, options) => mountMonitor(target, options),
  results: (target, options) => mountResults(target, options),
});

const frame = () => html`
  <section class="exam-console">
    <div data-exam-con="bar"></div>
    <nav class="exam-console-tabs" role="tablist" data-exam-con="tabs"></nav>
    <div class="exam-console-panel" data-exam-con="panel"></div>
  </section>`;

const tabsMarkup = (tab, exam) => html`${CONSOLE_TABS.map(([id, label]) => html`
  <button type="button" role="tab" class="exam-tab ${id === tab ? 'is-active' : ''}" aria-selected="${id === tab}" data-exam-con="tab" data-tab="${id}">
    ${label}${id === 'monitor' ? html` <span class="exam-tab-count">${exam.participantCount ?? 0}</span>` : ''}</button>`)}`;

/** Bar actions that open a dialog or copy something (the rest are COMMANDS). */
function dialogActions(app, presenter) {
  const exam = () => presenter.exam;
  return {
    settings: () => openSettingsDialog(app, exam()).then((settings) => settings && presenter.apply({ settings })),
    schedule: () => (exam().status === 'waiting' ? openScheduleDialog(app, exam()).then((changed) => changed && presenter.reload()) : null),
    mail: () => openMailDialog(app, exam()),
    delete: async (button) => {
      if (!await presenter.remove() && button?.isConnected) button.disabled = false;
    },
    'copy-room': async () => { if (await copyText(exam().roomId)) toast('Room number copied', { kind: 'success' }); },
    'copy-link': async () => { if (await copyText(inviteUrl(exam().roomId))) toast('Invite link copied', { kind: 'success' }); },
  };
}

/** Repaint the ticking parts (timer, schedule countdown) in place. */
function paintTick(host, presenter, poller) {
  const clock = presenter.tick();
  const texts = tickTexts(presenter.exam, clock);
  const timer = host.querySelector('[data-exam-tick="timer"]');
  if (timer) {
    timer.textContent = texts.timer;
    timer.className = `exam-timer exam-timer-${texts.tone} mono`;
  }
  const schedule = host.querySelector('[data-exam-tick="schedule"]');
  if (schedule && texts.schedule) schedule.textContent = texts.schedule.text;
  if (clock.expired) poller.poke();
}

/** Clicks on the tabs, the menu toggle and the bar buttons. */
function bindConsoleEvents(host, presenter, actions) {
  const setTabUrl = () => history.replaceState(history.state, '', `${location.pathname}?tab=${presenter.tab}`);
  return [
    on(host, 'click', '[data-exam-con="tab"]', (event, button) => {
      if (presenter.selectTab(button.dataset.tab)) setTabUrl();
    }),
    on(host, 'click', '[data-exam-con="menu"]', () => presenter.toggleMenu()),
    on(host, 'click', '.exam-console-bar [data-exam-con]', (event, button) => {
      const name = button.dataset.examCon;
      const action = COMMANDS.has(name)
        ? () => presenter.execute(name, { busy: (busy) => { if (busy || button.isConnected) button.disabled = busy; } })
        : actions[name];
      if (!action) return;
      if (button.closest('.exam-menu')) presenter.closeMenu();
      action(button);
    }),
  ];
}

/** Old /<id>/submission links: drop the student from the URL and open their answers. */
function openLinkedAnswers(app, presenter, student) {
  history.replaceState(history.state, '', `${location.pathname}?tab=${presenter.tab}`);
  openParticipantAnswers(app, presenter.exam.roomId, student, presenter.paper.questions);
}

/**
 * Page-wide listeners: a click outside the actions menu closes it, and leaving
 * the page with unsaved paper changes asks first.
 * @returns {Array<() => void>} removers
 */
function bindPageGuards(presenter) {
  const closeMenu = (event) => {
    if (presenter.menuOpen && !event.target.closest?.('.exam-menu-wrap')) presenter.closeMenu();
  };
  const beforeUnload = (event) => {
    if (presenter.unsaved) {
      event.preventDefault();
      event.returnValue = '';
    }
  };
  document.addEventListener('click', closeMenu, true);
  window.addEventListener('beforeunload', beforeUnload);
  return [() => document.removeEventListener('click', closeMenu, true), () => window.removeEventListener('beforeunload', beforeUnload)];
}

/**
 * @param {import('../../app.js').ExamApp} app
 * @param {HTMLElement} host
 * @param {AbortSignal} signal
 * @param {object} initial  mentor view from GET /exams/:roomId
 * @param {{tab?: string, student?: string}} [options]  student: open that participant's answers (old /<id>/submission links)
 */
export function mountMentorConsole(app, host, signal, initial, { tab, student } = {}) {
  const commands = createMentorCommands({
    lifecycle: app.lifecycle, ui: browserUi,
    readyToOpen: (roomId, store, action) => readyToOpen(app, roomId, store, action),
  });
  const presenter = new MentorConsole({
    exam: initial, tab, exams: app.exams, rooms: app.rooms, user: app.user, navigate: app.navigate,
    lifecycle: app.lifecycle, commands, ui: browserUi, isAborted: () => signal.aborted,
  });
  render(host, frame());
  const slot = (name) => host.querySelector(`[data-exam-con="${name}"]`);
  let panel = null;

  const paintBar = () => {
    const { now, secondsLeft } = presenter.tick();
    slot('bar').innerHTML = consoleBar(presenter.exam, { now, secondsLeft, hasMail: app.notifications.available, menuOpen: presenter.menuOpen });
  };
  const paintTabs = () => { slot('tabs').innerHTML = tabsMarkup(presenter.tab, presenter.exam); };
  const showTab = () => {
    panel?.destroy();
    const options = { app, getExam: () => presenter.exam, questions: () => presenter.paper.questions };
    panel = PANELS[presenter.tab](slot('panel'), options, presenter);
    paintTabs();
  };

  const poller = createPoller(() => presenter.poll(), { delay: () => presenter.pollDelay(), onError: (error) => presenter.pollFailed(error) });
  const tick = setInterval(() => paintTick(host, presenter, poller), 1000);
  const offs = [
    presenter.state.watch(['exam', 'menuOpen'], paintBar),
    presenter.state.watch('exam', paintTabs),
    presenter.state.watch('tab', showTab),
    presenter.state.watch('paperRevision', () => panel?.refresh?.()),
    ...bindConsoleEvents(host, presenter, dialogActions(app, presenter)),
    ...bindPageGuards(presenter),
  ];

  paintBar();
  showTab();
  poller.start();
  if (student) openLinkedAnswers(app, presenter, student);
  presenter.start();

  return () => {
    offs.forEach((off) => off());
    presenter.dispose();
    clearInterval(tick);
    poller.stop();
    panel?.destroy();
  };
}
