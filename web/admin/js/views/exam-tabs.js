/**
 * Tab bodies for the exam drawer: the paper's questions (with answers),
 * uploaded media, datasets with sample documents, the exam's jobs and the
 * paper's change history. Pure markup from the admin API payloads.
 */
import { ago, bytes, dash, num, when } from '../format.js';
import { mediaKind, questionTitles } from '../model/exams.js';
import { empty, h, json, moreButton, table } from '../ui.js';
import { questionBody } from './exam-question-bodies.js';
import { jobsTable } from '../widgets/job-table.js';

/** Questions with their answers, test cases and attached media. */
export function questionsTab(paper) {
  const questions = paper?.questions ?? [];
  if (!questions.length) return empty('The paper has no questions yet.');
  return h`<p class="muted small">Paper version ${num(paper.paperVersion)} \u00b7 ${num(questions.length)} questions
      \u00b7 ${num(questions.reduce((sum, q) => sum + (Number(q.marks) || 0), 0))} marks</p>
    ${questions.map((q, i) => h`<details class="card">
      <summary>${i + 1}. ${dash(q.title)} <span class="muted small">${q.type} \u00b7 ${num(q.marks)} marks</span></summary>
      ${q.text ? h`<pre class="code wrap-text">${q.text}</pre>` : ''}
      ${questionBody(q)}
      ${(q.media ?? []).length ? h`<h4>Media</h4><div class="media-grid">${q.media.map((m) => mediaTile(m))}</div>` : ''}
    </details>`)}`;
}

/** One file: an inline preview for images and video, a link otherwise. */
export function mediaTile(m, { usedBy = null } = {}) {
  const kind = mediaKind(m.mimeType);
  const url = m.url;
  const preview = !url ? h`<div class="empty-state">file missing</div>`
    : kind === 'image' ? h`<a href="${url}" target="_blank" rel="noopener"><img src="${url}" alt="${m.name ?? ''}" loading="lazy"/></a>`
      : kind === 'video' ? h`<video src="${url}" controls preload="metadata"></video>` : '';
  return h`<div class="media-tile">${preview}
    <div class="small">${url ? h`<a href="${url}" target="_blank" rel="noopener">${m.name || m.id}</a>` : (m.name || m.id)}</div>
    <div class="muted small">${dash(m.mimeType)} \u00b7 ${bytes(m.size)}</div>
    ${usedBy ? h`<div class="muted small">${usedBy.length ? `Used by ${usedBy.map((q) => q.title || q.id).join(', ')}` : 'Not used by any question'}</div>` : ''}
  </div>`;
}

/** Every uploaded file and any question media that no longer exists. */
export function mediaTab(media) {
  const items = media?.items ?? [];
  const missing = media?.missing ?? [];
  return h`<p class="muted small">${num(items.length)} files \u00b7 ${bytes(items.reduce((sum, m) => sum + (Number(m.size) || 0), 0))}</p>
    ${items.length ? h`<div class="media-grid">${items.map((m) => mediaTile(m, { usedBy: m.questions ?? [] }))}</div>`
      : empty('No files were uploaded for this exam.')}
    ${missing.length ? h`<div class="notice notice-bad">Questions refer to ${num(missing.length)} file(s) that are gone:
      <span class="mono small">${missing.join(', ')}</span></div>` : ''}`;
}

/** Datasets with their sample documents. */
export function datasetsTab(paper) {
  const datasets = paper?.datasets ?? [];
  if (!datasets.length) return empty('This exam has no datasets.');
  return h`${datasets.map((d) => h`<details class="card">
    <summary>${dash(d.name)} <span class="muted small">${d.collection ?? ''} \u00b7 ${num(d.docCount)} documents
      \u00b7 created ${when(d.createdAt)}</span></summary>
    <p class="muted small">Id <span class="mono">${d.datasetId}</span>. Showing the first ${num((d.sample ?? []).length)} documents.</p>
    ${json(d.sample ?? [])}
  </details>`)}`;
}

/** The exam's code runs and grading jobs, newest first. */
export const jobsTab = (list) => h`${jobsTable(list.items)}${moreButton(list, 'exam-jobs-more')}`;

/** Paper edits, newest first. */
export function auditTab(paper) {
  const titles = questionTitles(paper);
  const names = (ids) => (ids ?? []).map((id) => titles[id] ?? id).join(', ') || '\u2014';
  return table([
    { h: 'Version', num: true, f: (e) => num(e.paperVersion) },
    { h: 'When', f: (e) => h`<span title="${when(e.at)}">${ago(e.at)}</span>` },
    { h: 'By', f: (e) => dash(e.by) },
    { h: 'Questions', num: true, f: (e) => num(e.questionCount) },
    { h: 'Changed', wrap: true, f: (e) => names(e.changedQuestionIds) },
    { h: 'Removed', wrap: true, f: (e) => names(e.removedQuestionIds) },
  ], paper?.paperAudit ?? [], { empty: 'The paper has not been edited since it was created.' });
}
