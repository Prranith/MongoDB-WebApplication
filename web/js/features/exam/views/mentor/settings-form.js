/**
 * The exam rules form (time limit, fullscreen, copy & paste, hidden-case
 * reveals), used when creating an exam and in the Settings dialog. Once the
 * exam is live only the limits and reveals stay editable.
 */
import { html, on } from '../../../../core/dom.js';
import { DEFAULT_SETTINGS, LIVE_EDITABLE } from '../../model/settings.js';

const locked = (name, live) => (live && !LIVE_EDITABLE.includes(name) ? 'disabled' : '');
const checked = (value) => (value ? 'checked' : '');

/**
 * The fields.
 * @param {object} settings
 * @param {{live?: boolean}} [options]
 */
export function settingsFields(settings, { live = false } = {}) {
  const s = { ...DEFAULT_SETTINGS, ...settings };
  return html`
    <fieldset class="exam-settings" data-exam-settings>
      <legend class="exam-legend">Rules</legend>
      ${live ? html`<p class="field-hint">The exam is live: only the limits and hidden-case reveals can change.</p>` : ''}
      <div class="exam-setting">
        <label class="checkbox"><input type="checkbox" name="timed" ${checked(s.timed)} ${locked('timed', live)}> Time limit</label>
        <label class="exam-inline-field" data-exam-show="timed">
          <input class="input exam-num" type="number" name="durationMinutes" min="1" max="300" step="1" value="${s.durationMinutes}" ${locked('durationMinutes', live)}> minutes
        </label>
      </div>
      <div class="exam-setting">
        <label class="checkbox"><input type="checkbox" name="fullscreenRequired" ${checked(s.fullscreenRequired)} ${locked('fullscreenRequired', live)}> Require fullscreen</label>
        <label class="exam-inline-field" data-exam-show="fullscreenRequired">
          at most <input class="input exam-num" type="number" name="maxFullscreenExits" min="1" max="20" step="1" value="${s.maxFullscreenExits}"> exits or tab switches
        </label>
      </div>
      <div class="exam-setting">
        <label class="checkbox"><input type="checkbox" name="blockCopyPaste" ${checked(s.blockCopyPaste)} ${locked('blockCopyPaste', live)}> Block copy &amp; paste from outside the editor</label>
        <label class="exam-inline-field" data-exam-show="blockCopyPaste">
          at most <input class="input exam-num" type="number" name="maxCopyPasteAttempts" min="1" max="50" step="1" value="${s.maxCopyPasteAttempts}"> attempts
        </label>
      </div>
      <div class="exam-setting">
        <label class="checkbox"><input type="checkbox" name="revealHiddenFailures" ${checked(s.revealHiddenFailures)}> Reveal one failing hidden case after a submit (up to 3 per question)</label>
      </div>
      <p class="field-hint">Students are removed when they reach a limit; their answers so far are kept.</p>
    </fieldset>`;
}

/** Show the number inputs only when their switch is on. */
export function syncSettingsVisibility(root) {
  for (const field of root.querySelectorAll('[data-exam-show]')) {
    const toggle = root.querySelector(`input[name="${field.dataset.examShow}"]`);
    field.hidden = !toggle?.checked;
  }
}

/**
 * Keep the dependent fields in step with their switches.
 * @returns {() => void} cleanup
 */
export function bindSettingsFields(root) {
  syncSettingsVisibility(root);
  return on(root, 'change', '[data-exam-settings] input[type="checkbox"]', () => syncSettingsVisibility(root));
}
