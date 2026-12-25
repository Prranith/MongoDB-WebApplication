/**
 * InviteResolver (feature service): where an invite link leads. It asks the
 * room registry which kind of room owns the number and turns the answer (or
 * the error) into an outcome the invite page shows. No DOM.
 */
import { failureKind, inviteTarget } from '../model/invite.js';

/**
 * @typedef {{target: string}} InviteRedirect
 * @typedef {{failure: 'missing'|'invalid'|'offline'|'error', display: string}} InviteFailure
 */

export class InviteResolver {
  #roomIds;

  /** @param {{roomIds: {lookup: (roomId: string, options?: {signal?: AbortSignal}) => Promise<object|null>}}} deps */
  constructor({ roomIds }) {
    this.#roomIds = roomIds;
  }

  /**
   * @param {{roomId: string, display: string, valid: boolean}} invite  from parseInvite()
   * @param {{signal?: AbortSignal}} [options]
   * @returns {Promise<InviteRedirect|InviteFailure|null>} null when aborted
   */
  async resolve(invite, { signal } = {}) {
    if (!invite.valid) return { failure: 'invalid', display: invite.display };
    try {
      const lookup = await this.#roomIds.lookup(invite.roomId, { signal });
      if (signal?.aborted) return null;
      const target = inviteTarget(lookup);
      return target ? { target } : { failure: 'missing', display: lookup?.display || invite.display };
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') return null;
      return { failure: failureKind(error), display: invite.display };
    }
  }
}
