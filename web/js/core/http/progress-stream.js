/**
 * NDJSON progress streams: `{"type":"progress",...}` lines are reported as
 * they arrive, and the `{"type":"result", status, body}` line is the answer.
 *
 * Pattern: Iterator over a streamed response, reporting to an Observer callback.
 */

/** Read NDJSON lines; report progress; resolve with the final result line. */
export async function readProgressStream(response, onProgress) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let result = null;
  const handleLine = (line) => {
    if (!line.trim()) return;
    let event;
    try { event = JSON.parse(line); } catch { return; }
    if (event.type === 'progress') onProgress?.(event);
    else if (event.type === 'result') result = event;
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    lines.forEach(handleLine);
  }
  handleLine(buffer);
  if (!result) {
    return { status: 502, body: { error: { code: 'STREAM_INTERRUPTED', message: 'The connection closed before the result arrived.' } } };
  }
  return { status: result.status, body: result.body };
}
