import { NotFoundException } from '@nestjs/common';
import { LeadAssignmentsService } from './lead-assignments.service';
import { LeadFollowupsService } from './lead-followups.service';
import { LeadsService, canSeeAllLeads, leadVisibilityWhere } from './leads.service';

/**
 * RBAC Phase 6.1, N2: lead assignments and follow-ups follow the existing lead visibility rule
 * (super admins and sales managers see every lead; other staff only leads assigned to them).
 * Before this phase both services ignored the caller, so a MANAGE_LEADS holder could assign
 * themselves to any lead (POST /lead-assignments) and then read it through /leads.
 * In-memory Prisma fake evaluating the `where` shapes these services send.
 */
const role = (name: string, permissions: string[] = []) => ({ id: name.length, name, permissions, deleted_at: null });
const SALES_EXEC = { id: 20, role: role('SALES_EXECUTIVE', ['VIEW_LEADS', 'MANAGE_LEADS']) };
const OTHER_EXEC = { id: 21, role: role('SALES_EXECUTIVE', ['VIEW_LEADS', 'MANAGE_LEADS']) };
// RBAC Phase 6.4: every-lead visibility comes from VIEW_ALL_LEADS (the SALES_MANAGER grant), from any active role
const SALES_MANAGER = { id: 30, role: role('SALES_MANAGER', ['VIEW_LEADS', 'MANAGE_LEADS', 'VIEW_ALL_LEADS']) };
const SECONDARY_MANAGER = { id: 31, role: role('DESIGNER', []), roles: [role('DESIGNER', []), role('SALES_MANAGER', ['MANAGE_LEADS', 'VIEW_ALL_LEADS'])] };
const SUPER = { id: 1, role: role('SUPER_ADMIN') };
const SUPER_FLAG = { id: 2, is_superuser: true, role: null };

const buildDb = () => {
  const leads: any[] = [
    { id: 1, deleted_at: null }, // assigned to SALES_EXEC
    { id: 2, deleted_at: null }, // assigned to OTHER_EXEC only
    { id: 3, deleted_at: null }, // unassigned
    { id: 4, deleted_at: new Date('2026-01-01') }, // deleted, was assigned to SALES_EXEC
  ];
  const assignments: any[] = [
    { id: 11, lead_id: 1, sales_exec_id: 20, assigned_at: new Date() },
    { id: 12, lead_id: 2, sales_exec_id: 21, assigned_at: new Date() },
    { id: 14, lead_id: 4, sales_exec_id: 20, assigned_at: new Date() },
  ];
  const followups: any[] = [
    { id: 101, lead_id: 1, followup_type: 'call', notes: 'mine', status: 'pending', next_followup: new Date('2026-12-31'), created_by_id: 20 },
    { id: 102, lead_id: 2, followup_type: 'call', notes: 'other', status: 'pending', next_followup: new Date('2026-12-31'), created_by_id: 21 },
    { id: 103, lead_id: 3, followup_type: 'email', notes: 'unassigned', status: 'done', next_followup: new Date('2026-12-31'), created_by_id: 30 },
  ];
  const leadMatches = (lead: any, where: any = {}): boolean =>
    Object.entries(where).every(([k, v]: [string, any]) => {
      if (k === 'OR') return v.some((w: any) => leadMatches(lead, w));
      if (k === 'assignments') return assignments.some((a) => a.lead_id === lead.id && a.sales_exec_id === v.some.sales_exec_id);
      if (k === 'created_by_id') return (lead.created_by_id ?? null) === v;
      return v === null ? lead[k] === null : lead[k] === v;
    });
  const childMatches = (row: any, where: any = {}): boolean =>
    Object.entries(where).every(([k, v]: [string, any]) => {
      if (k === 'lead') return leadMatches(leads.find((l) => l.id === row.lead_id), v);
      return row[k] === v;
    });
  let nextId = 500;
  const prisma: any = {
    lead: { findFirst: jest.fn(async ({ where }: any) => leads.find((l) => leadMatches(l, where)) ?? null) },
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
    prisma, leads, assignments, followups,
    assignmentsService: new LeadAssignmentsService(prisma),
    followupsService: new LeadFollowupsService(prisma),
  };
};

describe('lead visibility rule (shared, unchanged)', () => {
  it('super admins and VIEW_ALL_LEADS holders (any active role) see every lead; others only assigned ones', () => {
    for (const user of [SUPER, SUPER_FLAG, SALES_MANAGER, SECONDARY_MANAGER]) {
      expect(canSeeAllLeads(user)).toBe(true);
      expect(leadVisibilityWhere(user)).toEqual({});
    }
    expect(canSeeAllLeads(SALES_EXEC)).toBe(false);
    // Since Phase 6.3 (approved D1): assigned OR created by them
    expect(leadVisibilityWhere(SALES_EXEC)).toEqual({ OR: [{ created_by_id: 20 }, { assignments: { some: { sales_exec_id: 20 } } }] });
  });

  it('LeadsService keeps using the same rule (no behaviour change for /leads)', async () => {
    const findFirst = jest.fn(async () => null);
    const leadsService = new LeadsService({ lead: { findFirst } } as any);
    await expect(leadsService.findOne(2, SALES_EXEC)).rejects.toThrow(NotFoundException);
    expect((findFirst.mock.calls[0] as any[])[0].where).toEqual({ id: 2, deleted_at: null, OR: [{ created_by_id: 20 }, { assignments: { some: { sales_exec_id: 20 } } }] });
    await expect(leadsService.findOne(2, SALES_MANAGER)).rejects.toThrow(NotFoundException);
    expect((findFirst.mock.calls[1] as any[])[0].where).toEqual({ id: 2, deleted_at: null });
  });
});

describe('lead assignments: scoped to visible leads (Phase 6.1)', () => {
  it('assigned executive: reads and manages assignments on their own lead', async () => {
    const { assignmentsService } = buildDb();
    expect((await assignmentsService.findAll(SALES_EXEC, { lead_id: '1' })).map((a: any) => a.id)).toEqual([11]);
    expect(await assignmentsService.findOne(11, SALES_EXEC)).toMatchObject({ id: 11, lead: 1 });
    // Adding a co-assignee to a lead they are already on still works (existing workflow)
    await expect(assignmentsService.create(SALES_EXEC, { lead: 1, sales_exec: 21 })).resolves.toMatchObject({ lead: 1, sales_exec: 21 });
  });

  it('unassigned leads: list empty, details and delete are not found', async () => {
    const { assignmentsService, assignments } = buildDb();
    expect(await assignmentsService.findAll(SALES_EXEC, { lead_id: '2' })).toEqual([]);
    // Without a lead filter: only assignments of their own visible leads
    // (lead 4 is deleted: hidden like it is from their lead list)
    expect((await assignmentsService.findAll(SALES_EXEC, {})).map((a: any) => a.lead)).toEqual([1]);
    await expect(assignmentsService.findOne(12, SALES_EXEC)).rejects.toThrow(NotFoundException);
    await expect(assignmentsService.remove(12, SALES_EXEC)).rejects.toThrow(NotFoundException);
    expect(assignments.some((a) => a.id === 12)).toBe(true);
  });

  it('self-assignment bypass is blocked: assigning yourself to an unrelated, unassigned or deleted lead is not found', async () => {
    const { assignmentsService, prisma } = buildDb();
    for (const lead of [2, 3, 4, 999]) {
      await expect(assignmentsService.create(SALES_EXEC, { lead, sales_exec: 20 })).rejects.toThrow(NotFoundException);
    }
    await expect(assignmentsService.create(SALES_EXEC, { sales_exec: 20 })).rejects.toThrow(NotFoundException);
    expect(prisma.leadAssignment.create).not.toHaveBeenCalled();
    // And so the lead stays invisible to them
    expect(await assignmentsService.findAll(SALES_EXEC, { lead_id: '3' })).toEqual([]);
  });

  it('sales managers and super admins keep full access (queries unchanged)', async () => {
    for (const user of [SALES_MANAGER, SECONDARY_MANAGER, SUPER, SUPER_FLAG]) {
      const { assignmentsService, prisma } = buildDb();
      expect((await assignmentsService.findAll(user, { lead_id: '2' })).map((a: any) => a.id)).toEqual([12]);
      expect(prisma.leadAssignment.findMany.mock.calls[0][0].where).toEqual({ lead_id: 2 });
      expect(await assignmentsService.findOne(12, user)).toMatchObject({ id: 12 });
      await expect(assignmentsService.create(user, { lead: 3, sales_exec: 20 })).resolves.toMatchObject({ lead: 3, sales_exec: 20 });
      expect(prisma.lead.findFirst).not.toHaveBeenCalled();
      await expect(assignmentsService.remove(12, user)).resolves.toBeNull();
    }
  });
});

describe('lead follow-ups: scoped to visible leads (Phase 6.1)', () => {
  it('assigned executive: list, read, add, edit and delete follow-ups on their own lead', async () => {
    const { followupsService } = buildDb();
    expect((await followupsService.findAll(SALES_EXEC, { lead_id: '1' })).map((f: any) => f.id)).toEqual([101]);
    expect(await followupsService.findOne(101, SALES_EXEC)).toMatchObject({ id: 101, lead: 1 });
    const created: any = await followupsService.create(SALES_EXEC, { lead: 1, notes: 'n', next_followup: '2026-12-31' });
    expect(created).toMatchObject({ lead: 1, created_by: 20 });
    await expect(followupsService.update(101, SALES_EXEC, { status: 'done' })).resolves.toMatchObject({ id: 101, status: 'done' });
    await expect(followupsService.remove(created.id, SALES_EXEC)).resolves.toBeNull();
  });

  it('unassigned leads: hidden from lists and not found for read, add, edit and delete', async () => {
    const { followupsService, prisma } = buildDb();
    expect((await followupsService.findAll(SALES_EXEC, {})).map((f: any) => f.id)).toEqual([101]);
    expect(await followupsService.findAll(SALES_EXEC, { lead: '2' })).toEqual([]);
    await expect(followupsService.findOne(102, SALES_EXEC)).rejects.toThrow(NotFoundException);
    await expect(followupsService.create(SALES_EXEC, { lead: 3, notes: 'x', next_followup: '2026-12-31' })).rejects.toThrow(NotFoundException);
    await expect(followupsService.update(102, SALES_EXEC, { status: 'done' })).rejects.toThrow(NotFoundException);
    await expect(followupsService.remove(103, OTHER_EXEC)).rejects.toThrow(NotFoundException);
    expect(prisma.leadFollowup.create).not.toHaveBeenCalled();
    expect(prisma.leadFollowup.update).not.toHaveBeenCalled();
    expect(prisma.leadFollowup.delete).not.toHaveBeenCalled();
  });

  it('sales managers and super admins keep full access (queries unchanged)', async () => {
    for (const user of [SALES_MANAGER, SUPER, SUPER_FLAG]) {
      const { followupsService, prisma } = buildDb();
      expect((await followupsService.findAll(user, { status: 'pending' })).map((f: any) => f.id)).toEqual([101, 102]);
      expect(prisma.leadFollowup.findMany.mock.calls[0][0].where).toEqual({ status: 'pending' });
      await expect(followupsService.create(user, { lead: 3, notes: 'x', next_followup: '2026-12-31' })).resolves.toMatchObject({ lead: 3 });
      await expect(followupsService.update(102, user, { notes: 'edited' })).resolves.toMatchObject({ notes: 'edited' });
      await expect(followupsService.remove(103, user)).resolves.toBeNull();
      expect(prisma.lead.findFirst).not.toHaveBeenCalled();
    }
  });
});
