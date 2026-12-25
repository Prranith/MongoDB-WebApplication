/**
 * Uploading images into a question (presenter of the common editor fields).
 * Keeps the uploads in flight with their progress, enforces the size limit
 * and hands each finished upload to `onUploaded` (which adds the ref and
 * places its marker). DOM-free: the media gateway and the `ui` port are injected.
 */
export const MAX_IMAGE_BYTES = 30 * 1024 * 1024;

export class QuestionImages {
  #media;
  #roomId;
  #ui;
  #onChange;
  #onUploaded;
  #uploads = new Map();
  #alive = true;
  #seq = 0;

  /**
   * @param {{media: import('../services/media-gateway.js').MediaGateway, roomId: string,
   *          ui: {toast: Function, toastError: Function},
   *          onChange?: () => void, onUploaded: (ref: object) => void}} deps
   *   onChange: the uploads in flight (or their progress) changed
   */
  constructor({ media, roomId, ui, onChange = () => {}, onUploaded }) {
    this.#media = media;
    this.#roomId = roomId;
    this.#ui = ui;
    this.#onChange = onChange;
    this.#onUploaded = onUploaded;
  }

  /** Uploads in flight: [{name, progress}] with progress 0..1. */
  get uploads() {
    return [...this.#uploads.values()];
  }

  /** Upload image files one after another. */
  async upload(files) {
    if (!this.#media.available) return this.#ui.toast('Images are unavailable: the media service is off.', { kind: 'warning' });
    for (const file of files) {
      if (file.size > MAX_IMAGE_BYTES) {
        this.#ui.toast(`${file.name} is larger than 30 MB.`, { kind: 'error' });
        continue;
      }
      if (!await this.#uploadOne(file)) return undefined;
    }
    return undefined;
  }

  /** @returns {Promise<boolean>} false once the editor is gone (stop uploading) */
  async #uploadOne(file) {
    const key = `${file.name}-${(this.#seq += 1)}`;
    this.#uploads.set(key, { name: file.name || 'image', progress: 0 });
    this.#onChange();
    try {
      const ref = await this.#media.upload(file, this.#roomId, {
        onProgress: (fraction) => {
          const entry = this.#uploads.get(key);
          if (!entry) return;
          entry.progress = fraction;
          if (this.#alive) this.#onChange();
        },
      });
      if (!this.#alive) return false;
      this.#onUploaded(ref);
    } catch (error) {
      this.#ui.toastError(error, `Could not upload ${file.name}`);
    } finally {
      this.#uploads.delete(key);
      if (this.#alive) this.#onChange();
    }
    return true;
  }

  /** The editor is gone: stop painting and drop later results. */
  dispose() {
    this.#alive = false;
  }
}
