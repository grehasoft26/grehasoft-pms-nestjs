import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PermissionsGuard } from '../../core/guards/permissions.guard';
import { attachActiveRoles } from '../../core/utils/role-access.util';
import { LeadsController } from './leads.controller';
import { LeadAssignmentsController } from './lead-assignments.controller';
import { LeadFollowupsController } from './lead-followups.controller';
import { LeadsService, canSeeAllLeads, leadVisibilityWhere } from './leads.service';
import { LeadAssignmentsService } from './lead-assignments.service';
import { LeadFollowupsService } from './lead-followups.service';

/**
 * RBAC Phase 6.4: lead access is decided by effective permissions only (no role names).
 * - VIEW_LEADS: lead routes (read) within the created-or-assigned scope (Phase 6.3).
 * - MANAGE_LEADS: write routes, within the same scope.
 * - VIEW_ALL_LEADS: widens that scope to every lead, wherever the user can already read leads
 *   (lead routes, proposal lead picker). It grants no route and no write by itself.
 * The real PermissionsGuard runs with each controller's real @Permissions metadata; the services run
 * against an in-memory Prisma stand-in.
 */
const guard = new PermissionsGuard(new Reflector());
const allowed = (user: any, Ctrl: any, method: string) => {
  if (typeof Ctrl.prototype[method] !== 'function') throw new Error(`${Ctrl.name}.${method} does not exist`);
  const ctx: any = { getHandler: () => Ctrl.prototype[method], getClass: () => Ctrl, switchToHttp: () => ({ getRequest: () => ({ user }) }) };
  try {
    return guard.canActivate(ctx) === true;
  } catch (e) {
    if (e instanceof ForbiddenException) return false;
    throw e;
  }
};

let nextRoleId = 100;
const role = (name: string, permissions: string[], extra: any = {}) => ({ id: nextRoleId++, name, permissions, deleted_at: null, ...extra });
/** A signed-in user as JwtStrategy builds it (primary role + active secondary roles). */
const user = (id: number, primary: any, secondary: any[] = [], extra: any = {}) =>
  attachActiveRoles({ id, role: primary, role_id: primary?.id, user_roles: secondary.map((r) => ({ role: r })), is_superuser: false, ...extra });

const lead = (id: number, created_by_id: number | null, extra: any = {}) => ({
  id, name: `Lead ${id}`, email: `l${id}@example.com`, phone: '1', source: 'Website', status: 'new', client_id: null,
  converted_project_id: null, company_name: `Company ${id}`, service_required: [], documents_given: [], login_credentials: [],
  created_by_id, created_at: new Date('2026-12-01'), updated_at: new Date('2026-12-01'), deleted_at: null, ...extra,
});

// Lead 1: created by 20 (unassigned); lead 2: created by 30, assigned to 21; lead 3: historical (no creator), assigned to 20;
// lead 4: historical, unassigned; lead 5: deleted
const buildDb = () => {
  const leads: any[] = [lead(1, 20), lead(2, 30), lead(3, null), lead(4, null), lead(5, 20, { deleted_at: new Date('2026-12-20') })];
  const assignments: any[] = [
    { id: 11, lead_id: 2, sales_exec_id: 21, assigned_at: new Date() },
    { id: 12, lead_id: 3, sales_exec_id: 20, assigned_at: new Date() },
  ];
  const followups: any[] = [{ id: 101, lead_id: 2, followup_type: 'call', notes: 'n', status: 'pending', next_followup: new Date('2026-12-31'), created_by_id: 30 }];
  const leadMatches = (l: any, where: any = {}): boolean =>
    Object.entries(where).every(([k, v]: [string, any]) => {
      if (k === 'OR') return v.some((w: any) => leadMatches(l, w));
      if (k === 'AND') return v.every((w: any) => leadMatches(l, w));
      if (k === 'assignments') return assignments.some((a) => a.lead_id === l.id && a.sales_exec_id === v.some.sales_exec_id);
      if (k === 'id' && v && typeof v === 'object' && 'in' in v) return v.in.includes(l.id);
      if (v && typeof v === 'object' && 'contains' in v) return String(l[k] ?? '').includes(v.contains);
      return v === null ? l[k] === null || l[k] === undefined : l[k] === v;
    });
  const childMatches = (row: any, where: any = {}): boolean =>
    Object.entries(where).every(([k, v]: [string, any]) => (k === 'lead' ? leadMatches(leads.find((l) => l.id === row.lead_id), v) : row[k] === v));
  const withRelations = (l: any) =>
    l && {
      ...l,
      client: null,
      converted_project: null,
      followups: followups.filter((f) => f.lead_id === l.id).map((f) => ({ ...f, created_by: null })),
      assignments: assignments.filter((a) => a.lead_id === l.id).map((a) => ({ ...a, sales_exec: null })),
    };
  let nextId = 500;
  const prisma: any = {
    lead: {
      findMany: jest.fn(async ({ where }: any) => leads.filter((l) => leadMatches(l, where)).map(withRelations)),
      count: jest.fn(async ({ where }: any) => leads.filter((l) => leadMatches(l, where)).length),
      findFirst: jest.fn(async ({ where }: any) => withRelations(leads.find((l) => leadMatches(l, where))) ?? null),
      create: jest.fn(async ({ data }: any) => {
        const row = lead(nextId++, null, data);
        leads.push(row);
        return withRelations(row);
      }),
      update: jest.fn(async ({ where, data }: any) => withRelations(Object.assign(leads.find((l) => l.id === where.id), data))),
    },
    leadAssignment: {
      findMany: jest.fn(async ({ where }: any) => assignments.filter((a) => childMatches(a, where))),
      findFirst: jest.fn(async ({ where }: any) => assignments.find((a) => childMatches(a, where)) ?? null),
      create: jest.fn(async ({ data }: any) => {
        const row = { id: nextId++, assigned_at: new Date(), ...data };
        assignments.push(row);
        return row;
      }),
      delete: jest.fn(async ({ where }: any) => assignments.splice(assignments.findIndex((a) => a.id === where.id), 1)[0]),
    },
    leadFollowup: {
      findMany: jest.fn(async ({ where }: any) => followups.filter((f) => childMatches(f, where))),
      findFirst: jest.fn(async ({ where }: any) => followups.find((f) => childMatches(f, where)) ?? null),
      create: jest.fn(async ({ data }: any) => {
        const row = { id: nextId++, ...data };
        followups.push(row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: any) => Object.assign(followups.find((f) => f.id === where.id), data)),
      delete: jest.fn(async ({ where }: any) => followups.splice(followups.findIndex((f) => f.id === where.id), 1)[0]),
    },
  };
  return {
    prisma,
    leadsService: new LeadsService(prisma),
    assignmentsService: new LeadAssignmentsService(prisma),
    followupsService: new LeadFollowupsService(prisma),
  };
};

const listIds = async (u: any) => ((await buildDb().leadsService.findAll(u, { all: 'true' })) as any[]).map((l) => l.id).sort((a, b) => a - b);
const pickerIds = async (u: any) => (await buildDb().leadsService.findProposalOptions(u)).map((l: any) => l.id).sort((a: number, b: number) => a - b);
const canRead = (u: any) => allowed(u, LeadsController, 'findAll') && allowed(u, LeadsController, 'findOne');
const canWrite = (u: any) =>
  ['create', 'update', 'remove', 'convertToProject'].every((m) => allowed(u, LeadsController, m)) &&
  allowed(u, LeadAssignmentsController, 'create') &&
  allowed(u, LeadAssignmentsController, 'remove') &&
  ['create', 'update', 'remove'].every((m) => allowed(u, LeadFollowupsController, m));

describe('RBAC Phase 6.4: lead permissions (route guard + scope)', () => {
  it('VIEW_LEADS only: read routes, created-or-assigned scope, no writes', async () => {
    const u = user(20, role('READER', ['VIEW_LEADS']));
    expect(canRead(u)).toBe(true);
    expect(canWrite(u)).toBe(false);
    expect(canSeeAllLeads(u)).toBe(false);
    expect(await listIds(u)).toEqual([1, 3]); // created lead 1, assigned historical lead 3
  });

  it('MANAGE_LEADS only: write routes, no read routes, same scope (never every lead)', async () => {
    const u = user(20, role('EDITOR', ['MANAGE_LEADS']));
    expect(canWrite(u)).toBe(true);
    expect(canRead(u)).toBe(false);
    expect(canSeeAllLeads(u)).toBe(false);
    const { leadsService } = buildDb();
    await expect(leadsService.update(1, u, { notes: 'own lead' })).resolves.toMatchObject({ id: 1 });
    await expect(leadsService.update(2, u, { notes: 'not visible' })).rejects.toThrow(NotFoundException);
  });

  it('VIEW_ALL_LEADS only: widens the scope but opens no lead route and allows no write', async () => {
    const u = user(20, role('WIDENER', ['VIEW_ALL_LEADS']));
    expect(canSeeAllLeads(u)).toBe(true);
    expect(leadVisibilityWhere(u)).toEqual({});
    expect(canRead(u)).toBe(false);
    expect(canWrite(u)).toBe(false);
    // The proposal lead picker needs a proposal write permission at route level
    expect(allowed(u, LeadsController, 'proposalOptions')).toBe(false);
  });

  it('VIEW_LEADS + VIEW_ALL_LEADS: every non-deleted lead (incl. historical), still read-only', async () => {
    const u = user(22, role('ALL_READER', ['VIEW_LEADS', 'VIEW_ALL_LEADS']));
    expect(canRead(u)).toBe(true);
    expect(canWrite(u)).toBe(false);
    expect(await listIds(u)).toEqual([1, 2, 3, 4]);
    await expect(buildDb().leadsService.findOne(4, u)).resolves.toMatchObject({ id: 4, created_by: null });
    await expect(buildDb().leadsService.findOne(5, u)).rejects.toThrow(NotFoundException);
  });

  it('MANAGE_PROPOSALS + VIEW_ALL_LEADS: every lead in the proposal picker, but no lead pages', async () => {
    const u = user(22, role('PROPOSAL_DESK', ['MANAGE_PROPOSALS', 'VIEW_ALL_LEADS']));
    expect(allowed(u, LeadsController, 'proposalOptions')).toBe(true);
    expect(canRead(u)).toBe(false);
    expect(await pickerIds(u)).toEqual([1, 2, 3, 4]);
    expect(await pickerIds(user(22, role('PROPOSAL_DESK2', ['MANAGE_PROPOSALS'])))).toEqual([]);
  });

  it('a custom role with exactly the SALES_MANAGER grant behaves like the built-in role; the name alone gives nothing', async () => {
    const perms = ['VIEW_LEADS', 'MANAGE_LEADS', 'VIEW_ALL_LEADS', 'VIEW_PROPOSALS', 'MANAGE_PROPOSALS'];
    const builtIn = user(40, role('SALES_MANAGER', perms));
    const custom = user(41, role('REGIONAL_SALES_HEAD', perms));
    for (const u of [builtIn, custom]) {
      expect(canRead(u) && canWrite(u)).toBe(true);
      expect(await listIds(u)).toEqual([1, 2, 3, 4]);
      expect(await pickerIds(u)).toEqual([1, 2, 3, 4]);
    }
    const nameOnly = user(42, role('SALES_MANAGER', ['VIEW_LEADS', 'MANAGE_LEADS']));
    expect(canSeeAllLeads(nameOnly)).toBe(false);
    expect(await listIds(nameOnly)).toEqual([]);
  });

  it('creator, assignee and historical-lead visibility (Phase 6.3) are unchanged for scoped users', async () => {
    const perms = ['VIEW_LEADS', 'MANAGE_LEADS'];
    expect(await listIds(user(20, role('A', perms)))).toEqual([1, 3]); // creator of 1, assignee of historical 3
    expect(await listIds(user(21, role('B', perms)))).toEqual([2]); // assignee of 2
    expect(await listIds(user(23, role('C', perms)))).toEqual([]); // historical unassigned lead 4: nobody scoped
    const { leadsService } = buildDb();
    for (const id of [1, 2, 3, 4]) await expect(leadsService.findOne(id, user(23, role('D', perms)))).rejects.toThrow(NotFoundException);
  });

  it('assignments and follow-ups follow the same scope; MANAGE_LEADS still required on their write routes', async () => {
    const scoped = user(21, role('E', ['VIEW_LEADS', 'MANAGE_LEADS']));
    const { assignmentsService, followupsService } = buildDb();
    expect((await assignmentsService.findAll(scoped, {})).map((a: any) => a.id)).toEqual([11]);
    expect((await followupsService.findAll(scoped, {})).map((f: any) => f.id)).toEqual([101]);
    await expect(assignmentsService.create(scoped, { lead: 4, sales_exec: 21 })).rejects.toThrow(NotFoundException);
    await expect(followupsService.create(scoped, { lead: 4, notes: 'x', next_followup: '2026-12-31' })).rejects.toThrow(NotFoundException);

    const widened = user(24, role('F', ['VIEW_LEADS', 'MANAGE_LEADS', 'VIEW_ALL_LEADS']));
    const db = buildDb();
    expect((await db.assignmentsService.findAll(widened, {})).map((a: any) => a.id).sort()).toEqual([11, 12]);
    await expect(db.assignmentsService.create(widened, { lead: 4, sales_exec: 21 })).resolves.toMatchObject({ lead: 4 });
    // No automatic self-assignment when a widened user creates a lead
    await db.leadsService.create(widened, { name: 'New' });
    expect(db.prisma.leadAssignment.create).toHaveBeenCalledTimes(1);

    const readOnlyAll = user(25, role('G', ['VIEW_LEADS', 'VIEW_ALL_LEADS']));
    expect(allowed(readOnlyAll, LeadAssignmentsController, 'create')).toBe(false);
    expect(allowed(readOnlyAll, LeadFollowupsController, 'create')).toBe(false);
  });
});

describe('RBAC Phase 6.4: permission union across roles (leads)', () => {
  const viewAll = role('LEAD_OVERSIGHT', ['VIEW_ALL_LEADS']);
  const reader = role('LEAD_READER', ['VIEW_LEADS']);

  it('a secondary role contributes VIEW_ALL_LEADS; the primary role does not restrict it', async () => {
    const u = user(23, reader, [viewAll]);
    expect(canSeeAllLeads(u)).toBe(true);
    expect(await listIds(u)).toEqual([1, 2, 3, 4]);
    // ...and the reverse: VIEW_ALL_LEADS on the primary, VIEW_LEADS on a secondary role
    expect(await listIds(user(23, viewAll, [reader]))).toEqual([1, 2, 3, 4]);
    expect(canRead(user(23, viewAll, [reader]))).toBe(true);
  });

  it('a primary role with no lead permission does not block secondary-role permissions', async () => {
    const u = user(20, role('TEAM_MEMBER', ['VIEW_TASKS']), [role('LEAD_EDITOR', ['VIEW_LEADS', 'MANAGE_LEADS'])]);
    expect(canRead(u) && canWrite(u)).toBe(true);
    expect(await listIds(u)).toEqual([1, 3]);
  });

  it('removing the permission removes the access on the next request (roles are re-read per request)', async () => {
    const before = user(23, role('SCOPE', ['VIEW_LEADS', 'VIEW_ALL_LEADS']));
    expect(await listIds(before)).toEqual([1, 2, 3, 4]);
    const after = user(23, { ...before.role, permissions: ['VIEW_LEADS'] });
    expect(canSeeAllLeads(after)).toBe(false);
    expect(await listIds(after)).toEqual([]);
  });

  it('a soft-deleted role contributes nothing', async () => {
    const u = user(23, reader, [{ ...viewAll, deleted_at: new Date('2026-12-01') }]);
    expect(canSeeAllLeads(u)).toBe(false);
  });

  it('super admins keep every lead without any stored permission (system bypass)', async () => {
    for (const u of [user(1, role('SUPER_ADMIN', [])), user(2, null, [], { is_superuser: true })]) {
      expect(canSeeAllLeads(u)).toBe(true);
      expect(canRead(u) && canWrite(u)).toBe(true);
    }
  });

  it('CLIENT users never gain lead access: not via secondary roles, stored staff permissions or is_superuser', async () => {
    const client = role('CLIENT', ['VIEW_DASHBOARD', 'VIEW_LEADS', 'VIEW_ALL_LEADS']);
    for (const u of [
      user(60, client, [role('SALES_MANAGER', ['VIEW_LEADS', 'MANAGE_LEADS', 'VIEW_ALL_LEADS'])], { client_id: 1 }),
      user(61, client, [], { client_id: 1, is_superuser: true }),
    ]) {
      expect(canSeeAllLeads(u)).toBe(false);
      expect(canRead(u)).toBe(false);
      expect(allowed(u, LeadsController, 'create')).toBe(false);
      expect(allowed(u, LeadsController, 'proposalOptions')).toBe(false);
    }
  });
});
