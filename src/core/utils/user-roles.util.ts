/**
 * Multi-role storage (user_roles), Phase 1: written alongside users.role_id, never read for
 * authorization yet.
 *
 * users.role_id stays the primary role and the source of truth. Every write that sets role_id
 * also replaces the user's user_roles rows inside the SAME Prisma call (a nested write, which
 * Prisma runs atomically), so the two can never disagree:
 *   role_id = X    → user_roles = [X]
 *   role_id = null → user_roles = []
 */

/** Nested `user_roles` write for prisma.user.create: one row for the primary role, none without a role. */
export function userRolesCreateInput(primaryRoleId: number | null | undefined) {
  return primaryRoleId ? { create: [{ role_id: primaryRoleId }] } : undefined;
}

/** Nested `user_roles` write for prisma.user.update when role_id changes: replace every row with the new primary role. */
export function userRolesReplaceInput(primaryRoleId: number | null) {
  return primaryRoleId
    ? { deleteMany: {}, create: [{ role_id: primaryRoleId }] }
    : { deleteMany: {} };
}
