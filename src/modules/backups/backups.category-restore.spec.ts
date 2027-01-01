import * as fs from 'fs';
import * as path from 'path';
import { Test } from '@nestjs/testing';
import { BadRequestException, InternalServerErrorException, Logger } from '@nestjs/common';
import { BackupStatus, BackupType, Prisma } from '@prisma/client';
import { BackupsService } from './backups.service';
import { PrismaService } from '../../core/prisma.service';
import { PdfService } from '../../core/pdf.service';
import { BackupCategory } from './enums/backup-category.enum';

/**
 * Category restore (P0 fix): only the selected categories' tables are written; users, roles,
 * departments and task_types never are; no password or "[REDACTED]" placeholder is ever written;
 * invalid selections fail before anything happens; partial failures report counts, not row values.
 * Filesystem and process access are stubbed: an in-memory backup, and any write fails the test.
 */
const CACHE = path.join(path.sep, 'virtual-backup-cache');

const MODELS = [
  'role', 'department', 'user', 'taskType', 'client', 'lead', 'leadAssignment', 'leadFollowup', 'portalUserAudit',
  'project', 'milestone', 'projectMember', 'projectActivityLog', 'task', 'taskAssignment', 'taskProgress', 'taskFile',
  'taskReview', 'taskComment', 'invoice', 'invoiceItem', 'invoicePayment', 'proposal', 'proposalItem', 'employee', 'hRDocument',
  'proposalTemplate', 'proposalTemplateVersion', 'holiday', 'leaveRequest', 'leaveRequestHistory',
] as const;
const NEVER_RESTORED = ['role', 'user', 'department', 'taskType'] as const;

const FINANCE_TABLES = [
  'invoices', 'invoice_items', 'invoice_payments', 'proposal_templates', 'proposal_template_versions', 'proposals', 'proposal_items',
];
const CLIENTS_TABLES = ['clients', 'leads', 'lead_assignments', 'lead_followups', 'portal_user_audit'];
const OPERATIONS_TABLES = [
  'projects', 'milestones', 'project_members', 'project_activity_logs', 'tasks',
  'task_assignments', 'task_progress', 'task_files', 'task_reviews', 'task_comments',
];
const HR_TABLES = ['employees', 'hr_documents', 'holidays', 'leave_requests', 'leave_request_history'];

const delegate = () => ({
  findUnique: jest.fn().mockResolvedValue(null),
  create: jest.fn().mockResolvedValue({}),
  update: jest.fn().mockResolvedValue({}),
  upsert: jest.fn().mockResolvedValue({}),
  updateMany: jest.fn().mockResolvedValue({}),
  createMany: jest.fn().mockResolvedValue({}),
  deleteMany: jest.fn().mockResolvedValue({}),
  delete: jest.fn().mockResolvedValue({}),
});

const fullBackup = { id: 1, filename: 'full.zip', backup_type: BackupType.FULL_SYSTEM, selected_categories: null, status: BackupStatus.COMPLETED };
const financeBackup = { id: 2, filename: 'cat.zip', backup_type: BackupType.CATEGORY, selected_categories: ['FINANCE', 'DOCUMENTS'], status: BackupStatus.COMPLETED };

describe('BackupsService category restore', () => {
  let service: BackupsService;
  let prisma: any;
  let snapshot: Record<string, unknown>;
  let warn: jest.SpyInstance;

  /** Every write-capable call on any delegate. */
  const writesTo = (model: string) =>
    ['create', 'update', 'upsert', 'updateMany', 'createMany', 'deleteMany', 'delete'].flatMap((m) => prisma[model][m].mock.calls);
  const allWriteData = () => MODELS.flatMap((m) => writesTo(m)).map(([args]) => args?.data);

  const restore = (record: any, dto: any) => {
    prisma.backupRecord.findUnique.mockImplementation(async ({ where }: any) =>
      where.id === 100 ? { id: 100, filename: 'pre.zip', status: BackupStatus.COMPLETED } : record,
    );
    return service.executeRestore(record.id, { id: 1, username: 'admin', is_superuser: true }, {
      restoreMode: 'CATEGORY',
      conflictStrategy: 'UPSERT',
      confirmationCode: `RESTORE DATABASE ${record.id}`,
      ...dto,
    });
  };

  beforeEach(async () => {
    // Constructor creates storage directories: not in tests
    jest.spyOn(BackupsService.prototype as any, 'ensureDirectoryExists').mockImplementation(() => undefined);
    prisma = { backupRecord: { findUnique: jest.fn(), findFirst: jest.fn().mockResolvedValue(null) } };
    for (const model of MODELS) prisma[model] = delegate();

    const moduleRef = await Test.createTestingModule({
      providers: [
        BackupsService,
        { provide: PrismaService, useValue: prisma },
        { provide: PdfService, useValue: {} },
      ],
    }).compile();
    service = moduleRef.get(BackupsService);

    // In-memory extracted backup (manifest v2 + data/<table>.json)
    snapshot = {
      'manifest.json': { manifest_version: '2.0' },
      'data/invoices.json': [{ id: 1, client_id: 5, total: 100, client: { id: 5 } }, { id: 2, client_id: 5, total: 200 }],
      'data/invoice_items.json': [{ id: 1, invoice_id: 1 }],
      'data/clients.json': [{ id: 5, name: 'Client' }],
      'data/projects.json': [{ id: 7, name: 'Project' }],
      'data/employees.json': [{ id: 3, user_id: 9 }],
      'data/users.json': [{ id: 9, username: 'u', password: '[REDACTED]', role_id: 2 }],
      'data/roles.json': [{ id: 2, name: 'ADMIN', permissions: ['MANAGE_CREDENTIALS', 'REVEAL_CREDENTIALS'] }],
      'data/departments.json': [{ id: 4, name: 'Dept' }],
      'data/task_types.json': [{ id: 6, name: 'Type' }],
    };
    const virtual = (p: fs.PathLike) => {
      const rel = path.relative(CACHE, String(p));
      return rel.startsWith('..') || path.isAbsolute(rel) ? undefined : rel.split(path.sep).join('/');
    };
    const realExists = fs.existsSync;
    const realRead = fs.readFileSync;
    const realReaddir = fs.readdirSync;
    jest.spyOn(fs, 'existsSync').mockImplementation((p: any) => {
      const rel = virtual(p);
      if (rel === undefined) return realExists(p);
      return rel === '' || rel === 'data' || rel in snapshot;
    });
    jest.spyOn(fs, 'readFileSync').mockImplementation(((p: any, ...rest: any[]) => {
      const rel = virtual(p);
      if (rel === undefined) return (realRead as any)(p, ...rest);
      const value = snapshot[rel];
      return typeof value === 'string' ? value : JSON.stringify(value);
    }) as any);
    jest.spyOn(fs, 'readdirSync').mockImplementation(((p: any, ...rest: any[]) => {
      const rel = virtual(p);
      if (rel === undefined) return (realReaddir as any)(p, ...rest);
      return Object.keys(snapshot).filter((k) => k.startsWith('data/')).map((k) => k.slice(5));
    }) as any);
    for (const write of ['writeFileSync', 'copyFileSync', 'mkdirSync', 'rmSync', 'unlinkSync'] as const) {
      jest.spyOn(fs, write).mockImplementation(() => {
        throw new Error(`unexpected filesystem write: ${write}`);
      });
    }

    jest.spyOn(service as any, 'ensureExtractedCache').mockResolvedValue(CACHE);
    jest.spyOn(service as any, 'restoreMediaFiles').mockResolvedValue(undefined);
    jest.spyOn(service as any, 'runFullSqlRestore').mockRejectedValue(new Error('full SQL restore must not run'));
    // users/roles are never written by a category restore, so user_roles is never reconciled either
    jest.spyOn(service as any, 'reconcileUserRolesAfterFullRestore').mockRejectedValue(new Error('user_roles reconciliation must not run'));
    jest.spyOn(service, 'generateBackup').mockResolvedValue({ id: 100, status: BackupStatus.PENDING } as any);
    // The safety-backup poll waits 1 s per check
    jest.spyOn(global, 'setTimeout').mockImplementation(((fn: () => void) => {
      fn();
      return 0;
    }) as any);
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  describe('category selection', () => {
    it('maps each category to exactly its own tables, in restore order, never users/roles/departments/task_types', () => {
      const resolve = (categories: string[]) => (service as any).resolveCategoryRestore(fullBackup, categories);
      expect(resolve(['FINANCE']).tables).toEqual(FINANCE_TABLES);
      expect(resolve(['CLIENTS']).tables).toEqual(CLIENTS_TABLES);
      expect(resolve(['OPERATIONS']).tables).toEqual(OPERATIONS_TABLES);
      expect(resolve(['HR']).tables).toEqual(HR_TABLES);
      expect(resolve(['DOCUMENTS']).tables).toEqual([]);
      const all = resolve(['HR', 'FINANCE', 'OPERATIONS', 'CLIENTS', 'DOCUMENTS', 'HR']);
      expect(all.categories).toEqual(['HR', 'FINANCE', 'OPERATIONS', 'CLIENTS', 'DOCUMENTS']);
      expect(all.tables).toEqual([...CLIENTS_TABLES, ...OPERATIONS_TABLES, ...FINANCE_TABLES, ...HR_TABLES]);
      for (const table of ['users', 'roles', 'departments', 'task_types']) expect(all.tables).not.toContain(table);
    });

    it('restores only the selected tables; unselected tables in the backup are never touched', async () => {
      const result = await restore(fullBackup, { categories: [BackupCategory.FINANCE] });

      expect(result).toMatchObject({ selected_categories: ['FINANCE'], restored_tables: ['invoices', 'invoice_items'], attempted: 3, restored: 3, failed: 0 });
      expect(prisma.invoice.create).toHaveBeenCalledTimes(2);
      expect(prisma.invoiceItem.create).toHaveBeenCalledTimes(1);
      const finance = ['invoice', 'invoiceItem', 'invoicePayment', 'proposal', 'proposalItem', 'proposalTemplate', 'proposalTemplateVersion'];
      for (const model of MODELS.filter((m) => !finance.includes(m))) {
        expect(prisma[model].findUnique).not.toHaveBeenCalled();
        expect(writesTo(model)).toEqual([]);
      }
      expect((service as any).runFullSqlRestore).not.toHaveBeenCalled();
      expect((service as any).reconcileUserRolesAfterFullRestore).not.toHaveBeenCalled();
      expect(result.user_roles_reconciliation).toBeUndefined();
    });

    it('restores several selected categories and nothing else', async () => {
      const result = await restore(fullBackup, { categories: [BackupCategory.HR, BackupCategory.CLIENTS] });

      expect(result.restored_tables).toEqual(['clients', 'employees']);
      expect(prisma.client.create).toHaveBeenCalledTimes(1);
      expect(prisma.employee.create).toHaveBeenCalledTimes(1);
      expect(writesTo('invoice')).toEqual([]);
      expect(writesTo('project')).toEqual([]);
    });

    it('DOCUMENTS alone writes no table', async () => {
      const result = await restore(fullBackup, { categories: [BackupCategory.DOCUMENTS] });
      expect(result).toMatchObject({ restored_tables: [], attempted: 0, restored: 0 });
      expect(allWriteData()).toEqual([]);
    });

    it.each([
      ['missing', undefined, /Select at least one category/],
      ['empty', [], /Select at least one category/],
      ['not an array', 'FINANCE', /Select at least one category/],
      ['unknown value', ['PAYROLL'], /Invalid category/],
      ['non-string value', [42], /Invalid category/],
      ['CUSTOM (nothing to restore)', ['CUSTOM'], /CUSTOM category cannot be restored/],
    ])('rejects a %s selection before the safety backup or any write', async (_label, categories, message) => {
      await expect(restore(fullBackup, { categories })).rejects.toThrow(BadRequestException);
      await expect(restore(fullBackup, { categories })).rejects.toThrow(message);
      expect(service.generateBackup).not.toHaveBeenCalled();
      expect(allWriteData()).toEqual([]);
    });

    it('rejects categories a category backup does not contain (no fallback to the backup categories)', async () => {
      await expect(restore(financeBackup, { categories: [BackupCategory.FINANCE, BackupCategory.HR] })).rejects.toThrow(
        'Backup #2 does not contain: HR. It contains: FINANCE, DOCUMENTS.',
      );
      await expect(restore(financeBackup, { categories: undefined })).rejects.toThrow(/Select at least one category/);
      expect(service.generateBackup).not.toHaveBeenCalled();
      expect(allWriteData()).toEqual([]);

      await expect(restore(financeBackup, { categories: [BackupCategory.FINANCE] })).resolves.toMatchObject({ restored: 3 });
    });

    it('does not echo an invalid category value back', async () => {
      const error = await restore(fullBackup, { categories: ['<script>x</script>'] }).catch((e) => e);
      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.message).not.toContain('<script>');
    });
  });

  describe('passwords, users and roles', () => {
    it('never writes users or roles, even when selected categories reference them and the backup contains them', async () => {
      await restore(fullBackup, { categories: [BackupCategory.HR, BackupCategory.OPERATIONS, BackupCategory.CLIENTS, BackupCategory.FINANCE] });

      for (const model of NEVER_RESTORED) {
        expect(prisma[model].findUnique).not.toHaveBeenCalled();
        expect(writesTo(model)).toEqual([]);
      }
    });

    it('never writes a password field or the [REDACTED] placeholder (create and update)', async () => {
      snapshot['data/clients.json'] = [
        { id: 5, name: 'Existing', password: '[REDACTED]', notes: '[REDACTED]' },
        { id: 6, name: 'New', password: '$2b$10$snapshot-hash-must-not-be-written' },
      ];
      prisma.client.findUnique.mockImplementation(async ({ where }: any) => (where.id === 5 ? { id: 5 } : null));

      await restore(fullBackup, { categories: [BackupCategory.CLIENTS] });

      expect(prisma.client.update).toHaveBeenCalledWith({ where: { id: 5 }, data: { id: 5, name: 'Existing' } });
      expect(prisma.client.create).toHaveBeenCalledWith({ data: { id: 6, name: 'New' } });
      for (const data of allWriteData()) {
        expect(data).not.toHaveProperty('password');
        expect(JSON.stringify(data)).not.toContain('[REDACTED]');
      }
    });

    it('keeps the existing strategies: UPSERT updates existing rows, SKIP_EXISTING leaves them; missing rows are created', async () => {
      prisma.invoice.findUnique.mockImplementation(async ({ where }: any) => (where.id === 1 ? { id: 1 } : null));

      const skipped = await restore(fullBackup, { categories: [BackupCategory.FINANCE], conflictStrategy: 'SKIP_EXISTING' });
      expect(skipped).toMatchObject({ attempted: 3, restored: 2, skipped: 1 });
      expect(prisma.invoice.update).not.toHaveBeenCalled();
      expect(prisma.invoice.create).toHaveBeenCalledWith({ data: { id: 2, client_id: 5, total: 200 } });

      prisma.invoice.create.mockClear();
      const upserted = await restore(fullBackup, { categories: [BackupCategory.FINANCE], conflictStrategy: 'UPSERT' });
      expect(upserted).toMatchObject({ attempted: 3, restored: 3, skipped: 0 });
      // Relation objects are stripped, as before
      expect(prisma.invoice.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { id: 1, client_id: 5, total: 100 } });
    });
  });

  describe('proposal templates (FINANCE)', () => {
    const SHA_A = 'a'.repeat(64);
    const SHA_B = 'b'.repeat(64);
    const template = (over: Record<string, unknown> = {}) => ({
      id: 4,
      name: '2026-01 SEO / AEO / GEO',
      service_key: 'seo-aeo-geo',
      description: null,
      crm_services: ['SEO'],
      is_active: true,
      archived_at: null,
      draft_content: null,
      draft_revision: 3,
      draft_updated_at: '2026-12-01T10:00:00.000Z',
      draft_updated_by_id: 9,
      created_by_id: 77,
      created_at: '2026-11-01T10:00:00.000Z',
      updated_at: '2026-12-01T10:00:00.000Z',
      ...over,
    });
    const version = (id: number, sha: string, over: Record<string, unknown> = {}) => ({
      id,
      template_id: 4,
      version_number: id,
      schema_version: 1,
      content: { sections: ['cover', 'b_intro'], blocks: { b_intro: { type: 'TEXT', title: 'Intro', data: { text: 'Hi' } } } },
      content_sha256: sha,
      change_notes: '2026-12-01 first release',
      published_by_id: 77,
      published_at: '2026-12-01T10:00:00.000Z',
      ...over,
    });

    beforeEach(() => {
      // Users 9 exists in the target database, 77 does not
      prisma.user.findUnique.mockImplementation(async ({ where }: any) => (where.id === 9 ? { id: 9 } : null));
    });

    it('restores templates before versions, keeps text that looks like a date, writes JSON null as DB NULL and clears missing authors', async () => {
      snapshot['data/proposal_templates.json'] = [template()];
      snapshot['data/proposal_template_versions.json'] = [version(1, SHA_A)];

      const result = await restore(fullBackup, { categories: [BackupCategory.FINANCE] });

      expect(result.restored_tables).toEqual(['invoices', 'invoice_items', 'proposal_templates', 'proposal_template_versions']);
      const templateData = prisma.proposalTemplate.create.mock.calls[0][0].data;
      expect(templateData.name).toBe('2026-01 SEO / AEO / GEO');
      expect(templateData.draft_content).toBe(Prisma.DbNull);
      expect(templateData.crm_services).toEqual(['SEO']);
      expect(templateData.draft_updated_by_id).toBe(9);
      expect(templateData.created_by_id).toBeNull();
      expect(templateData.created_at).toBeInstanceOf(Date);
      const versionData = prisma.proposalTemplateVersion.create.mock.calls[0][0].data;
      expect(versionData).toMatchObject({ id: 1, template_id: 4, content_sha256: SHA_A, change_notes: '2026-12-01 first release', published_by_id: null });
      expect(versionData.published_at).toBeInstanceOf(Date);
      for (const model of NEVER_RESTORED) expect(writesTo(model)).toEqual([]);
    });

    it('never overwrites an existing version, even with UPSERT; a different hash is reported by id only and skipped', async () => {
      snapshot['data/proposal_templates.json'] = [template()];
      snapshot['data/proposal_template_versions.json'] = [version(1, SHA_A), version(2, SHA_B), version(3, SHA_A)];
      prisma.proposalTemplate.findUnique.mockResolvedValue({ id: 4 });
      prisma.proposalTemplateVersion.findUnique.mockImplementation(async ({ where }: any) =>
        where.id === 1 ? { id: 1, content_sha256: SHA_A } : where.id === 2 ? { id: 2, content_sha256: SHA_A } : null,
      );

      const result = await restore(fullBackup, { categories: [BackupCategory.FINANCE], conflictStrategy: 'UPSERT' });

      expect(prisma.proposalTemplate.update).toHaveBeenCalledTimes(1); // templates follow the strategy
      expect(prisma.proposalTemplateVersion.update).not.toHaveBeenCalled();
      expect(prisma.proposalTemplateVersion.upsert).not.toHaveBeenCalled();
      expect(prisma.proposalTemplateVersion.create).toHaveBeenCalledTimes(1);
      expect(prisma.proposalTemplateVersion.create.mock.calls[0][0].data.id).toBe(3);
      expect(result).toMatchObject({ skipped: 2, failed: 0 });
      const logged = warn.mock.calls.map((c) => String(c[0])).join('\n');
      expect(logged).toContain('proposal_template_versions row #2 differs from the existing version');
      expect(logged).not.toContain(SHA_B);
    });

    it('SKIP_EXISTING leaves an existing template untouched', async () => {
      snapshot['data/proposal_templates.json'] = [template()];
      prisma.proposalTemplate.findUnique.mockResolvedValue({ id: 4 });
      await restore(fullBackup, { categories: [BackupCategory.FINANCE], conflictStrategy: 'SKIP_EXISTING' });
      expect(writesTo('proposalTemplate')).toEqual([]);
    });

    it('other categories never touch the template tables', async () => {
      snapshot['data/proposal_templates.json'] = [template()];
      snapshot['data/proposal_template_versions.json'] = [version(1, SHA_A)];
      await restore(fullBackup, { categories: [BackupCategory.CLIENTS, BackupCategory.HR, BackupCategory.OPERATIONS] });
      expect(writesTo('proposalTemplate')).toEqual([]);
      expect(writesTo('proposalTemplateVersion')).toEqual([]);
    });
  });

  describe('holidays (HR)', () => {
    const holiday = (over: Record<string, unknown> = {}) => ({
      id: 21,
      holiday_date: '2027-01-26T00:00:00.000Z',
      active_date: '2027-01-26T00:00:00.000Z',
      name: 'Republic Day',
      description: '2027-01-26 national holiday',
      created_by_id: 9,
      updated_by_id: 77,
      created_at: '2026-12-01T10:00:00.000Z',
      updated_at: '2026-12-02T10:00:00.000Z',
      deleted_at: null,
      created_by: { id: 9, name: 'Relation objects are not columns' },
      ...over,
    });

    beforeEach(() => {
      // User 9 exists in the target database, 77 does not
      prisma.user.findUnique.mockImplementation(async ({ where }: any) => (where.id === 9 ? { id: 9 } : null));
    });

    it('restores active and soft-deleted holidays after employees and HR documents, own columns only, missing users cleared', async () => {
      snapshot['data/hr_documents.json'] = [{ id: 1, employee_id: 3 }];
      snapshot['data/holidays.json'] = [
        holiday(),
        holiday({ id: 22, active_date: null, deleted_at: '2026-12-20T05:00:00.000Z', created_by_id: 77, updated_by_id: 9 }),
      ];

      const result = await restore(fullBackup, { categories: [BackupCategory.HR] });

      expect(result.restored_tables).toEqual(['employees', 'hr_documents', 'holidays']);
      expect(result).toMatchObject({ failed: 0 });
      expect(prisma.holiday.create).toHaveBeenCalledTimes(2);
      const active = prisma.holiday.create.mock.calls[0][0].data;
      expect(Object.keys(active).sort()).toEqual(
        ['active_date', 'created_at', 'created_by_id', 'deleted_at', 'description', 'holiday_date', 'id', 'name', 'updated_at', 'updated_by_id'],
      );
      expect(active).toMatchObject({ id: 21, name: 'Republic Day', created_by_id: 9, updated_by_id: null, deleted_at: null });
      // Text that looks like a date stays text; date columns become dates
      expect(active.description).toBe('2027-01-26 national holiday');
      expect(active.holiday_date).toEqual(new Date('2027-01-26T00:00:00.000Z'));
      expect(active.active_date).toEqual(new Date('2027-01-26T00:00:00.000Z'));
      const deleted = prisma.holiday.create.mock.calls[1][0].data;
      expect(deleted).toMatchObject({ id: 22, active_date: null, created_by_id: null, updated_by_id: 9 });
      expect(deleted.deleted_at).toEqual(new Date('2026-12-20T05:00:00.000Z'));
      for (const model of NEVER_RESTORED) expect(writesTo(model)).toEqual([]);
    });

    it('follows the conflict strategy for an existing holiday', async () => {
      snapshot['data/holidays.json'] = [holiday()];
      prisma.holiday.findUnique.mockResolvedValue({ id: 21 });

      await restore(fullBackup, { categories: [BackupCategory.HR], conflictStrategy: 'SKIP_EXISTING' });
      expect(writesTo('holiday')).toEqual([]);

      await restore(fullBackup, { categories: [BackupCategory.HR], conflictStrategy: 'UPSERT' });
      expect(prisma.holiday.update).toHaveBeenCalledTimes(1);
      expect(prisma.holiday.update.mock.calls[0][0].where).toEqual({ id: 21 });
    });

    it('reports a row refused by the unique active date by id and error code only', async () => {
      snapshot['data/holidays.json'] = [holiday()];
      prisma.holiday.create.mockRejectedValue(Object.assign(new Error('Duplicate entry 2027-01-26 Republic Day'), { code: 'P2002' }));

      const error = await restore(fullBackup, { categories: [BackupCategory.HR] }).catch((e) => e);

      expect(error).toBeInstanceOf(InternalServerErrorException);
      expect(error.message).toContain('holidays: 1');
      const logged = warn.mock.calls.map((c) => String(c[0])).join('\n');
      expect(logged).toContain('holidays row #21 failed (P2002)');
      expect(logged).not.toContain('Republic Day');
    });

    it('other categories never touch holidays', async () => {
      snapshot['data/holidays.json'] = [holiday()];
      await restore(fullBackup, { categories: [BackupCategory.CLIENTS, BackupCategory.FINANCE, BackupCategory.OPERATIONS] });
      expect(prisma.holiday.findUnique).not.toHaveBeenCalled();
      expect(writesTo('holiday')).toEqual([]);
    });
  });

  describe('leave (HR)', () => {
    const leave = (over: Record<string, unknown> = {}) => ({
      id: 31,
      user_id: 9,
      start_date: '2027-02-01T00:00:00.000Z',
      end_date: '2027-02-02T00:00:00.000Z',
      day_type: 'FULL',
      days: '2',
      reason: '2027-02-01 family function',
      status: 'APPROVED',
      source: 'DESKTOP_TRACKER',
      review_note: 'ok',
      reviewed_by_id: 77,
      reviewed_at: '2026-12-30T10:00:00.000Z',
      created_by_id: 9,
      created_at: '2026-12-29T10:00:00.000Z',
      updated_at: '2026-12-30T10:00:00.000Z',
      user: { id: 9, name: 'Relation objects are not columns' },
      ...over,
    });
    const history = (over: Record<string, unknown> = {}) => ({
      id: 41,
      leave_request_id: 31,
      from_status: null,
      to_status: 'PENDING',
      actor_id: 9,
      note: null,
      created_at: '2026-12-29T10:00:00.000Z',
      ...over,
    });

    beforeEach(() => {
      // User 9 exists in the target database, 77 does not
      prisma.user.findUnique.mockImplementation(async ({ where }: any) => (where.id === 9 ? { id: 9 } : null));
    });

    it('restores requests then their history after holidays, own columns only, missing reviewers and actors cleared', async () => {
      snapshot['data/holidays.json'] = [];
      snapshot['data/leave_requests.json'] = [leave()];
      snapshot['data/leave_request_history.json'] = [history(), history({ id: 42, from_status: 'PENDING', to_status: 'APPROVED', actor_id: 77, note: 'ok' })];

      const result = await restore(fullBackup, { categories: [BackupCategory.HR] });

      expect(result.restored_tables).toEqual(['employees', 'holidays', 'leave_requests', 'leave_request_history']);
      expect(result).toMatchObject({ failed: 0 });
      const req = prisma.leaveRequest.create.mock.calls[0][0].data;
      expect(Object.keys(req).sort()).toEqual([
        'created_at', 'created_by_id', 'day_type', 'days', 'end_date', 'id', 'reason', 'review_note', 'reviewed_at',
        'reviewed_by_id', 'source', 'start_date', 'status', 'updated_at', 'user_id',
      ]);
      // The employee is kept; the reviewer missing in the target is cleared; text that looks like a date stays text
      expect(req).toMatchObject({ id: 31, user_id: 9, reviewed_by_id: null, created_by_id: 9, status: 'APPROVED', days: '2' });
      expect(req.reason).toBe('2027-02-01 family function');
      expect(req.start_date).toEqual(new Date('2027-02-01T00:00:00.000Z'));
      expect(req.reviewed_at).toEqual(new Date('2026-12-30T10:00:00.000Z'));
      const [first, second] = prisma.leaveRequestHistory.create.mock.calls.map((c: any) => c[0].data);
      expect(first).toMatchObject({ id: 41, leave_request_id: 31, from_status: null, to_status: 'PENDING', actor_id: 9 });
      expect(second).toMatchObject({ id: 42, from_status: 'PENDING', to_status: 'APPROVED', actor_id: null, note: 'ok' });
      expect(second.created_at).toEqual(new Date('2026-12-29T10:00:00.000Z'));
      // Requests are written before their history
      expect(prisma.leaveRequest.create.mock.invocationCallOrder[0]).toBeLessThan(prisma.leaveRequestHistory.create.mock.invocationCallOrder[0]);
      for (const model of NEVER_RESTORED) expect(writesTo(model)).toEqual([]);
    });

    it('reports a request whose employee is missing in the target (failed row, no values logged)', async () => {
      snapshot['data/leave_requests.json'] = [leave({ user_id: 77 })];
      prisma.leaveRequest.create.mockRejectedValue(Object.assign(new Error('Foreign key family function'), { code: 'P2003' }));

      const error = await restore(fullBackup, { categories: [BackupCategory.HR] }).catch((e) => e);

      expect(error).toBeInstanceOf(InternalServerErrorException);
      expect(error.message).toContain('leave_requests: 1');
      // user_id is required: never cleared
      expect(prisma.leaveRequest.create.mock.calls[0][0].data.user_id).toBe(77);
      const logged = warn.mock.calls.map((c) => String(c[0])).join('\n');
      expect(logged).toContain('leave_requests row #31 failed (P2003)');
      expect(logged).not.toContain('family function');
    });

    it('other categories never touch leave', async () => {
      snapshot['data/leave_requests.json'] = [leave()];
      snapshot['data/leave_request_history.json'] = [history()];
      await restore(fullBackup, { categories: [BackupCategory.CLIENTS, BackupCategory.FINANCE, BackupCategory.OPERATIONS] });
      expect(writesTo('leaveRequest')).toEqual([]);
      expect(writesTo('leaveRequestHistory')).toEqual([]);
    });
  });

  describe('partial failures', () => {
    const SECRET_ROW_VALUE = 'row-value-4111-1111-1111-1111';

    it('reports exact counts per table without database messages or row values, and does not roll back', async () => {
      prisma.invoice.create.mockImplementation(async ({ data }: any) => {
        if (data.id === 2) {
          throw Object.assign(new Error(`Foreign key constraint failed on the field: \`client_id\` value ${SECRET_ROW_VALUE}`), { code: 'P2003' });
        }
        return {};
      });

      const error = await restore(fullBackup, { categories: [BackupCategory.FINANCE] }).catch((e) => e);

      expect(error).toBeInstanceOf(InternalServerErrorException);
      expect(error.message).toContain('Category restore partially failed: 1 of 3 record(s) could not be restored (invoices: 1)');
      expect(error.message).toContain('2 record(s) were restored and 0 skipped; restored records were not rolled back.');
      expect(error.message).toContain('pre-restore safety backup (#100)');
      expect(error.message).not.toContain(SECRET_ROW_VALUE);
      expect(error.message).not.toContain('Foreign key');
      const logged = warn.mock.calls.map((c) => String(c[0])).join('\n');
      expect(logged).toContain('invoices row #2 failed (P2003)');
      expect(logged).not.toContain(SECRET_ROW_VALUE);
    });

    it('reports an unreadable snapshot file instead of silently skipping it', async () => {
      snapshot['data/invoice_items.json'] = '{not json';

      const error = await restore(fullBackup, { categories: [BackupCategory.FINANCE] }).catch((e) => e);

      expect(error).toBeInstanceOf(InternalServerErrorException);
      expect(error.message).toContain('unreadable snapshot file(s): invoice_items');
      expect(error.message).toContain('2 record(s) were restored');
      expect(prisma.invoiceItem.create).not.toHaveBeenCalled();
    });
  });

  describe('previewRestore', () => {
    it('lists only the selected categories\' tables and their record counts', async () => {
      prisma.backupRecord.findUnique.mockResolvedValue(fullBackup);
      const preview = await service.previewRestore(1, { restoreMode: 'CATEGORY', categories: [BackupCategory.FINANCE] });
      expect(preview.tables_affected.sort()).toEqual(['invoice_items', 'invoices']);
      expect(preview.total_records_in_snapshot).toBe(3);
      expect(preview.selected_categories).toEqual(['FINANCE']);
    });

    it('rejects an invalid selection', async () => {
      prisma.backupRecord.findUnique.mockResolvedValue(financeBackup);
      await expect(service.previewRestore(2, { restoreMode: 'CATEGORY', categories: [] })).rejects.toThrow(BadRequestException);
      await expect(service.previewRestore(2, { restoreMode: 'CATEGORY', categories: [BackupCategory.HR] })).rejects.toThrow(BadRequestException);
    });

    it('FULL preview is unchanged and still lists every table', async () => {
      prisma.backupRecord.findUnique.mockResolvedValue(fullBackup);
      const preview = await service.previewRestore(1, { restoreMode: 'FULL' });
      expect(preview.tables_affected).toEqual(expect.arrayContaining(['users', 'roles', 'invoices', 'clients']));
    });
  });
});
