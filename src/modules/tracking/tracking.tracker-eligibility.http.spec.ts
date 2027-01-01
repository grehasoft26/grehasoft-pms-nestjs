import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import * as jwt from 'jsonwebtoken';
import * as request from 'supertest';

// @nestjs/jwt ships ESM-only helpers Jest cannot load here: the same calls on the real jsonwebtoken
jest.mock('@nestjs/jwt', () => ({ JwtService: class {} }));

import { JwtService } from '@nestjs/jwt';
import { JwtStrategy } from '../../core/guards/jwt.strategy';
import { PrismaService } from '../../core/prisma.service';
import { PasswordUtil } from '../../core/utils/password.util';
import { AuthController } from '../auth/auth.controller';
import { AuthService } from '../auth/auth.service';
import { TrackingController } from './tracking.controller';
import { TrackingService } from './tracking.service';

/**
 * Two different rules, end to end (real controllers, guards, tokens and services over in-memory tables):
 * - Desktop Tracker (login, refresh, heartbeat, events, sync, logout, own Today's Work): an active,
 *   non-deleted account. No role needed.
 * - Live Monitor (list, counts, another employee's status, History Timeline): also a role, never CLIENT.
 */
type Row = Record<string, any>;
const SECRET = 'test-jwt-secret-for-tracker-eligibility';
const PASSWORD = 'C0rrect-horse!';
const ADMIN = 1, EMPLOYEE = 2, NO_ROLE = 3, CLIENT = 4;
const ROLES: Row = {
  1: { id: 1, name: 'SUPER_ADMIN', permissions: [], deleted_at: null },
  3: { id: 3, name: 'TEAM_MEMBER', permissions: [], deleted_at: null },
  4: { id: 4, name: 'CLIENT', permissions: [], deleted_at: null },
};
const DEVICE = 'pc-1';

const num = (v: any) => (v instanceof Date ? v.getTime() : v);
const matches = (row: Row, where: Row = {}): boolean =>
  Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return cond.some((c: Row) => matches(row, c));
    if (key === 'AND') return (Array.isArray(cond) ? cond : [cond]).every((c: Row) => matches(row, c));
    if (key === 'NOT') return !matches(row, cond);
    const value = row[key] ?? null;
    if (key === 'role') return value !== null && matches(value, cond);
    if (cond === undefined) return true;
    if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
      return Object.entries(cond).every(([op, want]: [string, any]) => {
        if (op === 'in') return want.includes(value);
        if (op === 'notIn') return !want.includes(value);
        if (op === 'not') return num(value) !== num(want);
        if (value === null) return false;
        if (op === 'gte') return num(value) >= num(want);
        if (op === 'gt') return num(value) > num(want);
        if (op === 'lte') return num(value) <= num(want);
        if (op === 'lt') return num(value) < num(want);
        throw new Error(`unsupported operator ${op}`);
      });
    }
    return num(value) === num(cond);
  });
const table = (defaults: Row = {}) => {
  const rows: Row[] = [];
  let id = 1;
  const find = async ({ where }: Row = {}) => rows.filter((r) => matches(r, where));
  return {
    rows,
    findMany: find,
    findFirst: async (args: Row) => (await find(args))[0] ?? null,
    findUnique: async (args: Row) => (await find(args))[0] ?? null,
    create: async ({ data }: Row) => { const row = { id: id++, ...defaults, ...data }; rows.push(row); return row; },
    update: async ({ where, data }: Row) => Object.assign((await find({ where }))[0], data),
    updateMany: async ({ where, data }: Row) => { const found = await find({ where }); found.forEach((r) => Object.assign(r, data)); return { count: found.length }; },
  };
};

describe('Desktop Tracker eligibility versus Live Monitor eligibility', () => {
  let app: INestApplication;
  let users: ReturnType<typeof table>;
  let sessions: ReturnType<typeof table>;
  let events: ReturnType<typeof table>;
  let hash: string;

  beforeAll(async () => { hash = await PasswordUtil.hashPassword(PASSWORD); });

  beforeEach(async () => {
    users = table();
    const user = (id: number, username: string, role_id: number | null) => {
      const role = role_id ? ROLES[role_id] : null;
      users.rows.push({
        id, username, name: username, email: `${username}@x.test`, password: hash, role_id, role, user_roles: role ? [{ role_id, role }] : [],
        status: 'active', is_active: true, deleted_at: null, is_superuser: false, department: null, client: null, created_at: new Date('2026-01-01'),
        tracking_profile: { is_tracking_enabled: true, screenshots_enabled: true },
      });
    };
    user(ADMIN, 'admin', 1); user(EMPLOYEE, 'employee', 3); user(NO_ROLE, 'norole', null); user(CLIENT, 'client', 4);
    sessions = table({
      device_id: 'default', logout_time: null, is_active_session: true, last_desktop_ping: null, is_desktop_idle: false, mouse_moves: 0, key_presses: 0,
      clicks: 0, productive_seconds: 0, idle_seconds: 0, tracked_seconds: 0, activity_percentage: 0,
    });
    events = table({ session_id: null });
    const profiles = table({ is_tracking_enabled: true, screenshots_enabled: true });
    users.rows.forEach((u) => profiles.rows.push({ id: u.id, user_id: u.id, is_tracking_enabled: true, screenshots_enabled: true }));
    const prisma: Row = {
      user: users, workSession: sessions, trackingActivityLog: events, trackingUserProfile: profiles,
      appActivity: table({ window_title: '', duration_seconds: 0, productive_seconds: 0, productive_duration: 0, is_productive: true }),
    };
    prisma.$transaction = async (arg: any) => (typeof arg === 'function' ? arg(prisma) : Promise.all(arg));
    const moduleRef = await Test.createTestingModule({
      imports: [PassportModule],
      controllers: [AuthController, TrackingController],
      providers: [
        AuthService, TrackingService, JwtStrategy,
        { provide: JwtService, useValue: { sign: (p: object, o: any) => jwt.sign(p, SECRET, o), verify: (t: string) => jwt.verify(t, SECRET) } },
        { provide: ConfigService, useValue: { get: (key: string) => (key === 'JWT_SECRET' ? SECRET : undefined) } },
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });
  afterEach(async () => app.close());

  const row = (id: number) => users.rows.find((u) => u.id === id)!;
  const token = (id: number) => jwt.sign({ sub: id }, SECRET, { expiresIn: '5m' });
  const login = (username: string) => request(app.getHttpServer()).post('/api/token/').send({ username, password: PASSWORD });
  const get = (path: string, access: string) => request(app.getHttpServer()).get(`/api/v1/tracking/${path}`).set('Authorization', `Bearer ${access}`);
  const post = (path: string, access: string, body: object) =>
    request(app.getHttpServer()).post(`/api/v1/tracking/${path}`).set('Authorization', `Bearer ${access}`).send(body);
  const heartbeat = (access: string) => post('heartbeat', access, { device_id: DEVICE, app_name: 'Code', window_title: 'x', is_idle: false });
  const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

  it.each([['with a role', 'employee', EMPLOYEE], ['without a role', 'norole', NO_ROLE]])(
    'an active employee %s: login, refresh, heartbeat, events, sync, Today\'s Work and logout all work',
    async (_name, username, id) => {
      const signedIn = await login(username);
      expect(signedIn.status).toBe(200);
      const renewed = await request(app.getHttpServer()).post('/api/token/refresh/').send({ refresh: signedIn.body.refresh });
      expect(renewed.status).toBe(200);
      const access = renewed.body.access;

      const beat = await heartbeat(access);
      expect(beat.status).toBe(201);
      expect(beat.body.success).toBe(true);
      expect(sessions.rows).toEqual([expect.objectContaining({ user_id: id, device_id: DEVICE, is_active_session: true })]);

      const sent = await post('events', access, {
        device_id: DEVICE,
        events: [{ client_event_id: `lock-${id}-000000000001`, event_type: 'lock', occurred_at: new Date().toISOString(), device_id: DEVICE }],
      });
      expect(sent.status).toBe(200);
      expect(sent.body.results).toEqual([expect.objectContaining({ status: 'accepted' })]);
      expect(events.rows.some((e) => e.user_id === id)).toBe(true);

      const sync = await post('activity-batch-sync', access, { device_id: DEVICE, activities: [] });
      expect(sync.status).toBe(201);
      expect((await get('user-status', access)).body).toMatchObject({ user_id: id, is_tracking_enabled: true });

      const own = await get(`employee-status/${id}`, access);
      expect(own.status).toBe(200);
      expect(own.body).toMatchObject({ user_id: id, active_seconds_today: expect.any(Number), active_time: expect.any(String), report_date: TODAY });

      expect((await post('logout', access, { device_id: DEVICE })).body.success).toBe(true);
      expect(sessions.rows[0].is_active_session).toBe(false);
    },
  );

  it('a role-less employee who is tracking stays out of the Live Monitor, its counts and the History Timeline', async () => {
    await heartbeat(token(NO_ROLE));
    await heartbeat(token(EMPLOYEE));
    const admin = token(ADMIN);
    expect((await get('employee-status', admin)).body.map((r: Row) => r.user_id)).toEqual([ADMIN, EMPLOYEE]);
    expect((await get('employee-status/summary', admin)).body).toMatchObject({ total: 2, active: 1, offline: 1 });
    for (const id of [NO_ROLE, CLIENT]) {
      const one = await get(`employee-status/${id}`, admin);
      expect([one.status, one.body?.user_id]).toEqual([200, undefined]);
      expect((await get(`reports/timeline?user_id=${id}&date=${TODAY}`, admin)).status).toBe(404);
    }
    expect((await get(`employee-status/${EMPLOYEE}`, admin)).body).toMatchObject({ user_id: EMPLOYEE, status: 'Active' });

    // Given a role, they appear at once with what was tracked before
    Object.assign(row(NO_ROLE), { role_id: 3, role: ROLES[3], user_roles: [{ role_id: 3, role: ROLES[3] }] });
    expect((await get('employee-status', admin)).body.map((r: Row) => r.user_id)).toEqual([ADMIN, EMPLOYEE, NO_ROLE]);
    expect((await get(`reports/timeline?user_id=${NO_ROLE}&date=${TODAY}`, admin)).body.sessions).toHaveLength(1);
  });

  it('a role-less employee still cannot read anyone else, or the Live Monitor', async () => {
    const access = token(NO_ROLE);
    for (const path of [`employee-status/${EMPLOYEE}`, 'employee-status', 'employee-status/summary', `reports/timeline?user_id=${NO_ROLE}&date=${TODAY}`]) {
      expect((await get(path, access)).status).toBe(403);
    }
  });

  it.each([
    ['status inactive', { status: 'inactive' }],
    ['is_active false', { is_active: false }],
    ['deleted', { deleted_at: new Date('2026-10-01') }],
  ])('%s: a role-less account is refused by login and every tracker request, and nothing is recorded', async (_name, change) => {
    Object.assign(row(NO_ROLE), change);
    const access = token(NO_ROLE);
    const answers = [
      await login('norole'), await heartbeat(access), await post('events', access, { events: [] }),
      await post('activity-batch-sync', access, {}), await get(`employee-status/${NO_ROLE}`, access),
    ];
    expect(answers.map((r) => r.status)).toEqual([401, 401, 401, 401, 401]);
    expect(sessions.rows).toEqual([]);
  });
});
