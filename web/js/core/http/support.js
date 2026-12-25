/**
 * Small helpers shared by the HTTP client's collaborators: abortable sleep,
 * response body parsing, request body encoding and query strings.
 */

export const NDJSON = 'application/x-ndjson';

/** Resolve after `ms`, or reject with an AbortError when `signal` aborts. */
export const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => {
    clearTimeout(timer);
    reject(new DOMException('Aborted', 'AbortError'));
  }, { once: true });
});

/** JSON body, null for 204/empty, or a BAD_RESPONSE envelope for anything unparsable. */
export async function parseBody(response) {
  if (response.status === 204) return null;
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { error: { code: 'BAD_RESPONSE', message: `The server returned an unexpected response (HTTP ${response.status}).` } };
  }
}

/**
 * Objects are sent as JSON; FormData, Blob and ArrayBuffer pass through.
 * @returns {{payload: *, contentType: string|null}}
 */
export function encodeBody(body) {
  if (body === undefined || body instanceof FormData || body instanceof Blob || body instanceof ArrayBuffer) {
    return { payload: body, contentType: null };
  }
  return { payload: JSON.stringify(body), contentType: 'application/json' };
}

/** Append query parameters, skipping undefined, null and empty values. */
export function withQuery(path, query) {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `${path}${path.includes('?') ? '&' : '?'}${text}` : path;
}
