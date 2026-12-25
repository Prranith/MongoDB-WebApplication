/**
 * Lazy asset loading: stylesheets for enabled features and third-party
 * scripts (PeerJS, SheetJS, markdown) only when a screen needs them.
 *
 * Pattern: Lazy Load with a memoising cache (each URL is requested once).
 */

const loaded = new Set();

export function loadStylesheet(href) {
  if (loaded.has(href)) return;
  loaded.add(href);
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  document.head.appendChild(link);
}

const scripts = new Map();

/** Load a third-party script once (e.g. PeerJS only when meetings open). */
export function loadScript(src) {
  if (!scripts.has(src)) {
    scripts.set(src, new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.onload = resolve;
      script.onerror = () => reject(new Error(`Could not load ${src}`));
      document.head.appendChild(script);
    }));
  }
  return scripts.get(src);
}
