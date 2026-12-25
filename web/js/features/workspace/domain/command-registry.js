/**
 * CommandRegistry (Command + Registry): named, self-describing actions. A
 * command is `{id, label, execute(receiver, ...args)}` plus any metadata its
 * callers read (menus, failure text). The registry only stores and looks
 * them up; `bind` turns them into plain functions for one receiver.
 */

/**
 * @template R
 * @typedef {object} RegisteredCommand
 * @property {string} id            unique, e.g. "file.import"
 * @property {string} label         shown in menus and the palette
 * @property {(receiver: R, ...args: any[]) => any} execute
 */

export class CommandRegistry {
  /** @type {Map<string, RegisteredCommand<any>>} */
  #commands = new Map();

  /** @param {RegisteredCommand<any>[]} [commands] */
  constructor(commands = []) {
    commands.forEach((command) => this.register(command));
  }

  /** @returns {() => void} unregister */
  register(command) {
    if (!command?.id || typeof command.execute !== 'function') throw new TypeError('A command needs an id and execute()');
    if (this.#commands.has(command.id)) throw new Error(`Command "${command.id}" is already registered`);
    this.#commands.set(command.id, command);
    return () => { if (this.#commands.get(command.id) === command) this.#commands.delete(command.id); };
  }

  has(id) { return this.#commands.has(id); }
  get(id) { return this.#commands.get(id) ?? null; }
  list() { return [...this.#commands.values()]; }

  /**
   * Bind every command to `receiver`: {[id]: (...args) => result}.
   * @param {*} receiver
   * @param {(command: RegisteredCommand<any>, run: () => any) => any} [around]  wraps each call (error reporting...)
   */
  bind(receiver, around = (_command, run) => run()) {
    return Object.fromEntries(this.list().map((command) => [command.id,
      (...args) => around(command, () => command.execute(receiver, ...args))]));
  }
}
