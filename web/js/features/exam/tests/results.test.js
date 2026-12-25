import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accuracy, compareRoll, exportRows, lastPageOffset, pageRows, rankRows } from '../model/leaderboard.js';
import { ArchiveError, parseArchive } from '../model/archive.js';
import { renderMarkdown } from '../model/markdown.js';

test('roll numbers sort naturally with blanks last', () => {
  const rows = [{ rollNo: '21A10' }, { rollNo: '' }, { rollNo: '21A2' }].sort(compareRoll);
  assert.deepEqual(rows.map((r) => r.rollNo), ['21A2', '21A10', '']);
  assert.equal(accuracy({ answered: 4, correct: 3 }), '75%');
  assert.equal(accuracy({ answered: 0 }), '—');
});

test('competition ranks and paging', () => {
  const ranked = rankRows([
    { studentId: 'a', name: 'Ann', rollNo: '2', score: 5, lastSubmissionAt: '2026-01-01T00:02:00Z' },
    { studentId: 'b', name: 'Bob', rollNo: '1', score: 9 },
    { studentId: 'c', name: 'Cy', rollNo: '3', score: 5, lastSubmissionAt: '2026-01-01T00:01:00Z' },
  ]);
  assert.deepEqual(ranked.map((r) => [r.studentId, r.rank]), [['b', 1], ['c', 2], ['a', 2]]);
  assert.deepEqual(pageRows(ranked, { sort: 'roll' }).items.map((r) => r.rollNo), ['1', '2', '3']);
  assert.equal(pageRows(ranked, { q: 'an' }).total, 1);
  const page = pageRows(ranked, { limit: 2, offset: 50 });
  assert.equal(page.offset, 2);
  assert.equal(lastPageOffset(0, 100), 0);
  assert.equal(exportRows(ranked, 10)[0].Percentage, '90%');
});

test('current archives parse', () => {
  const archive = { exam: { roomId: '12345678901', title: 'Mid', maxScore: 10, status: 'ended' },
    questions: [{ id: 'q1', type: 'mcq', marks: 10, mcq: { options: ['a', 'b'], correctOptions: [0] } }],
    participants: [{ studentId: 's1', violations: { fullscreenExits: 2, copyPasteAttempts: 0 } }],
    leaderboard: [{ rank: 1, studentId: 's1', name: 'Ann', score: 10 }], submissions: { s1: [{ questionId: 'q1' }] } };
  const parsed = parseArchive(JSON.stringify(archive));
  assert.equal(parsed.maxScore, 10);
  assert.equal(parsed.rows[0].violations.fullscreenExits, 2);
  assert.throws(() => parseArchive('{"x":1}'), ArchiveError);
  assert.throws(() => parseArchive('nope'), ArchiveError);
});

test('legacy archives are converted', () => {
  const legacy = { roomId: 'MNG-ABC', meta: { title: 'Old' },
    questions: [{ id: 'q1', type: 'mcq', marks: 4, options: ['a', 'b'], correctOption: 1 }],
    participants: { s1: JSON.stringify({ name: 'Ann', rollNo: 'R1', fullscreenExits: 1 }) },
    leaderboard: { s1: '4' }, submissions: { s1: { q1: JSON.stringify({ score: 4, selectedOption: 1, submittedAt: 1767225600 }) } } };
  const parsed = parseArchive(JSON.stringify(legacy));
  assert.equal(parsed.rows[0].score, 4);
  assert.equal(parsed.rows[0].correct, 1);
  assert.deepEqual(parsed.submissions.s1[0].answer.selectedOptions, [1]);
  assert.equal(parsed.exam.title, 'Old');
});

test('markdown is escaped and limited', () => {
  const html = renderMarkdown('# Title\n\nHello **bold** and `<b>` <script>alert(1)</script>\n\n- a\n- b\n\n[media:abc]\n\n```\nx < y\n```\n[x](javascript:alert(1)) [ok](https://e.org)');
  assert.match(html, /<h3>Title<\/h3>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<code>&lt;b&gt;<\/code>/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /<ul><li>a<\/li><li>b<\/li><\/ul>/);
  assert.match(html, /src="\/api\/v1\/media\/abc"/);
  assert.match(html, /<pre class="exam-md-pre"><code>x &lt; y<\/code><\/pre>/);
  assert.doesNotMatch(html, /href="javascript/);
  assert.match(html, /href="https:\/\/e.org"/);
  assert.match(renderMarkdown('[media:m1]', { media: { m1: { url: '/api/v1/media/m1', name: '"x"' } } }), /alt="&quot;x&quot;"/);
});
