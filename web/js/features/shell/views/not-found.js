/** The fallback page for any path no feature has registered. */
import { html, render } from '../../../core/dom.js';

/**
 * @param {HTMLElement} host
 * @param {string} path the unmatched path
 */
export function renderNotFound(host, path) {
  document.title = 'Page not found · CodeLeaf';
  render(host, html`
    <section class="shell-notfound" aria-labelledby="shell-notfound-title">
      <img class="shell-notfound-emblem" src="/assets/branding/codeleaf-emblem.png" alt="" width="64" height="64"/>
      <p class="shell-notfound-code">404</p>
      <h1 id="shell-notfound-title" class="shell-notfound-title">This page does not exist</h1>
      <p class="shell-notfound-text">Nothing lives at <code class="shell-notfound-path">${path}</code>. The link may be old or mistyped.</p>
      <a class="btn btn-primary" href="/">Back to CodeLeaf</a>
    </section>`);
}
