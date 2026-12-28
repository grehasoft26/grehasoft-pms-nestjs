import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BackupsService } from './backups.service';
import { BackupCategory } from './enums/backup-category.enum';

/**
 * Proposal templates in backups.
 * - FULL backups: mysqldump covers the new tables; JSON snapshots are written for the explorer.
 * - CATEGORY backups: both tables belong to FINANCE (SQL + JSON), templates before versions, and their
 *   author user ids are exported as reference users like every other user foreign key.
 * Restore behaviour (insert-only versions, missing authors cleared) is in backups.category-restore.spec.ts.
 */
describe('BackupsService - proposal templates', () => {
  const templateRow = {
    id: 4,
    name: 'SEO / AEO / GEO',
    service_key: 'seo-aeo-geo',
    description: null,
    crm_services: ['SEO', 'Local SEO'],
    is_active: true,
    archived_at: null,
    draft_content: { sections: ['cover'], blocks: {} },
    draft_revision: 2,
    draft_updated_at: new Date('2026-12-02T00:00:00Z'),
    draft_updated_by_id: 8,
    created_by_id: 5,
    created_at: new Date('2026-12-01T00:00:00Z'),
    updated_at: new Date('2026-12-02T00:00:00Z'),
  };
  const versionRow = {
    id: 11,
    template_id: 4,
    version_number: 1,
    schema_version: 1,
    content: { sections: ['cover', 'b_intro'], blocks: { b_intro: { type: 'TEXT', title: "Client's intro", data: { text: 'x' } } } },
    content_sha256: 'c'.repeat(64),
    change_notes: null,
    published_by_id: 6,
    published_at: new Date('2026-12-01T12:00:00Z'),
  };

  let prisma: any;
  let service: BackupsService;
  let work: string;

  beforeEach(() => {
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'template-backup-'));
    for (const dir of ['data', 'documents', 'media', 'database']) fs.mkdirSync(path.join(work, dir));
    const models: Record<string, any> = {
      proposalTemplate: { findMany: jest.fn(async () => [templateRow]) },
      proposalTemplateVersion: { findMany: jest.fn(async () => [versionRow]) },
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

  it('FULL snapshots include both tables', async () => {
    const counts: Record<string, number> = {};
    await (service as any).exportFullSnapshotsAndDocuments(path.join(work, 'data'), path.join(work, 'documents'), counts, {});

    expect(readJson('proposal_templates')).toEqual([expect.objectContaining({ id: 4, service_key: 'seo-aeo-geo', crm_services: ['SEO', 'Local SEO'] })]);
    expect(readJson('proposal_template_versions')).toEqual([expect.objectContaining({ id: 11, template_id: 4, content_sha256: 'c'.repeat(64) })]);
    expect(counts).toMatchObject({ proposal_templates: 1, proposal_template_versions: 1 });
  });

  it('FINANCE category backups export templates then versions (SQL and JSON) and their authors as reference users', async () => {
    const counts: Record<string, number> = {};
    const sqlPath = path.join(work, 'database', 'finance.sql');
    await (service as any).exportCategorySnapshotsAndDocuments(
      [BackupCategory.FINANCE], sqlPath, path.join(work, 'data'), path.join(work, 'documents'), path.join(work, 'media'), counts, {},
    );

    const sql = fs.readFileSync(sqlPath, 'utf8');
    const templateAt = sql.indexOf('INSERT INTO `proposal_templates`');
    const versionAt = sql.indexOf('INSERT INTO `proposal_template_versions`');
    expect(templateAt).toBeGreaterThan(-1);
    expect(versionAt).toBeGreaterThan(templateAt);
    // JSON columns are written as JSON text, quotes escaped
    expect(sql).toContain(`'{"sections":["cover","b_intro"],"blocks":{"b_intro":{"type":"TEXT","title":"Client\\'s intro","data":{"text":"x"}}}}'`);
    expect(readJson('proposal_templates')).toHaveLength(1);
    expect(readJson('proposal_template_versions')).toHaveLength(1);

    const userQuery = prisma.user.findMany.mock.calls[0][0];
    expect([...userQuery.where.id.in].sort()).toEqual([5, 6, 8]);
    // Reference users are redacted in JSON as always
    expect(readJson('users').every((u: any) => u.password === '[REDACTED]')).toBe(true);
  });

  it('other categories do not export the template tables', async () => {
    const sqlPath = path.join(work, 'database', 'clients.sql');
    await (service as any).exportCategorySnapshotsAndDocuments(
      [BackupCategory.CLIENTS], sqlPath, path.join(work, 'data'), path.join(work, 'documents'), path.join(work, 'media'), {}, {},
    );
    expect(prisma.proposalTemplate.findMany).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(work, 'data', 'proposal_templates.json'))).toBe(false);
  });

  it('the explorer shows readable names', async () => {
    const cacheDir = path.join(work, 'cache');
    fs.mkdirSync(path.join(cacheDir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(cacheDir, 'manifest.json'), JSON.stringify({ manifest_version: '2.0', filename: 'b.zip' }));
    fs.writeFileSync(path.join(cacheDir, 'data', 'proposal_templates.json'), JSON.stringify([templateRow]));
    fs.writeFileSync(path.join(cacheDir, 'data', 'proposal_template_versions.json'), JSON.stringify([versionRow]));
    jest.spyOn(service as any, 'ensureExtractedCache').mockResolvedValue(cacheDir);

    const summary = await service.getExplorerSummary(1);
    expect(summary.entities).toEqual(
      expect.arrayContaining([
        { name: 'proposal_templates', display_name: 'Proposal Templates', count: 1 },
        { name: 'proposal_template_versions', display_name: 'Proposal Template Versions', count: 1 },
      ]),
    );
  });
});
