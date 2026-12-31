import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { attachActiveRoles, holdsClientRole, getAssignedRoles, isClientUser } from '../core/utils/role-access.util';
import { canManageAllProjectTasks } from '../core/utils/project-scope.util';
import { usersNotClientWhere, usersWithRoleIdWhere, usersWithRoleNamesWhere } from '../core/utils/user-roles.util';
import { TasksService } from './tasks/tasks.service';
import { TaskCommentsService } from './tasks/task-comments.service';
import { TaskFilesService } from './tasks/task-files.service';
import { TaskReviewsService, reviewerRoleFor } from './tasks/task-reviews.service';
import { MilestonesService } from './projects/milestones.service';
import { ProjectsService } from './projects/projects.service';
import { ProjectMembersService } from './projects/members.service';
import { ClientsService } from './projects/clients.service';
import { LeadsService } from './crm/leads.service';
import { ProposalsService } from './proposals/proposals.service';
import { InvoicesService } from './invoices/invoices.service';
import { InvoicePaymentsService } from './invoices/invoice-payments.service';
import { ClientPortalService } from './client-portal/client-portal.service';
import { ReportsService } from './reports/reports.service';
import { SeoService } from './seo/seo.service';
import { SeoReportsService } from './seo-reports/seo-reports.service';
import { BackupsController } from './backups/backups.controller';
import { UsersService } from './users/users.service';
import { RolesService } from './roles/roles.service';

/**
 * Multi-role Phase 3: every service-level role check uses role-access.util, so it sees all of the
 * user's active roles. Expected: PROJECT_MANAGER + TEAM_MEMBER keeps project-manager rights;
 * SALES_MANAGER + SEO_MANAGER passes both modules; CLIENT stays isolated (and a stray CLIENT row
 * on staff neither isolates nor widens anything); single-role users are unchanged; deleted
 * secondary roles grant nothing.
 */
const DELETED = new Date('2026-09-01T00:00:00.000Z');
const r = (id: number, name: string, permissions: string[] = [], deleted_at: Date | null = null) => ({ id, name, permissions, deleted_at });
const SUPER = r(1, 'SUPER_ADMIN');
// RBAC Phase 6.4: fixture roles carry the Phase 6.4 grant mapping; permissions (not names) decide these rules
const ADMIN = r(2, 'ADMIN', ['MANAGE_USERS', 'MANAGE_ROLES', 'VIEW_ALL_LEADS', 'MANAGE_ALL_PROJECT_TASKS', 'MODERATE_TASK_COMMENTS', 'MODERATE_TASK_FILES', 'REVIEW_TASKS']);
const PM = r(3, 'PROJECT_MANAGER', ['MANAGE_PROJECTS', 'MANAGE_TASKS', 'VIEW_ALL_CLIENTS', 'MANAGE_ALL_PROJECT_TASKS', 'MODERATE_TASK_COMMENTS', 'MODERATE_TASK_FILES', 'REVIEW_TASKS']);
const TM = r(4, 'TEAM_MEMBER', ['VIEW_TASKS', 'MANAGE_TASKS']);
const SALES_MGR = r(5, 'SALES_MANAGER', ['MANAGE_LEADS', 'VIEW_ALL_LEADS', 'VIEW_ALL_CLIENTS']);
const SALES_EXEC = r(6, 'SALES_EXECUTIVE', ['MANAGE_LEADS']);
const CLIENT = r(7, 'CLIENT', ['VIEW_DASHBOARD']);
const SEO_MGR = r(8, 'SEO_MANAGER', ['VIEW_SEO_DASHBOARD', 'VIEW_ALL_CLIENTS']);
const SEO_EXEC = r(9, 'SEO_EXECUTIVE', ['VIEW_SEO_DASHBOARD']);
const CREDS = r(10, 'VAULT_KEEPER', ['REVEAL_CREDENTIALS']);
const deleted = (role: ReturnType<typeof r>) => ({ ...role, deleted_at: DELETED });

let nextId = 100;
/** As loaded with USER_ROLES_INCLUDE: primary `role` plus every user_roles row */
const dbUser = (primary: any, ...secondaries: any[]) => {
  const id = nextId++;
  return {
    id, username: `u${id}`, email: `u${id}@x.test`, is_superuser: false, is_active: true, deleted_at: null, client_id: null,
    role_id: primary?.id ?? null,
    role: primary,
    user_roles: [primary, ...secondaries].filter(Boolean).map((role: any) => ({ user_id: id, role_id: role.id, role })),
  };
};
/** The authenticated request user (JwtStrategy: user.role primary, user.roles active roles) */
const user = (primary: any, ...secondaries: any[]): any => attachActiveRoles(dbUser(primary, ...secondaries));

/** Prisma stand-in: listed models as given; every other model method resolves to null */
const prismaWith = (models: Record<string, any> = {}): any =>
  new Proxy(models, {
    get: (target: any, prop) =>
      prop in target ? target[prop] : typeof prop === 'string' ? new Proxy({}, { get: () => jest.fn(async () => null) }) : undefined,
  });
const anyDep: any = new Proxy({}, { get: () => jest.fn(async () => null) });
const config: any = { get: () => undefined };

const outcome = async (call: () => Promise<unknown>): Promise<string> => {
  try {
    await call();
    return 'ok';
  } catch (e: any) {
    // HttpExceptions built from an object ({ role: '...' }) carry their text in the response body
    const body = typeof e?.getResponse === 'function' ? e.getResponse() : null;
    return body && typeof body === 'object' && !('message' in body) ? JSON.stringify(body) : String(e?.message ?? e);
  }
};
const CLIENT_DENIED = /^Clients do not have permission/;

describe('shared helpers', () => {
  // RBAC Phase 6.4: isProjectManagerRole (role names) was replaced by the MANAGE_ALL_PROJECT_TASKS permission
  it('canManageAllProjectTasks: MANAGE_ALL_PROJECT_TASKS from any active role, or a super admin', () => {
    expect(canManageAllProjectTasks(user(PM))).toBe(true);
    expect(canManageAllProjectTasks(user(TM, PM))).toBe(true);
    expect(canManageAllProjectTasks(user(TM, ADMIN))).toBe(true);
    expect(canManageAllProjectTasks(user(TM))).toBe(false);
    expect(canManageAllProjectTasks(user(TM, deleted(PM)))).toBe(false);
    expect(canManageAllProjectTasks({ ...user(TM), is_superuser: true })).toBe(true);
    expect(canManageAllProjectTasks({ role: PM })).toBe(true); // loaded without user_roles: primary only, as before
    // The role name alone gives nothing; a custom role with the permission does
    expect(canManageAllProjectTasks(user(r(30, 'PROJECT_MANAGER', ['MANAGE_PROJECTS', 'MANAGE_TASKS'])))).toBe(false);
    expect(canManageAllProjectTasks(user(TM, r(31, 'DELIVERY_LEAD', ['MANAGE_ALL_PROJECT_TASKS'])))).toBe(true);
  });

  it('isClientUser keeps the role_name fallback for objects without a role', () => {
    expect(isClientUser({ role_name: 'CLIENT' } as any)).toBe(true);
    expect(isClientUser({ role: null, role_name: 'CLIENT' } as any)).toBe(true);
    expect(isClientUser({ role: PM, role_name: 'CLIENT' } as any)).toBe(false);
    expect(isClientUser({ role_name: 'TEAM_MEMBER' } as any)).toBe(false);
  });

  it('holdsClientRole / getAssignedRoles see every assignment, deleted or not (for protecting/excluding targets)', () => {
    expect(holdsClientRole(dbUser(PM, CLIENT))).toBe(true);
    expect(holdsClientRole(dbUser(deleted(CLIENT)))).toBe(true);
    expect(holdsClientRole(dbUser(PM, TM))).toBe(false);
    expect(getAssignedRoles(dbUser(PM, deleted(ADMIN), PM)).map((role) => role.name)).toEqual(['PROJECT_MANAGER', 'ADMIN']);
  });

  it('user filters match the primary role or an active secondary role (never a CLIENT secondary)', () => {
    expect(usersWithRoleNamesWhere(['SEO_EXECUTIVE'])).toEqual({
      OR: [
        { role: { name: { in: ['SEO_EXECUTIVE'] } } },
        {
          role: { deleted_at: null, name: { not: 'CLIENT' } },
          user_roles: { some: { role: { name: { in: ['SEO_EXECUTIVE'] }, deleted_at: null } } },
        },
      ],
    });
    expect(usersWithRoleNamesWhere(['CLIENT'])).toEqual({ OR: [{ role: { name: { in: ['CLIENT'] } } }] });
    expect(usersWithRoleIdWhere(3).OR[0]).toEqual({ role_id: 3 });
    expect(usersWithRoleIdWhere(3).OR[1]).toMatchObject({ user_roles: { some: { role_id: 3, role: { deleted_at: null } } } });
  });
});

describe('CLIENT isolation on every write that refused clients', () => {
  const services = () => {
    const prisma = prismaWith();
    return {
      tasks: new TasksService(prisma, anyDep, anyDep),
      comments: new TaskCommentsService(prisma),
      files: new TaskFilesService(prisma),
      reviews: new TaskReviewsService(prisma),
      milestones: new MilestonesService(prisma, anyDep, anyDep),
      projects: new ProjectsService(prisma),
      members: new ProjectMembersService(prisma, anyDep),
      leads: new LeadsService(prisma),
      proposals: new ProposalsService(prisma, anyDep, anyDep),
      invoices: new InvoicesService(prisma, anyDep, anyDep, config),
      payments: new InvoicePaymentsService(prisma, anyDep, anyDep, config),
    };
  };
  const writes: [string, (s: ReturnType<typeof services>, u: any) => Promise<unknown>][] = [
    ['tasks.create', (s, u) => s.tasks.create(u, {})],
    ['tasks.update', (s, u) => s.tasks.update(1, u, {})],
    ['taskComments.update', (s, u) => s.comments.update(1, u, {})],
    ['taskComments.remove', (s, u) => s.comments.remove(1, u)],
    ['taskFiles.create', (s, u) => s.files.create(u, {})],
    ['taskFiles.remove', (s, u) => s.files.remove(1, u)],
    ['taskReviews.create', (s, u) => s.reviews.create(u, {})],
    ['milestones.create', (s, u) => s.milestones.create(u, {})],
    ['milestones.update', (s, u) => s.milestones.update(1, u, {})],
    ['milestones.remove', (s, u) => s.milestones.remove(1, u)],
    ['projects.create', (s, u) => s.projects.create(u, {})],
    ['projects.update', (s, u) => s.projects.update(1, u, {})],
    ['projects.remove', (s, u) => s.projects.remove(1, u)],
    ['members.create', (s, u) => s.members.create(u, {})],
    ['members.update', (s, u) => s.members.update(1, u, {})],
    ['members.remove', (s, u) => s.members.remove(1, u)],
    ['leads.create', (s, u) => s.leads.create(u, {})],
    ['leads.update', (s, u) => s.leads.update(1, u, {})],
    ['leads.remove', (s, u) => s.leads.remove(1, u)],
    ['leads.convertToProject', (s, u) => s.leads.convertToProject(1, u, {})],
    ['proposals.create', (s, u) => s.proposals.create(u, {})],
    ['proposals.update', (s, u) => s.proposals.update(1, u, {})],
    ['proposals.remove', (s, u) => s.proposals.remove(1, u)],
    ['proposals.convertToProject', (s, u) => s.proposals.convertToProject(1, u)],
    ['invoices.create', (s, u) => s.invoices.create(u, {})],
    ['invoices.update', (s, u) => s.invoices.update(1, u, {})],
    ['invoices.remove', (s, u) => s.invoices.remove(1, u)],
    ['invoicePayments.create', (s, u) => s.payments.create(u, {})],
    ['invoicePayments.update', (s, u) => s.payments.update(1, u, {})],
    ['invoicePayments.remove', (s, u) => s.payments.remove(1, u)],
  ];

  it.each(writes)('%s: CLIENT (even with stray staff rows) is refused; staff with a stray CLIENT row is not treated as a client', async (_name, call) => {
    expect(await outcome(() => call(services(), user(CLIENT)))).toMatch(CLIENT_DENIED);
    expect(await outcome(() => call(services(), user(CLIENT, ADMIN, SUPER)))).toMatch(CLIENT_DENIED);
    expect(await outcome(() => call(services(), user(PM, CLIENT)))).not.toMatch(CLIENT_DENIED);
    expect(await outcome(() => call(services(), user(PM)))).not.toMatch(CLIENT_DENIED);
  });

  it('client portal: only CLIENT users, whatever else they hold', async () => {
    const portal = new ClientPortalService(prismaWith());
    expect(await outcome(() => portal.getClientNotifications(user(ADMIN)))).toBe('Unauthorized');
    expect(await outcome(() => portal.getClientNotifications(user(PM, CLIENT)))).toBe('Unauthorized');
    expect(await outcome(() => portal.markAllNotificationsRead(user(CLIENT)))).not.toBe('Unauthorized');
  });

  it('profile: CLIENT may change only profile_photo', async () => {
    const users = new UsersService(prismaWith());
    expect(await outcome(() => users.updateProfile(user(CLIENT), { name: 'x' }))).toMatch(/Clients cannot modify the field 'name'/);
    expect(await outcome(() => users.updateProfile(user(PM, CLIENT), { name: 'x' }))).not.toMatch(/Clients cannot/);
  });
});

describe('tasks: permission-based task rights across roles (RBAC Phase 6.4)', () => {
  const tasks = () => new TasksService(prismaWith(), anyDep, anyDep);
  // The target project is in scope, so the permission check decides
  const inScopeTasks = () => new TasksService(prismaWith({ project: { count: jest.fn(async () => 1) } }), anyDep, anyDep);
  const CREATE_DENIED = /You do not have permission to create tasks/;

  it('create: MANAGE_PROJECTS from any active role decides (the TEAM_MEMBER-only role-name block is gone)', async () => {
    expect(await outcome(() => inScopeTasks().create(user(TM), { project: 1 }))).toMatch(CREATE_DENIED);
    expect(await outcome(() => inScopeTasks().create(user(TM, deleted(PM)), { project: 1 }))).toMatch(CREATE_DENIED);
    expect(await outcome(() => inScopeTasks().create(user(TM, PM), { project: 1 }))).not.toMatch(CREATE_DENIED);
    expect(await outcome(() => inScopeTasks().create(user(PM, TM), { project: 1 }))).not.toMatch(CREATE_DENIED);
    expect(await outcome(() => inScopeTasks().create(user(PM), { project: 1 }))).not.toMatch(CREATE_DENIED);
    // A TEAM_MEMBER role that an administrator gave MANAGE_PROJECTS may create tasks, like any other role
    expect(await outcome(() => inScopeTasks().create(user(r(32, 'TEAM_MEMBER', ['VIEW_TASKS', 'MANAGE_PROJECTS'])), { project: 1 }))).not.toMatch(CREATE_DENIED);
  });

  it('remove: MANAGE_ALL_PROJECT_TASKS from any active role', async () => {
    expect(await outcome(() => tasks().remove(1, user(TM)))).toMatch(/You do not have permission to delete tasks/);
    expect(await outcome(() => tasks().remove(1, user(TM, deleted(ADMIN))))).toMatch(/You do not have permission to delete tasks/);
    expect(await outcome(() => tasks().remove(1, user(TM, PM)))).not.toMatch(/permission to delete tasks/);
    expect(await outcome(() => tasks().remove(1, user(r(33, 'PROJECT_MANAGER', ['MANAGE_PROJECTS']))))).toMatch(/permission to delete tasks/);
  });

  it("comments: MODERATE_TASK_COMMENTS (here on a PM secondary role) may modify others' comments; TEAM_MEMBER alone may not", async () => {
    const service = (comment: any) => {
      const s = new TaskCommentsService(prismaWith({ taskComment: { findFirst: jest.fn(async () => comment), update: jest.fn(async () => ({ ...comment, user: null })) } }));
      jest.spyOn(s as any, 'assertCommentInScope').mockResolvedValue(undefined);
      return s;
    };
    const othersComment = { id: 1, task_id: 1, user_id: 999, comment: 'x' };
    expect(await outcome(() => service(othersComment).update(1, user(TM), { comment: 'y' }))).toMatch(/only modify or delete your own/);
    expect(await outcome(() => service(othersComment).update(1, user(TM, PM), { comment: 'y' }))).toBe('ok');
  });
});

describe('task reviews: deterministic reviewer role', () => {
  it('highest-ranked active role wins, whatever the assignment order', () => {
    expect(reviewerRoleFor(user(PM, ADMIN))).toBe('ADMIN');
    expect(reviewerRoleFor(user(ADMIN, PM))).toBe('ADMIN');
    expect(reviewerRoleFor(user(TM, SUPER))).toBe('ADMIN');
    expect(reviewerRoleFor(user(TM, PM))).toBe('PM');
    expect(reviewerRoleFor(user(PM, TM))).toBe('PM');
    expect(reviewerRoleFor(user(PM, deleted(ADMIN)))).toBe('PM');
    expect(reviewerRoleFor(user(TM))).toBeNull();
    expect(reviewerRoleFor(user(TM, deleted(PM)))).toBeNull();
  });

  it('single-role results are unchanged, including is_superuser', () => {
    expect(reviewerRoleFor(user(SUPER))).toBe('ADMIN');
    expect(reviewerRoleFor(user(ADMIN))).toBe('ADMIN');
    expect(reviewerRoleFor(user(PM))).toBe('PM');
    expect(reviewerRoleFor({ ...user(PM), is_superuser: true })).toBe('PM');
    expect(reviewerRoleFor({ ...user(TM), is_superuser: true })).toBe('ADMIN');
    expect(reviewerRoleFor({ ...user(null), is_superuser: true })).toBe('ADMIN');
  });
});

describe('project members and project managers exclude any CLIENT assignment', () => {
  it('members.create rejects a user with a CLIENT secondary row (loaded with user_roles)', async () => {
    const findFirst = jest.fn();
    const members = new ProjectMembersService(prismaWith({ user: { findFirst }, projectMember: { findFirst: jest.fn(async () => ({ id: 5 })) } }), anyDep);
    jest.spyOn(members as any, 'assertProjectInScope').mockResolvedValue(undefined);

    findFirst.mockResolvedValueOnce(dbUser(TM, CLIENT));
    expect(await outcome(() => members.create(user(PM), { project: 1, user: 2 }))).toBe('{"user":"User not found."}');
    expect(findFirst.mock.calls[0][0].include).toMatchObject({ user_roles: expect.anything() });

    findFirst.mockResolvedValueOnce(dbUser(TM, PM));
    // passes the client check; fails later on the (stubbed) existing membership instead
    const error = await members.create(user(PM), { project: 1, user: 2 }).catch((e) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.getResponse()).toEqual({ error: 'This user is already assigned to this project.' });
  });

  it('projects: a project manager with a CLIENT secondary row is rejected', async () => {
    const projects = new ProjectsService(prismaWith({ user: { findFirst: jest.fn(async () => dbUser(PM, CLIENT)) } }));
    const error = await (projects as any).validateReferences({ project_manager: 5 }).catch((e: any) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.getResponse()).toEqual({ project_manager: ['Project manager not found.'] });
  });
});

describe('manager-role lists', () => {
  it('leads: VIEW_ALL_LEADS (SALES_MANAGER grant) from any active role sees every lead', () => {
    const leads: any = new LeadsService(prismaWith());
    expect(leads.canSeeAllLeads(user(SALES_MGR))).toBe(true);
    expect(leads.canSeeAllLeads(user(SALES_EXEC, SALES_MGR))).toBe(true);
    expect(leads.canSeeAllLeads(user(SEO_MGR, SALES_MGR))).toBe(true);
    expect(leads.canSeeAllLeads(user(SALES_EXEC))).toBe(false);
    expect(leads.canSeeAllLeads(user(SALES_EXEC, deleted(SALES_MGR)))).toBe(false);
  });

  it('clients list (all=true): VIEW_ALL_CLIENTS (manager-role grant) from any active role sees every client; others only their own', async () => {
    const clients = [
      { id: 1, name: 'A', company_name: 'A', portal_users: [] },
      { id: 2, name: 'B', company_name: 'B', portal_users: [] },
    ];
    const list = async (u: any) =>
      (await new ClientsService(prismaWith({ client: { findMany: jest.fn(async () => clients) } })).findAll(u, { all: 'true' })) as any[];
    expect(await list(user(SEO_EXEC))).toHaveLength(0);
    expect(await list(user(SEO_EXEC, SEO_MGR))).toHaveLength(2);
    expect(await list(user(TM, PM))).toHaveLength(2);
    expect(await list(user(TM, deleted(PM)))).toHaveLength(0);
  });

  it('backups: SUPER_ADMIN / ADMIN from any active role', () => {
    const controller: any = new BackupsController({} as any);
    expect(() => controller.checkAdminPermission(user(TM, ADMIN))).not.toThrow();
    expect(() => controller.checkAdminPermission(user(ADMIN))).not.toThrow();
    expect(() => controller.checkAdminPermission(user(TM, deleted(ADMIN)))).toThrow(ForbiddenException);
    expect(() => controller.checkAdminPermission(user(TM))).toThrow(ForbiddenException);
    expect(() => controller.checkAdminPermission({ ...user(TM), is_superuser: true })).not.toThrow();
  });
});

describe('SEO modules', () => {
  const seo = (): any => new SeoService(prismaWith(), anyDep, anyDep);
  const reports = (): any => new SeoReportsService(prismaWith(), anyDep);

  it('SALES_MANAGER + SEO_MANAGER passes both the SEO and the sales checks', () => {
    const u = user(SALES_MGR, SEO_MGR);
    expect(seo().isPrivileged(u)).toBe(true);
    expect(reports().isPrivileged(u)).toBe(true);
    expect((new LeadsService(prismaWith()) as any).canSeeAllLeads(u)).toBe(true);
  });

  it('SEO_EXECUTIVE narrows unless an SEO-privileged ROLE is also held', () => {
    expect(seo().isExecutive(user(SEO_EXEC))).toBe(true);
    expect(seo().isExecutive(user(SEO_EXEC, TM))).toBe(true); // other roles never lift it
    expect(seo().isExecutive(user(SEO_EXEC, SALES_MGR))).toBe(true);
    expect(seo().isExecutive(user(SEO_EXEC, SEO_MGR))).toBe(false);
    expect(seo().isPrivileged(user(SEO_EXEC, SEO_MGR))).toBe(true);
    expect(seo().isExecutive(user(SEO_EXEC, deleted(SEO_MGR)))).toBe(true);
    expect(seo().isPrivileged(user(SEO_EXEC, deleted(SEO_MGR)))).toBe(false);
    expect(reports().isExecutive(user(SEO_EXEC, ADMIN))).toBe(false); // ADMIN is privileged for SEO reports
    expect(seo().isExecutive(user(SEO_EXEC, ADMIN))).toBe(true); // ...but not in SeoService (unchanged lists)
  });

  it('single-role behaviour unchanged, including is_superuser + SEO_EXECUTIVE (still narrowed)', () => {
    expect(seo().isPrivileged(user(SEO_MGR))).toBe(true);
    expect(seo().isExecutive(user(SEO_MGR))).toBe(false);
    const superExec = { ...user(SEO_EXEC), is_superuser: true };
    expect(seo().isPrivileged(superExec)).toBe(true);
    expect(seo().isExecutive(superExec)).toBe(true);
    expect(reports().isExecutive(superExec)).toBe(true);
    expect(seo().isClient(user(CLIENT))).toBe(true);
    expect(seo().isClient(user(PM, CLIENT))).toBe(false);
  });

  it('websites: a manager who is also an executive sees every website', async () => {
    const findMany = jest.fn(async () => []);
    await new SeoService(prismaWith({ sEOWebsite: { findMany } }), anyDep, anyDep).getWebsites(user(SEO_EXEC, SEO_MGR));
    expect((findMany.mock.calls[0] as any[])[0].where).toBeUndefined();
    await new SeoService(prismaWith({ sEOWebsite: { findMany } }), anyDep, anyDep).getWebsites(user(SEO_EXEC, TM));
    expect((findMany.mock.calls[1] as any[])[0].where).toEqual({ assigned_executive_id: expect.any(Number) });
  });

  it('team performance lists SEO executives by primary or secondary role', async () => {
    const findMany = jest.fn(async () => []);
    await new SeoService(prismaWith({ user: { findMany } }), anyDep, anyDep).getTeamPerformance(user(SEO_MGR));
    expect((findMany.mock.calls[0] as any[])[0].where).toEqual(usersWithRoleNamesWhere(['SEO_EXECUTIVE']));
  });
});

describe('dashboard stats', () => {
  const stats = async (u: any) => {
    const projectMember = { findMany: jest.fn(async () => []) };
    const prisma = prismaWith({
      projectMember,
      project: { findMany: jest.fn(async () => []) },
      task: { findMany: jest.fn(async () => []) },
      taskAssignment: { findMany: jest.fn(async () => []) },
      reminder: { findMany: jest.fn(async () => []) },
      client: { count: jest.fn(async () => 0) },
      invoice: { findMany: jest.fn(async () => []) },
      invoicePayment: { findMany: jest.fn(async () => []) },
    });
    const body: any = await new ReportsService(prisma).getDashboardStats(u).catch((e) => ({ error: e.message }));
    return { body, teamMemberBranch: projectMember.findMany.mock.calls.length > 0 };
  };

  it('TEAM_MEMBER-only users get the team-member stats; with another role, that role\'s staff stats', async () => {
    expect((await stats(user(TM))).teamMemberBranch).toBe(true);
    expect((await stats(user(TM, deleted(PM)))).teamMemberBranch).toBe(true);
    expect((await stats(user(TM, PM))).teamMemberBranch).toBe(false);
    expect((await stats(user(PM, TM))).teamMemberBranch).toBe(false);
  });

  it('CLIENT users get client stats only', async () => {
    expect((await stats(user(CLIENT))).body.is_client).toBe(true);
    expect((await stats(user(PM, CLIENT))).body.is_client).toBeUndefined();
  });
});

describe('users: protection of target accounts covers every assigned role', () => {
  const manager = () => user(r(20, 'HR_MANAGER', ['MANAGE_USERS']));
  const service = (target: any) =>
    new UsersService(prismaWith({ user: { findFirst: jest.fn(async () => target), update: jest.fn(async () => target) } }));

  it('a secondary ADMIN or SUPER_ADMIN role protects the account (update and delete)', async () => {
    expect(await outcome(() => service(dbUser(TM, ADMIN)).update(manager(), 1, { password: 'New-pass-123' }))).toMatch(
      /Only Super Admins can change password of an account that has the ADMIN role/,
    );
    expect(await outcome(() => service(dbUser(TM, SUPER)).update(manager(), 1, { name: 'x' }))).toMatch(/Only Super Admins can modify other Super Admin accounts/);
    expect(await outcome(() => service(dbUser(TM, SUPER)).remove(manager(), 1))).toBe('Only Super Admins can delete Super Admin accounts.');
    expect(await outcome(() => service(dbUser(TM, ADMIN)).remove(manager(), 1))).toBe('Only Super Admins can delete accounts that have the ADMIN role.');
  });

  it('a deleted secondary privileged role still protects the account (it could be restored)', async () => {
    expect(await outcome(() => service(dbUser(TM, deleted(ADMIN))).remove(manager(), 1))).toBe(
      'Only Super Admins can delete accounts that have the ADMIN role.',
    );
  });

  it('secondary roles granting credential or unheld permissions protect the account', async () => {
    expect(await outcome(() => service(dbUser(TM, CREDS)).remove(manager(), 1))).toMatch(/credential permissions \(REVEAL_CREDENTIALS\)/);
    expect(await outcome(() => service(dbUser(TM, PM)).remove(manager(), 1))).toMatch(/permissions you do not have \(.*MANAGE_PROJECTS/);
    // A requester holding those permissions through a secondary role may proceed
    expect(await outcome(() => service(dbUser(TM, PM)).remove(user(r(20, 'HR_MANAGER', ['MANAGE_USERS']), PM, TM), 1))).toBe('ok');
  });

  it('single-role targets are protected exactly as before', async () => {
    expect(await outcome(() => service(dbUser(ADMIN)).remove(manager(), 1))).toBe('Only Super Admins can delete accounts that have the ADMIN role.');
    expect(await outcome(() => service(dbUser(TM)).remove(user(r(20, 'HR_MANAGER', ['MANAGE_USERS', 'VIEW_TASKS', 'MANAGE_TASKS'])), 1))).toBe('ok');
  });

  it('PM picker and role filters include active secondary holders', async () => {
    const findMany = jest.fn(async () => []);
    const users = new UsersService(
      prismaWith({ user: { findMany, count: jest.fn(async () => 0) }, employee: { findMany: jest.fn(async () => []) } }),
    );
    await users.findProjectManagers();
    // RBAC Phase 6.1: the role filter (active secondary holders included) is combined with a staff-only
    // clause, and the picker selects only id, name and username
    const pickerQuery = (findMany.mock.calls[0] as any[])[0];
    expect(pickerQuery.where.AND).toEqual([usersWithRoleNamesWhere(['PROJECT_MANAGER', 'SUPER_ADMIN']), usersNotClientWhere()]);
    expect(pickerQuery.where).toMatchObject({ deleted_at: null, is_active: true });
    expect(pickerQuery.select).toEqual({ id: true, name: true, username: true });
    await users.findAll({ role: '3', all: 'true' });
    expect((findMany.mock.calls[1] as any[])[0].where.AND).toEqual([usersWithRoleIdWhere(3)]);
  });
});

describe('roles: own roles cannot be changed by non-super-admins', () => {
  it('covers secondary roles too', () => {
    const roles: any = new RolesService(prismaWith());
    const requester = user(r(20, 'HR_MANAGER', ['MANAGE_ROLES']), PM);
    expect(() => roles.assertNotOwnRole(requester, { id: 20 }, 'modify')).toThrow(/your own account/);
    expect(() => roles.assertNotOwnRole(requester, { id: PM.id }, 'delete')).toThrow(/your own account/);
    expect(() => roles.assertNotOwnRole(requester, { id: TM.id }, 'modify')).not.toThrow();
    expect(() => roles.assertNotOwnRole(user(TM, SUPER), { id: TM.id }, 'modify')).not.toThrow(); // super admin
  });
});
