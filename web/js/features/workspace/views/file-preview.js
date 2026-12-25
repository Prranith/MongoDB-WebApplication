/**
 * Preview of a binary file in the editor area: images, video, audio and PDF
 * through object URLs, PPTX slides through a small renderer, a download card
 * for everything else. A toolbar zooms, rotates, resets, downloads, prints.
 */
import { html, on, raw, render } from '../../../core/dom.js';
import { downloadBlob } from '../../../ui/files.js';
import { toastError } from '../../../ui/toast.js';
import { formatBytes, kindLabel } from '../domain/file-kinds.js';
import { ICONS } from './icons.js';
import { rendererFor } from './preview-renderers.js';

const ZOOM = { min: 0.25, max: 4, step: 0.1 };
const PRINT_CSS = `body{margin:0;font-family:'Segoe UI',sans-serif}img.ws-print-image{max-width:100%;}
.ws-pptx-slide{position:relative;width:960px;overflow:hidden;background:#fff;color:#1f2937;page-break-after:always;margin:0 auto 12px}
.ws-pptx-slide-number{position:absolute;top:12px;right:16px;color:#6b7280;font-size:11px}
.ws-pptx-text{position:absolute;font-size:18px;line-height:1.25;white-space:pre-wrap;overflow:hidden}
.ws-pptx-image{position:absolute;object-fit:contain}.ws-pptx-empty{position:absolute;inset:0;display:grid;place-items:center;color:#6b7280}`;

export class FilePreview {
  #host;
  #load;
  #file = null;
  #blob = null;
  #url = null;
  #extraUrls = [];
  #token = 0;
  #transform = { scale: 1, rotation: 0 };
  #off;

  /**
   * @param {HTMLElement} host
   * @param {{load: (path: string) => Promise<Blob|null>}} deps
   */
  constructor(host, { load }) {
    this.#host = host;
    this.#load = load;
    this.#off = on(host, 'click', '[data-preview]', (_, button) => this.#action(button.dataset.preview));
  }

  get path() { return this.#file?.path ?? null; }

  /** Show a binary file (`file` from WorkspaceController.file). Re-showing the same file keeps the view. */
  show(file) {
    if (this.#file && this.#file.path === file.path && this.#file.size === file.size && !this.#host.hidden) return;
    this.clear();
    this.#file = file;
    this.#host.hidden = false;
    const kind = file.previewKind;
    const renderer = rendererFor(kind);
    render(this.#host, html`
      <div class="ws-preview" data-kind="${kind}">
        <div class="ws-preview-toolbar" role="toolbar" aria-label="Preview controls">
          <span class="ws-preview-title" title="${file.path}">${kindLabel(file.path)} · ${formatBytes(file.size)}</span>
          <div class="ws-preview-controls">
            ${renderer?.transformable ? html`
              <button type="button" data-preview="zoom-out" title="Zoom out" aria-label="Zoom out">${raw(ICONS.minus)}</button>
              <span class="ws-preview-zoom" aria-live="polite">100%</span>
              <button type="button" data-preview="zoom-in" title="Zoom in" aria-label="Zoom in">${raw(ICONS.plus)}</button>
              <button type="button" data-preview="rotate" title="Rotate clockwise" aria-label="Rotate clockwise">${raw(ICONS.rotate)}</button>
              <button type="button" data-preview="reset" title="Reset view" aria-label="Reset view">${raw(ICONS.reset)}</button>` : ''}
            <button type="button" data-preview="download" title="Download file" aria-label="Download file">${raw(ICONS.download)}</button>
            ${renderer?.print ? html`<button type="button" data-preview="print" title="Print" aria-label="Print">${raw(ICONS.print)}</button>` : ''}
          </div>
        </div>
        <div class="ws-preview-stage"><div class="ws-preview-content"><p class="ws-preview-loading">Loading preview…</p></div></div>
      </div>`);
    this.#applyTransform();
    this.#fill(file, ++this.#token);
  }

  /** Hide and release object URLs. */
  clear() {
    this.#token += 1;
    if (this.#url) URL.revokeObjectURL(this.#url);
    this.#extraUrls.forEach((url) => URL.revokeObjectURL(url));
    this.#url = null;
    this.#extraUrls = [];
    this.#blob = null;
    this.#file = null;
    this.#transform = { scale: 1, rotation: 0 };
    this.#host.hidden = true;
    this.#host.replaceChildren();
  }

  destroy() {
    this.clear();
    this.#off();
  }

  async #fill(file, token) {
    const content = this.#host.querySelector('.ws-preview-content');
    const current = () => token === this.#token;
    try {
      const blob = await this.#load(file.path);
      if (!current()) return;
      if (!blob) {
        this.#card(content, 'Contents unavailable', 'The bytes of this file are no longer stored. Import it again.');
        return;
      }
      this.#blob = blob;
      this.#url = URL.createObjectURL(blob);
      content.replaceChildren();
      const renderer = rendererFor(file.previewKind);
      if (!renderer) {
        this.#card(content, 'Preview not available', `${file.name} cannot be shown in the browser. Download it to open it in another app.`, true);
        return;
      }
      const { urls = [] } = (await renderer.render(content, { blob, url: this.#url, name: file.name, isCurrent: current })) ?? {};
      if (current()) this.#extraUrls.push(...urls);
      else urls.forEach((url) => URL.revokeObjectURL(url));
    } catch (error) {
      if (!current()) return;
      console.error('[workspace] preview failed', error);
      this.#card(content, 'Preview failed', error?.message || 'The browser could not read this file.', Boolean(this.#url));
    }
  }

  #card(content, title, detail, download = false) {
    render(content, html`
      <div class="ws-preview-card">
        <strong>${title}</strong><span>${detail}</span>
        ${download ? html`<button type="button" class="btn btn-secondary btn-sm" data-preview="download">Download</button>` : ''}
      </div>`);
  }

  #action(name) {
    const actions = {
      'zoom-in': () => this.#zoom(ZOOM.step),
      'zoom-out': () => this.#zoom(-ZOOM.step),
      rotate: () => { this.#transform.rotation = (this.#transform.rotation + 90) % 360; this.#applyTransform(); },
      reset: () => { this.#transform = { scale: 1, rotation: 0 }; this.#applyTransform(); },
      download: () => { if (this.#blob) downloadBlob(this.#blob, this.#file.name); },
      print: () => this.#print(),
    };
    try { actions[name]?.(); } catch (error) { toastError(error); }
  }

  #zoom(delta) {
    this.#transform.scale = Math.round(Math.min(ZOOM.max, Math.max(ZOOM.min, this.#transform.scale + delta)) * 100) / 100;
    this.#applyTransform();
  }

  #applyTransform() {
    const content = this.#host.querySelector('.ws-preview-content');
    if (!content) return;
    // zoom changes layout size, so the stage scrollbars follow the preview
    content.style.zoom = String(this.#transform.scale);
    content.style.transform = this.#transform.rotation ? `rotate(${this.#transform.rotation}deg)` : '';
    const label = this.#host.querySelector('.ws-preview-zoom');
    if (label) label.textContent = `${Math.round(this.#transform.scale * 100)}%`;
  }

  /** Print through a hidden frame (blob URLs are same-origin, so the frame can print). */
  #print() {
    if (!this.#url) return;
    const job = rendererFor(this.#file.previewKind)?.print?.({ url: this.#url, content: this.#host.querySelector('.ws-preview-content') });
    if (!job) return;
    const frame = document.createElement('iframe');
    frame.className = 'ws-print-frame';
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.addEventListener('load', () => {
      setTimeout(() => {
        try { frame.contentWindow.focus(); frame.contentWindow.print(); } catch (error) { toastError(error, 'Printing is not available'); }
      }, 150);
    }, { once: true });
    if (job.src) frame.src = job.src;
    else frame.srcdoc = `<!doctype html><html><head><style>${PRINT_CSS}</style></head><body>${job.body ?? ''}</body></html>`;
    document.body.appendChild(frame);
    setTimeout(() => frame.remove(), 60_000);
  }
}

