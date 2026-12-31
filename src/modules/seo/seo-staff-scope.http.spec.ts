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
import {
  SeoDailyLogsController,
  SeoKeywordsController,
  SeoMonthlyTargetsController,
  SeoRemindersController,
  SeoTasksController,
  WebsitesController,
} from './seo.controller';
import { SeoService, SEO_STAFF_READ_PERMISSIONS } from './seo.service';
import { PrismaService } from '../../core/prisma.service';
import { CredentialCryptoService } from '../../core/credential-crypto.service';
import { CredentialAuditService } from '../credential-audit/credential-audit.service';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { isKnownPermission } from '../../core/utils/permission-catalog';

/**
 * Phase 5.3 (MEDIUM-3): SEO read scope for staff outside the SEO roles, over HTTP. Real controllers
 * and SeoService over an in-memory store that evaluates Prisma `where` filters (the Phase 5.2
 * evaluator, extended with keywords, daily logs and to-many relations), so each check is on the
 * rows actually returned.
 *
 * Client A (1) owns websites 11 and 12, Client B (2) website 21. Executive 20 works on 11 and 21,
 * executive 21 on 12.
 */

// ------------------------------------------------------------------ users
const role = (
  name: string,
  permissions: string[] = [],
  deleted_at: Date | null = null,
) => ({ name, permissions, deleted_at });
const USERS: Record<string, any> = {
  admin: { id: 2, username: 'admin', role: role('ADMIN') },
  // ADMIN as seeded (prisma/seed.ts): legacy MANAGE_SEO among other non-SEO permissions
  adminSeeded: {
    id: 3,
    username: 'admin-seeded',
    role: role('ADMIN', ['MANAGE_SEO', 'VIEW_PROJECTS', 'MANAGE_USERS']),
  },
  projectManager: {
    id: 4,
    username: 'pm',
    role: role('PROJECT_MANAGER', ['VIEW_PROJECTS', 'MANAGE_TASKS']),
  },
  member: {
    id: 5,
    username: 'member',
    role: role('TEAM_MEMBER', ['VIEW_PROJECTS']),
  },
  sales: {
    id: 6,
    username: 'sales',
    role: role('SALES_EXECUTIVE', ['VIEW_LEADS']),
  },
  customWith: {
    id: 7,
    username: 'content-lead',
    role: role('CONTENT_LEAD', ['VIEW_SEO_TASKS']),
  },
  customWithout: {
    id: 8,
    username: 'content-writer',
    role: role('CONTENT_WRITER', ['VIEW_PROJECTS']),
  },
  // Primary role without SEO permissions, active secondary role with VIEW_SEO_DASHBOARD
  multiRole: {
    id: 9,
    username: 'multi',
    role: role('TEAM_MEMBER', ['VIEW_PROJECTS']),
    roles: [
      role('TEAM_MEMBER', ['VIEW_PROJECTS']),
      role('SEO_VIEWER', ['VIEW_SEO_DASHBOARD']),
    ],
  },
  // The same, but the secondary role is soft-deleted: grants nothing
  multiRoleDeleted: {
    id: 12,
    username: 'multi-deleted',
    role: role('TEAM_MEMBER', ['VIEW_PROJECTS']),
    roles: [
      role('TEAM_MEMBER', ['VIEW_PROJECTS']),
      role('SEO_VIEWER', ['VIEW_SEO_DASHBOARD'], new Date('2026-01-01')),
    ],
  },
  dashboardViewer: {
    id: 13,
    username: 'dashboard',
    role: role('SEO_VIEWER', ['VIEW_SEO_DASHBOARD']),
  },
  reportViewer: {
    id: 14,
    username: 'report-viewer',
    role: role('REPORT_VIEWER', ['VIEW_SEO_REPORTS']),
  },
  reportManager: {
    id: 15,
    username: 'report-manager',
    role: role('REPORT_MANAGER', ['MANAGE_SEO_REPORTS']),
  },
  exec: { id: 20, username: 'exec', role: role('SEO_EXECUTIVE') },
  // An executive's permissions never widen the executive scope
  execWithDashboard: {
    id: 20,
    username: 'exec',
    role: role('SEO_EXECUTIVE', ['VIEW_SEO_DASHBOARD', 'VIEW_SEO_WEBSITES']),
  },
  manager: { id: 10, username: 'manager', role: role('SEO_MANAGER') },
  super: { id: 1, username: 'owner', role: role('SUPER_ADMIN') },
  superuser: {
    id: 16,
    username: 'root',
    is_superuser: true,
    role: role('TEAM_MEMBER'),
  },
  clientA: {
    id: 40,
    username: 'portal-a',
    client_id: 1,
    email: 'portal@client-a.test',
    role: role('CLIENT'),
  },
};

/** `x-test-user: perm:<ID>` = a custom staff role holding exactly that permission. */
const userFor = (key: string) =>
  key.startsWith('perm:')
    ? { id: 50, username: 'custom', role: role('CUSTOM_STAFF', [key.slice(5)]) }
    : USERS[key];

class TestAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const user = userFor(String(req.headers['x-test-user'] ?? ''));
    if (!user) throw new UnauthorizedException();
    req.user = user;
    return true;
  }
}

// ------------------------------------------------------------------ in-memory store
const day = (s: string) => new Date(`${s}T00:00:00Z`);
const TABLES: Record<string, any[]> = {
  client: [
    {
      id: 1,
      name: 'Client A',
      company_name: 'Client A Ltd',
      email: 'contact@client-a.test',
      deleted_at: null,
    },
    {
      id: 2,
      name: 'Client B',
      company_name: 'Client B Ltd',
      email: 'contact@client-b.test',
      deleted_at: null,
    },
  ],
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
      status: 'active',
      assigned_executive_id: 20,
      assigned_by_id: 10,
    },
    {
      id: 12,
      client_id: 1,
      website_name: 'a-blog.test',
      status: 'active',
      assigned_executive_id: 21,
      assigned_by_id: 10,
    },
    {
      id: 21,
      client_id: 2,
      website_name: 'b-store.test',
      status: 'active',
      assigned_executive_id: 20,
      assigned_by_id: 10,
    },
  ],
  sEOKeyword: [
    { id: 601, website_id: 11, keyword: 'running shoes' },
    { id: 602, website_id: 12, keyword: 'blog tips' },
    { id: 603, website_id: 21, keyword: 'store deals' },
  ],
  sEODailyWorkLog: [
    {
      id: 501,
      executive_id: 20,
      website_id: 11,
      created_by_id: 20,
      updated_by_id: null,
      approved_by_id: 10,
      rejected_by_id: null,
      status: 'approved',
      total_count: 1,
      remarks: 'A shop work',
      log_date: day('2026-12-01'),
      seo_task_id: null,
    },
    {
      id: 502,
      executive_id: 21,
      website_id: 12,
      created_by_id: 21,
      updated_by_id: null,
      approved_by_id: null,
      rejected_by_id: null,
      status: 'submitted',
      total_count: 1,
      remarks: 'A blog work',
      log_date: day('2026-12-01'),
      seo_task_id: null,
    },
    {
      id: 503,
      executive_id: 20,
      website_id: 21,
      created_by_id: 20,
      updated_by_id: null,
      approved_by_id: 10,
      rejected_by_id: null,
      status: 'approved',
      total_count: 1,
      remarks: 'B store work',
      log_date: day('2026-12-02'),
      seo_task_id: null,
    },
  ],
  sEODailyWorkLogItem: [
    {
      id: 1,
      work_log_id: 501,
      activity_type_id: 1,
      count: 1,
      username: 'acct-a',
      password: null,
    },
    {
      id: 2,
      work_log_id: 502,
      activity_type_id: 1,
      count: 1,
      username: 'acct-b',
      password: null,
    },
    {
      id: 3,
      work_log_id: 503,
      activity_type_id: 1,
      count: 1,
      username: 'acct-c',
      password: null,
    },
  ],
  sEOTask: [
    {
      id: 101,
      website_id: 11,
      assigned_executive_id: 20,
      created_by_id: 10,
      title: 'A shop citations',
      description: '',
      status: 'pending',
      priority: 'high',
      due_date: day('2026-12-31'),
      activity_type_id: null,
    },
    {
      id: 102,
      website_id: 12,
      assigned_executive_id: 21,
      created_by_id: 10,
      title: 'A blog outreach',
      description: '',
      status: 'in_progress',
      priority: 'medium',
      due_date: day('2026-12-31'),
      activity_type_id: null,
    },
    {
      id: 201,
      website_id: 21,
      assigned_executive_id: 20,
      created_by_id: 10,
      title: 'B store audit',
      description: '',
      status: 'pending',
      priority: 'low',
      due_date: day('2026-12-31'),
      activity_type_id: null,
    },
  ],
  sEOReminder: [
    {
      id: 1001,
      website_id: 11,
      assigned_executive_id: 20,
      created_by_id: 10,
      title: 'A renewal',
      status: 'pending',
      due_date: day('2026-12-31'),
    },
    {
      id: 1002,
      website_id: 12,
      assigned_executive_id: 21,
      created_by_id: 10,
      title: 'A blog renewal',
      status: 'pending',
      due_date: day('2026-12-31'),
    },
    {
      id: 2001,
      website_id: 21,
      assigned_executive_id: 21,
      created_by_id: 10,
      title: 'B renewal',
      status: 'pending',
      due_date: day('2026-12-31'),
    },
  ],
  sEOMonthlyTarget: [
    {
      id: 5001,
      executive_id: 20,
      website_id: 11,
      activity_type_id: 1,
      month: '2026-12',
      target_count: 10,
    },
    {
      id: 5002,
      executive_id: 21,
      website_id: 12,
      activity_type_id: 1,
      month: '2026-12',
      target_count: 20,
    },
    {
      id: 5003,
      executive_id: 21,
      website_id: null,
      activity_type_id: 1,
      month: '2026-12',
      target_count: 30,
    },
  ],
  sEOActivityType: [{ id: 1, name: 'Profile' }],
  proofFile: [],
};

type Relation = { model: string; get: (row: any) => any; many?: boolean };
const one = (model: string, key: string): Relation => ({
  model,
  get: (row) => TABLES[model].find((r) => r.id === row[key]) ?? null,
});
const many = (model: string, key: string): Relation => ({
  model,
  many: true,
  get: (row) => TABLES[model].filter((r) => r[key] === row.id),
});
const RELATIONS: Record<string, Record<string, Relation>> = {
  sEOWebsite: {
    client: one('client', 'client_id'),
    assigned_executive: one('user', 'assigned_executive_id'),
    assigned_by: one('user', 'assigned_by_id'),
  },
  sEOKeyword: { website: one('sEOWebsite', 'website_id') },
  sEODailyWorkLog: {
    website: one('sEOWebsite', 'website_id'),
    executive: one('user', 'executive_id'),
    created_by: one('user', 'created_by_id'),
    updated_by: one('user', 'updated_by_id'),
    approved_by: one('user', 'approved_by_id'),
    rejected_by: one('user', 'rejected_by_id'),
    items: many('sEODailyWorkLogItem', 'work_log_id'),
    proof_files: many('proofFile', 'work_log_id'),
  },
  sEODailyWorkLogItem: {
    activity_type: one('sEOActivityType', 'activity_type_id'),
  },
  sEOTask: {
    website: one('sEOWebsite', 'website_id'),
    assigned_executive: one('user', 'assigned_executive_id'),
    created_by: one('user', 'created_by_id'),
    activity_type: one('sEOActivityType', 'activity_type_id'),
    timeline: { model: 'timeline', many: true, get: () => [] },
  },
  sEOReminder: {
    website: one('sEOWebsite', 'website_id'),
    assigned_executive: one('user', 'assigned_executive_id'),
    created_by: one('user', 'created_by_id'),
  },
  sEOMonthlyTarget: {
    executive: one('user', 'executive_id'),
    website: one('sEOWebsite', 'website_id'),
    activity_type: one('sEOActivityType', 'activity_type_id'),
  },
};

const scalarMatches = (value: any, cond: any): boolean => {
  if (cond === null) return value == null;
  if (cond instanceof Date)
    return value instanceof Date && value.getTime() === cond.getTime();
  if (typeof cond === 'object') {
    return Object.entries(cond).every(([op, arg]: [string, any]) => {
      if (op === 'in') return arg.includes(value);
      if (op === 'lt') return value != null && value < arg;
      if (op === 'gte') return value != null && value >= arg;
      if (op === 'lte') return value != null && value <= arg;
      if (op === 'not') return arg === null ? value != null : value !== arg;
      if (op === 'contains')
        return String(value ?? '')
          .toLowerCase()
          .includes(String(arg).toLowerCase());
      throw new Error(`in-memory prisma: unsupported operator ${op}`);
    });
  }
  return value === cond;
};

/** Evaluates a Prisma `where` (the subset the SEO service uses) against one row. */
const matches = (model: string, row: any, where: any): boolean =>
  Object.entries(where ?? {}).every(([key, cond]: [string, any]) => {
    if (key === 'OR') return cond.some((c: any) => matches(model, row, c));
    if (key === 'AND')
      return [].concat(cond).every((c: any) => matches(model, row, c));
    if (key === 'NOT')
      return ![].concat(cond).some((c: any) => matches(model, row, c));
    const relation = RELATIONS[model]?.[key];
    if (relation?.many)
      return relation
        .get(row)
        .some((r: any) => matches(relation.model, r, cond.some));
    if (relation) {
      const related = relation.get(row);
      return related != null && matches(relation.model, related, cond);
    }
    return scalarMatches(row[key], cond);
  });

const pick = (row: any, select: any) =>
  Object.fromEntries(Object.keys(select).map((k) => [k, row[k]]));
const project = (model: string, row: any, include: any): any => {
  const out: any = { ...row };
  for (const [key, spec] of Object.entries<any>(include ?? {})) {
    const relation = RELATIONS[model]?.[key];
    if (!relation)
      throw new Error(`in-memory prisma: unmodelled relation ${model}.${key}`);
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

/** Write calls that reached the store (recorded, never applied: the tables are shared). */
const WRITES: string[] = [];

const createPrisma = () => {
  const model = (name: string) => {
    const rows = (where: any) =>
      TABLES[name]
        .filter((r) => matches(name, r, where))
        .sort((a, b) => a.id - b.id);
    const shapeRow = (r: any, args: any) =>
      args?.select ? pick(r, args.select) : project(name, r, args?.include);
    return {
      findMany: jest.fn(async (args: any = {}) => {
        const start = args.skip ?? 0;
        return rows(args.where)
          .slice(start, args.take === undefined ? undefined : start + args.take)
          .map((r) => shapeRow(r, args));
      }),
      findUnique: jest.fn(async (args: any) =>
        rows(args.where)[0] ? shapeRow(rows(args.where)[0], args) : null,
      ),
      findFirst: jest.fn(async (args: any = {}) =>
        rows(args.where)[0] ? shapeRow(rows(args.where)[0], args) : null,
      ),
      count: jest.fn(async (args: any = {}) => rows(args.where).length),
      // Prisma groupBy (by one field, _count._all) over the rows the filter matches
      groupBy: jest.fn(async ({ by, where }: any) => {
        const counts = new Map<any, number>();
        for (const r of rows(where))
          counts.set(r[by[0]], (counts.get(r[by[0]]) ?? 0) + 1);
        return [...counts].map(([key, n]) => ({
          [by[0]]: key,
          _count: { _all: n },
        }));
      }),
      create: jest.fn(async (args: any) => {
        WRITES.push(`${name}.create`);
        return { id: 9999, ...args.data };
      }),
      update: jest.fn(async (args: any) => {
        WRITES.push(`${name}.update:${args.where.id}`);
        return { ...rows(args.where)[0], ...args.data };
      }),
      delete: jest.fn(async (args: any) => {
        WRITES.push(`${name}.delete:${args.where.id}`);
        return rows(args.where)[0];
      }),
    };
  };
  const prisma: any = {};
  for (const name of [
    'client',
    'sEOWebsite',
    'sEOKeyword',
    'sEODailyWorkLog',
    'sEOTask',
    'sEOReminder',
    'sEOMonthlyTarget',
  ]) {
    prisma[name] = model(name);
  }
  return prisma;
};

// ------------------------------------------------------------------ expectations
/**
 * The mapping approved for Phase 5.3 (with the follow-up adding VIEW_SEO_DASHBOARD to websites and
 * keywords), pinned here independently of the service constant.
 */
const EXPECTED_MAPPING: Record<string, string[]> = {
  websites: [
    'VIEW_SEO_WEBSITES',
    'MANAGE_SEO_WEBSITES',
    'VIEW_SEO_REPORTS',
    'MANAGE_SEO_REPORTS',
    'VIEW_SEO_DASHBOARD',
  ],
  keywords: ['VIEW_SEO_WEBSITES', 'MANAGE_SEO_WEBSITES', 'VIEW_SEO_DASHBOARD'],
  dailyLogs: ['VIEW_SEO_ACTIVITIES', 'MANAGE_SEO', 'VIEW_SEO_DASHBOARD'],
  tasks: ['VIEW_SEO_TASKS', 'MANAGE_SEO', 'VIEW_SEO_DASHBOARD'],
  reminders: ['VIEW_SEO_REMINDERS', 'MANAGE_SEO', 'VIEW_SEO_DASHBOARD'],
  targets: ['MANAGE_SEO_TARGETS', 'MANAGE_SEO', 'VIEW_SEO_DASHBOARD'],
};
const AREAS = Object.keys(EXPECTED_MAPPING);
const ALL: Record<string, number[]> = {
  websites: [11, 12, 21],
  keywords: [601, 602, 603],
  dailyLogs: [501, 502, 503],
  tasks: [101, 102, 201],
  reminders: [1001, 1002, 2001],
  targets: [5001, 5002, 5003],
};
const NONE: Record<string, number[]> = Object.fromEntries(
  AREAS.map((a) => [a, []]),
);
/** Full data for the listed areas, nothing for the others. */
const fullFor = (...areas: string[]) =>
  Object.fromEntries(AREAS.map((a) => [a, areas.includes(a) ? ALL[a] : []]));
// Every SEO permission in the catalogue, plus one unrelated permission
const SEO_PERMISSIONS = [
  'MANAGE_SEO',
  'VIEW_SEO_DASHBOARD',
  'VIEW_SEO_WEBSITES',
  'MANAGE_SEO_WEBSITES',
  'VIEW_SEO_ACTIVITIES',
  'MANAGE_SEO_ACTIVITIES',
  'IMPORT_SEO_ACTIVITIES',
  'MANAGE_SEO_TARGETS',
  'VIEW_SEO_TASKS',
  'MANAGE_SEO_TASKS',
  'VIEW_SEO_REMINDERS',
  'MANAGE_SEO_REMINDERS',
  'VIEW_SEO_REPORTS',
  'MANAGE_SEO_REPORTS',
  'PUBLISH_SEO_REPORTS',
  'EXPORT_SEO_REPORTS',
  'VIEW_PROJECTS',
];

describe('SEO read scope for staff outside the SEO roles (HTTP, Phase 5.3)', () => {
  let app: INestApplication;

  beforeEach(async () => {
    WRITES.length = 0;
    const key = nodeCrypto.randomBytes(32).toString('base64');
    const env: Record<string, string> = {
      CREDENTIAL_KEYS: `1:${key}`,
      CREDENTIAL_ACTIVE_KEY_VERSION: '1',
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [
        WebsitesController,
        SeoKeywordsController,
        SeoDailyLogsController,
        SeoTasksController,
        SeoRemindersController,
        SeoMonthlyTargetsController,
      ],
      providers: [
        SeoService,
        CredentialCryptoService,
        { provide: CredentialAuditService, useValue: { record: jest.fn() } },
        { provide: ConfigService, useValue: { get: (k: string) => env[k] } },
        { provide: PrismaService, useValue: createPrisma() },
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

  const get = (user: string, url: string) =>
    request(app.getHttpServer()).get(url).set('x-test-user', user);
  const ids = (rows: any[]) => rows.map((r) => r.id).sort((a, b) => a - b);

  /** What one user can read from every gated list endpoint (all=true and paged forms agree). */
  const readAll = async (user: string): Promise<Record<string, number[]>> => {
    const keywordsAll = (
      await get(user, '/api/v1/seo-keywords?all=true').expect(200)
    ).body;
    const keywordsPaged = (
      await get(user, '/api/v1/seo-keywords?limit=50').expect(200)
    ).body;
    expect(ids(keywordsPaged.results)).toEqual(ids(keywordsAll));
    const logsAll = (
      await get(user, '/api/v1/seo-daily-logs?all=true').expect(200)
    ).body;
    const logsPaged = (
      await get(user, '/api/v1/seo-daily-logs?limit=50').expect(200)
    ).body;
    expect(ids(logsPaged.results)).toEqual(ids(logsAll));
    expect(logsPaged.count).toBe(logsAll.length);
    const tasks = (
      await get(user, '/api/v1/seo-tasks?page_size=50').expect(200)
    ).body;
    expect(tasks.stats.total).toBe(tasks.results.length);
    return {
      websites: ids((await get(user, '/api/v1/websites').expect(200)).body),
      keywords: ids(keywordsAll),
      dailyLogs: ids(logsAll),
      tasks: ids(tasks.results),
      reminders: ids(
        (await get(user, '/api/v1/seo-reminders').expect(200)).body,
      ),
      targets: ids(
        (await get(user, '/api/v1/seo-monthly-targets').expect(200)).body,
      ),
    };
  };

  it('the service applies exactly the approved mapping, using existing permission ids only', () => {
    expect(
      Object.fromEntries(
        Object.entries(SEO_STAFF_READ_PERMISSIONS).map(([a, p]) => [a, [...p]]),
      ),
    ).toEqual(EXPECTED_MAPPING);
    for (const permission of Object.values(EXPECTED_MAPPING).flat())
      expect(isKnownPermission(permission)).toBe(true);
  });

  it('each single permission grants exactly its mapped areas (every SEO permission in the catalogue)', async () => {
    for (const permission of SEO_PERMISSIONS) {
      const expected = Object.fromEntries(
        AREAS.map((a) => [
          a,
          EXPECTED_MAPPING[a].includes(permission) ? ALL[a] : [],
        ]),
      );
      expect({ permission, read: await readAll(`perm:${permission}`) }).toEqual(
        { permission, read: expected },
      );
    }
  });

  it('ADMIN, PROJECT_MANAGER, TEAM_MEMBER, SALES and custom roles without an SEO read permission read nothing', async () => {
    for (const user of [
      'admin',
      'projectManager',
      'member',
      'sales',
      'customWithout',
      'multiRoleDeleted',
    ]) {
      expect({ user, read: await readAll(user) }).toEqual({ user, read: NONE });
    }
  });

  it('role names grant nothing; permissions do (ADMIN as seeded holds MANAGE_SEO; a custom role with VIEW_SEO_TASKS)', async () => {
    expect(await readAll('adminSeeded')).toEqual(
      fullFor('dailyLogs', 'tasks', 'reminders', 'targets'),
    );
    expect(await readAll('customWith')).toEqual(fullFor('tasks'));
  });

  it('VIEW_SEO_DASHBOARD is the umbrella read: websites, keywords and the dashboard data', async () => {
    expect(await readAll('dashboardViewer')).toEqual(ALL);
    expect(await readAll('perm:VIEW_SEO_DASHBOARD')).toEqual(ALL);
    // Website and keyword details too
    await get('dashboardViewer', '/api/v1/websites/12').expect(200);
    await get('dashboardViewer', '/api/v1/websites/999').expect(404);
  });

  it('VIEW_SEO_DASHBOARD grants no website or keyword writes (403, nothing reaches the store)', async () => {
    const send = (user: string, method: string, url: string, body: any = {}) =>
      (request(app.getHttpServer()) as any)
        [method](url)
        .set('x-test-user', user)
        .send(body);
    const writes: [string, string, any][] = [
      ['post', '/api/v1/websites', { client: 1, website_name: 'new.test' }],
      ['put', '/api/v1/websites/12', { website_name: 'renamed.test' }],
      ['patch', '/api/v1/websites/12', { status: 'inactive' }],
      ['delete', '/api/v1/websites/12', undefined],
      ['post', '/api/v1/seo-keywords', { website: 11, keyword: 'new kw' }],
      ['put', '/api/v1/seo-keywords/602', { keyword: 'renamed kw' }],
      ['delete', '/api/v1/seo-keywords/602', undefined],
    ];
    for (const user of [
      'dashboardViewer',
      'perm:VIEW_SEO_DASHBOARD',
      'multiRole',
    ]) {
      for (const [method, url, body] of writes) {
        await send(user, method, url, body).expect(403);
      }
    }
    expect(WRITES).toEqual([]);
    // Control: the same store does receive writes from an SEO manager
    await send('manager', 'delete', '/api/v1/websites/12').expect(204);
    await send('manager', 'delete', '/api/v1/seo-keywords/602').expect(204);
    expect(WRITES).toEqual(['sEOWebsite.delete:12', 'sEOKeyword.delete:602']);
  });

  it('a secondary role grants its permissions (multi-role union); a deleted secondary role grants none', async () => {
    expect(await readAll('multiRole')).toEqual(ALL);
    expect(await readAll('multiRoleDeleted')).toEqual(NONE);
  });

  it('VIEW_SEO_REPORTS and MANAGE_SEO_REPORTS keep the SEO report website picker (every website, with client_id)', async () => {
    for (const user of ['reportViewer', 'reportManager']) {
      const websites = (await get(user, '/api/v1/websites/').expect(200)).body;
      expect(ids(websites)).toEqual([11, 12, 21]);
      // SEOReportsPage filters the list by client_id and shows website_name
      expect(
        websites
          .filter((w: any) => w.client_id === 1)
          .map((w: any) => w.website_name)
          .sort(),
      ).toEqual(['a-blog.test', 'a-shop.test']);
      expect(await readAll(user)).toEqual(fullFor('websites'));
    }
  });

  it('SEO managers, super admins and is_superuser read everything (unchanged)', async () => {
    for (const user of ['manager', 'super', 'superuser'])
      expect(await readAll(user)).toEqual(ALL);
  });

  it('SEO executive scope is unchanged, and permissions never widen it', async () => {
    const own = {
      websites: [11, 21],
      keywords: [601, 603],
      dailyLogs: [501, 503],
      tasks: [101, 201],
      reminders: [1001],
      targets: [5001],
    };
    expect(await readAll('exec')).toEqual(own);
    expect(await readAll('execWithDashboard')).toEqual(own);
  });

  it('CLIENT isolation is unchanged', async () => {
    expect(await readAll('clientA')).toEqual({
      websites: [11, 12],
      keywords: [601, 602],
      dailyLogs: [501],
      tasks: [101, 102],
      reminders: [],
      targets: [],
    });
  });

  it('detail reads: 404 without the permission, exactly like a missing record; 200 with it', async () => {
    for (const [url, area] of [
      ['/api/v1/websites/12', 'websites'],
      ['/api/v1/seo-daily-logs/502', 'dailyLogs'],
    ]) {
      const missing = url.replace(/\d+$/, '999');
      for (const permission of SEO_PERMISSIONS) {
        const user = `perm:${permission}`;
        if (EXPECTED_MAPPING[area].includes(permission)) {
          await get(user, url).expect(200);
        } else {
          const refused = (await get(user, url).expect(404)).body;
          expect(refused).toEqual((await get(user, missing).expect(404)).body);
        }
      }
      for (const user of [
        'admin',
        'member',
        'sales',
        'projectManager',
        'customWithout',
      ])
        await get(user, url).expect(404);
      for (const user of ['manager', 'super', 'superuser'])
        await get(user, url).expect(200);
    }
    await get('multiRole', '/api/v1/seo-daily-logs/502').expect(200);
    await get('multiRole', '/api/v1/websites/12').expect(200);
    await get('multiRoleDeleted', '/api/v1/websites/12').expect(404);
  });

  it('query parameters cannot widen access for staff without the permission', async () => {
    const empty = { count: 0, next: null, previous: null, results: [] };
    for (const user of ['member', 'admin', 'customWithout']) {
      expect(
        (
          await get(user, '/api/v1/seo-keywords?website=11&all=true').expect(
            200,
          )
        ).body,
      ).toEqual([]);
      expect(
        (
          await get(
            user,
            '/api/v1/seo-keywords?search=shoes&page=1&limit=100',
          ).expect(200)
        ).body,
      ).toEqual(empty);
      expect(
        (
          await get(
            user,
            '/api/v1/seo-daily-logs?executive=20&website=11&status=approved&all=true',
          ).expect(200)
        ).body,
      ).toEqual([]);
      expect(
        (
          await get(
            user,
            '/api/v1/seo-daily-logs?executive=21&page=1&limit=100',
          ).expect(200)
        ).body,
      ).toEqual(empty);
      for (const query of [
        'executive=20',
        'website=11',
        'search=A%20shop',
        'status=pending',
        'page=1&page_size=100',
      ]) {
        const tasks = (
          await get(user, `/api/v1/seo-tasks?${query}`).expect(200)
        ).body;
        expect(tasks.results).toEqual([]);
        expect(tasks.count).toBe(0);
        expect(tasks.stats.total).toBe(0);
      }
    }
  });

  it('the empty responses keep the normal response shapes', async () => {
    const permitted = (await get('manager', '/api/v1/seo-tasks').expect(200))
      .body;
    const refused = (await get('member', '/api/v1/seo-tasks').expect(200)).body;
    expect(Object.keys(refused).sort()).toEqual(Object.keys(permitted).sort());
    expect(Object.keys(refused.stats).sort()).toEqual(
      Object.keys(permitted.stats).sort(),
    );
    const logsPermitted = (
      await get('manager', '/api/v1/seo-daily-logs').expect(200)
    ).body;
    const logsRefused = (
      await get('member', '/api/v1/seo-daily-logs').expect(200)
    ).body;
    expect(Object.keys(logsRefused).sort()).toEqual(
      Object.keys(logsPermitted).sort(),
    );
  });

  it('for permitted staff the filters still narrow (never widen)', async () => {
    expect(
      ids(
        (await get('customWith', '/api/v1/seo-tasks?website=11').expect(200))
          .body.results,
      ),
    ).toEqual([101]);
    expect(
      ids(
        (await get('customWith', '/api/v1/seo-tasks?executive=21').expect(200))
          .body.results,
      ),
    ).toEqual([102]);
    expect(
      ids(
        (
          await get(
            'dashboardViewer',
            '/api/v1/seo-daily-logs?all=true&executive=20',
          ).expect(200)
        ).body,
      ),
    ).toEqual([501, 503]);
    expect(
      ids(
        (
          await get(
            'perm:VIEW_SEO_WEBSITES',
            '/api/v1/seo-keywords?all=true&website=12',
          ).expect(200)
        ).body,
      ),
    ).toEqual([602]);
  });
});
