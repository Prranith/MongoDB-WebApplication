/**
 * Workspace runner for programs (.py, .c, .cpp, .java, .js): sends the file
 * with the Input tab's text as stdin, shows server progress, then the output.
 * Request failures are classified by the rule list in domain/failures.js.
 */
import { createProgressBar } from '../../ui/progress.js';
import { describeRequestFailure } from './domain/failures.js';
import { LANGUAGE_BY_EXTENSION, LANGUAGE_LABELS, describeResult, languageForPath, progressLine, runCommand } from './domain/programs.js';
import { renderOutput, renderRequestFailure } from './views/output.js';

const STATE_TEXT = { ready: 'ready', warming: 'warming up', offline: 'not available on this server', unknown: '' };

/**
 * @param {{api: import('../../api/executions.js').ExecutionsApi, readiness: import('./services/readiness.js').Readiness}} deps
 * @returns {import('../../contracts/workspace.js').Runner}
 */
export function createCodeRunner({ api, readiness }) {
  return {
    id: 'code',
    label: 'Run program',
    extensions: Object.keys(LANGUAGE_BY_EXTENSION),
    stdin: true,
    attach: () => { readiness.refresh(); },
    describe(file) {
      const language = languageForPath(file.path);
      const state = readiness.state(language);
      const label = LANGUAGE_LABELS[language] ?? 'Program';
      return {
        label: STATE_TEXT[state] ? `${label} · ${STATE_TEXT[state]}` : label,
        detail: `${label}: press Ctrl+Enter to run. Put the program's input in the Input tab.`,
        state: state === 'unknown' ? 'ready' : state,
      };
    },

    async run(file, ctx) {
      const language = languageForPath(file.path);
      const command = runCommand(language, file.name);
      const box = document.createElement('div');
      ctx.console.output.append(box);
      if (!file.content.trim()) {
        ctx.console.setStatus('Nothing to run: the file is empty.', 'warning');
        return { ok: false, status: 'empty' };
      }

      ctx.console.setStatus(`Running ${LANGUAGE_LABELS[language]}…`, 'running');
      ctx.console.log(`$ ${command}`, 'info');
      const bar = createProgressBar(ctx.console.progressHost, { compact: true, label: 'Connecting to the execution service…' });
      try {
        const result = await api.run(
          { language, source: file.content, stdin: ctx.console.stdin ?? '', filename: file.name },
          { onProgress: progressReporter(bar, ctx), signal: ctx.signal },
        );
        const summary = showResult(result, { box, bar, ctx, command, source: file.content });
        if (result.status === 'unavailable') readiness.refresh();
        return summary;
      } catch (error) {
        if (error?.name === 'AbortError' || ctx.signal.aborted) {
          bar.finish('stopped', 'Stopped');
          throw error;
        }
        return showFailure(error, { box, bar, ctx, command });
      }
    },
  };
}

/** Mirror server progress in the bar and the status line; log each new stage once. */
function progressReporter(bar, ctx) {
  let lastLine = '';
  return (event) => {
    bar.update(event);
    ctx.onProgress(event);
    const line = progressLine(event);
    if (line !== lastLine) ctx.console.log(line, event?.stage === 'error' ? 'error' : 'info');
    lastLine = line;
  };
}

function showResult(result, { box, bar, ctx, command, source }) {
  const view = describeResult(result, { source, stdin: ctx.console.stdin });
  bar.finish(view.ok ? 'done' : 'error', view.title);
  renderOutput(box, { command, result, view });
  ctx.console.setStatus(view.title, view.kind);
  ctx.console.setMeta({ durationMs: result.durationMs, label: result.engine ? `engine: ${result.engine}` : undefined });
  ctx.console.show('output');
  return { ok: view.ok, status: result.status === 'ok' && !view.ok ? 'exit_code' : result.status, durationMs: result.durationMs };
}

function showFailure(error, { box, bar, ctx, command }) {
  bar.finish('error', 'Failed');
  const failure = describeRequestFailure(error);
  renderRequestFailure(box, { command, ...failure });
  ctx.console.setStatus(failure.message, failure.kind);
  ctx.console.log(`Error: ${failure.message}`, 'error');
  ctx.console.show('output');
  return { ok: false, status: failure.status };
}
