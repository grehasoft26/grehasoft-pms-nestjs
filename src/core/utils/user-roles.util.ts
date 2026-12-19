/**
 * Multi-role storage (user_roles): written alongside users.role_id. Authorization reads it through
 * role-access.util (the authenticated user's roles) and the role filters below.
 *
 * users.role_id stays the primary role and the source of truth. Every write that sets role_id
 * also replaces the user's user_roles rows inside the SAME Prisma call (a nested write, which
 * Prisma runs atomically), so the two can never disagree:
 *   role_id = X    → user_roles = [X]
 *   role_id = null → user_roles = []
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

export function usersWithRoleIdWhere(roleId: number) {
  return {
    OR: [
      { role_id: roleId },
      { role: SECONDARY_ROLES_COUNT, user_roles: { some: { role_id: roleId, role: SECONDARY_ROLES_COUNT } } },
    ],
  };
}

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
