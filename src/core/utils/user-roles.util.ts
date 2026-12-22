/**
 * Multi-role storage (user_roles): written alongside users.role_id. Authorization reads it through
 * role-access.util (the authenticated user's roles) and the role filters below.
 *
 * users.role_id is the primary role. Every write that sets role_id also replaces the user's
 * user_roles rows inside the SAME Prisma call (a nested write, which Prisma runs in one
 * transaction), so the primary role is always one of the user's rows:
 *   role X (single-role `role` field)             → role_id = X, user_roles = [X]
 *   roles [X, Y], primary_role X (multi-role API) → role_id = X, user_roles = [X, Y]
 *   role cleared                                   → role_id = null, user_roles = []
 */

/**
 * Prisma `where` fragments that find users by role, counting secondary roles the way
 * getActiveRoles() (role-access.util) does: a secondary role counts only when it is not deleted
 * and the user's primary role is active and not CLIENT (CLIENT is exclusive and never secondary).
 * The primary-role clause is unchanged from the single-role filters these replace.
 */
const SECONDARY_ROLES_COUNT = { deleted_at: null, name: { not: 'CLIENT' } };

export function usersWithRoleNamesWhere(names: string[]) {
  const secondaryNames = names.filter((name) => name !== 'CLIENT');
  return {
    OR: [
      { role: { name: { in: names } } },
      ...(secondaryNames.length
        ? [{ role: SECONDARY_ROLES_COUNT, user_roles: { some: { role: { name: { in: secondaryNames }, deleted_at: null } } } }]
        : []),
    ],
  };
}

/**
 * Users whose primary role is not CLIENT (or who have no role): the users that may show an Employee
 * Code. CLIENT is exclusive and only ever the primary role, so the primary role decides.
 */
export function usersNotClientWhere() {
  return { OR: [{ role_id: null }, { role: { name: { not: 'CLIENT' } } }] };
}

export function usersWithRoleIdWhere(roleId: number) {
  return {
    OR: [
      { role_id: roleId },
      { role: SECONDARY_ROLES_COUNT, user_roles: { some: { role_id: roleId, role: SECONDARY_ROLES_COUNT } } },
    ],
  };
}

/** user_roles rows for a primary role plus other roles: the primary first, always present, no duplicates. */
function userRolesRows(primaryRoleId: number, roleIds: readonly number[] = []) {
  return [...new Set([primaryRoleId, ...roleIds])].map((role_id) => ({ role_id }));
}

/**
 * Nested `user_roles` write for prisma.user.create: one row per assigned role (the primary role
 * always included), none without a role.
 */
export function userRolesCreateInput(primaryRoleId: number | null | undefined, roleIds?: readonly number[]) {
  return primaryRoleId ? { create: userRolesRows(primaryRoleId, roleIds) } : undefined;
}

/**
 * Nested `user_roles` write for prisma.user.update when the roles change: every row is replaced
 * by the new assignment (the primary role always included); clearing the role removes them all.
 */
export function userRolesReplaceInput(primaryRoleId: number | null, roleIds?: readonly number[]) {
  return primaryRoleId
    ? { deleteMany: {}, create: userRolesRows(primaryRoleId, roleIds) }
    : { deleteMany: {} };
}
