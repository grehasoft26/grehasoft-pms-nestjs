import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { businessToday } from './seo-business-date';
import { SeoService } from './seo.service';

/**
 * Phase 5.5a: the SEO query optimisations keep every result exactly as before. SeoService runs
 * over an in-memory Prisma that evaluates `where` filters (relations, OR/AND/NOT, in, lt, not,
 * contains, some), `select`/`include`, ordering and paging, `aggregate` and `groupBy`, and logs
 * every query, so each test checks the values returned and how many queries produced them.
 *
 * Expected values are worked out from the fixtures with the pre-5.5a rules: activity totals are
 * the sum of total_count over every log (any status).
 *
 * Phase 5.5b (approved behaviour change): "today", the overdue boundary and the team/dashboard
 * periods are Asia/Kolkata business dates (see seo-business-date.ts), not the server's local
 * midnight. The clock is fixed at NOW, 09:30 IST on Tuesday 29 December 2026: the business week
 * is Monday 28 December to Monday 4 January (exclusive) and the month is December 2026. The team
 * figures are now per period (they were all-time totals under every heading), the team board makes
 * five queries (one more per period) and the privileged dashboard adds a month aggregate.
 *
 * Phase 5.5c (approved behaviour change): the placeholders became real metrics (see
 * seo-definition-metrics.spec.ts for their detailed tests). Here: the team approval rate (one more
 * grouped query), the privileged dashboard's trend, breakdowns, top performer, approval rate and
 * target completion (with their bounded queries), the executive's targets, and null task averages.
 */

// ------------------------------------------------------------------ in-memory Prisma
type Relation = { model: string; key?: string; many?: boolean; fk?: string };
const RELATIONS: Record<string, Record<string, Relation>> = {
  user: {
    role: { model: 'role', key: 'role_id' },
    user_roles: { model: 'userRole', many: true, fk: 'user_id' },
  },
  userRole: { role: { model: 'role', key: 'role_id' } },
  client: {
    seo_websites: { model: 'sEOWebsite', many: true, fk: 'client_id' },
  },
  sEOWebsite: {
    client: { model: 'client', key: 'client_id' },
    assigned_executive: { model: 'user', key: 'assigned_executive_id' },
  },
  sEODailyWorkLog: {
    website: { model: 'sEOWebsite', key: 'website_id' },
    executive: { model: 'user', key: 'executive_id' },
    created_by: { model: 'user', key: 'created_by_id' },
    updated_by: { model: 'user', key: 'updated_by_id' },
    approved_by: { model: 'user', key: 'approved_by_id' },
    rejected_by: { model: 'user', key: 'rejected_by_id' },
    seo_task: { model: 'sEOTask', key: 'seo_task_id' },
    items: { model: 'sEODailyWorkLogItem', many: true, fk: 'work_log_id' },
    proof_files: { model: 'proofFile', many: true, fk: 'work_log_id' },
  },
  sEODailyWorkLogItem: {
    activity_type: { model: 'sEOActivityType', key: 'activity_type_id' },
    work_log: { model: 'sEODailyWorkLog', key: 'work_log_id' },
  },
  sEOMonthlyTarget: {
    executive: { model: 'user', key: 'executive_id' },
    website: { model: 'sEOWebsite', key: 'website_id' },
    activity_type: { model: 'sEOActivityType', key: 'activity_type_id' },
  },
  sEOTask: {
    website: { model: 'sEOWebsite', key: 'website_id' },
    assigned_executive: { model: 'user', key: 'assigned_executive_id' },
    created_by: { model: 'user', key: 'created_by_id' },
    activity_type: { model: 'sEOActivityType', key: 'activity_type_id' },
    timeline: { model: 'sEOTaskTimeline', many: true, fk: 'task_id' },
  },
};

const createPrisma = (tables: Record<string, any[]>) => {
  const queries: string[] = [];
  const related = (model: string, key: string, row: any) => {
    const rel = RELATIONS[model]?.[key];
    if (!rel) return undefined;
    const rows = tables[rel.model] ?? [];
    return rel.many
      ? rows.filter((r) => r[rel.fk!] === row.id)
      : (rows.find((r) => r.id === row[rel.key!]) ?? null);
  };
  const scalar = (value: any, cond: any): boolean => {
    if (cond === null) return value == null;
    if (cond instanceof Date)
      return value instanceof Date && value.getTime() === cond.getTime();
    if (typeof cond === 'object') {
      return Object.entries(cond).every(([op, arg]: [string, any]) => {
        if (op === 'in') return arg.includes(value);
        if (op === 'not') return arg === null ? value != null : value !== arg;
        // Dates and numbers compare by value with < / <= / >=
        if (op === 'lt') return value != null && value < arg;
        if (op === 'gte') return value != null && value >= arg;
        if (op === 'lte') return value != null && value <= arg;
        if (op === 'contains')
          return String(value ?? '')
            .toLowerCase()
            .includes(String(arg).toLowerCase());
        throw new Error(`in-memory prisma: unsupported operator ${op}`);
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
      const rel = RELATIONS[model]?.[key];
      if (rel?.many) {
        const rows = related(model, key, row);
        return rows.some((r: any) => matches(rel.model, r, cond.some));
      }
      if (rel) {
        const target = related(model, key, row);
        return target != null && matches(rel.model, target, cond);
      }
      return scalar(row[key], cond);
    });
  const sortBy = (rows: any[], orderBy: any) => {
    const keys = []
      .concat(orderBy ?? [])
      .flatMap((o: any) => Object.entries(o));
    return [...rows].sort((a, b) => {
      for (const [field, dir] of keys as [string, string][]) {
        const x = a[field] instanceof Date ? a[field].getTime() : a[field];
        const y = b[field] instanceof Date ? b[field].getTime() : b[field];
        if (x !== y) return (x < y ? -1 : 1) * (dir === 'desc' ? -1 : 1);
      }
      return 0;
    });
  };
  const shape = (model: string, row: any, args: any): any => {
    if (args?.select) {
      return Object.fromEntries(
        Object.entries(args.select).map(([k, spec]: [string, any]) =>
          RELATIONS[model]?.[k]
            ? [k, nested(model, k, row, spec)]
            : [k, row[k]],
        ),
      );
    }
    const out: any = { ...row };
    for (const [k, spec] of Object.entries<any>(args?.include ?? {})) {
      if (!RELATIONS[model]?.[k])
        throw new Error(`in-memory prisma: unmodelled relation ${model}.${k}`);
      out[k] = nested(model, k, row, spec);
    }
    return out;
  };
  const nested = (model: string, key: string, row: any, spec: any) => {
    const rel = RELATIONS[model][key];
    const value = related(model, key, row);
    const args = spec === true ? {} : spec;
    if (rel.many)
      return sortBy(value, args.orderBy).map((r: any) =>
        shape(rel.model, r, args),
      );
    return value == null ? null : shape(rel.model, value, args);
  };
  const model = (name: string) => {
    const log = (method: string) => queries.push(`${name}.${method}`);
    const rows = (where: any) =>
      (tables[name] ?? []).filter((r) => matches(name, r, where));
    return {
      findMany: jest.fn(async (args: any = {}) => {
        log('findMany');
        const start = args.skip ?? 0;
        return sortBy(rows(args.where), args.orderBy)
          .slice(start, args.take === undefined ? undefined : start + args.take)
          .map((r) => shape(name, r, args));
      }),
      findUnique: jest.fn(async (args: any) => {
        log('findUnique');
        const row = rows(args.where)[0];
        return row ? shape(name, row, args) : null;
      }),
      count: jest.fn(async (args: any = {}) => {
        log('count');
        return rows(args.where).length;
      }),
      aggregate: jest.fn(async (args: any) => {
        log('aggregate');
        const hits = rows(args.where);
        const _sum = Object.fromEntries(
          Object.keys(args._sum).map((f) => [
            f,
            hits.length ? hits.reduce((s, r) => s + r[f], 0) : null,
          ]),
        );
        return { _sum };
      }),
      groupBy: jest.fn(async (args: any) => {
        log('groupBy');
        // One or more `by` fields; dates group by value
        const keyOf = (r: any) =>
          JSON.stringify(
            args.by.map((f: string) =>
              r[f] instanceof Date ? r[f].getTime() : r[f],
            ),
          );
        const groups = new Map<string, any[]>();
        for (const r of rows(args.where))
          groups.set(keyOf(r), [...(groups.get(keyOf(r)) ?? []), r]);
        return [...groups.values()].map((members) => ({
          ...Object.fromEntries(args.by.map((f: string) => [f, members[0][f]])),
          ...(args._count ? { _count: { _all: members.length } } : {}),
          ...(args._sum
            ? {
                _sum: Object.fromEntries(
                  Object.keys(args._sum).map((f) => [
                    f,
                    members.reduce((s, r) => s + r[f], 0),
                  ]),
                ),
              }
            : {}),
        }));
      }),
      create: jest.fn(async (args: any) => {
        log('create');
        const row = {
          id: Math.max(0, ...(tables[name] ?? []).map((r) => r.id)) + 1,
          ...args.data,
        };
        (tables[name] ??= []).push(row);
        return shape(name, row, args);
      }),
      update: jest.fn(async (args: any) => {
        log('update');
        const row = rows(args.where)[0];
        Object.assign(row, args.data);
        return shape(name, row, args);
      }),
    };
  };
  const prisma: any = { queries, tables };
  for (const name of [
    'user',
    'client',
    'sEOWebsite',
    'sEODailyWorkLog',
    'sEOTask',
    'sEOReminder',
    'sEOTaskTimeline',
    'sEODailyWorkLogItem',
    'sEOMonthlyTarget',
    'sEOActivityType',
  ])
    prisma[name] = model(name);
  return prisma;
};

// ------------------------------------------------------------------ fixtures
/** 09:30 IST, Tuesday 29 December 2026. */
const NOW = new Date('2026-12-29T04:00:00.000Z');
/** Only Date is faked: promises, ticks and timers run normally. */
const setNow = (now: Date | string) =>
  jest
    .useFakeTimers({
      now: new Date(now),
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'requestIdleCallback',
        'cancelIdleCallback',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout',
      ],
    })
    .setSystemTime(new Date(now));
/** The business date at NOW, as a stored DATE value: 2026-12-29T00:00:00.000Z. */
const TODAY = businessToday(NOW);
const day = (iso: string) => new Date(iso); // a stored DATE value
const daysFrom = (base: Date, days: number) =>
  new Date(base.getTime() + days * 86400000);

const ROLES = [
  { id: 1, name: 'SEO_EXECUTIVE', deleted_at: null },
  { id: 2, name: 'SEO_MANAGER', deleted_at: null },
  { id: 3, name: 'TEAM_MEMBER', deleted_at: null },
  { id: 4, name: 'SEO_EXECUTIVE_OLD', deleted_at: null },
  { id: 5, name: 'SEO_EXECUTIVE', deleted_at: new Date('2026-01-01') }, // soft-deleted copy
];
const role = (name: string, permissions: string[] = []) => ({
  name,
  permissions,
  deleted_at: null,
});
const MANAGER = {
  id: 10,
  username: 'manager',
  name: 'Mona',
  role: role('SEO_MANAGER'),
};
const SUPER = { id: 1, username: 'owner', role: role('SUPER_ADMIN') };
const SUPERUSER = {
  id: 2,
  username: 'root',
  is_superuser: true,
  role: role('TEAM_MEMBER'),
};
const ADMIN = { id: 3, username: 'admin', role: role('ADMIN', ['MANAGE_SEO']) };
const EXEC = { id: 20, username: 'exec20', role: role('SEO_EXECUTIVE') };

const service = (tables: Record<string, any[]>) => {
  const prisma = createPrisma(tables);
  return { prisma, seo: new (SeoService as any)(prisma, {}, {}) as SeoService };
};

/**
 * Users 20 (primary SEO_EXECUTIVE), 21 (primary SEO_EXECUTIVE, no logs), 22 (TEAM_MEMBER with an
 * active secondary SEO_EXECUTIVE role), 23 (TEAM_MEMBER whose secondary SEO_EXECUTIVE role is
 * soft-deleted: not an executive), 10 (SEO manager: not an executive).
 */
const teamTables = () => {
  const today = TODAY;
  return {
    role: ROLES,
    user: [
      { id: 10, name: 'Mona', username: 'manager', role_id: 2 },
      { id: 20, name: 'Asha', username: 'exec20', role_id: 1 },
      { id: 21, name: null, username: 'exec21', role_id: 1 },
      { id: 22, name: 'Ravi', username: 'exec22', role_id: 3 },
      { id: 23, name: 'Old', username: 'exec23', role_id: 3 },
    ],
    userRole: [
      { id: 1, user_id: 20, role_id: 1 },
      { id: 2, user_id: 21, role_id: 1 },
      { id: 3, user_id: 22, role_id: 3 },
      { id: 4, user_id: 22, role_id: 1 },
      { id: 5, user_id: 23, role_id: 3 },
      { id: 6, user_id: 23, role_id: 5 },
      { id: 7, user_id: 10, role_id: 2 },
    ],
    client: [
      { id: 1, name: 'A' },
      { id: 2, name: 'B' },
      { id: 3, name: 'C (no website)' },
    ],
    sEOWebsite: [
      {
        id: 11,
        website_name: 'a-one.test',
        client_id: 1,
        status: 'active',
        assigned_executive_id: 20,
      },
      {
        id: 12,
        website_name: 'a-two.test',
        client_id: 1,
        status: 'active',
        assigned_executive_id: 20,
      },
      {
        id: 13,
        website_name: 'b-paused.test',
        client_id: 2,
        status: 'paused',
        assigned_executive_id: 20,
      },
      {
        id: 14,
        website_name: 'b-ravi.test',
        client_id: 2,
        status: 'active',
        assigned_executive_id: 22,
      },
      {
        id: 15,
        website_name: 'b-old.test',
        client_id: 2,
        status: 'active',
        assigned_executive_id: 23,
      },
      {
        id: 16,
        website_name: 'a-unassigned.test',
        client_id: 1,
        status: 'active',
        assigned_executive_id: null,
      },
    ],
    sEODailyWorkLog: [
      // today, every status (all count)
      {
        id: 501,
        executive_id: 20,
        website_id: 11,
        log_date: today,
        status: 'draft',
        total_count: 3,
      },
      {
        id: 502,
        executive_id: 20,
        website_id: 12,
        log_date: today,
        status: 'rejected',
        total_count: 4,
      },
      {
        id: 503,
        executive_id: 22,
        website_id: 14,
        log_date: today,
        status: 'submitted',
        total_count: 2,
      },
      {
        id: 504,
        executive_id: 10,
        website_id: 16,
        log_date: today,
        status: 'approved',
        total_count: 5,
      },
      // other days
      {
        id: 505,
        executive_id: 20,
        website_id: 11,
        log_date: daysFrom(today, -1),
        status: 'approved',
        total_count: 7,
      },
      {
        id: 506,
        executive_id: 22,
        website_id: 14,
        log_date: daysFrom(today, -40),
        status: 'submitted',
        total_count: 12,
      },
      {
        id: 507,
        executive_id: 23,
        website_id: 15,
        log_date: daysFrom(today, -2),
        status: 'approved',
        total_count: 100,
      },
      // Phase 5.5b period fixtures
      {
        id: 509,
        executive_id: 20,
        website_id: 11,
        log_date: day('2026-12-27'), // Sunday: last week, this month
        status: 'approved',
        total_count: 6,
      },
      {
        id: 510,
        executive_id: 20,
        website_id: 12,
        log_date: day('2026-11-30'), // the last day of the previous month
        status: 'draft',
        total_count: 9,
      },
      {
        id: 511,
        executive_id: 22,
        website_id: 14,
        log_date: day('2026-12-01'), // the first day of this month
        status: 'rejected',
        total_count: 8,
      },
    ],
    sEOTask: [
      { id: 1, assigned_executive_id: 20, status: 'pending' },
      { id: 2, assigned_executive_id: 20, status: 'in_progress' },
      { id: 3, assigned_executive_id: 20, status: 'pending' },
      { id: 4, assigned_executive_id: 21, status: 'pending' },
    ],
    sEOReminder: [
      { id: 1, assigned_executive_id: 20, status: 'pending' },
      { id: 2, assigned_executive_id: 20, status: 'done' },
      { id: 3, assigned_executive_id: 22, status: 'pending' },
    ],
  };
};

describe('SEO query optimisations keep results identical (Phase 5.5a)', () => {
  beforeEach(() => setNow(NOW));
  afterEach(() => jest.useRealTimers());

  // ---------------------------------------------------------------- team performance
  describe('getTeamPerformance', () => {
    it('today, week and month figures per executive; zero rows for executives without logs; role rules unchanged', async () => {
      const { seo } = service(teamTables());
      const board: any[] = await seo.getTeamPerformance(MANAGER);
      expect(board).toEqual([
        {
          id: 20,
          name: 'Asha',
          activities_today: 7, // 501 draft + 502 rejected (every status counts)
          activities_this_week: 14, // + 505 on Monday 28 Dec
          activities_this_month: 20, // + 509 on Sunday 27 Dec; 510 (30 Nov) is last month
          approval_rate: 66.7, // December: 505, 509 approved; 502 rejected (501 draft is neither)

          assigned_websites: 2, // the paused website is not counted
          breakdown: {},
        },
        {
          id: 22,
          name: 'Ravi', // secondary SEO_EXECUTIVE role
          activities_today: 2,
          activities_this_week: 2,
          activities_this_month: 10, // + 511 on 1 Dec; 506 (40 days ago) is excluded
          approval_rate: 0, // 511 rejected (503 submitted is neither)

          assigned_websites: 1,
          breakdown: {},
        },
        {
          id: 21,
          name: 'exec21', // no name: username
          activities_today: 0,
          activities_this_week: 0,
          activities_this_month: 0,
          approval_rate: null, // nothing reviewed: no rate (was 100)
          assigned_websites: 0,
          breakdown: {},
        },
      ]);
      // 23 (deleted secondary role) and the manager are not executives
      expect(board.map((r) => r.id)).not.toContain(23);
      expect(board.map((r) => r.id)).not.toContain(10);
    });

    it('periods follow Asia/Kolkata midnight and the calendar month, not the server clock', async () => {
      const tables: any = teamTables();
      const { seo } = service(tables);
      const row20 = async () =>
        (await seo.getTeamPerformance(MANAGER)).find((r: any) => r.id === 20);
      // 23:59:59.999 IST on Monday 28 Dec: the logs dated 29 Dec are tomorrow's
      setNow('2026-12-28T18:29:59.999Z');
      expect(await row20()).toMatchObject({
        activities_today: 7, // 505 (28 Dec), not the 29 Dec logs
        activities_this_week: 14, // the 29 Dec logs fall in this week and month
        activities_this_month: 20,
      });
      // 00:00 IST on Tuesday 29 Dec
      setNow('2026-12-28T18:30:00.000Z');
      expect(await row20()).toMatchObject({
        activities_today: 7, // 501 + 502
        activities_this_week: 14,
        activities_this_month: 20,
      });
      // 23:59:59.999 IST on Sunday 27 Dec: the previous week (21–27 Dec)
      setNow('2026-12-27T18:29:59.999Z');
      expect(await row20()).toMatchObject({
        activities_today: 6, // 509
        activities_this_week: 6,
      });
      // 23:59:59.999 IST on 30 Nov, then 00:00 IST on 1 Dec
      setNow('2026-11-30T18:29:59.999Z');
      expect(await row20()).toMatchObject({
        activities_today: 9,
        activities_this_month: 9, // November: 510 only
      });
      setNow('2026-11-30T18:30:00.000Z');
      expect(await row20()).toMatchObject({
        activities_today: 0,
        activities_this_week: 9, // the week of Monday 30 Nov includes 510
        activities_this_month: 20, // December (its later-dated logs); 510 is last month
      });
    });

    it('sorts by the monthly figure, ties keeping the executive list order (stable sort, as before)', async () => {
      const tables: any = teamTables();
      const { seo } = service(tables);
      const order = async () =>
        (await seo.getTeamPerformance(MANAGER)).map((r: any) => r.id);
      expect(await order()).toEqual([20, 22, 21]); // 20, 10, 0
      // A tie at 20: 20 is listed first and stays first
      tables.sEODailyWorkLog.push({
        id: 512,
        executive_id: 22,
        website_id: 14,
        log_date: day('2026-12-15'),
        status: 'approved',
        total_count: 10,
      });
      expect(await order()).toEqual([20, 22, 21]);
      // Make 22 the top performer
      tables.sEODailyWorkLog.push({
        id: 508,
        executive_id: 22,
        website_id: 14,
        log_date: TODAY,
        status: 'draft',
        total_count: 1,
      });
      expect(await order()).toEqual([22, 20, 21]);
      // A previous-month log does not change the order
      tables.sEODailyWorkLog.push({
        id: 513,
        executive_id: 20,
        website_id: 11,
        log_date: day('2026-11-15'),
        status: 'approved',
        total_count: 500,
      });
      expect(await order()).toEqual([22, 20, 21]);
    });

    it('stays limited to SEO managers, super admins and is_superuser', async () => {
      const { seo } = service(teamTables());
      for (const user of [SUPER, SUPERUSER])
        await expect(seo.getTeamPerformance(user)).resolves.toHaveLength(3);
      for (const user of [EXEC, ADMIN, { id: 40, role: role('CLIENT') }])
        await expect(seo.getTeamPerformance(user)).rejects.toBeInstanceOf(
          ForbiddenException,
        );
    });

    it('uses a fixed number of queries for 1, 5 and 50 executives (previously 1 + 2N)', async () => {
      for (const n of [1, 5, 50]) {
        const tables: any = {
          role: ROLES,
          user: Array.from({ length: n }, (_, i) => ({
            id: 100 + i,
            name: `E${i}`,
            role_id: 1,
          })),
          userRole: Array.from({ length: n }, (_, i) => ({
            id: i + 1,
            user_id: 100 + i,
            role_id: 1,
          })),
          sEOWebsite: Array.from({ length: n }, (_, i) => ({
            id: 1000 + i,
            status: 'active',
            assigned_executive_id: 100 + i,
          })),
          sEODailyWorkLog: Array.from({ length: n * 3 }, (_, i) => ({
            id: 5000 + i,
            executive_id: 100 + (i % n),
            log_date: daysFrom(TODAY, -(i % 40)), // 21 Nov to 29 Dec
            status: ['draft', 'submitted', 'approved', 'rejected'][i % 4],
            total_count: (i % 5) + 1,
          })),
        };
        const { seo, prisma } = service(tables);
        const board: any[] = await seo.getTeamPerformance(MANAGER);
        expect(board).toHaveLength(n);
        const sum = (id: number, from: string, to: string) =>
          tables.sEODailyWorkLog
            .filter(
              (l: any) =>
                l.executive_id === id &&
                l.log_date >= day(from) &&
                l.log_date < day(to),
            )
            .reduce((s: number, l: any) => s + l.total_count, 0);
        for (const row of board) {
          expect(row).toMatchObject({
            activities_today: sum(row.id, '2026-12-29', '2026-12-30'),
            activities_this_week: sum(row.id, '2026-12-28', '2027-01-04'),
            activities_this_month: sum(row.id, '2026-12-01', '2027-01-01'),
            assigned_websites: 1,
          });
        }
        // users, websites, one grouped log query per period and one for the approval rate
        // (previously 1 + 2N)
        expect({ n, queries: prisma.queries }).toEqual({
          n,
          queries: [
            'user.findMany',
            'sEOWebsite.groupBy',
            'sEODailyWorkLog.groupBy',
            'sEODailyWorkLog.groupBy',
            'sEODailyWorkLog.groupBy',
            'sEODailyWorkLog.groupBy',
          ],
        });
      }
    });

    it('no executive at all: an empty list from the single user query', async () => {
      const { seo, prisma } = service({
        ...teamTables(),
        userRole: [],
        user: [],
      });
      expect(await seo.getTeamPerformance(MANAGER)).toEqual([]);
      expect(prisma.queries).toEqual(['user.findMany']);
    });
  });

  // ---------------------------------------------------------------- dashboards
  describe('getDashboard', () => {
    it('privileged: the same figures (today counts draft and rejected logs too) and the same fields', async () => {
      const { seo, prisma } = service(teamTables());
      const dash: any = await seo.getDashboard(MANAGER);
      expect(dash).toEqual({
        kpis: {
          total_clients: 2, // clients with an SEO website
          total_websites: 6,
          active_projects: 5,
          activities_today: 14, // 3 + 4 + 2 + 5, every status
          // December: 14 today + 505 (7) + 507 (100) + 509 (6) + 511 (8); not 506, 510 (November)
          activities_this_month: 135,
          pending_reviews: 2, // submitted logs
          // Phase 5.5c (these fixtures have no target and no item)
          target_completion_pct: null,
          // December approved: 20 has 505 + 509; the manager's 504 and 23's 507 are not eligible
          top_performing_executive: 'Asha',
          approval_rate: 66.7, // approved 504, 505, 507, 509; rejected 502, 511
        },
        // Approved total_count per month, July to December (504 + 505 + 507 + 509)
        monthly_trend: [
          { month: 'Jul', activities: 0 },
          { month: 'Aug', activities: 0 },
          { month: 'Sep', activities: 0 },
          { month: 'Oct', activities: 0 },
          { month: 'Nov', activities: 0 },
          { month: 'Dec', activities: 118 },
        ],
        activities_by_type: [],
        activities_by_website: [
          { website: 'b-old.test', count: 100 },
          { website: 'a-one.test', count: 13 },
          { website: 'a-unassigned.test', count: 5 },
        ],
        activities_by_executive: [{ executive: 'Asha', count: 13 }],
      });
      expect(prisma.queries.sort()).toEqual(
        [
          'client.count',
          'sEODailyWorkLog.aggregate', // today
          'sEODailyWorkLog.aggregate', // this month (Phase 5.5b)
          'sEODailyWorkLog.count',
          'sEOWebsite.count',
          'sEOWebsite.count',
          // Phase 5.5c: six trend months, the month's reviewed counts, approved logs and items,
          // targets, executives and activity type labels
          ...Array(6).fill('sEODailyWorkLog.aggregate'),
          'sEODailyWorkLog.groupBy',
          'sEODailyWorkLog.findMany',
          'sEODailyWorkLogItem.groupBy',
          'sEOMonthlyTarget.findMany',
          'user.findMany',
          'sEOActivityType.findMany',
        ].sort(),
      );
      for (const user of [SUPER, SUPERUSER])
        expect(
          ((await seo.getDashboard(user)) as any).kpis.activities_today,
        ).toBe(14);
    });

    it('privileged: no log today gives 0, not null; the month still counts earlier days', async () => {
      const tables: any = teamTables();
      tables.sEODailyWorkLog = tables.sEODailyWorkLog.filter(
        (l: any) => l.id > 504,
      );
      const dash: any = await service(tables).seo.getDashboard(MANAGER);
      expect(dash.kpis.activities_today).toBe(0);
      expect(dash.kpis.activities_this_month).toBe(121); // 7 + 100 + 6 + 8
      // Phase 5.5c: approved December logs 505 + 507 + 509; the other months are 0
      expect(dash.monthly_trend.map((p: any) => p.activities)).toEqual([
        0, 0, 0, 0, 0, 113,
      ]);
      tables.sEODailyWorkLog = [];
      const empty: any = await service(tables).seo.getDashboard(MANAGER);
      expect(empty.kpis.activities_this_month).toBe(0);
    });

    it('today and the month follow Asia/Kolkata midnight and the calendar month', async () => {
      const { seo } = service(teamTables());
      const kpis = async (user: any = MANAGER) =>
        ((await seo.getDashboard(user)) as any).kpis;
      // 23:59:59.999 IST on Monday 28 Dec, then 00:00 IST on Tuesday 29 Dec
      setNow('2026-12-28T18:29:59.999Z');
      expect(await kpis()).toMatchObject({
        activities_today: 7, // 505
        activities_this_month: 135,
      });
      expect((await kpis(EXEC)).today_count).toBe(7); // 505
      setNow('2026-12-28T18:30:00.000Z');
      expect(await kpis()).toMatchObject({
        activities_today: 14,
        activities_this_month: 135,
      });
      expect((await kpis(EXEC)).today_count).toBe(7); // 501 + 502
      // 30 Nov 23:59:59.999 IST, then 1 Dec 00:00 IST
      setNow('2026-11-30T18:29:59.999Z');
      expect(await kpis()).toMatchObject({
        activities_today: 9, // 510
        activities_this_month: 21, // November: 506 + 510
      });
      setNow('2026-11-30T18:30:00.000Z');
      expect(await kpis()).toMatchObject({
        activities_today: 8, // 511
        activities_this_month: 135,
      });
      // The next year: January 2027 has no log yet
      setNow('2026-12-31T18:30:00.000Z');
      expect(await kpis()).toMatchObject({
        activities_today: 0,
        activities_this_month: 0,
      });
    });

    it("executive: only the caller's own figures, the same fields", async () => {
      const { seo, prisma } = service(teamTables());
      const dash: any = await seo.getDashboard(EXEC);
      expect(dash).toEqual({
        kpis: {
          today_count: 7, // 501 + 502 (draft, rejected); not 22's or the manager's logs
          progress_pct: 100,
          assigned_websites: 2,
          pending_tasks: 2,
          pending_reminders: 1,
        },
        targets: [],
      });
      expect(prisma.queries.sort()).toEqual(
        [
          'sEODailyWorkLog.aggregate',
          'sEOReminder.count',
          'sEOTask.count',
          'sEOWebsite.count',
          // Phase 5.5c: their own month targets, approved logs and item counts
          'sEOMonthlyTarget.findMany',
          'sEODailyWorkLog.findMany',
          'sEODailyWorkLogItem.groupBy',
        ].sort(),
      );
    });

    it('executive with no log today (and other non-privileged callers) get 0, not null', async () => {
      const { seo } = service(teamTables());
      const exec21: any = await seo.getDashboard({
        id: 21,
        role: role('SEO_EXECUTIVE'),
      });
      expect(exec21.kpis).toEqual({
        today_count: 0,
        progress_pct: 100,
        assigned_websites: 0,
        pending_tasks: 1,
        pending_reminders: 0,
      });
      // ADMIN (not privileged in the SEO module) keeps the own-figures view as before
      expect(((await seo.getDashboard(ADMIN)) as any).kpis.today_count).toBe(0);
    });
  });

  // ---------------------------------------------------------------- tasks
  describe('getTasks', () => {
    const today = TODAY;
    const users = [
      { id: 20, name: 'Asha', username: 'exec20', email: 'secret@x.test' },
      { id: 21, name: null, username: 'exec21' },
      { id: 10, name: 'Mona', username: 'manager' },
    ];
    const task = (
      id: number,
      exec: number,
      status: string,
      due: number,
      extra: any = {},
    ) => ({
      id,
      title: `Task ${id}`,
      description: '',
      website_id: 11,
      assigned_executive_id: exec,
      created_by_id: 10,
      status,
      priority: 'medium',
      activity_type_id: null,
      due_date: daysFrom(today, due),
      created_at: new Date(2026, 0, id),
      ...extra,
    });
    const taskTables = () => ({
      user: users,
      sEOWebsite: [
        { id: 11, website_name: 'shop.test', client_id: 1 },
        { id: 12, website_name: 'blog.test', client_id: 1 },
      ],
      sEOActivityType: [],
      sEOTask: [
        task(1, 20, 'pending', -3), // overdue
        task(2, 20, 'in_progress', 5),
        task(3, 20, 'completed', -10), // past due but completed: not overdue
        task(4, 21, 'ready_for_review', -1, { website_id: 12 }), // overdue
        task(5, 21, 'pending', 2, { title: 'Blog outreach' }),
        task(6, 21, 'on_hold', -2), // overdue, in the total only
        task(7, 20, 'pending', 0), // due today: not overdue
      ],
      sEOTaskTimeline: [
        {
          id: 1,
          task_id: 1,
          action: 'Task Assigned',
          event_time: new Date('2026-01-02T10:00:00Z'),
        },
        {
          id: 2,
          task_id: 1,
          action: 'Marked Ready for Review',
          event_time: new Date('2026-01-01T10:00:00Z'),
        },
      ],
    });
    const run = async (user: any, query: any = {}) => {
      const { seo, prisma } = service(taskTables());
      const res: any = await seo.getTasks(user, query);
      return { res, prisma };
    };
    const ids = (res: any) => res.results.map((t: any) => t.id);

    it('manager, no filter: the same status counts, overdue and total', async () => {
      const { res, prisma } = await run(MANAGER);
      expect(res.stats).toEqual({
        total: 7, // on_hold included in the total, as before
        pending: 3,
        in_progress: 1,
        ready_for_review: 1,
        completed: 1,
        overdue: 3,
        avg_completion_time: null, // Phase 5.5c: no measured average
        avg_review_time: null,
      });
      expect(res.count).toBe(7);
      // list, count, one grouped status count, the overdue count (previously list, count + 6 counts)
      expect(prisma.queries.sort()).toEqual(
        [
          'sEOTask.count',
          'sEOTask.count',
          'sEOTask.findMany',
          'sEOTask.groupBy',
        ].sort(),
      );
    });

    it("an executive's stats stay within their own tasks", async () => {
      const { res } = await run(EXEC, { executive: '21' });
      expect(ids(res).sort()).toEqual([1, 2, 3, 7]);
      expect(res.stats).toMatchObject({
        total: 4,
        pending: 2,
        in_progress: 1,
        ready_for_review: 0,
        completed: 1,
        overdue: 1,
      });
    });

    it('a status filter narrows the list; the stats keep the access scope (all statuses, other filters dropped as before)', async () => {
      const { res } = await run(MANAGER, { status: 'pending', website: '11' });
      expect(ids(res).sort()).toEqual([1, 5, 7]);
      expect(res.count).toBe(3);
      expect(res.stats).toMatchObject({
        total: 7,
        pending: 3,
        in_progress: 1,
        ready_for_review: 1,
        completed: 1,
        overdue: 3,
      });
      const own = await run(EXEC, { status: 'completed' });
      expect(ids(own.res)).toEqual([3]);
      expect(own.res.stats).toMatchObject({
        total: 4,
        pending: 2,
        completed: 1,
        overdue: 1,
      });
    });

    it('status=overdue: the list and the stats both use the overdue set', async () => {
      const { res } = await run(MANAGER, { status: 'overdue' });
      expect(ids(res).sort()).toEqual([1, 4, 6]);
      expect(res.stats).toEqual({
        total: 3,
        pending: 1,
        in_progress: 0,
        ready_for_review: 1,
        completed: 0,
        overdue: 3,
        avg_completion_time: null, // Phase 5.5c: no measured average
        avg_review_time: null,
      });
    });

    it('search and website filters narrow the list and the stats together (no status filter)', async () => {
      const { res } = await run(MANAGER, { search: 'blog' });
      expect(ids(res).sort()).toEqual([4, 5]); // website name "blog.test" or title "Blog outreach"
      expect(res.stats).toMatchObject({
        total: 2,
        pending: 1,
        ready_for_review: 1,
        overdue: 1,
      });
    });

    it('paging, ordering, labels, user selects and the timeline are unchanged', async () => {
      const { res } = await run(MANAGER, {
        page: '2',
        page_size: '3',
        ordering: 'oldest',
      });
      expect(ids(res)).toEqual([4, 5, 6]);
      expect(res.count).toBe(7);
      expect(res.next).toBe('/api/v1/seo-tasks/?page=3');
      expect(res.previous).toBe('/api/v1/seo-tasks/?page=1');
      const first = (await run(MANAGER, { ordering: 'oldest', page_size: '1' }))
        .res.results[0];
      expect(first.timeline.map((e: any) => e.id)).toEqual([2, 1]); // event_time ascending
      expect(first.assigned_executive).toEqual({
        id: 20,
        name: 'Asha',
        username: 'exec20',
      });
      expect(first).toMatchObject({
        assigned_executive_name: 'Asha',
        website_name: 'shop.test',
        activity_type_name: null,
      });
      expect(Object.keys(res).sort()).toEqual([
        'count',
        'next',
        'previous',
        'results',
        'stats',
      ]);
    });

    it('overdue starts at Asia/Kolkata midnight: a task due today is overdue only from the next business day', async () => {
      // 23:59:59.999 IST on 29 Dec: task 7 (due 29 Dec) is not overdue yet
      setNow('2026-12-29T18:29:59.999Z');
      expect((await run(MANAGER)).res.stats.overdue).toBe(3);
      // 00:00 IST on 30 Dec
      setNow('2026-12-29T18:30:00.000Z');
      const { res } = await run(MANAGER, { status: 'overdue' });
      expect(ids(res).sort()).toEqual([1, 4, 6, 7]);
      expect(res.stats.overdue).toBe(4);
    });

    it('staff without an SEO task permission still get no task and zero stats', async () => {
      const { res } = await run(
        { id: 30, role: role('TEAM_MEMBER') },
        { status: 'pending' },
      );
      expect(res.results).toEqual([]);
      expect(res.stats).toMatchObject({ total: 0, pending: 0, overdue: 0 });
    });
  });

  // ---------------------------------------------------------------- approveDailyLog
  describe('approveDailyLog', () => {
    const logDate = new Date('2026-12-03T00:00:00Z');
    const approveTables = (others: string[]) => ({
      user: [
        {
          id: 20,
          name: 'Asha',
          username: 'exec20',
          password: 'hash',
          email: 'secret@x.test',
        },
      ],
      sEOTask: [
        { id: 101, status: 'ready_for_review', review_status: 'pending' },
      ],
      sEOTaskTimeline: [],
      sEODailyWorkLog: [
        {
          id: 701,
          executive_id: 20,
          seo_task_id: 101,
          log_date: logDate,
          status: 'submitted',
        },
        ...others.map((status, i) => ({
          id: 710 + i,
          executive_id: 20,
          seo_task_id: 101,
          log_date: logDate,
          status,
        })),
        {
          id: 799,
          executive_id: 20,
          seo_task_id: 202,
          log_date: logDate,
          status: 'submitted',
        }, // another task
      ],
    });

    it('approves, logs the timeline and completes the task when no other log of it is submitted or rejected', async () => {
      const { seo, prisma } = service(approveTables(['approved', 'draft']));
      expect(await seo.approveDailyLog(MANAGER, 701)).toEqual({
        status: 'approved',
      });
      const log = prisma.tables.sEODailyWorkLog.find((l: any) => l.id === 701);
      expect(log).toMatchObject({ status: 'approved', approved_by_id: 10 });
      expect(log.approved_date).toBeInstanceOf(Date);
      expect(prisma.tables.sEOTask[0]).toMatchObject({
        status: 'completed',
        review_status: 'approved',
      });
      expect(
        prisma.tables.sEOTaskTimeline.map((t: any) => [
          t.action,
          t.user_id,
          t.user_name,
          t.remarks,
        ]),
      ).toEqual([
        [
          'Manager Approved Work Log',
          10,
          'Mona',
          'Log date: 2026-12-03. Approved by manager.',
        ],
        [
          'Manager Marked Task as Completed',
          10,
          'Mona',
          'Automatically completed after approving the final work log for log date 2026-12-03.',
        ],
      ]);
      // The log is read without its task or executive rows (no user columns loaded)
      expect(prisma.sEODailyWorkLog.findUnique.mock.calls[0][0]).toEqual({
        where: { id: 701 },
        select: { id: true, seo_task_id: true, log_date: true },
      });
      expect(prisma.queries).toEqual([
        'sEODailyWorkLog.findUnique',
        'sEODailyWorkLog.update',
        'sEOTaskTimeline.create',
        'sEODailyWorkLog.count',
        'sEOTask.update',
        'sEOTaskTimeline.create',
      ]);
    });

    it.each([['submitted'], ['rejected']])(
      'another %s log of the task keeps the task open (only the approval timeline entry)',
      async (status) => {
        const { seo, prisma } = service(approveTables(['approved', status]));
        await seo.approveDailyLog(MANAGER, 701);
        expect(prisma.tables.sEOTask[0]).toMatchObject({
          status: 'ready_for_review',
          review_status: 'pending',
        });
        expect(prisma.tables.sEOTaskTimeline.map((t: any) => t.action)).toEqual(
          ['Manager Approved Work Log'],
        );
      },
    );

    it('a log without a task is only approved; refusals unchanged', async () => {
      const tables: any = approveTables([]);
      tables.sEODailyWorkLog[0].seo_task_id = null;
      const { seo, prisma } = service(tables);
      await seo.approveDailyLog(MANAGER, 701);
      expect(prisma.queries).toEqual([
        'sEODailyWorkLog.findUnique',
        'sEODailyWorkLog.update',
      ]);
      await expect(seo.approveDailyLog(MANAGER, 999)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      await expect(seo.approveDailyLog(EXEC, 701)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      await expect(seo.approveDailyLog(ADMIN, 701)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    });
  });

  // ---------------------------------------------------------------- createTask
  describe('createTask', () => {
    const tables = () => ({
      user: [
        {
          id: 20,
          name: 'Asha',
          username: 'exec20',
          password: 'hash',
          email: 'secret@x.test',
        },
        { id: 21, name: null, username: 'exec21', password: 'hash' },
      ],
      sEOWebsite: [{ id: 11, website_name: 'shop.test' }],
      sEOTask: [],
      sEOTaskTimeline: [],
    });
    const body = (assigned_executive: number) => ({
      title: 'Citations',
      description: 'Ten citations',
      website: 11,
      assigned_executive,
      due_date: '2026-12-31',
    });

    it('creates the task as before and labels the timeline with the executive name or username', async () => {
      const { seo, prisma } = service(tables());
      const created: any = await seo.createTask(MANAGER, body(20));
      expect(created).toMatchObject({
        title: 'Citations',
        website_id: 11,
        assigned_executive_id: 20,
        priority: 'medium',
        status: 'pending',
        activity_type_id: null,
        created_by_id: 10,
        assigned_executive: { id: 20, name: 'Asha', username: 'exec20' },
        created_by: null, // the manager is not in this user table
      });
      expect(created.due_date).toEqual(new Date('2026-12-31'));
      await seo.createTask(MANAGER, body(21));
      await seo.createTask(MANAGER, body(999)); // unknown user: the fallback label
      expect(prisma.tables.sEOTaskTimeline.map((t: any) => t.remarks)).toEqual([
        'Assigned to Asha',
        'Assigned to exec21',
        'Assigned to Executive',
      ]);
      // Only the label columns are read
      expect(prisma.user.findUnique.mock.calls[0][0]).toEqual({
        where: { id: 20 },
        select: { name: true, username: true },
      });
    });
  });

  // ---------------------------------------------------------------- getDailyLogs
  describe('getDailyLogs', () => {
    const logsTables = () => {
      const day = (d: number) => new Date(Date.UTC(2026, 11, d));
      const log = (
        id: number,
        exec: number,
        status: string,
        d: number,
        website = 11,
      ) => ({
        id,
        executive_id: exec,
        website_id: website,
        created_by_id: exec,
        updated_by_id: null,
        approved_by_id: null,
        rejected_by_id: null,
        seo_task_id: null,
        status,
        total_count: 1,
        log_date: day(d),
        created_at: day(d),
      });
      return {
        user: [
          { id: 20, name: 'Asha', username: 'exec20', email: 'secret@x.test' },
          { id: 21, name: 'Ravi', username: 'exec21' },
        ],
        sEOWebsite: [
          { id: 11, website_name: 'shop.test', client_id: 1 },
          { id: 12, website_name: 'blog.test', client_id: 1 },
        ],
        sEODailyWorkLogItem: [],
        proofFile: [],
        sEODailyWorkLog: [
          log(1, 20, 'approved', 1),
          log(2, 20, 'submitted', 2),
          log(3, 21, 'draft', 3, 12),
          log(4, 21, 'approved', 4),
          log(5, 20, 'rejected', 5, 12),
          log(6, 21, 'submitted', 6),
        ],
      };
    };
    const page = async (user: any, query: any) => {
      const { seo, prisma } = service(logsTables());
      const res: any = await seo.getDailyLogs(user, query);
      return { res, prisma, ids: res.results.map((l: any) => l.id) };
    };

    it('the same count, rows, order and links for paging and filters', async () => {
      const first = await page(MANAGER, { limit: '4' });
      expect(first.ids).toEqual([6, 5, 4, 3]); // newest id first
      expect(first.res).toMatchObject({
        count: 6,
        next: '/api/seo-daily-logs?page=2',
        previous: null,
      });
      expect(first.prisma.queries.sort()).toEqual([
        'sEODailyWorkLog.count',
        'sEODailyWorkLog.findMany',
      ]);
      const second = await page(MANAGER, { limit: '4', page: '2' });
      expect(second.ids).toEqual([2, 1]);
      expect(second.res).toMatchObject({
        count: 6,
        next: null,
        previous: '/api/seo-daily-logs?page=1',
      });
      expect((await page(MANAGER, { status: 'approved' })).ids).toEqual([4, 1]);
      expect(
        (await page(MANAGER, { executive: '21', website: '11' })).ids,
      ).toEqual([6, 4]);
      const filtered = await page(MANAGER, {
        start_date: '2026-12-02',
        end_date: '2026-12-05',
      });
      expect(filtered.ids).toEqual([5, 4, 3, 2]);
      expect(filtered.res.count).toBe(4);
    });

    it("an executive's count and rows stay their own; other staff without the permission get nothing", async () => {
      const own = await page(EXEC, { executive: '21' });
      expect(own.ids).toEqual([5, 2, 1]);
      expect(own.res.count).toBe(3);
      const staff = await page({ id: 30, role: role('TEAM_MEMBER') }, {});
      expect(staff.res).toEqual({
        count: 0,
        next: null,
        previous: null,
        results: [],
      });
      expect(staff.prisma.queries).toEqual([]);
    });
  });
});
