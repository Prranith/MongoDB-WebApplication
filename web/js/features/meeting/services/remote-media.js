/**
 * The remote camera and screen streams of a call, keyed by peer id.
 *
 * Repository + Observer: one place owns the bookkeeping (both maps and the
 * talking-level watch) and reports every mutation once through `onChange`,
 * so callers no longer repeat "delete, unwatch, bump mediaVersion". A caller
 * may pass a `patch` (object or state => object) that the owner merges into
 * the same store update, keeping one notification per change.
 */
export class RemoteMediaRegistry {
  #cameras = new Map();
  #screens = new Map();
  #levels;
  #onChange;

  /**
   * @param {object} deps
   * @param {() => ({watch: Function, unwatch: Function}|null)} deps.levels  the call's AudioLevels, once it exists
   * @param {(patch?: object|Function) => void} deps.onChange  called once per mutation
   */
  constructor({ levels, onChange }) {
    this.#levels = levels;
    this.#onChange = onChange;
  }

  /** A peer's camera/mic stream arrived (or ended, with null). */
  setCamera(peerId, stream, patch) {
    if (stream) {
      this.#cameras.set(peerId, stream);
      this.#levels()?.watch(peerId, stream);
    } else {
      this.#cameras.delete(peerId);
      this.#levels()?.unwatch(peerId);
    }
    this.#onChange(patch);
  }

  /** A peer's screen stream arrived (or ended, with null). */
  setScreen(peerId, stream, patch) {
    if (stream) this.#screens.set(peerId, stream);
    else this.#screens.delete(peerId);
    this.#onChange(patch);
  }

  /** @returns {MediaStream|null} */
  cameraOf(peerId) {
    return this.#cameras.get(peerId) ?? null;
  }

  /** @returns {MediaStream|null} */
  screenOf(peerId) {
    return this.#screens.get(peerId) ?? null;
  }

  hasScreen(peerId) {
    return this.#screens.has(peerId);
  }

  /** @returns {ReadonlyMap<string, MediaStream>} every remote camera stream (for audio playback) */
  cameras() {
    return this.#cameras;
  }

  /** Forget both streams of a peer (link closed, left, removed). */
  drop(peerId, patch) {
    this.#cameras.delete(peerId);
    this.#screens.delete(peerId);
    this.#levels()?.unwatch(peerId);
    this.#onChange(patch);
  }

  /** Forget every stream (the call is being released). */
  clear(patch) {
    const levels = this.#levels();
    if (levels) this.#cameras.forEach((_, peerId) => levels.unwatch(peerId));
    this.#cameras.clear();
    this.#screens.clear();
    this.#onChange(patch);
  }
}
