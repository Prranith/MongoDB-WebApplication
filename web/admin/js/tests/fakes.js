/** Minimal DOM doubles for testing delegated listeners (core/dom.js on()) without a browser. */

/** A delegation root that records listeners and dispatches to them. */
export function fakeHost() {
  const listeners = [];
  return {
    listeners,
    addEventListener: (type, fn) => listeners.push({ type, fn }),
    removeEventListener: (type, fn) => {
      const at = listeners.findIndex((l) => l.type === type && l.fn === fn);
      if (at >= 0) listeners.splice(at, 1);
    },
    contains: () => true,
    /** Fire `type` with a target whose closest(selector) is `target` when `matches(selector)`. */
    fire(type, target, matches = () => true) {
      const event = { target: { closest: (selector) => (matches(selector) ? target : null) }, preventDefault() {} };
      return listeners.filter((l) => l.type === type).map((l) => l.fn(event));
    },
  };
}

/** A button with data attributes. */
export function fakeButton(attrs = {}) {
  return { disabled: false, isConnected: true, getAttribute: (name) => attrs[name] ?? null, dataset: {} };
}

/** Wait for pending promise callbacks. */
export const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
