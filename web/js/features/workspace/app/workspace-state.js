/**
 * WorkspaceState: the shared state of one loaded workspace, read by the
 * controller's collaborators (DocumentTabs, FileOperations): the account's
 * WorkspaceStore, the active FileSource and the in-memory FileTree loaded
 * from it. Only WorkspaceController replaces them (on load / source switch).
 */
import { FileTree, TreeError } from '../domain/file-tree.js';

export class WorkspaceState {
  /** @type {import('../services/workspace-store.js').WorkspaceStore|null} */
  store = null;
  /** @type {import('../services/sources/file-source.js').FileSource|null} */
  source = null;
  tree = new FileTree();

  /** Whether the active source accepts changes. */
  writable() { return this.source?.writable !== false; }

  /** @throws {TreeError} when the active source is read-only */
  requireWritable() {
    if (!this.writable()) throw new TreeError(`"${this.source.label}" is open read-only. Copy it into the browser workspace to edit it.`);
  }
}
