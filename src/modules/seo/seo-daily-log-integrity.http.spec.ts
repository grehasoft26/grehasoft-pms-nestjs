import * as nodeCrypto from 'crypto';
import { Test } from '@nestjs/testing';
import {
  CanActivate,
  ExecutionContext,
  INestApplication,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as request from 'supertest';
import { SeoDailyLogsController } from './seo.controller';
import { SeoService } from './seo.service';
import { PrismaService } from '../../core/prisma.service';
import { CredentialCryptoService } from '../../core/credential-crypto.service';
import { CredentialAuditService } from '../credential-audit/credential-audit.service';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';

/**
 * Phase 5.3 (MEDIUM-4): daily-log write integrity over HTTP. Real controller, SeoService,
 * CredentialCryptoService and CredentialAuditService over an in-memory store (writes, cascading
 * deletes, transactions that roll back), so every check is on the rows and audit entries that
 * actually change.
 *
 * Websites: 11 (Client A, executive 20), 12 (Client A, executive 21), 31 (Client B, executive 21).
 * Tasks: 101 (website 11, executive 20), 102 (website 11, executive 21), 103 (website 12, executive 21).
 * Executive 20's logs on website 11: 701 approved (12-01), 702 submitted (12-03), 703 rejected
 * (12-04), 704 draft (12-05, one stored item password). 705: the manager's own approved log.
 */
const role = (name: string, permissions: string[] = []) => ({
  name,
  permissions,
  deleted_at: null,
});
const USERS: Record<string, any> = {
  exec: { id: 20, username: 'exec', role: role('SEO_EXECUTIVE') },
  exec21: { id: 21, username: 'exec21', role: role('SEO_EXECUTIVE') },
  manager: { id: 10, username: 'manager', role: role('SEO_MANAGER') },
  super: { id: 1, username: 'owner', role: role('SUPER_ADMIN') },
  superuser: {
    id: 2,
    username: 'root',
    is_superuser: true,
    role: role('TEAM_MEMBER'),
  },
  member: { id: 30, username: 'member', role: role('TEAM_MEMBER') },
  // Read permissions do not grant logging work
  adminSeeded: {
    id: 31,
    username: 'admin',
    role: role('ADMIN', ['MANAGE_SEO']),
  },
  dashboardViewer: {
    id: 32,
    username: 'viewer',
    role: role('SEO_VIEWER', ['VIEW_SEO_DASHBOARD', 'MANAGE_SEO_ACTIVITIES']),
  },
  client: { id: 40, username: 'client', client_id: 1, role: role('CLIENT') },
};
const ENV: Record<string, string> = {
  CREDENTIAL_KEYS: `1:${nodeCrypto.randomBytes(32).toString('base64')}`,
  CREDENTIAL_ACTIVE_KEY_VERSION: '1',
};

class TestAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const user = USERS[req.headers['x-test-user']];
    if (!user) throw new UnauthorizedException();
    req.user = user;
    return true;
  }
}

const day = (s: string) => new Date(`${s}T00:00:00Z`);
const APPROVED_AT = new Date('2026-12-02T10:00:00Z');
const log = (
  id: number,
  executive_id: number,
  date: string,
  status: string,
  extra: any = {},
) => ({
  id,
  website_id: 11,
  executive_id,
  log_date: day(date),
  created_by_id: executive_id,
  updated_by_id: null,
  approved_by_id: null,
  approved_date: null,
  rejected_by_id: null,
  rejected_date: null,
  remarks: '',
  remarks_by_manager: null,
  total_count: 1,
  status,
  seo_task_id: null,
  ...extra,
});
const item = (id: number, work_log_id: number, extra: any = {}) => ({
  id,
  work_log_id,
  activity_type_id: 1,
  count: 1,
  keyword: null,
  submission_url: null,
  domain_authority: null,
  spam_score: null,
  time_spent_minutes: null,
  username: null,
  password: null,
  ...extra,
});
const seed = (): Record<string, any[]> => ({
  user: [
    { id: 10, name: 'Manager', username: 'manager' },
    { id: 20, name: 'Exec Twenty', username: 'exec' },
    { id: 21, name: 'Exec TwentyOne', username: 'exec21' },
  ],
  sEOWebsite: [
    {
      id: 11,
      client_id: 1,
      website_name: 'a-shop.test',
      assigned_executive_id: 20,
    },
    {
      id: 12,
      client_id: 1,
      website_name: 'a-blog.test',
      assigned_executive_id: 21,
    },
    {
      id: 31,
      client_id: 2,
      website_name: 'b-store.test',
      assigned_executive_id: 21,
    },
  ],
  sEOTask: [
    { id: 101, website_id: 11, assigned_executive_id: 20, title: 'Own task' },
    {
      id: 102,
      website_id: 11,
      assigned_executive_id: 21,
      title: 'Colleague task, same website',
    },
    {
      id: 103,
      website_id: 12,
      assigned_executive_id: 21,
      title: 'Task on another website',
    },
  ],
  sEOActivityType: [{ id: 1, name: 'Profile' }],
  sEODailyWorkLog: [
    log(701, 20, '2026-12-01', 'approved', {
      approved_by_id: 10,
      approved_date: APPROVED_AT,
      total_count: 2,
    }),
    log(702, 20, '2026-12-03', 'submitted'),
    log(703, 20, '2026-12-04', 'rejected', {
      rejected_by_id: 10,
      rejected_date: APPROVED_AT,
      remarks_by_manager: 'Redo',
    }),
    log(704, 20, '2026-12-05', 'draft'),
    log(705, 10, '2026-12-06', 'approved', {
      approved_by_id: 10,
      approved_date: APPROVED_AT,
    }),
  ],
  sEODailyWorkLogItem: [
    item(1, 701, { count: 2 }),
    item(2, 702),
    item(3, 703),
    item(4, 704, { password: 'stored-encrypted-value' }),
    item(5, 705),
  ],
  credentialAuditLog: [],
});

type Relation = { model: string; get: (row: any) => any; many?: boolean };

/**
 * Deep copy inside the test realm. structuredClone would return Dates from Node's outer realm, which
 * fail `instanceof Date` inside Jest and break date matching after a rolled-back transaction.
 */
const clone = (value: any): any => {
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(clone);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, clone(v)]),
    );
  return value;
};

const createPrisma = () => {
  let tables = seed();
  const one = (model: string, key: string): Relation => ({
    model,
    get: (row) => tables[model].find((r) => r.id === row[key]) ?? null,
  });
  const many = (model: string, key: string): Relation => ({
    model,
    many: true,
    get: (row) => (tables[model] ?? []).filter((r) => r[key] === row.id),
  });
  const RELATIONS: Record<string, Record<string, Relation>> = {
    sEODailyWorkLog: {
      website: one('sEOWebsite', 'website_id'),
      executive: one('user', 'executive_id'),
      created_by: one('user', 'created_by_id'),
      updated_by: one('user', 'updated_by_id'),
      approved_by: one('user', 'approved_by_id'),
      rejected_by: one('user', 'rejected_by_id'),
      items: many('sEODailyWorkLogItem', 'work_log_id'),
      proof_files: many('proofFile', 'work_log_id'),
      seo_task: one('sEOTask', 'seo_task_id'),
    },
    sEODailyWorkLogItem: {
      activity_type: one('sEOActivityType', 'activity_type_id'),
    },
  };
  const scalar = (value: any, cond: any): boolean => {
    if (cond === null) return value == null;
    if (cond instanceof Date)
      return value instanceof Date && value.getTime() === cond.getTime();
    if (typeof cond === 'object') {
      return Object.entries(cond).every(([op, arg]: [string, any]) => {
        if (op === 'not') return arg === null ? value != null : value !== arg;
        if (op === 'in') return arg.includes(value);
        throw new Error(`in-memory prisma: unsupported operator ${op}`);
      });
    }
    return value === cond;
  };
  const matches = (model: string, row: any, where: any): boolean =>
    Object.entries(where ?? {}).every(([key, cond]: [string, any]) => {
      const relation = RELATIONS[model]?.[key];
      if (relation)
        throw new Error(
          `in-memory prisma: unexpected relation filter ${model}.${key}`,
        );
      return scalar(row[key], cond);
    });
  const pick = (row: any, select: any) =>
    Object.fromEntries(Object.keys(select).map((k) => [k, row[k]]));
  const project = (model: string, row: any, include: any): any => {
    const out: any = { ...row };
    for (const [key, spec] of Object.entries<any>(include ?? {})) {
      const relation = RELATIONS[model]?.[key];
      if (!relation)
        throw new Error(
          `in-memory prisma: unmodelled relation ${model}.${key}`,
        );
      const shape = (r: any) =>
        r == null
          ? r
          : spec?.select
            ? pick(r, spec.select)
            : spec?.include
              ? project(relation.model, r, spec.include)
              : r;
      const value = relation.get(row);
      out[key] = relation.many ? value.map(shape) : shape(value);
    }
    return out;
  };
  const model = (name: string) => {
    const rows = (where: any) =>
      tables[name].filter((r) => matches(name, r, where));
    const out = (r: any, args: any) =>
      args?.select ? pick(r, args.select) : project(name, r, args?.include);
    return {
      findUnique: jest.fn(async (args: any) =>
        rows(args.where)[0] ? out(rows(args.where)[0], args) : null,
      ),
      findFirst: jest.fn(async (args: any = {}) =>
        rows(args.where)[0] ? out(rows(args.where)[0], args) : null,
      ),
      findMany: jest.fn(async (args: any = {}) =>
        rows(args.where).map((r) => out(r, args)),
      ),
      create: jest.fn(async (args: any) => {
        const row = {
          id: Math.max(0, ...tables[name].map((r) => r.id)) + 1,
          ...args.data,
        };
        tables[name].push(row);
        return out(row, args);
      }),
      update: jest.fn(async (args: any) => {
        const row = rows(args.where)[0];
        if (!row)
          throw new Error(
            `in-memory prisma: ${name} ${JSON.stringify(args.where)} not found`,
          );
        Object.entries(args.data).forEach(
          ([k, v]) => v !== undefined && (row[k] = v),
        );
        return out(row, args);
      }),
      delete: jest.fn(async (args: any) => {
        const row = rows(args.where)[0];
        tables[name] = tables[name].filter((r) => r !== row);
        // onDelete: Cascade (work-log items)
        if (name === 'sEODailyWorkLog')
          tables.sEODailyWorkLogItem = tables.sEODailyWorkLogItem.filter(
            (i) => i.work_log_id !== row.id,
          );
        return { ...row };
      }),
    };
  };
  const prisma: any = {
    state: () => tables,
    $transaction: jest.fn(async (fn: any) => {
      const snapshot = clone(tables);
      try {
        return await fn(prisma);
      } catch (error) {
        tables = snapshot;
        throw error;
      }
    }),
  };
  for (const name of [
    'sEOWebsite',
    'sEOTask',
    'sEODailyWorkLog',
    'sEODailyWorkLogItem',
    'credentialAuditLog',
  ]) {
    prisma[name] = model(name);
  }
  return prisma;
};

describe('SEO daily-log write integrity (HTTP, Phase 5.3)', () => {
  let app: INestApplication;
  let prisma: any;
  const api = '/api/v1/seo-daily-logs';

  beforeEach(async () => {
    prisma = createPrisma();
    const moduleRef = await Test.createTestingModule({
      controllers: [SeoDailyLogsController],
      providers: [
        SeoService,
        CredentialCryptoService,
        CredentialAuditService,
        { provide: ConfigService, useValue: { get: (k: string) => ENV[k] } },
        { provide: PrismaService, useValue: prisma },
      ],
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

  const as = (user: string) => ({
    post: (url: string) =>
      request(app.getHttpServer()).post(url).set('x-test-user', user),
    delete: (url: string) =>
      request(app.getHttpServer()).delete(url).set('x-test-user', user),
  });
  const state = () => prisma.state();
  const snapshot = () => clone(state());
  const logRow = (id: number) =>
    state().sEODailyWorkLog.find((l: any) => l.id === id);
  const itemsOf = (id: number) =>
    state().sEODailyWorkLogItem.filter((i: any) => i.work_log_id === id);
  const body = (overrides: any = {}) => ({
    website: 11,
    log_date: '2026-12-10',
    status: 'submitted',
    items: [
      {
        activity_type: 1,
        count: 2,
        username: 'listing',
        password: 'Secret-1!',
      },
    ],
    ...overrides,
  });

  describe('A. website authorisation (create and add-items)', () => {
    it('an executive logs on a website assigned to them', async () => {
      for (const [url, date] of [
        [api, '2026-12-10'],
        [`${api}/add-items`, '2026-12-11'],
      ]) {
        const res = (
          await as('exec')
            .post(url)
            .send(body({ log_date: date }))
            .expect(201)
        ).body;
        expect(logRow(res.id)).toMatchObject({
          executive_id: 20,
          website_id: 11,
          created_by_id: 20,
          total_count: 2,
        });
        expect(itemsOf(res.id)).toHaveLength(1);
      }
    });

    it('unassigned, other-client and missing websites answer 404 alike, and nothing is written', async () => {
      const before = snapshot();
      for (const url of [api, `${api}/add-items`]) {
        const missing = (
          await as('exec')
            .post(url)
            .send(body({ website: 999 }))
            .expect(404)
        ).body;
        expect(missing.message).toBe('Website not found');
        for (const website of [12, 31]) {
          expect(
            (await as('exec').post(url).send(body({ website })).expect(404))
              .body,
          ).toEqual(missing);
        }
      }
      expect(state()).toEqual(before); // no log, item or audit entry
    });

    it('SEO managers and super admins keep logging on any existing website (manager on-behalf new log unchanged)', async () => {
      const onBehalf = (
        await as('manager')
          .post(api)
          .send(body({ website: 12, executive: 21 }))
          .expect(201)
      ).body;
      expect(logRow(onBehalf.id)).toMatchObject({
        executive_id: 21,
        website_id: 12,
        created_by_id: 10,
      });
      const own = (
        await as('super')
          .post(api)
          .send(body({ website: 31 }))
          .expect(201)
      ).body;
      expect(logRow(own.id)).toMatchObject({ executive_id: 1, website_id: 31 });
      const viaAddItems = (
        await as('superuser')
          .post(`${api}/add-items`)
          .send(body({ website: 12 }))
          .expect(201)
      ).body;
      expect(logRow(viaAddItems.id)).toMatchObject({
        executive_id: 2,
        website_id: 12,
      });
      // a website that does not exist is refused for them too
      await as('manager')
        .post(api)
        .send(body({ website: 999, executive: 20 }))
        .expect(404);
    });

    it('other staff (even with SEO read permissions) and clients cannot log work', async () => {
      const before = snapshot();
      for (const user of [
        'member',
        'adminSeeded',
        'dashboardViewer',
        'client',
      ]) {
        for (const url of [api, `${api}/add-items`]) {
          await as(user).post(url).send(body()).expect(403);
        }
      }
      expect(state()).toEqual(before);
    });

    it('executives still cannot log for another executive (unchanged)', async () => {
      await as('exec')
        .post(api)
        .send(body({ executive: 21 }))
        .expect(403);
      expect(state().sEODailyWorkLog).toHaveLength(5);
    });
  });

  describe('B. approved logs are final for non-privileged users', () => {
    it('adding items to an approved log answers 409 and changes nothing (add-items and the create path the UI uses)', async () => {
      const before = snapshot();
      const payloads = [
        [
          `${api}/add-items`,
          body({ log_date: '2026-12-01', status: undefined }),
        ],
        [`${api}/add-items`, body({ log_date: '2026-12-01', status: 'draft' })],
        [api, body({ log_date: '2026-12-01', status: 'submitted' })],
      ];
      for (const [url, payload] of payloads) {
        const res = await as('exec')
          .post(url as string)
          .send(payload)
          .expect(409);
        expect(res.body.message).toMatch(/already approved/);
      }
      expect(state()).toEqual(before); // no item, no audit entry, log untouched
      expect(logRow(701)).toMatchObject({
        status: 'approved',
        approved_by_id: 10,
        approved_date: APPROVED_AT,
        total_count: 2,
      });
      expect(itemsOf(701)).toHaveLength(1);
    });

    it('privileged users keep adding to approved logs (existing behaviour)', async () => {
      const res = (
        await as('manager')
          .post(`${api}/add-items`)
          .send(body({ log_date: '2026-12-06', status: undefined }))
          .expect(201)
      ).body;
      expect(res.id).toBe(705);
      expect(logRow(705)).toMatchObject({
        status: 'approved',
        approved_by_id: 10,
        total_count: 3,
      });
      expect(itemsOf(705)).toHaveLength(2);
    });
  });

  describe('C. draft, submitted and rejected logs keep accepting items (unchanged)', () => {
    it.each([
      ['submitted', '2026-12-03', 702],
      ['rejected', '2026-12-04', 703],
      ['draft', '2026-12-05', 704],
    ])(
      '%s log: items are added and the status is kept when none is sent',
      async (status, date, id) => {
        await as('exec')
          .post(`${api}/add-items`)
          .send(body({ log_date: date, status: undefined }))
          .expect(201);
        expect(logRow(id)).toMatchObject({
          status,
          total_count: 3,
          updated_by_id: 20,
        });
        expect(itemsOf(id)).toHaveLength(2);
      },
    );

    it('the UI path (create with a status) appends to a rejected log and resubmits it', async () => {
      await as('exec')
        .post(api)
        .send(body({ log_date: '2026-12-04', status: 'submitted' }))
        .expect(201);
      expect(logRow(703)).toMatchObject({
        status: 'submitted',
        total_count: 3,
      });
    });
  });

  describe('D. deleting logs', () => {
    it('owners delete drafts (audited as before) and rejected logs', async () => {
      await as('exec').delete(`${api}/704`).expect(204);
      expect(logRow(704)).toBeUndefined();
      expect(itemsOf(704)).toEqual([]);
      expect(
        state().credentialAuditLog.map(
          (a: any) => `${a.credential_type}:${a.credential_id}:${a.action}`,
        ),
      ).toEqual(['seo_work_log:4:DELETE']);
      await as('exec').delete(`${api}/703`).expect(204);
      expect(logRow(703)).toBeUndefined();
    });

    it('owners cannot delete submitted or approved logs (409, nothing deleted or audited)', async () => {
      const before = snapshot();
      for (const id of [702, 701]) {
        const res = await as('exec').delete(`${api}/${id}`).expect(409);
        expect(res.body.message).toMatch(/cannot be deleted/);
      }
      expect(state()).toEqual(before);
    });

    it('privileged users keep deleting any log; other executives still cannot (unchanged)', async () => {
      await as('exec21').delete(`${api}/704`).expect(403);
      await as('manager').delete(`${api}/701`).expect(204);
      await as('super').delete(`${api}/702`).expect(204);
      expect(state().sEODailyWorkLog.map((l: any) => l.id)).toEqual([
        703, 704, 705,
      ]);
    });
  });

  describe('E. linked SEO tasks', () => {
    it("an executive links their own task on the log's website", async () => {
      const res = (
        await as('exec')
          .post(api)
          .send(body({ seo_task: 101 }))
          .expect(201)
      ).body;
      expect(logRow(res.id).seo_task_id).toBe(101);
    });

    it("another executive's task, a task on another website and a missing task are refused (404) before anything is written", async () => {
      const before = snapshot();
      for (const seo_task of [102, 103, 999]) {
        for (const url of [api, `${api}/add-items`]) {
          const res = await as('exec')
            .post(url)
            .send(body({ seo_task }))
            .expect(404);
          expect(res.body.message).toBe('SEO task not found');
        }
      }
      expect(state()).toEqual(before); // no log, no item, no audited item password
    });

    it('privileged users link any task on the same website, not one from another website', async () => {
      const res = (
        await as('manager')
          .post(api)
          .send(body({ executive: 20, seo_task: 102 }))
          .expect(201)
      ).body;
      expect(logRow(res.id)).toMatchObject({
        executive_id: 20,
        seo_task_id: 102,
      });
      await as('manager')
        .post(api)
        .send(body({ log_date: '2026-12-12', executive: 20, seo_task: 103 }))
        .expect(404);
    });
  });

  describe('F. LOW-6: SEO manager appending on behalf of an executive', () => {
    // Executive 20's submitted log 702 (website 11, 2026-12-03) already exists
    const onBehalf = (overrides: any = {}) =>
      body({
        log_date: '2026-12-03',
        executive: 20,
        status: undefined,
        ...overrides,
      });
    const auditedLogOf = (audit: any) =>
      state().sEODailyWorkLogItem.find((i: any) => i.id === audit.credential_id)
        ?.work_log_id;

    it("appends to the executive's existing log; no manager log is created", async () => {
      const res = (await as('manager').post(api).send(onBehalf()).expect(201))
        .body;
      expect(res).toMatchObject({
        id: 702,
        executive: 20,
        website: 11,
        status: 'submitted',
      });
      expect(logRow(702)).toMatchObject({
        executive_id: 20,
        total_count: 3,
        updated_by_id: 10,
      });
      expect(itemsOf(702)).toHaveLength(2);
      expect(state().sEODailyWorkLog).toHaveLength(5);
      expect(
        state()
          .sEODailyWorkLog.filter((l: any) => l.executive_id === 10)
          .map((l: any) => l.id),
      ).toEqual([705]);
      // The new item password is audited once, for an item of the executive's log
      const audits = state().credentialAuditLog;
      expect(
        audits.map((a: any) => [a.credential_type, a.action, auditedLogOf(a)]),
      ).toEqual([['seo_work_log', 'CREATE', 702]]);
      expect(audits[0].credential_id).toBe(itemsOf(702)[1].id);
    });

    it("leaves the manager's own log for the same website and date untouched", async () => {
      state().sEODailyWorkLog.push(log(706, 10, '2026-12-03', 'draft'));
      state().sEODailyWorkLogItem.push(item(6, 706));
      const managerLog = clone(logRow(706));
      const managerItems = clone(itemsOf(706));
      const res = (await as('manager').post(api).send(onBehalf()).expect(201))
        .body;
      expect(res.id).toBe(702);
      expect(itemsOf(702)).toHaveLength(2);
      expect(logRow(706)).toEqual(managerLog);
      expect(itemsOf(706)).toEqual(managerItems);
    });

    it('an executive cannot redirect add-items to another executive with `executive` in the body', async () => {
      // Executive 21 also has a log on website 11 that day
      state().sEODailyWorkLog.push(log(707, 21, '2026-12-03', 'draft'));
      state().sEODailyWorkLogItem.push(item(7, 707));
      const colleagueLog = clone(logRow(707));
      const res = (
        await as('exec')
          .post(`${api}/add-items`)
          .send(onBehalf({ executive: 21 }))
          .expect(201)
      ).body;
      expect(res).toMatchObject({ id: 702, executive: 20 }); // their own log
      expect(itemsOf(702)).toHaveLength(2);
      expect(logRow(707)).toEqual(colleagueLog);
      expect(itemsOf(707)).toHaveLength(1);
      // The create endpoint still refuses logging for someone else (unchanged)
      await as('exec')
        .post(api)
        .send(onBehalf({ executive: 21 }))
        .expect(403);
      expect(itemsOf(707)).toHaveLength(1);
    });

    it("privileged users still append to an executive's approved log (unchanged), keeping the approval", async () => {
      const res = (
        await as('manager')
          .post(api)
          .send(onBehalf({ log_date: '2026-12-01' }))
          .expect(201)
      ).body;
      expect(res.id).toBe(701);
      expect(logRow(701)).toMatchObject({
        executive_id: 20,
        status: 'approved',
        approved_by_id: 10,
        approved_date: APPROVED_AT,
        total_count: 4,
      });
      expect(itemsOf(701)).toHaveLength(2);
      expect(state().sEODailyWorkLog).toHaveLength(5);
    });

    it("keeps the existing log's task: a submitted seo_task is ignored when appending", async () => {
      logRow(702).seo_task_id = 101;
      const res = (
        await as('manager')
          .post(api)
          .send(onBehalf({ seo_task: 102 }))
          .expect(201)
      ).body;
      expect(res.id).toBe(702);
      expect(logRow(702).seo_task_id).toBe(101);
      expect(itemsOf(702)).toHaveLength(2);
      // The task is still validated first: one from another website is refused, nothing written
      const before = snapshot();
      await as('manager')
        .post(api)
        .send(onBehalf({ seo_task: 103 }))
        .expect(404);
      expect(state()).toEqual(before);
    });

    it('a new on-behalf log (no existing log that day) is unchanged: created for the executive with its task', async () => {
      const res = (
        await as('manager')
          .post(api)
          .send(onBehalf({ log_date: '2026-12-20', seo_task: 102 }))
          .expect(201)
      ).body;
      expect(logRow(res.id)).toMatchObject({
        executive_id: 20,
        created_by_id: 10,
        seo_task_id: 102,
        status: 'draft',
      });
    });
  });
});
