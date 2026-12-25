/**
 * Publish/subscribe between features (Observer pattern).
 *
 * Features never call each other directly; they announce facts
 * ("auth:changed", "exam:joined") and react to others' facts. This keeps
 * features pluggable: removing one never breaks another at import time.
 */
export class EventBus {
  #handlers = new Map();

  /** Subscribe; returns an unsubscribe function. */
  on(type, handler) {
    if (!this.#handlers.has(type)) this.#handlers.set(type, new Set());
    this.#handlers.get(type).add(handler);
    return () => this.off(type, handler);
  }

  once(type, handler) {
    const off = this.on(type, (payload) => {
      off();
      handler(payload);
    });
    return off;
  }

  off(type, handler) {
    this.#handlers.get(type)?.delete(handler);
  }

  emit(type, payload) {
    for (const handler of [...(this.#handlers.get(type) ?? [])]) {
      try {
        handler(payload);
      } catch (error) {
        console.error(`[events] handler for "${type}" failed`, error);
      }
    }
  }
}
