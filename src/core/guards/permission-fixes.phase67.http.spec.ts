import { Test } from '@nestjs/testing';
import { CanActivate, ExecutionContext, INestApplication, UnauthorizedException } from '@nestjs/common';
import { PATH_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import * as fs from 'fs';
import * as path from 'path';
import * as request from 'supertest';
import { JwtAuthGuard } from './jwt-auth.guard';
import { ReportsController } from '../../modules/reports/reports.controller';
import { ReportsService } from '../../modules/reports/reports.service';
import { InvoicesController } from '../../modules/invoices/invoices.controller';
import { InvoicesService } from '../../modules/invoices/invoices.service';
import { ExpenseCategoriesController } from '../../modules/expenses/expense-categories.controller';
import { ExpensesService } from '../../modules/expenses/expenses.service';
import { LeadsController } from '../../modules/crm/leads.controller';
import { LeadsService } from '../../modules/crm/leads.service';
import { ProposalsController } from '../../modules/proposals/proposals.controller';
import { ProposalsService } from '../../modules/proposals/proposals.service';
import {
  DomainsController,
  InfrastructureSummaryController,
  ServersController,
  CredentialsController,
} from '../../modules/infrastructure/infrastructure.controller';
import { InfrastructureService } from '../../modules/infrastructure/infrastructure.service';
import { AssetRenewalsService } from '../../modules/infrastructure/asset-renewals.service';
import { WebsiteCredentialsService } from '../../modules/infrastructure/website-credentials.service';
import { UsersController } from '../../modules/users/users.controller';
import { UsersService } from '../../modules/users/users.service';
import { KNOWN_PERMISSIONS, PERMISSION_DEFINITIONS } from '../utils/permission-catalog';
import { attachActiveRoles, getEffectiveAccess, hasEffectivePermission } from '../utils/role-access.util';
import { canConvertToClientProject } from '../utils/conversion-access.util';
import { RolesService } from '../../modules/roles/roles.service';

/**
 * RBAC Phase 6.7 (approved permission independence fixes), with the real PermissionsGuard and real controllers:
 * 1. Quarterly Report: MANAGE_SETTINGS; its invoice revenue only with VIEW_INVOICES or MANAGE_INVOICES.
 * 2. Expense Categories: MANAGE_EXPENSES (MANAGE_SETTINGS no longer grants anything there).
 * 3. Lead / proposal conversion: MANAGE_CLIENTS AND MANAGE_PROJECTS, on top of the route permission.
 * 4. VIEW_INFRASTRUCTURE: read-only domain list/details and summary (MANAGE_INFRASTRUCTURE includes it).
 * 5. Lead assignee picker: GET /users/lead-assignees with MANAGE_LEADS, minimal fields.
 * 6. The duplicate GET /invoices/analytics of ReportsController is gone; InvoicesController serves it.
 * All decisions are permission-based: role names below are arbitrary labels.
 */
const role = (id: number, name: string, permissions: string[], extra: object = {}) => ({ id, name, permissions, deleted_at: null, ...extra });
const user = (id: number, primary: any, secondary: any[] = [], extra: object = {}) =>
  attachActiveRoles({ id, username: `u${id}`, role: primary, role_id: primary?.id, user_roles: [primary, ...secondary].map((r) => ({ role: r })), is_superuser: false, ...extra });
const staff = (id: number, permissions: string[], name = `CUSTOM_${id}`) => user(id, role(100 + id, name, permissions));

const USERS: Record<string, any> = {
  super: user(1, role(1, 'SUPER_ADMIN', [])),
  none: staff(2, ['VIEW_DASHBOARD']),
  client: user(3, role(7, 'CLIENT', ['VIEW_DASHBOARD']), [], { client_id: 1 }),
  // A CLIENT role carrying staff permissions in its data still gets nothing (portal isolation)
  pollutedClient: user(4, role(8, 'CLIENT', ['VIEW_DASHBOARD', 'MANAGE_SETTINGS', 'VIEW_INVOICES', 'MANAGE_EXPENSES', 'MANAGE_LEADS', 'MANAGE_CLIENTS', 'MANAGE_PROJECTS', 'VIEW_INFRASTRUCTURE', 'MANAGE_PROPOSALS']), [], { client_id: 1 }),
  // 1. Quarterly Report
  settings: staff(10, ['MANAGE_SETTINGS']),
  settingsViewInvoices: staff(11, ['MANAGE_SETTINGS', 'VIEW_INVOICES']),
  settingsManageInvoices: staff(12, ['MANAGE_SETTINGS', 'MANAGE_INVOICES']),
  viewInvoices: staff(13, ['VIEW_INVOICES']),
  // 2. Expense Categories
  manageExpenses: staff(20, ['MANAGE_EXPENSES']),
  viewExpenses: staff(21, ['VIEW_EXPENSES']),
  // 3. Conversion (every combination, each with the route's own permission)
  leadsClientsProjects: staff(30, ['MANAGE_LEADS', 'MANAGE_CLIENTS', 'MANAGE_PROJECTS']),
  leadsClients: staff(31, ['MANAGE_LEADS', 'MANAGE_CLIENTS']),
  leadsProjects: staff(32, ['MANAGE_LEADS', 'MANAGE_PROJECTS']),
  leadsOnly: staff(33, ['MANAGE_LEADS']),
  proposalsClientsProjects: staff(34, ['MANAGE_PROPOSALS', 'MANAGE_CLIENTS', 'MANAGE_PROJECTS']),
  proposalsClients: staff(35, ['MANAGE_PROPOSALS', 'MANAGE_CLIENTS']),
  proposalsProjects: staff(36, ['MANAGE_PROPOSALS', 'MANAGE_PROJECTS']),
  proposalsOnly: staff(37, ['MANAGE_PROPOSALS']),
  clientsProjectsOnly: staff(38, ['MANAGE_CLIENTS', 'MANAGE_PROJECTS']),
  // Multi-role: the conversion permissions come from three different roles
  splitRoles: user(39, role(139, 'SALES_DESK', ['MANAGE_LEADS', 'MANAGE_PROPOSALS']), [role(140, 'CLIENT_DESK', ['MANAGE_CLIENTS']), role(141, 'DELIVERY', ['MANAGE_PROJECTS'])]),
  // ... and losing one of them (deleted role) removes the conversion right
  splitRolesOneDeleted: user(42, role(142, 'SALES_DESK', ['MANAGE_LEADS', 'MANAGE_PROPOSALS']), [role(143, 'CLIENT_DESK', ['MANAGE_CLIENTS']), role(144, 'DELIVERY', ['MANAGE_PROJECTS'], { deleted_at: new Date('2026-12-01') })]),
  // 4. Infrastructure
  infraViewer: staff(50, ['VIEW_INFRASTRUCTURE']),
  infraManager: staff(51, ['MANAGE_INFRASTRUCTURE']),
  credentialManager: staff(52, ['MANAGE_CREDENTIALS']),
  revealer: staff(53, ['REVEAL_CREDENTIALS']),
  // 5. Lead assignee picker
  leadManager: staff(60, ['MANAGE_LEADS']),
  leadViewer: staff(61, ['VIEW_LEADS']),
  userManager: staff(62, ['MANAGE_USERS']),
};

class TestAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const u = USERS[req.headers['x-test-user']];
    if (!u) throw new UnauthorizedException();
    req.user = u;
    return true;
  }
}

const mockService = () =>
  new Proxy({} as Record<string | symbol, any>, {
    get: (target, prop) => {
      if (prop === 'then' || typeof prop === 'symbol') return undefined;
      if (!(prop in target)) target[prop] = jest.fn(async () => ({ ok: String(prop) }));
      return target[prop];
    },
  });

const services: Record<string, any> = {};
let app: INestApplication;

beforeAll(async () => {
  for (const name of ['reports', 'invoices', 'expenses', 'leads', 'proposals', 'infra', 'renewals', 'websiteCredentials', 'users']) services[name] = mockService();
  const moduleRef = await Test.createTestingModule({
    // InvoicesController before ReportsController, as in AppModule
    controllers: [
      InvoicesController, ReportsController, ExpenseCategoriesController, LeadsController, ProposalsController,
      InfrastructureSummaryController, ServersController, DomainsController, CredentialsController, UsersController,
    ],
    providers: [
      { provide: ReportsService, useValue: services.reports },
      { provide: InvoicesService, useValue: services.invoices },
      { provide: ExpensesService, useValue: services.expenses },
      { provide: LeadsService, useValue: services.leads },
      { provide: ProposalsService, useValue: services.proposals },
      { provide: InfrastructureService, useValue: services.infra },
      { provide: AssetRenewalsService, useValue: services.renewals },
      { provide: WebsiteCredentialsService, useValue: services.websiteCredentials },
      { provide: UsersService, useValue: services.users },
    ],
  })
    .overrideGuard(JwtAuthGuard)
    .useClass(TestAuthGuard)
    .compile();
  app = moduleRef.createNestApplication();
  await app.init();
});
afterAll(async () => app.close());
beforeEach(() => Object.values(services).forEach((s) => Object.values(s).forEach((fn: any) => fn.mockClear?.())));

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
const call = (method: Method, url: string, who: string) => (request(app.getHttpServer()) as any)[method](url).set('x-test-user', who).send({});
const statusOf = async (method: Method, url: string, who: string) => (await call(method, url, who)).status;
const ok = (s: number) => s >= 200 && s < 300;
/** Which of the users may call the route (2xx) — every other user must get 403. */
const expectAccess = async (method: Method, url: string, allowed: string[]) => {
  for (const who of Object.keys(USERS)) {
    const s = await statusOf(method, url, who);
    expect({ route: `${method} ${url}`, who, allowed: ok(s) }).toEqual({ route: `${method} ${url}`, who, allowed: allowed.includes(who) });
    if (!allowed.includes(who)) expect(s).toBe(403);
  }
};

// ============================================================================================ 1
describe('1. Quarterly Report: MANAGE_SETTINGS, revenue only with invoice read access', () => {
  it('route: MANAGE_SETTINGS (alone or with invoice permissions) and super admin; VIEW_INVOICES alone, none and CLIENT get 403', async () => {
    await expectAccess('get', '/api/v1/dashboard/quarterly-report', ['super', 'settings', 'settingsViewInvoices', 'settingsManageInvoices']);
  });

  it('the controller passes the caller to the service (the revenue decision is per user)', async () => {
    await call('get', '/api/v1/dashboard/quarterly-report', 'settings');
    expect(services.reports.getQuarterlyReport).toHaveBeenCalledWith(USERS.settings);
  });

  const prismaFor = () => ({
    project: { findMany: jest.fn(async () => [{ status: 'in_progress' }, { status: 'done' }]) },
    task: { findMany: jest.fn(async () => [{ status: 'done' }, { status: 'todo' }, { status: 'done' }, { status: 'todo' }]) },
    invoice: { findMany: jest.fn(async () => [{ total: '1000.50' }, { total: 499.5 }, { total: null }]) },
  });

  it.each([
    ['settingsViewInvoices', 1500],
    ['settingsManageInvoices', 1500],
    ['super', 1500],
  ])('%s: revenue is calculated exactly as before', async (who, revenue) => {
    const prisma = prismaFor();
    const report = await new ReportsService(prisma as any).getQuarterlyReport(USERS[who]);
    expect(report).toEqual({ project_summary: 1, efficiency: 50, tasks_created: 4, tasks_done: 2, revenue, satisfaction: 4.5 });
    expect(prisma.invoice.findMany).toHaveBeenCalledTimes(1);
  });

  it.each(['settings', 'pollutedClient', 'none'])('%s: revenue is null and no invoice is read; the other figures are unchanged', async (who) => {
    const prisma = prismaFor();
    const report = await new ReportsService(prisma as any).getQuarterlyReport(USERS[who]);
    expect(report).toEqual({ project_summary: 1, efficiency: 50, tasks_created: 4, tasks_done: 2, revenue: null, satisfaction: 4.5 });
    expect(prisma.invoice.findMany).not.toHaveBeenCalled();
  });

  it('the reporting period is unchanged (1 April – 30 June of the current year)', async () => {
    const prisma = prismaFor();
    await new ReportsService(prisma as any).getQuarterlyReport(USERS.super);
    const year = new Date().getFullYear();
    const period = { created_at: { gte: new Date(`${year}-04-01T00:00:00.000Z`), lte: new Date(`${year}-06-30T23:59:59.999Z`) } };
    for (const model of [prisma.project, prisma.task, prisma.invoice]) expect((model.findMany.mock.calls as any[])[0][0]).toEqual({ where: period });
  });
});

// ============================================================================================ 2
describe('2. Expense Categories: MANAGE_EXPENSES controls them; MANAGE_SETTINGS grants nothing', () => {
  it('list: MANAGE_EXPENSES or VIEW_EXPENSES (the expense list filter), super admin', async () => {
    await expectAccess('get', '/api/v1/expense-categories', ['super', 'manageExpenses', 'viewExpenses']);
  });

  it.each([
    ['post', '/api/v1/expense-categories'],
    ['put', '/api/v1/expense-categories/1'],
    // PATCH is registered as its own handler since the Phase 6.7 follow-up (previously 404: only PUT was registered)
    ['patch', '/api/v1/expense-categories/1'],
    ['delete', '/api/v1/expense-categories/1'],
  ] as [Method, string][])('%s %s: MANAGE_EXPENSES and super admin only (not MANAGE_SETTINGS, not VIEW_EXPENSES)', async (method, url) => {
    await expectAccess(method, url, ['super', 'manageExpenses']);
  });

  it('category CRUD still reaches the unchanged service methods', async () => {
    await call('post', '/api/v1/expense-categories', 'manageExpenses');
    await call('put', '/api/v1/expense-categories/5', 'manageExpenses');
    await call('delete', '/api/v1/expense-categories/5', 'manageExpenses');
    expect(services.expenses.createCategory).toHaveBeenCalledTimes(1);
    expect(services.expenses.updateCategory).toHaveBeenCalledWith(5, {});
    expect(services.expenses.deleteCategory).toHaveBeenCalledWith(5);
  });
});

// ============================================================================================ 3
describe('3. Lead / proposal conversion: MANAGE_CLIENTS and MANAGE_PROJECTS are both mandatory', () => {
  it.each([
    ['leadsClientsProjects', true],
    ['leadsClients', false],
    ['leadsProjects', false],
    ['leadsOnly', false],
  ])('lead conversion, %s → allowed %s (service not reached when denied)', async (who, allowed) => {
    const s = await statusOf('post', '/api/v1/leads/7/convert_to_project', who as string);
    expect(s).toBe(allowed ? 201 : 403);
    if (!allowed) expect(services.leads.convertToProject).not.toHaveBeenCalled();
  });

  it.each([
    ['proposalsClientsProjects', true],
    ['proposalsClients', false],
    ['proposalsProjects', false],
    ['proposalsOnly', false],
  ])('proposal conversion, %s → allowed %s (service not reached when denied)', async (who, allowed) => {
    const s = await statusOf('post', '/api/v1/proposals/7/convert', who as string);
    expect(s).toBe(allowed ? 201 : 403);
    if (!allowed) expect(services.proposals.convertToProject).not.toHaveBeenCalled();
  });

  it('every user: lead conversion needs MANAGE_LEADS + both; proposal conversion MANAGE_PROPOSALS + both', async () => {
    await expectAccess('post', '/api/v1/leads/7/convert_to_project', ['super', 'leadsClientsProjects', 'splitRoles']);
    await expectAccess('post', '/api/v1/proposals/7/convert', ['super', 'proposalsClientsProjects', 'splitRoles']);
  });

  it('the route permission is still needed: MANAGE_CLIENTS + MANAGE_PROJECTS alone convert nothing', async () => {
    expect(await statusOf('post', '/api/v1/leads/7/convert_to_project', 'clientsProjectsOnly')).toBe(403);
    expect(await statusOf('post', '/api/v1/proposals/7/convert', 'clientsProjectsOnly')).toBe(403);
  });

  it('the caller and body reach the unchanged services, so lead/proposal scope and validations still apply there', async () => {
    await (request(app.getHttpServer()) as any).post('/api/v1/leads/7/convert_to_project').set('x-test-user', 'leadsClientsProjects').send({ client: { name: 'A' } });
    expect(services.leads.convertToProject).toHaveBeenCalledWith(7, USERS.leadsClientsProjects, { client: { name: 'A' } });
    await call('post', '/api/v1/proposals/9/convert', 'proposalsClientsProjects');
    expect(services.proposals.convertToProject).toHaveBeenCalledWith(9, USERS.proposalsClientsProjects);
  });

  it('helper: union across active roles, removal with the role, super admin, never CLIENT', () => {
    expect(canConvertToClientProject(USERS.splitRoles)).toBe(true);
    expect(canConvertToClientProject(USERS.splitRolesOneDeleted)).toBe(false);
    expect(canConvertToClientProject(USERS.super)).toBe(true);
    expect(canConvertToClientProject(USERS.pollutedClient)).toBe(false);
    expect(canConvertToClientProject(null)).toBe(false);
  });
});

// ============================================================================================ 4
describe('4. VIEW_INFRASTRUCTURE: read-only domains and summary', () => {
  it.each(['/api/v1/infrastructure/domains', '/api/v1/infrastructure/domains?all=true', '/api/v1/infrastructure/domains/1', '/api/v1/infrastructure/summary'])(
    'GET %s: VIEW_INFRASTRUCTURE, MANAGE_INFRASTRUCTURE, super admin; signed in alone, credential permissions and CLIENT get 403',
    async (url) => {
      await expectAccess('get', url, ['super', 'infraViewer', 'infraManager']);
    },
  );

  it.each([
    ['post', '/api/v1/infrastructure/domains'],
    ['put', '/api/v1/infrastructure/domains/1'],
    ['patch', '/api/v1/infrastructure/domains/1'],
    ['delete', '/api/v1/infrastructure/domains/1'],
    ['post', '/api/v1/infrastructure/domains/1/renew'],
    ['post', '/api/v1/infrastructure/domains/1/renewal-failed'],
    ['get', '/api/v1/infrastructure/domains/1/renewals'],
    ['get', '/api/v1/infrastructure/domains/1/renewal-preview'],
    ['get', '/api/v1/infrastructure/domains/check-name?name=a.test'],
    ['post', '/api/v1/infrastructure/servers'],
    ['patch', '/api/v1/infrastructure/servers/1'],
    ['delete', '/api/v1/infrastructure/servers/1'],
    ['post', '/api/v1/infrastructure/credentials'],
  ] as [Method, string][])('%s %s: still MANAGE_INFRASTRUCTURE only (VIEW_INFRASTRUCTURE grants no write)', async (method, url) => {
    await expectAccess(method, url, ['super', 'infraManager']);
  });

  it('server records and credential metadata keep their own rules (VIEW_INFRASTRUCTURE adds nothing there)', async () => {
    await expectAccess('get', '/api/v1/infrastructure/servers/1', ['super', 'infraManager', 'credentialManager', 'revealer']);
    await expectAccess('get', '/api/v1/infrastructure/credentials', ['super', 'infraManager', 'credentialManager', 'revealer']);
    // expiry-only server list: unchanged (open to signed-in users for the notification center)
    expect(await statusOf('get', '/api/v1/infrastructure/servers?fields=expiry', 'none')).toBe(200);
  });

  it('the caller reaches the service, whose project scope is unchanged', async () => {
    await call('get', '/api/v1/infrastructure/domains?all=true', 'infraViewer');
    expect(services.infra.getDomains).toHaveBeenCalledWith(USERS.infraViewer, { all: 'true' });
    await call('get', '/api/v1/infrastructure/domains/4', 'infraViewer');
    expect(services.infra.getDomainById).toHaveBeenCalledWith(USERS.infraViewer, 4);

    // Real service: a VIEW_INFRASTRUCTURE user still sees only the domains of their projects
    const prisma: any = {
      projectMember: { findMany: jest.fn(async () => [{ project_id: 10 }]) },
      domain: { findMany: jest.fn(async () => []) },
    };
    const svc = new InfrastructureService(prisma, {} as any, {} as any);
    await svc.getDomains(USERS.infraViewer, { all: 'true' });
    expect(prisma.projectMember.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { user_id: USERS.infraViewer.id } }));
    expect(prisma.domain.findMany.mock.calls[0][0].where.project_id).toEqual({ in: [10] });
  });
});

// ============================================================================================ 5
describe('5. Lead assignee picker: GET /users/lead-assignees with MANAGE_LEADS', () => {
  it('MANAGE_LEADS (without MANAGE_USERS) and super admin; MANAGE_USERS alone, VIEW_LEADS, none and CLIENT get 403', async () => {
    const allowed = Object.keys(USERS).filter((k) => k === 'super' || (hasEffectivePermission(USERS[k], 'MANAGE_LEADS') && USERS[k].role?.name !== 'CLIENT'));
    expect(allowed).toEqual(expect.arrayContaining(['super', 'leadManager', 'leadsOnly']));
    expect(allowed).not.toContain('userManager');
    await expectAccess('get', '/api/v1/users/lead-assignees', allowed);
  });

  it('the general user list still requires MANAGE_USERS (a lead manager is refused)', async () => {
    await expectAccess('get', '/api/v1/users?all=true&role_name=SALES_EXECUTIVE,SALES_MANAGER&is_active=true', ['super', 'userManager']);
  });

  it('service: same eligibility as before (active, not deleted, SALES_EXECUTIVE/SALES_MANAGER primary or active secondary role, never CLIENT), minimal fields', async () => {
    const findMany = jest.fn(async () => [{ id: 5, name: 'Asha', username: 'asha' }]);
    const svc = new UsersService({ user: { findMany } } as any);
    expect(await svc.findLeadAssignees()).toEqual([{ id: 5, name: 'Asha', username: 'asha' }]);
    const args: any = (findMany.mock.calls as any[])[0][0];
    expect(args.select).toEqual({ id: true, name: true, username: true });
    expect(args.where).toMatchObject({ deleted_at: null, is_active: true });
    const where = JSON.stringify(args.where);
    expect(where).toContain('SALES_EXECUTIVE');
    expect(where).toContain('SALES_MANAGER');
    expect(where).toContain('CLIENT'); // the not-a-client condition
    // Same role-name filter the previous /users/?role_name=... request applied (primary or active secondary role)
    const previous = jest.fn(async () => []);
    await new UsersService({ user: { findMany: previous }, employee: { findMany: jest.fn(async () => []) } } as any)
      .findAll({ all: 'true', role_name: 'SALES_EXECUTIVE,SALES_MANAGER', is_active: 'true' });
    expect(args.where.AND[0]).toEqual((previous.mock.calls as any[])[0][0].where.AND[0]);
    expect(args.orderBy).toEqual({ name: 'asc' });
  });

  it('the picker reads no password, token or profile field', async () => {
    const findMany = jest.fn(async () => []);
    await new UsersService({ user: { findMany } } as any).findLeadAssignees();
    const args: any = (findMany.mock.calls as any[])[0][0];
    expect(args.include).toBeUndefined();
    expect(Object.keys(args.select).sort()).toEqual(['id', 'name', 'username']);
  });
});

// ============================================================================================ 6
describe('6. GET /invoices/analytics: one route, served by InvoicesController', () => {
  const routesOf = (controller: any) => {
    const base = Reflect.getMetadata(PATH_METADATA, controller);
    return Object.getOwnPropertyNames(controller.prototype)
      .filter((m) => m !== 'constructor' && Reflect.getMetadata(METHOD_METADATA, controller.prototype[m]) !== undefined)
      .flatMap((m) => ([] as string[]).concat(Reflect.getMetadata(PATH_METADATA, controller.prototype[m])).map((p) => `${base}/${p}`.replace(/\/+/g, '/').replace(/^\//, '')));
  };

  it('ReportsController no longer declares it; InvoicesController does', () => {
    expect(routesOf(ReportsController).some((r) => r.includes('invoices/analytics'))).toBe(false);
    expect((ReportsController.prototype as any).getInvoiceAnalytics).toBeUndefined();
    expect((ReportsService.prototype as any).getInvoiceAnalytics).toBeUndefined();
    expect(routesOf(InvoicesController)).toContain('api/v1/invoices/analytics');
  });

  it('HTTP: answered by InvoicesService.getAnalytics with the caller and query; same permissions as before', async () => {
    const res = await (request(app.getHttpServer()) as any).get('/api/v1/invoices/analytics?month=2026-11').set('x-test-user', 'viewInvoices');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: 'getAnalytics' });
    expect(services.invoices.getAnalytics).toHaveBeenCalledWith(USERS.viewInvoices, { month: '2026-11' });
    await expectAccess('get', '/api/v1/invoices/analytics', ['super', 'settingsViewInvoices', 'settingsManageInvoices', 'viewInvoices']);
  });

  it('unrelated reports routes are still there', () => {
    expect(routesOf(ReportsController).sort()).toEqual(['api/v1/dashboard/quarterly-report', 'api/v1/dashboard/stats']);
  });
});

// ============================================================================================ 7
describe('7. VIEW_INFRASTRUCTURE in the catalogue and Role Management; no automatic grant', () => {
  it('is a catalogue entry (55 permissions since Holidays added MANAGE_HOLIDAYS and Leave added MANAGE_LEAVE), in Administration, with a read-only description', () => {
    expect(KNOWN_PERMISSIONS).toHaveLength(55);
    const def = PERMISSION_DEFINITIONS.find((p) => p.id === 'VIEW_INFRASTRUCTURE')!;
    expect(def).toMatchObject({ category: 'Administration', label: 'View infrastructure' });
    expect(def.description).toMatch(/Read-only/);
    expect(PERMISSION_DEFINITIONS.find((p) => p.id === 'MANAGE_SETTINGS')!.description).not.toMatch(/expense categories/i);
  });

  it('Role Management lists it as assignable and a custom role can store it', async () => {
    const store: any[] = [];
    const prisma: any = {
      role: {
        findFirst: jest.fn(async ({ where }: any) => store.find((r) => (where.id === undefined || r.id === where.id) && (where.name === undefined || r.name === where.name)) ?? null),
        create: jest.fn(async ({ data }: any) => {
          const row = { id: 60, deleted_at: null, ...data };
          store.push(row);
          return row;
        }),
      },
    };
    const svc = new RolesService(prisma);
    const catalog = svc.getPermissionCatalog(USERS.super);
    expect(catalog.permissions.find((p: any) => p.id === 'VIEW_INFRASTRUCTURE')).toMatchObject({ assignable: true });
    const created = await svc.create({ name: 'infra auditor', permissions: ['VIEW_INFRASTRUCTURE'] }, USERS.super);
    expect(created.data).toMatchObject({ name: 'INFRA_AUDITOR', permissions: ['VIEW_INFRASTRUCTURE'] });
  });

  it('no built-in role name grants it; super admins have it; staff only through their roles', () => {
    for (const name of ['ADMIN', 'PROJECT_MANAGER', 'TEAM_MEMBER', 'SALES_MANAGER', 'SALES_EXECUTIVE', 'SEO_MANAGER', 'SEO_EXECUTIVE']) {
      expect(hasEffectivePermission(user(70, role(70, name, [])), 'VIEW_INFRASTRUCTURE')).toBe(false);
    }
    expect(getEffectiveAccess(USERS.super).effective_permissions).toContain('VIEW_INFRASTRUCTURE');
    expect(hasEffectivePermission(USERS.pollutedClient, 'VIEW_INFRASTRUCTURE')).toBe(false);
  });

  it('the seed data does not grant it to any role', () => {
    const seed = path.resolve(__dirname, '..', '..', '..', 'prisma', 'seed.ts');
    if (fs.existsSync(seed)) expect(fs.readFileSync(seed, 'utf8')).not.toContain('VIEW_INFRASTRUCTURE');
  });
});
