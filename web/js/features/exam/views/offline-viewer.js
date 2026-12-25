/**
 * /exams/offline — open an exam archive file (downloaded from the console or
 * linked in the results e-mail) without the server: results, each student's
 * answers, the paper and the datasets. Nothing is uploaded. View of
 * ArchiveSession (presenters/archive-session.js, MVP).
 */
import { html, on, render } from '../../../core/dom.js';
import { formatRoomId } from '../../../contracts/room-ids.js';
import { pickFiles } from '../../../ui/files.js';
import { settingsSummary } from '../model/settings.js';
import { formatWhen } from '../model/time.js';
import { ArchiveSession } from '../presenters/archive-session.js';
import { downloadCsv, fileSlug } from '../services/files.js';
import { exportXlsx } from '../services/xlsx-export.js';
import { mountLeaderboard } from './shared/leaderboard-table.js';
import { paperView } from './shared/paper-view.js';
import { openSubmissions } from './shared/submission-viewer.js';
import { statusChip } from './shared/ui.js';
import { browserUi } from './shared/ui-port.js';

const dropZone = () => html`
  <section class="exam-page exam-narrow">
    <a class="exam-back" href="/exams">← Exam portal</a>
    <div class="card exam-card exam-drop" data-exam-off="drop" tabindex="0">
      <h1 class="exam-page-title">Open an exam archive</h1>
      <p class="muted">Choose or drop the <span class="mono">.json</span> archive downloaded from an exam's Results tab. It is read in this browser only.</p>
      <button type="button" class="btn btn-primary" data-exam-off="pick">Choose file…</button>
    </div>
  </section>`;

function viewerFrame(model) {
  const { exam } = model;
  return html`
    <section class="exam-page exam-wide">
      <header class="exam-lb-head">
        <a class="exam-back" href="/exams/offline" data-exam-off="close">← Open another archive</a>
        <h1 class="exam-page-title">${exam.title || 'Exam'} <span class="exam-chip exam-chip-waiting">Offline</span></h1>
        <div class="muted"><span class="mono">${exam.displayRoomId || formatRoomId(exam.roomId ?? '')}</span> ${exam.status ? statusChip(exam.status) : ''}
          ${exam.startedAt ? `· started ${formatWhen(exam.startedAt)}` : ''} ${exam.endedAt ? `· ended ${formatWhen(exam.endedAt)}` : ''}</div>
        <div class="muted exam-small">${settingsSummary(exam.settings ?? {}, exam.schedule?.startAt ? 'scheduled' : 'manual')} · ${model.questions.length} question(s) · ${model.maxScore} marks · ${model.rows.length} participant(s)</div>
      </header>
      <nav class="exam-console-tabs" role="tablist">
        <button type="button" class="exam-tab is-active" data-exam-off="tab" data-tab="results">Results</button>
        <button type="button" class="exam-tab" data-exam-off="tab" data-tab="paper">Paper</button>
        <button type="button" class="exam-tab" data-exam-off="tab" data-tab="datasets">Datasets (${model.datasets.length})</button>
        <span class="exam-grow"></span>
        <button type="button" class="btn btn-secondary btn-sm" data-exam-off="csv">CSV</button>
        <button type="button" class="btn btn-secondary btn-sm" data-exam-off="xlsx">Excel</button>
      </nav>
      <div class="card exam-card" data-exam-off="panel"></div>
    </section>`;
}

const datasetsView = (datasets) => (datasets.length ? html`${datasets.map((d) => html`
  <details class="exam-sub-item"><summary><strong>${d.name}</strong> <span class="mono muted">${d.collection ?? ''}</span>
    <span class="muted exam-small">${(d.documents ?? []).length} rows</span></summary>
    <pre class="exam-code exam-docs">${(d.documents ?? []).slice(0, 200).map((doc) => JSON.stringify(doc)).join('\n')}</pre></details>`)}`
  : html`<p class="muted">No datasets.</p>`);

/**
 * @param {import('../app.js').ExamApp} app
 * @param {HTMLElement} host
 */
export function mountOfflineViewer(app, host) {
  const archive = new ArchiveSession({ ui: browserUi });
  let table = null;
  const closeTable = () => {
    table?.destroy();
    table = null;
  };
  const showPanel = (tab) => {
    closeTable();
    table = renderPanel(host, archive, tab);
  };
  const open = async (file) => {
    if (!await archive.open(file)) return;
    render(host, viewerFrame(archive.model));
    showPanel('results');
  };
  const pick = async () => open((await pickFiles({ accept: '.json,application/json' }))[0]);
  const offs = [
    on(host, 'click', '[data-exam-off="pick"]', pick),
    on(host, 'keydown', '[data-exam-off="drop"]', (event) => { if (event.key === 'Enter' || event.key === ' ') pick(); }),
    on(host, 'dragover', '[data-exam-off="drop"]', (event) => event.preventDefault()),
    on(host, 'drop', '[data-exam-off="drop"]', (event) => {
      event.preventDefault();
      open(event.dataTransfer?.files?.[0]);
    }),
    on(host, 'click', '[data-exam-off="tab"]', (event, button) => showPanel(button.dataset.tab)),
    on(host, 'click', '[data-exam-off="csv"]', () => exportResults(archive, 'csv')),
    on(host, 'click', '[data-exam-off="xlsx"]', () => exportResults(archive, 'xlsx')),
    on(host, 'click', '[data-exam-off="close"]', (event) => {
      event.preventDefault();
      closeTable();
      archive.close();
      render(host, dropZone());
    }),
  ];
  render(host, dropZone());
  return () => {
    closeTable();
    offs.forEach((off) => off());
  };
}

/** Render one tab; returns the results table when that tab is shown. */
function renderPanel(host, archive, tab) {
  const { model } = archive;
  const panel = host.querySelector('[data-exam-off="panel"]');
  host.querySelectorAll('[data-exam-off="tab"]').forEach((b) => b.classList.toggle('is-active', b.dataset.tab === tab));
  if (tab === 'paper' || tab === 'datasets') {
    render(panel, tab === 'paper' ? paperView(model.questions, model.datasets) : datasetsView(model.datasets));
    return null;
  }
  return mountLeaderboard(panel, {
    mentor: true,
    source: archive.source(),
    onView: (row) => openSubmissions({ row, questions: model.questions, load: () => archive.submissions(row) }),
  });
}

async function exportResults(archive, kind) {
  const { rows, title } = archive.exportData();
  const name = `${fileSlug(title)}_results`;
  if (kind === 'csv') downloadCsv(rows, `${name}.csv`);
  else await exportXlsx(rows, name, undefined, { ui: browserUi });
}
