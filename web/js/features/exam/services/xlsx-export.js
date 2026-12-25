/**
 * Excel export of result rows. SheetJS is loaded from its CDN on first use;
 * if it cannot load, the rows are saved as CSV instead.
 */
import { loadScript } from '../../../core/assets.js';
import { browserUi } from '../../../ui/browser-ui.js';
import { downloadCsv } from './files.js';

const SHEETJS = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js';

/**
 * @param {object[]} rows   flat objects; keys become the header row
 * @param {string} baseName file name without extension
 * @param {string} [sheet]  sheet name
 * @param {{ui?: import('../../../contracts/ui.js').UiPort}} [deps]  the toast port; the browser one by default
 */
export async function exportXlsx(rows, baseName, sheet = 'Results', { ui = browserUi } = {}) {
  try {
    await loadScript(SHEETJS);
    const XLSX = globalThis.XLSX;
    if (!XLSX) throw new Error('SheetJS did not load');
    const book = XLSX.utils.book_new();
    const sheetData = XLSX.utils.json_to_sheet(rows);
    const columns = rows.length ? Object.keys(rows[0]) : [];
    sheetData['!cols'] = columns.map((key) => ({ wch: Math.min(40, Math.max(key.length, ...rows.map((r) => String(r[key] ?? '').length)) + 2) }));
    XLSX.utils.book_append_sheet(book, sheetData, sheet.slice(0, 31));
    XLSX.writeFile(book, `${baseName}.xlsx`);
  } catch {
    ui.toast('Excel export is unavailable right now, so a CSV file was saved instead.', { kind: 'warning' });
    downloadCsv(rows, `${baseName}.csv`);
  }
}
