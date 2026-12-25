/**
 * What a paper still needs before students can be graded on it, and the
 * automatic preparation steps (freeze query answers, generate expected outputs)
 * the console runs before Start or Confirm schedule.
 */
import { questionKind } from './question-kinds.js';

const label = (q, index) => `Q${index + 1}${q.title ? ` (${q.title.slice(0, 40)})` : ''}`;

/**
 * Steps to run automatically: {kind: 'freeze'|'outputs', questionId, language?}.
 * Outputs are generated only where some test case has no expected output yet.
 */
export function preparationSteps(questions) {
  return questions.flatMap((q) => questionKind(q.type).preparation(q));
}

/** Problems the mentor should know about before starting (each a sentence). */
export function paperProblems(questions) {
  return questions.flatMap((q, index) => {
    const kind = questionKind(q.type);
    return kind.problems(q[kind.part]).map((problem) => `${label(q, index)}: ${problem}`);
  });
}

/** Test cases with expected outputs filled from a test-case-outputs result. */
export function withOutputs(testCases, outputs) {
  return testCases.map((testCase, index) => {
    const output = outputs.find((o) => o.index === index) ?? outputs[index];
    return output?.ok ? { ...testCase, expectedOutput: String(output.stdout ?? '').replace(/\s+$/, '') } : testCase;
  });
}

/** One readable line for a failed output generation. */
export function outputFailure(outputs) {
  const bad = outputs.find((o) => !o.ok);
  if (!bad) return '';
  const detail = String(bad.stderr || bad.status || 'failed').trim().split('\n').slice(0, 3).join(' ');
  return `Case ${Number(bad.index) + 1}: ${detail}`;
}
