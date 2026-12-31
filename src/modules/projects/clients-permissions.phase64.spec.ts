import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PermissionsGuard } from '../../core/guards/permissions.guard';
import { attachActiveRoles } from '../../core/utils/role-access.util';
import { ClientsController } from './clients.controller';
import { ClientsService } from './clients.service';

/**
 * RBAC Phase 6.4: client access by effective permissions only (no role names).
 * - VIEW_CLIENTS: client read routes (list, details, stats, a client's projects), unchanged scope.
 * - VIEW_ALL_CLIENTS: the full client list (GET /clients?all=true, the client pickers) shows every
 *   client; without it staff get an empty picker list, as non-manager roles did before. It replaced
 *   the SUPER_ADMIN / SEO_MANAGER / PROJECT_MANAGER / SALES_MANAGER role-name list; it opens no route.
 * - MANAGE_CLIENTS: create / edit / delete. MANAGE_CLIENT_PORTAL: portal accounts and their details.
 * All four are independent. The real PermissionsGuard runs with ClientsController's metadata.
 */
const guard = new PermissionsGuard(new Reflector());
const allowed = (user: any, method: string) => {
  if (typeof (ClientsController.prototype as any)[method] !== 'function') throw new Error(`ClientsController.${method} does not exist`);
  const ctx: any = { getHandler: () => (ClientsController.prototype as any)[method], getClass: () => ClientsController, switchToHttp: () => ({ getRequest: () => ({ user }) }) };
  try {
    return guard.canActivate(ctx) === true;
  } catch (e) {
    if (e instanceof ForbiddenException) return false;
    throw e;
  }
};
let nextRoleId = 300;
const role = (name: string, permissions: string[], extra: any = {}) => ({ id: nextRoleId++, name, permissions, deleted_at: null, ...extra });
const user = (id: number, primary: any, secondary: any[] = [], extra: any = {}) =>
  attachActiveRoles({ id, role: primary, role_id: primary?.id, user_roles: secondary.map((r) => ({ role: r })), is_superuser: false, ...extra });

const portalUser = (id: number, extra: any = {}) => ({
  id, name: `Portal ${id}`, username: `portal${id}`, email: `portal${id}@client.example`, role_id: 7,
  is_active: true, last_login: new Date('2026-12-01T10:00:00Z'), deleted_at: null, client_id: 1, ...extra,
});
const clientRow = (id: number, portal_users: any[]) => ({
  id, name: `Contact ${id}`, email: `office${id}@client.example`, phone: '999', company_name: `Company ${id}`, gst_no: 'GST1',
  address: 'Street 1', status: 'active', deleted_at: null, created_at: new Date('2026-01-01'), updated_at: new Date('2026-02-01'), portal_users,
});
const ROWS = [clientRow(1, [portalUser(40)]), clientRow(2, []), clientRow(3, [portalUser(50, { is_active: false })])];
const service = () =>
  new ClientsService({
    client: {
      findMany: jest.fn(async ({ where }: any) => ROWS.filter((r) => where?.id === undefined || r.id === where.id)),
      count: jest.fn(async ({ where }: any) => ROWS.filter((r) => where?.id === undefined || r.id === where.id).length),
      findFirst: jest.fn(async ({ where }: any) =>
        where?.portal_users?.some?.id !== undefined
          ? ROWS.find((r) => r.portal_users.some((u) => u.id === where.portal_users.some.id) && (where.id === undefined || r.id === where.id)) ?? null
          : ROWS.find((r) => r.id === where?.id) ?? null,
      ),
    },
  } as any);
const pickerIds = async (u: any) => ((await service().findAll(u, { all: 'true' })) as any[]).map((c) => c.id).sort();
const pagedIds = async (u: any) => ((await service().findAll(u, {})) as any).results.map((c: any) => c.id).sort();
const PORTAL_DETAIL = /portal40@client\.example|"username"|"last_login"/;

const READ_ROUTES = ['findAll', 'findOne', 'getDashboardStats', 'getClientProjects'];
const WRITE_ROUTES = ['create', 'updatePut', 'update', 'remove', 'checkDuplicates'];
const PORTAL_ROUTES = [
  'createPortalAccount', 'editPortalUserUsername', 'resetPortalUserPassword', 'togglePortalUserStatus', 'deletePortalUser',
  'getPortalUserAudit', 'sendInvitation', 'resetPasswordByPath',
];
/** Every listed route must exist (a renamed handler fails the test instead of being skipped). */
const existing = (names: string[]) => {
  const missing = names.filter((m) => typeof (ClientsController.prototype as any)[m] !== 'function');
  if (missing.length) throw new Error(`ClientsController is missing ${missing.join(', ')}`);
  return names;
};

describe('RBAC Phase 6.4: client permissions', () => {
  it('the controller routes used below exist', () => {
    expect(existing(READ_ROUTES)).toHaveLength(4);
    expect(existing(WRITE_ROUTES)).toHaveLength(5);
    expect(existing(PORTAL_ROUTES)).toHaveLength(8);
  });

  it('VIEW_CLIENTS only: read routes; paged list and details unchanged; picker list empty; no portal details', async () => {
    const u = user(10, role('ACCOUNTS', ['VIEW_CLIENTS']));
    expect(existing(READ_ROUTES).every((m) => allowed(u, m))).toBe(true);
    expect(existing(WRITE_ROUTES).some((m) => allowed(u, m))).toBe(false);
    expect(existing(PORTAL_ROUTES).some((m) => allowed(u, m))).toBe(false);
    expect(await pagedIds(u)).toEqual([1, 2, 3]);
    expect(await pickerIds(u)).toEqual([]);
    expect(JSON.stringify(await service().findOne(1, u))).not.toMatch(PORTAL_DETAIL);
  });

  it('VIEW_CLIENTS + VIEW_ALL_CLIENTS: every client in the picker list; still read-only, no portal details', async () => {
    const u = user(11, role('PICKER', ['VIEW_CLIENTS', 'VIEW_ALL_CLIENTS']));
    expect(await pickerIds(u)).toEqual([1, 2, 3]);
    expect(existing(WRITE_ROUTES).some((m) => allowed(u, m))).toBe(false);
    expect(existing(PORTAL_ROUTES).some((m) => allowed(u, m))).toBe(false);
    expect(JSON.stringify(await service().findAll(u, {}))).not.toMatch(PORTAL_DETAIL);
  });

  it('VIEW_ALL_CLIENTS only: opens no client route', () => {
    const u = user(12, role('WIDEN_ONLY', ['VIEW_ALL_CLIENTS']));
    expect([...existing(READ_ROUTES), ...existing(WRITE_ROUTES), ...existing(PORTAL_ROUTES)].some((m) => allowed(u, m))).toBe(false);
  });

  it('MANAGE_CLIENTS does not imply VIEW_ALL_CLIENTS or MANAGE_CLIENT_PORTAL', async () => {
    const u = user(13, role('SALES_OPS', ['VIEW_CLIENTS', 'MANAGE_CLIENTS']));
    expect(existing(WRITE_ROUTES).every((m) => allowed(u, m))).toBe(true);
    expect(existing(PORTAL_ROUTES).some((m) => allowed(u, m))).toBe(false);
    expect(await pickerIds(u)).toEqual([]);
    expect(JSON.stringify(await service().findOne(1, u))).not.toMatch(PORTAL_DETAIL);
  });

  it('MANAGE_CLIENT_PORTAL: portal routes and portal details only; does not imply VIEW_ALL_CLIENTS or MANAGE_CLIENTS', async () => {
    const u = user(14, role('SUPPORT', ['VIEW_CLIENTS', 'MANAGE_CLIENT_PORTAL']));
    expect(existing(PORTAL_ROUTES).every((m) => allowed(u, m))).toBe(true);
    expect(existing(WRITE_ROUTES).some((m) => allowed(u, m))).toBe(false);
    expect(await pickerIds(u)).toEqual([]);
    expect(JSON.stringify(await service().findOne(1, u))).toMatch(PORTAL_DETAIL);
  });

  it('built-in manager role names alone no longer widen the picker; the same grant on a custom role does', async () => {
    for (const name of ['SEO_MANAGER', 'PROJECT_MANAGER', 'SALES_MANAGER', 'ADMIN']) {
      expect(await pickerIds(user(15, role(name, ['VIEW_CLIENTS'])))).toEqual([]);
      expect(await pickerIds(user(15, role(name, ['VIEW_CLIENTS', 'VIEW_ALL_CLIENTS'])))).toEqual([1, 2, 3]);
    }
    expect(await pickerIds(user(16, role('ACCOUNT_DIRECTOR', ['VIEW_CLIENTS', 'VIEW_ALL_CLIENTS'])))).toEqual([1, 2, 3]);
  });

  it('union across roles: VIEW_ALL_CLIENTS from a secondary role counts; deleted roles do not; removal applies next request', async () => {
    const base = role('ACCOUNTS', ['VIEW_CLIENTS']);
    const widen = role('CLIENT_OVERSIGHT', ['VIEW_ALL_CLIENTS']);
    expect(await pickerIds(user(17, base, [widen]))).toEqual([1, 2, 3]);
    expect(await pickerIds(user(17, widen, [base]))).toEqual([1, 2, 3]);
    expect(await pickerIds(user(17, base, [{ ...widen, deleted_at: new Date('2026-12-01') }]))).toEqual([]);
    expect(await pickerIds(user(17, base, [{ ...widen, permissions: [] }]))).toEqual([]);
  });

  it('super admins (role or is_superuser flag) keep the full list without stored permissions', async () => {
    expect(await pickerIds(user(1, role('SUPER_ADMIN', [])))).toEqual([1, 2, 3]);
    expect(await pickerIds(user(2, null, [], { is_superuser: true }))).toEqual([1, 2, 3]);
  });

  it('CLIENT isolation: own client only, never the full list, never staff routes, even with staff permissions or roles', async () => {
    const clientRole = role('CLIENT', ['VIEW_DASHBOARD', 'VIEW_CLIENTS', 'VIEW_ALL_CLIENTS', 'MANAGE_CLIENT_PORTAL']);
    for (const u of [
      user(40, clientRole, [], { client_id: 1 }),
      user(40, clientRole, [role('SALES_MANAGER', ['VIEW_CLIENTS', 'VIEW_ALL_CLIENTS', 'MANAGE_CLIENTS'])], { client_id: 1 }),
      user(40, clientRole, [], { client_id: 1, is_superuser: true }),
    ]) {
      expect(await pickerIds(u)).toEqual([1]);
      expect(await pagedIds(u)).toEqual([1]);
      expect(JSON.stringify(await service().findOne(1, u))).not.toMatch(PORTAL_DETAIL);
      await expect(service().findOne(2, u)).rejects.toThrow(ForbiddenException);
      expect(existing(PORTAL_ROUTES).some((m) => allowed(u, m))).toBe(false);
      expect(allowed(u, 'create')).toBe(false);
      // @ClientAccess read routes stay reachable (scoped by the service)
      expect(allowed(u, 'findAll')).toBe(true);
    }
  });
});
