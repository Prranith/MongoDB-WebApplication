/**
 * Preview renderers, one per preview kind (Strategy + registry).
 *
 * FilePreview owns the frame (toolbar, zoom, object URLs) and asks the
 * renderer for the kind to fill it. A new previewable format is a new entry
 * here plus its extension in domain/file-kinds.js; FilePreview is not edited.
 *
 * @typedef {object} PreviewInput
 * @property {Blob} blob
 * @property {string} url              object URL of the blob (owned by FilePreview)
 * @property {string} name             file name, for alt text and titles
 * @property {() => boolean} isCurrent false once the user has moved to another file
 *
 * @typedef {object} PrintJob
 * @property {string} [src]            print this URL in a frame
 * @property {string} [body]           or print this markup
 *
 * @typedef {object} PreviewRenderer
 * @property {boolean} transformable   offer zoom / rotate / reset
 * @property {(content: HTMLElement, input: PreviewInput) => Promise<{urls?: string[]}|void>|{urls?: string[]}|void} render
 *           fill `content`; return extra object URLs the preview must revoke
 * @property {(input: {url: string, content: HTMLElement}) => PrintJob} [print]  present when printable
 */

/** A renderer that shows the object URL in one media element. */
function mediaRenderer(kind, tag, props, { transformable, print } = {}) {
  return Object.freeze({
    transformable: Boolean(transformable),
    render(content, { url, name }) {
      content.appendChild(Object.assign(document.createElement(tag), { className: `ws-preview-${kind}`, src: url, ...props(name) }));
    },
    ...(print ? { print } : {}),
  });
}

/** @type {Readonly<Record<string, PreviewRenderer>>} */
export const PREVIEW_RENDERERS = Object.freeze({
  image: mediaRenderer('image', 'img', (name) => ({ alt: name }), {
    transformable: true,
    print: ({ url }) => ({ body: `<img class="ws-print-image" src="${url}" alt="">` }),
  }),
  video: mediaRenderer('video', 'video', () => ({ controls: true, preload: 'metadata' }), { transformable: true }),
  audio: mediaRenderer('audio', 'audio', () => ({ controls: true, preload: 'metadata' })),
  pdf: mediaRenderer('pdf', 'iframe', (name) => ({ title: name }), {
    transformable: true,
    print: ({ url }) => ({ src: url }),
  }),
  pptx: Object.freeze({
    transformable: true,
    async render(content, { blob, isCurrent }) {
      const { renderPptx } = await import('../services/pptx-preview.js'); // JSZip loads only for decks
      return renderPptx(blob, content, { isCurrent });
    },
    print: ({ content }) => ({ body: content.innerHTML }),
  }),
});

/** The renderer for a preview kind, or null when the browser cannot show it. */
export const rendererFor = (kind) => (kind && Object.hasOwn(PREVIEW_RENDERERS, kind) ? PREVIEW_RENDERERS[kind] : null);
