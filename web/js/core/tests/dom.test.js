import { test } from 'node:test';
import assert from 'node:assert/strict';
import { html, raw, escapeHtml } from '../dom.js';

test('interpolations are escaped', () => {
  assert.equal(String(html`<b>${'<i>x</i>'}</b>`), '<b>&lt;i&gt;x&lt;/i&gt;</b>');
});

test('nested templates and arrays of them stay markup', () => {
  const items = ['a', '<b>'];
  const out = html`<ul>${items.map((item) => html`<li>${item}</li>`)}</ul>`;
  assert.equal(String(out), '<ul><li>a</li><li>&lt;b&gt;</li></ul>');
});

test('raw markup is inserted as-is and still behaves like a string', () => {
  assert.equal(String(html`<p>${raw('<em>ok</em>')}</p>`), '<p><em>ok</em></p>');
  assert.equal(raw(' x ').trim(), 'x');
  assert.equal(escapeHtml(null), '');
  assert.equal(String(html`${0}|${null}|${undefined}`), '0||');
});
