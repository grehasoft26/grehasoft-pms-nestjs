import * as nodeCrypto from 'crypto';
import { SeoService, SEO_USER_SELECT } from './seo.service';
import { SeoReportsService } from '../seo-reports/seo-reports.service';
import { CredentialCryptoService } from '../../core/credential-crypto.service';
import { CredentialAuditService } from '../credential-audit/credential-audit.service';

/**
 * Phase 5.1: SEO responses carry user relations as labels only (id, name, username), never the
 * full User row (email, address, salary, employee code, last login, superuser flag, hash).
 *
 * The fake Prisma below applies `include` and `select` like Prisma does, over records whose user
 * relations are full User rows with marker values. So each test checks the real response the
 * service builds: a relation still included in full (`true`) leaks the markers and fails.
 */

const LEAK = 'LEAKED-USER-FIELD';
const SALARY = '98765.43';

/** A full User row as Prisma returns it without a select. */
const fullUser = (id: number, username: string) => ({
  id,
  name: `${username} name`,
  username,
  email: `${username}.${LEAK}@example.test`,
  password: `pbkdf2_sha256$600000$${LEAK}$hash`,
  address: `${LEAK} private street`,
  salary_monthly: SALARY,
  employee_code: `GS-26-${LEAK}-${id}`,
  joining_date: new Date('2024-02-03T00:00:00Z'),
  last_login: new Date('2026-12-01T09:00:00Z'),
  is_superuser: false,
  is_active: true,
  role_id: 3,
  client_id: null,
});

/** The label the UI needs, and all a response may carry for a user relation. */
const label = (id: number, username: string) => ({
  id,
  name: `${username} name`,
  username,
});

const MANAGER = { id: 10, username: 'manager', role: { name: 'SEO_MANAGER' } };
const EXEC = { id: 20, username: 'exec', role: { name: 'SEO_EXECUTIVE' } };
const CLIENT = { id: 40, client_id: 1, role: { name: 'CLIENT' } };

// Client company record (not a User row): its contact columns are not part of this change
const CLIENT_ROW = {
  id: 1,
  name: 'Acme',
  company_name: 'Acme Ltd',
  email: 'billing@acme.test',
  address: 'Acme HQ',
  status: 'active',
};
const WEBSITE_ROW = {
  id: 3,
  client_id: 1,
  website_name: 'acme.test',
  domain_url: 'https://acme.test',
  status: 'active',
  assigned_executive_id: 20,
  assigned_by_id: 10,
};
const ACTIVITY_TYPE = { id: 2, name: 'Profile', is_active: true };

/** Relations per model, each a full row (or rows) as stored. */
const RELATIONS: Record<string, Record<string, () => any>> = {
  sEOWebsite: {
    client: () => CLIENT_ROW,
    assigned_executive: () => fullUser(20, 'exec'),
    assigned_by: () => fullUser(10, 'manager'),
  },
  sEODailyWorkLog: {
    website: () => WEBSITE_ROW,
    executive: () => fullUser(20, 'exec'),
    created_by: () => fullUser(20, 'exec'),
    updated_by: () => fullUser(10, 'manager'),
    approved_by: () => fullUser(10, 'manager'),
    rejected_by: () => fullUser(11, 'reviewer'),
    items: () => [
      {
        id: 1,
        work_log_id: 5,
        activity_type_id: 2,
        count: 1,
        username: 'listing-account',
        password: '',
        activity_type: ACTIVITY_TYPE,
      },
    ],
    proof_files: () => [],
    seo_task: () => null,
  },
  sEOMonthlyTarget: {
    executive: () => fullUser(20, 'exec'),
    website: () => WEBSITE_ROW,
    activity_type: () => ACTIVITY_TYPE,
  },
  sEOTask: {
    website: () => WEBSITE_ROW,
    assigned_executive: () => fullUser(20, 'exec'),
    created_by: () => fullUser(10, 'manager'),
    activity_type: () => ACTIVITY_TYPE,
    timeline: () => [],
  },
  sEOReminder: {
    website: () => WEBSITE_ROW,
    assigned_executive: () => fullUser(20, 'exec'),
    created_by: () => fullUser(10, 'manager'),
  },
  sEOReport: {
    client: () => CLIENT_ROW,
    website: () => WEBSITE_ROW,
    created_by: () => fullUser(10, 'manager'),
    approved_by: () => fullUser(11, 'reviewer'),
    keywords: () => [],
    top_queries: () => [],
    traffic_sources: () => [],
    activity_summaries: () => [],
    evidence_files: () => [],
  },
};

const pick = (row: any, select: Record<string, any>) =>
  Object.fromEntries(
    Object.keys(select)
      .filter((k) => select[k])
      .map((k) => [k, row[k]]),
  );

/** One relation shaped by its include value: true = full row, { select } = those columns. */
const shape = (value: any, spec: any): any => {
  if (value == null) return value;
  if (Array.isArray(value)) return value.map((v) => shape(v, spec));
  if (spec && typeof spec === 'object' && spec.select)
    return pick(value, spec.select);
  return value;
};

/** A record with its requested relations, as Prisma returns it (no include: scalars only). */
const project = (model: string, row: any, include?: Record<string, any>) => {
  const out: any = { ...row };
  for (const [key, spec] of Object.entries(include ?? {})) {
    const relation = RELATIONS[model]?.[key];
    if (!relation)
      throw new Error(`fake prisma: unmodelled relation ${model}.${key}`);
    out[key] = shape(relation(), spec);
  }
  return out;
};

const baseRows = (): Record<string, any> => ({
  sEOWebsite: { ...WEBSITE_ROW },
  sEODailyWorkLog: {
    id: 5,
    website_id: 3,
    executive_id: 20,
    created_by_id: 20,
    updated_by_id: 10,
    approved_by_id: 10,
    rejected_by_id: 11,
    status: 'approved',
    total_count: 1,
    remarks: '',
    log_date: new Date('2026-12-01T00:00:00Z'),
  },
  sEOMonthlyTarget: {
    id: 6,
    executive_id: 20,
    website_id: 3,
    activity_type_id: 2,
    month: '2026-12',
    target_count: 10,
  },
  sEOTask: {
    id: 7,
    title: 'Build citations',
    website_id: 3,
    assigned_executive_id: 20,
    created_by_id: 10,
    activity_type_id: 2,
    status: 'pending',
    priority: 'medium',
    due_date: new Date('2026-12-31T00:00:00Z'),
  },
  sEOReminder: {
    id: 8,
    title: 'Renew listing',
    website_id: 3,
    assigned_executive_id: 20,
    created_by_id: 10,
    status: 'pending',
    priority: 'medium',
    due_date: new Date('2026-12-31T00:00:00Z'),
  },
  sEOReport: {
    id: 9,
    client_id: 1,
    website_id: 3,
    report_title: 'Acme report',
    report_month: '2026-11',
    status: 'published',
    created_by_id: 10,
    approved_by_id: 11,
  },
});

const buildPrisma = () => {
  const rows = baseRows();
  const model = (name: string) => ({
    findMany: jest.fn(async ({ include }: any = {}) => [
      project(name, rows[name], include),
    ]),
    findUnique: jest.fn(async ({ include }: any = {}) =>
      project(name, rows[name], include),
    ),
    findFirst: jest.fn(async ({ include }: any = {}) =>
      project(name, rows[name], include),
    ),
    count: jest.fn(async () => 1),
    // One row per model, so one group (its status) of one row
    groupBy: jest.fn(async () => [
      { status: rows[name].status, _count: { _all: 1 } },
    ]),
    create: jest.fn(async ({ data, include }: any) =>
      project(name, (rows[name] = { ...rows[name], ...data }), include),
    ),
    update: jest.fn(async ({ data, include }: any) =>
      project(name, (rows[name] = { ...rows[name], ...data }), include),
    ),
  });
  const prisma: any = {
    rows,
    sEOWebsite: model('sEOWebsite'),
    sEODailyWorkLog: model('sEODailyWorkLog'),
    sEOMonthlyTarget: model('sEOMonthlyTarget'),
    sEOTask: model('sEOTask'),
    sEOReminder: model('sEOReminder'),
    sEOReport: model('sEOReport'),
    sEODailyWorkLogItem: {
      create: jest.fn(async ({ data }: any) => ({ id: 1, ...data })),
      update: jest.fn(),
    },
    sEOTaskTimeline: { create: jest.fn(async ({ data }: any) => data) },
    credentialAuditLog: { create: jest.fn(async ({ data }: any) => data) },
    user: {
      findUnique: jest.fn(async ({ where }: any) => fullUser(where.id, 'exec')),
    },
    client: {
      findFirst: jest.fn(async () => CLIENT_ROW),
      findUnique: jest.fn(async () => CLIENT_ROW),
      findMany: jest.fn(async () => [CLIENT_ROW]),
    },
  };
  prisma.$transaction = jest.fn(async (fn: any) => fn(prisma));
  return prisma;
};

/** No User column beyond the label reaches the response, at any depth. */
const expectNoUserSecrets = (body: any) => {
  const json = JSON.stringify(body);
  expect(json).not.toContain(LEAK); // email, address, employee_code, password hash
  expect(json).not.toContain(SALARY);
  for (const key of [
    'salary_monthly',
    'employee_code',
    'last_login',
    'is_superuser',
    'joining_date',
    'role_id',
  ]) {
    expect(json).not.toContain(`"${key}"`);
  }
};

describe('SEO responses expose user labels only (Phase 5.1)', () => {
  it('the shared user select is id, name and username', () => {
    expect(SEO_USER_SELECT).toEqual({ id: true, name: true, username: true });
  });

  describe('SeoService', () => {
    let prisma: any;
    let service: SeoService;
    const CTX = {
      actorId: 10,
      actorUsername: 'manager',
      ipAddress: null,
      userAgent: null,
    };

    beforeEach(() => {
      prisma = buildPrisma();
      const key = nodeCrypto.randomBytes(32).toString('base64');
      const config: any = {
        get: (k: string) =>
          (
            ({
              CREDENTIAL_KEYS: `1:${key}`,
              CREDENTIAL_ACTIVE_KEY_VERSION: '1',
            }) as any
          )[k],
      };
      service = new SeoService(
        prisma,
        new CredentialCryptoService(config),
        new CredentialAuditService(prisma),
      );
    });

    it('website list (manager, executive and client views)', async () => {
      for (const viewer of [MANAGER, EXEC, CLIENT]) {
        const [site]: any[] = await service.getWebsites(viewer);
        expectNoUserSecrets(site);
        expect(site.assigned_executive).toEqual(label(20, 'exec'));
        expect(site.assigned_by).toEqual(label(10, 'manager'));
        // Phase 5.6 (LOW-A): the client label only, never its contact details
        expect(site.client).toEqual({ id: 1, name: 'Acme', company_name: 'Acme Ltd' });
        expect(site.client).not.toHaveProperty('email');
        expect(site.client).not.toHaveProperty('address');
        expect(site.assigned_executive_id).toBe(20); // scalar ids unchanged
      }
    });

    it('website detail', async () => {
      const site: any = await service.getWebsiteById(MANAGER, 3);
      expectNoUserSecrets(site);
      expect(site.assigned_executive).toEqual(label(20, 'exec'));
      expect(site.assigned_by).toEqual(label(10, 'manager'));
    });

    it('website create and update responses', async () => {
      const created: any = await service.createWebsite(MANAGER, {
        client: 1,
        website_name: 'acme.test',
        domain_url: 'https://acme.test',
        assigned_executive: 20,
      });
      const updated: any = await service.updateWebsite(MANAGER, 3, {
        notes: 'n',
      });
      for (const site of [created, updated]) {
        expectNoUserSecrets(site);
        expect(site.assigned_executive).toEqual(label(20, 'exec'));
        expect(site).not.toHaveProperty('assigned_by'); // these responses never included it
      }
    });

    it('daily logs: list (paged and all), detail, client view', async () => {
      const paged: any = await service.getDailyLogs(MANAGER, {});
      const all: any = await service.getDailyLogs(MANAGER, { all: 'true' });
      const detail: any = await service.getDailyLogById(MANAGER, 5);
      const clientView: any = await service.getDailyLogs(CLIENT, {
        all: 'true',
      });
      for (const log of [paged.results[0], all[0], detail, clientView[0]]) {
        expectNoUserSecrets(log);
        expect(log.created_by).toEqual(label(20, 'exec'));
        expect(log.updated_by).toEqual(label(10, 'manager'));
        expect(log.approved_by).toEqual(label(10, 'manager'));
        expect(log.rejected_by).toEqual(label(11, 'reviewer'));
        // Display labels and the id replacements are unchanged
        expect(log.executive).toBe(20);
        expect(log.website).toBe(3);
        expect(log.executive_name).toBe('exec name');
        expect(log.created_by_name).toBe('exec name');
        expect(log.approved_by_name).toBe('manager name');
        expect(log.rejected_by_name).toBe('reviewer name');
      }
    });

    it('daily logs: create, add-items and update responses', async () => {
      prisma.sEODailyWorkLog.findFirst.mockResolvedValue(null);
      const created: any = await service.createDailyLog(
        EXEC,
        { website: 3, log_date: '2026-12-01', items: [] },
        CTX,
      );
      const added: any = await service.addItemsToDailyLog(
        EXEC,
        { website: 3, log_date: '2026-12-02', items: [] },
        CTX,
      );
      prisma.rows.sEODailyWorkLog.status = 'draft';
      const updated: any = await service.updateDailyLog(EXEC, 5, {
        remarks: 'r',
      });
      for (const log of [created, added, updated]) {
        expectNoUserSecrets(log);
        expect(log.created_by).toEqual(label(20, 'exec'));
        expect(log.executive_name).toBe('exec name');
      }
    });

    it('monthly targets: list (manager and executive views) and create', async () => {
      // CLIENT users receive no targets at all since Phase 5.2 (staff-only feature)
      await expect(service.getMonthlyTargets(CLIENT)).resolves.toEqual([]);
      const [forManager]: any[] = await service.getMonthlyTargets(MANAGER);
      const [forExec]: any[] = await service.getMonthlyTargets(EXEC);
      const created: any = await service.createMonthlyTarget(MANAGER, {
        executive: 20,
        website: 3,
        month: '2026-12',
        activity_type: 2,
        target_count: 10,
      });
      for (const target of [forManager, forExec, created]) {
        expectNoUserSecrets(target);
        expect(target.executive).toEqual(label(20, 'exec'));
        expect(target.executive_name).toBe('exec name');
      }
    });

    it('reminders: list (executive and manager views), create and update', async () => {
      // CLIENT users receive no reminders at all since Phase 5.2 (staff-only feature)
      await expect(service.getReminders(CLIENT)).resolves.toEqual([]);
      const [forExec]: any[] = await service.getReminders(EXEC);
      const [forManager]: any[] = await service.getReminders(MANAGER);
      const created: any = await service.createReminder(MANAGER, {
        title: 't',
        website: 3,
        assigned_executive: 20,
        due_date: '2026-12-31',
      });
      for (const reminder of [forExec, forManager, created]) {
        expectNoUserSecrets(reminder);
        expect(reminder.assigned_executive).toEqual(label(20, 'exec'));
        expect(reminder.created_by).toEqual(label(10, 'manager'));
      }
      const updated: any = await service.updateReminder(EXEC, 8, {
        status: 'done',
      });
      expectNoUserSecrets(updated);
      expect(updated.assigned_executive).toEqual(label(20, 'exec'));
    });

    it('tasks: list, create and update responses', async () => {
      const list: any = await service.getTasks(MANAGER, {});
      const created: any = await service.createTask(MANAGER, {
        title: 't',
        website: 3,
        assigned_executive: 20,
        due_date: '2026-12-31',
      });
      for (const task of [list.results[0], created]) {
        expectNoUserSecrets(task);
        expect(task.assigned_executive).toEqual(label(20, 'exec'));
        expect(task.created_by).toEqual(label(10, 'manager'));
      }
      expect(list.results[0].assigned_executive_name).toBe('exec name');

      for (const viewer of [MANAGER, EXEC]) {
        const updated: any = await service.updateTask(viewer, 7, {
          status: 'in_progress',
        });
        expectNoUserSecrets(updated);
        expect(updated.assigned_executive).toEqual(label(20, 'exec'));
      }
      // Reassignment still names the new executive in the timeline
      await service.updateTask(MANAGER, 7, { assigned_executive: 21 });
      expect(prisma.sEOTaskTimeline.create).toHaveBeenLastCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            action: 'Task Reassigned',
            remarks: 'Reassigned to exec name',
          }),
        }),
      );
    });

    it('no query asks Prisma for a full user relation on a response path', async () => {
      const userRelations = [
        'executive',
        'assigned_executive',
        'assigned_by',
        'created_by',
        'updated_by',
        'approved_by',
        'rejected_by',
      ];
      await service.getWebsites(MANAGER);
      await service.getDailyLogs(MANAGER, { all: 'true' });
      await service.getMonthlyTargets(MANAGER);
      await service.getReminders(MANAGER);
      await service.getTasks(MANAGER, {});
      const calls = [
        'sEOWebsite',
        'sEODailyWorkLog',
        'sEOMonthlyTarget',
        'sEOReminder',
        'sEOTask',
      ].flatMap((m) => prisma[m].findMany.mock.calls);
      expect(calls.length).toBeGreaterThan(0);
      for (const [args] of calls) {
        for (const relation of userRelations) {
          if (args?.include?.[relation] !== undefined) {
            expect(args.include[relation]).toEqual({ select: SEO_USER_SELECT });
          }
        }
      }
    });
  });

  describe('SeoReportsService', () => {
    let prisma: any;
    let pdfService: any;
    let service: SeoReportsService;
    const ADMIN = { id: 1, role: { name: 'ADMIN' } };

    beforeEach(() => {
      prisma = buildPrisma();
      pdfService = { generateSeoReportPdf: jest.fn() };
      service = new SeoReportsService(prisma, pdfService);
    });

    const expectReportUsers = (report: any) => {
      expectNoUserSecrets(report);
      expect(report.created_by).toEqual(label(10, 'manager'));
      expect(report.approved_by).toEqual(label(11, 'reviewer'));
      expect(report.created_by_name).toBe('manager name');
      expect(report.approved_by_name).toBe('reviewer name');
      // Phase 5.6 (LOW-A): the client label only, never its contact details
      expect(report.client).toEqual({ id: 1, name: 'Acme', company_name: 'Acme Ltd' });
      expect(report.client).not.toHaveProperty('email');
      expect(report.client).not.toHaveProperty('address');
    };

    it('list and detail, staff and client (published report) views', async () => {
      for (const viewer of [ADMIN, CLIENT]) {
        const list: any = await service.findAll(viewer, {});
        expectReportUsers(list.results[0]);
        expectReportUsers(await service.findOne(9, viewer));
      }
    });

    it('create and update responses', async () => {
      prisma.sEOReport.findFirst.mockResolvedValue(null);
      const created: any = await service.create(ADMIN, {
        client_id: 1,
        website_id: 3,
        report_month: '2026-12',
        period_start_date: '2026-12-01',
        period_end_date: '2026-12-31',
      } as any);
      expectReportUsers(created);

      prisma.rows.sEOReport.status = 'draft';
      expectReportUsers(
        await service.update(9, ADMIN, { report_title: 'Renamed' } as any),
      );
    });

    it('the PDF payload carries user labels only', async () => {
      prisma.rows.sEOReport.status = 'approved';
      pdfService.generateSeoReportPdf.mockRejectedValue(
        new Error('stop before writing files'),
      );
      await expect(service.generatePdf(9, ADMIN)).rejects.toThrow(
        'stop before writing files',
      );
      expectReportUsers(pdfService.generateSeoReportPdf.mock.calls[0][0]);
    });

    it('formatReport reduces a full user row to the label and keeps absent or null relations as they are', () => {
      const formatted: any = service.formatReport({
        id: 9,
        created_by: fullUser(10, 'manager'),
        approved_by: null,
      });
      expectNoUserSecrets(formatted);
      expect(formatted.created_by).toEqual(label(10, 'manager'));
      expect(formatted.approved_by).toBeNull();
      expect(formatted.approved_by_name).toBe('');

      const bare: any = service.formatReport({ id: 9, status: 'generated' });
      expect(bare).not.toHaveProperty('created_by');
      expect(bare).not.toHaveProperty('approved_by');
      expect(bare.created_by_name).toBe('');
    });
  });
});
