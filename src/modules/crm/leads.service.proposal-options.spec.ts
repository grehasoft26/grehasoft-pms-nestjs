import { LeadsService } from './leads.service';

/**
 * GET /leads/proposal-options (proposal creation's lead picker, VIEW_LEADS or MANAGE_PROPOSALS): picker fields
 * only; non-deleted leads; SUPER_ADMIN, SALES_MANAGER and ADMIN see every lead, other staff only assigned ones.
 * The full lead list (findAll) keeps its own rule: ADMIN sees only assigned leads there.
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
  const matches = (l: any, where: any) =>
    (where.deleted_at === undefined || l.deleted_at === where.deleted_at) &&
    (!where.assignments || l.assigned.includes(where.assignments.some.sales_exec_id));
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

const user = (id: number, ...roles: string[]) => ({
  id,
  role: { id: 100 + id, name: roles[0], deleted_at: null },
  roles: roles.map((name, i) => ({ id: 200 + i, name, deleted_at: null })),
});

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

  it('ADMIN sees assigned and unassigned leads (deleted leads hidden)', async () => {
    expect(await optionIds(user(20, 'ADMIN'))).toEqual([1, 2, 3]);
    expect(await optionIds(user(99, 'ADMIN'))).toEqual([1, 2, 3]); // assigned to nothing
    // ADMIN as a secondary (multi-role) role counts too
    expect(await optionIds(user(20, 'TEAM_MEMBER', 'ADMIN'))).toEqual([1, 2, 3]);
  });

  it('SALES_MANAGER and SUPER_ADMIN still see every non-deleted lead', async () => {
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

  it('the full lead list keeps its own rule: ADMIN still sees only assigned leads there', async () => {
    expect(await listIds(user(20, 'ADMIN'))).toEqual([1]);
    expect(await listIds(user(2, 'SALES_MANAGER'))).toEqual([1, 2, 3]);
    expect(await listIds(user(20, 'SALES_EXECUTIVE'))).toEqual([1]);
  });
});
