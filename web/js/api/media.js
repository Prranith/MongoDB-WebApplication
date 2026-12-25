/**
 * Client for scoped media (/api/v1/media).
 * Images up to 2 MB go in one request; larger ones (≤ 30 MB) are chunked.
 */
const DIRECT_LIMIT = 2 * 1024 * 1024;

export class MediaApi {
  #http;

  constructor(http) {
    this.#http = http;
  }

  /**
   * Upload an image file into a scope, choosing direct or chunked upload.
   * @param {File|Blob} file
   * @param {{scopeKind: string, scopeId: string, onProgress?: (fraction: number) => void, signal?: AbortSignal}} options
   * @returns {Promise<{id, url, mimeType, name, size, scopeKind, scopeId}>}
   */
  async upload(file, { scopeKind, scopeId, onProgress, signal } = {}) {
    if (file.size <= DIRECT_LIMIT) {
      const form = new FormData();
      form.append('scopeKind', scopeKind);
      form.append('scopeId', scopeId);
      form.append('file', file, file.name || 'image');
      const ref = await this.#http.post('/api/v1/media', form, { signal });
      onProgress?.(1);
      return ref;
    }
    const session = await this.#http.post('/api/v1/media/uploads', {
      scopeKind, scopeId, filename: file.name || 'image', contentType: file.type, size: file.size,
    }, { signal });
    try {
      const total = Math.ceil(file.size / session.chunkSize);
      for (let seq = 0; seq < total; seq += 1) {
        const chunk = file.slice(seq * session.chunkSize, (seq + 1) * session.chunkSize);
        await this.#http.put(`/api/v1/media/uploads/${session.uploadId}/chunks/${seq}`, chunk, { signal });
        onProgress?.((seq + 1) / total);
      }
      return await this.#http.post(`/api/v1/media/uploads/${session.uploadId}/complete`, { totalChunks: total }, { signal });
    } catch (error) {
      // Any failure (not only an abort) leaves buffered chunks behind: drop them.
      this.#http.delete(`/api/v1/media/uploads/${session.uploadId}`).catch(() => {});
      throw error;
    }
  }

  /** The image bytes (e.g. to embed them in an exported paper). */
  download(mediaId, { signal } = {}) {
    return this.#http.get(this.url(mediaId), { as: 'blob', signal });
  }

  remove(mediaId) {
    return this.#http.delete(`/api/v1/media/${encodeURIComponent(mediaId)}`);
  }

  url(mediaId) {
    return `/api/v1/media/${encodeURIComponent(mediaId)}`;
  }
}
