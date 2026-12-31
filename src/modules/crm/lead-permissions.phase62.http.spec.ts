import { Test } from '@nestjs/testing';
import { CanActivate, ExecutionContext, INestApplication, UnauthorizedException } from '@nestjs/common';
import * as request from 'supertest';
import { LeadsController } from './leads.controller';
import { LeadsService } from './leads.service';
import { LeadAssignmentsController } from './lead-assignments.controller';
import { LeadAssignmentsService } from './lead-assignments.service';
import { LeadFollowupsController } from './lead-followups.controller';
import { LeadFollowupsService } from './lead-followups.service';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';

/**
 * RBAC Phase 6.2: every lead, lead-assignment and lead-follow-up route over HTTP (real controllers and
 * PermissionsGuard, services mocked). Reads need VIEW_LEADS; every mutation needs MANAGE_LEADS, which
 * the Leads page now also requires for its write controls. Record scope (assigned leads only for
 * non-managers) stays in the services and receives the caller (lead-scope.phase61.spec covers it).
 * CLIENT users are refused everywhere, whatever their role holds.
 */
const role = (name: string, permissions: string[]) => ({ id: name.length, name, permissions, deleted_at: null });
const USERS: Record<string, any> = {
  viewer: { id: 2, username: 'viewer', role: role('CUSTOM_SALES_VIEW', ['VIEW_LEADS']) },
  manager: { id: 3, username: 'manager', role: role('CUSTOM_SALES', ['VIEW_LEADS', 'MANAGE_LEADS']) },
  manageOnly: { id: 4, username: 'manage-only', role: role('CUSTOM_WRITER', ['MANAGE_LEADS']) },
  none: { id: 5, username: 'member', role: role('TEAM_MEMBER', ['VIEW_TASKS']) },
  client: { id: 40, username: 'client', client_id: 1, role: role('CLIENT', ['VIEW_LEADS', 'MANAGE_LEADS']) },
  super: { id: 1, username: 'owner', role: role('SUPER_ADMIN', []) },
  // RBAC Phase 6.7: conversion also needs MANAGE_CLIENTS and MANAGE_PROJECTS
  converter: { id: 6, username: 'converter', role: role('CUSTOM_CONVERTER', ['VIEW_LEADS', 'MANAGE_LEADS', 'MANAGE_CLIENTS', 'MANAGE_PROJECTS']) },
};

type Route = { method: 'get' | 'post' | 'patch' | 'delete'; url: string; service: 'leads' | 'assignments' | 'followups'; handler: string; need: 'VIEW' | 'MANAGE' | 'CONVERT' };
const ROUTES: Route[] = [
  { method: 'get', url: '/api/v1/leads', service: 'leads', handler: 'findAll', need: 'VIEW' },
  { method: 'get', url: '/api/v1/leads/7', service: 'leads', handler: 'findOne', need: 'VIEW' },
  { method: 'post', url: '/api/v1/leads', service: 'leads', handler: 'create', need: 'MANAGE' },
  { method: 'patch', url: '/api/v1/leads/7', service: 'leads', handler: 'update', need: 'MANAGE' },
  { method: 'delete', url: '/api/v1/leads/7', service: 'leads', handler: 'remove', need: 'MANAGE' },
  { method: 'post', url: '/api/v1/leads/7/convert_to_project', service: 'leads', handler: 'convertToProject', need: 'CONVERT' },
  { method: 'get', url: '/api/v1/lead-assignments?lead_id=7', service: 'assignments', handler: 'findAll', need: 'VIEW' },
  { method: 'get', url: '/api/v1/lead-assignments/11', service: 'assignments', handler: 'findOne', need: 'VIEW' },
  { method: 'post', url: '/api/v1/lead-assignments', service: 'assignments', handler: 'create', need: 'MANAGE' },
  { method: 'delete', url: '/api/v1/lead-assignments/11', service: 'assignments', handler: 'remove', need: 'MANAGE' },
  { method: 'get', url: '/api/v1/lead-followups?lead_id=7', service: 'followups', handler: 'findAll', need: 'VIEW' },
  { method: 'get', url: '/api/v1/lead-followups/101', service: 'followups', handler: 'findOne', need: 'VIEW' },
  { method: 'post', url: '/api/v1/lead-followups', service: 'followups', handler: 'create', need: 'MANAGE' },
  { method: 'patch', url: '/api/v1/lead-followups/101', service: 'followups', handler: 'update', need: 'MANAGE' },
  { method: 'delete', url: '/api/v1/lead-followups/101', service: 'followups', handler: 'remove', need: 'MANAGE' },
];
const HOLDS: Record<string, Route['need'][]> = {
  viewer: ['VIEW'],
  manager: ['VIEW', 'MANAGE'],
  manageOnly: ['MANAGE'],
  none: [],
  client: [],
  super: ['VIEW', 'MANAGE', 'CONVERT'],
  converter: ['VIEW', 'MANAGE', 'CONVERT'],
};

describe('lead routes: VIEW_LEADS reads, MANAGE_LEADS mutations (Phase 6.2, HTTP)', () => {
  class TestAuthGuard implements CanActivate {
    canActivate(context: ExecutionContext) {
      const req = context.switchToHttp().getRequest();
      const user = USERS[req.headers['x-test-user']];
      if (!user) throw new UnauthorizedException();
      req.user = user;
      return true;
    }
  }
  const mockService = (names: string[]) => Object.fromEntries(names.map((n) => [n, jest.fn(async () => ({ ok: n }))]));
  const services: Record<Route['service'], Record<string, jest.Mock>> = {
    leads: mockService(['findAll', 'findOne', 'create', 'update', 'remove', 'convertToProject', 'findProposalOptions']),
    assignments: mockService(['findAll', 'findOne', 'create', 'remove']),
    followups: mockService(['findAll', 'findOne', 'create', 'update', 'remove']),
  };
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [LeadsController, LeadAssignmentsController, LeadFollowupsController],
      providers: [
        { provide: LeadsService, useValue: services.leads },
        { provide: LeadAssignmentsService, useValue: services.assignments },
        { provide: LeadFollowupsService, useValue: services.followups },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useClass(TestAuthGuard)
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });
  afterAll(async () => app.close());
  beforeEach(() => Object.values(services).forEach((s) => Object.values(s).forEach((fn) => fn.mockClear())));

  const call = (route: Route, user?: string) => {
    const req = (request(app.getHttpServer()) as any)[route.method](route.url);
    return user ? req.set('x-test-user', user) : req;
  };
  const okStatus = (route: Route) => (route.method === 'delete' ? 204 : route.method === 'post' ? 201 : 200);

  for (const [user, holds] of Object.entries(HOLDS)) {
    it(`${user}: allowed exactly where the permission is held, 403 elsewhere (service not reached)`, async () => {
      for (const route of ROUTES) {
        const allowed = holds.includes(route.need);
        const res = await call(route, user);
        expect([`${route.method} ${route.url}`, res.status]).toEqual([`${route.method} ${route.url}`, allowed ? okStatus(route) : 403]);
        if (!allowed) expect(services[route.service][route.handler]).not.toHaveBeenCalled();
      }
    });
  }

  it('the caller reaches every lead service call, so record scope is applied there', async () => {
    await call(ROUTES[0], 'viewer');
    expect(services.leads.findAll).toHaveBeenLastCalledWith(USERS.viewer, expect.anything());
    await request(app.getHttpServer()).post('/api/v1/lead-assignments').set('x-test-user', 'manager').send({ lead: 7, sales_exec: 3 }).expect(201);
    expect(services.assignments.create).toHaveBeenLastCalledWith(USERS.manager, { lead: 7, sales_exec: 3 });
    await request(app.getHttpServer()).delete('/api/v1/lead-assignments/11').set('x-test-user', 'manager').expect(204);
    expect(services.assignments.remove).toHaveBeenLastCalledWith(11, USERS.manager);
    await request(app.getHttpServer()).patch('/api/v1/lead-followups/101').set('x-test-user', 'manager').send({ status: 'done' }).expect(200);
    expect(services.followups.update).toHaveBeenLastCalledWith(101, USERS.manager, { status: 'done' });
    await request(app.getHttpServer()).get('/api/v1/lead-followups/101').set('x-test-user', 'viewer').expect(200);
    expect(services.followups.findOne).toHaveBeenLastCalledWith(101, USERS.viewer);
  });

  it('unauthenticated requests are 401', async () => {
    for (const route of ROUTES) await call(route).expect(401);
  });
});
