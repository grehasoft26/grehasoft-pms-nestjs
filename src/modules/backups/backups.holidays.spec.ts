import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BackupsService } from './backups.service';
import { BackupCategory } from './enums/backup-category.enum';

/**
 * Holidays in backups.
 * - FULL backups: mysqldump covers the table; a JSON snapshot (active and soft-deleted rows) is written for the explorer.
 * - CATEGORY backups: the table belongs to HR (SQL + JSON) and its author user ids are exported as reference users.
 * Restore (HR category, own columns only, missing users cleared) is in backups.category-restore.spec.ts.
 */
describe('BackupsService - holidays', () => {
  const active = {
    id: 3,
    holiday_date: new Date('2027-01-26T00:00:00Z'),
    active_date: new Date('2027-01-26T00:00:00Z'),
    name: "Founder's Day",
    description: null,
    created_by_id: 5,
    updated_by_id: 6,
    created_at: new Date('2026-12-01T00:00:00Z'),
    updated_at: new Date('2026-12-02T00:00:00Z'),
    deleted_at: null,
  };
  const deleted = {
    ...active,
    id: 4,
    active_date: null,
    name: 'Removed',
    created_by_id: 8,
    updated_by_id: 5,
    deleted_at: new Date('2026-12-03T00:00:00Z'),
  };

  let prisma: any;
  let service: BackupsService;
  let work: string;

  beforeEach(() => {
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'holiday-backup-'));
    for (const dir of ['data', 'documents', 'media', 'database']) fs.mkdirSync(path.join(work, dir));
    const models: Record<string, any> = {
      holiday: { findMany: jest.fn(async () => [active, deleted]) },
      user: {
        findMany: jest.fn(async (args?: any) =>
          (args?.where?.id?.in ?? []).map((id: number) => ({ id, username: `u${id}`, password: 'hash', role_id: null })),
        ),
      },
    };
    prisma = new Proxy(models, {
      get: (target: any, prop) => (prop in target ? target[prop] : typeof prop === 'string' ? { findMany: jest.fn(async () => []) } : undefined),
    });
    service = new BackupsService(prisma, {} as any);
  });
  afterEach(() => fs.rmSync(work, { recursive: true, force: true }));

  const readJson = (name: string) => JSON.parse(fs.readFileSync(path.join(work, 'data', `${name}.json`), 'utf8'));

  it('FULL snapshots include every holiday, soft-deleted ones too', async () => {
    const counts: Record<string, number> = {};
    await (service as any).exportFullSnapshotsAndDocuments(path.join(work, 'data'), path.join(work, 'documents'), counts, {});

    expect(readJson('holidays')).toEqual([
      expect.objectContaining({ id: 3, name: "Founder's Day", deleted_at: null }),
      expect.objectContaining({ id: 4, active_date: null, deleted_at: '2026-12-03T00:00:00.000Z' }),
    ]);
    expect(counts).toMatchObject({ holidays: 2 });
  });

  it('HR category backups export holidays (SQL and JSON) and their authors as reference users', async () => {
    const counts: Record<string, number> = {};
    const sqlPath = path.join(work, 'database', 'hr.sql');
    await (service as any).exportCategorySnapshotsAndDocuments(
      [BackupCategory.HR], sqlPath, path.join(work, 'data'), path.join(work, 'documents'), path.join(work, 'media'), counts, {},
    );

    const sql = fs.readFileSync(sqlPath, 'utf8');
    expect(sql).toContain('INSERT INTO `holidays`');
    expect(sql).toContain("Founder\\'s Day");
    expect(readJson('holidays')).toHaveLength(2);
    expect(counts).toMatchObject({ holidays: 2 });

    const userQuery = prisma.user.findMany.mock.calls[0][0];
    expect([...userQuery.where.id.in].sort()).toEqual([5, 6, 8]);
    expect(readJson('users').every((u: any) => u.password === '[REDACTED]')).toBe(true);
  });

  it('other categories do not export holidays', async () => {
    for (const category of [BackupCategory.FINANCE, BackupCategory.CLIENTS, BackupCategory.OPERATIONS, BackupCategory.DOCUMENTS]) {
      const sqlPath = path.join(work, 'database', `${category}.sql`);
      await (service as any).exportCategorySnapshotsAndDocuments(
        [category], sqlPath, path.join(work, 'data'), path.join(work, 'documents'), path.join(work, 'media'), {}, {},
      );
    }
    expect(prisma.holiday.findMany).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(work, 'data', 'holidays.json'))).toBe(false);
  });

  it('the explorer shows the readable name', async () => {
    const cacheDir = path.join(work, 'cache');
    fs.mkdirSync(path.join(cacheDir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(cacheDir, 'manifest.json'), JSON.stringify({ manifest_version: '2.0', filename: 'b.zip' }));
    fs.writeFileSync(path.join(cacheDir, 'data', 'holidays.json'), JSON.stringify([active, deleted]));
    jest.spyOn(service as any, 'ensureExtractedCache').mockResolvedValue(cacheDir);

    const summary = await service.getExplorerSummary(1);
    expect(summary.entities).toEqual(expect.arrayContaining([{ name: 'holidays', display_name: 'Holidays', count: 2 }]));
  });
});
