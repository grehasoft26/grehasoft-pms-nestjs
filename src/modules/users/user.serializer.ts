import { getActiveRoles } from '../../core/utils/role-access.util';
import { visibleEmployeeCode } from '../../core/utils/employee-code.util';

/**
 * Multi-role API fields:
 *   role / role_name   the PRIMARY role (users.role_id), unchanged;
 *   roles / role_names every ACTIVE assigned role, primary first (getActiveRoles: deleted roles and
 *                      a stray CLIENT secondary are left out). Without an active primary role, or
 *                      when the user was loaded without user_roles, just the primary role;
 *   role_permissions   the primary role's stored permissions exactly as before, followed by the
 *                      permissions the user's other ACTIVE roles add (the union, primary first).
 *                      A single-role user's value is unchanged.
 * The roles come from raw `user_roles` rows (load with USER_ROLES_INCLUDE) or attached `roles`.
 */
function roleFields(user: any) {
  const assigned = Array.isArray(user.user_roles)
    ? user.user_roles.map((row: any) => row?.role).filter(Boolean)
    : Array.isArray(user.roles) ? user.roles : [];
  const active = getActiveRoles({ role: user.role, roles: assigned });

  const primaryId = user.role_id || (user.role ? user.role.id : null);
  const primaryPermissions = user.role && user.role.permissions ? user.role.permissions : [];

  if (active.length === 0) {
    return {
      roles: primaryId ? [primaryId] : [],
      role_names: user.role?.name ? [user.role.name] : [],
      role_permissions: primaryPermissions,
    };
  }

  const permissions: unknown[] = Array.isArray(primaryPermissions) ? [...primaryPermissions] : [];
  for (const role of active.slice(1)) {
    for (const permission of Array.isArray(role.permissions) ? (role.permissions as unknown[]) : []) {
      if (!permissions.includes(permission)) permissions.push(permission);
    }
  }
  return {
    roles: active.map((role) => role.id),
    role_names: active.map((role) => role.name),
    role_permissions: active.length > 1 ? permissions : primaryPermissions,
  };
}

export function formatUserResponse(user: any) {
  if (!user) return null;
  const { roles, role_names, role_permissions } = roleFields(user);

  return {
    id: user.id,
    name: user.name,
    username: user.username,
    email: user.email,
    role: user.role_id || (user.role ? user.role.id : null),
    role_name: user.role ? user.role.name : '',
    roles,
    role_names,
    role_permissions,
    department: user.department_id || (user.department ? user.department.id : null),
    department_name: user.department ? user.department.name : null,
    status: user.status || 'active',
    is_active: user.is_active !== undefined ? user.is_active : true,
    date_joined: user.created_at ? user.created_at.toISOString() : null,
    last_login: user.last_login ? user.last_login.toISOString() : null,
    position: user.position || null,
    joining_date: user.joining_date ? user.joining_date.toISOString().split('T')[0] : null,
    // Permanent GS-YY-NNN code; null for CLIENT users (a former staff member's code stays stored but hidden)
    employee_code: visibleEmployeeCode(user),
    salary_monthly: user.salary_monthly ? String(user.salary_monthly) : null,
    address: user.address || null,
    employee_phone: user.employee ? user.employee.phone : null,
    employee_id: user.employee ? user.employee.id : null,
    is_superuser: user.is_superuser || false,
    client: user.client_id || (user.client ? user.client.id : null),
    client_name: user.client ? user.client.name : null,
    company_name: user.client ? user.client.company_name : null,
    profile_photo: user.profile_photo || null,
  };
}
