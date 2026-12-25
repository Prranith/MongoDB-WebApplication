/**
 * Program runs (pure): which language a file runs as, the command line shown
 * in the console, progress log lines and how each result status reads.
 */

/** File extension -> execution language id. */
export const LANGUAGE_BY_EXTENSION = Object.freeze({
  py: 'python', c: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', java: 'java', js: 'javascript', mjs: 'javascript',
});

export const LANGUAGE_LABELS = Object.freeze({ python: 'Python', c: 'C', cpp: 'C++', java: 'Java', javascript: 'JavaScript' });

/** @returns {string|null} */
export function languageForPath(path) {
  const name = String(path ?? '').split('/').pop();
  const dot = name.lastIndexOf('.');
  return dot > 0 ? LANGUAGE_BY_EXTENSION[name.slice(dot + 1).toLowerCase()] ?? null : null;
}

/** The shell command the console shows ("$ python3 main.py"). */
export function runCommand(language, filename) {
  const fallback = { python: 'main.py', c: 'main.c', cpp: 'main.cpp', java: 'Main.java', javascript: 'main.js' }[language] ?? 'main';
  const file = String(filename ?? '').split('/').pop() || fallback;
  return ({
    python: `python3 ${file}`,
    c: `gcc ${file} -o main && ./main`,
    cpp: `g++ ${file} -o main && ./main`,
    java: `java ${file}`,
    javascript: `node ${file}`,
  })[language] ?? file;
}

const READS_INPUT = /\binput\s*\(|sys\.stdin|\bcin\s*>>|\bscanf\s*\(|\bgetline\s*\(|\bgets\s*\(|\bgetchar\s*\(|\bScanner\b|BufferedReader|System\.in\b|\breadline\s*\(|\bprompt\s*\(/;

/** Whether a program looks like it reads standard input. */
export const readsInput = (source) => READS_INPUT.test(String(source ?? ''));

/** "[ 42%] COMPILE · Compiling — main.cpp" for the Logs tab. */
export function progressLine(event) {
  const percent = Math.max(0, Math.min(100, Math.round(Number(event?.percent) || 0)));
  const stage = String(event?.stage ?? 'run').toUpperCase();
  const label = event?.label ? ` · ${event.label}` : '';
  const detail = event?.detail ? ` — ${event.detail}` : '';
  return `[${String(percent).padStart(3)}%] ${stage}${label}${detail}`;
}

const STATUS = {
  ok: { kind: 'ok', title: 'Finished' },
  runtime_error: { kind: 'error', title: 'Runtime error' },
  timeout: { kind: 'error', title: 'Time limit exceeded' },
  compile_error: { kind: 'error', title: 'Compilation failed' },
  restricted: { kind: 'error', title: 'Blocked by the sandbox', note: 'The program tried something the sandbox does not allow (files, network, processes…).' },
  unsupported: { kind: 'warning', title: 'Not supported here', note: 'This program uses a feature the playground runtime does not support.' },
  unavailable: { kind: 'warning', title: 'Runtime unavailable', note: 'The runtime is busy or starting up. Try again in a moment.' },
  not_run: { kind: 'warning', title: 'Not run', note: 'The run budget was used up before this program could start.' },
};

/**
 * How a result reads in the console.
 * @param {{status: string, exitCode?: number, stderr?: string, durationMs?: number}} result
 * @param {{source?: string, stdin?: string}} [context]
 * @returns {{ok: boolean, kind: 'ok'|'error'|'warning', title: string, note: string, errorsLabel: string,
 *            exitLine: string|null, inputHint: boolean}}
 */
export function describeResult(result, { source = '', stdin = '' } = {}) {
  const status = STATUS[result?.status] ? result.status : 'runtime_error';
  const info = STATUS[status];
  const exitCode = Number.isInteger(result?.exitCode) ? result.exitCode : null;
  const failedExit = status === 'ok' && exitCode !== null && exitCode !== 0;
  const ok = status === 'ok' && !failedExit;
  const ran = ['ok', 'runtime_error', 'timeout'].includes(status);
  const seconds = Number.isFinite(result?.durationMs) ? (result.durationMs / 1000).toFixed(2) : null;
  return {
    ok,
    kind: failedExit ? 'error' : info.kind,
    title: failedExit ? `Exited with code ${exitCode}` : info.title,
    note: info.note ?? '',
    errorsLabel: status === 'compile_error' ? 'Compiler output:' : 'Errors:',
    exitLine: ran && exitCode !== null ? `[Process exited with code ${exitCode}${seconds ? ` in ${seconds} s` : ''}]` : null,
    inputHint: !ok && ran && !String(stdin).trim() && readsInput(source),
  };
}
