/** First-visit walkthrough of CodeLeaf's main workflows, rendered in ctx.dock. */
import { html, render } from '../../../core/dom.js';

const STEPS = [
  { eyebrow: '01 / Workspace', title: 'A focused place to build and run',
    description: 'Write code, explore data and run experiments in one place.',
    points: ['Create and organise files, switch between editor tabs and use language-aware editing.',
      'Run Python, C, C++, Java and JavaScript, and read the output in the console.',
      'Use the Explorer, search, the command palette (Ctrl+K) and settings to shape your workflow.'] },
  { eyebrow: '02 / Data', title: 'Work with MongoDB and SQL data',
    description: 'Query practice datasets and inspect results without leaving the workspace.',
    points: ['Write MongoDB queries in .mongodb files; browse collections, schema and samples in the Database Explorer.',
      'Write SQL in .sql files, as a script or a notebook of cells; each file keeps its own tables.',
      'Review run history and reuse snippets as you iterate.'] },
  { eyebrow: '03 / Assessments', title: 'Create, host and take exams',
    description: 'The Exam Portal covers both the mentor and the student side.',
    points: ['Mentors create a room, prepare a question paper and manage a live session.',
      'Students join with a room number, answer questions, run code and submit.',
      'Questions can be programming, MongoDB/SQL queries or multiple choice.'],
    action: { label: 'Open exam portal', href: '/exams', feature: 'exam' } },
  { eyebrow: '04 / Meetings', title: 'Collaborate in a live meeting',
    description: 'Start or join a meeting and keep your workspace close by.',
    points: ['Talk over audio and video and coordinate participants.',
      'Share your editor with the room so others can follow along.',
      'Use chat and in-call controls to stay aligned.'],
    action: { label: 'Open meetings', href: '/meetings', feature: 'meeting' } },
  { eyebrow: '05 / AI & productivity', title: 'From a question to a clear next step',
    description: 'Assistance and organisation tools help you understand and refine your work.',
    points: ['Ask CodeLeaf AI to review, explain or optimise the active file.',
      'Use snippets, search and history to find previous work quickly.',
      'Adjust editor and execution preferences in Settings.'] },
  { eyebrow: '06 / Your next step', title: 'Choose a workflow and get started',
    description: 'Start with one surface and come back to this guide from Help whenever you need it.',
    points: ['Build or practise in the workspace.', 'Host or join an assessment in the Exam Portal.', 'Start a meeting to collaborate live.'],
    action: { label: 'Enter workspace', href: '/workspace' } },
];

/** One step of the tour; `action` is the step's optional link when its feature is on. */
const stepMarkup = (step, current, action) => html`
      <section class="ws-tour" role="dialog" aria-modal="true" aria-labelledby="ws-tour-title">
        <button type="button" class="ws-icon-button ws-tour-close" data-tour="close" aria-label="Close walkthrough">×</button>
        <p class="ws-tour-eyebrow">${current.eyebrow}</p>
        <h2 id="ws-tour-title" class="ws-tour-title">${current.title}</h2>
        <p class="ws-tour-text">${current.description}</p>
        <ul class="ws-tour-points">${current.points.map((point) => html`<li>${point}</li>`)}</ul>
        <div class="ws-tour-progress" aria-hidden="true">${STEPS.map((_, i) => html`<span class="${i <= step ? 'is-on' : ''}"></span>`)}</div>
        <div class="ws-tour-actions">
          <span class="ws-tour-count">Step ${step + 1} of ${STEPS.length}</span>
          <button type="button" class="btn btn-ghost btn-sm" data-tour="skip">Skip</button>
          ${action ? html`<button type="button" class="btn btn-secondary btn-sm" data-tour="action">${action.label}</button>` : ''}
          <button type="button" class="btn btn-secondary btn-sm" data-tour="back" ${step === 0 ? 'disabled' : ''}>Back</button>
          <button type="button" class="btn btn-primary btn-sm" data-tour="next">${step === STEPS.length - 1 ? 'Finish' : 'Next'}</button>
        </div>
      </section>`;

/**
 * @param {HTMLElement} dock
 * @param {{navigate: (href: string) => void, hasFeature: (name: string) => boolean, onClose: () => void}} options
 * @returns {() => void} close (without marking as seen)
 */
export function openWalkthrough(dock, { navigate, hasFeature, onClose }) {
  const overlay = document.createElement('div');
  overlay.className = 'ws-tour-backdrop';
  overlay.dataset.wsKeys = 'local';
  dock.appendChild(overlay);
  const previousFocus = document.activeElement;
  let step = 0;

  const draw = () => {
    const current = STEPS[step];
    const action = current.action && (!current.action.feature || hasFeature(current.action.feature)) ? current.action : null;
    render(overlay, stepMarkup(step, current, action));
    overlay.querySelector('[data-tour=next]').focus();
  };
  const go = (next) => { step = next; draw(); };
  const close = (done = true) => {
    overlay.remove();
    document.removeEventListener('keydown', onKey, true);
    previousFocus?.focus?.();
    if (done) onClose();
  };
  const onKey = (event) => {
    if (event.key === 'Escape') { event.stopPropagation(); close(); }
  };
  /** data-tour -> what the button does. */
  const buttons = {
    close: () => close(),
    skip: () => close(),
    back: () => { if (step > 0) go(step - 1); },
    next: () => (step < STEPS.length - 1 ? go(step + 1) : close()),
    action: () => { const { href } = STEPS[step].action; close(); navigate(href); },
  };
  overlay.addEventListener('click', (event) => {
    if (event.target === overlay) return close();
    const kind = event.target.closest('[data-tour]')?.dataset.tour;
    if (Object.hasOwn(buttons, kind ?? '')) buttons[kind]();
  });
  document.addEventListener('keydown', onKey, true);
  draw();
  return () => close(false);
}
