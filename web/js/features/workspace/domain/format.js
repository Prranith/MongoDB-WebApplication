/**
 * Generic "Format Document" (pure): trailing whitespace, tabs to spaces in
 * indentation, at most one blank line in a row, exactly one final newline.
 * Runners may provide a smarter format() for their file types.
 */
export function formatSource(source, { tabWidth = 4 } = {}) {
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n')
    .map((line) => line.replace(/[ \t]+$/, '').replace(/^\t+/, (tabs) => ' '.repeat(tabs.length * tabWidth)));
  const out = [];
  for (const line of lines) {
    if (!line && !out.at(-1) && out.length) continue;
    out.push(line);
  }
  while (out.length && !out[0]) out.shift();
  while (out.length && !out.at(-1)) out.pop();
  return out.length ? `${out.join('\n')}\n` : '';
}
