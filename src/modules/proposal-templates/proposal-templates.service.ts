import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../core/prisma.service';
import { PdfService } from '../../core/pdf.service';
import { isPlainObject } from '../proposals/proposal-items';
import {
  TEMPLATE_CONTENT_SCHEMA_VERSION,
  assertValidTemplateContent,
  blankTemplateContent,
  templateContentSha256,
} from './template-content';
import { listStarterBlueprints } from './starter-blueprints';
import { buildTemplatePreview } from './template-preview';

/** Prefix of the renderer's message for typed block content it cannot render (generate_proposal_pdf.py). */
export const TEMPLATE_BLOCK_ERROR_MARKER = 'TEMPLATE_BLOCK_ERROR:';

/* ------------------------------------------------------------------------------------------------------------
 * Proposal Template Management (Phase 2: backend only).
 *
 * - A template has ONE editable draft (proposal_templates.draft_content) guarded by draft_revision (optimistic
 *   concurrency: every write that touches the draft names the revision it started from, a stale one gets 409).
 * - Publishing copies the validated draft into a NEW proposal_template_versions row (MAX+1) and clears the draft.
 *   Version rows are immutable: this service has no code path that updates or deletes one.
 * - The version offered for new proposals is the latest version of an active, non-archived template.
 * - Nothing here writes to proposals; existing proposals keep their own builder_config snapshot.
 * - No starter templates are seeded (no onModuleInit, no seed rows).
 * ------------------------------------------------------------------------------------------------------------ */

export const TEMPLATE_NAME_MIN = 3;
export const TEMPLATE_NAME_MAX = 150;
export const SERVICE_KEY_MAX = 80;
export const SERVICE_KEY_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const DESCRIPTION_MAX = 2000;
export const CRM_SERVICES_MAX = 50;
export const CRM_SERVICE_MAX_LENGTH = 150;
export const CHANGE_NOTES_MAX = 500;

const USER_REF = { select: { id: true, name: true } } as const;

/** The Prisma client or an interactive-transaction client. */
type Db = PrismaService | Prisma.TransactionClient;

/** Activation lock (withActivationLock): wait for a connection, run time, and attempts on deadlock / lock wait. */
export const ACTIVATION_LOCK_MAX_WAIT_MS = 5_000;
export const ACTIVATION_LOCK_TIMEOUT_MS = 15_000;
export const ACTIVATION_LOCK_ATTEMPTS = 3;

/**
 * Lock contention after which the transaction was rolled back and can be retried: Prisma's write-conflict /
 * deadlock error (P2034), or a raw query failing with MySQL/MariaDB 1213 (deadlock) or 1205 (lock wait timeout).
 */
export function isRetryableLockError(e: unknown): boolean {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (e.code === 'P2034') return true;
  const dbCode = String((e.meta as any)?.code ?? '');
  return e.code === 'P2010' && (dbCode === '1213' || dbCode === '1205');
}

/** The interactive transaction could not start in time or ran past its timeout (rolled back; not retried). */
export const isTransactionTimeout = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2028';

type Actor = { id?: number } | null | undefined;

const STATUSES = ['active', 'inactive', 'archived', 'all'] as const;
type ListStatus = (typeof STATUSES)[number];

const serviceKey = (s: string) => s.trim().toLowerCase();
const asStringList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []);

/** Fields of the template row returned by the admin API (never the draft itself, unless asked). */
const SUMMARY_SELECT = {
  id: true,
  name: true,
  service_key: true,
  description: true,
  crm_services: true,
  is_active: true,
  archived_at: true,
  draft_revision: true,
  draft_updated_at: true,
  created_at: true,
  updated_at: true,
  draft_updated_by: USER_REF,
  created_by: USER_REF,
  versions: {
    orderBy: { version_number: 'desc' as const },
    take: 1,
    select: { id: true, version_number: true, published_at: true },
  },
  _count: { select: { versions: true } },
} satisfies Prisma.ProposalTemplateSelect;

@Injectable()
export class ProposalTemplatesService {
  private readonly logger = new Logger(ProposalTemplatesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly pdf: PdfService,
  ) {}

  /* ----------------------------------------------- reads ------------------------------------------------ */

  async findAll(query: { status?: string; search?: string } = {}) {
    const status = (query.status ?? 'all').toLowerCase() as ListStatus;
    if (!STATUSES.includes(status)) throw new BadRequestException(`status must be one of: ${STATUSES.join(', ')}.`);
    const where: Prisma.ProposalTemplateWhereInput = {};
    if (status === 'active') Object.assign(where, { is_active: true, archived_at: null });
    if (status === 'inactive') Object.assign(where, { is_active: false, archived_at: null });
    if (status === 'archived') where.archived_at = { not: null };
    const search = typeof query.search === 'string' ? query.search.trim().slice(0, 150) : '';
    if (search) where.OR = [{ name: { contains: search } }, { service_key: { contains: search } }];

    const rows = await this.prisma.proposalTemplate.findMany({ where, select: SUMMARY_SELECT, orderBy: { name: 'asc' } });
    const withDraft = rows.length
      ? await this.prisma.proposalTemplate.findMany({
          where: { id: { in: rows.map((r) => r.id) }, NOT: { draft_content: { equals: Prisma.DbNull } } },
          select: { id: true },
        })
      : [];
    const draftIds = new Set(withDraft.map((r) => r.id));
    return rows.map((row) => this.toSummary(row, draftIds.has(row.id)));
  }

  async findOne(id: number) {
    const row = await this.prisma.proposalTemplate.findUnique({
      where: { id },
      select: { ...SUMMARY_SELECT, draft_content: true },
    });
    if (!row) throw new NotFoundException('Proposal template not found.');
    const latest = row.versions[0]
      ? await this.prisma.proposalTemplateVersion.findUnique({
          where: { id: row.versions[0].id },
          select: {
            id: true,
            version_number: true,
            schema_version: true,
            content: true,
            content_sha256: true,
            change_notes: true,
            published_at: true,
            published_by: USER_REF,
          },
        })
      : null;
    const { draft_content, ...rest } = row;
    return { ...this.toSummary(rest, draft_content !== null), draft_content, latest_version: latest };
  }

  async listVersions(id: number) {
    await this.requireTemplate(id);
    return this.prisma.proposalTemplateVersion.findMany({
      where: { template_id: id },
      orderBy: { version_number: 'desc' },
      select: {
        id: true,
        version_number: true,
        schema_version: true,
        content_sha256: true,
        change_notes: true,
        published_at: true,
        published_by: USER_REF,
      },
    });
  }

  async findVersion(id: number, versionId: number) {
    const version = await this.prisma.proposalTemplateVersion.findFirst({
      where: { id: versionId, template_id: id },
      select: {
        id: true,
        template_id: true,
        version_number: true,
        schema_version: true,
        content: true,
        content_sha256: true,
        change_notes: true,
        published_at: true,
        published_by: USER_REF,
      },
    });
    if (!version) throw new NotFoundException('Template version not found.');
    return version;
  }

  /* -------------------------------------- options for proposal users -------------------------------------- */

  /** Active, non-archived templates that have a published version. Metadata only, never content. */
  async findOptions() {
    const rows = await this.prisma.proposalTemplate.findMany({
      where: { is_active: true, archived_at: null, versions: { some: {} } },
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        service_key: true,
        description: true,
        crm_services: true,
        versions: { orderBy: { version_number: 'desc' }, take: 1, select: { id: true, version_number: true } },
      },
    });
    return rows
      .filter((r) => r.versions.length)
      .map((r) => ({
        id: r.id,
        name: r.name,
        service_key: r.service_key,
        description: r.description,
        crm_services: asStringList(r.crm_services),
        version_id: r.versions[0].id,
        version_number: r.versions[0].version_number,
      }));
  }

  /** The active template mapped to a CRM service value (case-insensitive, trimmed), or null. */
  async findForService(service: unknown) {
    if (typeof service !== 'string' || !service.trim()) throw new BadRequestException('service is required.');
    if (service.length > CRM_SERVICE_MAX_LENGTH) throw new BadRequestException(`service is at most ${CRM_SERVICE_MAX_LENGTH} characters.`);
    const wanted = serviceKey(service);
    const match = (await this.findOptions())
      .sort((a, b) => a.id - b.id)
      .find((t) => t.crm_services.some((s) => serviceKey(s) === wanted));
    if (!match) return { template: null };
    const { id, name, service_key, version_id, version_number } = match;
    return { template: { id, name, service_key, version_id, version_number } };
  }

  /* ---------------------------------------------- metadata ---------------------------------------------- */

  async create(body: any, user: Actor) {
    const input = this.requireObject(body);
    this.rejectUnknown(input, ['name', 'service_key', 'description', 'crm_services', 'content']);
    const name = this.parseName(input.name);
    const key = this.parseServiceKey(input.service_key);
    const description = input.description === undefined ? null : this.parseDescription(input.description);
    const crmServices = this.parseCrmServices(input.crm_services);
    const content = input.content === undefined ? blankTemplateContent() : input.content;
    const validation = assertValidTemplateContent(content, 'draft');

    const actorId = this.actorId(user);
    const created = await this.write(() =>
      this.prisma.proposalTemplate.create({
        data: {
          name,
          service_key: key,
          description: description ?? null,
          crm_services: crmServices?.length ? crmServices : Prisma.DbNull,
          is_active: false,
          draft_content: content as Prisma.InputJsonValue,
          draft_revision: 0,
          draft_updated_at: new Date(),
          draft_updated_by_id: actorId,
          created_by_id: actorId,
        },
        select: { id: true },
      }),
    );
    return { ...(await this.findOne(created.id)), validation: { warnings: validation.warnings } };
  }

  async update(id: number, body: any) {
    const input = this.requireObject(body);
    this.rejectUnknown(input, ['name', 'service_key', 'description', 'crm_services']);
    const apply = async (db: Db) => {
      const template = await this.requireTemplate(id, db);
      this.requireNotArchived(template);
      const data: Prisma.ProposalTemplateUpdateInput = {};
      if (input.name !== undefined) data.name = this.parseName(input.name);
      if (input.description !== undefined) data.description = this.parseDescription(input.description) ?? null;
      if (input.service_key !== undefined) {
        const key = this.parseServiceKey(input.service_key);
        if (key !== template.service_key) {
          if (template._count.versions > 0) {
            throw new ConflictException('The service key cannot be changed after the template has been published.');
          }
          data.service_key = key;
        }
      }
      if (input.crm_services !== undefined) {
        const services = this.parseCrmServices(input.crm_services);
        if (template.is_active) await this.assertNoCrmConflicts(id, services ?? [], db);
        data.crm_services = services?.length ? services : Prisma.DbNull;
      }
      if (Object.keys(data).length) await db.proposalTemplate.update({ where: { id }, data, select: { id: true } });
    };
    // Changing CRM services can create a claim, so it takes the same lock as activation.
    await this.write(() => (input.crm_services !== undefined ? this.withActivationLock(apply) : apply(this.prisma)));
    return this.findOne(id);
  }

  /* ------------------------------------------------ draft ------------------------------------------------ */

  async saveDraft(id: number, body: any, user: Actor) {
    const input = this.requireObject(body);
    this.rejectUnknown(input, ['content', 'revision']);
    const revision = this.parseRevision(input.revision);
    if (input.content === undefined) throw new BadRequestException('content is required.');
    this.requireNotArchived(await this.requireTemplate(id));
    const validation = assertValidTemplateContent(input.content, 'draft');

    const now = new Date();
    await this.claimDraft(id, revision, {
      draft_content: input.content as Prisma.InputJsonValue,
      draft_updated_at: now,
      draft_updated_by_id: this.actorId(user),
    });
    return { id, draft_revision: revision + 1, draft_updated_at: now, validation: { warnings: validation.warnings } };
  }

  async discardDraft(id: number, revisionParam: unknown, user: Actor) {
    const revision = this.parseRevision(revisionParam);
    this.requireNotArchived(await this.requireTemplate(id));
    const now = new Date();
    await this.claimDraft(id, revision, { draft_content: Prisma.DbNull, draft_updated_at: now, draft_updated_by_id: this.actorId(user) });
    return { id, draft_revision: revision + 1 };
  }

  /** Copies a published version into the draft (publishing it again creates a new version number). */
  async restoreVersionToDraft(id: number, versionId: number, body: any, user: Actor) {
    const input = this.requireObject(body);
    this.rejectUnknown(input, ['revision']);
    const revision = this.parseRevision(input.revision);
    this.requireNotArchived(await this.requireTemplate(id));
    const version = await this.findVersion(id, versionId);
    const validation = assertValidTemplateContent(version.content, 'draft');
    const now = new Date();
    await this.claimDraft(id, revision, {
      draft_content: version.content as Prisma.InputJsonValue,
      draft_updated_at: now,
      draft_updated_by_id: this.actorId(user),
    });
    return {
      id,
      draft_revision: revision + 1,
      restored_from: { id: version.id, version_number: version.version_number },
      validation: { warnings: validation.warnings },
    };
  }

  /* ----------------------------------------------- publish ----------------------------------------------- */

  async publish(id: number, body: any, user: Actor) {
    const input = this.requireObject(body);
    this.rejectUnknown(input, ['revision', 'change_notes']);
    const revision = this.parseRevision(input.revision);
    const changeNotes = this.parseChangeNotes(input.change_notes);
    const actorId = this.actorId(user);

    const version = await this.write(() =>
      this.prisma.$transaction(async (tx) => {
        const template = await tx.proposalTemplate.findUnique({
          where: { id },
          select: { id: true, archived_at: true, draft_revision: true, draft_content: true },
        });
        if (!template) throw new NotFoundException('Proposal template not found.');
        this.requireNotArchived(template);
        if (template.draft_revision !== revision) throw this.staleRevision();
        if (template.draft_content === null) throw new BadRequestException('There are no draft changes to publish.');

        const content = template.draft_content;
        assertValidTemplateContent(content, 'publish');
        const sha = templateContentSha256(content);
        const latest = await tx.proposalTemplateVersion.findFirst({
          where: { template_id: id },
          orderBy: { version_number: 'desc' },
          select: { version_number: true, content_sha256: true },
        });
        if (latest && latest.content_sha256 === sha) {
          throw new BadRequestException(`Nothing changed since version ${latest.version_number}; there is nothing to publish.`);
        }

        // Claim the draft: only the request that still holds the revision may publish it.
        const claimed = await tx.proposalTemplate.updateMany({
          where: { id, draft_revision: revision, archived_at: null },
          data: { draft_content: Prisma.DbNull, draft_revision: { increment: 1 } },
        });
        if (claimed.count !== 1) throw this.staleRevision();

        return tx.proposalTemplateVersion.create({
          data: {
            template_id: id,
            version_number: (latest?.version_number ?? 0) + 1,
            schema_version: TEMPLATE_CONTENT_SCHEMA_VERSION,
            content: content as Prisma.InputJsonValue,
            content_sha256: sha,
            change_notes: changeNotes,
            published_by_id: actorId,
          },
          select: { id: true, version_number: true, content_sha256: true, published_at: true },
        });
      }),
    );
    return { version, draft_revision: revision + 1 };
  }

  /* ------------------------------------------------ status ------------------------------------------------ */

  async activate(id: number) {
    // Checks and write under the activation lock (see withActivationLock): concurrent activations that claim
    // the same CRM service are serialized, and the later one sees the earlier one and gets 409.
    await this.withActivationLock(async (tx) => {
      const template = await this.requireTemplate(id, tx);
      this.requireNotArchived(template);
      if (template._count.versions === 0) throw new ConflictException('Publish the template before activating it.');
      if (!template.is_active) {
        await this.assertNoCrmConflicts(id, asStringList(template.crm_services), tx);
        await tx.proposalTemplate.update({ where: { id }, data: { is_active: true }, select: { id: true } });
      }
    });
    return this.findOne(id);
  }

  async deactivate(id: number) {
    const template = await this.requireTemplate(id);
    if (template.is_active) {
      await this.prisma.proposalTemplate.update({ where: { id }, data: { is_active: false }, select: { id: true } });
    }
    return this.findOne(id);
  }

  /** Archive = soft delete: inactive and read-only, restorable. */
  async archive(id: number) {
    const template = await this.requireTemplate(id);
    if (!template.archived_at) {
      await this.prisma.proposalTemplate.update({
        where: { id },
        data: { archived_at: new Date(), is_active: false },
        select: { id: true },
      });
    }
    return this.findOne(id);
  }

  /** Un-archive. The template comes back inactive; activating it re-checks CRM service conflicts. */
  async restore(id: number) {
    const template = await this.requireTemplate(id);
    if (template.archived_at) {
      await this.prisma.proposalTemplate.update({ where: { id }, data: { archived_at: null, is_active: false }, select: { id: true } });
    }
    return this.findOne(id);
  }

  /** Hard delete, only for a template that was never published (no version can be referenced by a proposal). */
  async remove(id: number) {
    const template = await this.requireTemplate(id);
    if (template._count.versions > 0) {
      throw new ConflictException('A published template cannot be deleted; archive it instead.');
    }
    try {
      await this.prisma.proposalTemplate.delete({ where: { id } });
    } catch (e) {
      // A version published concurrently: the RESTRICT foreign key refuses the delete
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2003') {
        throw new ConflictException('A published template cannot be deleted; archive it instead.');
      }
      throw e;
    }
  }

  /* ---------------------------------------------- duplicate ---------------------------------------------- */

  /** New inactive template whose draft is the source's draft, else its latest version. CRM services are not copied. */
  async duplicate(id: number, body: any, user: Actor) {
    const input = this.requireObject(body);
    this.rejectUnknown(input, ['name', 'service_key', 'description']);
    const name = this.parseName(input.name);
    const key = this.parseServiceKey(input.service_key);
    const source = await this.prisma.proposalTemplate.findUnique({
      where: { id },
      select: {
        description: true,
        draft_content: true,
        versions: { orderBy: { version_number: 'desc' }, take: 1, select: { content: true } },
      },
    });
    if (!source) throw new NotFoundException('Proposal template not found.');
    const description = input.description === undefined ? source.description : this.parseDescription(input.description);
    const content = source.draft_content ?? source.versions[0]?.content ?? blankTemplateContent();

    const actorId = this.actorId(user);
    const created = await this.write(() =>
      this.prisma.proposalTemplate.create({
        data: {
          name,
          service_key: key,
          description: description ?? null,
          crm_services: Prisma.DbNull,
          is_active: false,
          draft_content: content as Prisma.InputJsonValue,
          draft_revision: 0,
          draft_updated_at: new Date(),
          draft_updated_by_id: actorId,
          created_by_id: actorId,
        },
        select: { id: true },
      }),
    );
    return this.findOne(created.id);
  }

  /* ---------------------------------------- starters and preview ---------------------------------------- */

  /** Built-in starter blueprints (code, not database rows) an admin can create a template from. */
  listStarters() {
    return listStarterBlueprints();
  }

  /**
   * Preview PDF of a template with fixed sample data, through the proposal PDF renderer. Read-only: nothing is
   * written (no proposal, no version, no draft or revision change).
   * Body: { source?: 'draft' | 'version', version_id?, content? }
   * - content: unsaved content from the editor (validated like a draft save);
   * - source 'version' + version_id: that published version;
   * - source 'draft' (default): the draft, else the latest version.
   */
  async previewPdf(id: number, body: unknown): Promise<{ buffer: Buffer; filename: string }> {
    const input = body === undefined || body === null ? {} : this.requireObject(body);
    this.rejectUnknown(input, ['source', 'version_id', 'content']);
    const source = input.source ?? 'draft';
    if (source !== 'draft' && source !== 'version') throw new BadRequestException("source must be 'draft' or 'version'.");
    if (input.content !== undefined && source !== 'draft') {
      throw new BadRequestException("content can only be previewed with source 'draft'.");
    }

    const template = await this.prisma.proposalTemplate.findUnique({
      where: { id },
      select: {
        id: true,
        draft_content: true,
        versions: { orderBy: { version_number: 'desc' }, take: 1, select: { content: true } },
      },
    });
    if (!template) throw new NotFoundException('Proposal template not found.');

    let content: unknown;
    if (input.content !== undefined) {
      content = input.content;
    } else if (source === 'version') {
      const versionId = Number(input.version_id);
      if (!Number.isInteger(versionId) || versionId <= 0) throw new BadRequestException('version_id is required.');
      content = (await this.findVersion(id, versionId)).content;
    } else {
      content = template.draft_content ?? template.versions[0]?.content ?? null;
      if (content === null) throw new BadRequestException('This template has no content to preview.');
    }

    assertValidTemplateContent(content, 'draft');
    const preview = buildTemplatePreview(content as Record<string, any>);

    let buffer: Buffer;
    try {
      buffer = await this.pdf.generateProposalPdf(preview.proposal, preview.builderConfig);
    } catch (e) {
      const message = String((e as any)?.message ?? '');
      const at = message.indexOf(TEMPLATE_BLOCK_ERROR_MARKER);
      if (at >= 0) {
        const detail = message.slice(at + TEMPLATE_BLOCK_ERROR_MARKER.length).split(/\r?\n/)[0].trim();
        throw new BadRequestException(`The template cannot be rendered: ${detail}`);
      }
      this.logger.error(`Template ${id} preview PDF failed: ${message.split(/\r?\n/)[0]}`);
      throw new InternalServerErrorException('The template preview could not be generated.');
    }
    return { buffer, filename: `proposal-template-${id}-preview.pdf` };
  }

  /* ----------------------------------------------- helpers ----------------------------------------------- */

  private toSummary(row: any, hasDraft: boolean) {
    const { versions, _count, ...rest } = row;
    const latest = versions?.[0];
    return {
      ...rest,
      crm_services: asStringList(row.crm_services),
      has_draft: hasDraft,
      version_count: _count?.versions ?? 0,
      latest_version: latest ? { id: latest.id, version_number: latest.version_number, published_at: latest.published_at } : null,
    };
  }

  private async requireTemplate(id: number, db: Db = this.prisma) {
    const template = await db.proposalTemplate.findUnique({
      where: { id },
      select: {
        id: true,
        service_key: true,
        crm_services: true,
        is_active: true,
        archived_at: true,
        draft_revision: true,
        _count: { select: { versions: true } },
      },
    });
    if (!template) throw new NotFoundException('Proposal template not found.');
    return template;
  }

  private requireNotArchived(template: { archived_at: Date | null }) {
    if (template.archived_at) throw new ConflictException('This template is archived; restore it before changing it.');
  }

  /** Writes the draft only if it is still at `revision` (and the template is not archived); 409 otherwise. */
  private async claimDraft(id: number, revision: number, data: Prisma.ProposalTemplateUncheckedUpdateManyInput) {
    const result = await this.prisma.proposalTemplate.updateMany({
      where: { id, draft_revision: revision, archived_at: null },
      data: { ...data, draft_revision: { increment: 1 } },
    });
    if (result.count !== 1) {
      this.requireNotArchived(await this.requireTemplate(id));
      throw this.staleRevision();
    }
  }

  private staleRevision() {
    return new ConflictException('This template was changed by someone else. Reload it and apply your changes again.');
  }

  /**
   * Runs `fn` in a transaction that first takes the proposal-template activation lock.
   *
   * Why: "a CRM service value is claimed by at most one active template" spans several rows, so no unique
   * key can enforce it, and a check-then-update in two concurrent requests could both pass the check.
   * Every write that can create such a claim (activating a template, changing the CRM services of a
   * template) runs here, so those writes are serialized:
   * - `SELECT ... FOR UPDATE` over every proposal_templates row (ordered by id: all callers lock in the same
   *   order, so they cannot deadlock each other) blocks a second request until the first commits or rolls
   *   back. The table is small (one row per template) and the lock is held for a few short queries.
   * - READ COMMITTED: every read after the lock sees the latest committed rows, including what the request
   *   that held the lock just committed, so the second request sees the first activation and gets 409.
   * - A template created while the lock is held cannot be activated without also taking the lock.
   * Deadlock / lock-wait errors are retried (the transaction was rolled back, nothing was written); if the lock
   * still cannot be obtained, or the transaction times out, the request fails with 409 and nothing is written.
   */
  private async withActivationLock<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.prisma.$transaction(
          async (tx) => {
            await tx.$queryRaw`SELECT id FROM proposal_templates ORDER BY id FOR UPDATE`;
            return fn(tx);
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
            maxWait: ACTIVATION_LOCK_MAX_WAIT_MS,
            timeout: ACTIVATION_LOCK_TIMEOUT_MS,
          },
        );
      } catch (e) {
        if (isRetryableLockError(e) && attempt < ACTIVATION_LOCK_ATTEMPTS) continue;
        if (isRetryableLockError(e) || isTransactionTimeout(e)) {
          throw new ConflictException('Another proposal template change is in progress. Please try again.');
        }
        throw e;
      }
    }
  }

  /** CRM service values may be claimed by at most one active template. */
  private async assertNoCrmConflicts(id: number, services: string[], db: Db = this.prisma) {
    if (!services.length) return;
    const mine = new Set(services.map(serviceKey));
    const others = await db.proposalTemplate.findMany({
      where: { id: { not: id }, is_active: true, archived_at: null },
      select: { id: true, name: true, crm_services: true },
    });
    const conflicts = others.flatMap((o) =>
      asStringList(o.crm_services)
        .filter((s) => mine.has(serviceKey(s)))
        .map((s) => `"${s}" (${o.name})`),
    );
    if (conflicts.length) {
      throw new ConflictException(`These CRM services are already used by another active template: ${conflicts.join(', ')}.`);
    }
  }

  /** Runs a write; unique-key violations become 409 with a field-specific message. */
  private async write<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const target = String((e.meta as any)?.target ?? '');
        if (target.includes('service_key')) throw new ConflictException('Another template already uses this service key.');
        if (target.includes('name')) throw new ConflictException('Another template already uses this name.');
        if (target.includes('version_number')) throw this.staleRevision();
        throw new ConflictException('This template conflicts with an existing one.');
      }
      throw e;
    }
  }

  private actorId(user: Actor): number | null {
    const id = Number(user?.id);
    return Number.isInteger(id) && id > 0 ? id : null;
  }

  private requireObject(body: unknown): Record<string, any> {
    if (!isPlainObject(body)) throw new BadRequestException('Request body must be an object.');
    return body;
  }

  private rejectUnknown(input: Record<string, unknown>, allowed: string[]) {
    const unknown = Object.keys(input).filter((k) => !allowed.includes(k));
    if (unknown.length) throw new BadRequestException(`Unknown field(s): ${unknown.join(', ')}.`);
  }

  private parseName(v: unknown): string {
    if (typeof v !== 'string') throw new BadRequestException('name is required.');
    const name = v.trim();
    if (name.length < TEMPLATE_NAME_MIN || name.length > TEMPLATE_NAME_MAX) {
      throw new BadRequestException(`name must be ${TEMPLATE_NAME_MIN}–${TEMPLATE_NAME_MAX} characters.`);
    }
    return name;
  }

  private parseServiceKey(v: unknown): string {
    if (typeof v !== 'string' || !v.trim()) throw new BadRequestException('service_key is required.');
    const key = v.trim();
    if (key.length > SERVICE_KEY_MAX || !SERVICE_KEY_PATTERN.test(key)) {
      throw new BadRequestException(
        `service_key must be lowercase letters and digits separated by single hyphens (e.g. "seo-aeo-geo"), at most ${SERVICE_KEY_MAX} characters.`,
      );
    }
    return key;
  }

  private parseDescription(v: unknown): string | null {
    if (v === null) return null;
    if (typeof v !== 'string') throw new BadRequestException('description must be text.');
    const description = v.trim();
    if (description.length > DESCRIPTION_MAX) throw new BadRequestException(`description is at most ${DESCRIPTION_MAX} characters.`);
    return description || null;
  }

  /** Trimmed, de-duplicated (case-insensitive) CRM service values; null clears the mapping. */
  private parseCrmServices(v: unknown): string[] | null | undefined {
    if (v === undefined) return undefined;
    if (v === null) return null;
    if (!Array.isArray(v)) throw new BadRequestException('crm_services must be a list of service names.');
    if (v.length > CRM_SERVICES_MAX) throw new BadRequestException(`crm_services can have at most ${CRM_SERVICES_MAX} entries.`);
    const seen = new Set<string>();
    const out: string[] = [];
    v.forEach((s, i) => {
      if (typeof s !== 'string' || !s.trim()) throw new BadRequestException(`crm_services[${i}] must be a service name.`);
      const value = s.trim();
      if (value.length > CRM_SERVICE_MAX_LENGTH) {
        throw new BadRequestException(`crm_services[${i}] is at most ${CRM_SERVICE_MAX_LENGTH} characters.`);
      }
      if (seen.has(serviceKey(value))) return;
      seen.add(serviceKey(value));
      out.push(value);
    });
    return out;
  }

  private parseRevision(v: unknown): number {
    const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) {
      throw new BadRequestException('revision is required: send the draft_revision you loaded.');
    }
    return n;
  }

  private parseChangeNotes(v: unknown): string | null {
    if (v === undefined || v === null) return null;
    if (typeof v !== 'string') throw new BadRequestException('change_notes must be text.');
    const notes = v.trim();
    if (notes.length > CHANGE_NOTES_MAX) throw new BadRequestException(`change_notes is at most ${CHANGE_NOTES_MAX} characters.`);
    return notes || null;
  }
}
