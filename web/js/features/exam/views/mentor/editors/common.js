/**
 * The part of every question editor: title, marks, the text (Markdown with a
 * live preview) and its images. Pasting or dropping an image into the text
 * uploads it and places [media:<id>] at the cursor. Uploads run in the
 * QuestionImages presenter (presenters/question-images.js) through the media
 * gateway; marker edits are pure functions in model/media-markers.js.
 */
import { html, on } from '../../../../../core/dom.js';
import { pickFiles } from '../../../../../ui/files.js';
import { mediaMap, renderMarkdown } from '../../../model/markdown.js';
import { imageFiles, insertMediaMarker, removeMediaMarker } from '../../../model/media-markers.js';
import { QuestionImages } from '../../../presenters/question-images.js';
import { browserUi } from '../../shared/ui-port.js';

/** Common fields (trusted fragment). */
export function commonFields(q, { readOnly, mediaEnabled }) {
  const disabled = readOnly ? 'disabled' : '';
  return html`
    <div class="exam-q-common">
      <div class="exam-q-row">
        <label class="field exam-grow"><span class="field-label">Title</span>
          <input class="input" data-exam-q="title" maxlength="200" value="${q.title}" placeholder="Short title shown in the question list" ${disabled}></label>
        <label class="field exam-marks"><span class="field-label">Marks</span>
          <input class="input exam-num" type="number" min="0" max="1000" step="1" data-exam-q="marks" value="${q.marks}" ${disabled}></label>
      </div>
      <div class="field">
        <div class="exam-q-text-head">
          <span class="field-label">Question</span>
          <span class="muted exam-small">Markdown: **bold**, \`code\`, lists, \`\`\` blocks</span>
          ${mediaEnabled && !readOnly ? html`<button type="button" class="btn btn-ghost btn-sm" data-exam-q="add-image">Add image</button>` : ''}
        </div>
        <div class="exam-q-text-grid">
          <textarea class="textarea exam-q-text" data-exam-q="text" rows="8" placeholder="Describe the task. Paste or drop images here." ${disabled}>${q.text}</textarea>
          <div class="exam-q-preview exam-md" data-exam-q="preview" aria-live="polite"></div>
        </div>
      </div>
      <div data-exam-q="images"></div>
    </div>`;
}

function imagesMarkup(q, readOnly, uploads) {
  if (!q.media.length && !uploads.length) return '';
  return html`<ul class="exam-q-images-list">
    ${q.media.map((m) => html`<li class="exam-q-image">
      <img src="${m.url || `/api/v1/media/${encodeURIComponent(m.id)}`}" alt="${m.name || 'image'}" loading="lazy">
      <span class="mono exam-small">[media:${m.id}]</span>
      ${!readOnly ? html`<button type="button" class="btn btn-ghost btn-sm" data-exam-q="insert-image" data-media="${m.id}">Insert</button>
        <button type="button" class="btn btn-ghost btn-sm" data-exam-q="remove-image" data-media="${m.id}">Remove</button>` : ''}
    </li>`)}
    ${uploads.map((u) => html`<li class="exam-q-image is-uploading"><span class="spinner" aria-hidden="true"></span><span class="exam-small">${u.name} ${Math.round(u.progress * 100)}%</span></li>`)}
  </ul>`;
}

/** Image files from a paste or drop on the text: upload them instead of inserting. */
const dropImages = (images, list) => (event) => {
  const files = imageFiles(list(event));
  if (!files.length) return;
  event.preventDefault();
  images.upload(files);
};

/** Listeners of the common fields. */
function bindCommonEvents(root, { update, textarea, images, textChanged, insertMarker, removeImage }) {
  return [
    on(root, 'input', '[data-exam-q="title"]', (event, input) => update((q) => { q.title = input.value; })),
    on(root, 'input', '[data-exam-q="marks"]', (event, input) => update((q) => { q.marks = Math.max(0, Number(input.value) || 0); })),
    on(root, 'input', '[data-exam-q="text"]', () => textChanged(textarea.value)),
    on(root, 'paste', '[data-exam-q="text"]', dropImages(images, (event) => event.clipboardData?.files)),
    on(root, 'dragover', '[data-exam-q="text"]', (event) => {
      if ([...(event.dataTransfer?.types ?? [])].includes('Files')) event.preventDefault();
    }),
    on(root, 'drop', '[data-exam-q="text"]', dropImages(images, (event) => event.dataTransfer?.files)),
    on(root, 'click', '[data-exam-q="add-image"]', async () => images.upload(imageFiles(await pickFiles({ accept: 'image/*', multiple: true })))),
    on(root, 'click', '[data-exam-q="insert-image"]', (event, button) => insertMarker(button.dataset.media)),
    on(root, 'click', '[data-exam-q="remove-image"]', (event, button) => removeImage(button.dataset.media)),
  ];
}

/**
 * Wire the common fields.
 * @param {HTMLElement} root   element containing commonFields()
 * @param {{question: () => object, update: (fn: (q: object) => object|void) => void,
 *          app: import('../../../app.js').ExamApp, roomId: string, readOnly: boolean}} options
 * @returns {() => void} cleanup
 */
export function bindCommonFields(root, { question, update, app, roomId, readOnly }) {
  const textarea = root.querySelector('[data-exam-q="text"]');
  const preview = root.querySelector('[data-exam-q="preview"]');
  const imagesHost = root.querySelector('[data-exam-q="images"]');

  const paintPreview = () => {
    const q = question();
    preview.innerHTML = renderMarkdown(q.text, { media: mediaMap(q) }) || '<p class="muted">Preview appears here.</p>';
  };
  const textChanged = (text) => {
    update((q) => { q.text = text; });
    paintPreview();
  };
  const insertMarker = (mediaId) => {
    textarea.value = insertMediaMarker(textarea.value, textarea.selectionStart, textarea.selectionEnd, mediaId);
    textChanged(textarea.value);
  };
  const paintImages = () => { imagesHost.innerHTML = imagesMarkup(question(), readOnly, images.uploads); };
  const images = new QuestionImages({
    media: app.media, roomId, ui: browserUi, onChange: paintImages,
    onUploaded: (ref) => {
      update((q) => { q.media = [...q.media, ref]; });
      insertMarker(ref.id);
    },
  });
  const removeImage = (id) => {
    update((q) => {
      q.media = q.media.filter((m) => m.id !== id);
      q.text = removeMediaMarker(q.text, id);
    });
    textarea.value = question().text;
    paintPreview();
    paintImages();
  };

  const offs = bindCommonEvents(root, { update, textarea, images, textChanged, insertMarker, removeImage });
  paintPreview();
  paintImages();
  return () => {
    images.dispose();
    offs.forEach((off) => off());
  };
}
