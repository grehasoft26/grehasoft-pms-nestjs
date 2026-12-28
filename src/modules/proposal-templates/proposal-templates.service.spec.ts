import * as fs from 'fs';
import * as path from 'path';
import { BadRequestException, ConflictException, InternalServerErrorException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ProposalTemplatesService } from './proposal-templates.service';
import { templateContentSha256 } from './template-content';

/* ------------------------------------------------------------------------------------------------------------
 * In-memory Prisma double for the two template tables: just enough of the query API the service uses
 * (where on id / flags / revision / JSON null, versions some/count/latest, unique keys, RESTRICT FK).
 * Every version-table call is recorded so the immutability rule can be asserted.
 * ------------------------------------------------------------------------------------------------------------ */
const known = (code: string, target?: string) =>
  new Prisma.PrismaClientKnownRequestError('db error', { code, clientVersion: 'test', meta: target ? { target } : undefined });

function fakePrisma() {
  const templates: any[] = [];
  const versions: any[] = [];
  const users: Record<number, { id: number; name: string }> = { 1: { id: 1, name: 'Admin' }, 2: { id: 2, name: 'Other admin' } };
  let nextTemplateId = 1;
  let nextVersionId = 100;
  const versionCalls: string[] = [];
  const hooks: { beforeVersionCreate?: () => void; conflictCheckDelayMs?: number; ignoreLock?: boolean } = {};
  const rawQueries: string[] = [];
  const transactions: any[] = [];
  let lockTail: Promise<void> = Promise.resolve();

  const clone = (v: any): any =>
    v instanceof Date
      ? new Date(v.getTime())
      : Array.isArray(v)
        ? v.map(clone)
        : v && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)]))
          : v;
  const jsonValue = (v: unknown) => (v === Prisma.DbNull || v === Prisma.JsonNull ? null : clone(v));
  const versionsOf = (id: number) => versions.filter((v) => v.template_id === id).sort((a, b) => b.version_number - a.version_number);
  /** Honours a top-level `select` (so tests see exactly the fields the service asked for). */
  const pick = (full: any, select?: any) =>
    select ? Object.fromEntries(Object.keys(select).filter((k) => select[k]).map((k) => [k, full[k]])) : full;
  const versionView = (v: any, select?: any) => pick({ ...clone(v), published_by: users[v.published_by_id] ?? null }, select);
  const view = (t: any, select?: any) =>
    pick(
      {
        ...clone(t),
        versions: versionsOf(t.id)
          .slice(0, select?.versions?.take ?? Infinity)
          .map((v) => versionView(v, select?.versions?.select)),
        _count: { versions: versionsOf(t.id).length },
        created_by: users[t.created_by_id] ?? null,
        draft_updated_by: users[t.draft_updated_by_id] ?? null,
      },
      select,
    );

  const matches = (t: any, where: any = {}): boolean =>
    Object.entries(where).every(([key, cond]: [string, any]) => {
      if (key === 'OR') return cond.some((w: any) => matches(t, w));
      if (key === 'NOT') return !matches(t, cond);
      if (key === 'versions') return versionsOf(t.id).length > 0;
      if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
        if ('in' in cond) return cond.in.includes(t[key]);
        if ('not' in cond) return cond.not === null ? t[key] !== null : t[key] !== cond.not;
        if ('contains' in cond) return String(t[key]).toLowerCase().includes(cond.contains.toLowerCase());
        if ('equals' in cond) return cond.equals === Prisma.DbNull ? t[key] === null : t[key] === cond.equals;
      }
      return t[key] === cond;
    });
  const unique = (data: any, selfId?: number) => {
    for (const field of ['name', 'service_key']) {
      if (data[field] !== undefined && templates.some((t) => t.id !== selfId && t[field].toLowerCase() === String(data[field]).toLowerCase())) {
        throw known('P2002', `proposal_templates_${field}_key`);
      }
    }
  };
  const apply = (t: any, data: any) => {
    for (const [key, value] of Object.entries(data)) {
      if (value && typeof value === 'object' && 'increment' in (value as any)) t[key] += (value as any).increment;
      else if (['draft_content', 'crm_services'].includes(key)) t[key] = jsonValue(value);
      else t[key] = value;
    }
    t.updated_at = new Date();
  };

  const prisma: any = {
    proposalTemplate: {
      findUnique: jest.fn(async ({ where, select }: any) => {
        const t = templates.find((r) => r.id === where.id);
        return t ? view(t, select) : null;
      }),
      findMany: jest.fn(async ({ where, orderBy, select }: any = {}) => {
        const rows = templates.filter((t) => matches(t, where)).map((t) => view(t, select));
        // Widens the check-then-write window of the CRM conflict check (the query on active templates): the rows
        // are read first, the result arrives later, and the write follows it.
        if (hooks.conflictCheckDelayMs && where?.is_active === true && where?.id?.not !== undefined) {
          await new Promise((r) => setTimeout(r, hooks.conflictCheckDelayMs));
        }
        if (orderBy?.name) rows.sort((a, b) => a.name.localeCompare(b.name));
        return rows;
      }),
      create: jest.fn(async ({ data, select }: any) => {
        unique(data);
        const now = new Date();
        const row = {
          id: nextTemplateId++,
          description: null,
          archived_at: null,
          draft_updated_at: null,
          draft_updated_by_id: null,
          created_by_id: null,
          created_at: now,
          updated_at: now,
          ...data,
          crm_services: jsonValue(data.crm_services),
          draft_content: jsonValue(data.draft_content),
        };
        templates.push(row);
        return view(row, select);
      }),
      update: jest.fn(async ({ where, data, select }: any) => {
        const t = templates.find((r) => r.id === where.id);
        if (!t) throw known('P2025');
        unique(data, t.id);
        apply(t, data);
        return view(t, select);
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        const rows = templates.filter((t) => matches(t, where));
        rows.forEach((t) => apply(t, data));
        return { count: rows.length };
      }),
      delete: jest.fn(async ({ where }: any) => {
        const index = templates.findIndex((r) => r.id === where.id);
        if (index < 0) throw known('P2025');
        if (versionsOf(where.id).length) throw known('P2003');
        return templates.splice(index, 1)[0];
      }),
    },
    proposalTemplateVersion: new Proxy(
      {
        findFirst: async ({ where, select }: any) => {
          const list = where.template_id !== undefined ? versionsOf(where.template_id) : versions;
          const v = list.find((r) => where.id === undefined || r.id === where.id);
          return v ? versionView(v, select) : null;
        },
        findUnique: async ({ where, select }: any) => {
          const v = versions.find((r) => r.id === where.id);
          return v ? versionView(v, select) : null;
        },
        findMany: async ({ where, select }: any) => versionsOf(where.template_id).map((v) => versionView(v, select)),
        create: async ({ data, select }: any) => {
          hooks.beforeVersionCreate?.();
          if (versions.some((v) => v.template_id === data.template_id && v.version_number === data.version_number)) {
            throw known('P2002', 'proposal_template_versions_template_id_version_number_key');
          }
          const row = { id: nextVersionId++, published_at: new Date(), change_notes: null, published_by_id: null, ...clone(data) };
          versions.push(row);
          return versionView(row, select);
        },
      } as Record<string, any>,
      {
        get(target, prop: string) {
          if (typeof prop !== 'string' || prop === 'then') return undefined;
          return (...args: any[]) => {
            versionCalls.push(prop);
            if (!target[prop]) throw new Error(`proposalTemplateVersion.${prop} is not allowed`);
            return target[prop](...args);
          };
        },
      },
    ),
    // Interactive transactions. `SELECT ... FOR UPDATE` on proposal_templates behaves like the database row lock:
    // a second transaction waits there until the first one finishes (commit or rollback).
    $transaction: jest.fn(async (fn: any, options?: any) => {
      transactions.push(options);
      let release = () => {};
      const tx = Object.create(prisma);
      tx.$queryRaw = jest.fn(async (strings: TemplateStringsArray) => {
        const sql = strings.join('?');
        rawQueries.push(sql);
        if (/FOR UPDATE/i.test(sql) && !hooks.ignoreLock) {
          const previous = lockTail;
          lockTail = new Promise<void>((resolve) => (release = resolve));
          await previous;
        }
        return [];
      });
      try {
        return await fn(tx);
      } finally {
        release();
      }
    }),
  };
  return { prisma, templates, versions, versionCalls, hooks, rawQueries, transactions };
}

const ADMIN = { id: 1 };
const OTHER = { id: 2 };
const publishable = (text = 'Hello {{client_name}}') => ({
  sections: ['cover', 'b_intro'],
  blocks: { b_intro: { type: 'TEXT', title: 'Introduction', data: { text } } },
});

describe('ProposalTemplatesService', () => {
  let db: ReturnType<typeof fakePrisma>;
  let service: ProposalTemplatesService;
  let pdf: { generateProposalPdf: jest.Mock };

  beforeEach(() => {
    db = fakePrisma();
    pdf = { generateProposalPdf: jest.fn(async () => Buffer.from('%PDF-1.4 preview')) };
    service = new ProposalTemplatesService(db.prisma, pdf as any);
  });

  const make = (over: Record<string, unknown> = {}) =>
    service.create({ name: 'SEO / AEO / GEO', service_key: 'seo-aeo-geo', ...over }, ADMIN);
  /** A template with one published version (and therefore an empty draft). */
  const published = async (over: Record<string, unknown> = {}, content = publishable()) => {
    const t = await make({ content, ...over });
    await service.publish(t.id, { revision: 0 }, ADMIN);
    return service.findOne(t.id);
  };

  describe('create and metadata', () => {
    it('creates an inactive template with a blank draft (warnings only) and records the author', async () => {
      const t = await make({ description: '  SEO family  ', crm_services: [' SEO ', 'Local SEO', 'seo'] });
      expect(t).toMatchObject({
        name: 'SEO / AEO / GEO',
        service_key: 'seo-aeo-geo',
        description: 'SEO family',
        crm_services: ['SEO', 'Local SEO'],
        is_active: false,
        archived_at: null,
        has_draft: true,
        draft_revision: 0,
        version_count: 0,
        latest_version: null,
        created_by: { id: 1, name: 'Admin' },
      });
      expect(t.draft_content).toEqual({ sections: ['cover'], blocks: {} });
      expect(t.validation.warnings).toHaveProperty('sections');
    });

    it.each([
      [{ name: 'ab' }, /name must be 3–150 characters/],
      [{ name: 'x'.repeat(151) }, /name must be/],
      [{ service_key: 'SEO Key' }, /service_key must be lowercase/],
      [{ service_key: 'seo--key' }, /service_key must be lowercase/],
      [{ service_key: '-seo' }, /service_key must be lowercase/],
      [{ service_key: 'a'.repeat(81) }, /service_key must be lowercase/],
      [{ description: 'x'.repeat(2001) }, /description is at most 2000/],
      [{ crm_services: 'SEO' }, /crm_services must be a list/],
      [{ crm_services: [''] }, /crm_services\[0\] must be a service name/],
      [{ crm_services: Array(51).fill('x') }, /at most 50 entries/],
      [{ crm_services: ['x'.repeat(151)] }, /at most 150 characters/],
      [{ is_active: true }, /Unknown field\(s\): is_active/],
      [{ content: { sections: [], blocks: { b_x: { type: 'VIDEO', title: 'x', data: {} } } } }, /Template content is invalid/],
    ])('rejects invalid input %#', async (over, message) => {
      await expect(make(over)).rejects.toThrow(message);
      expect(db.templates).toHaveLength(0);
    });

    it('name and service key are unique (409)', async () => {
      await make();
      await expect(make({ service_key: 'other-key' })).rejects.toThrow(new ConflictException('Another template already uses this name.'));
      await expect(make({ name: 'Other name' })).rejects.toThrow(new ConflictException('Another template already uses this service key.'));
    });

    it('the display name can change at any time; the service key only before the first publish', async () => {
      const draftOnly = await make({ name: 'Draft only', service_key: 'draft-only' });
      await expect(service.update(draftOnly.id, { service_key: 'renamed-key' })).resolves.toMatchObject({ service_key: 'renamed-key' });

      const live = await published();
      const renamed = await service.update(live.id, { name: 'SEO, AEO & GEO', service_key: 'seo-aeo-geo' });
      expect(renamed).toMatchObject({ name: 'SEO, AEO & GEO', service_key: 'seo-aeo-geo' });
      await expect(service.update(live.id, { service_key: 'seo' })).rejects.toThrow(
        new ConflictException('The service key cannot be changed after the template has been published.'),
      );
      // Published versions are untouched by a rename
      expect(db.versions[0].content).toEqual(publishable());
    });

    it('update rejects draft/status fields (dedicated endpoints) and archived templates', async () => {
      const t = await make();
      await expect(service.update(t.id, { draft_content: {} })).rejects.toThrow(/Unknown field\(s\): draft_content/);
      await service.archive(t.id);
      await expect(service.update(t.id, { name: 'New name' })).rejects.toThrow(/archived/);
    });

    it('404 for a missing template', async () => {
      await expect(service.findOne(99)).rejects.toThrow(NotFoundException);
      await expect(service.update(99, { name: 'abc' })).rejects.toThrow(NotFoundException);
      await expect(service.saveDraft(99, { content: publishable(), revision: 0 }, ADMIN)).rejects.toThrow(NotFoundException);
      await expect(service.listVersions(99)).rejects.toThrow(NotFoundException);
    });
  });

  describe('draft (optimistic revisions)', () => {
    it('saves with the current revision, returns warnings, and records who saved', async () => {
      const t = await make();
      const result = await service.saveDraft(t.id, { content: publishable('{{unknown}}'), revision: 0 }, OTHER);
      expect(result).toMatchObject({ id: t.id, draft_revision: 1, validation: { warnings: { 'blocks.b_intro.data.text': ['Unknown placeholder {{unknown}}.'] } } });
      expect(await service.findOne(t.id)).toMatchObject({ draft_revision: 1, draft_updated_by: { id: 2 }, draft_content: publishable('{{unknown}}') });
    });

    it('a stale revision gets 409 and does not overwrite the newer draft', async () => {
      const t = await make();
      await service.saveDraft(t.id, { content: publishable('first'), revision: 0 }, ADMIN);
      await expect(service.saveDraft(t.id, { content: publishable('second'), revision: 0 }, OTHER)).rejects.toThrow(ConflictException);
      expect((await service.findOne(t.id)).draft_content).toEqual(publishable('first'));
    });

    it('requires a revision and content; structural errors are 400 with JSON paths', async () => {
      const t = await make();
      await expect(service.saveDraft(t.id, { content: publishable() }, ADMIN)).rejects.toThrow(/revision is required/);
      await expect(service.saveDraft(t.id, { content: publishable(), revision: -1 }, ADMIN)).rejects.toThrow(/revision is required/);
      await expect(service.saveDraft(t.id, { content: publishable(), revision: 1.5 }, ADMIN)).rejects.toThrow(/revision is required/);
      await expect(service.saveDraft(t.id, { revision: 0 }, ADMIN)).rejects.toThrow(/content is required/);
      const error = await service.saveDraft(t.id, { content: { sections: [], blocks: {}, css: 'x' }, revision: 0 }, ADMIN).catch((e) => e);
      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.getResponse().errors).toEqual({ css: ['Unknown field.'] });
      expect((await service.findOne(t.id)).draft_revision).toBe(0);
    });

    it('accepts the revision as a numeric string (query parameter) for discard', async () => {
      const t = await make();
      await expect(service.discardDraft(t.id, '0', ADMIN)).resolves.toEqual({ id: t.id, draft_revision: 1 });
      expect(await service.findOne(t.id)).toMatchObject({ has_draft: false, draft_content: null });
      await expect(service.discardDraft(t.id, '0', ADMIN)).rejects.toThrow(ConflictException);
    });

    it('archived templates are read-only', async () => {
      const t = await make();
      await service.archive(t.id);
      await expect(service.saveDraft(t.id, { content: publishable(), revision: 0 }, ADMIN)).rejects.toThrow(/archived/);
      await expect(service.discardDraft(t.id, 0, ADMIN)).rejects.toThrow(/archived/);
      await expect(service.publish(t.id, { revision: 0 }, ADMIN)).rejects.toThrow(/archived/);
    });
  });

  describe('publish and versions', () => {
    it('publishes the draft as version 1: hashed, attributed, draft cleared, revision bumped', async () => {
      const t = await make({ content: publishable() });
      const result = await service.publish(t.id, { revision: 0, change_notes: '  First release ' }, OTHER);
      expect(result).toMatchObject({ version: { version_number: 1, content_sha256: templateContentSha256(publishable()) }, draft_revision: 1 });
      expect(db.versions).toEqual([
        expect.objectContaining({ template_id: t.id, version_number: 1, schema_version: 1, content: publishable(), change_notes: 'First release', published_by_id: 2 }),
      ]);
      expect(await service.findOne(t.id)).toMatchObject({
        has_draft: false,
        draft_content: null,
        draft_revision: 1,
        version_count: 1,
        latest_version: { version_number: 1, content: publishable(), published_by: { id: 2, name: 'Other admin' } },
      });
    });

    it('later publishes add versions; earlier versions never change', async () => {
      const t = await published();
      await service.saveDraft(t.id, { content: publishable('Version two'), revision: 1 }, ADMIN);
      await service.publish(t.id, { revision: 2 }, ADMIN);
      const history = await service.listVersions(t.id);
      expect(history.map((v: any) => v.version_number)).toEqual([2, 1]);
      expect(history[0]).not.toHaveProperty('content');
      expect((await service.findVersion(t.id, history[1].id)).content).toEqual(publishable());
      expect((await service.findVersion(t.id, history[0].id)).content).toEqual(publishable('Version two'));
    });

    it('refuses to publish without a draft, with a stale revision, unchanged content, or invalid content', async () => {
      const t = await published();
      await expect(service.publish(t.id, { revision: 1 }, ADMIN)).rejects.toThrow('There are no draft changes to publish.');
      await expect(service.publish(t.id, { revision: 0 }, ADMIN)).rejects.toThrow(ConflictException);

      // Same content as v1, keys in another order: still "nothing changed"
      const reordered = { blocks: { b_intro: { data: { text: 'Hello {{client_name}}' }, title: 'Introduction', type: 'TEXT' } }, sections: ['cover', 'b_intro'] };
      await service.saveDraft(t.id, { content: reordered, revision: 1 }, ADMIN);
      await expect(service.publish(t.id, { revision: 2 }, ADMIN)).rejects.toThrow('Nothing changed since version 1; there is nothing to publish.');

      // Semantic problems block publishing (they were only warnings on save)
      await service.saveDraft(t.id, { content: publishable('Hi {{nope}}'), revision: 2 }, ADMIN);
      const error = await service.publish(t.id, { revision: 3 }, ADMIN).catch((e) => e);
      expect(error).toBeInstanceOf(BadRequestException);
      expect(error.getResponse()).toMatchObject({
        message: 'The template cannot be published until these problems are fixed.',
        errors: { 'blocks.b_intro.data.text': ['Unknown placeholder {{nope}}.'] },
      });
      expect(db.versions).toHaveLength(1);
      expect((await service.findOne(t.id)).draft_revision).toBe(3);
    });

    it('a concurrent publish that takes the same version number gets 409', async () => {
      const t = await make({ content: publishable() });
      db.hooks.beforeVersionCreate = () => {
        db.hooks.beforeVersionCreate = undefined;
        db.versions.push({ id: 999, template_id: t.id, version_number: 1, content: {}, content_sha256: 'x' });
      };
      await expect(service.publish(t.id, { revision: 0 }, ADMIN)).rejects.toThrow(ConflictException);
    });

    it('rejects long change notes and unknown fields', async () => {
      const t = await make({ content: publishable() });
      await expect(service.publish(t.id, { revision: 0, change_notes: 'x'.repeat(501) }, ADMIN)).rejects.toThrow(/change_notes is at most 500/);
      await expect(service.publish(t.id, { revision: 0, content: publishable() }, ADMIN)).rejects.toThrow(/Unknown field\(s\): content/);
    });

    it('restoring a version copies it into the draft (revision checked); publishing it creates a new number', async () => {
      const t = await published();
      await service.saveDraft(t.id, { content: publishable('Version two'), revision: 1 }, ADMIN);
      await service.publish(t.id, { revision: 2 }, ADMIN);
      const v1 = db.versions.find((v) => v.version_number === 1)!;

      await expect(service.restoreVersionToDraft(t.id, v1.id, { revision: 0 }, ADMIN)).rejects.toThrow(ConflictException);
      const restored = await service.restoreVersionToDraft(t.id, v1.id, { revision: 3 }, ADMIN);
      expect(restored).toMatchObject({ draft_revision: 4, restored_from: { id: v1.id, version_number: 1 } });
      expect((await service.findOne(t.id)).draft_content).toEqual(publishable());

      await service.publish(t.id, { revision: 4 }, ADMIN);
      expect(db.versions.map((v) => v.version_number)).toEqual([1, 2, 3]);
      await expect(service.restoreVersionToDraft(t.id, 12345, { revision: 5 }, ADMIN)).rejects.toThrow(NotFoundException);
    });

    it('a version is only reachable through its own template', async () => {
      const a = await published();
      const b = await make({ name: 'Website', service_key: 'website' });
      await expect(service.findVersion(b.id, a.latest_version!.id)).rejects.toThrow(NotFoundException);
    });
  });

  describe('status', () => {
    it('cannot activate before the first publish; activation is idempotent', async () => {
      const t = await make();
      await expect(service.activate(t.id)).rejects.toThrow(new ConflictException('Publish the template before activating it.'));
      const p = await published({ name: 'Website', service_key: 'website' });
      expect(await service.activate(p.id)).toMatchObject({ is_active: true });
      expect(await service.activate(p.id)).toMatchObject({ is_active: true });
      expect(await service.deactivate(p.id)).toMatchObject({ is_active: false });
    });

    it('a CRM service can be claimed by only one active template (case-insensitive)', async () => {
      const seo = await published({ crm_services: ['SEO', 'Local SEO'] });
      await service.activate(seo.id);
      const local = await published({ name: 'Local SEO', service_key: 'local-seo', crm_services: ['local seo'] });
      await expect(service.activate(local.id)).rejects.toThrow(
        new ConflictException('These CRM services are already used by another active template: "Local SEO" (SEO / AEO / GEO).'),
      );

      // Changing the mapping of an active template is checked too
      const web = await published({ name: 'Website', service_key: 'website', crm_services: ['Business Website'] });
      await service.activate(web.id);
      await expect(service.update(web.id, { crm_services: ['SEO'] })).rejects.toThrow(ConflictException);

      // Once the other template is inactive, the mapping is free
      await service.deactivate(seo.id);
      await expect(service.activate(local.id)).resolves.toMatchObject({ is_active: true });
    });

    it('archive deactivates and hides; restore brings it back inactive', async () => {
      const t = await published();
      await service.activate(t.id);
      const archived = await service.archive(t.id);
      expect(archived).toMatchObject({ is_active: false });
      expect(archived.archived_at).toBeInstanceOf(Date);
      await expect(service.activate(t.id)).rejects.toThrow(/archived/);
      expect((await service.findAll({ status: 'archived' })).map((r: any) => r.id)).toEqual([t.id]);
      expect(await service.findAll({ status: 'active' })).toEqual([]);

      expect(await service.restore(t.id)).toMatchObject({ archived_at: null, is_active: false });
      expect((await service.findAll({ status: 'inactive' })).map((r: any) => r.id)).toEqual([t.id]);
    });

    it('lists with status and search filters, without draft content', async () => {
      await make();
      await published({ name: 'Website Development', service_key: 'website' });
      const all = await service.findAll();
      expect(all.map((r: any) => r.name)).toEqual(['SEO / AEO / GEO', 'Website Development']);
      expect(all[0]).toMatchObject({ has_draft: true, version_count: 0, latest_version: null });
      expect(all[1]).toMatchObject({ has_draft: false, version_count: 1, latest_version: { version_number: 1 } });
      expect(all[0]).not.toHaveProperty('draft_content');
      expect((await service.findAll({ search: 'websi' })).map((r: any) => r.service_key)).toEqual(['website']);
      await expect(service.findAll({ status: 'deleted' })).rejects.toThrow(BadRequestException);
    });
  });

  describe('delete', () => {
    it('deletes a never-published template', async () => {
      const t = await make();
      await service.remove(t.id);
      expect(db.templates).toHaveLength(0);
    });

    it('refuses to delete a published template (archive instead), also when a version appears concurrently', async () => {
      const t = await published();
      await expect(service.remove(t.id)).rejects.toThrow(new ConflictException('A published template cannot be deleted; archive it instead.'));

      const u = await make({ name: 'Racing', service_key: 'racing' });
      db.prisma.proposalTemplate.delete.mockRejectedValueOnce(known('P2003'));
      await expect(service.remove(u.id)).rejects.toThrow(ConflictException);
      expect(db.templates).toHaveLength(2);
    });
  });

  describe('duplicate', () => {
    it('copies the draft (or the latest version) into a new inactive template, without CRM services', async () => {
      const source = await published({ crm_services: ['SEO'], description: 'Original' });
      const copy = await service.duplicate(source.id, { name: 'SEO copy', service_key: 'seo-copy' }, OTHER);
      expect(copy).toMatchObject({
        name: 'SEO copy',
        service_key: 'seo-copy',
        description: 'Original',
        crm_services: [],
        is_active: false,
        version_count: 0,
        draft_revision: 0,
        draft_content: publishable(),
        created_by: { id: 2 },
      });

      await service.saveDraft(source.id, { content: publishable('Pending'), revision: 1 }, ADMIN);
      const second = await service.duplicate(source.id, { name: 'SEO copy 2', service_key: 'seo-copy-2', description: null }, ADMIN);
      expect(second).toMatchObject({ draft_content: publishable('Pending'), description: null });

      await expect(service.duplicate(source.id, { name: 'SEO copy 3', service_key: 'seo-copy' }, ADMIN)).rejects.toThrow(ConflictException);
      await expect(service.duplicate(999, { name: 'Missing', service_key: 'missing' }, ADMIN)).rejects.toThrow(NotFoundException);
    });
  });

  describe('options for proposal users', () => {
    it('lists only active, non-archived templates with a version: metadata and the latest version, never content', async () => {
      await make({ name: 'Draft only', service_key: 'draft-only' });
      const inactive = await published({ name: 'Inactive', service_key: 'inactive' });
      const live = await published({ crm_services: ['SEO'], description: 'SEO family' });
      await service.activate(live.id);
      await service.saveDraft(live.id, { content: publishable('v2'), revision: 1 }, ADMIN);
      await service.publish(live.id, { revision: 2 }, ADMIN);
      const archived = await published({ name: 'Old', service_key: 'old' });
      await service.activate(archived.id);
      await service.archive(archived.id);

      const options = await service.findOptions();
      expect(options).toEqual([
        {
          id: live.id,
          name: 'SEO / AEO / GEO',
          service_key: 'seo-aeo-geo',
          description: 'SEO family',
          crm_services: ['SEO'],
          version_id: expect.any(Number),
          version_number: 2,
        },
      ]);
      expect(options.map((o) => o.id)).not.toContain(inactive.id);
    });

    it('resolves a CRM service value (trimmed, case-insensitive) to its active template', async () => {
      const live = await published({ crm_services: ['SEO', 'Local SEO'] });
      await service.activate(live.id);
      await expect(service.findForService('  local seo ')).resolves.toEqual({
        template: { id: live.id, name: 'SEO / AEO / GEO', service_key: 'seo-aeo-geo', version_id: expect.any(Number), version_number: 1 },
      });
      await expect(service.findForService('Shopify')).resolves.toEqual({ template: null });
      await expect(service.findForService('')).rejects.toThrow('service is required.');
      await expect(service.findForService(undefined)).rejects.toThrow('service is required.');
      await expect(service.findForService(['SEO'])).rejects.toThrow('service is required.');
      await expect(service.findForService('x'.repeat(151))).rejects.toThrow(BadRequestException);
    });
  });

  describe('concurrent activation (activation lock)', () => {
    const CONFLICT = /These CRM services are already used by another active template/;
    /** Published, inactive templates with the given CRM services. */
    const candidates = async (...services: string[][]) => {
      const ids: number[] = [];
      for (const [i, crm] of services.entries()) {
        ids.push((await published({ name: `Template ${i + 1}`, service_key: `template-${i + 1}`, crm_services: crm })).id);
      }
      return ids;
    };
    const activeIds = () => db.templates.filter((t) => t.is_active).map((t) => t.id).sort();
    const outcome = (results: PromiseSettledResult<unknown>[]) => results.map((r) => r.status);

    beforeEach(() => {
      db.hooks.conflictCheckDelayMs = 25; // both requests are inside the check-then-write window at once
    });

    it('control: without the lock the race is real (both activations would pass the check)', async () => {
      db.hooks.ignoreLock = true;
      const [a, b] = await candidates(['SEO'], ['SEO']);
      const results = await Promise.allSettled([service.activate(a), service.activate(b)]);
      expect(outcome(results)).toEqual(['fulfilled', 'fulfilled']);
      expect(activeIds()).toEqual([a, b]);
    });

    it('two concurrent activations claiming the same CRM service: one succeeds, the other gets 409', async () => {
      const [a, b] = await candidates(['SEO'], ['SEO']);
      const results = await Promise.allSettled([service.activate(a), service.activate(b)]);
      expect(outcome(results).sort()).toEqual(['fulfilled', 'rejected']);
      const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(rejected.reason).toBeInstanceOf(ConflictException);
      expect(rejected.reason.message).toMatch(CONFLICT);
      expect(activeIds()).toHaveLength(1);
    });

    it('overlap in different casing / whitespace is still a conflict (trimmed, case-insensitive)', async () => {
      const [a, b] = await candidates(['Local SEO', 'SEO'], ['  local seo  ', 'Google Ads']);
      expect(db.templates.find((t) => t.id === b)!.crm_services).toEqual(['local seo', 'Google Ads']);
      const results = await Promise.allSettled([service.activate(b), service.activate(a)]);
      expect(outcome(results).sort()).toEqual(['fulfilled', 'rejected']);
      expect(activeIds()).toHaveLength(1);
    });

    it('many concurrent activations of the same service: exactly one wins', async () => {
      const ids = await candidates(['SEO'], ['seo'], [' SEO'], ['Seo', 'Web']);
      const results = await Promise.allSettled(ids.map((id) => service.activate(id)));
      expect(outcome(results).filter((s) => s === 'fulfilled')).toHaveLength(1);
      expect(activeIds()).toHaveLength(1);
    });

    it('concurrent activations with non-overlapping services all succeed', async () => {
      const [a, b, c] = await candidates(['SEO'], ['Business Website'], []);
      const results = await Promise.allSettled([service.activate(a), service.activate(b), service.activate(c)]);
      expect(outcome(results)).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
      expect(activeIds()).toEqual([a, b, c]);
    });

    it('changing the CRM services of an active template races safely with an activation', async () => {
      const [a, b] = await candidates(['Business Website'], ['SEO']);
      await service.activate(a);
      const results = await Promise.allSettled([service.update(a, { crm_services: ['seo'] }), service.activate(b)]);
      expect(outcome(results).sort()).toEqual(['fulfilled', 'rejected']);
      const claims = db.templates.filter((t) => t.is_active).flatMap((t) => t.crm_services ?? []).map((s: string) => s.toLowerCase());
      expect(claims.filter((s: string) => s === 'seo')).toHaveLength(1);
    });

    it('activation and CRM-service changes take the lock in a READ COMMITTED transaction; other writes do not', async () => {
      const [a] = await candidates(['SEO']);
      db.rawQueries.length = 0;
      db.transactions.length = 0;
      await service.activate(a);
      expect(db.rawQueries).toEqual(['SELECT id FROM proposal_templates ORDER BY id FOR UPDATE']);
      expect(db.transactions).toEqual([{ isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, maxWait: 5000, timeout: 15000 }]);

      await service.update(a, { crm_services: ['SEO', 'Local SEO'] });
      expect(db.rawQueries).toHaveLength(2);
      await service.update(a, { name: 'Renamed only' });
      await service.deactivate(a);
      await service.archive(a);
      await service.restore(a);
      expect(db.rawQueries).toHaveLength(2);
    });

    it('keeps the existing rules inside the lock: unpublished, archived, already active, missing', async () => {
      db.hooks.conflictCheckDelayMs = 0;
      const draftOnly = await make({ name: 'Draft only', service_key: 'draft-only' });
      await expect(service.activate(draftOnly.id)).rejects.toThrow(new ConflictException('Publish the template before activating it.'));
      const [a] = await candidates(['SEO']);
      await service.archive(a);
      await expect(service.activate(a)).rejects.toThrow(/archived/);
      await service.restore(a);
      await expect(service.activate(a)).resolves.toMatchObject({ is_active: true });
      await expect(service.activate(a)).resolves.toMatchObject({ is_active: true });
      await expect(service.activate(999)).rejects.toThrow(NotFoundException);
      await service.archive(a);
      await expect(service.update(a, { crm_services: ['Other'] })).rejects.toThrow(/archived/);
    });

    describe('lock errors', () => {
      const deadlock = () => known('P2034');
      const rawLockWait = () =>
        new Prisma.PrismaClientKnownRequestError('Lock wait timeout', { code: 'P2010', clientVersion: 'test', meta: { code: '1205' } });

      it('retries a deadlock / lock-wait failure and then succeeds', async () => {
        const [a] = await candidates(['SEO']);
        const real = db.prisma.$transaction.getMockImplementation();
        db.prisma.$transaction.mockRejectedValueOnce(deadlock()).mockRejectedValueOnce(rawLockWait()).mockImplementation(real);
        await expect(service.activate(a)).resolves.toMatchObject({ is_active: true });
        expect(db.prisma.$transaction).toHaveBeenCalledTimes(3 + 1); // + the publish transaction in candidates()
      });

      it('gives up after 3 attempts with 409 and writes nothing', async () => {
        const [a] = await candidates(['SEO']);
        db.prisma.$transaction.mockClear();
        db.prisma.$transaction.mockRejectedValue(deadlock());
        await expect(service.activate(a)).rejects.toThrow(new ConflictException('Another proposal template change is in progress. Please try again.'));
        expect(db.prisma.$transaction).toHaveBeenCalledTimes(3);
        expect(activeIds()).toEqual([]);
      });

      it('a transaction timeout is a 409 without retry; other errors are not swallowed', async () => {
        const [a] = await candidates(['SEO']);
        db.prisma.$transaction.mockClear();
        db.prisma.$transaction.mockRejectedValueOnce(known('P2028'));
        await expect(service.activate(a)).rejects.toThrow(ConflictException);
        expect(db.prisma.$transaction).toHaveBeenCalledTimes(1);

        db.prisma.$transaction.mockRejectedValueOnce(new Error('connection lost'));
        await expect(service.activate(a)).rejects.toThrow('connection lost');
      });
    });
  });

  describe('immutability of published versions', () => {
    it('a full lifecycle only ever reads and creates version rows', async () => {
      const t = await published({ crm_services: ['SEO'] });
      await service.activate(t.id);
      await service.update(t.id, { name: 'Renamed template' });
      await service.saveDraft(t.id, { content: publishable('v2'), revision: 1 }, ADMIN);
      await service.publish(t.id, { revision: 2 }, ADMIN);
      await service.restoreVersionToDraft(t.id, db.versions[0].id, { revision: 3 }, ADMIN);
      await service.discardDraft(t.id, 4, ADMIN);
      await service.duplicate(t.id, { name: 'Copy', service_key: 'copy' }, ADMIN);
      await service.deactivate(t.id);
      await service.archive(t.id);
      await service.restore(t.id);
      await service.listVersions(t.id);
      await service.findOptions();
      await expect(service.remove(t.id)).rejects.toThrow(ConflictException);

      expect([...new Set(db.versionCalls)].sort()).toEqual(['create', 'findFirst', 'findMany', 'findUnique']);
      expect(db.versions.map((v) => v.content)).toEqual([publishable(), publishable('v2')]);
    });

    it('the module source has no update or delete path for versions and no startup seeding', () => {
      const dir = __dirname;
      const source = fs
        .readdirSync(dir)
        .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))
        .map((f) => fs.readFileSync(path.join(dir, f), 'utf8'))
        .join('\n');
      expect(source).not.toMatch(/proposalTemplateVersion\s*\.\s*(update|updateMany|upsert|delete|deleteMany)\b/);
      expect(source).not.toMatch(/\bonModuleInit\s*\(|implements\s+OnModuleInit|onApplicationBootstrap\s*\(/);
    });
  });

  describe('starter blueprints', () => {
    it('lists the built-in starters without touching the database', () => {
      const starters = service.listStarters();
      expect(starters.map((s) => s.key)).toEqual([
        'standard-website',
        'aura-website-development',
        'ksfe-meta-ads',
        'sg-social-media-marketing',
        'falcon-seo-aeo-geo-gbp',
        'meral-logo-branding',
      ]);
      expect(db.templates).toHaveLength(0);
      // Copies: changing one does not change the next call's result
      (starters[0].content as any).sections.push('b_x');
      expect((service.listStarters()[0].content as any).sections).not.toContain('b_x');
    });

    it('a template can be created from a starter (draft only, inactive, no version)', async () => {
      const [starter] = service.listStarters();
      const t = await service.create({ name: 'Standard Website', service_key: 'standard-website', content: starter.content }, ADMIN);
      expect(t.is_active).toBe(false);
      expect(t.version_count).toBe(0);
      expect(t.draft_content).toEqual(starter.content);
    });
  });

  describe('preview PDF (read-only)', () => {
    const state = () => JSON.stringify({ templates: db.templates, versions: db.versions });
    const renderedConfig = () => pdf.generateProposalPdf.mock.calls[0][1];
    const renderedProposal = () => pdf.generateProposalPdf.mock.calls[0][0];

    it('renders the draft with sample data and writes nothing', async () => {
      const t = await make({ content: publishable() });
      const before = state();
      const { buffer, filename } = await service.previewPdf(t.id, {});
      expect(buffer.toString()).toBe('%PDF-1.4 preview');
      expect(filename).toBe(`proposal-template-${t.id}-preview.pdf`);
      expect(state()).toBe(before); // no draft, revision, version or status change
      expect(db.versionCalls.filter((c) => c !== 'findFirst' && c !== 'findMany' && c !== 'findUnique')).toEqual([]);
      expect(renderedConfig()).toMatchObject({
        content_schema: 1,
        sections: ['cover', 'b_intro'],
        blocks: { b_intro: { type: 'TEXT', data: { text: 'Hello Sample Client (Preview)' } } }, // placeholder filled
        cover_page: { title: 'Sample Proposal (Template Preview)', preparedForCompany: 'Sample Company (Preview Data)' },
      });
      expect(renderedProposal()).toMatchObject({ id: null, title: 'Sample Proposal (Template Preview)', subtotal: 75000, amount: 75000 });
    });

    it('previews the latest version when there is no draft, or a chosen version', async () => {
      const t = await published({}, publishable('version one'));
      await service.saveDraft(t.id, { content: publishable('draft two'), revision: 1 }, ADMIN);
      await service.previewPdf(t.id, { source: 'version', version_id: t.latest_version!.id });
      expect(renderedConfig().blocks.b_intro.data.text).toBe('version one');

      await service.discardDraft(t.id, 2, ADMIN);
      pdf.generateProposalPdf.mockClear();
      await service.previewPdf(t.id, undefined);
      expect(renderedConfig().blocks.b_intro.data.text).toBe('version one');
    });

    it('previews unsaved editor content without saving it', async () => {
      const t = await make({ content: publishable('saved') });
      const before = state();
      await service.previewPdf(t.id, { content: publishable('unsaved') });
      expect(renderedConfig().blocks.b_intro.data.text).toBe('unsaved');
      expect(state()).toBe(before);
    });

    it('uses the template default pricing through the proposal rules', async () => {
      const content = {
        ...publishable(),
        pricing_defaults: { items: [{ service: 'SEO Setup', qty: 2, rate: 5000, discount: 1000, tax: 180 }], discount: 180 },
      };
      const t = await make({ content });
      await service.previewPdf(t.id, {});
      expect(renderedProposal()).toMatchObject({ subtotal: 9180, discount: 180, amount: 9000 });
      expect(renderedConfig().pricing.items[0]).toMatchObject({ service: 'SEO Setup', cost: 9180, qty: 2, rate: 5000 });
    });

    it('validates the content before rendering (400, nothing rendered)', async () => {
      const t = await make({ content: publishable() });
      const bad = { sections: ['cover', 'b_x'], blocks: { b_x: { type: 'SCRIPT', title: 'x', data: {} } } };
      await expect(service.previewPdf(t.id, { content: bad })).rejects.toThrow(BadRequestException);
      const gallery = { sections: ['b_g'], blocks: { b_g: { type: 'IMAGE_GALLERY', title: 'x', data: {} } } };
      await expect(service.previewPdf(t.id, { content: gallery })).rejects.toThrow(BadRequestException);
      const markup = { sections: ['b_r'], blocks: { b_r: { type: 'RICH_TEXT', title: 'x', data: { html: '<img src=x>' } } } };
      await expect(service.previewPdf(t.id, { content: markup })).rejects.toThrow(BadRequestException);
      expect(pdf.generateProposalPdf).not.toHaveBeenCalled();
    });

    it('rejects bad requests', async () => {
      const t = await make({ content: publishable() });
      await expect(service.previewPdf(999, {})).rejects.toThrow(NotFoundException);
      await expect(service.previewPdf(t.id, { source: 'live' })).rejects.toThrow(BadRequestException);
      await expect(service.previewPdf(t.id, { source: 'version' })).rejects.toThrow(BadRequestException);
      await expect(service.previewPdf(t.id, { source: 'version', version_id: 5 })).rejects.toThrow(NotFoundException);
      await expect(service.previewPdf(t.id, { source: 'version', content: publishable() })).rejects.toThrow(BadRequestException);
      await expect(service.previewPdf(t.id, { revision: 0 })).rejects.toThrow(BadRequestException);
      await expect(service.previewPdf(t.id, [] as any)).rejects.toThrow(BadRequestException);
      await service.discardDraft(t.id, 0, ADMIN);
      await expect(service.previewPdf(t.id, {})).rejects.toThrow('This template has no content to preview.');
    });

    it('turns renderer errors into controlled errors', async () => {
      const t = await make({ content: publishable() });
      pdf.generateProposalPdf.mockRejectedValueOnce(
        new Error('Command failed: python x\nTEMPLATE_BLOCK_ERROR: blocks.b_intro.type: Unknown block type \'X\'.\n'),
      );
      await expect(service.previewPdf(t.id, {})).rejects.toThrow(
        new BadRequestException("The template cannot be rendered: blocks.b_intro.type: Unknown block type 'X'."),
      );
      pdf.generateProposalPdf.mockRejectedValueOnce(new Error('spawn python ENOENT'));
      await expect(service.previewPdf(t.id, {})).rejects.toThrow(new InternalServerErrorException('The template preview could not be generated.'));
    });

    it('archived templates can still be previewed (read-only)', async () => {
      const t = await published();
      await service.archive(t.id);
      await expect(service.previewPdf(t.id, {})).resolves.toMatchObject({ filename: expect.any(String) });
    });
  });

  describe('editing a document starter (N1: document variables and text)', () => {
    const ksfe = () => JSON.parse(JSON.stringify(service.listStarters().find((s) => s.key === 'ksfe-meta-ads')!.content));
    const withVariable = (content: any, key: string, value: string) => {
      const copy = JSON.parse(JSON.stringify(content));
      copy.variables = copy.variables.map((v: any) => (v.key === key ? { ...v, value } : v));
      return copy;
    };

    it('edits survive save and reload, show in the preview, and publish as a new version; earlier versions never change', async () => {
      const original = ksfe();
      const t = await service.create({ name: 'KSFE Meta Ads', service_key: 'ksfe-meta-ads', content: original }, ADMIN);
      await service.publish(t.id, { revision: 0 }, ADMIN);
      const v1 = JSON.parse(JSON.stringify(db.versions[0]));

      // Edit a variable and a table cell in the draft, save, reload
      const edited = withVariable(original, 'client_short_name', 'ACME Chits');
      edited.blocks.b_creative_rates.data.rows[0].cells[1] = '<b>₹ 350 per creative</b>';
      await service.saveDraft(t.id, { content: edited, revision: 1 }, ADMIN);
      const reloaded = await service.findOne(t.id);
      expect(reloaded.draft_content).toEqual(edited);
      expect(reloaded.draft_content.variables.find((v: any) => v.key === 'client_short_name').value).toBe('ACME Chits');

      // The draft preview renders the edited values (filled in), the stored draft keeps the {{placeholders}}
      await service.previewPdf(t.id, {});
      const rendered = JSON.stringify(pdf.generateProposalPdf.mock.calls[0][1]);
      expect(rendered).toContain('paid directly by ACME Chits to Meta Platforms');
      expect(rendered).toContain('₹ 350 per creative');
      expect(rendered).not.toMatch(/KSFE|\{\{client_short_name\}\}/);
      expect(JSON.stringify(reloaded.draft_content)).toContain('{{client_short_name}}');

      // Publish: version 2 is the edited content; version 1 is unchanged (rows only ever created)
      await service.publish(t.id, { revision: 2 }, ADMIN);
      expect(db.versions.map((v) => v.version_number)).toEqual([1, 2]);
      expect(JSON.parse(JSON.stringify(db.versions[0]))).toEqual(v1);
      expect(db.versions[0].content).toEqual(original);
      expect(db.versions[1].content).toEqual(edited);
      expect(db.versions[1].content_sha256).not.toBe(v1.content_sha256);
      // Version rows are only ever read or created (never updated or deleted)
      expect(db.versionCalls.filter((c) => !['create', 'findFirst', 'findMany', 'findUnique', 'count'].includes(c))).toEqual([]);

      // Previewing version 1 still prints the original wording
      pdf.generateProposalPdf.mockClear();
      await service.previewPdf(t.id, { source: 'version', version_id: v1.id });
      expect(JSON.stringify(pdf.generateProposalPdf.mock.calls[0][1])).toContain('paid directly by KSFE to Meta Platforms');
    });

    it('an invalid variable value cannot be saved', async () => {
      const t = await service.create({ name: 'KSFE Meta Ads', service_key: 'ksfe-meta-ads', content: ksfe() }, ADMIN);
      await expect(service.saveDraft(t.id, { content: withVariable(ksfe(), 'client_short_name', '<b>X</b>'), revision: 0 }, ADMIN)).rejects.toThrow(
        BadRequestException,
      );
    });
  });
});
