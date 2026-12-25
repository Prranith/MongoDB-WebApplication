/**
 * The college list for the sign-up and profile forms (a caching Proxy): one
 * shared request, retried on the next use if it failed.
 * @param {import('../../../api/auth.js').UsersApi} users  ctx.api.users
 * @returns {() => Promise<{items: string[], otherValue: string}>}
 */
export function collegeLoader(users) {
  let pending = null;
  return () => {
    pending ??= users.colleges().catch((error) => {
      pending = null;
      throw error;
    });
    return pending;
  };
}
