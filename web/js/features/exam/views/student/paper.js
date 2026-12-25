/**
 * The live exam paper (full-screen layout), the view of PaperSession
 * (presenters/paper-session.js, MVP). This file renders the frame, the
 * question and its runner (picked per question kind from runners.js), the
 * navigator, progress, save state, timer and fullscreen gate, and wires
 * clicks, the one-second tick, the status poller and the Proctor to the
 * presenter. Restoring answers, autosave, paper updates and ending the
 * attempt are the presenter's.
 */
import { on, render } from '../../../../core/dom.js';
import { LocalStore } from '../../../../core/storage.js';
import { toast } from '../../../../ui/toast.js';
import { PaperSession } from '../../presenters/paper-session.js';
import { createPoller } from '../../services/poller.js';
import { Proctor } from '../../services/proctor.js';
import { browserUi } from '../shared/ui-port.js';
import { gateMarkup, navMarkup, paperFrame, questionMarkup, saveText, timerState } from './paper-chrome.js';
import { mountRunner } from './runners.js';
import { bindSplit } from './split-pane.js';

const positions = new LocalStore('exam');
const EMPTY = '<div class="empty-state">The paper has no questions yet. Stay on this page.</div>';

/**
 * The PaperView the presenter drives (see presenters/paper-session.js).
 * @param {HTMLElement} host  the rendered paperFrame
 * @param {{runnerOptions: (q: object) => object}} options
 */
function createPaperView(host, { runnerOptions }) {
  const $ = (name) => host.querySelector(`[data-exam-paper="${name}"]`);
  const split = bindSplit(host);
  let runner = null;
  const unmountRunner = () => {
    runner?.();
    runner = null;
  };
  return {
    $,
    showEmpty() {
      unmountRunner();
      $('main').innerHTML = EMPTY;
    },
    showQuestion(q, index, total) {
      unmountRunner();
      render($('main'), questionMarkup(q, index, total));
      split.apply();
      runner = mountRunner($('runner'), runnerOptions(q));
      $('main').scrollTop = 0;
    },
    paintNav(questions, book, current) { $('nav').innerHTML = navMarkup(questions, book, current); },
    paintProgress({ answered, total }) { $('progress').textContent = `${answered} / ${total} answered`; },
    paintSave(state) {
      const slot = $('save');
      if (slot) slot.textContent = saveText(state);
      slot?.setAttribute('data-state', state);
    },
    paintGate(show, counts) {
      const gate = $('gate');
      if (!gate) return;
      gate.hidden = !show;
      if (show) gate.innerHTML = gateMarkup(counts);
    },
    paintTimer(seconds) {
      const timer = $('timer');
      if (!timer) return false;
      const state = timerState(seconds);
      timer.hidden = seconds === null;
      timer.textContent = state.text;
      timer.className = `exam-timer exam-timer-${state.tone} mono`;
      return true;
    },
    isFullscreen: () => Boolean(document.fullscreenElement),
    dispose() {
      unmountRunner();
      split.dispose();
    },
  };
}

/** Clicks on the navigator, previous / next, finish and the fullscreen gate. */
function bindPaperEvents(host, session, proctor) {
  return [
    on(host, 'click', '[data-exam-paper="go"]', (event, button) => session.go(Number(button.dataset.index))),
    on(host, 'click', '[data-exam-paper="prev"]', () => session.go(session.current - 1)),
    on(host, 'click', '[data-exam-paper="next"]', () => session.go(session.current + 1)),
    on(host, 'click', '[data-exam-paper="finish"]', (event, button) => session.finish({ busy: (busy) => { button.disabled = busy; } })),
    on(host, 'click', '[data-exam-paper="fullscreen"]', async () => {
      if (!await proctor.enterFullscreen()) toast('The browser refused fullscreen. Try again or press F11.', { kind: 'error' });
    }),
  ];
}

/**
 * @param {import('../../app.js').ExamApp} app
 * @param {HTMLElement} host
 * @param {AbortSignal} signal
 * @param {{exam: object, onDone: () => void}} options  exam: live participant view with questions
 */
export function mountPaper(app, host, signal, { exam, onDone }) {
  render(host, paperFrame(exam));
  let activeEditor = null;
  let session = null;
  const view = createPaperView(host, {
    runnerOptions: (q) => ({
      q, book: session.book, work: session.work, app, roomId: session.roomId,
      changed: (changedQ) => session.changed(changedQ), setEditor: (editor) => { activeEditor = editor; },
    }),
  });
  session = new PaperSession({
    exam, exams: app.exams, proctoring: app.proctoring, positions, ui: browserUi, view, onDone,
    isAborted: () => signal.aborted,
  });
  const proctor = new Proctor({
    settings: exam.settings ?? {}, report: session.reporter,
    onFullscreenChange: (isFullscreen) => session.paintGate(isFullscreen),
    editorSelection: () => activeEditor?.cm?.getSelection?.() ?? '',
  });
  const poller = createPoller(() => session.poll(), { delay: () => session.pollDelay(), whileHidden: true });
  const tick = setInterval(() => {
    if (!view.paintTimer(session.deadline.secondsLeft())) return;
    if (session.tick().expired) poller.poke();
  }, 1000);
  const beforeUnload = (event) => {
    if (session.busy) {
      event.preventDefault();
      event.returnValue = '';
    }
  };
  const offs = bindPaperEvents(host, session, proctor);
  window.addEventListener('beforeunload', beforeUnload);

  session.start();
  proctor.start();
  poller.start();

  return () => {
    session.dispose();
    view.dispose();
    clearInterval(tick);
    poller.stop();
    proctor.stop();
    offs.forEach((off) => off());
    window.removeEventListener('beforeunload', beforeUnload);
  };
}
