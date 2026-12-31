/**
 * Shared, deletion-aware role checks used by authorization code: the one place that decides which
 * roles a user holds and what they grant.
 *
 * Multi-role: `user.role` is the PRIMARY role (users.role_id); `user.roles`, attached at
 * authentication by attachActiveRoles(), holds every ACTIVE assigned role (user_roles), primary
 * first. Users loaded without `roles` (e.g. other users loaded inside services) are judged by their
 * primary role alone, exactly as before multi-role.
 *
 * Which roles count (getActiveRoles, fail closed):
 *   - soft-deleted roles never count (a deleted PRIMARY role is refused at authentication, see
 *     applyRoleStatus; a deleted SECONDARY role is silently ignored);
 *   - without an active primary role, secondary roles grant nothing;
 *   - CLIENT is exclusive and only honoured as the primary role: a CLIENT user's other roles are
 *     ignored, and a CLIENT secondary role on a staff user is ignored. Assignment never creates
 *     either combination; this only keeps inconsistent data from widening or mixing access.
 *
 * Super-admin privileges come from:
 *   - the immutable `User.is_superuser` flag, or
 *   - any ACTIVE (not soft-deleted) role named SUPER_ADMIN, primary or secondary.
 * A CLIENT user (client portal identity) is never a super admin, whatever the flag says, and holds
 * only the portal-safe permissions in CLIENT_ROLE_ALLOWED_PERMISSIONS (RBAC Phase 6.1): client
 * portal isolation cannot be bypassed through role data or an unexpected superuser flag.
 *
 * The SUPER_ADMIN role name is reserved and protected by RolesService (it cannot be
 * renamed, deleted, or taken by another role), so the name is a stable identifier.
 * A soft-deleted role grants no permissions and no super-admin bypass.
 * Role names are stored upper-case (RolesService normalises them); comparisons are upper-case too.
 */

import { KNOWN_PERMISSIONS, isClientRoleAllowedPermission, isKnownPermission } from './permission-catalog';

export const SUPER_ADMIN_ROLE_NAME = 'SUPER_ADMIN';
export const CLIENT_ROLE_NAME = 'CLIENT';
export const TEAM_MEMBER_ROLE_NAME = 'TEAM_MEMBER';

type Role = { id?: number | null; name?: string | null; permissions?: unknown; deleted_at?: Date | string | null };
type RoleLike = Role | null | undefined;
type UserLike = { is_superuser?: boolean | null; role?: RoleLike; roles?: RoleLike[] | null } | null | undefined;

const roleName = (role: RoleLike): string => String(role?.name || '').toUpperCase();
const sameRole = (a: Role, b: Role): boolean =>
  a.id != null && b.id != null ? a.id === b.id : roleName(a) === roleName(b);

/** True when the role exists and has not been soft-deleted. */
export function isActiveRole(role: RoleLike): boolean {
  return !!role && !role.deleted_at;
}

/** True when the role is the (active) built-in SUPER_ADMIN role. */
export function isSuperAdminRole(role: RoleLike): boolean {
  return isActiveRole(role) && roleName(role) === SUPER_ADMIN_ROLE_NAME;
}

/**
 * The user's active roles, primary first, without duplicates (rules in the header comment).
 * Uses `user.roles` when attached, otherwise the primary role alone.
 */
export function getActiveRoles(user: UserLike): Role[] {
  const primary = user?.role;
  if (!isActiveRole(primary)) return [];
  if (roleName(primary) === CLIENT_ROLE_NAME) return [primary!];
  const result: Role[] = [primary!];
  for (const role of Array.isArray(user?.roles) ? user!.roles! : []) {
    if (!isActiveRole(role) || roleName(role) === CLIENT_ROLE_NAME) continue;
    if (!result.some((held) => sameRole(held, role!))) result.push(role!);
  }
  return result;
}

/**
 * Attaches `roles` (the active roles, see getActiveRoles) to a user loaded with
 * `user_roles: { include: { role: true } }` (USER_ROLES_INCLUDE), and drops the raw `user_roles`
 * rows so authorization code has one source. Modifies and returns the same object. Without loaded
 * `user_roles`, `roles` is the active primary role alone.
 */
export function attachActiveRoles<T extends object>(user: T): T & { roles: Role[] } {
  const target = user as any;
  const assigned = Array.isArray(target.user_roles)
    ? target.user_roles.map((row: any) => row?.role).filter(Boolean)
    : target.roles;
  target.roles = getActiveRoles({ ...target, roles: assigned });
  delete target.user_roles;
  return target;
}

/** Prisma `include` fragment that loads every role assignment for attachActiveRoles (stable order). */
export const USER_ROLES_INCLUDE = {
  user_roles: { include: { role: true }, orderBy: { role_id: 'asc' as const } },
};

/**
 * True for `is_superuser` accounts and users holding an active SUPER_ADMIN role (primary or secondary).
 * Never true for CLIENT users: a client portal identity does not get the super-admin bypass even if
 * the superuser flag is set (the API never sets it on a CLIENT; this keeps bad data from bypassing
 * portal isolation). A SUPER_ADMIN secondary role on a CLIENT is already ignored by getActiveRoles.
 */
export function isSuperAdmin(user: UserLike): boolean {
  if (!user) return false;
  if (isClientUser(user)) return false;
  return user.is_superuser === true || getActiveRoles(user).some(isSuperAdminRole);
}

/** True when one of the user's active roles has this name. */
export function hasRole(user: UserLike, name: string): boolean {
  const wanted = String(name || '').toUpperCase();
  return !!wanted && getActiveRoles(user).some((role) => roleName(role) === wanted);
}

/** True when one of the user's active roles has one of these names. */
export function hasAnyRole(user: UserLike, names: readonly string[]): boolean {
  return names.some((name) => hasRole(user, name));
}

/**
 * True for client-portal users (active CLIENT primary role; CLIENT is exclusive). Objects without
 * a `role` (serialized users) are judged by `role_name`, as the checks this replaced did.
 */
export function isClientUser(user: UserLike): boolean {
  if (hasRole(user, CLIENT_ROLE_NAME)) return true;
  const roleName = (user as { role_name?: unknown } | null | undefined)?.role_name;
  return user?.role == null && typeof roleName === 'string' && roleName.toUpperCase() === CLIENT_ROLE_NAME;
}

/**
 * EVERY role assigned to a user, deleted or not, without duplicates: the primary role, attached
 * `roles` and raw `user_roles` rows (USER_ROLES_INCLUDE). For protecting accounts from other users
 * (UsersService): a deleted role grants nothing today, but could be restored, so protection reads
 * it too. Never use this to grant access; use getActiveRoles / the checks above.
 */
export function getAssignedRoles(user: UserLike & { user_roles?: { role?: RoleLike }[] | null }): Role[] {
  const all: RoleLike[] = [
    user?.role,
    ...(Array.isArray(user?.roles) ? user!.roles! : []),
    ...(Array.isArray(user?.user_roles) ? user!.user_roles!.map((row) => row?.role) : []),
  ];
  const result: Role[] = [];
  for (const role of all) {
    if (role && !result.some((held) => sameRole(held, role))) result.push(role);
  }
  return result;
}

/**
 * True when ANY role assigned to the user (primary or secondary, deleted or not) is CLIENT. For
 * excluding client accounts from staff-only choices (project members, project managers), where
 * failing closed is right; load the user with USER_ROLES_INCLUDE so secondary rows are seen.
 */
export function holdsClientRole(user: Parameters<typeof getAssignedRoles>[0]): boolean {
  return getAssignedRoles(user).some(isClientRole);
}

/** True when the role is named CLIENT (deleted or not). For validating role assignments. */
export function isClientRole(role: RoleLike): boolean {
  return roleName(role) === CLIENT_ROLE_NAME;
}

/**
 * True when TEAM_MEMBER is the user's only active role: the narrowest staff scope. A user who also
 * holds another role (e.g. PROJECT_MANAGER) is not team-member-only. Role-based only, like the
 * `role.name === 'TEAM_MEMBER'` checks it replaces (is_superuser is not considered).
 */
export function isTeamMemberOnly(user: UserLike): boolean {
  const roles = getActiveRoles(user);
  return roles.length > 0 && roles.every((role) => roleName(role) === TEAM_MEMBER_ROLE_NAME);
}

export const DEACTIVATED_ROLE_MESSAGE = 'Your assigned role has been deactivated. Please contact an administrator.';

/**
 * Authentication-time handling of soft-deleted roles (fail closed).
 * Many services compare role NAMES (e.g. CLIENT scoping, ADMIN/PROJECT_MANAGER rights), so a
 * user still assigned to a deleted role is refused rather than given that role or no role.
 * is_superuser accounts keep access with the deleted role removed.
 * Returns the user to attach to the request, or null when the user must be refused.
 */
export function applyRoleStatus<T extends { is_superuser?: boolean | null; role?: RoleLike }>(user: T): T | null {
  if (!user.role || isActiveRole(user.role)) return user;
  return user.is_superuser === true ? { ...user, role: null } : null;
}

/**
 * Upper-cased permission names granted by the user's active roles: the union over all of them,
 * de-duplicated, primary role's first. Empty for missing or deleted roles. For CLIENT users only
 * the CLIENT_ROLE_ALLOWED_PERMISSIONS among them.
 */
export function getActiveRolePermissions(user: UserLike): string[] {
  const granted = new Set<string>();
  for (const role of getActiveRoles(user)) {
    if (!Array.isArray(role.permissions)) continue;
    for (const p of role.permissions as unknown[]) {
      if (typeof p === 'string') granted.add(p.toUpperCase());
    }
  }
  // CLIENT users hold only portal-safe permissions: staff permissions stored on the CLIENT role
  // (older data, or a role edited before RolesService refused them) grant nothing
  const permissions = [...granted];
  return isClientUser(user) ? permissions.filter(isClientRoleAllowedPermission) : permissions;
}

/**
 * The signed-in user's effective access, computed the same way PermissionsGuard decides:
 * super admins (is_superuser or an active SUPER_ADMIN role) pass every permission check, so
 * they get every catalog permission; everyone else gets the union of their active roles'
 * permissions that exist in the catalog (deleted roles, unknown and malformed entries grant nothing).
 * Returned only for the user's own account (GET /users/me, /users/profile).
 */
export function getEffectiveAccess(user: UserLike): { is_super_admin: boolean; effective_permissions: string[] } {
  const superAdmin = isSuperAdmin(user);
  const granted = superAdmin ? [...KNOWN_PERMISSIONS] : getActiveRolePermissions(user).filter(isKnownPermission);
  return { is_super_admin: superAdmin, effective_permissions: [...new Set(granted)] };
}

/**
 * True when the user holds `permission` exactly as PermissionsGuard would decide it (RBAC Phase 6.4):
 * super admins (is_superuser or an active SUPER_ADMIN role; never a CLIENT) pass; everyone else needs
 * the permission in the union of their active roles (primary and secondary alike). CLIENT users only
 * hold portal-safe permissions (getActiveRolePermissions), so staff permissions are never true for them.
 * Used by services for business rules that depend on a permission rather than a role name.
 */
export function hasEffectivePermission(user: UserLike, permission: string): boolean {
  if (!user) return false;
  if (isSuperAdmin(user)) return true;
  const wanted = String(permission || '').toUpperCase();
  return !!wanted && getActiveRolePermissions(user).includes(wanted);
}

/** Any of the permissions (an empty list grants nothing). Super admins: true. */
export function hasAnyEffectivePermission(user: UserLike, permissions: readonly string[]): boolean {
  return permissions.some((p) => hasEffectivePermission(user, p));
}

/** Every one of the permissions (an empty list grants nothing). Super admins: true. */
export function hasAllEffectivePermissions(user: UserLike, permissions: readonly string[]): boolean {
  return permissions.length > 0 && permissions.every((p) => hasEffectivePermission(user, p));
}
