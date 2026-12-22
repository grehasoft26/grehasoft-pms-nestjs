import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { BackupStatus } from '@prisma/client';
import { BackupsService } from './backups.service';
import { PrismaService } from '../../core/prisma.service';
import { PdfService } from '../../core/pdf.service';

/**
 * Multi-role backups: FULL restores reconcile user_roles with the restored users.
 * - an older dump (no user_roles) rebuilds every row from users.role_id: no stale row survives;
 * - a newer dump keeps its own rows, minus rows whose user/role is missing, plus missing primary rows.
 * The SQL itself is verified against a real local database separately; here: format detection, the
 * statements chosen for each format, ordering inside executeRestore, and the reported result.
 */
describe('BackupsService: user_roles on FULL restore', () => {
  let service: BackupsService;
  let tmp: string;
  let statements: string[];
  let tx: any;
  const prisma: any = { $transaction: jest.fn(), backupRecord: { findUnique: jest.fn(), findFirst: jest.fn() } };

  const OLD_DUMP = [
    'DROP TABLE IF EXISTS `users`;',
    'CREATE TABLE `users` (',
    '  `id` int(11) NOT NULL AUTO_INCREMENT,',
    '  `role_id` int(11) DEFAULT NULL',
    ');',
    'CREATE TABLE `user_roles_archive` (', // a look-alike name must not count
    '  `id` int(11) NOT NULL',
    ');',
    '-- CREATE TABLE `user_roles` ( (commented out, not at line start of a statement)',
  ].join('\n');
  const NEW_DUMP = `${OLD_DUMP}\nDROP TABLE IF EXISTS \`user_roles\`;\nCREATE TABLE \`user_roles\` (\n  \`id\` int(11) NOT NULL\n);\n`;

  const writeDump = (content: string) => {
    const dir = fs.mkdtempSync(path.join(tmp, 'cache-'));
    fs.mkdirSync(path.join(dir, 'database'));
    fs.writeFileSync(path.join(dir, 'database', 'database.sql'), content, 'utf8');
    return dir;
  };

  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'user-roles-restore-'));
  });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  beforeEach(async () => {
    jest.clearAllMocks();
    statements = [];
    tx = {
      // Tagged templates: record the SQL text; return affected-row counts in call order
      $executeRaw: jest.fn(async (strings: TemplateStringsArray) => {
        statements.push(strings.join('?').replace(/\s+/g, ' ').trim());
        return statements.length === 1 ? 4 : 2;
      }),
      $queryRaw: jest.fn(async () => [{ n: BigInt(1) }]),
    };
    prisma.$transaction.mockImplementation(async (cb: any) => cb(tx));
    const module = await Test.createTestingModule({
      providers: [BackupsService, { provide: PrismaService, useValue: prisma }, { provide: PdfService, useValue: {} }],
    }).compile();
    service = module.get(BackupsService);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  describe('dump format detection', () => {
    it('finds CREATE TABLE `user_roles` only at the start of a line, and not look-alike names', async () => {
      const oldDir = writeDump(OLD_DUMP);
      const newDir = writeDump(NEW_DUMP);
      await expect((service as any).sqlDumpDefinesTable(path.join(oldDir, 'database', 'database.sql'), 'user_roles')).resolves.toBe(false);
      await expect((service as any).sqlDumpDefinesTable(path.join(newDir, 'database', 'database.sql'), 'user_roles')).resolves.toBe(true);
      await expect((service as any).sqlDumpDefinesTable(path.join(oldDir, 'database', 'database.sql'), 'users')).resolves.toBe(true);
    });
  });

  describe('reconciliation SQL', () => {
    it('older dump: deletes EVERY user_roles row, then rebuilds one row per user from users.role_id (existing roles only)', async () => {
      const dir = writeDump(OLD_DUMP);
      const result = await (service as any).reconcileUserRolesAfterFullRestore(path.join(dir, 'database', 'database.sql'));

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(statements[0]).toBe('DELETE FROM user_roles');
      expect(statements[1]).toMatch(/^INSERT INTO user_roles \(user_id, role_id, created_at\) SELECT u\.id, u\.role_id/);
      expect(statements[1]).toContain('JOIN roles r ON r.id = u.role_id');
      expect(statements[1]).toContain('NOT EXISTS');
      expect(result).toEqual({ source: 'rebuilt_from_primary_role', removed_rows: 4, inserted_primary_rows: 2, users_with_missing_primary_role: 1 });
    });

    it("newer dump: keeps the backup's rows, removing only rows whose user or role does not exist, then adds missing primary rows", async () => {
      const dir = writeDump(NEW_DUMP);
      const result = await (service as any).reconcileUserRolesAfterFullRestore(path.join(dir, 'database', 'database.sql'));

      expect(statements[0]).toMatch(/^DELETE ur FROM user_roles ur LEFT JOIN users u ON u\.id = ur\.user_id LEFT JOIN roles r ON r\.id = ur\.role_id WHERE u\.id IS NULL OR r\.id IS NULL$/);
      expect(statements[1]).toMatch(/^INSERT INTO user_roles/);
      expect(result).toEqual({ source: 'backup', removed_rows: 4, inserted_primary_rows: 2, users_with_missing_primary_role: 1 });
    });

    it('a failure inside the transaction propagates (nothing is reported as reconciled)', async () => {
      tx.$executeRaw.mockRejectedValueOnce(new Error('db down'));
      const dir = writeDump(OLD_DUMP);
      await expect((service as any).reconcileUserRolesAfterFullRestore(path.join(dir, 'database', 'database.sql'))).rejects.toThrow('db down');
    });
  });

  describe('exports', () => {
    // user 5: primary role 2, secondary role 7
    const assignments = [
      { id: 1, user_id: 5, role_id: 2, created_at: new Date('2026-12-01T00:00:00Z') },
      { id: 2, user_id: 5, role_id: 7, created_at: new Date('2026-12-02T00:00:00Z') },
    ];
    let exportPrisma: any;
    let exporter: BackupsService;
    let work: string;

    beforeEach(() => {
      work = fs.mkdtempSync(path.join(tmp, 'export-'));
      for (const dir of ['data', 'documents', 'media', 'database']) fs.mkdirSync(path.join(work, dir));
      const models: Record<string, any> = {
        userRole: { findMany: jest.fn(async () => assignments) },
        employee: { findMany: jest.fn(async () => [{ id: 3, user_id: 5, department_id: null }]) },
        user: { findMany: jest.fn(async () => [{ id: 5, username: 'pm_member', password: 'hash', role_id: 2, department_id: null }]) },
        role: { findMany: jest.fn(async () => [{ id: 2, name: 'PROJECT_MANAGER' }, { id: 7, name: 'TEAM_MEMBER' }]) },
      };
      exportPrisma = new Proxy(models, {
        get: (target: any, prop) => (prop in target ? target[prop] : typeof prop === 'string' ? { findMany: jest.fn(async () => []) } : undefined),
      });
      exporter = new BackupsService(exportPrisma, {} as any);
    });

    it('FULL snapshots include user_roles.json with every assignment', async () => {
      const counts: Record<string, number> = {};
      await (exporter as any).exportFullSnapshotsAndDocuments(path.join(work, 'data'), path.join(work, 'documents'), counts, {});

      expect(exportPrisma.userRole.findMany).toHaveBeenCalledWith();
      const rows = JSON.parse(fs.readFileSync(path.join(work, 'data', 'user_roles.json'), 'utf8'));
      expect(rows.map((r: any) => [r.user_id, r.role_id])).toEqual([[5, 2], [5, 7]]);
      expect(counts.user_roles).toBe(2);
    });

    it("scoped (CATEGORY) backups include the referenced users' secondary roles, and those roles", async () => {
      const counts: Record<string, number> = {};
      const sqlPath = path.join(work, 'database', 'hr.sql');
      await (exporter as any).exportCategorySnapshotsAndDocuments(
        ['HR'], sqlPath, path.join(work, 'data'), path.join(work, 'documents'), path.join(work, 'media'), counts, {},
      );

      expect(exportPrisma.userRole.findMany).toHaveBeenCalledWith({ where: { user_id: { in: [5] } } });
      // The secondary role (7) is exported along with the primary (2)
      const roleQuery = exportPrisma.role.findMany.mock.calls[0][0];
      expect([...roleQuery.where.id.in].sort()).toEqual([2, 7]);

      const sql = fs.readFileSync(sqlPath, 'utf8');
      expect(sql).toContain('-- Reference Records: user_roles --');
      expect(sql.match(/INSERT INTO `user_roles`/g)).toHaveLength(2);
      // The scoped SQL never defines tables, so it can never be mistaken for a newer full dump
      expect(sql).not.toMatch(/^CREATE TABLE/m);

      const rows = JSON.parse(fs.readFileSync(path.join(work, 'data', 'user_roles.json'), 'utf8'));
      expect(rows).toHaveLength(2);
      expect(counts.user_roles).toBe(2);
    });
  });

  describe('backup manifest', () => {
    // Runs the real backup job with the dump/media/zip steps stubbed, and reads manifest.json as it is archived
    const runJob = async (dto: any) => {
      prisma.backupRecord.update = jest.fn(async () => ({}));
      prisma.backupRecord.findUnique.mockResolvedValue({ id: 7, filename: 'b.zip' });
      jest.spyOn(service as any, 'getTmpDir').mockReturnValue(tmp);
      jest.spyOn(service as any, 'getBackupStorageDir').mockReturnValue(tmp);
      jest.spyOn(service as any, 'dumpFullDatabase').mockResolvedValue(undefined);
      jest.spyOn(service as any, 'copyFullMedia').mockResolvedValue(0);
      jest.spyOn(service as any, 'exportFullSnapshotsAndDocuments').mockResolvedValue(undefined);
      jest.spyOn(service as any, 'exportCategorySnapshotsAndDocuments').mockResolvedValue({ fileCount: 0, mediaIncluded: [] });
      let manifest: any = null;
      jest.spyOn(service as any, 'createZipArchive').mockImplementation(async (workDir: any) => {
        manifest = JSON.parse(fs.readFileSync(path.join(workDir, 'manifest.json'), 'utf8'));
        return 123;
      });
      await (service as any).executeBackupJob(7, dto);
      expect(prisma.backupRecord.update).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: BackupStatus.COMPLETED }) }));
      return manifest;
    };

    it('FULL backups: manifest has includes_user_roles: true and manifest_version stays 2.0', async () => {
      const manifest = await runJob({ backupType: 'FULL_SYSTEM' });
      expect(manifest).toMatchObject({ manifest_version: '2.0', includes_user_roles: true, backup_type: 'FULL_SYSTEM' });
    });

    it('CATEGORY backups: manifest has includes_user_roles: true and manifest_version stays 2.0', async () => {
      const manifest = await runJob({ backupType: 'CATEGORY', categories: ['HR'] });
      expect(manifest).toMatchObject({ manifest_version: '2.0', includes_user_roles: true, backup_type: 'CATEGORY' });
    });
  });

  describe('executeRestore (FULL)', () => {
    const dto = { restoreMode: 'FULL' as const, conflictStrategy: 'UPSERT' as const, confirmationCode: 'RESTORE DATABASE 1' };

    const arrange = (dump: string) => {
      prisma.backupRecord.findUnique.mockImplementation(async ({ where }: any) =>
        where.id === 1 ? { id: 1, filename: 'b.zip', status: BackupStatus.COMPLETED } : { id: 100, filename: 'safety.zip', status: BackupStatus.COMPLETED },
      );
      prisma.backupRecord.findFirst.mockResolvedValue(null);
      jest.spyOn(service, 'generateBackup').mockResolvedValue({ id: 100, status: BackupStatus.PENDING } as any);
      jest.spyOn(global, 'setTimeout').mockImplementation(((fn: () => void) => { fn(); return 0; }) as any);
      jest.spyOn(service as any, 'ensureExtractedCache').mockResolvedValue(writeDump(dump));
      const sql = jest.spyOn(service as any, 'runFullSqlRestore').mockResolvedValue(undefined);
      const reconcile = jest.spyOn(service as any, 'reconcileUserRolesAfterFullRestore');
      // Employee Code column check (covered in backups.employee-code.spec.ts)
      const codes = jest.spyOn(service as any, 'ensureEmployeeCodeColumnAfterFullRestore').mockResolvedValue({ column_added: false, backfilled_2026_codes: 0 });
      const media = jest.spyOn(service as any, 'restoreMediaFiles').mockResolvedValue(undefined);
      return { sql, reconcile, codes, media };
    };

    it('reconciles user_roles right after the SQL import and before media, and reports it (older dump)', async () => {
      const { sql, reconcile, codes, media } = arrange(OLD_DUMP);
      const result: any = await service.executeRestore(1, { id: 1, is_superuser: true }, dto);

      expect(sql).toHaveBeenCalledTimes(1);
      expect(reconcile).toHaveBeenCalledTimes(1);
      expect(sql.mock.invocationCallOrder[0]).toBeLessThan(reconcile.mock.invocationCallOrder[0]);
      expect(reconcile.mock.invocationCallOrder[0]).toBeLessThan(media.mock.invocationCallOrder[0]);
      // The Employee Code column check runs after user_roles (its backfill reads user_roles) and before media
      expect(reconcile.mock.invocationCallOrder[0]).toBeLessThan(codes.mock.invocationCallOrder[0]);
      expect(codes.mock.invocationCallOrder[0]).toBeLessThan(media.mock.invocationCallOrder[0]);
      expect(result.employee_code_restore).toBeUndefined();
      expect(result.user_roles_reconciliation).toMatchObject({ source: 'rebuilt_from_primary_role' });
      expect(statements[0]).toBe('DELETE FROM user_roles');
    });

    it('newer dump: reported as source=backup', async () => {
      arrange(NEW_DUMP);
      const result: any = await service.executeRestore(1, { id: 1, is_superuser: true }, dto);
      expect(result.user_roles_reconciliation).toMatchObject({ source: 'backup' });
    });

    it('a failed reconciliation fails the restore and points to the safety backup (media is not restored)', async () => {
      const { media } = arrange(OLD_DUMP);
      tx.$executeRaw.mockRejectedValueOnce(new Error('db down'));
      await expect(service.executeRestore(1, { id: 1, is_superuser: true }, dto)).rejects.toThrow(/pre-restore safety backup \(#100\)/);
      expect(media).not.toHaveBeenCalled();
    });
  });
});
