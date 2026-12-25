/** Static frame of the IDE; each region is then owned by one view class. */
import { html } from '../../../core/dom.js';

export const layoutMarkup = () => html`
  <div class="ws-root">
    <div class="ws-menubar" data-region="menubar"></div>
    <div class="ws-body">
      <nav class="ws-actbar" data-region="actbar" aria-label="Workspace panels"></nav>
      <aside class="ws-sidebar" data-region="sidebar" aria-label="Side panel">
        <header class="ws-sidebar-head">
          <h2 class="ws-sidebar-title" data-region="sidebar-title">Explorer</h2>
          <div class="ws-sidebar-actions" data-region="sidebar-actions"></div>
        </header>
        <div class="ws-sidebar-body" data-region="sidebar-body"></div>
      </aside>
      <div class="ws-resizer ws-resizer-x" data-resize="sidebar" role="separator" aria-orientation="vertical" aria-label="Resize side panel"></div>
      <section class="ws-main">
        <div class="ws-tabbar" data-region="tabs" role="tablist" aria-label="Open editors"></div>
        <div class="ws-editor-row">
          <div class="ws-editor-area" data-region="editor"></div>
          <div class="ws-resizer ws-resizer-x" data-resize="tool" role="separator" aria-orientation="vertical" aria-label="Resize tool panel" hidden></div>
          <aside class="ws-tool" data-region="tool" data-ws-keys="local" hidden></aside>
        </div>
        <div class="ws-resizer ws-resizer-y" data-resize="console" role="separator" aria-orientation="horizontal" aria-label="Resize console"></div>
        <section class="ws-console" data-region="console" aria-label="Console"></section>
      </section>
    </div>
    <footer class="ws-statusbar" data-region="status"></footer>
  </div>`;

/** Find every [data-region] under root as {name: element}. */
export function regionsOf(root) {
  return Object.fromEntries([...root.querySelectorAll('[data-region]')].map((el) => [el.dataset.region, el]));
}
