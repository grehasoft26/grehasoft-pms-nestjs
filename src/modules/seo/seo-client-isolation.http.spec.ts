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
  SeoMonthlyTargetsController,
  SeoRemindersController,
  SeoTasksController,
  WebsitesController,
} from './seo.controller';
import { SeoService } from './seo.service';
import { PrismaService } from '../../core/prisma.service';
import { CredentialCryptoService } from '../../core/credential-crypto.service';
import { CredentialAuditService } from '../credential-audit/credential-audit.service';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';

/**
 * Phase 5.2: CLIENT data isolation over HTTP. Real controllers and SeoService over an in-memory
 * store that evaluates Prisma `where` filters, so ownership boundaries are checked on the rows
 * returned, not only on role names.
 *
 * Client A (id 1) owns websites 11 and 12; Client B (id 2) owns website 21; Client C (id 3, soft
 * deleted) owns website 31. Clients 4 and 5 share one email. Executive 20 works on 11 and 21,
 * executive 21 on 12, 21 and 31.
 */
const role = (name: string) => ({ name, permissions: [], deleted_at: null });
const USERS: Record<string, any> = {
  clientA: {
    id: 40,
    username: 'portal-a',
    client_id: 1,
    email: 'portal@client-a.test',
    role: role('CLIENT'),
  },
  clientB: {
    id: 41,
    username: 'portal-b',
    client_id: 2,
    email: 'portal@client-b.test',
    role: role('CLIENT'),
  },
  // Linked to A by users.client_id while its email is Client B's contact email: the link wins
  clientAWithBEmail: {
    id: 42,
    username: 'portal-a2',
    client_id: 1,
    email: 'contact@client-b.test',
    role: role('CLIENT'),
  },
  // Older portal user without the link: resolved by the one client with that email (Client B)
  legacyB: {
    id: 43,
    username: 'legacy-b',
    client_id: null,
    email: 'contact@client-b.test',
    role: role('CLIENT'),
  },
  // Email shared by two clients: cannot be resolved, so nothing is returned
  ambiguous: {
    id: 44,
    username: 'ambiguous',
    client_id: null,
    email: 'shared@example.test',
    role: role('CLIENT'),
  },
  // Linked to a soft-deleted client
  deletedLink: {
    id: 45,
    username: 'deleted-link',
    client_id: 3,
    email: 'portal@client-c.test',
    role: role('CLIENT'),
  },
  unlinked: {
    id: 46,
    username: 'unlinked',
    client_id: null,
    email: 'nobody@nowhere.test',
    role: role('CLIENT'),
  },
  super: { id: 1, username: 'owner', role: role('SUPER_ADMIN') },
  superuser: {
    id: 2,
    username: 'root',
    is_superuser: true,
    role: role('TEAM_MEMBER'),
  },
  manager: { id: 10, username: 'manager', role: role('SEO_MANAGER') },
  exec: { id: 20, username: 'exec', role: role('SEO_EXECUTIVE') },
  member: { id: 30, username: 'member', role: role('TEAM_MEMBER') },
  // Other staff holding the existing SEO read permissions (Phase 5.3); `member` holds none
  seoStaff: {
    id: 31,
    username: 'seo-staff',
    role: {
      ...role('TEAM_MEMBER'),
      permissions: [
        'VIEW_SEO_WEBSITES',
        'VIEW_SEO_TASKS',
        'VIEW_SEO_REMINDERS',
        'MANAGE_SEO_TARGETS',
      ],
    },
  },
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

const DELETED = new Date('2026-01-01T00:00:00Z');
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
    {
      id: 3,
      name: 'Client C',
      company_name: 'Client C Ltd',
      email: 'contact@client-c.test',
      deleted_at: DELETED,
    },
    {
      id: 4,
      name: 'Shared One',
      company_name: 'Shared One',
      email: 'shared@example.test',
      deleted_at: null,
    },
    {
      id: 5,
      name: 'Shared Two',
      company_name: 'Shared Two',
      email: 'shared@example.test',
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
    {
      id: 31,
      client_id: 3,
      website_name: 'c-old.test',
      status: 'active',
      assigned_executive_id: 21,
      assigned_by_id: 10,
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
      status: 'completed',
      priority: 'medium',
      due_date: day('2026-11-30'),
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
      priority: 'high',
      due_date: day('2026-12-31'),
      activity_type_id: null,
    },
    {
      id: 202,
      website_id: 21,
      assigned_executive_id: 21,
      created_by_id: 10,
      title: 'B store backlinks',
      description: '',
      status: 'in_progress',
      priority: 'low',
      due_date: day('2026-12-31'),
      activity_type_id: null,
    },
    {
      id: 301,
      website_id: 31,
      assigned_executive_id: 21,
      created_by_id: 10,
      title: 'C legacy task',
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
      website_id: 21,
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
};

const byId = (table: string, key: string) => (row: any) =>
  TABLES[table].find((r) => r.id === row[key]) ?? null;
/** To-one relations: how to load each one, and its model (for nested filters). */
const RELATIONS: Record<
  string,
  Record<string, { model: string; get: (row: any) => any; many?: boolean }>
> = {
  client: {
    // users.client_id back-relation (Client.portal_users)
    portal_users: {
      model: 'user',
      many: true,
      get: (c: any) => Object.values(USERS).filter((u) => u.client_id === c.id),
    },
  },
  sEOWebsite: {
    client: { model: 'client', get: byId('client', 'client_id') },
    assigned_executive: {
      model: 'user',
      get: byId('user', 'assigned_executive_id'),
    },
    assigned_by: { model: 'user', get: byId('user', 'assigned_by_id') },
  },
  sEOTask: {
    website: { model: 'sEOWebsite', get: byId('sEOWebsite', 'website_id') },
    assigned_executive: {
      model: 'user',
      get: byId('user', 'assigned_executive_id'),
    },
    created_by: { model: 'user', get: byId('user', 'created_by_id') },
    activity_type: {
      model: 'sEOActivityType',
      get: byId('sEOActivityType', 'activity_type_id'),
    },
    timeline: { model: 'timeline', get: () => [] },
  },
  sEOReminder: {
    website: { model: 'sEOWebsite', get: byId('sEOWebsite', 'website_id') },
    assigned_executive: {
      model: 'user',
      get: byId('user', 'assigned_executive_id'),
    },
    created_by: { model: 'user', get: byId('user', 'created_by_id') },
  },
  sEOMonthlyTarget: {
    executive: { model: 'user', get: byId('user', 'executive_id') },
    website: { model: 'sEOWebsite', get: byId('sEOWebsite', 'website_id') },
    activity_type: {
      model: 'sEOActivityType',
      get: byId('sEOActivityType', 'activity_type_id'),
    },
  },
};

const scalarMatches = (value: any, cond: any): boolean => {
  if (cond === null) return value == null;
  if (typeof cond === 'object' && !(cond instanceof Date)) {
    return Object.entries(cond).every(([op, arg]: [string, any]) => {
      switch (op) {
        case 'in':
          return arg.includes(value);
        case 'lt':
          return value != null && value < arg;
        case 'contains':
          return String(value ?? '')
            .toLowerCase()
            .includes(String(arg).toLowerCase());
        default:
          throw new Error(`in-memory prisma: unsupported operator ${op}`);
      }
    });
  }
  if (cond instanceof Date)
    return value instanceof Date && value.getTime() === cond.getTime();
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
    if (relation?.many) {
      const related: any[] = relation.get(row);
      if (Object.keys(cond).some((op) => op !== 'some'))
        throw new Error(`in-memory prisma: unsupported list filter on ${key}`);
      return related.some((r) => matches(relation.model, r, cond.some));
    }
    if (relation) {
      const related = relation.get(row);
      return related != null && matches(relation.model, related, cond);
    }
    return scalarMatches(row[key], cond);
  });

const pick = (row: any, select: any) =>
  Object.fromEntries(Object.keys(select).map((k) => [k, row[k]]));
const project = (model: string, row: any, include: any) => {
  const out: any = { ...row };
  for (const [key, spec] of Object.entries<any>(include ?? {})) {
    const relation = RELATIONS[model]?.[key];
    if (!relation)
      throw new Error(`in-memory prisma: unmodelled relation ${model}.${key}`);
    const value = relation.get(row);
    out[key] = value && spec?.select ? pick(value, spec.select) : value;
  }
  return out;
};

const createPrisma = () => {
  const model = (name: string) => {
    const rows = (where: any) =>
      TABLES[name].filter((r) => matches(name, r, where));
    return {
      findMany: jest.fn(async ({ where, include, skip, take }: any = {}) => {
        const found = rows(where).sort((a, b) => a.id - b.id);
        const start = skip ?? 0;
        return found
          .slice(start, take === undefined ? undefined : start + take)
          .map((r) => project(name, r, include));
      }),
      findUnique: jest.fn(async ({ where, include }: any) => {
        const row = rows(where)[0];
        return row ? project(name, row, include) : null;
      }),
      findFirst: jest.fn(async ({ where, include }: any = {}) => {
        const row = rows(where)[0];
        return row ? project(name, row, include) : null;
      }),
      count: jest.fn(async ({ where }: any = {}) => rows(where).length),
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
    };
  };
  const prisma: any = {
    sEOWebsite: model('sEOWebsite'),
    sEOTask: model('sEOTask'),
    sEOReminder: model('sEOReminder'),
    sEOMonthlyTarget: model('sEOMonthlyTarget'),
    client: {
      ...model('client'),
      findMany: jest.fn(async ({ where, take }: any = {}) =>
        TABLES.client
          .filter((r) => matches('client', r, where))
          .slice(0, take ?? undefined),
      ),
    },
  };
  return prisma;
};

describe('SEO CLIENT data isolation (HTTP, Phase 5.2)', () => {
  let app: INestApplication;
  let prisma: any;

  beforeEach(async () => {
    prisma = createPrisma();
    const key = nodeCrypto.randomBytes(32).toString('base64');
    const env: Record<string, string> = {
      CREDENTIAL_KEYS: `1:${key}`,
      CREDENTIAL_ACTIVE_KEY_VERSION: '1',
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [
        WebsitesController,
        SeoTasksController,
        SeoRemindersController,
        SeoMonthlyTargetsController,
      ],
      providers: [
        SeoService,
        CredentialCryptoService,
        { provide: CredentialAuditService, useValue: { record: jest.fn() } },
        { provide: ConfigService, useValue: { get: (k: string) => env[k] } },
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

  const get = (user: string, url: string) =>
    request(app.getHttpServer()).get(url).set('x-test-user', user);
  const ids = (rows: any[]) => rows.map((r) => r.id).sort((a, b) => a - b);

  describe('websites: list and detail use one ownership rule', () => {
    const api = '/api/v1/websites';

    it('each client lists only its own websites', async () => {
      expect(ids((await get('clientA', api).expect(200)).body)).toEqual([
        11, 12,
      ]);
      expect(ids((await get('clientB', api).expect(200)).body)).toEqual([21]);
    });

    it("client A reads its own website's detail", async () => {
      const res = await get('clientA', `${api}/11`).expect(200);
      expect(res.body).toMatchObject({ id: 11, client_id: 1 });
    });

    it("direct detail requests for another client's website are refused like a missing website", async () => {
      const other = await get('clientA', `${api}/21`).expect(404);
      const missing = await get('clientA', `${api}/999`).expect(404);
      expect(other.body.message).toBe('Website not found');
      expect(other.body).toEqual(missing.body); // existence is not revealed
      expect(JSON.stringify(other.body)).not.toContain('b-store');
      await get('clientB', `${api}/11`).expect(404);
      await get('clientB', `${api}/12`).expect(404);
    });

    it("users.client_id decides the client; a matching email cannot widen it to another client's websites", async () => {
      expect(
        ids((await get('clientAWithBEmail', api).expect(200)).body),
      ).toEqual([11, 12]);
      await get('clientAWithBEmail', `${api}/21`).expect(404);
    });

    it('older portal users without the link resolve through a unique client email, for the list and the detail alike', async () => {
      expect(ids((await get('legacyB', api).expect(200)).body)).toEqual([21]);
      await get('legacyB', `${api}/21`).expect(200);
      await get('legacyB', `${api}/11`).expect(404);
    });

    it('fails closed when the client cannot be determined (ambiguous email, deleted client, no link)', async () => {
      for (const user of ['ambiguous', 'deletedLink', 'unlinked']) {
        expect((await get(user, api).expect(200)).body).toEqual([]);
        for (const id of [11, 21, 31])
          await get(user, `${api}/${id}`).expect(404);
      }
    });

    it('staff access is unchanged', async () => {
      for (const user of ['super', 'superuser', 'manager', 'seoStaff']) {
        expect(ids((await get(user, api).expect(200)).body)).toEqual([
          11, 12, 21, 31,
        ]);
        await get(user, `${api}/31`).expect(200);
      }
      // Phase 5.3: other staff without an SEO read permission see no website
      expect((await get('member', api).expect(200)).body).toEqual([]);
      await get('member', `${api}/31`).expect(404);
      expect(ids((await get('exec', api).expect(200)).body)).toEqual([11, 21]);
      await get('exec', `${api}/11`).expect(200);
      await get('exec', `${api}/12`).expect(403); // executive rule unchanged
    });
  });

  describe('SEO tasks', () => {
    const api = '/api/v1/seo-tasks';

    it('each client receives only tasks of its own websites, and stats count only those', async () => {
      const a = (await get('clientA', api).expect(200)).body;
      expect(ids(a.results)).toEqual([101, 102]);
      expect(a.count).toBe(2);
      expect(a.stats).toMatchObject({
        total: 2,
        pending: 1,
        completed: 1,
        in_progress: 0,
      });

      const b = (await get('clientB', api).expect(200)).body;
      expect(ids(b.results)).toEqual([201, 202]);
      expect(b.stats.total).toBe(2);
    });

    it('the client portal request (?website=<own website>) still works with the same response structure', async () => {
      const res = (await get('clientA', `${api}/?website=11`).expect(200)).body;
      expect(Object.keys(res).sort()).toEqual([
        'count',
        'next',
        'previous',
        'results',
        'stats',
      ]);
      expect(ids(res.results)).toEqual([101]);
      expect(res.results[0]).toMatchObject({
        title: 'A shop citations',
        status: 'pending',
        website_name: 'a-shop.test',
        assigned_executive_name: 'Exec Twenty',
        assigned_executive: { id: 20, name: 'Exec Twenty', username: 'exec' },
      });
    });

    it("?website=<another client's website> returns nothing, exactly like a website that does not exist", async () => {
      const other = (await get('clientA', `${api}/?website=21`).expect(200))
        .body;
      const missing = (await get('clientA', `${api}/?website=999`).expect(200))
        .body;
      expect(other.results).toEqual([]);
      expect(other.count).toBe(0);
      expect(other.stats.total).toBe(0);
      expect(other).toEqual(missing);
      expect(
        (await get('clientB', `${api}/?website=11`).expect(200)).body.results,
      ).toEqual([]);
    });

    it("other query parameters cannot widen a client to other clients' tasks", async () => {
      // status filter: stats cover every status, still only the client's own tasks
      const byStatus = (
        await get('clientA', `${api}/?status=pending`).expect(200)
      ).body;
      expect(ids(byStatus.results)).toEqual([101]);
      expect(byStatus.stats.total).toBe(2);
      // executive filter is ignored for clients (unchanged)
      expect(
        ids(
          (await get('clientA', `${api}/?executive=21`).expect(200)).body
            .results,
        ),
      ).toEqual([101, 102]);
      // search by another client's task title or website name finds nothing
      expect(
        (await get('clientA', `${api}/?search=B%20store`).expect(200)).body
          .results,
      ).toEqual([]);
      expect(
        (await get('clientA', `${api}/?search=b-store`).expect(200)).body
          .results,
      ).toEqual([]);
      // paging through every page never reaches other clients
      const page2 = (
        await get('clientA', `${api}/?page=2&page_size=1`).expect(200)
      ).body;
      expect(ids(page2.results)).toEqual([102]);
      expect(page2.next).toBeNull();
    });

    it('users.client_id decides the client; legacy email resolution works; unresolved clients get nothing', async () => {
      expect(
        ids((await get('clientAWithBEmail', api).expect(200)).body.results),
      ).toEqual([101, 102]);
      expect(ids((await get('legacyB', api).expect(200)).body.results)).toEqual(
        [201, 202],
      );
      for (const user of ['ambiguous', 'deletedLink', 'unlinked']) {
        const res = (await get(user, api).expect(200)).body;
        expect(res.results).toEqual([]);
        expect(res.count).toBe(0);
        expect(res.stats.total).toBe(0);
        expect(
          (await get(user, `${api}/?website=31`).expect(200)).body.results,
        ).toEqual([]);
      }
    });

    it('SEO executive scoping is unchanged (own tasks across clients; another executive filter ignored)', async () => {
      expect(ids((await get('exec', api).expect(200)).body.results)).toEqual([
        101, 201,
      ]);
      expect(
        ids(
          (await get('exec', `${api}/?executive=21`).expect(200)).body.results,
        ),
      ).toEqual([101, 201]);
      expect(
        ids((await get('exec', `${api}/?website=21`).expect(200)).body.results),
      ).toEqual([201]);
    });

    it('SEO manager, super admin and other staff behaviour is unchanged', async () => {
      for (const user of ['manager', 'super', 'superuser', 'seoStaff']) {
        const all = (await get(user, api).expect(200)).body;
        expect(ids(all.results)).toEqual([101, 102, 201, 202, 301]);
        expect(all.stats.total).toBe(5);
      }
      // Phase 5.3: other staff without an SEO read permission see no task
      const none = (await get('member', api).expect(200)).body;
      expect(none.results).toEqual([]);
      expect(none.stats.total).toBe(0);
      expect(
        ids(
          (await get('manager', `${api}/?website=21`).expect(200)).body.results,
        ),
      ).toEqual([201, 202]);
      expect(
        ids(
          (await get('manager', `${api}/?executive=21`).expect(200)).body
            .results,
        ),
      ).toEqual([102, 202, 301]);
    });
  });

  describe('SEO reminders (staff-only feature: no client-portal screen uses them)', () => {
    const api = '/api/v1/seo-reminders';

    it('CLIENT users receive no reminders, own or other', async () => {
      for (const user of ['clientA', 'clientB', 'legacyB', 'unlinked']) {
        expect((await get(user, api).expect(200)).body).toEqual([]);
      }
      expect(prisma.sEOReminder.findMany).not.toHaveBeenCalled();
    });

    it('staff behaviour is unchanged', async () => {
      expect(ids((await get('manager', api).expect(200)).body)).toEqual([
        1001, 2001,
      ]);
      expect(ids((await get('seoStaff', api).expect(200)).body)).toEqual([
        1001, 2001,
      ]);
      // Phase 5.3: other staff without an SEO read permission see none
      expect((await get('member', api).expect(200)).body).toEqual([]);
      expect(ids((await get('exec', api).expect(200)).body)).toEqual([1001]);
    });
  });

  describe('SEO monthly targets (staff-only feature: no client-portal screen uses them)', () => {
    const api = '/api/v1/seo-monthly-targets';

    it('CLIENT users receive no targets, own or other', async () => {
      for (const user of ['clientA', 'clientB', 'legacyB', 'unlinked']) {
        expect((await get(user, api).expect(200)).body).toEqual([]);
      }
      expect(prisma.sEOMonthlyTarget.findMany).not.toHaveBeenCalled();
    });

    it('staff behaviour is unchanged', async () => {
      expect(ids((await get('manager', api).expect(200)).body)).toEqual([
        5001, 5002, 5003,
      ]);
      expect(ids((await get('seoStaff', api).expect(200)).body)).toEqual([
        5001, 5002, 5003,
      ]);
      // Phase 5.3: other staff without an SEO read permission see none
      expect((await get('member', api).expect(200)).body).toEqual([]);
      expect(ids((await get('exec', api).expect(200)).body)).toEqual([5001]);
    });
  });
});
