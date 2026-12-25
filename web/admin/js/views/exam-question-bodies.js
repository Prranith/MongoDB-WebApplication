/**
 * Per-type question bodies for the exam drawer's Questions tab (Strategy
 * registry). Each renderer turns one question type's payload into markup;
 * supporting a new question type means adding one entry, not editing an
 * if-chain.
 */
import { dash, num, when } from '../format.js';
import { h, kv, pill, table } from '../ui.js';

/** Options with the correct ones marked. */
export function mcqBody(q) {
  const correct = new Set((q.mcq.correctOptions ?? []).map(String));
  return h`${table([
    { h: '#', num: true, f: ([i]) => i + 1 },
    { h: 'Option', wrap: true, f: ([, text]) => text },
    { h: 'Correct', f: ([i, text]) => (correct.has(String(i)) || correct.has(String(text)) ? pill('correct', 'good') : '') },
  ], (q.mcq.options ?? []).map((text, i) => [i, text]), { empty: 'No options.' })}
    <p class="muted small">${q.mcq.multiSelect ? 'Multiple answers' : 'Single answer'}${q.mcq.partialCredit ? ' \u00b7 partial credit' : ''}</p>`;
}

/** Languages, test cases and per-language templates. */
export function codingBody(q) {
  const c = q.coding;
  return h`${kv([
    ['Languages', (c.allowedLanguages ?? []).join(', ') || '\u2014'], ['Template', dash(c.templateType)],
    ['Test cases', `${num((c.testCases ?? []).length)} (${num((c.testCases ?? []).filter((t) => t.isSample).length)} sample)`],
  ])}
    ${table([
      { h: '#', num: true, f: ([i]) => i + 1 },
      { h: 'Input', wrap: true, f: ([, t]) => h`<span class="mono small">${t.input}</span>` },
      { h: 'Expected', wrap: true, f: ([, t]) => h`<span class="mono small">${t.expectedOutput}</span>` },
      { h: 'Sample', f: ([, t]) => (t.isSample ? pill('sample', 'info') : 'hidden') },
    ], (c.testCases ?? []).map((t, i) => [i, t]), { empty: 'No test cases.' })}
    ${Object.entries(c.templates ?? {}).map(([lang, t]) => h`<details><summary>${lang} templates</summary>
      ${t.starterCode ? h`<h4>Starter</h4><pre class="code">${t.starterCode}</pre>` : ''}
      ${t.driverCode ? h`<h4>Driver</h4><pre class="code">${t.driverCode}</pre>` : ''}
      ${t.editorialCode ? h`<h4>Editorial</h4><pre class="code">${t.editorialCode}</pre>` : ''}</details>`)}`;
}

/** Datasets, the expected query and the frozen answer key. */
export function queryBody(q) {
  const key = q.query.answerKey ?? {};
  return kv([
    ['Datasets', (q.query.datasetIds ?? []).join(', ') || '\u2014'],
    ['Expected query', q.query.expectedQuery ? h`<pre class="code">${q.query.expectedQuery}</pre>` : '\u2014'],
    ['Order matters', q.query.orderSensitive ? 'yes' : 'no'],
    ['Answer key', key.frozen ? h`${pill('frozen', 'good')} ${num(key.count)} rows \u00b7 ${when(key.frozenAt)}` : pill('not frozen', 'warn')],
  ]);
}

/** Question payload key -> body renderer, checked in this order. */
export const QUESTION_BODY_RENDERERS = Object.freeze({ mcq: mcqBody, coding: codingBody, query: queryBody });

/** The body for whichever type payload the question carries, or '' for an unknown type. */
export function questionBody(q) {
  const key = Object.keys(QUESTION_BODY_RENDERERS).find((k) => q[k]);
  return key ? QUESTION_BODY_RENDERERS[key](q) : '';
}
