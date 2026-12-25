/**
 * The line above the file tree saying where files live (browser, local
 * folder, read-only copy) with the actions that fit: reconnect, reload,
 * close, copy. Buttons carry data-action, handled by the explorer.
 */
import { html, raw } from '../../../core/dom.js';
import { ICONS } from './icons.js';

/**
 * @param {{kind: string, label: string, writable: boolean, truncated: boolean}} source
 * @param {{name: string}|null} reconnect   remembered folder waiting for permission
 * @param {string} account                  "guest" or "your account"
 */
export function sourceBanner(source, reconnect, account) {
  const truncated = source.truncated
    ? html`<p class="ws-source-warn">Large folder: only the first files are listed.</p>` : '';
  if (source.kind === 'local') {
    return html`
      <div class="ws-source is-local" title="Changes are written straight to this folder on your disk">
        <span class="ws-source-icon" aria-hidden="true">${raw(ICONS.folderOpen)}</span>
        <span class="ws-source-label">Folder · <strong>${source.label}</strong></span>
        <button type="button" class="ws-icon-button" data-action="reload-folder" title="Reload from disk" aria-label="Reload from disk">${raw(ICONS.refresh)}</button>
        <button type="button" class="ws-icon-button" data-action="close-folder" title="Close folder (back to the browser workspace)" aria-label="Close folder">${raw(ICONS.close)}</button>
      </div>${truncated}`;
  }
  if (source.kind === 'snapshot') {
    return html`
      <div class="ws-source is-snapshot" title="This browser cannot write to folders, so this is a read-only copy">
        <span class="ws-source-icon" aria-hidden="true">${raw(ICONS.folderOpen)}</span>
        <span class="ws-source-label">Read-only · <strong>${source.label}</strong></span>
        <button type="button" class="ws-icon-button" data-action="close-folder" title="Close (back to the browser workspace)" aria-label="Close folder">${raw(ICONS.close)}</button>
      </div>
      <div class="ws-source-actions">
        <button type="button" class="btn btn-secondary btn-sm" data-action="copy-snapshot">Copy into browser workspace to edit</button>
      </div>${truncated}`;
  }
  return html`
    <p class="ws-explorer-note" title="Files are saved in this browser, separately for each account">Browser workspace · ${account}</p>
    ${reconnect ? html`
      <div class="ws-source-reconnect" role="status">
        <span>Your folder <strong>${reconnect.name}</strong> needs permission again.</span>
        <div>
          <button type="button" class="btn btn-primary btn-sm" data-action="reconnect">Reconnect</button>
          <button type="button" class="btn btn-ghost btn-sm" data-action="forget-folder">Forget</button>
        </div>
      </div>` : ''}`;
}
