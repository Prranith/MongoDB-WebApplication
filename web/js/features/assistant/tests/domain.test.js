import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffStats, lineDiff, withContext } from '../domain/diff.js';
import { DEFAULT_INSTRUCTION, buildRequest, hasCorrection, splitNotes } from '../domain/review.js';
import { createMarkdownRenderer, plainToHtml, safeUrl } from '../domain/markdown.js';

test('line diff finds inserted lines without shifting the rest', () => {
  const rows = lineDiff('a\nb\nc\nd', 'a\nx\nb\nc\nd');
  assert.deepEqual(rows.map((r) => r.type), ['same', 'add', 'same', 'same', 'same']);
  assert.deepEqual(diffStats(rows), { added: 1, removed: 0 });
  const changed = lineDiff('a\nb\nc', 'a\nB\nc');
  assert.deepEqual(changed.map((r) => `${r.type}:${r.text}`), ['same:a', 'del:b', 'add:B', 'same:c']);
  assert.equal(lineDiff('x\n'.repeat(2000), 'y'), null);
});

test('context collapses long unchanged runs', () => {
  const before = Array.from({ length: 20 }, (_, i) => `l${i}`).join('\n');
  const after = before.replace('l10', 'L10');
  const shown = withContext(lineDiff(before, after), 2);
  assert.deepEqual(shown.map((r) => r.type), ['skip', 'same', 'same', 'del', 'add', 'same', 'same', 'skip']);
  assert.equal(shown[0].count, 8);
});

test('requests carry a default instruction and the file name', () => {
  const request = buildRequest({ path: 'src/a.py', name: 'a.py', content: 'print(1)', language: 'python' }, { instruction: '  ' });
  assert.equal(request.instruction, DEFAULT_INSTRUCTION);
  assert.equal(request.filename, 'a.py');
  assert.equal(request.autoFix, false);
});

test('line notes become markers or general notes', () => {
  const { markers, general } = splitNotes([{ line: 3, note: 'x' }, { line: null, note: 'general' }, { line: 99, note: 'out of range' }, 'legacy string', { line: 1, note: ' ' }], 10);
  assert.deepEqual(markers, [{ line: 3, message: 'x', kind: 'info' }]);
  assert.deepEqual(general, ['general', 'out of range', 'legacy string']);
  assert.equal(hasCorrection('a', 'a'), false);
  assert.equal(hasCorrection('a', ''), false);
  assert.equal(hasCorrection('a', 'b'), true);
});

test('markdown fallback escapes and links are restricted', () => {
  assert.equal(plainToHtml('<b>x</b>\ny\n\nz'), '<p>&lt;b&gt;x&lt;/b&gt;<br>y</p><p>z</p>');
  assert.equal(safeUrl('javascript:alert(1)'), null);
  assert.equal(safeUrl(' https://example.com '), 'https://example.com');
  assert.equal(createMarkdownRenderer(null), plainToHtml);
});

test('markdown renderer escapes raw HTML and unsafe links (fake marked)', () => {
  // A tiny stand-in for marked that calls the renderer hooks the way marked 12 does.
  class Marked {
    constructor({ renderer }) { this.renderer = renderer; }
    parse(text) {
      return text
        .replace(/<[^>]+>/g, (tag) => this.renderer.html(tag))
        .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, label, href) => this.renderer.link(href, null, label));
    }
  }
  const render = createMarkdownRenderer({ Marked });
  const out = render('<img src=x onerror=alert(1)> [ok](https://a.b) [bad](javascript:alert(1))');
  assert.ok(!out.includes('<img'));
  assert.match(out, /<a href="https:\/\/a.b" target="_blank" rel="noopener noreferrer">ok<\/a>/);
  assert.ok(!out.includes('javascript:'));
});
