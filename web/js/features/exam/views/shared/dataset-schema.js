/** A dataset's inferred fields and sample rows (mentor datasets dialog and student query questions). */
import { html } from '../../../../core/dom.js';

/** @param {{collection: string, docCount: number, fields: Record<string, string>, sample: object[]}} schema */
export function schemaMarkup(schema) {
  const fields = Object.entries(schema.fields ?? {});
  return html`
    <p class="muted">${schema.docCount ?? 0} rows · query it as <span class="mono">${schema.collection}</span></p>
    <table class="table exam-schema"><thead><tr><th>Field</th><th>Type</th></tr></thead>
      <tbody>${fields.map(([name, type]) => html`<tr><td class="mono">${name}</td><td class="muted">${type}</td></tr>`)}</tbody></table>
    <h3 class="exam-subtitle">Sample</h3>
    <pre class="exam-code exam-docs">${(schema.sample ?? []).map((doc) => JSON.stringify(doc, null, 2)).join('\n')}</pre>`;
}
