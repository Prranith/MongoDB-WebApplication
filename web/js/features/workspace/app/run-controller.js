/**
 * Runs the active file with its runner: Run/Stop toggling, cancellation,
 * console preparation, history and the status bar. One run at a time.
 */
import { browserUi } from '../../../ui/browser-ui.js';

export class RunController {
  #controller;
  #registry;
  #view;
  #workbench;
  #ui;
  #run = null;

  /**
   * @param {object} deps
   * @param {import('./controller.js').WorkspaceController} deps.controller
   * @param {import('../domain/runner-registry.js').RunnerRegistry} deps.registry
   * @param {() => {console: object, editor: object, status: object}|null} deps.view  mounted page parts
   * @param {object} deps.workbench
   * @param {import('../../../contracts/ui.js').UiPort} [deps.ui]  toasts (ctx.ui); the browser one by default
   */
  constructor({ controller, registry, view, workbench, ui = browserUi }) {
    this.#ui = ui;
    this.#controller = controller;
    this.#registry = registry;
    this.#view = view;
    this.#workbench = workbench;
  }

  get running() { return this.#run !== null; }

  /** Run, or stop the run in progress (the Run button doubles as Stop). */
  toggle() {
    return this.running ? this.stop() : this.run();
  }

  stop() {
    if (!this.#run) return;
    this.#run.controller.abort();
    this.#finish(this.#run);
    const parts = this.#view();
    parts?.console.status('Execution stopped', 'warning');
    parts?.status.setRunState('Stopped');
  }

  async run() {
    const parts = this.#view();
    const file = this.#controller.activeFile();
    const runner = file && !file.readOnly ? this.#registry.runnerFor(file.path) : null;
    if (!parts || !runner || this.running) return;
    this.#controller.flush();

    const run = { controller: new AbortController(), runner, file };
    this.#run = run;
    this.#controller.ui.set({ running: true });
    parts.editor.markLines('run', []);
    const runConsole = parts.console.begin({ stdin: runner.stdin ? this.#controller.stdinFor(file.path) : '' });
    parts.status.setRunState(`Running ${runner.label}…`);
    const started = performance.now();

    try {
      const summary = await runner.run(file, {
        console: runConsole,
        signal: run.controller.signal,
        onProgress: (event) => { if (this.#run === run && event?.label) parts.status.setRunState(event.label); },
        settings: { maxResults: this.#controller.ui.get('settings').maxResults },
        view: this.#controller.viewFor(file.path),
        selection: parts.editor.selection(),
        selectionLine: parts.editor.selectionLine(),
        markLines: (markers) => parts.editor.markLines('run', markers),
        workbench: this.#workbench,
      }) ?? { ok: true };
      if (run.controller.signal.aborted) return;
      const durationMs = summary.durationMs ?? Math.round(performance.now() - started);
      parts.status.setRunState(summary.ok ? `${runner.label} · done` : `${runner.label} · failed`, durationMs);
      this.#controller.recordRun({ path: file.path, runner: runner.id, label: runner.label, source: summary.source ?? file.content,
        ok: summary.ok, status: summary.status ?? (summary.ok ? 'ok' : 'error'), durationMs, count: summary.count ?? null });
    } catch (error) {
      if (run.controller.signal.aborted || error?.name === 'AbortError') return;
      console.error('[workspace] runner failed', error);
      runConsole.setStatus(error?.message || 'The run failed', 'error');
      parts.status.setRunState(`${runner.label} · failed`);
      this.#ui.toastError(error, 'The run failed');
    } finally {
      this.#finish(run);
    }
  }

  #finish(run) {
    if (this.#run !== run) return;
    this.#run = null;
    this.#controller.ui.set({ running: false });
  }
}
