import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { LeadsService, canSeeAllLeads, leadVisibilityWhere } from './leads.service';
import { LeadAssignmentsService } from './lead-assignments.service';
import { LeadFollowupsService } from './lead-followups.service';

/**
 * RBAC Phase 6.3, approved decisions:
 * - D1: the user who creates a lead sees it without an assignment. leads.created_by_id is set by the
 *   backend from the authenticated user, never from the request, and never changed by updates.
 * - D2: assignment authority is unchanged: any MANAGE_LEADS holder (checked by the route) may add or
 *   remove co-assignees on a lead they can see; no manager-only rule; no automatic self-assignment.
 * Visibility for other staff: created by me OR assigned to me. Super admins and sales managers: every
 * lead. Leads created before Phase 6.3 have created_by_id NULL and keep assignment-only visibility.
 * In-memory Prisma fake evaluating the where shapes the three services send.
 */
const role = (name: string, permissions: string[] = ['VIEW_LEADS', 'MANAGE_LEADS']) => ({ id: name.length, name, permissions, deleted_at: null });
const CREATOR = { id: 20, role: role('SALES_EXECUTIVE') };
const ASSIGNEE = { id: 21, role: role('SALES_EXECUTIVE') };
const OUTSIDER = { id: 22, role: role('SALES_EXECUTIVE') };
const VIEWER = { id: 23, role: role('CUSTOM_LEADS_VIEWER', ['VIEW_LEADS']) };
// RBAC Phase 6.4: every-lead visibility is the VIEW_ALL_LEADS permission (granted to SALES_MANAGER), not the role name
const SALES_MANAGER = { id: 30, role: role('SALES_MANAGER', ['VIEW_LEADS', 'MANAGE_LEADS', 'VIEW_ALL_LEADS']) };
const SUPER = { id: 1, role: role('SUPER_ADMIN', []) };
const SUPER_FLAG = { id: 2, is_superuser: true, role: null };
const CLIENT = { id: 40, client_id: 1, role: role('CLIENT') };

const lead = (id: number, created_by_id: number | null, extra: any = {}) => ({
  id, name: `Lead ${id}`, email: `l${id}@example.com`, phone: '1', source: 'Website', status: 'new', client_id: null,
  converted_project_id: null, company_name: `Company ${id}`, service_required: [], documents_given: [], login_credentials: [],
  created_by_id, created_at: new Date('2026-12-01'), updated_at: new Date('2026-12-01'), deleted_at: null, ...extra,
});

const buildDb = () => {
  const leads: any[] = [
    lead(1, 20), // created by CREATOR, unassigned
    lead(2, 20), // created by CREATOR, assigned to ASSIGNEE
    lead(3, 30), // created by the sales manager, assigned to ASSIGNEE
    lead(4, null), // historical (no recorded creator), assigned to CREATOR
    lead(5, null), // historical, unassigned
    lead(6, 20, { deleted_at: new Date('2026-12-15') }), // deleted, created by CREATOR
  ];
  const assignments: any[] = [
    { id: 11, lead_id: 2, sales_exec_id: 21, assigned_at: new Date() },
    { id: 12, lead_id: 3, sales_exec_id: 21, assigned_at: new Date() },
    { id: 13, lead_id: 4, sales_exec_id: 20, assigned_at: new Date() },
  ];
  const followups: any[] = [
    { id: 101, lead_id: 1, followup_type: 'call', notes: 'creator lead', status: 'pending', next_followup: new Date('2026-12-31'), created_by_id: 20 },
    { id: 102, lead_id: 3, followup_type: 'call', notes: 'manager lead', status: 'pending', next_followup: new Date('2026-12-31'), created_by_id: 30 },
  ];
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
    Object.entries(where).every(([k, v]: [string, any]) =>
      k === 'lead' ? leadMatches(leads.find((l) => l.id === row.lead_id), v) : row[k] === v);
  const withRelations = (l: any) => l && ({
    ...l,
    client: null,
    converted_project: null,
    followups: followups.filter((f) => f.lead_id === l.id).map((f) => ({ ...f, created_by: null })),
    assignments: assignments.filter((a) => a.lead_id === l.id).map((a) => ({ ...a, sales_exec: null })),
  });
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
    client: { findFirst: jest.fn(async () => ({ id: 9 })), create: jest.fn(async () => ({ id: 9 })) },
    project: { create: jest.fn(async () => ({ id: 77 })) },
  };
  return {
    prisma, leads, assignments, followups,
    leadsService: new LeadsService(prisma),
    assignmentsService: new LeadAssignmentsService(prisma),
    followupsService: new LeadFollowupsService(prisma),
  };
};

const listIds = async (user: any, query: any = {}) => {
  const { leadsService } = buildDb();
  const res: any = await leadsService.findAll(user, { all: 'true', ...query });
  return res.map((l: any) => l.id).sort((a: number, b: number) => a - b);
};

describe('D1: visibility = created by me OR assigned to me (Phase 6.3)', () => {
  it('the shared rule', () => {
    expect(leadVisibilityWhere(CREATOR)).toEqual({ OR: [{ created_by_id: 20 }, { assignments: { some: { sales_exec_id: 20 } } }] });
    for (const user of [SALES_MANAGER, SUPER, SUPER_FLAG]) expect(leadVisibilityWhere(user)).toEqual({});
    // MANAGE_LEADS alone does not widen visibility
    expect(canSeeAllLeads({ id: 50, role: role('CUSTOM', ['VIEW_LEADS', 'MANAGE_LEADS']) })).toBe(false);
    // Without a valid user id nothing matches (an undefined id must never drop the filter)
    expect(leadVisibilityWhere({ role: role('SALES_EXECUTIVE') })).toEqual({ id: { in: [] } });
    expect(leadVisibilityWhere(null)).toEqual({ id: { in: [] } });
  });

  it('creator sees their own unassigned and assigned leads, plus leads assigned to them; never deleted ones', async () => {
    expect(await listIds(CREATOR)).toEqual([1, 2, 4]);
    const { leadsService } = buildDb();
    await expect(leadsService.findOne(1, CREATOR)).resolves.toMatchObject({ id: 1, created_by: 20, assignments: [] });
    await expect(leadsService.findOne(2, CREATOR)).resolves.toMatchObject({ id: 2, created_by: 20 });
    await expect(leadsService.findOne(6, CREATOR)).rejects.toThrow(NotFoundException);
  });

  it("assigned user sees another user's lead; unassigned non-creators see nothing", async () => {
    expect(await listIds(ASSIGNEE)).toEqual([2, 3]);
    expect(await listIds(OUTSIDER)).toEqual([]);
    const { leadsService } = buildDb();
    await expect(leadsService.findOne(2, ASSIGNEE)).resolves.toMatchObject({ id: 2, created_by: 20 });
    for (const id of [1, 2, 3, 4, 5]) await expect(leadsService.findOne(id, OUTSIDER)).rejects.toThrow(NotFoundException);
  });

  it('sales managers and super admins keep every (non-deleted) lead', async () => {
    for (const user of [SALES_MANAGER, SUPER, SUPER_FLAG]) expect(await listIds(user)).toEqual([1, 2, 3, 4, 5]);
  });

  it('paginated list, search, status filter and count apply the same rule (search OR kept separate)', async () => {
    const { leadsService, prisma } = buildDb();
    const res: any = await leadsService.findAll(CREATOR, { page: '1', limit: '2', search: 'Company', status: 'new' });
    expect(res.count).toBe(3);
    expect(res.results.map((l: any) => l.id)).toEqual([1, 2, 4]);
    const where = prisma.lead.findMany.mock.calls[0][0].where;
    expect(where.OR).toHaveLength(4); // the search columns, unchanged
    expect(where.AND).toEqual([leadVisibilityWhere(CREATOR)]);
    expect(prisma.lead.findMany.mock.calls[0][0]).toMatchObject({ skip: 0, take: 2, orderBy: { id: 'desc' } });
    expect(await listIds(CREATOR, { search: 'Company 1' })).toEqual([1]);
  });

  it('proposal lead picker applies the same rule for non-privileged staff', async () => {
    const { leadsService } = buildDb();
    const options: any[] = await leadsService.findProposalOptions(CREATOR);
    expect(options.map((o) => o.id).sort()).toEqual([1, 2, 4]);
    expect((await leadsService.findProposalOptions(OUTSIDER)).map((o: any) => o.id)).toEqual([]);
  });

  it('historical leads (no recorded creator) keep assignment-only visibility and work normally', async () => {
    const { leadsService } = buildDb();
    await expect(leadsService.findOne(4, CREATOR)).resolves.toMatchObject({ id: 4, created_by: null });
    await expect(leadsService.findOne(5, CREATOR)).rejects.toThrow(NotFoundException);
    await expect(leadsService.update(4, CREATOR, { status: 'contacted' })).resolves.toMatchObject({ id: 4, status: 'contacted', created_by: null });
    await expect(leadsService.findOne(5, SALES_MANAGER)).resolves.toMatchObject({ id: 5, created_by: null });
  });
});

describe('D1: creator ownership is set and kept by the backend', () => {
  it('create: created_by_id is the authenticated user, whatever the request says', async () => {
    const { leadsService, prisma } = buildDb();
    const created: any = await leadsService.create(CREATOR, { name: 'New', company_name: 'New Co', created_by: 99, created_by_id: 99 });
    expect(prisma.lead.create.mock.calls[0][0].data.created_by_id).toBe(20);
    expect(prisma.lead.create.mock.calls[0][0].data).not.toHaveProperty('created_by');
    expect(created.created_by).toBe(20);
    // No automatic self-assignment
    expect(prisma.leadAssignment.create).not.toHaveBeenCalled();
    expect(created.assignments).toEqual([]);
    // ...and the creator sees it straight away, the outsider does not
    await expect(leadsService.findOne(created.id, CREATOR)).resolves.toMatchObject({ id: created.id });
    await expect(leadsService.findOne(created.id, OUTSIDER)).rejects.toThrow(NotFoundException);
  });

  it('update: created_by / created_by_id in the request are ignored', async () => {
    const { leadsService, prisma, leads } = buildDb();
    await leadsService.update(1, CREATOR, { status: 'contacted', created_by: 22, created_by_id: 22 });
    expect(prisma.lead.update.mock.calls[0][0].data).toEqual({ status: 'contacted' });
    expect(leads.find((l) => l.id === 1).created_by_id).toBe(20);
    await leadsService.update(3, SALES_MANAGER, { created_by_id: 20 });
    expect(leads.find((l) => l.id === 3).created_by_id).toBe(30);
  });

  it('CLIENT users can never create or change leads (and are refused by the routes before that)', async () => {
    const { leadsService, prisma } = buildDb();
    await expect(leadsService.create(CLIENT, { name: 'x' })).rejects.toThrow(ForbiddenException);
    await expect(leadsService.update(1, CLIENT, {})).rejects.toThrow(ForbiddenException);
    await expect(leadsService.remove(1, CLIENT)).rejects.toThrow(ForbiddenException);
    await expect(leadsService.convertToProject(1, CLIENT, {})).rejects.toThrow(ForbiddenException);
    expect(prisma.lead.create).not.toHaveBeenCalled();
    expect(leadVisibilityWhere(CLIENT)).toEqual({ OR: [{ created_by_id: 40 }, { assignments: { some: { sales_exec_id: 40 } } }] });
  });
});

describe('D1: creator can use lead operations on their own lead (permissions checked by the routes)', () => {
  it('update, convert and delete their own unassigned lead; the same calls on an outsider are not found', async () => {
    const { leadsService, prisma } = buildDb();
    await expect(leadsService.update(1, CREATOR, { notes: 'n' })).resolves.toMatchObject({ id: 1 });
    await expect(leadsService.convertToProject(1, CREATOR, {})).resolves.toMatchObject({ project_id: 77 });
    await expect(leadsService.remove(2, CREATOR)).resolves.toBeNull();
    for (const call of [() => leadsService.update(1, OUTSIDER, {}), () => leadsService.remove(1, OUTSIDER), () => leadsService.convertToProject(1, OUTSIDER, {})]) {
      await expect(call()).rejects.toThrow(NotFoundException);
    }
    expect(prisma.project.create).toHaveBeenCalledTimes(1);
  });

  it('follow-ups on their own unassigned lead: list, read, add, edit, delete', async () => {
    const { followupsService } = buildDb();
    expect((await followupsService.findAll(CREATOR, { lead: '1' })).map((f: any) => f.id)).toEqual([101]);
    expect(await followupsService.findOne(101, CREATOR)).toMatchObject({ id: 101, lead: 1 });
    const created: any = await followupsService.create(CREATOR, { lead: 1, notes: 'n', next_followup: '2026-12-31' });
    await expect(followupsService.update(created.id, CREATOR, { status: 'done' })).resolves.toMatchObject({ status: 'done' });
    await expect(followupsService.remove(created.id, CREATOR)).resolves.toBeNull();
  });

  it('out-of-scope users get not found for details, assignments and follow-ups', async () => {
    const { followupsService, assignmentsService, prisma } = buildDb();
    expect(await followupsService.findAll(OUTSIDER, {})).toEqual([]);
    await expect(followupsService.findOne(101, OUTSIDER)).rejects.toThrow(NotFoundException);
    await expect(followupsService.create(OUTSIDER, { lead: 1, notes: 'x', next_followup: '2026-12-31' })).rejects.toThrow(NotFoundException);
    await expect(followupsService.update(101, OUTSIDER, { notes: 'x' })).rejects.toThrow(NotFoundException);
    await expect(followupsService.remove(101, OUTSIDER)).rejects.toThrow(NotFoundException);
    expect(await assignmentsService.findAll(OUTSIDER, {})).toEqual([]);
    await expect(assignmentsService.findOne(11, OUTSIDER)).rejects.toThrow(NotFoundException);
    await expect(assignmentsService.remove(11, OUTSIDER)).rejects.toThrow(NotFoundException);
    // Self-assignment to someone else's lead is still blocked
    await expect(assignmentsService.create(OUTSIDER, { lead: 1, sales_exec: 22 })).rejects.toThrow(NotFoundException);
    expect(prisma.leadAssignment.create).not.toHaveBeenCalled();
    expect(prisma.leadFollowup.create).not.toHaveBeenCalled();
  });
});

describe('D2: assignment authority unchanged (Phase 6.3)', () => {
  it('a MANAGE_LEADS creator adds and removes co-assignees on their own lead (no manager-only rule)', async () => {
    const { assignmentsService, assignments } = buildDb();
    await expect(assignmentsService.create(CREATOR, { lead: 1, sales_exec: 22 })).resolves.toMatchObject({ lead: 1, sales_exec: 22 });
    expect((await assignmentsService.findAll(CREATOR, { lead_id: '2' })).map((a: any) => a.id)).toEqual([11]);
    await expect(assignmentsService.remove(11, CREATOR)).resolves.toBeNull();
    expect(assignments.some((a) => a.id === 11)).toBe(false);
  });

  it("an assignee manages co-assignees on a lead they don't own, as before", async () => {
    const { assignmentsService } = buildDb();
    await expect(assignmentsService.create(ASSIGNEE, { lead: 3, sales_exec: 22 })).resolves.toMatchObject({ lead: 3 });
    await expect(assignmentsService.remove(12, ASSIGNEE)).resolves.toBeNull();
  });

  it('a newly added co-assignee gains visibility; a removed assignee keeps creator visibility only', async () => {
    const { assignmentsService, leadsService } = buildDb();
    await assignmentsService.create(CREATOR, { lead: 1, sales_exec: 22 });
    await expect(leadsService.findOne(1, OUTSIDER)).resolves.toMatchObject({ id: 1 });
    // Removing the only assignee of lead 2 leaves its creator's visibility in place
    await assignmentsService.remove(11, CREATOR);
    await expect(leadsService.findOne(2, CREATOR)).resolves.toMatchObject({ id: 2, assignments: [] });
    await expect(leadsService.findOne(2, ASSIGNEE)).rejects.toThrow(NotFoundException);
  });

  it('sales managers and super admins: queries unchanged (no lead lookup, no filter)', async () => {
    for (const user of [SALES_MANAGER, SUPER, SUPER_FLAG]) {
      const { assignmentsService, followupsService, prisma } = buildDb();
      await expect(assignmentsService.create(user, { lead: 5, sales_exec: 20 })).resolves.toMatchObject({ lead: 5 });
      expect((await followupsService.findAll(user, {})).map((f: any) => f.id)).toEqual([101, 102]);
      expect(prisma.leadFollowup.findMany.mock.calls[0][0].where).toEqual({});
      expect(prisma.lead.findFirst).not.toHaveBeenCalled();
    }
  });

  it('VIEW_LEADS-only users read their visible leads; mutations stay refused by the routes (MANAGE_LEADS)', async () => {
    // Services apply scope only; the MANAGE_LEADS checks are route-level (lead-permissions.phase62.http.spec)
    expect(await listIds(VIEWER)).toEqual([]);
  });
});
