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
  WebsitesController,
} from './seo.controller';
import { SeoService } from './seo.service';
import { PrismaService } from '../../core/prisma.service';
import { CredentialCryptoService } from '../../core/credential-crypto.service';
import { CredentialAuditService } from '../credential-audit/credential-audit.service';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';

/**
 * Phase 5.6 over HTTP: real controllers and SeoService over an in-memory store that evaluates the
 * Prisma `where`, `include` and `select` the service sends.
 *  - LOW-C: keywords and daily logs resolve the CLIENT user's client like websites and tasks.
 *  - LOW-A: nested website clients carry only id, name and company_name.
 *  - LOW-B: daily-log items for clients keep the portal's fields only; read-only staff get no
 *    username; SEO managers and the log's executive are unchanged; reveal stays scoped and audited.
 *
 * Client A (1) owns website 11; Client B (2) owns 21; Client C (3, soft deleted) owns 31; clients 4
 * and 5 share one email. Executive 20 works on every website.
 */
const role = (name: string, permissions: string[] = []) => ({
  name,
  permissions,
  deleted_at: null,
});
const REVEAL = 'REVEAL_CREDENTIALS';
const USERS: Record<string, any> = {
  clientA: {
    id: 40,
    username: 'portal-a',
    client_id: 1,
    email: 'portal@a.test',
    role: role('CLIENT'),
  },
  // Older portal user without users.client_id: resolved by the one client with that email (B)
  legacyB: {
    id: 43,
    username: 'legacy-b',
    client_id: null,
    email: 'contact@b.test',
    role: role('CLIENT'),
  },
  // Email shared by clients 4 and 5: unresolved
  ambiguous: {
    id: 44,
    username: 'ambiguous',
    client_id: null,
    email: 'shared@x.test',
    role: role('CLIENT'),
  },
  // Linked to the soft-deleted client C
  deletedLink: {
    id: 45,
    username: 'deleted-link',
    client_id: 3,
    email: 'portal@c.test',
    role: role('CLIENT'),
  },
  // Email of the soft-deleted client C only: unresolved
  deletedEmail: {
    id: 46,
    username: 'deleted-email',
    client_id: null,
    email: 'contact@c.test',
    role: role('CLIENT'),
  },
  unlinked: {
    id: 47,
    username: 'unlinked',
    client_id: null,
    email: 'nobody@x.test',
    role: role('CLIENT'),
  },
  manager: { id: 10, username: 'manager', role: role('SEO_MANAGER', [REVEAL]) },
  exec: { id: 20, username: 'exec', role: role('SEO_EXECUTIVE', [REVEAL]) },
  otherExec: {
    id: 21,
    username: 'other-exec',
    role: role('SEO_EXECUTIVE', [REVEAL]),
  },
  // Read-only SEO staff (Phase 5.3 read permissions), even holding REVEAL_CREDENTIALS
  seoViewer: {
    id: 31,
    username: 'seo-viewer',
    role: role('TEAM_MEMBER', [
      'VIEW_SEO_ACTIVITIES',
      'VIEW_SEO_WEBSITES',
      REVEAL,
    ]),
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

const KEY = nodeCrypto.randomBytes(32).toString('base64');
const ENV: Record<string, string> = {
  CREDENTIAL_KEYS: `1:${KEY}`,
  CREDENTIAL_ACTIVE_KEY_VERSION: '1',
};
const SECRET = 'Third-Party-Pass-1';
const DELETED = new Date('2026-01-01T00:00:00Z');
const day = (s: string) => new Date(`${s}T00:00:00Z`);
const client = (
  id: number,
  name: string,
  email: string,
  deleted_at: Date | null = null,
) => ({
  id,
  name,
  company_name: `${name} Ltd`,
  email,
  phone: `+91-0000-${id}`,
  gst_no: `GST${id}`,
  address: `${id} Private Road`,
  status: 'active',
  created_at: DELETED,
  updated_at: DELETED,
  deleted_at,
});

let TABLES: Record<string, any[]>;
const buildTables = (crypto: CredentialCryptoService) => {
  const website = (id: number, client_id: number) => ({
    id,
    client_id,
    website_name: `site-${id}.test`,
    domain_url: `https://site-${id}.test`,
    status: 'active',
    assigned_executive_id: 20,
    assigned_by_id: 10,
  });
  const log = (id: number, website_id: number, status: string) => ({
    id,
    website_id,
    executive_id: 20,
    created_by_id: 20,
    updated_by_id: null,
    approved_by_id: status === 'approved' ? 10 : null,
    rejected_by_id: null,
    seo_task_id: null,
    log_date: day('2026-12-01'),
    status,
    total_count: 1,
    remarks: `log ${id}`,
  });
  // One item per log, every column set; the password is stored encrypted (bound to the item id)
  const item = (id: number) => ({
    id,
    work_log_id: id,
    activity_type_id: 1,
    count: 1,
    keyword: `keyword ${id}`,
    submission_url: `https://directory.test/listing/${id}`,
    domain_authority: 40,
    spam_score: 2,
    time_spent_minutes: 30,
    username: `third-party-user-${id}`,
    password: crypto.encrypt(SECRET, {
      table: 'seo_daily_work_log_item',
      field: 'password',
      recordId: id,
    }),
  });
  const logIds = [501, 502, 601, 602, 701];
  return {
    client: [
      client(1, 'Client A', 'contact@a.test'),
      client(2, 'Client B', 'contact@b.test'),
      client(3, 'Client C', 'contact@c.test', DELETED),
      client(4, 'Shared One', 'shared@x.test'),
      client(5, 'Shared Two', 'shared@x.test'),
    ],
    user: [
      {
        id: 10,
        name: 'Manager',
        username: 'manager',
        email: 'manager@corp.test',
      },
      { id: 20, name: 'Exec', username: 'exec', email: 'exec@corp.test' },
    ],
    sEOActivityType: [{ id: 1, name: 'Directory Submission' }],
    sEOWebsite: [website(11, 1), website(21, 2), website(31, 3)],
    sEOKeyword: [
      { id: 111, website_id: 11, keyword: 'a shoes' },
      { id: 211, website_id: 21, keyword: 'b shoes' },
      { id: 311, website_id: 31, keyword: 'c shoes' },
    ],
    sEODailyWorkLog: [
      log(501, 11, 'approved'),
      log(502, 11, 'submitted'),
      log(601, 21, 'approved'),
      log(602, 21, 'draft'),
      log(701, 31, 'approved'),
    ],
    sEODailyWorkLogItem: logIds.map(item),
    sEODailyWorkProof: [],
  };
};

const byId = (table: string, key: string) => (row: any) =>
  TABLES[table].find((r) => r.id === row[key]) ?? null;
const RELATIONS: Record<
  string,
  Record<string, { model: string; get: (row: any) => any; many?: boolean }>
> = {
  sEOWebsite: {
    client: { model: 'client', get: byId('client', 'client_id') },
    assigned_executive: {
      model: 'user',
      get: byId('user', 'assigned_executive_id'),
    },
    assigned_by: { model: 'user', get: byId('user', 'assigned_by_id') },
  },
  sEOKeyword: {
    website: { model: 'sEOWebsite', get: byId('sEOWebsite', 'website_id') },
  },
  sEODailyWorkLog: {
    website: { model: 'sEOWebsite', get: byId('sEOWebsite', 'website_id') },
    executive: { model: 'user', get: byId('user', 'executive_id') },
    created_by: { model: 'user', get: byId('user', 'created_by_id') },
    updated_by: { model: 'user', get: byId('user', 'updated_by_id') },
    approved_by: { model: 'user', get: byId('user', 'approved_by_id') },
    rejected_by: { model: 'user', get: byId('user', 'rejected_by_id') },
    items: {
      model: 'sEODailyWorkLogItem',
      many: true,
      get: (l: any) =>
        TABLES.sEODailyWorkLogItem.filter((i) => i.work_log_id === l.id),
    },
    proof_files: {
      model: 'sEODailyWorkProof',
      many: true,
      get: (l: any) =>
        TABLES.sEODailyWorkProof.filter((p) => p.work_log_id === l.id),
    },
  },
  sEODailyWorkLogItem: {
    activity_type: {
      model: 'sEOActivityType',
      get: byId('sEOActivityType', 'activity_type_id'),
    },
  },
};

const scalarMatches = (value: any, cond: any): boolean => {
  if (cond === null) return value == null;
  if (cond instanceof Date)
    return value instanceof Date && value.getTime() === cond.getTime();
  if (typeof cond === 'object') {
    return Object.entries(cond).every(([op, arg]: [string, any]) => {
      switch (op) {
        case 'in':
          return arg.includes(value);
        case 'gte':
          return value != null && value >= arg;
        case 'lte':
          return value != null && value <= arg;
        case 'contains':
          return String(value ?? '')
            .toLowerCase()
            .includes(String(arg).toLowerCase());
        default:
          throw new Error(`in-memory prisma: unsupported operator ${op}`);
      }
    });
  }
  return value === cond;
};

const matches = (model: string, row: any, where: any): boolean =>
  Object.entries(where ?? {}).every(([key, cond]: [string, any]) => {
    if (key === 'OR') return cond.some((c: any) => matches(model, row, c));
    if (key === 'AND')
      return [].concat(cond).every((c: any) => matches(model, row, c));
    if (key === 'NOT')
      return ![].concat(cond).some((c: any) => matches(model, row, c));
    const relation = RELATIONS[model]?.[key];
    if (relation?.many) {
      if (Object.keys(cond).some((op) => op !== 'some'))
        throw new Error(`unsupported list filter on ${key}`);
      return relation
        .get(row)
        .some((r: any) => matches(relation.model, r, cond.some));
    }
    if (relation) {
      const related = relation.get(row);
      return related != null && matches(relation.model, related, cond);
    }
    return scalarMatches(row[key], cond);
  });

/** Applies a Prisma `select` or `include` (nested) to one row, as Prisma returns it. */
const shape = (
  model: string,
  row: any,
  args: { select?: any; include?: any } = {},
): any => {
  if (!row) return row;
  const out: any = args.select ? {} : { ...row };
  const spec = args.select ?? args.include ?? {};
  for (const [key, value] of Object.entries<any>(spec)) {
    if (!value) continue;
    const relation = RELATIONS[model]?.[key];
    if (!relation) {
      if (args.include)
        throw new Error(
          `in-memory prisma: unmodelled relation ${model}.${key}`,
        );
      out[key] = row[key];
      continue;
    }
    const nested = value === true ? {} : value;
    const related = relation.get(row);
    out[key] = relation.many
      ? related.map((r: any) => shape(relation.model, r, nested))
      : shape(relation.model, related, nested);
  }
  return out;
};

const createPrisma = () => {
  const model = (name: string) => {
    const rows = (where: any) =>
      TABLES[name]
        .filter((r) => matches(name, r, where))
        .sort((a, b) => a.id - b.id);
    return {
      findMany: jest.fn(
        async ({ where, include, select, skip, take }: any = {}) => {
          const start = skip ?? 0;
          return rows(where)
            .slice(start, take === undefined ? undefined : start + take)
            .map((r) => shape(name, r, { include, select }));
        },
      ),
      findUnique: jest.fn(async ({ where, include, select }: any) =>
        shape(name, rows(where)[0] ?? null, { include, select }),
      ),
      findFirst: jest.fn(async ({ where, include, select }: any = {}) =>
        shape(name, rows(where)[0] ?? null, { include, select }),
      ),
      count: jest.fn(async ({ where }: any = {}) => rows(where).length),
    };
  };
  const audits: any[] = [];
  return {
    client: {
      findFirst: model('client').findFirst,
      findMany: jest.fn(async ({ where, take }: any = {}) =>
        TABLES.client
          .filter((r) => matches('client', r, where))
          .slice(0, take ?? undefined),
      ),
    },
    sEOWebsite: model('sEOWebsite'),
    sEOKeyword: model('sEOKeyword'),
    sEODailyWorkLog: model('sEODailyWorkLog'),
    sEODailyWorkLogItem: model('sEODailyWorkLogItem'),
    credentialAuditLog: {
      create: jest.fn(async ({ data }: any) => {
        audits.push(data);
        return data;
      }),
    },
    audits,
  };
};

describe('SEO client data hardening (HTTP, Phase 5.6)', () => {
  let app: INestApplication;
  let prisma: ReturnType<typeof createPrisma>;

  beforeEach(async () => {
    const config: any = { get: (k: string) => ENV[k] };
    TABLES = buildTables(new CredentialCryptoService(config));
    prisma = createPrisma();
    const moduleRef = await Test.createTestingModule({
      controllers: [
        WebsitesController,
        SeoKeywordsController,
        SeoDailyLogsController,
      ],
      providers: [
        SeoService,
        CredentialCryptoService,
        CredentialAuditService,
        { provide: ConfigService, useValue: config },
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
  const rows = (body: any) => (Array.isArray(body) ? body : body.results);
  const ids = (body: any) =>
    rows(body)
      .map((r: any) => r.id)
      .sort((a: number, b: number) => a - b);
  const KW = '/api/v1/seo-keywords';
  const LOGS = '/api/v1/seo-daily-logs';

  describe('LOW-C: keywords and daily logs resolve the CLIENT user like websites and tasks', () => {
    it('a direct users.client_id user sees only their own keywords and approved logs', async () => {
      expect(ids((await get('clientA', KW).expect(200)).body)).toEqual([111]);
      expect(
        ids((await get('clientA', `${KW}?all=true`).expect(200)).body),
      ).toEqual([111]);
      expect(ids((await get('clientA', LOGS).expect(200)).body)).toEqual([501]);
      expect(
        ids((await get('clientA', `${LOGS}?all=true`).expect(200)).body),
      ).toEqual([501]);
      await get('clientA', `${LOGS}/501`).expect(200);
    });

    it('a legacy email-only user resolved to exactly one client sees that client only', async () => {
      expect(ids((await get('legacyB', KW).expect(200)).body)).toEqual([211]);
      expect(ids((await get('legacyB', LOGS).expect(200)).body)).toEqual([601]);
      await get('legacyB', `${LOGS}/601`).expect(200);
      // Consistent with the website list the same user already saw
      expect(
        ids((await get('legacyB', '/api/v1/websites').expect(200)).body),
      ).toEqual([21]);
    });

    it.each([['ambiguous'], ['deletedLink'], ['deletedEmail'], ['unlinked']])(
      'an unresolved client (%s) gets empty lists, in the usual shapes, and 404 for details',
      async (user) => {
        expect((await get(user, KW).expect(200)).body).toEqual({
          count: 0,
          next: null,
          previous: null,
          results: [],
        });
        expect((await get(user, `${KW}?all=true`).expect(200)).body).toEqual(
          [],
        );
        expect((await get(user, LOGS).expect(200)).body).toEqual({
          count: 0,
          next: null,
          previous: null,
          results: [],
        });
        expect((await get(user, `${LOGS}?all=true`).expect(200)).body).toEqual(
          [],
        );
        for (const id of [501, 601, 701])
          await get(user, `${LOGS}/${id}`).expect(404);
      },
    );

    it('a soft-deleted client is reachable by neither its link nor its email', async () => {
      for (const user of ['deletedLink', 'deletedEmail']) {
        expect(
          ids((await get(user, `${KW}?all=true`).expect(200)).body),
        ).toEqual([]);
        expect(
          ids((await get(user, `${LOGS}?all=true`).expect(200)).body),
        ).toEqual([]);
        await get(user, `${LOGS}/701`).expect(404);
      }
    });

    it('query filters never widen the client scope', async () => {
      for (const [user, other] of [
        ['clientA', 21],
        ['legacyB', 11],
      ] as const) {
        expect(
          ids((await get(user, `${KW}?website=${other}`).expect(200)).body),
        ).toEqual([]);
        expect(
          ids(
            (await get(user, `${KW}?website_id=${other}&all=true`).expect(200))
              .body,
          ),
        ).toEqual([]);
        expect(
          ids(
            (await get(user, `${LOGS}?website=${other}&all=true`).expect(200))
              .body,
          ),
        ).toEqual([]);
      }
      // Status and executive filters cannot reach non-approved logs or other scopes
      const widened = `${LOGS}?all=true&status=submitted&executive=20&keyword=keyword`;
      expect(ids((await get('clientA', widened).expect(200)).body)).toEqual([
        501,
      ]);
      expect(
        ids(
          (await get('legacyB', `${LOGS}?all=true&status=draft`).expect(200))
            .body,
        ),
      ).toEqual([601]);
    });

    it("details of another client's log or of a non-approved own log are 404", async () => {
      await get('clientA', `${LOGS}/601`).expect(404); // client B's
      await get('clientA', `${LOGS}/701`).expect(404); // deleted client C's
      await get('clientA', `${LOGS}/502`).expect(404); // own, submitted
      await get('legacyB', `${LOGS}/501`).expect(404); // client A's
      await get('legacyB', `${LOGS}/602`).expect(404); // own, draft
      await get('clientA', `${LOGS}/999`).expect(404);
    });

    it('staff scopes are unchanged', async () => {
      expect(
        ids((await get('manager', `${KW}?all=true`).expect(200)).body),
      ).toEqual([111, 211, 311]);
      expect(
        ids((await get('manager', `${LOGS}?all=true`).expect(200)).body),
      ).toEqual([501, 502, 601, 602, 701]);
      expect(
        ids((await get('exec', `${LOGS}?all=true`).expect(200)).body),
      ).toEqual([501, 502, 601, 602, 701]);
      expect(
        ids((await get('otherExec', `${LOGS}?all=true`).expect(200)).body),
      ).toEqual([]);
    });
  });

  describe('LOW-A: nested website clients carry the label only', () => {
    const CLIENT_KEYS = ['company_name', 'id', 'name'];

    it.each([['manager'], ['exec'], ['seoViewer'], ['clientA']])(
      'website list and detail (%s)',
      async (user) => {
        const list = rows(
          (await get(user, '/api/v1/websites').expect(200)).body,
        );
        expect(list.length).toBeGreaterThan(0);
        for (const site of list) {
          expect(Object.keys(site.client).sort()).toEqual(CLIENT_KEYS);
          expect(site.client_id).toBe(site.client.id);
        }
        const detail = (
          await get(user, `/api/v1/websites/${list[0].id}`).expect(200)
        ).body;
        expect(Object.keys(detail.client).sort()).toEqual(CLIENT_KEYS);
        const json = JSON.stringify([list, detail]);
        for (const secret of ['contact@', '+91-0000', 'GST', 'Private Road'])
          expect(json).not.toContain(secret);
      },
    );

    it('keeps the label fields', async () => {
      const detail = (await get('manager', '/api/v1/websites/11').expect(200))
        .body;
      expect(detail.client).toEqual({
        id: 1,
        name: 'Client A',
        company_name: 'Client A Ltd',
      });
      expect(detail.assigned_executive).toEqual({
        id: 20,
        name: 'Exec',
        username: 'exec',
      });
    });
  });

  describe('LOW-B: daily-log item fields by viewer', () => {
    const CLIENT_ITEM_KEYS = [
      'activity_type',
      'activity_type_id',
      'activity_type_name',
      'count',
      'domain_authority',
      'id',
      'keyword',
      'spam_score',
      'submission_url',
      'work_log_id',
    ];

    it('CLIENT users get the portal fields only (list, all=true and detail)', async () => {
      const bodies = [
        rows((await get('clientA', LOGS).expect(200)).body)[0],
        rows((await get('clientA', `${LOGS}?all=true`).expect(200)).body)[0],
        (await get('clientA', `${LOGS}/501`).expect(200)).body,
        (await get('legacyB', `${LOGS}/601`).expect(200)).body,
      ];
      for (const log of bodies) {
        const [item] = log.items;
        expect(Object.keys(item).sort()).toEqual(CLIENT_ITEM_KEYS);
        expect(item).toMatchObject({
          activity_type: 1,
          activity_type_name: 'Directory Submission',
          submission_url: `https://directory.test/listing/${log.id}`,
          keyword: `keyword ${log.id}`,
          count: 1,
          domain_authority: 40,
          spam_score: 2,
        });
        expect(JSON.stringify(log)).not.toMatch(
          /third-party-user|gcm1|Third-Party-Pass/,
        );
      }
    });

    it('read-only SEO staff get no username and a blank password; other fields stay', async () => {
      const log = (await get('seoViewer', `${LOGS}/501`).expect(200)).body;
      const [item] = log.items;
      expect(item).not.toHaveProperty('username');
      expect(item).toMatchObject({
        password: '',
        time_spent_minutes: 30,
        submission_url: 'https://directory.test/listing/501',
      });
      const list = rows(
        (await get('seoViewer', `${LOGS}?all=true`).expect(200)).body,
      );
      expect(list).toHaveLength(5);
      for (const l of list) expect(l.items[0]).not.toHaveProperty('username');
      expect(JSON.stringify(list)).not.toMatch(
        /third-party-user|gcm1|Third-Party-Pass/,
      );
    });

    it('SEO managers and the log executive keep the username and the password mask', async () => {
      for (const user of ['manager', 'exec']) {
        const [item] = (await get(user, `${LOGS}/501`).expect(200)).body.items;
        expect(item).toMatchObject({
          username: 'third-party-user-501',
          password: '••••••••',
          time_spent_minutes: 30,
        });
        expect(JSON.stringify(item)).not.toMatch(/gcm1|Third-Party-Pass/);
      }
    });

    it('reveal stays limited to managers and the log executive, and every attempt is audited', async () => {
      const reveal = (user: string) =>
        request(app.getHttpServer())
          .post(`${LOGS}/501/items/501/reveal`)
          .set('x-test-user', user);
      for (const user of ['manager', 'exec']) {
        const res = await reveal(user).expect(200);
        expect(res.body).toEqual({ password: SECRET });
        expect(res.headers['cache-control']).toBe('no-store');
      }
      // Holding REVEAL_CREDENTIALS outside the log's scope: answered like a missing item
      for (const user of ['seoViewer', 'otherExec']) {
        const res = await reveal(user).expect(404);
        expect(JSON.stringify(res.body)).not.toContain(SECRET);
      }
      // Without REVEAL_CREDENTIALS: 403
      expect(
        JSON.stringify((await reveal('clientA').expect(403)).body),
      ).not.toContain(SECRET);
      expect(
        prisma.audits.map(
          (a) =>
            `${a.actor_username}:${a.credential_type}:${a.action}:${a.credential_id}`,
        ),
      ).toEqual([
        'manager:seo_work_log:REVEAL:501',
        'exec:seo_work_log:REVEAL:501',
        'seo-viewer:seo_work_log:REVEAL_DENIED:501',
        'other-exec:seo_work_log:REVEAL_DENIED:501',
        'portal-a:seo_work_log:REVEAL_DENIED:501',
      ]);
    });
  });
});
