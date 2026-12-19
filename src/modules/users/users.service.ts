import { Injectable, BadRequestException, NotFoundException, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../../core/prisma.service';
import { PasswordUtil } from '../../core/utils/password.util';
import { formatUserResponse } from './user.serializer';
import {
  USER_ROLES_INCLUDE,
  attachActiveRoles,
  getActiveRolePermissions,
  getAssignedRoles,
  getEffectiveAccess,
  isClientRole,
  isClientUser,
  isSuperAdmin,
} from '../../core/utils/role-access.util';
import { credentialPermissionsIn, isPrivilegedRoleName } from '../../core/utils/permission-catalog';
import {
  userRolesCreateInput,
  userRolesReplaceInput,
  usersWithRoleIdWhere,
  usersWithRoleNamesWhere,
} from '../../core/utils/user-roles.util';

type RoleRecord = { id: number; name: string; permissions?: unknown; deleted_at?: Date | null };

/**
 * A role assignment in a create/update request. Two formats, never both in one request:
 *   - single-role (existing clients): `role` (an id; on create also a role name), replaces every role;
 *   - multi-role: `roles` (role ids) with `primary_role` (one of them; optional for a single role).
 */
type RoleRequest =
  | { kind: 'none' }
  | { kind: 'single'; value: any }
  | { kind: 'multi'; roleIds: number[] };

/** A positive integer role id from a number or a digits-only string; null otherwise. */
const toRoleId = (value: unknown): number | null => {
  const n = typeof value === 'number' ? value : typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
};

/** True when a `client` request value links the user to a client (not empty/cleared). */
const linksClient = (value: unknown): boolean => !!value && Number(value) !== 0;

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async getMe(user: any) {
    const freshUser = await this.prisma.user.findFirst({
      where: { id: user.id, deleted_at: null },
      include: { role: true, department: true, client: true, ...USER_ROLES_INCLUDE },
    });
    if (!freshUser) throw new NotFoundException('User not found');
    // roles / role_names / role_permissions list every active assigned role (see user.serializer);
    // effective access is what the backend guards actually allow (catalog permissions only)
    const withRoles = attachActiveRoles(freshUser);
    return { ...formatUserResponse(withRoles), ...getEffectiveAccess(withRoles) };
  }

  async updateProfile(user: any, body: any, file?: any) {
    if (isClientUser(user)) {
      const allowedFields = ['profile_photo'];
      for (const key of Object.keys(body)) {
        if (!allowedFields.includes(key)) {
          throw new ForbiddenException(`Clients cannot modify the field '${key}'.`);
        }
      }
    }

    const data: any = {};
    if (body.name !== undefined) data.name = body.name;
    if (body.username !== undefined) data.username = body.username;
    if (body.email !== undefined) data.email = body.email;
    if (body.address !== undefined) data.address = body.address;
    if (file) {
      data.profile_photo = file.filename || file.path;
    } else if (body.profile_photo !== undefined) {
      data.profile_photo = body.profile_photo;
    }

    const updated = await this.prisma.user.update({
      where: { id: user.id },
      data,
      include: { role: true, department: true, client: true, ...USER_ROLES_INCLUDE },
    });

    return formatUserResponse(updated);
  }

  async changePassword(user: any, body: { currentPassword?: string; newPassword?: string }) {
    const { currentPassword, newPassword } = body;
    if (!currentPassword || !newPassword) {
      throw new BadRequestException({ error: 'currentPassword and newPassword are required' });
    }

    const dbUser = await this.prisma.user.findUnique({ where: { id: user.id } });
    if (!dbUser) throw new NotFoundException('User not found');

    const isValid = await PasswordUtil.verifyPassword(currentPassword, dbUser.password);
    if (!isValid) {
      throw new BadRequestException({ error: 'Current password is incorrect' });
    }

    const hashedPassword = await PasswordUtil.hashPassword(newPassword);
    await this.prisma.user.update({
      where: { id: user.id },
      data: { password: hashedPassword },
    });

    return { message: 'Password updated successfully' };
  }

  async findProjectManagers() {
    const eligibleRoles = ['PROJECT_MANAGER', 'SUPER_ADMIN'];
    const pms = await this.prisma.user.findMany({
      where: {
        deleted_at: null,
        is_active: true,
        // Primary role or an active secondary role
        ...usersWithRoleNamesWhere(eligibleRoles),
      },
      include: { role: true },
      orderBy: { name: 'asc' },
    });

    return pms.map((user) => ({
      id: user.id,
      name: user.name,
      username: user.username,
      email: user.email,
      role: user.role_id,
      is_active: user.is_active,
      last_login: user.last_login ? user.last_login.toISOString() : null,
    }));
  }

  async findAll(query: { department?: string; role?: string; role_name?: string; is_active?: string; search?: string; page?: string; limit?: string; all?: string }) {
    const where: any = { deleted_at: null };

    if (query.department) {
      where.department_id = Number(query.department);
    }

    // Role filters match the primary role or an active secondary role. As before, role_name wins
    // over role when both are sent. AND keeps them apart from the search OR below.
    let roleFilter: Record<string, any> | null = null;
    if (query.role) {
      if (!isNaN(Number(query.role))) {
        roleFilter = usersWithRoleIdWhere(Number(query.role));
      } else if (query.role === 'PROJECT_MANAGER') {
        roleFilter = usersWithRoleNamesWhere(['PROJECT_MANAGER', 'SUPER_ADMIN']);
      } else {
        roleFilter = usersWithRoleNamesWhere([query.role]);
      }
    }

    if (query.role_name) {
      const names = query.role_name.split(',').map((r) => r.trim());
      roleFilter = usersWithRoleNamesWhere(names);
    }
    if (roleFilter) where.AND = [roleFilter];

    if (query.is_active !== undefined) {
      where.is_active = query.is_active.toLowerCase() === 'true';
    }

    // Partial, case-insensitive through the columns' *_ci collation (Prisma's `mode: 'insensitive'`
    // is not supported on MySQL and made every search fail with a 500)
    const search = String(query.search ?? '').trim();
    if (search) {
      where.OR = [
        { name: { contains: search } },
        { username: { contains: search } },
        { email: { contains: search } },
      ];
    }

    if (query.all === 'true') {
      const users = await this.prisma.user.findMany({
        where,
        include: { role: true, department: true, client: true, ...USER_ROLES_INCLUDE },
        orderBy: { name: 'asc' },
      });

      const userIds = users.map(u => u.id);
      const employees = await this.prisma.employee.findMany({
        where: { user_id: { in: userIds } },
      });
      const empMap = new Map(employees.map(e => [e.user_id, e]));

      const formatted = users.map((u) => formatUserResponse({ ...u, employee: empMap.get(u.id) }));
      return formatted;
    }

    const pageNum = Math.max(1, Number(query.page) || 1);
    const limitNum = Math.max(1, Number(query.limit) || 5);
    const skip = (pageNum - 1) * limitNum;

    const count = await this.prisma.user.count({ where });

    const users = await this.prisma.user.findMany({
      where,
      include: { role: true, department: true, client: true, ...USER_ROLES_INCLUDE },
      orderBy: { id: 'desc' },
      skip,
      take: limitNum,
    });

    const userIds = users.map(u => u.id);
    const employees = await this.prisma.employee.findMany({
      where: { user_id: { in: userIds } },
    });
    const empMap = new Map(employees.map(e => [e.user_id, e]));

    const formatted = users.map((u) => formatUserResponse({ ...u, employee: empMap.get(u.id) }));

    return {
      count,
      next: pageNum * limitNum < count ? `/api/users?page=${pageNum + 1}` : null,
      previous: pageNum > 1 ? `/api/users?page=${pageNum - 1}` : null,
      results: formatted,
    };
  }

  async findOne(id: number) {
    const user = await this.prisma.user.findFirst({
      where: { id, deleted_at: null },
      include: { role: true, department: true, client: true, ...USER_ROLES_INCLUDE },
    });
    if (!user) throw new NotFoundException('User not found');
    const emp = await this.prisma.employee.findUnique({ where: { user_id: id } });
    return formatUserResponse({ ...user, employee: emp });
  }

  async create(reqUser: any, body: any) {
    const reqIsSuper = isSuperAdmin(reqUser);
    const request = this.parseRoleRequest(body);

    // The roles to assign, primary first (empty: a user without a role, single-role format only)
    let assigned: RoleRecord[] = [];
    if (request.kind === 'single' && request.value) {
      const roleObj = await this.prisma.role.findFirst({
        where: {
          deleted_at: null,
          OR: [{ id: Number(request.value) || -1 }, { name: String(request.value) }],
        },
      });
      if (!roleObj) {
        throw new BadRequestException({ role: 'Role not found or has been deleted.' });
      }
      this.assertCanAssignRole(reqUser, reqIsSuper, roleObj);
      assigned = [roleObj];
    } else if (request.kind === 'multi') {
      assigned = await this.loadRolesForAssignment(request.roleIds);
      this.assertCanAssignRoles(reqUser, reqIsSuper, assigned);
    }

    if (linksClient(body.client)) this.assertClientOnly(assigned);

    const primaryRoleId = assigned.length > 0 ? assigned[0].id : null;
    const hashedPassword = await PasswordUtil.hashPassword(body.password || 'password123');

    const created = await this.prisma.user.create({
      data: {
        username: body.username,
        email: body.email,
        password: hashedPassword,
        name: body.name || body.username,
        address: body.address || null,
        role_id: primaryRoleId,
        // Same call as role_id, so both are written in one transaction
        user_roles: userRolesCreateInput(primaryRoleId, assigned.map((role) => role.id)),
        department_id: body.department ? Number(body.department) : null,
        position: body.position || null,
        joining_date: body.joining_date ? new Date(body.joining_date) : null,
        salary_monthly: body.salary_monthly ? Number(body.salary_monthly) : null,
        status: body.status || 'active',
        client_id: body.client ? Number(body.client) : null,
        profile_photo: body.profile_photo || null,
      },
      include: { role: true, department: true, client: true, ...USER_ROLES_INCLUDE },
    });

    const phoneVal = body.phone !== undefined ? body.phone : body.mobile;
    if (phoneVal !== undefined || body.position || body.joining_date || body.salary_monthly || body.address) {
      const empPhone = phoneVal ? String(phoneVal).trim() : null;
      await this.prisma.employee.upsert({
        where: { user_id: created.id },
        create: {
          user_id: created.id,
          phone: empPhone,
          position: body.position || 'Employee',
          joining_date: body.joining_date ? new Date(body.joining_date) : new Date(),
          salary_monthly: body.salary_monthly ? Number(body.salary_monthly) : 0,
          address: body.address || '',
          department_id: body.department ? Number(body.department) : null,
        },
        update: {
          phone: empPhone !== null ? empPhone : undefined,
          position: body.position || undefined,
          joining_date: body.joining_date ? new Date(body.joining_date) : undefined,
          salary_monthly: body.salary_monthly ? Number(body.salary_monthly) : undefined,
          address: body.address || undefined,
          department_id: body.department ? Number(body.department) : undefined,
        },
      });
      return this.findOne(created.id);
    }

    return formatUserResponse(created);
  }

  async update(reqUser: any, id: number, body: any) {
    const request = this.parseRoleRequest(body);

    // Every role the target holds (primary and secondary) decides how it is protected
    const existing = await this.prisma.user.findFirst({
      where: { id, deleted_at: null },
      include: { role: true, ...USER_ROLES_INCLUDE },
    });
    if (!existing) throw new NotFoundException('User not found');

    const reqIsSuper = isSuperAdmin(reqUser);
    const tgtIsSuper = this.targetIsSuperAdmin(existing);

    if (tgtIsSuper && reqUser.id !== existing.id && !reqIsSuper) {
      throw new ForbiddenException({ role: 'Only Super Admins can modify other Super Admin accounts.' });
    }

    // Protected accounts (ADMIN role, or a role granting permissions the requester lacks):
    // non-super managers may not change login or access fields (password reset or email change
    // would let them take the account over and inherit its permissions)
    const protection = reqUser.id !== existing.id ? this.accountProtection(reqUser, reqIsSuper, existing) : null;
    if (protection) {
      const changing = (key: string, current: any) =>
        body[key] !== undefined && String(body[key] ?? '') !== String(current ?? '');
      const sensitive = [
        body.password ? 'password' : null,
        changing('email', existing.email) ? 'email' : null,
        changing('username', existing.username) ? 'username' : null,
        body.is_active !== undefined && Boolean(body.is_active) !== Boolean(existing.is_active) ? 'is_active' : null,
        changing('status', existing.status) ? 'status' : null,
        changing('department', existing.department_id) ? 'department' : null,
        changing('client', existing.client_id) ? 'client' : null,
      ].filter(Boolean);
      if (sensitive.length > 0) {
        throw new ForbiddenException(`Only Super Admins can change ${sensitive.join(', ')} of ${protection}.`);
      }
    }

    const data: any = {};
    if (body.name !== undefined) data.name = body.name;
    if (body.username !== undefined) data.username = body.username;
    if (body.email !== undefined) data.email = body.email;
    if (body.address !== undefined) data.address = body.address;
    if (body.position !== undefined) data.position = body.position;
    if (body.joining_date !== undefined) data.joining_date = body.joining_date ? new Date(body.joining_date) : null;
    if (body.salary_monthly !== undefined) data.salary_monthly = body.salary_monthly !== null && body.salary_monthly !== '' ? Number(body.salary_monthly) : null;
    if (body.status !== undefined) data.status = body.status;
    if (body.is_active !== undefined) data.is_active = body.is_active;
    // The new roles, primary first ([] clears the role); undefined when the roles do not change
    let newRoles: RoleRecord[] | undefined;
    if (request.kind === 'single') {
      const role = await this.resolveRoleChange(reqUser, reqIsSuper, existing, request.value);
      if (role !== undefined) newRoles = role ? [role] : [];
    } else if (request.kind === 'multi') {
      newRoles = await this.resolveRolesChange(reqUser, reqIsSuper, existing, request.roleIds);
    }
    if (newRoles !== undefined) {
      const primaryRoleId = newRoles.length > 0 ? newRoles[0].id : null;
      data.role_id = primaryRoleId;
      // Same update call as role_id: user_roles is replaced in the same transaction
      data.user_roles = userRolesReplaceInput(primaryRoleId, newRoles.map((role) => role.id));
    }

    // A client link is only valid for a CLIENT-only user: checked when the request sets a link or
    // changes the roles of a user who stays linked
    const linkedAfter = body.client !== undefined ? linksClient(body.client) : !!existing.client_id;
    if (linkedAfter && (linksClient(body.client) || newRoles !== undefined)) {
      this.assertClientOnly(newRoles ?? getAssignedRoles(existing));
    }
    if (body.department !== undefined) data.department_id = body.department ? Number(body.department) : null;
    if (body.client !== undefined) data.client_id = body.client ? Number(body.client) : null;
    if (body.profile_photo !== undefined) data.profile_photo = body.profile_photo;

    if (body.password) {
      data.password = await PasswordUtil.hashPassword(body.password);
    }

    const updated = await this.prisma.user.update({
      where: { id },
      data,
      include: { role: true, department: true, client: true, ...USER_ROLES_INCLUDE },
    });

    const phoneVal = body.phone !== undefined ? body.phone : body.mobile;
    if (phoneVal !== undefined || body.position !== undefined || body.joining_date !== undefined || body.salary_monthly !== undefined || body.address !== undefined) {
      const empPhone = phoneVal ? String(phoneVal).trim() : null;
      const existingEmp = await this.prisma.employee.findUnique({ where: { user_id: id } });
      if (existingEmp) {
        await this.prisma.employee.update({
          where: { user_id: id },
          data: {
            phone: phoneVal !== undefined ? empPhone : undefined,
            position: body.position || undefined,
            joining_date: body.joining_date ? new Date(body.joining_date) : undefined,
            salary_monthly: body.salary_monthly !== undefined && body.salary_monthly !== '' ? Number(body.salary_monthly) : undefined,
            address: body.address !== undefined ? body.address : undefined,
          },
        });
      } else if (phoneVal) {
        await this.prisma.employee.create({
          data: {
            user_id: id,
            phone: empPhone,
            position: body.position || 'Employee',
            joining_date: body.joining_date ? new Date(body.joining_date) : new Date(),
            salary_monthly: body.salary_monthly ? Number(body.salary_monthly) : 0,
            address: body.address || '',
            department_id: body.department ? Number(body.department) : null,
          },
        });
      }
      return this.findOne(id);
    }

    return formatUserResponse(updated);
  }

  /**
   * Reads which role format a create/update request uses (see RoleRequest) and validates the
   * multi-role format's shape: a non-empty list of distinct role ids and a primary role from that
   * list, returned primary first. Whether the roles exist and may be assigned is checked later.
   */
  private parseRoleRequest(body: any): RoleRequest {
    const single = body.role !== undefined;
    const multi = body.roles !== undefined || body.primary_role !== undefined;
    if (single && multi) {
      throw new BadRequestException({ roles: 'Send either role, or roles with primary_role, not both.' });
    }
    if (single) return { kind: 'single', value: body.role };
    if (!multi) return { kind: 'none' };

    if (!Array.isArray(body.roles)) {
      throw new BadRequestException({ roles: 'roles must be a list of role IDs.' });
    }
    if (body.roles.length === 0) {
      throw new BadRequestException({ roles: 'Assign at least one role.' });
    }
    const ids = body.roles.map(toRoleId);
    if (ids.some((id: number | null) => id === null)) {
      throw new BadRequestException({ roles: 'Every role must be a valid role ID.' });
    }
    const duplicates = [...new Set(ids.filter((id: number, i: number) => ids.indexOf(id) !== i))];
    if (duplicates.length > 0) {
      throw new BadRequestException({ roles: `Each role can be assigned only once (repeated: ${duplicates.join(', ')}).` });
    }

    let primaryId: number | null;
    if (body.primary_role === undefined || body.primary_role === null || body.primary_role === '') {
      if (ids.length > 1) {
        throw new BadRequestException({ primary_role: 'Choose the primary role when assigning more than one role.' });
      }
      primaryId = ids[0];
    } else {
      primaryId = toRoleId(body.primary_role);
      if (primaryId === null) {
        throw new BadRequestException({ primary_role: 'Invalid primary role.' });
      }
    }
    if (!ids.includes(primaryId)) {
      throw new BadRequestException({ primary_role: 'The primary role must be one of the assigned roles.' });
    }
    return { kind: 'multi', roleIds: [primaryId!, ...ids.filter((id: number) => id !== primaryId)] };
  }

  /**
   * The role records for a multi-role assignment, in the given order (primary first). Every role
   * must exist and not be soft-deleted, and CLIENT cannot be combined with any other role.
   */
  private async loadRolesForAssignment(roleIds: number[]): Promise<RoleRecord[]> {
    const found: RoleRecord[] = await this.prisma.role.findMany({ where: { id: { in: roleIds } } });
    const byId = new Map(found.map((role) => [role.id, role]));
    const unavailable = roleIds.filter((id) => !byId.get(id) || byId.get(id)!.deleted_at);
    if (unavailable.length > 0) {
      throw new BadRequestException({ roles: `Role not found or has been deleted: ${unavailable.join(', ')}.` });
    }
    const roles = roleIds.map((id) => byId.get(id)!);
    if (roles.length > 1 && roles.some(isClientRole)) {
      throw new BadRequestException({ roles: 'The CLIENT role cannot be combined with other roles.' });
    }
    return roles;
  }

  /** A client link (client portal) is only valid for a user whose only role is CLIENT. */
  private assertClientOnly(roles: { name?: string | null }[]) {
    if (!(roles.length === 1 && isClientRole(roles[0]))) {
      throw new BadRequestException({ client: 'Only a user whose only role is CLIENT can be linked to a client.' });
    }
  }

  /**
   * Validates a requested multi-role change (PATCH /users/:id with roles / primary_role).
   * Returns the new roles (primary first), or undefined when the assignment is unchanged.
   * Same rules as resolveRoleChange: not your own roles; every role, and their combination,
   * assignable by the requester; a protected target only by a super admin.
   */
  private async resolveRolesChange(reqUser: any, reqIsSuper: boolean, target: any, roleIds: number[]): Promise<RoleRecord[] | undefined> {
    // Unchanged (same primary role and the same set of assigned rows) is not a role change
    const current = getAssignedRoles(target).map((role) => role.id);
    const unchanged =
      roleIds[0] === (target.role_id ?? null) &&
      current.length === roleIds.length &&
      roleIds.every((id) => current.includes(id));
    if (unchanged) return undefined;

    if (target.id === reqUser.id) {
      throw new ForbiddenException({ roles: 'You cannot change your own roles.' });
    }

    const roles = await this.loadRolesForAssignment(roleIds);
    this.assertCanAssignRoles(reqUser, reqIsSuper, roles);

    const protection = this.accountProtection(reqUser, reqIsSuper, target);
    if (protection) {
      throw new ForbiddenException({ roles: `Only Super Admins can change the roles of ${protection}.` });
    }
    return roles;
  }

  /**
   * Multi-role assignment policy: every role must pass assertCanAssignRole on its own, and their
   * combined permissions must too (no credential permissions, nothing the requester lacks), so a
   * combination can never grant more than the requester could assign role by role.
   */
  private assertCanAssignRoles(reqUser: any, reqIsSuper: boolean, roles: RoleRecord[]) {
    for (const role of roles) this.assertCanAssignRole(reqUser, reqIsSuper, role, 'roles');
    if (reqIsSuper) return;

    const permissions = roles.flatMap((role) => (Array.isArray(role.permissions) ? (role.permissions as unknown[]) : []));
    const credential = credentialPermissionsIn(permissions);
    if (credential.length > 0) {
      throw new ForbiddenException({
        roles: `Only Super Admins can assign these roles together because they grant credential permissions: ${credential.join(', ')}.`,
      });
    }
    const notHeld = this.permissionsNotHeld(reqUser, { permissions });
    if (notHeld.length > 0) {
      throw new ForbiddenException({
        roles: `You cannot assign these roles together because they grant permissions you do not have: ${notHeld.join(', ')}.`,
      });
    }
  }

  /**
   * Validates a requested single-role change (PATCH /users/:id with `role`).
   * Returns the new role (or null to clear it), or undefined when the role is unchanged.
   * - The role must exist and not be soft-deleted.
   * - Only super admins can assign the SUPER_ADMIN role.
   * - Nobody can change their own role through this endpoint.
   * - A user with more than one role must be changed through roles / primary_role (the single
   *   `role` field would silently drop the other roles).
   */
  private async resolveRoleChange(reqUser: any, reqIsSuper: boolean, target: any, rawRole: any): Promise<RoleRecord | null | undefined> {
    const clearing = rawRole === null || rawRole === '' || rawRole === 0 || rawRole === '0';
    const requestedId = clearing ? null : Number(rawRole);

    // Unchanged role (e.g. an edit form re-sending the current value) is not a role change
    if (requestedId === (target.role_id ?? null)) return undefined;

    if (target.id === reqUser.id) {
      throw new ForbiddenException({ role: 'You cannot change your own role.' });
    }

    if (getAssignedRoles(target).length > 1) {
      throw new BadRequestException({
        role: 'This user has more than one role. Send roles and primary_role to change its roles.',
      });
    }

    // Only super admins may change (or clear) the role of a privileged account
    // ...or of an account whose role grants permissions the requester does not hold (checked
    // after the requested role itself, so its more specific error is reported first)
    const assertTargetNotProtected = () => {
      const protection = this.accountProtection(reqUser, reqIsSuper, target);
      if (protection) {
        throw new ForbiddenException({ role: `Only Super Admins can change the role of ${protection}.` });
      }
    };

    if (requestedId === null) {
      assertTargetNotProtected();
      return null;
    }

    if (!Number.isInteger(requestedId) || requestedId <= 0) {
      throw new BadRequestException({ role: 'Invalid role.' });
    }

    const role = await this.prisma.role.findFirst({ where: { id: requestedId, deleted_at: null } });
    if (!role) {
      throw new BadRequestException({ role: 'Role not found or has been deleted.' });
    }

    this.assertCanAssignRole(reqUser, reqIsSuper, role);
    assertTargetNotProtected();

    return role;
  }

  /**
   * Role-assignment policy (create and update), using the role record from the database:
   * - Super admins may assign any active role, including SUPER_ADMIN and ADMIN.
   * - Others may not assign privileged roles (SUPER_ADMIN, ADMIN).
   * - Others may only assign a role whose permissions they all hold themselves
   *   (prevents escalation via roles a super admin granted extra permissions).
   * - Others may not assign a role that grants credential permissions.
   */
  private assertCanAssignRole(
    reqUser: any,
    reqIsSuper: boolean,
    role: { name: string; permissions?: unknown } | null,
    field: 'role' | 'roles' = 'role',
  ) {
    if (!role || reqIsSuper) return;

    if (isPrivilegedRoleName(role.name)) {
      throw new ForbiddenException({ [field]: `Only Super Admins can assign the ${role.name} role.` });
    }

    const credential = credentialPermissionsIn(role.permissions);
    if (credential.length > 0) {
      throw new ForbiddenException({
        [field]: `Only Super Admins can assign the ${role.name} role because it grants credential permissions: ${credential.join(', ')}.`,
      });
    }

    const notHeld = this.permissionsNotHeld(reqUser, role);
    if (notHeld.length > 0) {
      throw new ForbiddenException({
        [field]: `You cannot assign the ${role.name} role because it grants permissions you do not have: ${notHeld.join(', ')}.`,
      });
    }
  }

  /** Permissions the role grants that the requester's own active role does not. */
  private permissionsNotHeld(reqUser: any, role: { permissions?: unknown } | null | undefined): string[] {
    const held = new Set(getActiveRolePermissions(reqUser));
    const rolePermissions = Array.isArray(role?.permissions)
      ? (role!.permissions as unknown[]).filter((p): p is string => typeof p === 'string').map((p) => p.toUpperCase())
      : [];
    return [...new Set(rolePermissions.filter((p) => !held.has(p)))];
  }

  /**
   * Why a non-super-admin may not take over (password, email, login and access fields), re-role
   * or delete `target`; null when they may. Least privilege, like assertCanAssignRole: besides
   * super admins and the privileged role names, any account whose role grants a permission the
   * requester does not hold is protected, whatever the role is called. The target role's
   * permissions are read even if it is soft-deleted, so a restored role cannot be exploited.
   * Callers skip this for the requester's own account.
   */
  private accountProtection(reqUser: any, reqIsSuper: boolean, target: any): string | null {
    if (reqIsSuper) return null;
    // Multi-role: every role assigned to the target counts, primary and secondary, deleted or not
    // (load the target with USER_ROLES_INCLUDE). A target loaded without user_roles is judged by
    // its primary role, as before.
    const assigned = getAssignedRoles(target);
    if (this.targetIsSuperAdmin(target)) return 'a Super Admin account';
    const privileged = this.targetPrivilegedRole(target);
    if (privileged) return `an account that has the ${privileged.name} role`;
    const permissions = assigned.flatMap((role) => (Array.isArray(role.permissions) ? (role.permissions as unknown[]) : []));
    // Re-roling, deactivating, deleting or taking over such an account would revoke or transfer credential access
    const credential = credentialPermissionsIn(permissions);
    if (credential.length > 0) return `an account whose role grants credential permissions (${credential.join(', ')})`;
    const notHeld = this.permissionsNotHeld(reqUser, { permissions });
    if (notHeld.length > 0) {
      return `an account whose role grants permissions you do not have (${notHeld.join(', ')})`;
    }
    return null;
  }

  /** is_superuser, or an ACTIVE SUPER_ADMIN role among every role assigned to the target. */
  private targetIsSuperAdmin(target: any): boolean {
    return isSuperAdmin({ ...target, roles: getAssignedRoles(target) });
  }

  /** The first privileged role (SUPER_ADMIN, ADMIN) assigned to the target, deleted or not. */
  private targetPrivilegedRole(target: any): { name?: string | null } | undefined {
    return getAssignedRoles(target).find((role) => isPrivilegedRoleName(role.name));
  }

  async remove(reqUser: any, id: number) {
    const existing = await this.prisma.user.findFirst({
      where: { id, deleted_at: null },
      // Every role the target holds (primary and secondary) decides how it is protected
      include: { role: true, ...USER_ROLES_INCLUDE },
    });
    if (!existing) throw new NotFoundException('User not found');

    if (reqUser && existing.id === reqUser.id) {
      throw new ForbiddenException('You cannot delete your own account.');
    }
    if (this.targetIsSuperAdmin(existing) && !isSuperAdmin(reqUser)) {
      throw new ForbiddenException('Only Super Admins can delete Super Admin accounts.');
    }
    const privileged = this.targetPrivilegedRole(existing);
    if (privileged && !isSuperAdmin(reqUser)) {
      throw new ForbiddenException(`Only Super Admins can delete accounts that have the ${privileged.name} role.`);
    }
    const protection = this.accountProtection(reqUser, isSuperAdmin(reqUser), existing);
    if (protection) {
      throw new ForbiddenException(`Only Super Admins can delete ${protection}.`);
    }

    await this.prisma.user.update({
      where: { id },
      data: { deleted_at: new Date() },
    });
    return null;
  }
}
