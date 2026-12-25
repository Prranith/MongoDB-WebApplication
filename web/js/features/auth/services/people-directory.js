/**
 * PeopleDirectory (Gateway): read-only member search and public profiles.
 * Kept apart from AccountService so the "Discover people" tab depends only
 * on what it uses (interface segregation).
 */
export const PEOPLE_PAGE_SIZE = 20;

export class PeopleDirectory {
  #users;

  /** @param {import('../../../api/auth.js').UsersApi} users  ctx.api.users */
  constructor(users) {
    this.#users = users;
  }

  /** @returns {Promise<{items: object[], nextCursor: string|null}>} */
  search(query, { cursor } = {}) {
    return this.#users.search(query, { limit: PEOPLE_PAGE_SIZE, cursor });
  }

  /** A member's public profile. */
  profile(userId) {
    return this.#users.get(userId);
  }
}
