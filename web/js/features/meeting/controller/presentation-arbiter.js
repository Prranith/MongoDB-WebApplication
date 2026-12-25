/**
 * Enforces the "one local presentation at a time" rule (screen or editor).
 *
 * Mediator: each presentation kind registers how to stop itself; claiming a
 * kind stops every other kind. MediaControls and EditorControls depend on the
 * arbiter instead of on each other, which breaks their dependency cycle.
 * Stop callbacks must be safe to call when nothing is being presented.
 */
export class PresentationArbiter {
  /** @type {Map<string, () => void>} */
  #stops = new Map();

  /**
   * @param {'screen'|'editor'} kind
   * @param {() => void} stop  ends that presentation (no-op when inactive)
   */
  register(kind, stop) {
    this.#stops.set(kind, stop);
  }

  /** `kind` is about to start: stop the other presentations. */
  claim(kind) {
    for (const [other, stop] of this.#stops) {
      if (other !== kind) stop();
    }
  }
}
