/**
 * View models for run, check and grade results (pure: the console renders them).
 * Hidden test cases never carry data except the one the server chose to reveal.
 */

const VERDICTS = {
  accepted: ['Accepted', 'pass'],
  partial: ['Partially accepted', 'partial'],
  wrong_answer: ['Wrong answer', 'fail'],
  runtime_error: ['Runtime error', 'fail'],
  time_limit_exceeded: ['Time limit exceeded', 'fail'],
  compilation_error: ['Compilation error', 'fail'],
  restricted: ['Uses a restricted API', 'fail'],
  unavailable: ['Runtime unavailable, try again', 'fail'],
  reference_error: ['Reference solution failed', 'partial'],
  no_reference: ['No reference solution to compare with', 'partial'],
};

const RUN_STATUS = {
  ok: 'Finished', runtime_error: 'Runtime error', timeout: 'Time limit exceeded', compile_error: 'Compilation error',
  restricted: 'Uses a restricted API', unsupported: 'Not supported by the sandbox', unavailable: 'Runtime unavailable',
  not_run: 'Not run (time budget used up)',
};

/** @returns {{label: string, tone: 'pass'|'fail'|'partial'}} */
export function verdictInfo(verdict) {
  const [label, tone] = VERDICTS[verdict] ?? [String(verdict ?? 'Unknown').replace(/_/g, ' '), 'fail'];
  return { label, tone };
}

export const runStatusLabel = (status) => RUN_STATUS[status] ?? String(status ?? '');

/** Result of Run on the sample cases (never a grade). */
export function sampleRunView(result) {
  const cases = (result.cases ?? []).map((c) => ({
    label: `Case ${Number(c.index) + 1}`,
    passed: Boolean(c.passed),
    word: c.passed ? 'Matches' : c.ok ? "Doesn't match" : runStatusLabel(c.status),
    input: c.input ?? '', expected: c.expectedOutput ?? '', stdout: c.stdout ?? '', stderr: c.stderr ?? '',
    durationMs: c.durationMs ?? 0,
  }));
  const plain = result.plain ? { stdout: result.plain.stdout ?? '', stderr: result.plain.stderr ?? '',
    statusLabel: runStatusLabel(result.plain.status), ok: Boolean(result.plain.ok), exitCode: result.plain.exitCode } : null;
  return { kind: 'samples', passed: result.passed ?? 0, total: result.total ?? cases.length, cases, plain };
}

/** Result of Run with custom input: the student's output next to the reference solution's. */
export function customRunView(result) {
  const first = result.results?.[0];
  if (!first) return { kind: 'custom', verdict: verdictInfo('no_reference'), stdout: '', stderr: '', expected: null };
  return {
    kind: 'custom',
    verdict: first.actual?.ok ? verdictInfo(first.verdict) : { label: runStatusLabel(first.actual?.status), tone: 'fail' },
    stdout: first.actual?.stdout ?? '', stderr: first.actual?.stderr ?? '',
    expected: first.expected ? (first.expected.stdout ?? '') : null,
    durationMs: first.actual?.durationMs ?? 0,
  };
}

/** Result of Submit or a dry run (graded). */
export function gradeView(result) {
  let hiddenNumber = 0;
  const cases = (result.cases ?? []).map((c) => {
    const hidden = Boolean(c.hidden);
    if (hidden) hiddenNumber += 1;
    const revealed = hidden && result.revealed && result.revealed.index === c.index ? result.revealed : null;
    return {
      label: hidden ? `Hidden case ${hiddenNumber}` : `Case ${Number(c.index) + 1}`,
      hidden, passed: Boolean(c.passed), word: verdictInfo(c.verdict).label,
      input: hidden ? null : c.input ?? '',
      expected: hidden ? revealed?.expectedOutput ?? null : c.expectedOutput ?? '',
      stdout: hidden ? revealed?.actualOutput ?? null : c.actualOutput ?? '',
      revealed: Boolean(revealed),
    };
  });
  return {
    kind: 'grade', dryRun: Boolean(result.dryRun), verdict: verdictInfo(result.verdict),
    correct: Boolean(result.correct), score: result.score ?? 0, maxScore: result.maxScore ?? 0,
    passed: result.passed ?? 0, total: result.total ?? 0, runtimeMs: result.runtimeMs ?? 0,
    error: result.error ?? '', cases, revealsLeft: result.revealsLeft ?? null,
  };
}

/** Rows for a query result table: SQL gives columns/rows, Mongo gives documents. */
export function queryResultView(result) {
  if (Array.isArray(result?.columns)) {
    return { kind: 'table', columns: result.columns, rows: result.rows ?? [], count: result.count ?? (result.rows ?? []).length,
      truncated: Boolean(result.truncated), durationMs: result.durationMs ?? 0 };
  }
  return { kind: 'documents', documents: result?.documents ?? result?.preview ?? [], count: result?.count ?? 0,
    truncated: Boolean(result?.truncated), durationMs: result?.durationMs ?? 0 };
}

/** "3 rows · 12 ms" / "1 document". */
export function querySummary(view) {
  const noun = view.kind === 'table' ? 'row' : 'document';
  const count = view.count ?? 0;
  return `${count} ${noun}${count === 1 ? '' : 's'}${view.truncated ? ' (truncated)' : ''}${view.durationMs ? ` · ${view.durationMs} ms` : ''}`;
}
