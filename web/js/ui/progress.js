/**
 * Execution progress bar used by every code console (workspace and exam).
 *
 * Pass `bar.update` as `onProgress` to an HttpClient call with
 * `stream: true`; the bar only shows percentages the server reports, easing
 * between them, while an elapsed timer keeps long phases visibly alive.
 *
 * The rules (easing, monotonic target, stage label, elapsed text) are pure
 * exported functions; createProgressBar only wires them to the DOM.
 */
import { escapeHtml } from '../core/dom.js';

/** Elapsed-time text: tenths below 10 s ("9.9s"), whole seconds after ("10s"). */
export const elapsed = (ms) => (ms < 10000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms / 1000)}s`);

/** The next shown percentage while easing toward `target` (snaps when within 0.2). */
export const easeToward = (shown, target) => {
  const gap = target - shown;
  return Math.abs(gap) < 0.2 ? target : shown + gap * 0.25;
};

/** The new target: never moves backwards and stays below 100 until finish(). */
export const clampTarget = (current, percent) => Math.max(current, Math.min(99, Number(percent) || 0));

/** Upper-case stage badge ("compile" -> "COMPILE"); "RUN" when the server names none. */
export const stageLabel = (stage) => {
  const key = String(stage || '').toLowerCase();
  return key ? key.toUpperCase() : 'RUN';
};

const progressMarkup = (compact, label) => `
    <div class="exec-progress is-running${compact ? ' is-compact' : ''}" role="progressbar"
         aria-label="Execution progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
      <span class="exec-progress-stage">CONNECT</span>
      <span class="exec-progress-label">${escapeHtml(label)}</span>
      <span class="exec-progress-track"><span class="exec-progress-fill"></span></span>
      <span class="exec-progress-pct">0%</span>
      <span class="exec-progress-time">0.0s</span>
    </div>`;

function progressParts(host) {
  const root = host.querySelector('.exec-progress');
  const part = (name) => root.querySelector(`.exec-progress-${name}`);
  return { root, stageEl: part('stage'), labelEl: part('label'), fillEl: part('fill'), pctEl: part('pct'), timeEl: part('time') };
}

/** Final state -> the bar's modifier class. */
const FINISH_CLASSES = Object.freeze({ done: 'is-done', stopped: 'is-stopped' });

export function createProgressBar(host, { compact = false, label = 'Connecting…' } = {}) {
  const started = performance.now();
  host.innerHTML = progressMarkup(compact, label);
  const { root, stageEl, labelEl, fillEl, pctEl, timeEl } = progressParts(host);
  let target = 0;
  let shown = 0;
  let frame = null;
  let finished = false;

  const paint = () => {
    frame = null;
    shown = easeToward(shown, target);
    fillEl.style.width = `${shown.toFixed(2)}%`;
    pctEl.textContent = `${Math.floor(shown)}%`;
    root.setAttribute('aria-valuenow', String(Math.floor(shown)));
    if (shown !== target) frame = requestAnimationFrame(paint);
  };
  const schedule = () => { frame ??= requestAnimationFrame(paint); };
  const clock = setInterval(() => {
    if (!root.isConnected) return clearInterval(clock);
    timeEl.textContent = elapsed(performance.now() - started);
  }, 100);
  const setStage = (stage) => { stageEl.textContent = stageLabel(stage); };

  return {
    update(event = {}) {
      if (finished || !root.isConnected) return;
      target = clampTarget(target, event.percent);
      if (event.stage) setStage(event.stage);
      if (event.label) labelEl.textContent = event.label;
      const shownLabel = labelEl.textContent;
      root.title = event.detail ? `${shownLabel}\n${event.detail}` : shownLabel;
      schedule();
    },
    finish(state = 'done', text = '') {
      if (finished) return;
      finished = true;
      clearInterval(clock);
      timeEl.textContent = elapsed(performance.now() - started);
      root.classList.remove('is-running');
      root.classList.add(Object.hasOwn(FINISH_CLASSES, state) ? FINISH_CLASSES[state] : 'is-error');
      setStage(state);
      if (text) labelEl.textContent = text;
      if (state === 'done') target = 100;
      schedule();
    },
  };
}
