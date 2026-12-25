/**
 * CSV → documents for exam datasets. Handles quoted fields, escaped quotes
 * ("") and commas or newlines inside quotes (the old splitter broke on them).
 * Numeric-looking values become numbers; "true"/"false" become booleans.
 */

/** Split CSV text into rows of raw string cells. */
export function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const source = String(text ?? '').replace(/^\uFEFF/, '');
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"' && source[i + 1] === '"') { cell += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else cell += ch;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((value) => value.trim() !== ''));
}

/** A cell's typed value. */
export function typedValue(raw) {
  const value = raw.trim();
  if (value === '') return '';
  if (/^(true|false)$/i.test(value)) return value.toLowerCase() === 'true';
  if (/^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(value) && !/^-?0\d/.test(value)) return Number(value);
  return value;
}

/** Documents keyed by the header row. */
export function csvToDocuments(text) {
  const [header, ...rows] = parseCsvRows(text);
  if (!header) return [];
  const keys = header.map((h, i) => h.trim() || `column${i + 1}`);
  return rows.map((cells) => Object.fromEntries(keys.map((key, i) => [key, typedValue(cells[i] ?? '')])));
}

/** Parse an uploaded dataset file (JSON array/object or CSV) into documents. */
export function parseDatasetFile(name, text) {
  if (/\.csv$/i.test(name)) return csvToDocuments(text);
  const parsed = JSON.parse(text);
  return Array.isArray(parsed) ? parsed : [parsed];
}

/** Dataset name from a file name ("users.json" → "users"). */
export const datasetName = (fileName) => String(fileName ?? 'dataset').replace(/\.(json|csv)$/i, '').slice(0, 80) || 'dataset';
