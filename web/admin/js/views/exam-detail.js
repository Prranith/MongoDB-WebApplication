/**
 * One exam in the drawer (the view of ExamDetailPresenter): summary,
 * settings, and lazily loaded tabs for the participant roster, questions,
 * media, datasets, jobs and paper audit; end / delete. Data and paging live
 * in presenters/exam-detail.js, tab bodies in exam-roster.js and exam-tabs.js;
 * end / delete go through the EXAM_RECORD_ACTIONS command registry, which
 * ignores unknown action names instead of defaulting to delete.
 */
import { $, on } from '../../../js/core/dom.js';
import { bindRecordActions, loadRecord } from '../drawer-record.js';
import { dash, num, when } from '../format.js';
import { bindMoreButton } from '../paging-view.js';
import { ExamDetailPresenter } from '../presenters/exam-detail.js';
import { EXAM_RECORD_ACTIONS } from '../presenters/record-actions.js';
import { bindTabs, errorPanel, h, kpi, kv, lazyTabs, mount, openLink, pill, tabs } from '../ui.js';
import { auditTab, datasetsTab, jobsTab, mediaTab, questionsTab } from './exam-tabs.js';
import { rosterPanel, rosterRows } from './exam-roster.js';

/**
 * @param {{api: import('../api.js').AdminApi, drawer: import('../drawer.js').Drawer,
 *          admin: {canOperate: boolean}, changed: () => void}} ctx
 * @param {string} roomId
 */
export async function openExam(ctx, roomId) {
  const { api, drawer } = ctx;
  let exam;
  const loaded = await loadRecord(drawer, `Exam ${roomId}`,
    (signal) => (exam = new ExamDetailPresenter({ api, roomId, signal })).load());
  if (!loaded) return;
  const { view, data } = loaded;
  drawer.setTitle(`${data.exam.title || 'Exam'} \u00b7 ${data.exam.roomId}`);
  drawer.render(h`${summary(data, ctx.admin.canOperate)}<div class="card">${tabs(tabNames(data))}</div>`);
  view.onClose(bindTabs(view.body, lazyTabs(view.body, tabEntries(exam))));
  bindRoster(view, exam);
  bindJobs(view, exam);
  view.onClose(bindRecordActions(ctx, view, 'exam-action', EXAM_RECORD_ACTIONS, exam, () => openExam(ctx, exam.roomId)));
}

const tabNames = ({ exam, total }) => [
  ['participants', `Participants (${num(total ?? exam.participantCount)})`], ['questions', `Questions (${num(exam.questionCount)})`],
  ['media', 'Media'], ['datasets', 'Datasets'], ['jobs', 'Jobs'], ['audit', 'Paper audit'],
];

/** Tab key -> {load?, render} for lazyTabs(); the three paper tabs share one cached request. */
const tabEntries = (exam) => ({
  participants: { render: () => rosterPanel(exam) },
  questions: { load: () => exam.paper(), render: questionsTab },
  media: { load: () => exam.media(), render: mediaTab },
  datasets: { load: () => exam.paper(), render: datasetsTab },
  jobs: { load: () => exam.loadJobs(), render: jobsTab },
  audit: { load: () => exam.paper(), render: auditTab },
});

/** Roster paging and search repaint only the roster rows. */
function bindRoster(view, exam) {
  const reload = async (change) => {
    const target = $('[data-roster=panel]', view.body);
    try {
      await change();
      const panel = $('[data-roster=panel]', view.body);
      if (panel) mount(panel, rosterRows(exam));
    } catch (error) {
      if (error?.name !== 'AbortError' && target?.isConnected) mount(target, errorPanel(error));
    }
  };
  view.onClose(on(view.body, 'click', '[data-roster=prev], [data-roster=next]', (event, button) => {
    reload(() => exam.turnPage(button.dataset.roster));
  }));
  view.onClose(on(view.body, 'change', '[data-roster=q]', (event, input) => {
    reload(() => exam.search(input.value));
  }));
}

/** "Load older" in the Jobs tab. */
function bindJobs(view, exam) {
  view.onClose(bindMoreButton(view.body, exam.jobs, () => {
    const body = view.body.querySelector('.tab-body');
    if (body) mount(body, jobsTab(exam.jobs));
  }, 'exam-jobs-more'));
}

function summary(data, canOperate) {
  const e = data.exam;
  const s = data.settings ?? {};
  return h`
    <div class="grid kpis">
      ${kpi('Status', h`${pill(e.status)}${e.locked ? h` ${pill('locked', 'info')}` : ''}`, e.endReason ? `ended: ${e.endReason}` : '')}
      ${kpi('Students', num(data.total ?? e.participantCount))}
      ${kpi('Questions', num(e.questionCount), (e.questionTypes ?? []).join(', '))}
      ${kpi('Total marks', num(e.totalMarks))}
      ${kpi('Duration', e.timed ? `${num(e.durationMinutes)} min` : 'untimed', (e.languages ?? []).join(', '))}
    </div>
    <div class="toolbar">
      <span class="muted">Mentor ${openLink('user', e.mentorId)}</span><span class="grow"></span>
      ${canOperate ? h`
        ${e.status === 'ended' ? '' : h`<button type="button" class="btn btn-sm" data-exam-action="end">End exam</button>`}
        <button type="button" class="btn btn-sm btn-danger" data-exam-action="delete">Delete exam</button>` : ''}
    </div>
    <div class="grid two">
      <div class="card"><h3>Timeline</h3>${kv([
        ['Created', when(e.createdAt)], ['Scheduled start', when(e.scheduledStartAt)],
        ['Started', when(e.startedAt)], ['Ended', when(e.endedAt)],
      ])}</div>
      <div class="card"><h3>Proctoring</h3>${kv([
        ['Fullscreen required', s.fullscreenRequired ? pill('yes', 'info') : 'no'],
        ['Max fullscreen exits', dash(s.maxFullscreenExits)],
        ['Block copy / paste', s.blockCopyPaste ? pill('yes', 'info') : 'no'],
        ['Max paste attempts', dash(s.maxCopyPasteAttempts)],
        ['Reveal hidden test failures', s.revealHiddenFailures ? 'yes' : 'no'],
      ])}</div>
    </div>`;
}
