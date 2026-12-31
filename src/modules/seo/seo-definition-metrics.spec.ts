import { ForbiddenException } from '@nestjs/common';
import { SeoService } from './seo.service';
import {
  seoItemTotals,
  seoPercentage,
  seoTargetAchieved,
  seoTargetCompletion,
} from './seo-metrics';

/**
 * Phase 5.5c: definition-dependent SEO metrics. SeoService runs over an in-memory Prisma (the
 * same evaluator as seo-query-optimisations.spec.ts, copied: a shared helper file would either
 * run as a test suite or be compiled into the build).
 *
 * The clock is fixed at NOW, 09:30 IST on Tuesday 29 December 2026, so the business month is
 * December 2026 and the six trend months are July to December 2026. Every log's total_count is
 * the sum of its item counts, as the service keeps them.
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

// ------------------------------------------------------------------ clock
const NOW = new Date('2026-12-29T04:00:00.000Z');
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

// ------------------------------------------------------------------ fixtures
const role = (name: string, permissions: string[] = []) => ({
  name,
  permissions,
  deleted_at: null,
});
const MANAGER = { id: 10, username: 'manager', role: role('SEO_MANAGER') };
const SUPER = { id: 1, username: 'owner', role: role('SUPER_ADMIN') };
const SUPERUSER = {
  id: 2,
  username: 'root',
  is_superuser: true,
  role: role('TEAM_MEMBER'),
};
const ADMIN = { id: 3, username: 'admin', role: role('ADMIN', ['MANAGE_SEO']) };
const VIEWER = {
  id: 4,
  username: 'viewer',
  role: role('TEAM_MEMBER', ['VIEW_SEO_DASHBOARD']),
};
const CLIENT = { id: 40, username: 'client', role: role('CLIENT') };
const EXEC20 = { id: 20, username: 'exec20', role: role('SEO_EXECUTIVE') };
const EXEC22 = { id: 22, username: 'exec22', role: role('SEO_EXECUTIVE') };

const BACKLINKS = 1;
const BLOG = 2;
const SOCIAL = 3;

/** A log with its items; total_count is the items' sum. */
let nextItemId = 1;
const log = (
  id: number,
  executive_id: number,
  website_id: number,
  date: string,
  status: string,
  items: [number, number][], // [activity_type_id, count]
) => ({
  row: {
    id,
    executive_id,
    website_id,
    log_date: new Date(date),
    status,
    total_count: items.reduce((s, [, c]) => s + c, 0),
  },
  items: items.map(([activity_type_id, count]) => ({
    id: nextItemId++,
    work_log_id: id,
    activity_type_id,
    count,
  })),
});

/**
 * Executives: 20 Asha and 21 (primary SEO_EXECUTIVE), 22 Ravi (active secondary SEO_EXECUTIVE).
 * Not executives: 23 (soft-deleted secondary role), 10 (SEO manager), 40 (CLIENT).
 */
const tables = () => {
  const logs = [
    // December 2026 (the current month)
    log(1, 20, 11, '2026-12-05', 'approved', [
      [BACKLINKS, 4],
      [BLOG, 1],
    ]),
    log(2, 20, 12, '2026-12-10', 'approved', [[BACKLINKS, 3]]),
    log(3, 20, 11, '2026-12-11', 'draft', [[BACKLINKS, 10]]),
    log(4, 20, 11, '2026-12-12', 'submitted', [[BACKLINKS, 10]]),
    log(5, 20, 12, '2026-12-13', 'rejected', [[BACKLINKS, 10]]),
    log(6, 22, 14, '2026-12-01', 'approved', [
      [BACKLINKS, 2],
      [SOCIAL, 6],
    ]),
    log(7, 23, 15, '2026-12-20', 'approved', [[BLOG, 50]]), // not an executive
    log(8, 10, 14, '2026-12-21', 'approved', [[BACKLINKS, 1]]), // the manager
    log(9, 22, 14, '2026-12-22', 'rejected', [[SOCIAL, 1]]),
    // Other months
    log(10, 20, 11, '2026-11-30', 'approved', [[BACKLINKS, 100]]),
    log(11, 22, 14, '2026-11-15', 'approved', [[BACKLINKS, 7]]),
    log(12, 22, 14, '2027-01-01', 'approved', [[BACKLINKS, 9]]),
    log(13, 20, 11, '2026-08-03', 'approved', [[BLOG, 2]]),
    log(14, 20, 11, '2026-06-30', 'approved', [[BACKLINKS, 40]]),
  ];
  return {
    role: [
      { id: 1, name: 'SEO_EXECUTIVE', deleted_at: null },
      { id: 2, name: 'SEO_MANAGER', deleted_at: null },
      { id: 3, name: 'TEAM_MEMBER', deleted_at: null },
      { id: 5, name: 'SEO_EXECUTIVE', deleted_at: new Date('2026-01-01') },
      { id: 6, name: 'CLIENT', deleted_at: null },
    ],
    user: [
      { id: 10, name: 'Mona', username: 'manager', role_id: 2 },
      { id: 20, name: 'Asha', username: 'exec20', role_id: 1 },
      { id: 21, name: null, username: 'exec21', role_id: 1 },
      { id: 22, name: 'Ravi', username: 'exec22', role_id: 3 },
      { id: 23, name: 'Old', username: 'exec23', role_id: 3 },
      { id: 40, name: 'Client', username: 'client', role_id: 6 },
    ],
    userRole: [
      { id: 1, user_id: 20, role_id: 1 },
      { id: 2, user_id: 21, role_id: 1 },
      { id: 3, user_id: 22, role_id: 3 },
      { id: 4, user_id: 22, role_id: 1 },
      { id: 5, user_id: 23, role_id: 3 },
      { id: 6, user_id: 23, role_id: 5 },
      { id: 7, user_id: 10, role_id: 2 },
      { id: 8, user_id: 40, role_id: 6 },
    ],
    client: [
      { id: 1, name: 'Client One', email: 'one@client.test' },
      { id: 2, name: 'Client Two', email: 'two@client.test' },
    ],
    sEOWebsite: [
      {
        id: 11,
        website_name: 'alpha.test',
        client_id: 1,
        status: 'active',
        assigned_executive_id: 20,
      },
      {
        id: 12,
        website_name: 'beta.test',
        client_id: 1,
        status: 'active',
        assigned_executive_id: 20,
      },
      {
        id: 14,
        website_name: 'gamma.test',
        client_id: 2,
        status: 'active',
        assigned_executive_id: 22,
      },
      {
        id: 15,
        website_name: 'delta.test',
        client_id: 2,
        status: 'active',
        assigned_executive_id: 23,
      },
    ],
    sEOActivityType: [
      { id: BACKLINKS, name: 'Backlinks' },
      { id: BLOG, name: 'Blog Post' },
      { id: SOCIAL, name: 'Social Bookmarking' },
    ],
    sEODailyWorkLog: logs.map((l) => l.row),
    sEODailyWorkLogItem: logs.flatMap((l) => l.items),
    sEOMonthlyTarget: [
      {
        id: 1,
        executive_id: 20,
        website_id: 11,
        month: '2026-12',
        activity_type_id: BACKLINKS,
        target_count: 10,
      },
      {
        id: 2,
        executive_id: 20,
        website_id: 12,
        month: '2026-12',
        activity_type_id: BACKLINKS,
        target_count: 2,
      },
      {
        id: 3,
        executive_id: 20,
        website_id: null,
        month: '2026-12',
        activity_type_id: BACKLINKS,
        target_count: 20,
      },
      {
        id: 4,
        executive_id: 22,
        website_id: null,
        month: '2026-12',
        activity_type_id: SOCIAL,
        target_count: 6,
      },
      {
        id: 5,
        executive_id: 22,
        website_id: 14,
        month: '2026-12',
        activity_type_id: BLOG,
        target_count: 5,
      },
      {
        id: 6,
        executive_id: 20,
        website_id: 11,
        month: '2026-12',
        activity_type_id: BLOG,
        target_count: 0,
      },
      {
        id: 7,
        executive_id: 20,
        website_id: 11,
        month: '2026-11',
        activity_type_id: BACKLINKS,
        target_count: 50,
      },
      {
        id: 8,
        executive_id: 21,
        website_id: 11,
        month: '2026-12',
        activity_type_id: BACKLINKS,
        target_count: 4,
      },
    ],
    sEOTask: [],
    sEOReminder: [],
  };
};

const service = (t: Record<string, any[]> = tables()) => {
  const prisma = createPrisma(t);
  return {
    prisma,
    tables: t,
    seo: new (SeoService as any)(prisma, {}, {}) as SeoService,
  };
};
const dashboard = async (user: any = MANAGER, t?: Record<string, any[]>) =>
  (await service(t).seo.getDashboard(user)) as any;
const team = async (t?: Record<string, any[]>) =>
  (await service(t).seo.getTeamPerformance(MANAGER)) as any[];
const setStatus = (t: any, logId: number, status: string) => {
  t.sEODailyWorkLog.find((l: any) => l.id === logId).status = status;
};

describe('Phase 5.5c definition-dependent SEO metrics', () => {
  beforeEach(() => setNow(NOW));
  afterEach(() => jest.useRealTimers());

  // -------------------------------------------------------------- A. target completion
  describe('target_completion_pct', () => {
    it('approved matching activity / target, each target capped, website and no-website targets kept apart', async () => {
      // December targets (achieved, capped at the target):
      //   1: 20 on alpha, Backlinks 10   -> log 1: 4
      //   2: 20 on beta, Backlinks 2     -> log 2: 3, capped 2 (rejected log 5 not counted)
      //   3: 20, no website, Backlinks 20 -> logs 1 + 2 on any website: 7 (its own category)
      //   4: 22, no website, Social 6    -> log 6: 6 (rejected log 9 not counted)
      //   5: 22 on gamma, Blog 5         -> 0
      //   8: 21 on alpha, Backlinks 4    -> 0 (Asha's alpha work is not 21's)
      //   6 (target 0) is left out; 7 is November's
      // (4 + 2 + 7 + 6 + 0 + 0) / (10 + 2 + 20 + 6 + 5 + 4) = 19 / 47
      expect((await dashboard()).kpis.target_completion_pct).toBe(40.4);
    });

    it('only approved activity completes a target: draft, submitted and rejected do not', async () => {
      for (const status of ['draft', 'submitted', 'rejected']) {
        const t = tables();
        setStatus(t, 3, status); // log 3: 10 Backlinks on alpha
        setStatus(t, 4, status);
        expect((await dashboard(MANAGER, t)).kpis.target_completion_pct).toBe(
          40.4,
        );
      }
      const t = tables();
      setStatus(t, 3, 'approved'); // target 1: 14 of 10 -> capped 10; target 3: 17 of 20
      // (10 + 2 + 17 + 6 + 0 + 0) / 47
      expect((await dashboard(MANAGER, t)).kpis.target_completion_pct).toBe(
        74.5,
      );
    });

    it('is capped at 100%', async () => {
      const t: any = tables();
      t.sEOMonthlyTarget = [t.sEOMonthlyTarget[1]]; // target 2: 3 done of 2
      expect((await dashboard(MANAGER, t)).kpis.target_completion_pct).toBe(
        100,
      );
    });

    it('a website target counts only its website; a no-website target counts every website', async () => {
      const t: any = tables();
      t.sEOMonthlyTarget = [t.sEOMonthlyTarget[0]]; // alpha only: 4 of 10
      expect((await dashboard(MANAGER, t)).kpis.target_completion_pct).toBe(40);
      t.sEOMonthlyTarget = [
        t.sEOMonthlyTarget[0],
        { ...t.sEOMonthlyTarget[0], id: 9, website_id: null },
      ];
      // alpha 4/10 and the separate no-website target 7/10: (4 + 7) / 20, not 11/10 on one target
      expect((await dashboard(MANAGER, t)).kpis.target_completion_pct).toBe(55);
    });

    it('no target, or only zero targets: null (no completion figure), never 100', async () => {
      const t: any = tables();
      t.sEOMonthlyTarget = [];
      expect(
        (await dashboard(MANAGER, t)).kpis.target_completion_pct,
      ).toBeNull();
      t.sEOMonthlyTarget = [tables().sEOMonthlyTarget[5]]; // target_count 0
      expect(
        (await dashboard(MANAGER, t)).kpis.target_completion_pct,
      ).toBeNull();
    });

    it('pure helpers: matching, separation, capping and the no-data value', () => {
      const totals = seoItemTotals(
        [
          { id: 1, executive_id: 20, website_id: 11 },
          { id: 2, executive_id: 20, website_id: 12 },
        ],
        [
          { work_log_id: 1, activity_type_id: 1, _sum: { count: 4 } },
          { work_log_id: 2, activity_type_id: 1, _sum: { count: 3 } },
          { work_log_id: 2, activity_type_id: 2, _sum: { count: null } },
          { work_log_id: 99, activity_type_id: 1, _sum: { count: 50 } }, // no such log: left out
        ],
      );
      const targets = [
        {
          executive_id: 20,
          website_id: 11,
          activity_type_id: 1,
          target_count: 10,
        },
        {
          executive_id: 20,
          website_id: null,
          activity_type_id: 1,
          target_count: 5,
        },
        {
          executive_id: 20,
          website_id: 12,
          activity_type_id: 2,
          target_count: 1,
        },
        {
          executive_id: 21,
          website_id: 11,
          activity_type_id: 1,
          target_count: 1,
        },
      ];
      const achieved = seoTargetAchieved(targets, totals);
      expect(achieved).toEqual([4, 7, 0, 0]);
      expect(seoTargetCompletion(targets, achieved)).toBe(52.9); // (4 + 5 + 0 + 0) / 17
      expect(seoPercentage(1, 3)).toBe(33.3);
      expect(seoPercentage(5, 2)).toBe(100);
      expect(seoPercentage(0, 0)).toBeNull();
    });
  });

  // -------------------------------------------------------------- B. top performer
  describe('top_performing_executive', () => {
    it('the eligible executive with the most approved activity this month; a tie goes to the lower id', async () => {
      // December approved: Asha (20) 5 + 3 = 8, Ravi (22) 8: a tie, and 20 is the lower id. Log 7
      // (23, not an executive, 50) and the manager's log 8 do not count; Asha's 100 in November
      // does not
      expect((await dashboard()).kpis.top_performing_executive).toBe('Asha');
      // Phase 5.5d: the fixture order no longer matters (previously the first listed won)
      const t: any = tables();
      t.user = [...t.user].reverse(); // Ravi is now stored before Asha
      expect((await dashboard(MANAGER, t)).kpis.top_performing_executive).toBe(
        'Asha',
      );
    });

    it('deterministic ties: equal approved totals rank by ascending id, whatever the insertion order', async () => {
      const t: any = tables();
      // 21 joins the tie at 8 (approved, December); stored order 22, 21, 20
      t.sEODailyWorkLog.push({
        id: 60,
        executive_id: 21,
        website_id: 11,
        log_date: new Date('2026-12-18'),
        status: 'approved',
        total_count: 8,
      });
      const order = [22, 21, 20];
      t.user = [
        ...order.map((id) => t.user.find((u: any) => u.id === id)),
        ...t.user.filter((u: any) => !order.includes(u.id)),
      ];
      const { seo, prisma } = service(t);
      const dash: any = await seo.getDashboard(MANAGER);
      expect(dash.kpis.top_performing_executive).toBe('Asha'); // id 20
      expect(dash.activities_by_executive).toEqual([
        { executive: 'Asha', count: 8 },
        { executive: 'exec21', count: 8 },
        { executive: 'Ravi', count: 8 },
      ]);
      expect(prisma.user.findMany.mock.calls[0][0].orderBy).toEqual({
        id: 'asc',
      });
      // A clear leader still wins over a lower id
      t.sEODailyWorkLog.push({
        id: 61,
        executive_id: 22,
        website_id: 14,
        log_date: new Date('2026-12-19'),
        status: 'approved',
        total_count: 1,
      });
      expect((await dashboard(MANAGER, t)).kpis.top_performing_executive).toBe(
        'Ravi',
      );
    });

    it('draft, submitted and rejected logs do not count', async () => {
      const t = tables();
      t.sEODailyWorkLog.push({
        id: 50,
        executive_id: 22,
        website_id: 14,
        log_date: new Date('2026-12-15'),
        status: 'submitted',
        total_count: 99,
      });
      t.sEODailyWorkLog.push({
        id: 51,
        executive_id: 21,
        website_id: 11,
        log_date: new Date('2026-12-15'),
        status: 'rejected',
        total_count: 99,
      });
      t.sEODailyWorkLog.push({
        id: 52,
        executive_id: 21,
        website_id: 11,
        log_date: new Date('2026-12-15'),
        status: 'draft',
        total_count: 99,
      });
      expect((await dashboard(MANAGER, t)).kpis.top_performing_executive).toBe(
        'Asha',
      );
      setStatus(t, 50, 'approved');
      expect((await dashboard(MANAGER, t)).kpis.top_performing_executive).toBe(
        'Ravi',
      );
    });

    it('no eligible executive, or no approved activity this month: null', async () => {
      const noExecs: any = tables();
      noExecs.userRole = noExecs.userRole.filter((r: any) => r.role_id !== 1);
      noExecs.user = noExecs.user.filter((u: any) => u.role_id !== 1);
      expect(
        (await dashboard(MANAGER, noExecs)).kpis.top_performing_executive,
      ).toBeNull();
      const noApproved: any = tables();
      noApproved.sEODailyWorkLog = noApproved.sEODailyWorkLog.filter(
        (l: any) =>
          !(
            l.status === 'approved' &&
            l.log_date >= new Date('2026-12-01') &&
            l.log_date < new Date('2027-01-01')
          ),
      );
      const dash = await dashboard(MANAGER, noApproved);
      expect(dash.kpis.top_performing_executive).toBeNull();
      expect(dash.activities_by_executive).toEqual([]);
    });
  });

  // -------------------------------------------------------------- C. approval rate
  describe('approval_rate', () => {
    it('dashboard: approved / (approved + rejected) logs of the month; draft and submitted in neither', async () => {
      // December: approved 1, 2, 6, 7, 8; rejected 5, 9 (drafts 3 and submitted 4 excluded)
      expect((await dashboard()).kpis.approval_rate).toBe(71.4); // 5 / 7
    });

    it('team: the same formula per executive; nothing reviewed gives null, not 100', async () => {
      const rates = Object.fromEntries(
        (await team()).map((r) => [r.id, r.approval_rate]),
      );
      expect(rates).toEqual({ 20: 66.7, 22: 50, 21: null }); // 2/3, 1/2, none
    });

    it('dashboard and team agree: the pooled team counts give the dashboard rate', async () => {
      const t: any = tables();
      t.sEODailyWorkLog = t.sEODailyWorkLog.filter(
        (l: any) => ![7, 8].includes(l.id),
      ); // executives' logs only
      expect((await dashboard(MANAGER, t)).kpis.approval_rate).toBe(60); // (2 + 1) / (3 + 2)
      const rates = Object.fromEntries(
        (await team(t)).map((r) => [r.id, r.approval_rate]),
      );
      expect(rates).toEqual({ 20: 66.7, 22: 50, 21: null });
    });

    it('uses the Asia/Kolkata month: November until 23:59:59.999 IST on 30 Nov, then December', async () => {
      setNow('2026-11-30T18:29:59.999Z');
      expect((await dashboard()).kpis.approval_rate).toBe(100); // November: 10, 11 approved
      setNow('2026-11-30T18:30:00.000Z');
      expect((await dashboard()).kpis.approval_rate).toBe(71.4);
    });

    it('no approved or rejected log this month: null on the dashboard and the board', async () => {
      const t: any = tables();
      for (const l of t.sEODailyWorkLog)
        if (['approved', 'rejected'].includes(l.status)) l.status = 'submitted';
      expect((await dashboard(MANAGER, t)).kpis.approval_rate).toBeNull();
      expect((await team(t)).map((r) => r.approval_rate)).toEqual([
        null,
        null,
        null,
      ]);
    });
  });

  // -------------------------------------------------------------- D. monthly trend
  describe('monthly_trend', () => {
    it('six calendar months, oldest first, current month included, empty months 0, approved only', async () => {
      expect((await dashboard()).monthly_trend).toEqual([
        { month: 'Jul', activities: 0 }, // 14 (30 Jun) is outside
        { month: 'Aug', activities: 2 }, // 13
        { month: 'Sep', activities: 0 },
        { month: 'Oct', activities: 0 },
        { month: 'Nov', activities: 107 }, // 10 + 11
        { month: 'Dec', activities: 67 }, // 1 + 2 + 6 + 7 + 8; not draft 3, submitted 4, rejected 5, 9
      ]);
    });

    it('crosses the year at Asia/Kolkata midnight on 1 January', async () => {
      setNow('2026-12-31T18:29:59.999Z');
      expect(
        (await dashboard()).monthly_trend.map((p: any) => p.month),
      ).toEqual(['Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);
      setNow('2026-12-31T18:30:00.000Z');
      expect((await dashboard()).monthly_trend).toEqual([
        { month: 'Aug', activities: 2 },
        { month: 'Sep', activities: 0 },
        { month: 'Oct', activities: 0 },
        { month: 'Nov', activities: 107 },
        { month: 'Dec', activities: 67 },
        { month: 'Jan', activities: 9 }, // 12 (1 Jan 2027)
      ]);
    });

    it('queries each month with the business-month range [1st, 1st of next)', async () => {
      const { seo, prisma } = service();
      await seo.getDashboard(MANAGER);
      const ranges = prisma.sEODailyWorkLog.aggregate.mock.calls
        .map(([args]: any) => args.where)
        .filter((w: any) => w.status === 'approved')
        .map((w: any) => [
          w.log_date.gte.toISOString(),
          w.log_date.lt.toISOString(),
        ]);
      expect(ranges).toEqual([
        ['2026-07-01T00:00:00.000Z', '2026-08-01T00:00:00.000Z'],
        ['2026-08-01T00:00:00.000Z', '2026-09-01T00:00:00.000Z'],
        ['2026-09-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z'],
        ['2026-10-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z'],
        ['2026-11-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z'],
        ['2026-12-01T00:00:00.000Z', '2027-01-01T00:00:00.000Z'],
      ]);
    });
  });

  // -------------------------------------------------------------- E–G. breakdowns
  describe('activities_by_type / _by_website / _by_executive', () => {
    it('by type: approved item counts of the month, per activity type', async () => {
      // Backlinks 4 + 3 + 2 + 1; Blog 1 + 50; Social 6 (draft, submitted, rejected and other months excluded)
      expect((await dashboard()).activities_by_type).toEqual([
        { type: 'Blog Post', count: 51 },
        { type: 'Backlinks', count: 10 },
        { type: 'Social Bookmarking', count: 6 },
      ]);
    });

    it('by type: an activity type that cannot be read keeps its count under "Unknown"', async () => {
      const t: any = tables();
      t.sEOActivityType = t.sEOActivityType.filter((a: any) => a.id !== SOCIAL);
      expect((await dashboard(MANAGER, t)).activities_by_type).toEqual([
        { type: 'Blog Post', count: 51 },
        { type: 'Backlinks', count: 10 },
        { type: 'Unknown', count: 6 },
      ]);
    });

    it('by website: approved activity of the month per website, website names only', async () => {
      const by = (await dashboard()).activities_by_website;
      expect(by).toEqual([
        { website: 'delta.test', count: 50 },
        { website: 'gamma.test', count: 9 }, // 6 + 8
        { website: 'alpha.test', count: 5 },
        { website: 'beta.test', count: 3 },
      ]);
      // Nothing of the client rows (names, emails) is included
      expect(JSON.stringify(by)).not.toMatch(/Client|client\.test/);
    });

    it('by website: a website that cannot be read is labelled by id and keeps its count', async () => {
      const t: any = tables();
      t.sEOWebsite = t.sEOWebsite.filter((w: any) => w.id !== 15);
      expect((await dashboard(MANAGER, t)).activities_by_website[0]).toEqual({
        website: 'Website #15',
        count: 50,
      });
    });

    it('by executive: primary and active secondary executives; not deleted roles or managers', async () => {
      expect((await dashboard()).activities_by_executive).toEqual([
        { executive: 'Asha', count: 8 },
        { executive: 'Ravi', count: 8 }, // secondary role; 23 (deleted role) and the manager left out
      ]);
    });

    it('none of them reaches non-privileged callers', async () => {
      for (const user of [EXEC20, ADMIN, VIEWER, CLIENT]) {
        const dash = await dashboard(user);
        expect(Object.keys(dash).sort()).toEqual(['kpis', 'targets']);
        for (const key of [
          'top_performing_executive',
          'approval_rate',
          'target_completion_pct',
        ])
          expect(dash.kpis).not.toHaveProperty(key);
      }
      for (const user of [EXEC20, ADMIN, VIEWER, CLIENT])
        await expect(
          service().seo.getTeamPerformance(user),
        ).rejects.toBeInstanceOf(ForbiddenException);
      for (const user of [SUPER, SUPERUSER])
        expect((await dashboard(user)).activities_by_executive).toHaveLength(2);
    });
  });

  // -------------------------------------------------------------- H. executive targets
  describe('executive dashboard targets', () => {
    it("the caller's own targets of the month: approved matching activity, website targets on their website", async () => {
      expect((await dashboard(EXEC20)).targets).toEqual([
        {
          id: 1,
          activity_type: 'Backlinks',
          website_id: 11,
          website: 'alpha.test',
          completed: 4,
          target: 10,
          progress: 40,
        },
        {
          id: 2,
          activity_type: 'Backlinks',
          website_id: 12,
          website: 'beta.test',
          completed: 3,
          target: 2,
          progress: 100,
        },
        {
          id: 3,
          activity_type: 'Backlinks',
          website_id: null,
          website: 'Overall',
          completed: 7,
          target: 20,
          progress: 35,
        },
        {
          id: 6,
          activity_type: 'Blog Post',
          website_id: 11,
          website: 'alpha.test',
          completed: 1,
          target: 0,
          progress: null,
        },
      ]); // not November's target 7, nor 21's or 22's targets
      expect((await dashboard(EXEC22)).targets).toEqual([
        {
          id: 4,
          activity_type: 'Social Bookmarking',
          website_id: null,
          website: 'Overall',
          completed: 6,
          target: 6,
          progress: 100,
        },
        {
          id: 5,
          activity_type: 'Blog Post',
          website_id: 14,
          website: 'gamma.test',
          completed: 0,
          target: 5,
          progress: 0,
        },
      ]);
      // 21 has a target on Asha's website: Asha's work there is not 21's
      expect(
        (await dashboard({ id: 21, role: role('SEO_EXECUTIVE') })).targets,
      ).toMatchObject([{ id: 8, completed: 0, progress: 0 }]);
    });

    it('draft, submitted and rejected activity is not achieved', async () => {
      for (const status of ['draft', 'submitted', 'rejected']) {
        const t = tables();
        setStatus(t, 1, status);
        const targets = (await dashboard(EXEC20, t)).targets;
        expect(targets.map((x: any) => x.completed)).toEqual([0, 3, 3, 0]);
      }
    });

    it("only reads the caller's own logs and targets", async () => {
      const { seo, prisma } = service();
      await seo.getDashboard(EXEC20);
      expect(prisma.sEOMonthlyTarget.findMany.mock.calls[0][0].where).toEqual({
        executive_id: 20,
        month: '2026-12',
      });
      expect(
        prisma.sEODailyWorkLog.findMany.mock.calls[0][0].where,
      ).toMatchObject({ executive_id: 20, status: 'approved' });
      expect(
        prisma.sEODailyWorkLogItem.groupBy.mock.calls[0][0].where.work_log,
      ).toMatchObject({ executive_id: 20, status: 'approved' });
      // Other non-privileged callers get only targets assigned to themselves (none here)
      for (const user of [ADMIN, VIEWER, CLIENT])
        expect((await dashboard(user)).targets).toEqual([]);
    });
  });

  // -------------------------------------------------------------- I. averages
  describe('task averages', () => {
    it('avg_completion_time and avg_review_time are null (no measured average), and serialise as null', async () => {
      const res: any = await service().seo.getTasks(MANAGER, {});
      expect(res.stats).toMatchObject({
        avg_completion_time: null,
        avg_review_time: null,
      });
      expect(JSON.parse(JSON.stringify(res.stats))).toMatchObject({
        avg_completion_time: null,
        avg_review_time: null,
      });
    });
  });

  // -------------------------------------------------------------- query bounds
  describe('queries', () => {
    it('every new dashboard read is bounded to the month (or the trend months), approved where required', async () => {
      const { seo, prisma } = service();
      await seo.getDashboard(MANAGER);
      const month = { gte: new Date('2026-12-01'), lt: new Date('2027-01-01') };
      expect(prisma.sEODailyWorkLog.findMany.mock.calls[0][0].where).toEqual({
        status: 'approved',
        log_date: month,
      });
      expect(prisma.sEODailyWorkLogItem.groupBy.mock.calls[0][0].where).toEqual(
        { work_log: { status: 'approved', log_date: month } },
      );
      expect(prisma.sEODailyWorkLog.groupBy.mock.calls[0][0].where).toEqual({
        status: { in: ['approved', 'rejected'] },
        log_date: month,
      });
      expect(prisma.sEOMonthlyTarget.findMany.mock.calls[0][0].where).toEqual({
        month: '2026-12',
      });
      // Minimal columns: no full user, website or client rows
      expect(prisma.user.findMany.mock.calls[0][0].select).toEqual({
        id: true,
        name: true,
        username: true,
      });
      expect(
        prisma.sEODailyWorkLog.findMany.mock.calls[0][0].select.website,
      ).toEqual({ select: { website_name: true } });
    });

    it('a fixed number of queries whatever the data size', async () => {
      const counts: number[] = [];
      for (const extra of [0, 200]) {
        const t: any = tables();
        for (let i = 0; i < extra; i++)
          t.sEODailyWorkLog.push({
            id: 1000 + i,
            executive_id: 20,
            website_id: 11,
            log_date: new Date('2026-12-02'),
            status: 'approved',
            total_count: 1,
          });
        const { seo, prisma } = service(t);
        await seo.getDashboard(MANAGER);
        counts.push(prisma.queries.length);
      }
      expect(counts).toEqual([18, 18]);
    });
  });
});
