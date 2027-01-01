import { Test } from '@nestjs/testing';
import { CanActivate, ExecutionContext, INestApplication, UnauthorizedException } from '@nestjs/common';
import * as fs from 'fs';
import * as path from 'path';
import * as request from 'supertest';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { attachActiveRoles } from '../../core/utils/role-access.util';
import { KNOWN_PERMISSIONS, LEAVE_MANAGE_PERMISSION, PERMISSION_DEFINITIONS } from '../../core/utils/permission-catalog';
import { LEAVE_CLIENT_PORTAL_MESSAGE, LeaveController } from './leave.controller';
import { LeaveService } from './leave.service';
import { LEAVE_NO_WORKING_DAYS, LEAVE_OVERLAP, LEAVE_STATUS_CHANGED, canTransition, countLeaveDays } from './leave-rules';

/**
 * Leave over HTTP with the real controller, the real PermissionsGuard and the real LeaveService on an in-memory
 * Prisma fake.
 * - me/... routes: every signed-in staff user, always for themselves (Desktop Tracker); clients refused.
 * - Every other route: MANAGE_LEAVE from any active role (multi-role union); super admins bypass. Role names mean nothing.
 */
const role = (id: number, name: string, permissions: string[]) => ({ id, name, permissions, deleted_at: null });
const user = (id: number, primary: any, secondary: any[] = [], extra: object = {}) =>
  attachActiveRoles({
    id,
    name: `User ${id}`,
    username: `u${id}`,
    role: primary,
    role_id: primary?.id,
    user_roles: [primary, ...secondary].map((r) => ({ role: r })),
    is_superuser: false,
    ...extra,
  });

const USERS: Record<string, any> = {
  super: user(1, role(1, 'SUPER_ADMIN', [])),
  manager: user(2, role(102, 'HR_DESK', [LEAVE_MANAGE_PERMISSION])),
  // Holds MANAGE_LEAVE only through a secondary role
  secondary: user(3, role(103, 'CUSTOM_A', ['VIEW_DASHBOARD']), [role(203, 'CUSTOM_B', [LEAVE_MANAGE_PERMISSION])]),
  employee: user(4, role(104, 'DEVELOPER', ['VIEW_DASHBOARD'])),
  colleague: user(5, role(105, 'DEVELOPER', ['VIEW_DASHBOARD'])),
  // Named like an admin, without MANAGE_LEAVE: an ordinary employee here
  adminNamed: user(6, role(106, 'ADMIN', ['VIEW_DASHBOARD', 'MANAGE_SETTINGS', 'MANAGE_HOLIDAYS'])),
  client: user(7, role(7, 'CLIENT', ['VIEW_DASHBOARD']), [], { client_id: 1 }),
  pollutedClient: user(8, role(8, 'CLIENT', ['VIEW_DASHBOARD', LEAVE_MANAGE_PERMISSION]), [], { client_id: 1 }),
};

class TestAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const found = USERS[req.headers['x-test-user']];
    if (!found) throw new UnauthorizedException();
    req.user = found;
    return true;
  }
}

const d = (key: string) => new Date(`${key}T00:00:00.000Z`);

/** Users as stored (for the employee list, the target checks and joining dates). */
const DB_USERS: any[] = [
  { id: 1, name: 'Super', username: 'super', employee_code: null, joining_date: null, deleted_at: null, is_active: true, status: 'active', role: role(1, 'SUPER_ADMIN', []), user_roles: [] },
  { id: 2, name: 'Manager', username: 'manager', employee_code: 'GS-26-002', joining_date: null, deleted_at: null, is_active: true, status: 'active', role: role(102, 'HR_DESK', []), user_roles: [] },
  { id: 4, name: 'Employee', username: 'employee', employee_code: 'GS-26-004', joining_date: d('2026-01-05'), deleted_at: null, is_active: true, status: 'active', role: role(104, 'DEVELOPER', []), user_roles: [] },
  { id: 5, name: 'Colleague', username: 'colleague', employee_code: 'GS-27-005', joining_date: d('2027-03-15'), deleted_at: null, is_active: true, status: 'active', role: role(105, 'DEVELOPER', []), user_roles: [] },
  { id: 7, name: 'Client', username: 'client', employee_code: null, joining_date: null, deleted_at: null, is_active: true, status: 'active', role: role(7, 'CLIENT', []), user_roles: [] },
  { id: 9, name: 'Left', username: 'left', employee_code: null, joining_date: null, deleted_at: null, is_active: false, status: 'inactive', role: role(104, 'DEVELOPER', []), user_roles: [] },
];

const fakePrisma = () => {
  const requests: any[] = [];
  const history: any[] = [];
  const holidays: any[] = [];
  let nextId = 1;
  let nextHistoryId = 1;
  const person = (id: number | null) => (id ? { id, name: `User ${id}` } : null);
  const inStatus = (row: any, cond: any) => (typeof cond === 'string' ? row.status === cond : cond?.in ? cond.in.includes(row.status) : true);
  const matches = (row: any, where: any = {}) => {
    if (where.id !== undefined && row.id !== where.id) return false;
    if (where.user_id !== undefined && row.user_id !== where.user_id) return false;
    if (where.status !== undefined && !inStatus(row, where.status)) return false;
    if (where.start_date?.lte && row.start_date > where.start_date.lte) return false;
    if (where.end_date?.gte && row.end_date < where.end_date.gte) return false;
    if (where.end_date?.gt && row.end_date <= where.end_date.gt) return false;
    return true;
  };
  const withRelations = (row: any) => ({
    ...row,
    user: (() => {
      const u = DB_USERS.find((x) => x.id === row.user_id);
      return u ? { id: u.id, name: u.name, username: u.username, employee_code: u.employee_code } : null;
    })(),
    reviewed_by: person(row.reviewed_by_id),
    created_by: person(row.created_by_id),
    history: history
      .filter((h) => h.leave_request_id === row.id)
      .sort((a, b) => a.created_at.getTime() - b.created_at.getTime() || a.id - b.id)
      .map((h) => ({ ...h, actor: person(h.actor_id) })),
  });
  const sorted = (list: any[]) => [...list].sort((a, b) => b.start_date.getTime() - a.start_date.getTime() || b.id - a.id);
  const prisma: any = {
    requests,
    history,
    holidays,
    queries: [] as string[],
    $queryRaw: jest.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      prisma.queries.push(strings.join('?') + ' ' + JSON.stringify(values));
      return [];
    }),
    $transaction: jest.fn(async (fn: any) => fn(prisma)),
    holiday: {
      findMany: jest.fn(async ({ where }: any) =>
        holidays.filter((h) => h.deleted_at === null && h.holiday_date >= where.holiday_date.gte && h.holiday_date <= where.holiday_date.lte),
      ),
    },
    user: {
      findFirst: jest.fn(async ({ where }: any) => DB_USERS.find((u) => u.id === where.id) ?? null),
      findMany: jest.fn(async ({ where }: any) =>
        DB_USERS.filter((u) => u.deleted_at === where.deleted_at && u.is_active === where.is_active && u.status === where.status),
      ),
    },
    leaveRequest: {
      findMany: jest.fn(async ({ where, skip = 0, take }: any) => {
        const list = sorted(requests.filter((r) => matches(r, where))).map(withRelations);
        return list.slice(skip, take ? skip + take : undefined);
      }),
      findFirst: jest.fn(async ({ where, orderBy }: any) => {
        let list = requests.filter((r) => matches(r, where));
        list = orderBy?.start_date === 'asc' ? [...list].sort((a, b) => a.start_date - b.start_date) : sorted(list);
        return list[0] ? withRelations(list[0]) : null;
      }),
      count: jest.fn(async ({ where }: any) => requests.filter((r) => matches(r, where)).length),
      create: jest.fn(async ({ data }: any) => {
        const now = new Date();
        const row = { id: nextId++, review_note: null, reviewed_by_id: null, reviewed_at: null, created_by_id: null, created_at: now, updated_at: now, ...data };
        requests.push(row);
        return { id: row.id };
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const hit = requests.filter((r) => matches(r, where));
        for (const row of hit) Object.assign(row, data, { updated_at: new Date() });
        return { count: hit.length };
      }),
    },
    leaveRequestHistory: {
      create: jest.fn(async ({ data }: any) => {
        const row = { id: nextHistoryId++, created_at: new Date(Date.now() + nextHistoryId), ...data };
        history.push(row);
        return row;
      }),
    },
  };
  return prisma;
};

/** 2027-03-10 (Wednesday) 11:30 in Asia/Kolkata. Second Saturday of March 2027: the 13th; Sunday: the 14th. */
const NOW = new Date('2027-03-10T06:00:00.000Z');

describe('Leave HTTP (Desktop Tracker requests, PMS review, permissions)', () => {
  let app: INestApplication;
  let prisma: any;
  let service: LeaveService;

  const as = (who: string) => ({
    get: (url: string) => request(app.getHttpServer()).get(url).set('x-test-user', who),
    post: (url: string, body: object = {}) => request(app.getHttpServer()).post(url).set('x-test-user', who).send(body),
  });
  const apply = (who: string, body: object) => as(who).post('/api/v1/leave/me/requests', { day_type: 'FULL', reason: 'Family function', ...body });
  const seed = (extra: object) => {
    const row = {
      id: prisma.requests.length + 500,
      user_id: 4,
      start_date: d('2027-03-22'),
      end_date: d('2027-03-22'),
      day_type: 'FULL',
      days: 1,
      reason: 'Seeded',
      status: 'PENDING',
      source: 'DESKTOP_TRACKER',
      review_note: null,
      reviewed_by_id: null,
      reviewed_at: null,
      created_by_id: 4,
      created_at: NOW,
      updated_at: NOW,
      ...extra,
    };
    prisma.requests.push(row);
    return row;
  };

  beforeEach(async () => {
    prisma = fakePrisma();
    service = new LeaveService(prisma);
    service.clock = () => NOW;
    const moduleRef = await Test.createTestingModule({
      controllers: [LeaveController],
      providers: [{ provide: LeaveService, useValue: service }],
    })
      .overrideGuard(JwtAuthGuard)
      .useClass(TestAuthGuard)
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  describe('catalogue and rules', () => {
    it('defines MANAGE_LEAVE once, in the HR category', () => {
      const defs = PERMISSION_DEFINITIONS.filter((p) => p.id === 'MANAGE_LEAVE');
      expect(defs).toHaveLength(1);
      expect(defs[0].category).toBe('HR');
      expect(KNOWN_PERMISSIONS.includes('MANAGE_LEAVE')).toBe(true);
      expect(LEAVE_MANAGE_PERMISSION).toBe('MANAGE_LEAVE');
    });

    it('checks no role names in the leave module', () => {
      for (const file of ['leave.controller.ts', 'leave.service.ts', 'leave-rules.ts']) {
        const source = fs.readFileSync(path.join(__dirname, file), 'utf8');
        expect(source).not.toMatch(/['"](SUPER_ADMIN|ADMIN|PROJECT_MANAGER|HR|DEVELOPER|TEAM_MEMBER)['"]/);
        expect(source).not.toMatch(/is_superuser/);
      }
    });

    it('counts working days only and allows the agreed status changes', () => {
      const count = countLeaveDays('2027-03-11', '2027-03-15', 'FULL', new Map([['2027-03-12', 'Local festival']]));
      expect(count.days).toBe(2);
      expect(count.working_dates).toEqual(['2027-03-11', '2027-03-15']);
      expect(count.non_working.map((n) => `${n.date} ${n.kind}`)).toEqual(['2027-03-12 HOLIDAY', '2027-03-13 SECOND_SATURDAY', '2027-03-14 SUNDAY']);
      expect(countLeaveDays('2027-03-11', '2027-03-11', 'HALF', new Map()).days).toBe(0.5);
      expect(countLeaveDays('2027-03-14', '2027-03-14', 'HALF', new Map()).days).toBe(0);
      expect(canTransition('PENDING', 'CANCELLED', 'EMPLOYEE')).toBe(true);
      expect(canTransition('PENDING', 'APPROVED', 'EMPLOYEE')).toBe(false);
      expect(canTransition('APPROVED', 'CANCELLED', 'EMPLOYEE')).toBe(false);
      expect(canTransition('APPROVED', 'CANCELLED', 'MANAGER')).toBe(true);
      expect(canTransition('REJECTED', 'APPROVED', 'MANAGER')).toBe(false);
      expect(canTransition('CANCELLED', 'PENDING', 'MANAGER')).toBe(false);
    });
  });

  describe('employee (Desktop Tracker): apply', () => {
    it('creates a PENDING request for the signed-in employee only, counting working days, with a history entry', async () => {
      prisma.holidays.push({ holiday_date: d('2027-03-12'), name: 'Local festival', deleted_at: null });
      const res = await apply('employee', { start_date: '2027-03-11', end_date: '2027-03-15', user_id: 5, status: 'APPROVED', source: 'PMS' }).expect(201);

      expect(res.body).toMatchObject({
        employee: { id: 4, name: 'Employee' },
        start_date: '2027-03-11',
        end_date: '2027-03-15',
        day_type: 'FULL',
        days: 2,
        status: 'PENDING',
        source: 'DESKTOP_TRACKER',
        reviewed_by: null,
        review_note: null,
      });
      expect(prisma.requests[0]).toMatchObject({ user_id: 4, created_by_id: 4 });
      expect(prisma.history).toEqual([expect.objectContaining({ leave_request_id: 1, from_status: null, to_status: 'PENDING', actor_id: 4 })]);
      // The employee's users row is locked while checking overlaps
      expect(prisma.queries[0]).toContain('FOR UPDATE');
      expect(prisma.queries[0]).toContain('[4]');
    });

    it('accepts a half day on one working date (0.5) and today; refuses a half-day range', async () => {
      const half = await apply('employee', { start_date: '2027-03-10', end_date: '2027-03-10', day_type: 'half' }).expect(201);
      expect(half.body).toMatchObject({ day_type: 'HALF', days: 0.5 });
      const range = await apply('employee', { start_date: '2027-03-11', end_date: '2027-03-12', day_type: 'HALF' }).expect(400);
      expect(range.body.message).toMatch(/half day must be a single date/i);
    });

    it.each([
      [{ start_date: '2027-03-09', end_date: '2027-03-09' }, /today or a later date/],
      [{ start_date: '2027-03-12', end_date: '2027-03-11' }, /on or after the From date/],
      [{ start_date: '2027-03-11', end_date: '2027-05-11' }, /at most 60 days/],
      [{ start_date: '', end_date: '2027-03-11' }, /From date is required/],
      [{ start_date: '2027-02-30', end_date: '2027-03-11' }, /valid date/],
      [{ start_date: '2027-03-11T00:00', end_date: '2027-03-11' }, /valid date/],
      [{ start_date: '2027-03-11', end_date: '2027-03-11', day_type: 'QUARTER' }, /FULL or HALF/],
      [{ start_date: '2027-03-11', end_date: '2027-03-11', reason: 42 }, /Reason must be text/],
      [{ start_date: '2027-03-11', end_date: '2027-03-11', reason: 'x'.repeat(1001) }, /at most 1000/],
    ])('refuses %j', async (body, message) => {
      const res = await apply('employee', body).expect(400);
      expect(res.body.message).toMatch(message);
      expect(prisma.requests).toHaveLength(0);
    });

    it('accepts a request without a reason (missing, null or blank is stored as an empty string); 1000 characters is the limit', async () => {
      const missing = await apply('employee', { start_date: '2027-03-11', end_date: '2027-03-11', reason: undefined }).expect(201);
      expect(missing.body).toMatchObject({ status: 'PENDING', reason: '' });
      await apply('employee', { start_date: '2027-03-12', end_date: '2027-03-12', reason: null }).expect(201);
      await apply('employee', { start_date: '2027-03-15', end_date: '2027-03-15', reason: '   ' }).expect(201);
      const full = await apply('employee', { start_date: '2027-03-16', end_date: '2027-03-16', reason: `  ${'x'.repeat(1000)}  ` }).expect(201);
      expect(full.body.reason).toHaveLength(1000);
      expect(prisma.requests.map((r: any) => r.reason)).toEqual(['', '', '', 'x'.repeat(1000)]);
    });

    it('refuses dates without a working day (400 LEAVE_NO_WORKING_DAYS)', async () => {
      const res = await apply('employee', { start_date: '2027-03-13', end_date: '2027-03-14' }).expect(400);
      expect(res.body).toMatchObject({ code: LEAVE_NO_WORKING_DAYS });
      expect(res.body.non_working).toHaveLength(2);
      await apply('employee', { start_date: '2027-03-14', end_date: '2027-03-14', day_type: 'HALF' }).expect(400);
    });

    it('refuses leave before the joining date', async () => {
      const res = await apply('colleague', { start_date: '2027-03-11', end_date: '2027-03-11' }).expect(400);
      expect(res.body.message).toMatch(/joining date \(15-03-2027\)/);
    });

    it('refuses an overlap with a pending or approved request (409 LEAVE_OVERLAP); rejected and cancelled ones free the dates', async () => {
      seed({ start_date: d('2027-03-22'), end_date: d('2027-03-24'), status: 'APPROVED' });
      const res = await apply('employee', { start_date: '2027-03-24', end_date: '2027-03-25' }).expect(409);
      expect(res.body).toMatchObject({ code: LEAVE_OVERLAP, overlap: { start_date: '2027-03-22', end_date: '2027-03-24', status: 'APPROVED' } });
      seed({ start_date: d('2027-04-05'), end_date: d('2027-04-05'), status: 'REJECTED' });
      seed({ start_date: d('2027-04-06'), end_date: d('2027-04-06'), status: 'CANCELLED' });
      await apply('employee', { start_date: '2027-04-05', end_date: '2027-04-06' }).expect(201);
      // Another employee's leave never blocks
      await apply('adminNamed', { start_date: '2027-03-22', end_date: '2027-03-22' }).expect(201);
    });

    it('previews the day count, the non-working days and an overlap without saving', async () => {
      seed({ start_date: d('2027-03-16'), end_date: d('2027-03-16') });
      const res = await as('employee').post('/api/v1/leave/me/requests/preview', { start_date: '2027-03-12', end_date: '2027-03-16', day_type: 'FULL', reason: 'Trip' }).expect(200);
      expect(res.body).toMatchObject({ days: 3, calendar_days: 5, working_dates: ['2027-03-12', '2027-03-15', '2027-03-16'], overlap: { start_date: '2027-03-16' } });
      expect(res.body.non_working.map((n: any) => n.label)).toEqual(['Second Saturday', 'Sunday']);
      expect(prisma.requests).toHaveLength(1);
    });
  });

  describe('employee (Desktop Tracker): my requests and cancel', () => {
    it('lists only the signed-in employee\'s requests, with the review note and status', async () => {
      seed({ user_id: 4, status: 'REJECTED', review_note: 'Release week', reviewed_by_id: 2, reviewed_at: NOW });
      seed({ user_id: 5, start_date: d('2027-03-25'), end_date: d('2027-03-25'), reason: 'Colleague secret' });
      const res = await as('employee').get('/api/v1/leave/me/requests').expect(200);
      expect(res.body.today).toBe('2027-03-10');
      expect(res.body.requests).toHaveLength(1);
      expect(res.body.requests[0]).toMatchObject({ status: 'REJECTED', review_note: 'Release week', reviewed_by: { id: 2 } });
      expect(JSON.stringify(res.body)).not.toContain('Colleague secret');
    });

    it('cancels an own PENDING request with a history entry; not an approved one; another employee\'s is not found', async () => {
      const mine = seed({ user_id: 4 });
      const res = await as('employee').post(`/api/v1/leave/me/requests/${mine.id}/cancel`, { note: 'Plans changed' }).expect(200);
      expect(res.body).toMatchObject({ status: 'CANCELLED', status_note: 'Plans changed', reviewed_by: null });
      expect(prisma.history.at(-1)).toMatchObject({ from_status: 'PENDING', to_status: 'CANCELLED', actor_id: 4 });

      const approved = seed({ user_id: 4, start_date: d('2027-03-29'), end_date: d('2027-03-29'), status: 'APPROVED' });
      const refused = await as('employee').post(`/api/v1/leave/me/requests/${approved.id}/cancel`).expect(409);
      expect(refused.body).toMatchObject({ code: LEAVE_STATUS_CHANGED, status: 'APPROVED' });

      const theirs = seed({ user_id: 5, start_date: d('2027-03-30'), end_date: d('2027-03-30') });
      await as('employee').post(`/api/v1/leave/me/requests/${theirs.id}/cancel`).expect(404);
      expect(prisma.requests.find((r: any) => r.id === theirs.id).status).toBe('PENDING');
    });

    it('employees cannot approve, reject, list everyone or add leave', async () => {
      const mine = seed({ user_id: 4 });
      for (const who of ['employee', 'adminNamed']) {
        await as(who).post(`/api/v1/leave/requests/${mine.id}/approve`).expect(403);
        await as(who).post(`/api/v1/leave/requests/${mine.id}/reject`).expect(403);
        await as(who).post(`/api/v1/leave/requests/${mine.id}/cancel`).expect(403);
        await as(who).get('/api/v1/leave/requests').expect(403);
        await as(who).get(`/api/v1/leave/requests/${mine.id}`).expect(403);
        await as(who).get('/api/v1/leave/summary').expect(403);
        await as(who).get('/api/v1/leave/employees').expect(403);
        await as(who).post('/api/v1/leave/requests', { user_id: 4, start_date: '2027-03-11', end_date: '2027-03-11', reason: 'x' }).expect(403);
      }
      expect(prisma.requests[0].status).toBe('PENDING');
    });
  });

  describe('MANAGE_LEAVE (PMS): review', () => {
    it('approves with a note; the employee then sees APPROVED; a second decision is refused (409)', async () => {
      const req = seed({ user_id: 4 });
      const res = await as('manager').post(`/api/v1/leave/requests/${req.id}/approve`, { note: 'Enjoy' }).expect(200);
      expect(res.body).toMatchObject({ status: 'APPROVED', review_note: 'Enjoy', reviewed_by: { id: 2 }, status_note: 'Enjoy' });
      expect(res.body.history.map((h: any) => `${h.from_status}->${h.to_status}`)).toEqual(['PENDING->APPROVED']);

      const mine = await as('employee').get('/api/v1/leave/me/requests').expect(200);
      expect(mine.body.requests[0]).toMatchObject({ id: req.id, status: 'APPROVED', review_note: 'Enjoy' });

      const again = await as('secondary').post(`/api/v1/leave/requests/${req.id}/reject`, { note: 'Too late' }).expect(409);
      expect(again.body).toMatchObject({ code: LEAVE_STATUS_CHANGED, status: 'APPROVED' });
      expect(prisma.requests[0]).toMatchObject({ status: 'APPROVED', review_note: 'Enjoy', reviewed_by_id: 2 });
    });

    it('rejects (secondary role holder); the employee sees REJECTED with the note', async () => {
      const req = seed({ user_id: 4 });
      await as('secondary').post(`/api/v1/leave/requests/${req.id}/reject`, { note: 'Release week' }).expect(200);
      const mine = await as('employee').get('/api/v1/leave/me/requests').expect(200);
      expect(mine.body.requests[0]).toMatchObject({ status: 'REJECTED', review_note: 'Release week', reviewed_by: { id: 3 } });
    });

    it('cancels approved leave keeping the approval, with the cancellation note as the status note', async () => {
      const req = seed({ user_id: 4, status: 'APPROVED', review_note: 'ok', reviewed_by_id: 2, reviewed_at: NOW });
      const res = await as('super').post(`/api/v1/leave/requests/${req.id}/cancel`, { note: 'Project deadline moved' }).expect(200);
      expect(res.body).toMatchObject({ status: 'CANCELLED', review_note: 'ok', reviewed_by: { id: 2 }, status_note: 'Project deadline moved' });
      await as('manager').post(`/api/v1/leave/requests/${req.id}/cancel`).expect(409);
      await as('manager').post('/api/v1/leave/requests/99999/approve').expect(404);
      await as('manager').post('/api/v1/leave/requests/abc/approve').expect(400);
      const long = await as('manager').post(`/api/v1/leave/requests/${seed({ start_date: d('2027-04-01'), end_date: d('2027-04-01') }).id}/approve`, { note: 'x'.repeat(1001) }).expect(400);
      expect(long.body.message).toMatch(/at most 1000/);
    });

    it('lists with status, employee and date filters (overlapping the range) and pages', async () => {
      seed({ user_id: 4, start_date: d('2027-03-22'), end_date: d('2027-03-24'), status: 'PENDING' });
      seed({ user_id: 5, start_date: d('2027-03-25'), end_date: d('2027-03-26'), status: 'APPROVED' });
      seed({ user_id: 4, start_date: d('2027-04-10'), end_date: d('2027-04-12'), status: 'REJECTED' });
      const all = await as('manager').get('/api/v1/leave/requests').expect(200);
      expect(all.body).toMatchObject({ total: 3, page: 1, page_size: 25 });
      expect(all.body.requests.map((r: any) => r.start_date)).toEqual(['2027-04-10', '2027-03-25', '2027-03-22']);
      expect((await as('manager').get('/api/v1/leave/requests?status=pending').expect(200)).body.total).toBe(1);
      expect((await as('manager').get('/api/v1/leave/requests?user_id=4').expect(200)).body.total).toBe(2);
      expect((await as('manager').get('/api/v1/leave/requests?from=2027-03-24&to=2027-03-25').expect(200)).body.total).toBe(2);
      const paged = await as('manager').get('/api/v1/leave/requests?page=2&page_size=2').expect(200);
      expect(paged.body.requests).toHaveLength(1);
      await as('manager').get('/api/v1/leave/requests?status=MAYBE').expect(400);
      await as('manager').get('/api/v1/leave/requests?from=2027-04-01&to=2027-03-01').expect(400);
      await as('manager').get('/api/v1/leave/requests?user_id=-1').expect(400);
    });

    it('returns one request with its full history in order', async () => {
      const created = await apply('employee', { start_date: '2027-03-11', end_date: '2027-03-11' }).expect(201);
      await as('manager').post(`/api/v1/leave/requests/${created.body.id}/approve`).expect(200);
      await as('manager').post(`/api/v1/leave/requests/${created.body.id}/cancel`, { note: 'Changed' }).expect(200);
      const res = await as('manager').get(`/api/v1/leave/requests/${created.body.id}`).expect(200);
      expect(res.body.history.map((h: any) => [h.from_status, h.to_status, h.actor?.id, h.note])).toEqual([
        [null, 'PENDING', 4, null],
        ['PENDING', 'APPROVED', 2, null],
        ['APPROVED', 'CANCELLED', 2, 'Changed'],
      ]);
      await as('manager').get('/api/v1/leave/requests/424242').expect(404);
    });
  });

  describe('MANAGE_LEAVE (PMS): add leave, summary, employees', () => {
    it('adds APPROVED leave for an employee (any date, PMS source) with a history entry', async () => {
      const res = await as('manager')
        .post('/api/v1/leave/requests', { user_id: 4, start_date: '2027-03-01', end_date: '2027-03-02', day_type: 'FULL', reason: 'Recorded late', note: 'Phoned in' })
        .expect(201);
      expect(res.body).toMatchObject({ employee: { id: 4 }, status: 'APPROVED', source: 'PMS', days: 2, review_note: 'Phoned in', reviewed_by: { id: 2 }, created_by: { id: 2 } });
      expect(prisma.history).toEqual([expect.objectContaining({ from_status: null, to_status: 'APPROVED', actor_id: 2, note: 'Phoned in' })]);
      // The same rules still apply: overlap and non-working days
      await as('manager').post('/api/v1/leave/requests', { user_id: 4, start_date: '2027-03-02', end_date: '2027-03-02', reason: 'x' }).expect(409);
      await as('manager').post('/api/v1/leave/requests', { user_id: 4, start_date: '2027-03-07', end_date: '2027-03-07', reason: 'x' }).expect(400);
      // The reason is optional here too
      const noReason = await as('manager').post('/api/v1/leave/requests', { user_id: 4, start_date: '2027-03-03', end_date: '2027-03-03' }).expect(201);
      expect(noReason.body).toMatchObject({ status: 'APPROVED', reason: '' });
    });

    it('adds leave only for an active staff member', async () => {
      for (const userId of [7, 9, 404, undefined]) {
        await as('manager').post('/api/v1/leave/requests', { user_id: userId, start_date: '2027-03-11', end_date: '2027-03-11', reason: 'x' }).expect(400);
      }
      expect(prisma.requests).toHaveLength(0);
    });

    it('summarises pending, on leave today, the next 30 days and approved days this month', async () => {
      seed({ user_id: 4, start_date: d('2027-03-09'), end_date: d('2027-03-11'), status: 'APPROVED', days: 3 });
      seed({ user_id: 5, start_date: d('2027-03-25'), end_date: d('2027-03-25'), status: 'APPROVED', days: 1 });
      seed({ user_id: 2, start_date: d('2027-03-26'), end_date: d('2027-03-26'), status: 'PENDING' });
      seed({ user_id: 2, start_date: d('2027-05-26'), end_date: d('2027-05-26'), status: 'APPROVED', days: 1 });
      const res = await as('manager').get('/api/v1/leave/summary').expect(200);
      expect(res.body).toEqual({ today: '2027-03-10', pending: 1, on_leave_today: 1, upcoming_30_days: 2, approved_days_this_month: 4 });
    });

    it('lists active staff without client-portal or inactive users', async () => {
      const res = await as('manager').get('/api/v1/leave/employees').expect(200);
      expect(res.body.map((u: any) => u.id)).toEqual([1, 2, 4, 5]);
      expect(res.body[2]).toEqual({ id: 4, name: 'Employee', username: 'employee', employee_code: 'GS-26-004', joining_date: '2026-01-05' });
    });
  });

  describe('access', () => {
    it('refuses client-portal users on every route, even with MANAGE_LEAVE in the role data', async () => {
      const req = seed({ user_id: 4 });
      for (const who of ['client', 'pollutedClient']) {
        const mine = await as(who).get('/api/v1/leave/me/requests').expect(403);
        expect(mine.body.message).toBe(LEAVE_CLIENT_PORTAL_MESSAGE);
        await as(who).post('/api/v1/leave/me/requests', { start_date: '2027-03-11', end_date: '2027-03-11', reason: 'x' }).expect(403);
        await as(who).post('/api/v1/leave/me/requests/preview', { start_date: '2027-03-11', end_date: '2027-03-11', reason: 'x' }).expect(403);
        await as(who).post(`/api/v1/leave/me/requests/${req.id}/cancel`).expect(403);
        await as(who).get('/api/v1/leave/requests').expect(403);
        await as(who).post(`/api/v1/leave/requests/${req.id}/approve`).expect(403);
      }
      expect(prisma.requests).toHaveLength(1);
      expect(prisma.requests[0].status).toBe('PENDING');
    });

    it('refuses unauthenticated requests', async () => {
      await request(app.getHttpServer()).get('/api/v1/leave/me/requests').expect(401);
      await request(app.getHttpServer()).get('/api/v1/leave/requests').expect(401);
    });

    it('lets a super admin and a secondary-role holder manage leave', async () => {
      await as('super').get('/api/v1/leave/requests').expect(200);
      await as('secondary').get('/api/v1/leave/summary').expect(200);
    });
  });
});
