import { LeadsService } from './leads.service';

/**
 * GET /leads/proposal-options (proposal creation's lead picker, VIEW_LEADS or MANAGE_PROPOSALS): picker fields
 * only; non-deleted leads; super admins and VIEW_ALL_LEADS holders see every lead, other staff only assigned ones.
 * RBAC Phase 6.4: no role name decides this any more. The fixtures give SALES_MANAGER and ADMIN the
 * VIEW_ALL_LEADS grant from the Phase 6.4 permission-grant mapping (prisma/production/rbac-phase64-permission-grants),
 * which keeps their previous picker behaviour; the same role names WITHOUT the grant see only assigned leads.
 * ADMIN stays off the full lead list at route level (it has no VIEW_LEADS; rbac-route-matrix.http.spec.ts).
 * (Route permissions, CLIENT and unauthorized staff: rbac-route-matrix.http.spec.ts.)
 */
const LEADS = [
  { id: 1, name: 'Assigned to 20', deleted_at: null, assigned: [20] },
  { id: 2, name: 'Assigned to 21', deleted_at: null, assigned: [21] },
  { id: 3, name: 'Unassigned', deleted_at: null, assigned: [] as number[] },
  { id: 4, name: 'Deleted, assigned to 20', deleted_at: new Date('2026-12-01'), assigned: [20] },
].map((l) => ({
  ...l,
  email: `${l.id}@x.test`,
  phone: '123',
  company_name: 'Co',
  status: 'new',
  service_required: ['SEO'],
  client_id: null,
  client: null,
  // Present on the stored row; the picker must never return them
  login_credentials: [{ url: 'x', password: 'secret' }],
  notes: 'private',
  documents_given: ['doc'],
}));

/** A Prisma stand-in that applies the where clauses these queries use, and the select. */
const buildPrisma = () => {
  // Applies plain fields, assignments.some, created_by_id, OR and AND (RBAC Phase 6.3 visibility rule)
  const matches = (l: any, where: any = {}): boolean =>
    Object.entries(where).every(([key, value]: [string, any]) => {
      if (key === 'OR') return value.some((w: any) => matches(l, w));
      if (key === 'AND') return value.every((w: any) => matches(l, w));
      if (key === 'assignments') return l.assigned.includes(value.some.sales_exec_id);
      if (key === 'created_by_id') return (l.created_by_id ?? null) === value;
      return value === undefined || l[key] === value;
    });
  const project = (l: any, select?: any) => {
    if (!select) return { ...l, assignments: l.assigned.map((id: number) => ({ sales_exec_id: id })), followups: [] };
    const out: any = {};
    for (const key of Object.keys(select)) out[key] = l[key];
    return out;
  };
  return {
    lead: {
      findMany: jest.fn(async ({ where, select }: any) => LEADS.filter((l) => matches(l, where)).map((l) => project(l, select))),
      count: jest.fn(async ({ where }: any) => LEADS.filter((l) => matches(l, where)).length),
    },
  };
};

/** Phase 6.4 grant mapping for these role names (permissions, not names, decide visibility). */
const GRANTS: Record<string, string[]> = { SALES_MANAGER: ['VIEW_LEADS', 'MANAGE_LEADS', 'VIEW_ALL_LEADS'], ADMIN: ['MANAGE_LEADS', 'VIEW_ALL_LEADS'] };
const user = (id: number, ...roles: string[]) => ({
  id,
  role: { id: 100 + id, name: roles[0], deleted_at: null, permissions: GRANTS[roles[0]] ?? [] },
  roles: roles.map((name, i) => ({ id: 200 + i, name, deleted_at: null, permissions: GRANTS[name] ?? [] })),
});
/** The same role name with no permissions at all (e.g. before the Phase 6.4 grants are applied). */
const ungranted = (id: number, name: string) => ({ id, role: { id: 100 + id, name, deleted_at: null, permissions: [] }, roles: [] });

const optionIds = async (u: any) => {
  const service = new LeadsService(buildPrisma() as any);
  return (await service.findProposalOptions(u)).map((l) => l.id);
};

const listIds = async (u: any) => {
  const service = new LeadsService(buildPrisma() as any);
  return ((await service.findAll(u, { all: 'true' })) as any[]).map((l) => l.id);
};

describe('LeadsService.findProposalOptions', () => {
  it('returns picker fields only (no credentials, notes, documents, follow-ups or assignments)', async () => {
    const prisma = buildPrisma();
    const service = new LeadsService(prisma as any);
    const [lead] = await service.findProposalOptions(user(1, 'SUPER_ADMIN'));
    expect(Object.keys(lead).sort()).toEqual(
      ['client', 'client_name', 'company_name', 'email', 'id', 'name', 'phone', 'service_required', 'status'],
    );
    const { select } = (prisma.lead.findMany.mock.calls[0] as any[])[0];
    expect(Object.keys(select).sort()).toEqual(
      ['client', 'client_id', 'company_name', 'email', 'id', 'name', 'phone', 'service_required', 'status'],
    );
    for (const hidden of ['login_credentials', 'notes', 'documents_given', 'followups', 'assignments', 'client_requirements']) {
      expect(select).not.toHaveProperty(hidden);
      expect(lead).not.toHaveProperty(hidden);
    }
  });

  it('ADMIN with the VIEW_ALL_LEADS grant sees assigned and unassigned leads (deleted leads hidden)', async () => {
    expect(await optionIds(user(20, 'ADMIN'))).toEqual([1, 2, 3]);
    expect(await optionIds(user(99, 'ADMIN'))).toEqual([1, 2, 3]); // assigned to nothing
    // ADMIN as a secondary (multi-role) role counts too
    expect(await optionIds(user(20, 'TEAM_MEMBER', 'ADMIN'))).toEqual([1, 2, 3]);
  });

  it('SALES_MANAGER with the VIEW_ALL_LEADS grant and SUPER_ADMIN still see every non-deleted lead', async () => {
    expect(await optionIds(user(2, 'SALES_MANAGER'))).toEqual([1, 2, 3]);
    expect(await optionIds(user(1, 'SUPER_ADMIN'))).toEqual([1, 2, 3]);
    expect(await optionIds({ id: 3, is_superuser: true, role: null })).toEqual([1, 2, 3]);
  });

  it('other authorized staff see only their assigned, non-deleted leads', async () => {
    expect(await optionIds(user(20, 'SALES_EXECUTIVE'))).toEqual([1]);
    expect(await optionIds(user(21, 'PROPOSAL_MANAGER'))).toEqual([2]);
    expect(await optionIds(user(22, 'LEADS_VIEWER'))).toEqual([]);
    // A deleted ADMIN role grants nothing extra
    expect(await optionIds({ id: 20, role: { id: 5, name: 'ADMIN', deleted_at: new Date('2026-12-01') }, roles: [] })).toEqual([1]);
  });

  it('the full lead list uses the same permission rule', async () => {
    expect(await listIds(user(2, 'SALES_MANAGER'))).toEqual([1, 2, 3]);
    expect(await listIds(user(20, 'SALES_EXECUTIVE'))).toEqual([1]);
  });

  it('RBAC Phase 6.4: role names alone grant nothing; a custom role with VIEW_ALL_LEADS behaves the same', async () => {
    for (const name of ['ADMIN', 'SALES_MANAGER']) {
      expect(await optionIds(ungranted(20, name))).toEqual([1]);
      expect(await listIds(ungranted(20, name))).toEqual([1]);
    }
    const custom = { id: 77, role: { id: 300, name: 'PROPOSAL_DESK', deleted_at: null, permissions: ['MANAGE_PROPOSALS', 'VIEW_ALL_LEADS'] }, roles: [] };
    expect(await optionIds(custom)).toEqual([1, 2, 3]);
    // MANAGE_LEADS / VIEW_LEADS / MANAGE_PROPOSALS alone never widen the picker
    const noWiden = { id: 78, role: { id: 301, name: 'X', deleted_at: null, permissions: ['VIEW_LEADS', 'MANAGE_LEADS', 'MANAGE_PROPOSALS'] }, roles: [] };
    expect(await optionIds(noWiden)).toEqual([]);
  });
});
