/**
 * Exam archives (GET /archive, the results email link) read back for the
 * offline viewer. Archives from the previous app version are converted.
 */
import { fromServer, maxScore } from './questions.js';
import { rankRows } from './leaderboard.js';

export class ArchiveError extends Error {}

/**
 * Parse archive JSON text into the viewer's model.
 * @returns {{exam: object, questions: object[], datasets: object[], rows: object[], submissions: Record<string, object[]>, maxScore: number}}
 */
export function parseArchive(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new ArchiveError(`This file is not valid JSON (${error.message}).`);
  }
  if (data?.exam && Array.isArray(data.questions)) return fromCurrent(data);
  if (data?.roomId && data?.meta && Array.isArray(data.questions)) return fromLegacy(data);
  throw new ArchiveError('This file is not a CodeLeaf exam archive.');
}

function fromCurrent(data) {
  const questions = data.questions.map(fromServer);
  const participants = new Map((data.participants ?? []).map((p) => [p.studentId, p]));
  const rows = (data.leaderboard ?? []).map((row) => ({ ...row, violations: row.violations ?? participants.get(row.studentId)?.violations }));
  return {
    exam: data.exam, questions, datasets: data.datasets ?? [],
    rows: rows.every((r) => r.rank) ? rows : rankRows(rows),
    submissions: data.submissions ?? {},
    maxScore: Number(data.exam.maxScore ?? maxScore(questions)),
  };
}

const LEGACY_TYPES = { query: 'mongo_query', sql: 'sql_query', mcq: 'mcq', coding: 'coding' };
const parseMaybe = (value) => {
  if (typeof value !== 'string') return value ?? {};
  try { return JSON.parse(value); } catch { return {}; }
};
const epochIso = (seconds) => (Number(seconds) > 0 ? new Date(Number(seconds) * 1000).toISOString() : null);

/** A question of the old app in today's shape. */
export function legacyQuestion(q) {
  const type = LEGACY_TYPES[q.type] ?? 'mcq';
  const base = { id: String(q.id), type, title: q.title ?? '', text: q.text ?? '', marks: Number(q.marks) || 0, media: q.media ?? [] };
  if (type === 'mcq') {
    const multi = Boolean(q.isMultiSelect);
    const correct = multi ? (q.correctOptions ?? []).map(Number) : [Number(q.correctOption ?? 0)];
    return fromServer({ ...base, mcq: { options: q.options ?? [], correctOptions: correct, multiSelect: multi, partialCredit: Boolean(q.partialGrading) } });
  }
  if (type === 'coding') {
    return fromServer({ ...base, coding: { allowedLanguages: q.allowedLanguages ?? [q.language ?? 'python'],
      templateType: q.templateType ?? 'scratch', templates: q.templates ?? {}, testCases: q.testCases ?? [] } });
  }
  return fromServer({ ...base, query: { datasetIds: q.datasetIds ?? (q.datasetId ? [q.datasetId] : []),
    expectedQuery: q.expectedQuery ?? '', orderSensitive: false, answerKey: { frozen: Boolean(q.answerFrozen), count: q.answerDocCount ?? 0 } } });
}

function legacySubmission(questionId, raw, question) {
  const sub = parseMaybe(raw);
  const multi = question?.mcq?.multiSelect;
  const score = Number(sub.score) || 0;
  const marks = Number(question?.marks) || 0;
  return {
    questionId, questionType: question?.type ?? '',
    answer: {
      selectedOptions: multi ? (sub.selectedOptions ?? []).map(Number) : sub.selectedOption !== undefined && sub.selectedOption !== null ? [Number(sub.selectedOption)] : [],
      code: sub.code ?? '', language: sub.language ?? '', query: sub.query ?? '',
    },
    graded: { score, maxScore: marks, verdict: score >= marks && marks > 0 ? 'accepted' : score > 0 ? 'partial' : 'wrong_answer', correct: score >= marks && marks > 0 },
    submittedAt: epochIso(sub.submittedAt),
  };
}

function fromLegacy(data) {
  const questions = data.questions.map(legacyQuestion);
  const byId = new Map(questions.map((q) => [q.id, q]));
  const participants = Object.entries(data.participants ?? {}).map(([studentId, value]) => ({ studentId, ...parseMaybe(value) }));
  const submissions = {};
  for (const [studentId, perQuestion] of Object.entries(data.submissions ?? {})) {
    submissions[studentId] = Object.entries(perQuestion ?? {}).map(([qid, raw]) => legacySubmission(qid, raw, byId.get(qid)));
  }
  const ids = new Set([...Object.keys(data.leaderboard ?? {}), ...participants.map((p) => p.studentId)]);
  const people = new Map(participants.map((p) => [p.studentId, p]));
  const rows = [...ids].map((studentId) => {
    const p = people.get(studentId) ?? {};
    const subs = submissions[studentId] ?? [];
    const last = subs.map((s) => Date.parse(s.submittedAt ?? '')).filter(Number.isFinite);
    return {
      studentId, name: p.name ?? 'Unknown', rollNo: p.rollNo ?? '-', branch: p.branch ?? '-', section: p.section ?? '',
      score: Number(data.leaderboard?.[studentId]) || 0, answered: subs.length, correct: subs.filter((s) => s.graded.correct).length,
      lastSubmissionAt: last.length ? new Date(Math.max(...last)).toISOString() : null, finished: true, removed: false,
      violations: { fullscreenExits: Number(p.fullscreenExits) || 0, copyPasteAttempts: Number(p.copyPasteAttempts) || 0 },
    };
  });
  const meta = data.meta;
  return {
    exam: { roomId: data.roomId, title: meta.title || 'Exam', status: 'ended', settings: {}, participantCount: rows.length },
    questions, datasets: [], rows: rankRows(rows), submissions, maxScore: maxScore(questions),
  };
}
