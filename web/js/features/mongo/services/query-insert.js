/**
 * Where generated query text goes: into the active .mongodb file at the
 * cursor, or into a new query file when none is open (shared by the
 * explorer's "Query" button and the snippets).
 */

export const MONGO_FILE = /\.(mongodb|mongo)$/i;

/**
 * @param {object} workbench WorkbenchApi
 * @param {string} text
 * @param {string} fileName  used when a new file is created
 */
export function insertQuery(workbench, text, fileName) {
  const active = workbench.activeFile();
  if (active && !active.readOnly && MONGO_FILE.test(active.path)) workbench.insertText(text);
  else workbench.createFile(fileName, `${text}\n`);
}
