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
import { ClientsService } from '../projects/clients.service';
import { UsersController } from '../users/users.controller';
import { UsersService } from '../users/users.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';

/**
 * Active/inactive accounts end to end: real controllers, guards, strategy and signed tokens over an
 * in-memory user table. What the Users page or the client portal switch saves must decide login,
 * refresh and every request, at once.
 */
const SECRET = 'test-jwt-secret-for-account-status-spec';
const PASSWORD = 'C0rrect-horse!';
const INACTIVE = { statusCode: 401, error: 'Unauthorized', code: 'ACCOUNT_INACTIVE', message: 'Your account is inactive. Please contact your administrator.' };
const BAD_CREDENTIALS = { statusCode: 401, error: 'Unauthorized', message: 'No active account found with the given credentials' };

const OWNER = 1, OWNER2 = 2, ADMIN = 3, MEMBER = 4, PORTAL = 5, USER_MANAGER = 6, FLAGGED = 7;
const DELETED = new Date('2026-10-01T00:00:00.000Z');

const ROLES = [
  { id: 1, name: 'SUPER_ADMIN', permissions: [], deleted_at: null },
  { id: 2, name: 'ADMIN', permissions: ['MANAGE_USERS', 'VIEW_TASKS'], deleted_at: null },
  { id: 3, name: 'TEAM_MEMBER', permissions: ['VIEW_TASKS'], deleted_at: null },
  { id: 4, name: 'CLIENT', permissions: [], deleted_at: null },
  // Not a built-in role: what it may do comes from its permissions only
  { id: 5, name: 'PEOPLE_OPS', permissions: ['MANAGE_USERS', 'VIEW_TASKS'], deleted_at: null },
];

describe('Active/inactive accounts', () => {
  let app: INestApplication;
  let clients: ClientsService;
  let users: any[];
  let hash: string;
  let prisma: any;

  const withRelations = (u: any) => {
    const role = ROLES.find((r) => r.id === u.role_id) ?? null;
    return { ...u, role, user_roles: role ? [{ role_id: role.id, role }] : [], department: null, client: null };
  };
  const matches = (u: any, where: any) =>
    Object.entries(where).every(([key, want]: [string, any]) => {
      if (key === 'OR') return true; // role filter: the service applies the exact rule to the rows itself
      if (want && typeof want === 'object' && 'not' in want) return u[key] !== want.not;
      return (u[key] ?? null) === want;
    });

  beforeAll(async () => {
    hash = await PasswordUtil.hashPassword(PASSWORD);
    prisma = {
      role: { findFirst: jest.fn(async ({ where }: any) => ROLES.find((r) => r.id === where.id || r.name === where.name) ?? null) },
      user: {
        findFirst: jest.fn(async ({ where }: any) => { const u = users.find((row) => matches(row, where)); return u ? withRelations(u) : null; }),
        findMany: jest.fn(async ({ where }: any) => users.filter((row) => matches(row, where)).map(withRelations)),
        update: jest.fn(async ({ where, data }: any) => withRelations(Object.assign(users.find((u) => u.id === where.id), data))),
        create: jest.fn(async ({ data }: any) => {
          const { user_roles, ...columns } = data;
          const row = { id: 100 + users.length, deleted_at: null, is_superuser: false, is_active: true, status: 'active', created_at: new Date(), ...columns };
          users.push(row);
          return withRelations(row);
        }),
      },
      employee: { findUnique: jest.fn(async () => null), create: jest.fn(), update: jest.fn(), upsert: jest.fn() },
      portalUserAudit: { create: jest.fn() },
      $transaction: jest.fn(async (fn: any) => fn(prisma)),
    };
    const moduleRef = await Test.createTestingModule({
      imports: [PassportModule],
      controllers: [AuthController, UsersController],
      providers: [
        AuthService, UsersService, JwtStrategy,
        { provide: JwtService, useValue: { sign: (p: object, o: any) => jwt.sign(p, SECRET, o), verify: (t: string) => jwt.verify(t, SECRET) } },
        { provide: ConfigService, useValue: { get: (key: string) => (key === 'JWT_SECRET' ? SECRET : undefined) } },
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    clients = new ClientsService(prisma);
  });
  afterAll(async () => app.close());

  beforeEach(() => {
    const user = (id: number, username: string, role_id: number, extra: any = {}) => ({
      id, username, name: username, email: `${username}@x.test`, password: hash, role_id, department_id: null, client_id: null,
      is_superuser: false, is_active: true, status: 'active', deleted_at: null, created_at: new Date('2026-01-01'), ...extra,
    });
    users = [
      user(OWNER, 'owner', 1), user(OWNER2, 'owner2', 1), user(ADMIN, 'admin', 2), user(MEMBER, 'member', 3),
      user(PORTAL, 'portal', 4, { client_id: 10 }), user(USER_MANAGER, 'ops', 5),
      user(FLAGGED, 'flagged', 3, { is_superuser: true, is_active: false, status: 'inactive' }),
    ];
    jest.clearAllMocks();
  });

  const row = (id: number) => users.find((u) => u.id === id);
  const state = (id: number) => [row(id).status, row(id).is_active];
  const login = (username: string, password = PASSWORD) => request(app.getHttpServer()).post('/api/token/').send({ username, password });
  const refresh = (token: string) => request(app.getHttpServer()).post('/api/token/refresh/').send({ refresh: token });
  const me = (token: string) => request(app.getHttpServer()).get('/api/v1/users/me').set('Authorization', `Bearer ${token}`);
  const tokenOf = (id: number) => jwt.sign({ sub: id }, SECRET, { expiresIn: '5m' });
  const patch = (as: number, id: number, body: object) =>
    request(app.getHttpServer()).patch(`/api/v1/users/${id}`).set('Authorization', `Bearer ${tokenOf(as)}`).send(body);

  describe('login, refresh and requests', () => {
    it('an active user logs in, refreshes and makes requests', async () => {
      const res = await login('member');
      expect(res.status).toBe(200);
      expect(res.body.user).toMatchObject({ id: MEMBER, status: 'active', is_active: true });
      expect((await me(res.body.access)).status).toBe(200);
      const renewed = await refresh(res.body.refresh);
      expect(renewed.status).toBe(200);
      expect((await me(renewed.body.access)).status).toBe(200);
    });

    it('Inactive on the Users page refuses login, refresh and the existing JWT at once; Active restores them', async () => {
      const { access, refresh: refreshToken } = (await login('member')).body;

      expect((await patch(USER_MANAGER, MEMBER, { status: 'inactive' })).status).toBe(200);
      for (const res of [await login('member'), await refresh(refreshToken), await me(access)]) {
        expect(res.status).toBe(401);
        expect(res.body).toEqual(INACTIVE);
      }
      expect(row(MEMBER).last_login).toBeTruthy(); // from the first login only
      const lastLogin = row(MEMBER).last_login;
      await login('member');
      expect(row(MEMBER).last_login).toBe(lastLogin);

      expect((await patch(USER_MANAGER, MEMBER, { status: 'active' })).status).toBe(200);
      expect((await login('member')).status).toBe(200);
      expect((await refresh(refreshToken)).status).toBe(200);
      expect((await me(access)).status).toBe(200);
    });

    it.each([['inactive', true], ['active', false], ['inactive', false]])('a stored status=%s, is_active=%s is refused everywhere', async (status, is_active) => {
      Object.assign(row(MEMBER), { status, is_active });
      for (const res of [await login('member'), await refresh(tokenOf(MEMBER)), await me(tokenOf(MEMBER))]) expect(res.body).toEqual(INACTIVE);
    });

    it('a wrong password gives the same answer for active, inactive, deleted and unknown accounts', async () => {
      Object.assign(row(MEMBER), { status: 'inactive', is_active: false });
      Object.assign(row(ADMIN), { deleted_at: DELETED });
      for (const name of ['owner', 'member', 'admin', 'nobody']) {
        const res = await login(name, 'wrong');
        expect(res.status).toBe(401);
        expect(res.body).toEqual(BAD_CREDENTIALS);
      }
    });

    it('deleted users stay blocked and are never reported as inactive', async () => {
      Object.assign(row(MEMBER), { deleted_at: DELETED, status: 'inactive', is_active: false });
      expect((await login('member')).body).toEqual(BAD_CREDENTIALS);
      const renewed = await refresh(tokenOf(MEMBER));
      expect([renewed.status, renewed.body.message, renewed.body.code]).toEqual([401, 'Invalid or expired refresh token', undefined]);
      const res = await me(tokenOf(MEMBER));
      expect([res.status, res.body.code]).toEqual([401, undefined]);
    });

    it('expired and forged tokens keep their existing errors, also for an inactive user', async () => {
      Object.assign(row(MEMBER), { status: 'inactive', is_active: false });
      const expired = jwt.sign({ sub: MEMBER }, SECRET, { expiresIn: -10 });
      const forged = jwt.sign({ sub: MEMBER }, 'another-secret');
      for (const token of [expired, forged]) {
        expect((await refresh(token)).body).toEqual({ statusCode: 401, error: 'Unauthorized', message: 'Invalid or expired refresh token' });
        expect((await me(token)).body).toEqual({ statusCode: 401, error: 'Unauthorized', message: 'Authentication token required or invalid' });
      }
    });
  });

  describe('status and is_active are always saved together', () => {
    it.each([[{ status: 'inactive' }], [{ is_active: false }], [{ status: 'inactive', is_active: false }]])('update %j deactivates both', async (body) => {
      expect((await patch(USER_MANAGER, MEMBER, body)).status).toBe(200);
      expect(state(MEMBER)).toEqual(['inactive', false]);
    });

    it.each([[{ status: 'active' }], [{ is_active: true }]])('update %j activates both', async (body) => {
      Object.assign(row(MEMBER), { status: 'inactive', is_active: false });
      expect((await patch(USER_MANAGER, MEMBER, body)).status).toBe(200);
      expect(state(MEMBER)).toEqual(['active', true]);
    });

    it('contradictory or unknown values are a 400 and save nothing', async () => {
      for (const body of [{ status: 'active', is_active: false }, { status: 'inactive', is_active: true }, { status: 'suspended' }, { is_active: 'no' }]) {
        expect((await patch(OWNER, MEMBER, body)).status).toBe(400);
      }
      expect(prisma.user.update).not.toHaveBeenCalled();
    });

    it('an edit without a status leaves it alone', async () => {
      expect((await patch(USER_MANAGER, MEMBER, { name: 'Renamed' })).status).toBe(200);
      const { data } = prisma.user.update.mock.calls[0][0];
      expect(data).not.toHaveProperty('status');
      expect(data).not.toHaveProperty('is_active');
    });

    it('a new user gets both columns', async () => {
      const create = (name: string, extra: object) =>
        request(app.getHttpServer()).post('/api/v1/users').set('Authorization', `Bearer ${tokenOf(OWNER)}`)
          .send({ username: name, email: `${name}@x.test`, name, password: PASSWORD, ...extra });
      expect((await create('new1', {})).status).toBe(201);
      expect((await create('new2', { status: 'inactive' })).status).toBe(201);
      expect((await create('new3', { status: 'inactive', is_active: true })).status).toBe(400);
      const saved = (name: string) => { const u = users.find((x) => x.username === name); return u && [u.status, u.is_active]; };
      expect([saved('new1'), saved('new2'), saved('new3')]).toEqual([['active', true], ['inactive', false], undefined]);
      expect((await login('new2')).body).toEqual(INACTIVE);
    });
  });

  describe('who may be deactivated', () => {
    it.each([[OWNER], [ADMIN], [USER_MANAGER]])('user %i cannot deactivate their own account, with either field', async (id) => {
      for (const body of [{ status: 'inactive' }, { is_active: false }]) {
        const res = await patch(id, id, body);
        expect([res.status, res.body.message]).toEqual([403, 'You cannot deactivate your own account.']);
      }
      expect(state(id)).toEqual(['active', true]);
      expect((await patch(id, id, { name: 'Me', status: 'active' })).status).toBe(200); // the normal edit form
    });

    it('deactivating needs MANAGE_USERS and respects protected accounts; the role name does not matter', async () => {
      expect((await patch(MEMBER, PORTAL, { status: 'inactive' })).status).toBe(403);
      expect((await patch(USER_MANAGER, ADMIN, { status: 'inactive' })).status).toBe(403);
      expect((await patch(ADMIN, OWNER, { status: 'inactive' })).status).toBe(403);
      expect((await patch(USER_MANAGER, MEMBER, { status: 'inactive' })).status).toBe(200);
      expect([state(ADMIN), state(OWNER), state(PORTAL)]).toEqual([['active', true], ['active', true], ['active', true]]);
    });

    it('a Super Admin may deactivate another one while one stays active', async () => {
      expect((await patch(OWNER, OWNER2, { status: 'inactive' })).status).toBe(200);
      expect(state(OWNER2)).toEqual(['inactive', false]);
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: 'Serializable' });
    });

    it('the last active Super Admin cannot be deactivated (the requester was deactivated meanwhile)', async () => {
      const service = new UsersService(prisma);
      const requester = withRelations(row(OWNER)); // authenticated just before
      for (const gone of [{ status: 'inactive', is_active: false }, { status: 'active', is_active: false }, { status: 'active', is_active: true, deleted_at: DELETED }]) {
        Object.assign(row(OWNER), { deleted_at: null }, gone);
        await expect(service.update(requester, OWNER2, { status: 'inactive' })).rejects.toThrow('The last active Super Admin cannot be deactivated.');
      }
      expect(state(OWNER2)).toEqual(['active', true]);

      // An active is_superuser account counts as a Super Admin, whatever its role
      Object.assign(row(FLAGGED), { status: 'active', is_active: true });
      await service.update(requester, OWNER2, { status: 'inactive' });
      expect(state(OWNER2)).toEqual(['inactive', false]);
    });

    it('a simultaneous change detected by the database is a 409', async () => {
      prisma.$transaction.mockRejectedValueOnce(Object.assign(new Error('write conflict'), { code: 'P2034' }));
      expect((await patch(OWNER, OWNER2, { status: 'inactive' })).status).toBe(409);
      expect(state(OWNER2)).toEqual(['active', true]);
    });
  });

  describe('client portal accounts', () => {
    it('the client portal switch keeps working: both columns, and access follows', async () => {
      const { access } = (await login('portal')).body;
      await expect(clients.togglePortalUserStatus(10, { user_id: PORTAL }, { id: OWNER })).resolves.toEqual({ status: 'success', is_active: false });
      expect(state(PORTAL)).toEqual(['inactive', false]);
      expect((await login('portal')).body).toEqual(INACTIVE);
      expect((await me(access)).body).toEqual(INACTIVE);

      await expect(clients.togglePortalUserStatus(10, { user_id: PORTAL }, { id: OWNER })).resolves.toEqual({ status: 'success', is_active: true });
      expect(state(PORTAL)).toEqual(['active', true]);
      expect((await login('portal')).status).toBe(200);
      expect((await me(access)).status).toBe(200);
    });

    it('an account switched off in the client portal can be restored on the Users page', async () => {
      await clients.togglePortalUserStatus(10, { user_id: PORTAL }, { id: OWNER });
      expect((await patch(OWNER, PORTAL, { status: 'active' })).status).toBe(200);
      expect((await login('portal')).status).toBe(200);
    });
  });
});
