import { BadRequestException, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PermissionsGuard } from './guards/permissions.guard';
import { JwtStrategy } from './guards/jwt.strategy';
import { PERMISSIONS_KEY } from './decorators/permissions.decorator';
import { CLIENT_ACCESS_KEY } from './decorators/client-access.decorator';
import { IS_PUBLIC_KEY } from './decorators/public.decorator';
import {
  KNOWN_PERMISSIONS,
  CLIENT_ROLE_ALLOWED_PERMISSIONS,
  isClientRoleAllowedPermission,
} from './utils/permission-catalog';
import { attachActiveRoles, getActiveRolePermissions, getEffectiveAccess, isSuperAdmin } from './utils/role-access.util';
import { UsersService } from '../modules/users/users.service';
import { formatUserResponse } from '../modules/users/user.serializer';
import { RolesService } from '../modules/roles/roles.service';

/**
 * RBAC Phase 6.1, F-S4: CLIENT isolation.
 * - The CLIENT role may hold only portal-safe permissions (CLIENT_ROLE_ALLOWED_PERMISSIONS); staff
 *   permissions are refused on role create/update.
 * - PermissionsGuard: on @Permissions routes a CLIENT passes only @ClientAccess() routes, whatever its
 *   role holds; routes without @Permissions are unchanged.
 * - /users/me and getEffectiveAccess give a CLIENT only portal-safe permissions.
 * - A CLIENT is never a super admin, even with an unexpected is_superuser flag.
 */
const role = (id: number, name: string, permissions: string[] = [], deleted_at: Date | null = null) => ({ id, name, permissions, deleted_at });
const CLIENT = role(7, 'CLIENT', ['VIEW_DASHBOARD', 'MANAGE_USERS', 'VIEW_FINANCIAL_REPORTS', 'MANAGE_CLIENTS', 'REVEAL_CREDENTIALS']);
const ADMIN = role(2, 'ADMIN', ['MANAGE_USERS', 'VIEW_INVOICES']);
const PM = role(3, 'PROJECT_MANAGER', ['MANAGE_PROJECTS', 'VIEW_PROJECTS']);
const SUPER = role(1, 'SUPER_ADMIN', []);

/** An authenticated user as JwtStrategy builds it (primary role + user_roles rows). */
const authed = (primary: any, ...secondary: any[]) =>
  attachActiveRoles({ id: 40, is_superuser: false, role: primary, user_roles: [primary, ...secondary].map((r) => ({ role: r })) } as any);

const guardFor = (meta: { permissions?: string[]; clientAccess?: boolean; isPublic?: boolean }) =>
  new PermissionsGuard({
    getAllAndOverride: (key: string) =>
      key === PERMISSIONS_KEY ? meta.permissions : key === CLIENT_ACCESS_KEY ? meta.clientAccess : key === IS_PUBLIC_KEY ? meta.isPublic : undefined,
  } as unknown as Reflector);
const ctx = (user: any) =>
  ({ getHandler: () => null, getClass: () => null, switchToHttp: () => ({ getRequest: () => ({ user }) }) }) as unknown as ExecutionContext;
const allows = (user: any, meta: { permissions?: string[]; clientAccess?: boolean; isPublic?: boolean }) => {
  try {
    return guardFor(meta).canActivate(ctx(user)) === true;
  } catch (error) {
    if (error instanceof ForbiddenException) return false;
    throw error;
  }
};

describe('Phase 6.1 F-S4: CLIENT allowlist in the catalogue', () => {
  it('lists only catalogue permissions, and no staff permission', () => {
    expect([...CLIENT_ROLE_ALLOWED_PERMISSIONS]).toEqual(['VIEW_DASHBOARD']);
    for (const p of CLIENT_ROLE_ALLOWED_PERMISSIONS) expect(KNOWN_PERMISSIONS).toContain(p);
    for (const p of ['MANAGE_USERS', 'VIEW_CLIENTS', 'MANAGE_CLIENTS', 'MANAGE_CLIENT_PORTAL', 'VIEW_FINANCIAL_REPORTS', 'REVEAL_CREDENTIALS', 'MANAGE_ROLES']) {
      expect(isClientRoleAllowedPermission(p)).toBe(false);
    }
    expect(isClientRoleAllowedPermission('view_dashboard')).toBe(true);
  });

  it('MANAGE_CLIENT_PORTAL is in the catalogue (new; granted to no role automatically)', () => {
    expect(KNOWN_PERMISSIONS).toContain('MANAGE_CLIENT_PORTAL');
  });
});

describe('Phase 6.1 F-S4: PermissionsGuard', () => {
  const client = authed(CLIENT);

  it('CLIENT holding a staff permission is denied the staff route', () => {
    for (const p of ['MANAGE_USERS', 'VIEW_FINANCIAL_REPORTS', 'MANAGE_CLIENTS', 'VIEW_INVOICES']) {
      expect(allows(client, { permissions: [p] })).toBe(false);
    }
    // Even a permission the allowlist keeps does not open an unmarked staff route
    expect(allows(client, { permissions: ['VIEW_DASHBOARD'] })).toBe(false);
  });

  it('CLIENT passes @ClientAccess() routes without holding their permission', () => {
    expect(allows(client, { permissions: ['VIEW_CLIENTS'], clientAccess: true })).toBe(true);
    expect(allows(client, { permissions: ['MANAGE_CLIENTS'], clientAccess: true })).toBe(true);
    expect(allows(authed(role(7, 'CLIENT', [])), { permissions: ['VIEW_TASKS'], clientAccess: true })).toBe(true);
  });

  it('routes without @Permissions and public routes keep their existing behaviour for a CLIENT', () => {
    expect(allows(client, {})).toBe(true);
    expect(allows(client, { permissions: [] })).toBe(true);
    expect(allows(client, { permissions: ['MANAGE_USERS'], isPublic: true })).toBe(true);
  });

  it('CLIENT with an unexpected is_superuser flag gets no bypass', () => {
    const flagged = { ...authed(CLIENT), is_superuser: true };
    expect(isSuperAdmin(flagged)).toBe(false);
    expect(allows(flagged, { permissions: ['MANAGE_USERS'] })).toBe(false);
    expect(allows(flagged, { permissions: ['VIEW_CLIENTS'], clientAccess: true })).toBe(true);
  });

  it('a deleted CLIENT role is not a CLIENT user and gets nothing', () => {
    const deletedClient = authed(role(7, 'CLIENT', ['MANAGE_USERS'], new Date('2026-01-01')));
    expect(allows(deletedClient, { permissions: ['MANAGE_USERS'] })).toBe(false);
    expect(allows(deletedClient, { permissions: ['VIEW_CLIENTS'], clientAccess: true })).toBe(false);
  });

  it('staff super admins keep the bypass (flag or active SUPER_ADMIN role)', () => {
    expect(allows(authed(SUPER), { permissions: ['MANAGE_USERS'] })).toBe(true);
    expect(allows({ ...authed(ADMIN), is_superuser: true }, { permissions: ['MANAGE_SETTINGS'] })).toBe(true);
    expect(allows({ id: 1, is_superuser: true, role: null }, { permissions: ['MANAGE_SETTINGS'] })).toBe(true);
  });

  it('a secondary CLIENT role on a staff account is ignored: staff access preserved, no portal-only opening', () => {
    const staff = authed(PM, CLIENT);
    expect(allows(staff, { permissions: ['MANAGE_PROJECTS'] })).toBe(true);
    expect(allows(staff, { permissions: ['MANAGE_USERS'] })).toBe(false);
    // @ClientAccess does not open a route to staff without the permission
    expect(allows(staff, { permissions: ['MANAGE_USERS'], clientAccess: true })).toBe(false);
    expect(getEffectiveAccess(staff).effective_permissions).toEqual(['MANAGE_PROJECTS', 'VIEW_PROJECTS']);
  });

  it('a staff secondary role on a CLIENT account is ignored and denied', () => {
    const clientWithStaff = authed(role(7, 'CLIENT', []), ADMIN, SUPER);
    expect(clientWithStaff.roles.map((r: any) => r.name)).toEqual(['CLIENT']);
    expect(isSuperAdmin(clientWithStaff)).toBe(false);
    expect(allows(clientWithStaff, { permissions: ['MANAGE_USERS'] })).toBe(false);
    expect(allows(clientWithStaff, { permissions: ['VIEW_INVOICES'] })).toBe(false);
    expect(getActiveRolePermissions(clientWithStaff)).toEqual([]);
  });
});

describe('Phase 6.1 F-S4: effective access and GET /users/me', () => {
  const account = (extra: any) => ({
    id: 40, name: 'C', username: 'c', email: 'c@x.test', is_superuser: false, deleted_at: null,
    created_at: new Date('2026-01-01'), department: null, client: null, ...extra,
  });
  const me = async (user: any) => {
    const prisma = { user: { findFirst: jest.fn(async () => user) } };
    return (await new UsersService(prisma as any).getMe({ id: user.id })) as any;
  };

  it('getEffectiveAccess gives a CLIENT only portal-safe permissions', () => {
    expect(getEffectiveAccess(authed(CLIENT))).toEqual({ is_super_admin: false, effective_permissions: ['VIEW_DASHBOARD'] });
  });

  it('/users/me for a CLIENT returns no staff permissions in effective_permissions or role_permissions', async () => {
    const body = await me(account({ role: CLIENT, user_roles: [{ role: CLIENT }, { role: ADMIN }] }));
    expect(body.is_super_admin).toBe(false);
    expect(body.is_superuser).toBe(false);
    expect(body.effective_permissions).toEqual(['VIEW_DASHBOARD']);
    expect(body.role_permissions).toEqual(['VIEW_DASHBOARD']);
    expect(JSON.stringify(body)).not.toMatch(/MANAGE_USERS|VIEW_FINANCIAL_REPORTS|REVEAL_CREDENTIALS|MANAGE_CLIENTS/);
  });

  it('/users/me for a CLIENT with an unexpected is_superuser flag is not a super admin', async () => {
    const body = await me(account({ role: CLIENT, is_superuser: true }));
    expect(body.is_super_admin).toBe(false);
    expect(body.is_superuser).toBe(false);
    expect(body.effective_permissions).toEqual(['VIEW_DASHBOARD']);
  });

  it('/users/me for staff is unchanged (role_permissions as stored, effective from every active role)', async () => {
    const staff = account({ role: PM, user_roles: [{ role: PM }, { role: ADMIN }] });
    const expectedRolePermissions = formatUserResponse(attachActiveRoles(account({ role: PM, user_roles: [{ role: PM }, { role: ADMIN }] }))).role_permissions;
    const body = await me(staff);
    expect(body.role_permissions).toEqual(expectedRolePermissions);
    expect(body.effective_permissions.sort()).toEqual(['MANAGE_PROJECTS', 'MANAGE_USERS', 'VIEW_INVOICES', 'VIEW_PROJECTS']);
    const superBody = await me(account({ role: SUPER, is_superuser: true }));
    expect(superBody.is_super_admin).toBe(true);
    expect(superBody.is_superuser).toBe(true);
  });
});

describe('Phase 6.1 F-S4: JwtStrategy never authenticates a CLIENT as superuser', () => {
  const strategy = (user: any) => new JwtStrategy({ get: () => 'test-secret' } as any, { user: { findFirst: jest.fn(async () => user) } } as any);

  it('clears is_superuser on CLIENT users only', async () => {
    const client: any = await strategy({ id: 40, is_active: true, status: 'active', is_superuser: true, role: CLIENT, user_roles: [{ role: CLIENT }] }).validate({ sub: 40 });
    expect(client.is_superuser).toBe(false);
    const staff: any = await strategy({ id: 1, is_active: true, status: 'active', is_superuser: true, role: ADMIN, user_roles: [{ role: ADMIN }] }).validate({ sub: 1 });
    expect(staff.is_superuser).toBe(true);
  });
});

describe('Phase 6.1 F-S4: RolesService refuses staff permissions on the CLIENT role', () => {
  const superAdmin = { id: 10, is_superuser: false, role: SUPER };
  const build = (roles: any[]) => {
    const prisma: any = {
      role: {
        findFirst: jest.fn(async ({ where }: any) => roles.find((r) => (where.id === undefined || r.id === where.id) && (where.name === undefined || r.name === where.name) && (where.deleted_at === undefined || r.deleted_at === where.deleted_at)) ?? null),
        create: jest.fn(async ({ data }: any) => ({ id: 99, deleted_at: null, ...data })),
        update: jest.fn(async ({ where, data }: any) => ({ ...roles.find((r) => r.id === where.id), ...data })),
      },
      user: { count: jest.fn(async () => 0) },
    };
    return { service: new RolesService(prisma), prisma };
  };

  it('create: CLIENT with a staff permission is 400 and nothing is written', async () => {
    const { service, prisma } = build([]);
    await expect(service.create({ name: 'CLIENT', permissions: ['VIEW_DASHBOARD', 'MANAGE_USERS'] }, superAdmin)).rejects.toThrow(BadRequestException);
    await expect(service.create({ name: 'client', permissions: ['VIEW_CLIENTS'] }, superAdmin)).rejects.toThrow(/cannot hold staff permissions: VIEW_CLIENTS/);
    expect(prisma.role.create).not.toHaveBeenCalled();
  });

  it('create: CLIENT with only allowed permissions still works; other roles are unaffected', async () => {
    const { service } = build([]);
    await expect(service.create({ name: 'CLIENT', permissions: ['VIEW_DASHBOARD'] }, superAdmin)).resolves.toMatchObject({ created: true });
    await expect(service.create({ name: 'CUSTOM_SALES', permissions: ['VIEW_CLIENTS', 'MANAGE_CLIENT_PORTAL'] }, superAdmin)).resolves.toMatchObject({ created: true });
  });

  it('update: CLIENT role with a staff permission is 400 and nothing is written', async () => {
    const { service, prisma } = build([role(7, 'CLIENT', ['VIEW_DASHBOARD'])]);
    await expect(service.update(7, { permissions: ['VIEW_DASHBOARD', 'VIEW_FINANCIAL_REPORTS'] }, superAdmin)).rejects.toThrow(BadRequestException);
    expect(prisma.role.update).not.toHaveBeenCalled();
  });

  it('update: CLIENT role with allowed permissions, or a description only, still works', async () => {
    const { service, prisma } = build([role(7, 'CLIENT', ['VIEW_DASHBOARD'])]);
    await expect(service.update(7, { permissions: [] }, superAdmin)).resolves.toMatchObject({ permissions: [] });
    await expect(service.update(7, { description: 'Portal' }, superAdmin)).resolves.toMatchObject({ description: 'Portal' });
    expect(prisma.role.update).toHaveBeenCalledTimes(2);
  });

  it('update: staff roles keep accepting staff permissions', async () => {
    const { service } = build([role(3, 'CUSTOM', [])]);
    await expect(service.update(3, { permissions: ['MANAGE_USERS', 'MANAGE_CLIENT_PORTAL'] }, superAdmin)).resolves.toMatchObject({ permissions: ['MANAGE_USERS', 'MANAGE_CLIENT_PORTAL'] });
  });
});
