/**
 * The Results tab: the ranked table (live while the exam runs), exports
 * (CSV, Excel, full archive JSON), the e-mail status and a link to the
 * shareable leaderboard page. Results are read through app.results
 * (services/exam-results.js); the refresh rate follows the exam phase.
 */
import { html, on, render } from '../../../../core/dom.js';
import { toast, toastError } from '../../../../ui/toast.js';
import { phaseOf } from '../../model/exam-phase.js';
import { exportRows } from '../../model/leaderboard.js';
import { downloadCsv, downloadJson, fileSlug } from '../../services/files.js';
import { createPoller } from '../../services/poller.js';
import { exportXlsx } from '../../services/xlsx-export.js';
import { mountLeaderboard } from '../shared/leaderboard-table.js';
import { openSubmissions } from '../shared/submission-viewer.js';
import { withBusy } from '../shared/ui.js';
import { openMailDialog } from './dialogs.js';

/**
 * Open one participant's answers by student id (the old /<studentId>/submission links).
 * @param {import('../../app.js').ExamApp} app
 */
export async function openParticipantAnswers(app, roomId, studentId, questions) {
  const row = await app.results.findRow(roomId, studentId); // null: the viewer below reports a failure
  openSubmissions({
    row: row ?? { studentId, name: 'Participant' }, questions,
    load: () => app.results.submissions(roomId, studentId),
  });
}

const toolsMarkup = (roomId, hasMail) => html`
  <div class="exam-results">
    <div class="exam-results-tools">
      <a class="btn btn-ghost btn-sm" href="/exams/${roomId}/leaderboard">Open leaderboard page</a>
      <span class="exam-grow"></span>
      <button type="button" class="btn btn-secondary btn-sm" data-exam-res="csv">CSV</button>
      <button type="button" class="btn btn-secondary btn-sm" data-exam-res="xlsx">Excel</button>
      <button type="button" class="btn btn-secondary btn-sm" data-exam-res="archive" title="Paper, datasets, answers and results in one JSON file (open it later under Exams → offline)">Download archive</button>
      ${hasMail ? html`<button type="button" class="btn btn-secondary btn-sm" data-exam-res="mail">E-mails</button>` : ''}
    </div>
    <div data-exam-res="table"></div>
  </div>`;

/** Download every row as CSV or Excel, in the table's sort order. */
async function exportResults(app, exam, sort, kind) {
  const { rows, maxScore } = await app.results.allRows(exam.roomId, sort);
  if (!rows.length) return toast('No results to export yet.', { kind: 'warning' });
  const data = exportRows(rows, maxScore, { byScore: sort === 'score' });
  const name = `${fileSlug(exam.title)}_results`;
  if (kind === 'csv') return downloadCsv(data, `${name}.csv`);
  return exportXlsx(data, name);
}

/**
 * @param {HTMLElement} host
 * @param {{app: import('../../app.js').ExamApp, getExam: () => object, questions: () => object[]}} options
 * @returns {{destroy: () => void}}
 */
export function mountResults(host, { app, getExam, questions }) {
  const roomId = getExam().roomId;
  render(host, toolsMarkup(roomId, app.notifications.available));

  const table = mountLeaderboard(host.querySelector('[data-exam-res="table"]'), {
    mentor: true,
    source: app.results.source(roomId),
    onView: (row) => openSubmissions({ row, questions: questions(), load: () => app.results.submissions(roomId, row.studentId) }),
  });
  const poller = createPoller(() => table.refresh(), { delay: () => phaseOf(getExam().status).resultsPollMs });
  const busy = (button, label, task) => withBusy(button, async () => {
    try {
      await task();
    } catch (error) {
      toastError(error);
    }
  }, label);

  const offs = [
    on(host, 'click', '[data-exam-res="csv"]', (event, button) => busy(button, 'Exporting…', () => exportResults(app, getExam(), table.query().sort, 'csv'))),
    on(host, 'click', '[data-exam-res="xlsx"]', (event, button) => busy(button, 'Exporting…', () => exportResults(app, getExam(), table.query().sort, 'xlsx'))),
    on(host, 'click', '[data-exam-res="archive"]', (event, button) => busy(button, 'Preparing…', async () => {
      downloadJson(await app.results.archive(roomId), `${fileSlug(getExam().title)}_archive_${roomId}.json`);
    })),
    on(host, 'click', '[data-exam-res="mail"]', () => openMailDialog(app, getExam())),
  ];
  const startTimer = setTimeout(() => poller.start(), 10_000);
  return {
    destroy() {
      clearTimeout(startTimer);
      poller.stop();
      table.destroy();
      offs.forEach((off) => off());
    },
  };
}
