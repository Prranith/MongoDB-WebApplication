/**
 * The question paper as the mentor edits it, and its wire shape (PUT /questions).
 * A draft keeps the server's shape plus `media` refs, so saving is a projection.
 * The type-specific part of each question is handled by its QuestionKind
 * (question-kinds.js).
 */
import { CODING_LANGUAGES, questionKind } from './question-kinds.js';

export { CODING_LANGUAGES, LANGUAGE_LABELS, QUERY_PLACEHOLDER, STARTER_CODE } from './question-kinds.js';

export const QUESTION_TYPES = Object.freeze({
  mcq: { label: 'MCQ', name: 'Multiple choice', chip: 'mcq' },
  coding: { label: 'CODING', name: 'Coding', chip: 'coding' },
  mongo_query: { label: 'QUERY', name: 'MongoDB query', chip: 'query' },
  sql_query: { label: 'SQL', name: 'SQL query', chip: 'sql' },
});

export const typeInfo = (type) => QUESTION_TYPES[type] ?? QUESTION_TYPES.mcq;

/** A short random id the server accepts (letters/digits, ≤ 64). */
export function newQuestionId(random = Math.random) {
  let id = '';
  while (id.length < 8) id += random().toString(36).slice(2).toUpperCase();
  return id.slice(0, 8);
}

/** A new, valid-by-default question of `type`. */
export function newQuestion(type, id = newQuestionId()) {
  const kind = questionKind(type);
  return { id, type, title: '', text: '', marks: 10, media: [], [kind.part]: kind.create(type) };
}

/** Deep-ish copy of a question from the mentor view, with every part filled in. */
export function fromServer(question) {
  const q = structuredClone(question);
  q.title ??= '';
  q.text ??= '';
  q.media = Array.isArray(q.media) ? q.media.filter((m) => m?.id) : (q.mediaIds ?? []).map((id) => ({ id }));
  delete q.mediaIds;
  const kind = questionKind(q.type);
  q[kind.part] = kind.normalize(q[kind.part]);
  return q;
}

/** The wire shape of one question (never sends display-only fields). */
export function toPayload(q) {
  const kind = questionKind(q.type);
  return { id: q.id, type: q.type, title: q.title ?? '', text: q.text ?? '', marks: Number(q.marks) || 0,
    mediaIds: (q.media ?? []).map((m) => m.id), [kind.part]: kind.payload(q[kind.part]) };
}

export const paperPayload = (questions) => questions.map(toPayload);

/** Total marks of a paper. */
export const maxScore = (questions) => questions.reduce((sum, q) => sum + (Number(q.marks) || 0), 0);

/** One-line summary for lists: images show as "[image]". */
export function questionSnippet(q, length = 60) {
  const flat = String(q?.title || q?.text || '').replace(/\[media:[^\]]+\]/g, '[image]').replace(/\s+/g, ' ').trim();
  if (!flat) return 'No text yet';
  return flat.length > length ? `${flat.slice(0, length)}…` : flat;
}

/** Make an MCQ single- or multi-select, keeping a valid answer key. */
export function setMultiSelect(mcq, multi) {
  const correct = multi ? mcq.correctOptions : mcq.correctOptions.slice(0, 1);
  return { ...mcq, multiSelect: multi, partialCredit: multi && mcq.partialCredit, correctOptions: correct.length ? correct : [0] };
}

/** Remove option `index`, shifting the answer key (keeps at least 2 options). */
export function removeOption(mcq, index) {
  if (mcq.options.length <= 2) return mcq;
  const options = mcq.options.filter((_, i) => i !== index);
  let correct = mcq.correctOptions.filter((i) => i !== index).map((i) => (i > index ? i - 1 : i));
  if (!correct.length) correct = [0];
  return { ...mcq, options, correctOptions: correct };
}

/** Toggle option `index` as correct (single-select replaces the answer). */
export function toggleCorrect(mcq, index, checked) {
  if (!mcq.multiSelect) return { ...mcq, correctOptions: [index] };
  const set = new Set(mcq.correctOptions);
  if (checked) set.add(index); else set.delete(index);
  return { ...mcq, correctOptions: [...set].sort((a, b) => a - b) };
}

/** Allow or disallow a language; at least one stays allowed. Returns null when refused. */
export function toggleLanguage(coding, language) {
  const allowed = coding.allowedLanguages.includes(language)
    ? coding.allowedLanguages.filter((lang) => lang !== language)
    : CODING_LANGUAGES.filter((lang) => lang === language || coding.allowedLanguages.includes(lang));
  return allowed.length ? { ...coding, allowedLanguages: allowed } : null;
}
