/* CodeLeaf AI: one request to /api/ai/chat. Steps are passed on as the server reports them; the promise
   settles with the final answer or rejects with an AssistantError that says what to tell the user. */
class AssistantError extends Error {
  constructor(message, { code = 'ERROR', retryAfter = 0, retry = true } = {}) {
    super(message);
    this.code = code;
    this.retryAfter = retryAfter;     // seconds to wait before asking again
    this.retry = retry;               // whether asking again can help
  }
}

const AssistantClient = (() => {
  const MAX_CODE = 120000;
  const SILENCE_MS = 30000;           // the server sends a heartbeat every 5 s
  const MESSAGES = {
    AI_NOT_CONFIGURED: ['CodeLeaf AI is not set up on this server.', false],
    PAYLOAD_TOO_LARGE: ['This file is over the 120,000 character limit.', false],
    AI_FILE_TOO_LARGE: ['This file is too long to read at once. Select the part you want help with and ask again.', false],
    RATE_LIMITED: ['You are sending messages quickly.', true],
  };
  const LOST = 'The connection was lost before the answer was complete.';

  function errorFrom(data) {
    if (data.tightened) data = { ...data, code: 'BUSY', error: 'CodeLeaf is busy right now, so messages are limited for a moment.' };
    const [message, retry] = MESSAGES[data.code] || [data.error || 'CodeLeaf AI did not answer. Please try again.', true];
    return new AssistantError(message, { code: data.code, retry, retryAfter: Math.ceil(Number(data.retryAfter) || 0) });
  }

  async function* lines(body, alive) {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for (;;) {
        const { value, done } = await reader.read();
        alive();
        buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
        const parts = buffer.split('\n');
        buffer = parts.pop();
        for (const part of parts) if (part.trim()) yield JSON.parse(part);
        if (done) { if (buffer.trim()) yield JSON.parse(buffer); return; }
      }
    } finally { reader.cancel().catch(() => {}); }
  }

  /** `payload`: { message, mode, code, language, filename, selection, history }; `signal` stops the request. */
  async function ask(payload, { signal, onStep }) {
    if (payload.code && payload.code.length > MAX_CODE) throw errorFrom({ code: 'PAYLOAD_TOO_LARGE' });
    if (navigator.onLine === false) throw new AssistantError('You are offline.', { code: 'OFFLINE' });
    const silence = new AbortController();
    let timer = 0;
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => silence.abort(), SILENCE_MS); };
    const stop = () => silence.abort();
    signal.addEventListener('abort', stop, { once: true });
    alive();
    try {
      const response = await fetch('/api/ai/chat', {
        method: 'POST',
        signal: silence.signal,
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/x-ndjson, application/json',
          // Asking the same thing again is a new question, not a repeat of the last request.
          'Idempotency-Key': window.crypto?.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
        },
        body: JSON.stringify(payload),
      });
      let result = null;
      if ((response.headers.get('Content-Type') || '').includes('ndjson') && response.body) {
        for await (const event of lines(response.body, alive)) {
          if (event.type === 'progress') onStep(event);
          else if (event.type === 'result') result = event.data;
        }
      } else result = await response.json();
      if (!result) throw new AssistantError(LOST);
      if (result.status !== 'ok') throw errorFrom(result);
      return result;
    } catch (error) {
      if (signal.aborted) throw new DOMException('Stopped', 'AbortError');
      if (error instanceof AssistantError) throw error;
      if (navigator.onLine === false) throw new AssistantError('You are offline.', { code: 'OFFLINE' });
      throw new AssistantError(error instanceof TypeError ? 'Could not reach CodeLeaf. Check your connection.' : LOST);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    }
  }

  return { ask };
})();
