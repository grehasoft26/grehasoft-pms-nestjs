import { Test } from '@nestjs/testing';
import { CanActivate, ExecutionContext, INestApplication, UnauthorizedException } from '@nestjs/common';
import * as request from 'supertest';
import { ClientsController } from './clients.controller';
import { ClientsService } from './clients.service';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';

/**
 * RBAC Phase 6.1, F-S1: every /clients route over HTTP through the real controller and
 * PermissionsGuard (ClientsService mocked, so only authorization is under test):
 * - VIEW_CLIENTS: list, details, dashboard stats, a client's projects (the read-only pickers);
 * - MANAGE_CLIENTS: create, PUT/PATCH edit, delete, duplicate check;
 * - MANAGE_CLIENT_PORTAL: portal account create, rename, password resets, activate/deactivate,
 *   delete, invitation, audit. MANAGE_CLIENTS does not include it;
 * - CLIENT users: only the @ClientAccess routes (list, details, PATCH), scoped by ClientsService.
 */
const role = (name: string, permissions: string[]) => ({ id: name.length, name, permissions, deleted_at: null });
const USERS: Record<string, any> = {
  viewer: { id: 2, username: 'viewer', role: role('ACCOUNTS', ['VIEW_CLIENTS']) },
  manager: { id: 3, username: 'manager', role: role('SALES_OPS', ['VIEW_CLIENTS', 'MANAGE_CLIENTS']) },
  portal: { id: 4, username: 'portal-admin', role: role('SUPPORT', ['VIEW_CLIENTS', 'MANAGE_CLIENT_PORTAL']) },
  portalOnly: { id: 5, username: 'portal-only', role: role('SUPPORT2', ['MANAGE_CLIENT_PORTAL']) },
  none: { id: 6, username: 'member', role: role('TEAM_MEMBER', ['VIEW_TASKS']) },
  // A CLIENT whose role was given staff permissions (refused since Phase 6.1; must still not leak)
  client: { id: 40, username: 'client', client_id: 1, role: role('CLIENT', ['VIEW_CLIENTS', 'MANAGE_CLIENTS', 'MANAGE_CLIENT_PORTAL']) },
  plainClient: { id: 41, username: 'client2', client_id: 2, role: role('CLIENT', []) },
  super: { id: 1, username: 'owner', is_superuser: true, role: role('SUPER_ADMIN', []) },
};

type Route = { method: 'get' | 'post' | 'put' | 'patch' | 'delete'; url: string; handler: string; need: 'VIEW' | 'MANAGE' | 'PORTAL'; clientAccess?: boolean };
const ROUTES: Route[] = [
  { method: 'get', url: '/api/v1/clients', handler: 'findAll', need: 'VIEW', clientAccess: true },
  { method: 'get', url: '/api/v1/clients/dashboard-stats', handler: 'getDashboardStats', need: 'VIEW' },
  { method: 'get', url: '/api/v1/clients/5', handler: 'findOne', need: 'VIEW', clientAccess: true },
  { method: 'get', url: '/api/v1/clients/5/projects', handler: 'getClientProjects', need: 'VIEW' },
  { method: 'get', url: '/api/v1/clients/check-duplicates?company_name=X', handler: 'checkDuplicates', need: 'MANAGE' },
  { method: 'post', url: '/api/v1/clients', handler: 'create', need: 'MANAGE' },
  { method: 'put', url: '/api/v1/clients/5', handler: 'update', need: 'MANAGE' },
  { method: 'put', url: '/api/v1/clients/5/', handler: 'update', need: 'MANAGE' },
  { method: 'patch', url: '/api/v1/clients/5', handler: 'update', need: 'MANAGE', clientAccess: true },
  { method: 'delete', url: '/api/v1/clients/5', handler: 'remove', need: 'MANAGE' },
  { method: 'post', url: '/api/v1/clients/5/create-portal-account', handler: 'createPortalAccount', need: 'PORTAL' },
  { method: 'post', url: '/api/v1/clients/5/edit-portal-user-username', handler: 'editPortalUserUsername', need: 'PORTAL' },
  { method: 'post', url: '/api/v1/clients/5/reset-portal-user-password', handler: 'resetPortalUserPassword', need: 'PORTAL' },
  { method: 'post', url: '/api/v1/clients/5/toggle-portal-user-status', handler: 'togglePortalUserStatus', need: 'PORTAL' },
  { method: 'post', url: '/api/v1/clients/5/delete-portal-user', handler: 'deletePortalUser', need: 'PORTAL' },
  { method: 'get', url: '/api/v1/clients/5/portal-user-audit', handler: 'getPortalUserAudit', need: 'PORTAL' },
  { method: 'post', url: '/api/v1/clients/5/portal-users/9/send-invitation', handler: 'sendInvitation', need: 'PORTAL' },
  { method: 'post', url: '/api/v1/clients/5/portal-users/9/reset-password', handler: 'resetPasswordByPath', need: 'PORTAL' },
];
const HOLDS: Record<string, Route['need'][]> = {
  viewer: ['VIEW'],
  manager: ['VIEW', 'MANAGE'],
  portal: ['VIEW', 'PORTAL'],
  portalOnly: ['PORTAL'],
  none: [],
  super: ['VIEW', 'MANAGE', 'PORTAL'],
};

describe('clients routes: VIEW_CLIENTS / MANAGE_CLIENTS / MANAGE_CLIENT_PORTAL (Phase 6.1, HTTP)', () => {
  class TestAuthGuard implements CanActivate {
    canActivate(context: ExecutionContext) {
      const req = context.switchToHttp().getRequest();
      const user = USERS[req.headers['x-test-user']];
      if (!user) throw new UnauthorizedException();
      req.user = user;
      return true;
    }
  }
  const service: Record<string, jest.Mock> = Object.fromEntries(
    [...new Set(ROUTES.map((r) => r.handler))].map((name) => [name, jest.fn(async () => ({ ok: name }))]),
  );
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ClientsController],
      providers: [{ provide: ClientsService, useValue: service }],
    })
      .overrideGuard(JwtAuthGuard)
      .useClass(TestAuthGuard)
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });
  afterAll(async () => app.close());
  beforeEach(() => Object.values(service).forEach((fn) => fn.mockClear()));

  const call = (route: Route, user?: string) => {
    const req = (request(app.getHttpServer()) as any)[route.method](route.url);
    return user ? req.set('x-test-user', user) : req;
  };
  const okStatus = (route: Route) => (route.method === 'delete' ? 204 : route.method === 'post' ? 201 : 200);

  it('the route table covers every ClientsController handler', () => {
    const handlers = Object.getOwnPropertyNames(ClientsController.prototype).filter((n) => n !== 'constructor');
    expect([...new Set(ROUTES.map((r) => r.handler))].sort()).toEqual(
      handlers.map((h) => (h === 'updatePut' ? 'update' : h)).filter((h, i, a) => a.indexOf(h) === i).sort(),
    );
  });

  for (const [user, holds] of Object.entries(HOLDS)) {
    it(`${user}: allowed exactly where the permission is held, 403 elsewhere`, async () => {
      for (const route of ROUTES) {
        const allowed = holds.includes(route.need);
        const res = await call(route, user);
        expect([`${route.method} ${route.url}`, res.status]).toEqual([`${route.method} ${route.url}`, allowed ? okStatus(route) : 403]);
        if (!allowed) expect(service[route.handler]).not.toHaveBeenCalled();
        service[route.handler].mockClear();
      }
    });
  }

  it('MANAGE_CLIENTS does not grant portal operations; MANAGE_CLIENT_PORTAL does not grant client edits', async () => {
    for (const route of ROUTES.filter((r) => r.need === 'PORTAL')) await call(route, 'manager').expect(403);
    for (const route of ROUTES.filter((r) => r.need === 'MANAGE')) await call(route, 'portal').expect(403);
  });

  it('CLIENT users: only the @ClientAccess routes, even when the CLIENT role holds staff permissions', async () => {
    for (const user of ['client', 'plainClient']) {
      for (const route of ROUTES) {
        const res = await call(route, user);
        expect([`${user} ${route.method} ${route.url}`, res.status]).toEqual([`${user} ${route.method} ${route.url}`, route.clientAccess ? 200 : 403]);
      }
    }
  });

  it('CLIENT record scoping stays in ClientsService: the CLIENT caller is passed through unchanged', async () => {
    await request(app.getHttpServer()).get('/api/v1/clients?all=true').set('x-test-user', 'plainClient').expect(200);
    expect(service.findAll).toHaveBeenLastCalledWith(USERS.plainClient, expect.objectContaining({ all: 'true' }));
    await request(app.getHttpServer()).get('/api/v1/clients/2').set('x-test-user', 'plainClient').expect(200);
    expect(service.findOne).toHaveBeenLastCalledWith(2, USERS.plainClient);
    await request(app.getHttpServer()).patch('/api/v1/clients/2').set('x-test-user', 'plainClient').send({ phone: '1' }).expect(200);
    expect(service.update).toHaveBeenLastCalledWith(2, USERS.plainClient, { phone: '1' });
  });

  it('read-only pickers (invoice, expense, SEO forms) keep working with VIEW_CLIENTS alone', async () => {
    await request(app.getHttpServer()).get('/api/v1/clients?all=true').set('x-test-user', 'viewer').expect(200);
    await request(app.getHttpServer()).get('/api/v1/clients/5/projects').set('x-test-user', 'viewer').expect(200);
    await request(app.getHttpServer()).get('/api/v1/clients/5').set('x-test-user', 'viewer').expect(200);
  });

  it('unauthenticated requests are 401', async () => {
    for (const route of ROUTES) await call(route).expect(401);
  });
});
