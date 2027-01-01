import { KNOWN_PERMISSIONS, PERMISSION_CATEGORIES, PERMISSION_DEFINITIONS, isKnownPermission } from './permission-catalog';
import { attachActiveRoles, getEffectiveAccess, hasEffectivePermission } from './role-access.util';
import { RolesService } from '../../modules/roles/roles.service';

/**
 * RBAC Phase 6.4: the new permissions are ordinary catalogue entries, so the existing Role Management
 * UI receives them from GET /api/v1/permissions (RolesService.getPermissionCatalog) and roles can store
 * them through the existing role API, with the existing delegation rules. No role receives them
 * automatically (grants: prisma/production/rbac-phase64-permission-grants).
 */
const NEW_PERMISSIONS = {
  VIEW_ALL_LEADS: 'Clients & Sales',
  VIEW_ALL_CLIENTS: 'Clients & Sales',
  MANAGE_ALL_PROJECT_TASKS: 'Projects & Tasks',
  MODERATE_TASK_COMMENTS: 'Projects & Tasks',
  MODERATE_TASK_FILES: 'Projects & Tasks',
  REVIEW_TASKS: 'Projects & Tasks',
} as const;
const role = (id: number, name: string, permissions: string[]) => ({ id, name, permissions, deleted_at: null });
const user = (id: number, primary: any, ...secondary: any[]) =>
  attachActiveRoles({ id, role: primary, role_id: primary?.id, user_roles: [primary, ...secondary].map((r) => ({ role: r })), is_superuser: false });

describe('RBAC Phase 6.4: permission catalogue', () => {
  it('each new permission exists once, in an existing category, with a label and a description', () => {
    for (const [id, category] of Object.entries(NEW_PERMISSIONS)) {
      const defs = PERMISSION_DEFINITIONS.filter((p) => p.id === id);
      expect(defs).toHaveLength(1);
      expect(defs[0].category).toBe(category);
      expect((PERMISSION_CATEGORIES as readonly string[]).includes(defs[0].category)).toBe(true);
      expect(defs[0].label.length).toBeGreaterThan(5);
      expect(defs[0].description.length).toBeGreaterThan(30);
      expect(isKnownPermission(id)).toBe(true);
    }
    // 52 after Phase 6.4; 53 since RBAC Phase 6.7 added VIEW_INFRASTRUCTURE; 54 since Holidays added MANAGE_HOLIDAYS; 55 since Leave added MANAGE_LEAVE
    expect(KNOWN_PERMISSIONS).toHaveLength(55);
  });

  it('GET /permissions (getPermissionCatalog) returns them; assignable follows the existing delegation rule', () => {
    const svc = new RolesService({} as any);
    const superCatalog = svc.getPermissionCatalog(user(1, role(1, 'SUPER_ADMIN', [])));
    const byId = new Map(superCatalog.permissions.map((p) => [p.id, p]));
    for (const id of Object.keys(NEW_PERMISSIONS)) expect(byId.get(id)).toMatchObject({ id, assignable: true });

    // A non-super-admin role manager may grant only what they hold
    const manager = user(2, role(2, 'ROLE_DESK', ['MANAGE_ROLES', 'VIEW_ALL_LEADS']));
    const managerCatalog = new Map(svc.getPermissionCatalog(manager).permissions.map((p) => [p.id, p.assignable]));
    expect(managerCatalog.get('VIEW_ALL_LEADS')).toBe(true);
    expect(managerCatalog.get('VIEW_ALL_CLIENTS')).toBe(false);
    expect(managerCatalog.get('REVIEW_TASKS')).toBe(false);
  });

  it('a custom role can be created and edited with the new permissions (existing role API validation)', async () => {
    const store: any[] = [];
    const prisma: any = {
      role: {
        findFirst: jest.fn(async ({ where }: any) => store.find((r) => (where.id === undefined || r.id === where.id) && (where.name === undefined || r.name === where.name)) ?? null),
        create: jest.fn(async ({ data }: any) => {
          const row = { id: 50, deleted_at: null, ...data };
          store.push(row);
          return row;
        }),
        update: jest.fn(async ({ where, data }: any) => Object.assign(store.find((r) => r.id === where.id), data)),
      },
    };
    const svc = new RolesService(prisma);
    const superUser = user(1, role(1, 'SUPER_ADMIN', []));
    const created = await svc.create({ name: 'delivery lead', permissions: ['VIEW_TASKS', 'MANAGE_ALL_PROJECT_TASKS', 'REVIEW_TASKS'] }, superUser);
    expect(created.data).toMatchObject({ name: 'DELIVERY_LEAD', permissions: ['VIEW_TASKS', 'MANAGE_ALL_PROJECT_TASKS', 'REVIEW_TASKS'] });
    const updated: any = await svc.update(50, { permissions: ['VIEW_TASKS', 'MODERATE_TASK_COMMENTS', 'MODERATE_TASK_FILES', 'VIEW_ALL_CLIENTS', 'VIEW_ALL_LEADS'] }, superUser);
    expect(updated.permissions).toEqual(['VIEW_TASKS', 'MODERATE_TASK_COMMENTS', 'MODERATE_TASK_FILES', 'VIEW_ALL_CLIENTS', 'VIEW_ALL_LEADS']);
    // The CLIENT role still refuses staff permissions, new ones included
    store.push({ id: 7, name: 'CLIENT', permissions: ['VIEW_DASHBOARD'], deleted_at: null });
    await expect(svc.update(7, { permissions: ['VIEW_DASHBOARD', 'VIEW_ALL_CLIENTS'] }, superUser)).rejects.toThrow(/CLIENT role cannot hold staff permissions/);
  });

  it('super admins get them in effective_permissions (GET /users/me); other users only from their roles', () => {
    const sa = getEffectiveAccess(user(1, role(1, 'SUPER_ADMIN', [])));
    for (const id of Object.keys(NEW_PERMISSIONS)) expect(sa.effective_permissions).toContain(id);
    const staff = getEffectiveAccess(user(3, role(3, 'TEAM_MEMBER', ['VIEW_TASKS']), role(4, 'DELIVERY_LEAD', ['REVIEW_TASKS'])));
    expect(staff.effective_permissions.sort()).toEqual(['REVIEW_TASKS', 'VIEW_TASKS']);
  });

  it('no built-in role holds a new permission automatically: a built-in role name grants nothing', () => {
    for (const name of ['ADMIN', 'PROJECT_MANAGER', 'SALES_MANAGER', 'SEO_MANAGER', 'SEO_EXECUTIVE', 'SALES_EXECUTIVE', 'TEAM_MEMBER']) {
      const u = user(5, role(5, name, []));
      for (const id of Object.keys(NEW_PERMISSIONS)) expect(hasEffectivePermission(u, id)).toBe(false);
    }
  });

  it('hasEffectivePermission: super-admin bypass, union of active roles, never for CLIENT users', () => {
    expect(hasEffectivePermission(user(1, role(1, 'SUPER_ADMIN', [])), 'REVIEW_TASKS')).toBe(true);
    expect(hasEffectivePermission({ id: 2, is_superuser: true, role: null } as any, 'REVIEW_TASKS')).toBe(true);
    expect(hasEffectivePermission(user(3, role(3, 'A', []), role(4, 'B', ['review_tasks'])), 'REVIEW_TASKS')).toBe(true);
    expect(hasEffectivePermission(user(3, role(3, 'A', []), { ...role(4, 'B', ['REVIEW_TASKS']), deleted_at: new Date() }), 'REVIEW_TASKS')).toBe(false);
    const client = { ...user(9, role(7, 'CLIENT', ['VIEW_DASHBOARD', 'VIEW_ALL_CLIENTS'])), client_id: 1 };
    expect(hasEffectivePermission(client, 'VIEW_ALL_CLIENTS')).toBe(false);
    expect(hasEffectivePermission({ ...client, is_superuser: true }, 'VIEW_ALL_CLIENTS')).toBe(false);
    expect(hasEffectivePermission(null, 'REVIEW_TASKS')).toBe(false);
    expect(hasEffectivePermission(user(3, role(3, 'A', ['REVIEW_TASKS'])), '')).toBe(false);
  });
});
