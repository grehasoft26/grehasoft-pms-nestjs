// The installed @nestjs/jwt is published as ESM, which this Jest setup does not transform.
const signedPayloads: any[] = [];
jest.mock('@nestjs/jwt', () => ({
  JwtService: class {
    sign(payload: any) {
      signedPayloads.push(payload);
      return `token-for-${payload.sub}`;
    }
    verify() {
      return { sub: 20 };
    }
  },
}));

import { UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { PermissionsGuard } from '../guards/permissions.guard';
import { JwtStrategy } from '../guards/jwt.strategy';
import { PERMISSIONS_KEY } from '../decorators/permissions.decorator';
import { CLIENT_ACCESS_KEY } from '../decorators/client-access.decorator';
import { AuthService } from '../../modules/auth/auth.service';
import { UsersService } from '../../modules/users/users.service';
import { PasswordUtil } from './password.util';
import { KNOWN_PERMISSIONS } from './permission-catalog';
import {
  DEACTIVATED_ROLE_MESSAGE,
  USER_ROLES_INCLUDE,
  attachActiveRoles,
  getActiveRolePermissions,
  getActiveRoles,
  getEffectiveAccess,
  hasAnyRole,
  hasRole,
  isClientUser,
  isSuperAdmin,
  isTeamMemberOnly,
} from './role-access.util';

/**
 * Multi-role (Phase 2): one place resolves a user's active roles. Permissions are the union over
 * active roles; SUPER_ADMIN counts as a secondary role; deleted secondary roles grant nothing; a
 * deleted primary role is still refused; CLIENT is exclusive and only honoured as the primary role.
 */
const DELETED = new Date('2026-09-01T00:00:00.000Z');
const r = (id: number, name: string, permissions: unknown = [], deleted_at: Date | null = null) => ({ id, name, permissions, deleted_at });
const SUPER = r(1, 'SUPER_ADMIN', []);
const ADMIN = r(2, 'ADMIN', ['MANAGE_USERS', 'VIEW_REPORTS']);
const PM = r(3, 'PROJECT_MANAGER', ['MANAGE_PROJECTS', 'VIEW_PROJECTS', 'VIEW_TASKS']);
const TM = r(4, 'TEAM_MEMBER', ['VIEW_TASKS', 'VIEW_PROJECTS']);
const SALES = r(5, 'SALES_MANAGER', ['MANAGE_LEADS', 'VIEW_LEADS']);
const SEO = r(6, 'SEO_MANAGER', ['MANAGE_SEO', 'VIEW_SEO_DASHBOARD']);
const CLIENT = r(7, 'CLIENT', ['VIEW_INVOICES']);
const deleted = (role: ReturnType<typeof r>) => ({ ...role, deleted_at: DELETED });

/** A user as the database returns it with USER_ROLES_INCLUDE: primary `role` + every user_roles row */
const dbUser = (primary: any, ...secondaries: any[]) => ({
  id: 20, username: 'multi', email: 'm@x.test', is_superuser: false, is_active: true, status: 'active', deleted_at: null,
  created_at: new Date('2026-01-01'), department: null, client: null,
  role_id: primary?.id ?? null,
  role: primary,
  user_roles: [primary, ...secondaries].filter(Boolean).map((role: any) => ({ user_id: 20, role_id: role.id, role })),
});
const authenticated = (primary: any, ...secondaries: any[]) => attachActiveRoles(dbUser(primary, ...secondaries));
const names = (user: any) => getActiveRoles(user).map((role) => role.name);

const guardAllows = (user: any, permission: string, clientAccess = false) => {
  const reflector = {
    getAllAndOverride: (key: string) => (key === PERMISSIONS_KEY ? [permission] : key === CLIENT_ACCESS_KEY ? clientAccess : undefined),
  } as unknown as Reflector;
  const ctx = { getHandler: () => undefined, getClass: () => undefined, switchToHttp: () => ({ getRequest: () => ({ user }) }) } as any;
  try {
    return new PermissionsGuard(reflector).canActivate(ctx);
  } catch {
    return false;
  }
};

describe('role resolution (getActiveRoles / attachActiveRoles)', () => {
  it('primary first, then active secondaries in assignment order, without duplicates', () => {
    const user = authenticated(PM, TM, SALES);
    expect(names(user)).toEqual(['PROJECT_MANAGER', 'TEAM_MEMBER', 'SALES_MANAGER']);
    expect(user.roles.map((role: any) => role.name)).toEqual(['PROJECT_MANAGER', 'TEAM_MEMBER', 'SALES_MANAGER']);
    expect(user.role).toBe(PM); // the primary role is untouched
    expect('user_roles' in user).toBe(false); // one source for authorization code
  });

  it('deleted secondary roles are dropped', () => {
    expect(names(authenticated(PM, deleted(ADMIN), TM))).toEqual(['PROJECT_MANAGER', 'TEAM_MEMBER']);
  });

  it('without an active primary role, secondary roles grant nothing', () => {
    expect(names(authenticated(null, ADMIN))).toEqual([]);
    expect(names(authenticated(deleted(PM), ADMIN))).toEqual([]);
  });

  it('CLIENT is exclusive: a CLIENT primary ignores other roles; a CLIENT secondary on staff is ignored', () => {
    expect(names(authenticated(CLIENT, ADMIN, SUPER))).toEqual(['CLIENT']);
    expect(names(authenticated(PM, CLIENT))).toEqual(['PROJECT_MANAGER']);
  });

  it('users loaded without user_roles (single-role code paths) are judged by the primary role alone', () => {
    expect(names({ role: PM })).toEqual(['PROJECT_MANAGER']);
    expect(attachActiveRoles({ role: TM } as any).roles).toEqual([TM]);
    expect(attachActiveRoles({ role: deleted(TM) } as any).roles).toEqual([]);
  });
});

describe('permissions: union across active roles', () => {
  it('getActiveRolePermissions is the de-duplicated union, primary role first', () => {
    expect(getActiveRolePermissions(authenticated(PM, TM, SALES))).toEqual([
      'MANAGE_PROJECTS', 'VIEW_PROJECTS', 'VIEW_TASKS', 'MANAGE_LEADS', 'VIEW_LEADS',
    ]);
  });

  it('PermissionsGuard allows a permission held by any active role, and nothing else', () => {
    const user = authenticated(SALES, SEO);
    expect(guardAllows(user, 'MANAGE_LEADS')).toBe(true);
    expect(guardAllows(user, 'MANAGE_SEO')).toBe(true);
    expect(guardAllows(user, 'MANAGE_USERS')).toBe(false);
  });

  it('a deleted secondary role grants nothing (permissions or super admin)', () => {
    const user = authenticated(TM, deleted(ADMIN), deleted(SUPER));
    expect(guardAllows(user, 'MANAGE_USERS')).toBe(false);
    expect(isSuperAdmin(user)).toBe(false);
    expect(getEffectiveAccess(user)).toEqual({ is_super_admin: false, effective_permissions: ['VIEW_TASKS', 'VIEW_PROJECTS'] });
  });

  it('malformed permissions on one role do not affect the others', () => {
    expect(getActiveRolePermissions(authenticated(r(8, 'X', 'NOT_AN_ARRAY'), TM))).toEqual(['VIEW_TASKS', 'VIEW_PROJECTS']);
  });

  it('getEffectiveAccess matches PermissionsGuard for every catalog permission (multi-role users)', () => {
    const users = [
      authenticated(PM, TM), authenticated(SALES, SEO), authenticated(TM, deleted(ADMIN)),
      authenticated(TM, SUPER), authenticated(CLIENT, ADMIN), authenticated(PM, CLIENT), authenticated(null, ADMIN),
    ];
    for (const user of users) {
      const { effective_permissions } = getEffectiveAccess(user);
      for (const permission of KNOWN_PERMISSIONS) {
        expect({ user: names(user), permission, allowed: guardAllows(user, permission) }).toEqual({
          user: names(user), permission, allowed: effective_permissions.includes(permission),
        });
      }
    }
  });
});

describe('super admin across roles', () => {
  it('an active secondary SUPER_ADMIN role makes the user a super admin', () => {
    const user = authenticated(TM, SUPER);
    expect(isSuperAdmin(user)).toBe(true);
    expect(guardAllows(user, 'MANAGE_ROLES')).toBe(true);
    expect(getEffectiveAccess(user)).toEqual({ is_super_admin: true, effective_permissions: [...KNOWN_PERMISSIONS] });
  });

  it('a SUPER_ADMIN secondary does not count for a CLIENT user or without an active primary role', () => {
    expect(isSuperAdmin(authenticated(CLIENT, SUPER))).toBe(false);
    expect(isSuperAdmin(authenticated(null, SUPER))).toBe(false);
  });

  it('is_superuser still passes regardless of roles', () => {
    expect(isSuperAdmin({ is_superuser: true, role: null, roles: [] })).toBe(true);
  });
});

describe('role-name helpers', () => {
  it('hasRole / hasAnyRole look at every active role, case-insensitively', () => {
    const user = authenticated(SALES, SEO, deleted(ADMIN));
    expect(hasRole(user, 'SEO_MANAGER')).toBe(true);
    expect(hasRole(user, 'seo_manager')).toBe(true);
    expect(hasRole(user, 'ADMIN')).toBe(false); // deleted secondary
    expect(hasRole(user, '')).toBe(false);
    expect(hasAnyRole(user, ['ADMIN', 'SALES_MANAGER'])).toBe(true);
    expect(hasAnyRole(user, ['ADMIN', 'PROJECT_MANAGER'])).toBe(false);
    expect(hasAnyRole(user, [])).toBe(false);
  });

  it('isClientUser: only an active CLIENT primary role', () => {
    expect(isClientUser(authenticated(CLIENT))).toBe(true);
    expect(isClientUser(authenticated(CLIENT, ADMIN))).toBe(true);
    expect(isClientUser(authenticated(PM, CLIENT))).toBe(false);
    expect(isClientUser({ role: deleted(CLIENT) })).toBe(false);
    expect(isClientUser({ role: null })).toBe(false);
  });

  it('isTeamMemberOnly: TEAM_MEMBER and no other active role', () => {
    expect(isTeamMemberOnly(authenticated(TM))).toBe(true);
    expect(isTeamMemberOnly(authenticated(TM, deleted(PM)))).toBe(true);
    expect(isTeamMemberOnly(authenticated(PM, TM))).toBe(false);
    expect(isTeamMemberOnly(authenticated(TM, SALES))).toBe(false);
    expect(isTeamMemberOnly(authenticated(PM))).toBe(false);
    expect(isTeamMemberOnly(authenticated(null))).toBe(false);
    expect(isTeamMemberOnly({ role: TM })).toBe(true); // single-role user loaded without user_roles
  });
});

describe('CLIENT on PermissionsGuard', () => {
  it('a CLIENT user passes only @ClientAccess routes, as before', () => {
    const client = authenticated(CLIENT);
    expect(guardAllows(client, 'MANAGE_USERS', true)).toBe(true);
    expect(guardAllows(client, 'MANAGE_USERS', false)).toBe(false);
    // RBAC Phase 6.1 (F-S4): a staff permission on the CLIENT role (VIEW_INVOICES here) no longer opens
    // an unmarked staff route; it used to pass as "its own role permission"
    expect(guardAllows(client, 'VIEW_INVOICES', false)).toBe(false);
  });

  it("a CLIENT's stray staff role grants nothing; a staff user's stray CLIENT role does not open @ClientAccess", () => {
    expect(guardAllows(authenticated(CLIENT, ADMIN), 'MANAGE_USERS', false)).toBe(false);
    expect(guardAllows(authenticated(PM, CLIENT), 'MANAGE_USERS', true)).toBe(false);
    expect(guardAllows(authenticated(PM, CLIENT), 'VIEW_INVOICES', false)).toBe(false);
  });
});

describe('authentication loads every role; the JWT payload is unchanged', () => {
  it('JwtStrategy loads user_roles, refuses a deleted primary role, attaches user.roles', async () => {
    const findFirst = jest.fn();
    const strategy = new JwtStrategy({ get: () => 'test-secret' } as any, { user: { findFirst } } as any);

    const user = dbUser(PM, TM, deleted(ADMIN));
    findFirst.mockResolvedValueOnce(user);
    const result: any = await strategy.validate({ sub: 20 });
    expect(findFirst.mock.calls[0][0].include).toMatchObject(USER_ROLES_INCLUDE);
    expect(result).toBe(user);
    expect(result.role).toBe(PM);
    expect(result.roles.map((role: any) => role.name)).toEqual(['PROJECT_MANAGER', 'TEAM_MEMBER']);

    // An active secondary role does not rescue a deleted primary role
    findFirst.mockResolvedValueOnce(dbUser(deleted(PM), ADMIN));
    const error = await strategy.validate({ sub: 20 }).catch((e) => e);
    expect(error).toBeInstanceOf(UnauthorizedException);
    expect(error.message).toBe(DEACTIVATED_ROLE_MESSAGE);

    // is_superuser keeps access with the deleted primary removed; secondaries grant nothing extra
    findFirst.mockResolvedValueOnce({ ...dbUser(deleted(PM), ADMIN), is_superuser: true });
    const superuser: any = await strategy.validate({ sub: 20 });
    expect(superuser.role).toBeNull();
    expect(superuser.roles).toEqual([]);
    expect(isSuperAdmin(superuser)).toBe(true);
  });

  // Refresh only checks the primary role before issuing a token (roles are resolved on every request),
  // so it keeps its existing query
  it('login loads user_roles; login and refresh keep the deleted-primary rule and sign only sub/username/email', async () => {
    const password = await PasswordUtil.hashPassword('secret-pass');
    const findFirst = jest.fn();
    const auth = new AuthService({ user: { findFirst, update: jest.fn() } } as any, new (JwtService as any)());
    signedPayloads.length = 0;

    findFirst.mockResolvedValueOnce({ ...dbUser(PM, SUPER), password });
    await auth.login({ username: 'multi', password: 'secret-pass' });
    expect(findFirst.mock.calls[0][0].include).toMatchObject(USER_ROLES_INCLUDE);

    findFirst.mockResolvedValueOnce(dbUser(PM, SUPER));
    await auth.refreshToken('refresh-token');
    expect(findFirst.mock.calls[1][0].include).toEqual({ role: true });

    expect(signedPayloads.length).toBe(3); // access + refresh at login, access at refresh
    for (const payload of signedPayloads) expect(Object.keys(payload).sort()).toEqual(['email', 'sub', 'username']);

    findFirst.mockResolvedValueOnce({ ...dbUser(deleted(PM), ADMIN), password });
    await expect(auth.login({ username: 'multi', password: 'secret-pass' })).rejects.toThrow(DEACTIVATED_ROLE_MESSAGE);
    findFirst.mockResolvedValueOnce(dbUser(deleted(PM), ADMIN));
    await expect(auth.refreshToken('refresh-token')).rejects.toThrow(UnauthorizedException);
  });
});

describe('GET /users/me effective access (multi-role)', () => {
  const me = async (user: any) => {
    const findFirst = jest.fn(async () => user);
    const body: any = await new UsersService({ user: { findFirst } } as any).getMe({ id: 20 });
    return { body, include: (findFirst.mock.calls[0] as any[])[0].include };
  };

  // Phase 4: role_permissions became the union of the active roles (it was the primary role's in Phase 2)
  it('effective_permissions and role_permissions are the union; role / role_name stay the primary role', async () => {
    const { body, include } = await me(dbUser(SALES, SEO, deleted(ADMIN)));
    expect(include).toMatchObject(USER_ROLES_INCLUDE);
    expect(body.is_super_admin).toBe(false);
    expect(body.effective_permissions).toEqual(['MANAGE_LEADS', 'VIEW_LEADS', 'MANAGE_SEO', 'VIEW_SEO_DASHBOARD']);
    expect(body.role).toBe(SALES.id);
    expect(body.role_name).toBe('SALES_MANAGER');
    expect(body.roles).toEqual([SALES.id, SEO.id]);
    expect(body.role_names).toEqual(['SALES_MANAGER', 'SEO_MANAGER']);
    expect(body.role_permissions).toEqual(['MANAGE_LEADS', 'VIEW_LEADS', 'MANAGE_SEO', 'VIEW_SEO_DASHBOARD']);
  });

  it('a secondary SUPER_ADMIN role is reported as super admin with every catalog permission', async () => {
    const { body } = await me(dbUser(TM, SUPER));
    expect(body).toMatchObject({ is_super_admin: true, role_name: 'TEAM_MEMBER' });
    expect(body.effective_permissions).toEqual([...KNOWN_PERMISSIONS]);
  });
});
