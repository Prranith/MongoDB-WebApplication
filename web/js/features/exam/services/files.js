/** Exam file helpers: JSON/CSV downloads, file names, reading files. */
import { downloadBlob } from '../../../ui/files.js';

/** Save a value as pretty JSON. */
export function downloadJson(data, fileName) {
  downloadBlob(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), fileName);
}

/** Save rows as CSV (Excel-friendly, with a BOM). */
export function downloadCsv(rows, fileName) {
  const columns = rows.length ? Object.keys(rows[0]) : [];
  const cell = (value) => {
    const text = String(value ?? '');
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  const lines = [columns.map(cell).join(','), ...rows.map((row) => columns.map((c) => cell(row[c])).join(','))];
  downloadBlob(new Blob([`\ufeff${lines.join('\r\n')}`], { type: 'text/csv' }), fileName);
}

/** Read a file (or Blob) as text. */
export const readText = (file) => file.text();

/** Read a Blob as a data: URI. */
export function blobToDataUri(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the file'));
    reader.readAsDataURL(blob);
  });
}

/** A file-name-safe slug of a title. */
export const fileSlug = (text, fallback = 'exam') =>
  String(text ?? '').trim().replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || fallback;
