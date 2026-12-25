/** Exam rooms: active (live + waiting) by default, or any status; a row opens the exam's record. */
import { on } from '../../../js/core/dom.js';
import { quietly } from '../actions.js';
import { ago, dash, num, when } from '../format.js';
import { EXAM_STATUSES } from '../model/exams.js';
import { CursorList } from '../paging.js';
import { bindMoreButton } from '../paging-view.js';
import { countLabel, h, mount, moreButton, openLink, options, pill, slot, table } from '../ui.js';

const filters = { status: EXAM_STATUSES[0][0] };

export default {
  id: 'exams',
  title: 'Exam rooms',
  live: true,

  /** @param {import('../shell.js').ViewContext} ctx */
  create(ctx) {
    const { api, host, signal } = ctx;
    const list = new CursorList((cursor) => api.exams({ status: filters.status, cursor, limit: 50 }, { signal }));
    const paint = () => {
      slot(host, 'e-count', `${countLabel(list.items.length, null, 'rooms')}${list.hasMore ? ' (more available)' : ''}`);
      slot(host, 'e-list', h`${table([
        { h: 'Room', f: (e) => h`<span class="mono">${e.roomId}</span>` },
        { h: 'Title', wrap: true, f: (e) => h`<b>${dash(e.title)}</b>` },
        { h: 'Status', f: (e) => h`${pill(e.status)}${e.locked ? h` ${pill('locked', 'info')}` : ''}` },
        { h: 'Mentor', f: (e) => openLink('user', e.mentorId) },
        { h: 'Students', num: true, f: (e) => num(e.participantCount) },
        { h: 'Questions', f: (e) => h`${num(e.questionCount)} <span class="muted small">${(e.questionTypes ?? []).join(', ')}</span>` },
        { h: 'Marks', num: true, f: (e) => num(e.totalMarks) },
        { h: 'Duration', num: true, f: (e) => (e.timed ? `${num(e.durationMinutes)} min` : 'untimed') },
        { h: 'Started', f: (e) => (e.startedAt ? ago(e.startedAt) : '\u2014') },
        { h: 'Created', f: (e) => when(e.createdAt) },
      ], list.items, { empty: 'No exam rooms in this state.', rowAttrs: (e) => ({ open: `exam:${e.roomId}` }) })}${moreButton(list)}`);
    };

    ctx.onCleanup(on(host, 'change', '[data-filter=status]', async (event, select) => {
      filters.status = select.value;
      if (await quietly(list.load({ reset: true }))) paint();
    }));
    ctx.onCleanup(bindMoreButton(host, list, paint));

    return {
      async refresh({ first, reset }) {
        if (first) {
          mount(host, h`<div class="toolbar">
              <select class="select auto" data-filter="status" aria-label="Status">${options(EXAM_STATUSES, filters.status)}</select>
              <span class="muted" id="e-count"></span></div>
            <div id="e-list"></div>`);
        }
        if (await list.load({ reset })) paint();
      },
    };
  },
};
