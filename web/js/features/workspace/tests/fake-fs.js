/**
 * In-memory fakes of the File System Access API (directory and file
 * handles, writables, permissions) for the FileSource tests.
 */

export class FakeFileHandle {
  kind = 'file';

  constructor(name, data = '', { onWrite } = {}) {
    this.name = name;
    this.data = data instanceof Blob ? data : new Blob([data]);
    this.onWrite = onWrite;
  }

  async getFile() { return new File([this.data], this.name); }

  async createWritable() {
    const chunks = [];
    return {
      write: async (chunk) => { chunks.push(chunk); },
      close: async () => { this.data = new Blob(chunks); this.onWrite?.(this.name); },
    };
  }

  async text() { return this.data.text(); }
}

export class FakeDirectoryHandle {
  kind = 'directory';
  children = new Map();

  /** @param {string} name @param {{permission?: string, supportsMove?: boolean, log?: string[]}} [options] */
  constructor(name, { permission = 'granted', supportsMove = false, log = [] } = {}) {
    this.name = name;
    this.permission = permission;
    this.supportsMove = supportsMove;
    this.log = log;
  }

  /** Build a tree from {"a.txt": "text", "src": {"b.py": "..."}}. */
  static from(name, spec, options) {
    const dir = new FakeDirectoryHandle(name, options);
    dir.#fill(spec);
    return dir;
  }

  async *entries() { yield* [...this.children.entries()]; }

  async getDirectoryHandle(name, { create = false } = {}) {
    const existing = this.children.get(name);
    if (existing?.kind === 'directory') return existing;
    if (existing || !create) throw domError('NotFoundError', `No folder ${name}`);
    const dir = this.#child(name);
    this.log.push(`mkdir ${name}`);
    return dir;
  }

  async getFileHandle(name, { create = false } = {}) {
    const existing = this.children.get(name);
    if (existing?.kind === 'file') return existing;
    if (existing || !create) throw domError('NotFoundError', `No file ${name}`);
    const file = new FakeFileHandle(name, '', { onWrite: (n) => this.log.push(`write ${n}`) });
    this.#attachMove(file);
    this.children.set(name, file);
    return file;
  }

  async removeEntry(name, { recursive = false } = {}) {
    const entry = this.children.get(name);
    if (!entry) throw domError('NotFoundError', `No entry ${name}`);
    if (entry.kind === 'directory' && entry.children.size && !recursive) throw domError('InvalidModificationError', 'not empty');
    this.children.delete(name);
    this.log.push(`rm ${name}`);
  }

  async queryPermission() { return this.permission; }
  async requestPermission() { return this.permission === 'prompt' ? (this.grantOnRequest ? 'granted' : 'denied') : this.permission; }

  /** Read a path ("src/b.py") back as text, or null. */
  async read(path) {
    const parts = path.split('/');
    let current = this;
    for (const part of parts.slice(0, -1)) {
      current = current.children.get(part);
      if (current?.kind !== 'directory') return null;
    }
    const file = current.children.get(parts.at(-1));
    return file?.kind === 'file' ? file.text() : null;
  }

  has(path) {
    let current = this;
    for (const part of path.split('/')) {
      current = current?.children?.get(part);
      if (!current) return false;
    }
    return true;
  }

  #child(name) {
    const dir = new FakeDirectoryHandle(name, { supportsMove: this.supportsMove, log: this.log });
    this.#attachMove(dir);
    this.children.set(name, dir);
    return dir;
  }

  #attachMove(handle) {
    if (!this.supportsMove) return;
    handle.move = async (newName) => {
      this.children.delete(handle.name);
      handle.name = newName;
      this.children.set(newName, handle);
      this.log.push(`move ${newName}`);
    };
  }

  #fill(spec) {
    for (const [name, value] of Object.entries(spec)) {
      if (value && typeof value === 'object' && !(value instanceof Blob) && !(value instanceof Uint8Array)) {
        this.#child(name).#fill(value);
      } else {
        const file = new FakeFileHandle(name, value, { onWrite: (n) => this.log.push(`write ${n}`) });
        this.#attachMove(file);
        this.children.set(name, file);
      }
    }
  }
}

/** Map-backed stand-in for IdbStore (array keys compared as JSON). */
export class FakeKeyValue {
  map = new Map();
  available = true;
  async get(key) { return this.map.get(JSON.stringify(key)) ?? null; }
  async put(key, value) { this.map.set(JSON.stringify(key), value); }
  async delete(key) { this.map.delete(JSON.stringify(key)); }
  async move(from, to) { const v = await this.get(from); if (v === null) return; await this.put(to, v); await this.delete(from); }
}

/** Map-backed stand-in for LocalStore. */
export class FakeLocalStore {
  map = new Map();
  fail = false;
  get(key, fallback = null) { return this.map.has(key) ? structuredClone(this.map.get(key)) : fallback; }
  set(key, value) { if (this.fail) return false; this.map.set(key, structuredClone(value)); return true; }
  remove(key) { this.map.delete(key); }
}

function domError(name, message) {
  return Object.assign(new Error(message), { name });
}
