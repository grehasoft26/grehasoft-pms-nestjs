import { Test } from '@nestjs/testing';
import { CanActivate, ExecutionContext, INestApplication, UnauthorizedException } from '@nestjs/common';
import * as request from 'supertest';
import { UsersController } from './users/users.controller';
import { UsersService } from './users/users.service';
import { FinancialReportsController } from './financial-reports/financial-reports.controller';
import { FinancialReportsService } from './financial-reports/financial-reports.service';
import { TrackingController } from './tracking/tracking.controller';
import { TrackingService } from './tracking/tracking.service';
import { JwtAuthGuard } from '../core/guards/jwt-auth.guard';

/**
 * RBAC Phase 6.1 over HTTP (real controllers and PermissionsGuard, services mocked):
 * - F-S3: GET /users/project-managers needs MANAGE_PROJECTS; CLIENT refused; id, name, username only.
 * - F-4.5: GET /financial/dashboard needs VIEW_FINANCIAL_REPORTS (VIEW_EXPENSES alone no longer opens it).
 * - F-4.6: GET /tracking/employee-status/summary needs MANAGE_SETTINGS; the detailed routes are unchanged.
 */
const role = (name: string, permissions: string[]) => ({ id: name.length, name, permissions, deleted_at: null });
const USERS: Record<string, any> = {
  none: { id: 2, username: 'member', role: role('TEAM_MEMBER', ['VIEW_TASKS']) },
  projectViewer: { id: 3, username: 'viewer', role: role('DESIGNER', ['VIEW_PROJECTS']) },
  projectManager: { id: 4, username: 'pm', role: role('CUSTOM_PM', ['VIEW_PROJECTS', 'MANAGE_PROJECTS']) },
  finance: { id: 5, username: 'finance', role: role('ACCOUNTS', ['VIEW_FINANCIAL_REPORTS']) },
  expensesOnly: { id: 6, username: 'expenses', role: role('ACCOUNTS2', ['VIEW_EXPENSES']) },
  settings: { id: 7, username: 'ops', role: role('OPS', ['MANAGE_SETTINGS']) },
  client: { id: 40, username: 'client', client_id: 1, role: role('CLIENT', ['MANAGE_PROJECTS', 'VIEW_FINANCIAL_REPORTS', 'MANAGE_SETTINGS']) },
  super: { id: 1, username: 'owner', role: role('SUPER_ADMIN', []) },
  superFlag: { id: 9, username: 'root', is_superuser: true, role: null },
};

describe('Phase 6.1 endpoints (HTTP)', () => {
  class TestAuthGuard implements CanActivate {
    canActivate(context: ExecutionContext) {
      const req = context.switchToHttp().getRequest();
      const user = USERS[req.headers['x-test-user']];
      if (!user) throw new UnauthorizedException();
      req.user = user;
      return true;
    }
  }
  const PICKER_ROWS = [{ id: 4, name: 'Pat Manager', username: 'pm' }];
  const usersService = { findProjectManagers: jest.fn(async () => PICKER_ROWS) };
  const DASHBOARD = { summary: { total_revenue: 1000 }, charts: [] };
  const financial = { getDashboardData: jest.fn(async () => DASHBOARD) };
  const SUMMARY = { total: 3, active: 1, idle: 1, onBreak: 0, offline: 1, disabled: 0 };
  const tracking = {
    getEmployeeStatus: jest.fn(async (id?: number) => (id ? { user_id: id, status: 'Active' } : [{ user_id: 1, status: 'Active' }])),
    getOwnEmployeeStatus: jest.fn(async (id: number) => ({ user_id: id, status: 'Active' })),
    getEmployeeStatusSummary: jest.fn(async () => SUMMARY),
  };
  let app: INestApplication;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [UsersController, FinancialReportsController, TrackingController],
      providers: [
        { provide: UsersService, useValue: usersService },
        { provide: FinancialReportsService, useValue: financial },
        { provide: TrackingService, useValue: tracking },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useClass(TestAuthGuard)
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });
  afterAll(async () => app.close());
  beforeEach(() => jest.clearAllMocks());
  const get = (url: string, user?: string) => {
    const req = request(app.getHttpServer()).get(url);
    return user ? req.set('x-test-user', user) : req;
  };

  describe('F-S3: GET /users/project-managers', () => {
    const URL = '/api/v1/users/project-managers';

    it('without MANAGE_PROJECTS: 403 (VIEW_PROJECTS alone is not enough), service not called', async () => {
      for (const user of ['none', 'projectViewer', 'finance']) await get(URL, user).expect(403);
      expect(usersService.findProjectManagers).not.toHaveBeenCalled();
    });

    it('with MANAGE_PROJECTS (custom role) and super admins: allowed, picker rows returned', async () => {
      for (const user of ['projectManager', 'super', 'superFlag']) {
        const res = await get(`${URL}/`, user).expect(200);
        expect(res.body).toEqual(PICKER_ROWS);
      }
    });

    it('CLIENT: denied, even when the CLIENT role holds MANAGE_PROJECTS', async () => {
      await get(URL, 'client').expect(403);
    });

    it('unauthenticated: 401', async () => {
      await get(URL).expect(401);
    });
  });

  describe('F-4.5: GET /financial/dashboard', () => {
    const URL = '/api/v1/financial/dashboard';

    it('VIEW_FINANCIAL_REPORTS: allowed, response unchanged', async () => {
      const res = await get(URL, 'finance').expect(200);
      expect(res.body).toEqual(DASHBOARD);
      expect(financial.getDashboardData).toHaveBeenCalledWith(USERS.finance);
    });

    it('VIEW_EXPENSES only, or neither permission: 403', async () => {
      await get(URL, 'expensesOnly').expect(403);
      await get(URL, 'none').expect(403);
      expect(financial.getDashboardData).not.toHaveBeenCalled();
    });

    it('super admins preserved; CLIENT refused', async () => {
      await get(URL, 'super').expect(200);
      await get(URL, 'superFlag').expect(200);
      await get(URL, 'client').expect(403);
    });
  });

  describe('F-4.6: GET /tracking/employee-status/summary', () => {
    const URL = '/api/v1/tracking/employee-status/summary';

    it('MANAGE_SETTINGS: the six counts only', async () => {
      const res = await get(URL, 'settings').expect(200);
      expect(res.body).toEqual(SUMMARY);
      expect(tracking.getEmployeeStatusSummary).toHaveBeenCalledTimes(1);
      // "summary" is not parsed as a user id
      expect(tracking.getEmployeeStatus).not.toHaveBeenCalled();
      await get(`${URL}/`, 'settings').expect(200);
    });

    it('without MANAGE_SETTINGS: 403; CLIENT refused; unauthenticated 401', async () => {
      await get(URL, 'none').expect(403);
      await get(URL, 'finance').expect(403);
      await get(URL, 'client').expect(403);
      await get(URL).expect(401);
      expect(tracking.getEmployeeStatusSummary).not.toHaveBeenCalled();
    });

    it('super admins preserved', async () => {
      await get(URL, 'super').expect(200);
    });

    it('the detailed endpoints are unchanged', async () => {
      const list = await get('/api/v1/tracking/employee-status/', 'settings').expect(200);
      expect(list.body).toEqual([{ user_id: 1, status: 'Active' }]);
      await get('/api/v1/tracking/employee-status', 'none').expect(403);
      // Own status without MANAGE_SETTINGS, another user's status needs it
      await get('/api/v1/tracking/employee-status/2', 'none').expect(200);
      expect(tracking.getOwnEmployeeStatus).toHaveBeenLastCalledWith(2);
      await get('/api/v1/tracking/employee-status/5', 'none').expect(403);
      await get('/api/v1/tracking/employee-status/5', 'settings').expect(200);
      expect(tracking.getEmployeeStatus).toHaveBeenLastCalledWith(5);
    });
  });
});
