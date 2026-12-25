/**
 * Question images (Gateway over the media service client). Views and
 * services upload into the exam's scope and download for paper exports
 * through this object, never through the transport client. `available` is
 * false while the media service is switched off, so callers hide images.
 */
export class MediaGateway {
  #api;
  #enabled;

  /**
   * @param {{upload: Function, download: Function}|null} api  ctx.api.media
   * @param {{enabled?: () => boolean}} [options]
   */
  constructor(api, { enabled = () => true } = {}) {
    this.#api = api ?? null;
    this.#enabled = enabled;
  }

  get available() {
    return Boolean(this.#api) && this.#enabled();
  }

  /**
   * Upload an image into the exam's media scope.
   * @param {File|Blob} file
   * @param {string} roomId
   * @param {{onProgress?: (fraction: number) => void}} [options]
   * @returns {Promise<{id: string, url: string, name: string, mimeType: string}>}
   */
  upload(file, roomId, { onProgress } = {}) {
    const options = { scopeKind: 'exam', scopeId: roomId };
    if (onProgress) options.onProgress = onProgress;
    return this.#api.upload(file, options);
  }

  /** The image bytes (to embed them in an exported paper). */
  download(mediaId) {
    return this.#api.download(mediaId);
  }
}
