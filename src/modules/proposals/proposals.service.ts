import { Injectable, NotFoundException, BadRequestException, ForbiddenException, InternalServerErrorException } from '@nestjs/common';
import { PrismaService } from '../../core/prisma.service';
import { PdfService } from '../../core/pdf.service';
import { MailerService } from '../../core/mailer.service';
import { formatUserResponse } from '../users/user.serializer';
import { isClientUser } from '../../core/utils/role-access.util';
import {
  isPlainObject,
  normalizeProposalItems,
  pricingSnapshot,
  reconcilePricingLines,
  resolveProposalTotals,
  touchesProposalTotals,
} from './proposal-items';
import {
  assertValidProposalBlocks,
  isTemplateProposalConfig,
  materializeTemplateProposal,
  parseTemplateId,
  withServerOwnedKeys,
} from './proposal-template';
import { TEMPLATE_CONTENT_SCHEMA_VERSION } from '../proposal-templates/template-content';

/** Prefix of the PDF renderer's message for typed block content it cannot render (generate_proposal_pdf.py). */
const TEMPLATE_BLOCK_ERROR_MARKER = 'TEMPLATE_BLOCK_ERROR:';

@Injectable()
export class ProposalsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pdfService: PdfService,
    private readonly mailerService: MailerService,
  ) {}

  private formatProposal(p: any) {
    if (!p) return null;
    return {
      id: p.id,
      lead: p.lead_id,
      leadId: p.lead_id,
      leadName: p.lead ? p.lead.name : null,
      leadEmail: p.lead ? p.lead.email : null,
      leadPhone: p.lead ? p.lead.phone : null,
      title: p.title,
      description: p.description || '',
      project_overview: p.project_overview || '',
      subtotal: p.subtotal ? Number(p.subtotal) : 0,
      discount: p.discount ? Number(p.discount) : 0,
      amount: p.amount ? Number(p.amount) : 0,
      status: p.status || 'draft',
      client: p.client_id,
      project: p.project_id,
      is_converted: p.is_converted || false,
      builder_config: p.builder_config || {},
      created_at: p.created_at ? p.created_at.toISOString() : null,
      last_sent_at: p.last_sent_at ? p.last_sent_at.toISOString() : null,
      items: (p.items || []).map((item: any) => ({
        id: item.id,
        service: item.service,
        description: item.description || '',
        cost: item.cost ? Number(item.cost) : 0,
      })),
      secure_pdf_link: `/api/v1/proposals/${p.id}/download_pdf/`,
    };
  }

  async findAll(user: any, query: { lead?: string; leadId?: string; status?: string; search?: string; all?: string; page?: string; limit?: string }) {
    const isClient = isClientUser(user);
    const where: any = {};

    const leadId = Number(query.lead || query.leadId);
    if (leadId) {
      where.lead_id = leadId;
    }

    if (query.status) {
      where.status = query.status;
    }

    // Partial, case-insensitive through the columns' *_ci collation (Prisma's `mode: 'insensitive'`
    // is not supported on MySQL and made every search fail with a 500)
    const search = String(query.search ?? '').trim();
    if (search) {
      where.OR = [
        { title: { contains: search } },
        { description: { contains: search } },
      ];
    }

    if (isClient) {
      const client = await this.prisma.client.findFirst({
        where: { portal_users: { some: { id: user.id } } },
      });
      if (client) {
        where.client_id = client.id;
        // Drafts are internal: client portal users only see proposals that were sent or decided
        where.NOT = { status: 'draft' };
      } else {
        return query.all === 'true' ? [] : { count: 0, next: null, previous: null, results: [] };
      }
    }

    if (query.all === 'true' || (leadId && !query.page)) {
      const proposals = await this.prisma.proposal.findMany({
        where,
        include: {
          lead: true,
          items: true,
          client: true,
        },
        orderBy: { id: 'desc' },
      });

      const formatted = proposals.map((p) => this.formatProposal(p));
      return formatted;
    }

    const pageNum = Math.max(1, Number(query.page) || 1);
    const limitNum = Math.max(1, Number(query.limit) || 5);
    const skip = (pageNum - 1) * limitNum;

    const count = await this.prisma.proposal.count({ where });

    const proposals = await this.prisma.proposal.findMany({
      where,
      include: {
        lead: true,
        items: true,
        client: true,
      },
      orderBy: { id: 'desc' },
      skip,
      take: limitNum,
    });

    const formatted = proposals.map((p) => this.formatProposal(p));

    return {
      count,
      next: pageNum * limitNum < count ? `/api/proposals?page=${pageNum + 1}` : null,
      previous: pageNum > 1 ? `/api/proposals?page=${pageNum - 1}` : null,
      results: formatted,
    };
  }

  async findOne(id: number, user: any) {
    const isClient = isClientUser(user);
    const proposal = await this.prisma.proposal.findUnique({
      where: { id },
      include: {
        lead: true,
        items: true,
        client: true,
      },
    });

    if (!proposal) throw new NotFoundException('Proposal not found');

    if (isClient) {
      const client = await this.prisma.client.findFirst({
        where: { portal_users: { some: { id: user.id } } },
      });
      if (!client || proposal.client_id !== client.id) {
        throw new ForbiddenException('You do not have permission to access this proposal.');
      }
      // A draft of the client's own proposal is reported as missing (it is not shared yet); this also covers
      // the PDF download and every other path that loads a proposal through findOne.
      if (proposal.status === 'draft') throw new NotFoundException('Proposal not found');
    }

    return this.formatProposal(proposal);
  }

  async create(user: any, body: any) {
    if (isClientUser(user)) {
      throw new ForbiddenException('Clients do not have permission to modify proposals.');
    }

    const leadId = Number(body.lead || body.leadId);
    const templateId = parseTemplateId(body.template_id);
    const lead = await this.prisma.lead.findUnique({ where: { id: leadId } });
    if (!lead) throw new BadRequestException({ lead: ['Invalid lead specified.'] });
    const title = body.title || `${lead.company_name || lead.name} Proposal`;

    let lines: ReturnType<typeof normalizeProposalItems>;
    let totals: ReturnType<typeof resolveProposalTotals>;
    let builderConfig: any;
    if (templateId !== undefined) {
      // Content, default pricing and the source reference come from the template's latest published version,
      // loaded here; the client's builder_config (and any template content or source it claims) is ignored.
      ({ lines, totals, builderConfig } = await this.materializeFromTemplate(templateId, user, body, lead, title));
    } else {
      // Line totals (quantity × rate − discount + tax) and proposal totals (0 ≤ discount ≤ subtotal,
      // amount = subtotal − discount) are calculated and validated by the server; 400 before anything is written.
      lines = normalizeProposalItems(body.items || []);
      totals = resolveProposalTotals({ ...body, items: lines });

      // builder_config.pricing mirrors the saved rows (with their line metadata), never a client-sent copy;
      // the template-only keys are never accepted from a client
      builderConfig = isPlainObject(body.builder_config)
        ? { ...withServerOwnedKeys(body.builder_config, {}), pricing: pricingSnapshot(lines, totals) }
        : body.builder_config || {};
    }
    const { subtotal, discount, amount } = totals;

    const created = await this.prisma.proposal.create({
      data: {
        lead_id: leadId,
        client_id: lead.client_id || (body.client ? Number(body.client) : null),
        title,
        description: body.description || '',
        project_overview: body.project_overview || '',
        subtotal,
        discount,
        amount,
        status: body.status || 'draft',
        builder_config: builderConfig,
      },
    });

    // Create items
    for (const item of lines) {
      await this.prisma.proposalItem.create({
        data: {
          proposal_id: created.id,
          service: item.service,
          description: item.description || '',
          cost: item.cost,
        },
      });
    }

    return this.findOne(created.id, user);
  }

  /**
   * Content of a new proposal created from a template: the latest published version of an active, non-archived
   * template, materialized server-side (placeholders, cover from the lead, pricing merged with the request's rows).
   * Every refusal is a 400 on `template_id` before anything is written.
   */
  private async materializeFromTemplate(templateId: number, user: any, body: any, lead: any, title: string) {
    if (body.status !== undefined && body.status !== 'draft') {
      throw new BadRequestException({ status: ['A proposal created from a template starts as a draft.'] });
    }
    const template = await this.prisma.proposalTemplate.findUnique({
      where: { id: templateId },
      select: {
        id: true,
        name: true,
        service_key: true,
        crm_services: true,
        is_active: true,
        archived_at: true,
        versions: {
          orderBy: { version_number: 'desc' },
          take: 1,
          select: { id: true, version_number: true, schema_version: true, content: true, content_sha256: true },
        },
      },
    });
    const refuse = (message: string) => new BadRequestException({ template_id: [message] });
    if (!template) throw refuse('The selected template does not exist.');
    if (template.archived_at) throw refuse('The selected template is archived and cannot be used for new proposals.');
    if (!template.is_active) throw refuse('The selected template is not active and cannot be used for new proposals.');
    const version = template.versions[0];
    if (!version) throw refuse('The selected template has no published version yet.');
    if (version.schema_version !== TEMPLATE_CONTENT_SCHEMA_VERSION) {
      throw refuse('The selected template version uses an unsupported content schema.');
    }

    const client = lead.client_id
      ? await this.prisma.client.findUnique({ where: { id: lead.client_id }, select: { name: true, company_name: true } })
      : null;

    // {{service_name}}: the requested service this template is mapped to, else the first requested service.
    // Custom lead services are stored as "Other: X" and requested as "X": both sides are compared as plain names.
    const plain = (s: string) => (s.trim().startsWith('Other: ') ? s.trim().slice('Other: '.length) : s).trim();
    const mapped = (Array.isArray(template.crm_services) ? template.crm_services : [])
      .filter((s): s is string => typeof s === 'string')
      .map((s) => plain(s).toLowerCase());
    const requested = [
      ...(Array.isArray(body.items) ? body.items.map((i: any) => i?.service) : []),
      ...(Array.isArray(lead.service_required) ? lead.service_required : []),
    ]
      .filter((s): s is string => typeof s === 'string' && !!s.trim())
      .map(plain);
    const serviceName = requested.find((s) => mapped.includes(s.toLowerCase())) ?? requested[0] ?? template.name;

    return materializeTemplateProposal({
      content: version.content,
      source: {
        template_id: template.id,
        version_id: version.id,
        version_number: version.version_number,
        service_key: template.service_key,
        template_name: template.name,
        content_sha256: version.content_sha256,
      },
      proposalTitle: title,
      clientName: lead.name || '',
      clientCompany: lead.company_name || client?.company_name || client?.name || '',
      leadName: lead.name || '',
      serviceName,
      selectedItems: body.items,
      appliedById: typeof user?.id === 'number' ? user.id : null,
    });
  }

  async update(id: number, user: any, body: any) {
    if (isClientUser(user)) {
      throw new ForbiddenException('Clients do not have permission to modify proposals.');
    }

    const existing: any = await this.prisma.proposal.findUnique({ where: { id }, include: { items: true } });
    if (!existing) throw new NotFoundException('Proposal not found');

    // Validate items and totals before touching the proposal row, so a rejected request changes nothing.
    // Totals are recalculated by the server whenever the request touches items, subtotal, discount or amount;
    // whatever it does not send (items / discount) keeps the stored value.
    const hasItems = Array.isArray(body.items);
    const lines = hasItems ? normalizeProposalItems(body.items) : null;
    const totals = touchesProposalTotals(body)
      ? resolveProposalTotals(lines ? { ...body, items: lines } : body, existing)
      : null;

    // content_schema and source_template are server-owned: a posted config gets the stored values back (or loses
    // them on a legacy proposal), so it can neither forge nor drop a template reference. A template proposal's
    // blocks are validated with the block registry, also before anything is written.
    let postedConfig = body.builder_config;
    if (isPlainObject(postedConfig)) {
      postedConfig = withServerOwnedKeys(postedConfig, existing.builder_config);
      if (isTemplateProposalConfig(postedConfig)) assertValidProposalBlocks(postedConfig);
    } else if (postedConfig !== undefined && isTemplateProposalConfig(existing.builder_config)) {
      throw new BadRequestException({ builder_config: ['Must be an object for a proposal created from a template.'] });
    }

    const data: any = {};
    if (body.title !== undefined) data.title = body.title;
    if (body.description !== undefined) data.description = body.description;
    if (body.project_overview !== undefined) data.project_overview = body.project_overview;
    if (totals) {
      data.subtotal = totals.subtotal;
      data.discount = totals.discount;
      data.amount = totals.amount;
    }
    if (body.status !== undefined) data.status = body.status;

    // builder_config.pricing always mirrors the saved rows and totals: rewritten whenever the config is saved or
    // the pricing changes (also through the proposal modal, which sends no config), so the Builder and the PDF
    // never see stale prices. Proposals that never had a config are left without one.
    const baseConfig = postedConfig !== undefined ? postedConfig : existing.builder_config;
    if (isPlainObject(baseConfig) && (postedConfig !== undefined || totals)) {
      // Line metadata for unchanged rows: the posted config's copy when it fits the saved rows, else the stored one
      const metaSource = [baseConfig.pricing?.items, existing.builder_config?.pricing?.items].find(
        (m) => Array.isArray(m) && m.length === existing.items.length,
      );
      const pricingLines = lines ?? reconcilePricingLines(existing.items, metaSource);
      const pricingTotals = totals ?? {
        subtotal: Number(existing.subtotal) || 0,
        discount: Number(existing.discount) || 0,
        amount: Number(existing.amount) || 0,
      };
      data.builder_config = { ...baseConfig, pricing: pricingSnapshot(pricingLines, pricingTotals) };
    } else if (postedConfig !== undefined) {
      data.builder_config = postedConfig;
    }

    await this.prisma.proposal.update({
      where: { id },
      data,
    });

    if (lines) {
      await this.prisma.proposalItem.deleteMany({
        where: { proposal_id: id },
      });

      for (const item of lines) {
        await this.prisma.proposalItem.create({
          data: {
            proposal_id: id,
            service: item.service,
            description: item.description || '',
            cost: item.cost,
          },
        });
      }
    }

    return this.findOne(id, user);
  }

  async remove(id: number, user: any) {
    if (isClientUser(user)) {
      throw new ForbiddenException('Clients do not have permission to modify proposals.');
    }

    const existing = await this.prisma.proposal.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Proposal not found');

    await this.prisma.proposal.delete({ where: { id } });
    return null;
  }

  async convertToProject(id: number, user: any) {
    if (isClientUser(user)) {
      throw new ForbiddenException('Clients do not have permission to convert proposals.');
    }

    const proposal = await this.prisma.proposal.findUnique({
      where: { id },
      include: { lead: true, client: true },
    });

    if (!proposal) throw new NotFoundException('Proposal not found');

    if (proposal.is_converted) {
      const existingProject = proposal.project_id
        ? await this.prisma.project.findUnique({ where: { id: proposal.project_id }, include: { client: true } })
        : null;

      return {
        message: 'Proposal already converted',
        project: existingProject,
        client: proposal.client_id,
      };
    }

    let client = proposal.client || (proposal.lead ? (proposal.lead as any).client : null);
    if (!client && proposal.lead) {
      client = await this.prisma.client.findFirst({
        where: { email: proposal.lead.email, deleted_at: null },
      });

      if (!client) {
        client = await this.prisma.client.create({
          data: {
            name: proposal.lead.name || 'Proposal Client',
            email: proposal.lead.email || `proposal_${Date.now()}@example.com`,
            phone: proposal.lead.phone || '',
            company_name: proposal.lead.company_name || proposal.lead.name || proposal.title,
            address: '',
            status: 'active',
          },
        });
      }

      await this.prisma.proposal.update({
        where: { id },
        data: { client_id: client.id },
      });

      if (proposal.lead) {
        await this.prisma.lead.update({
          where: { id: proposal.lead.id },
          data: { client_id: client.id },
        });
      }
    }

    // Create project from proposal
    const project = await this.prisma.project.create({
      data: {
        name: proposal.title,
        client_id: client ? client.id : 1,
        created_by_id: user.id,
        start_date: new Date(),
        end_date: new Date(Date.now() + 30 * 86400000),
        status: 'not_started',
        progress_percentage: 0,
      },
      include: { client: true },
    });

    await this.prisma.proposal.update({
      where: { id },
      data: {
        is_converted: true,
        project_id: project.id,
        status: 'accepted',
      },
    });

    if (proposal.lead) {
      await this.prisma.lead.update({
        where: { id: proposal.lead.id },
        data: {
          status: 'converted',
          converted_project_id: project.id,
        },
      });
    }

    return {
      message: 'Proposal converted successfully',
      project: {
        id: project.id,
        name: project.name,
        client: project.client_id,
        status: project.status,
      },
      client: client ? client.id : null,
    };
  }

  async sendEmail(id: number, user: any) {
    const proposal = await this.findOne(id, user);
    if (!proposal.leadEmail) {
      throw new BadRequestException({ error: 'No email for this lead' });
    }

    const isResend = proposal.status === 'sent';

    const pdfBuffer = await this.renderPdf(proposal);
    const mailSent = await this.mailerService.sendMail({
      to: proposal.leadEmail,
      subject: `Business Proposal - ${proposal.title}`,
      text: `Hello ${proposal.leadName || 'Client'},\n\nPlease find attached our business proposal for ${proposal.title}.\n\nRegards,\nGrehasoft Smart IT Solutions`,
      attachments: [
        {
          filename: `proposal_${proposal.id}.pdf`,
          content: pdfBuffer,
        } as any,
      ],
    });

    // Marked as sent only once the mail server accepted the email; a failed send leaves the proposal unchanged
    if (mailSent !== true) {
      throw new InternalServerErrorException('Failed to send proposal email. Please check server email configuration.');
    }

    await this.prisma.proposal.update({
      where: { id },
      data: {
        status: 'sent',
        last_sent_at: new Date(),
      },
    });

    return {
      message: isResend ? 'Proposal resent successfully.' : 'Proposal sent successfully.',
    };
  }

  async generatePdfStream(id: number, user: any, customConfig?: any): Promise<Buffer> {
    const proposal = await this.findOne(id, user);
    // A downloaded PDF always prices from the saved proposal (as the emailed one does): a posted layout
    // config may change the look and sections, never the prices or the server-owned template keys.
    const config = isPlainObject(customConfig)
      ? { ...withServerOwnedKeys(customConfig, proposal.builder_config), pricing: (proposal.builder_config as any)?.pricing ?? {} }
      : undefined;
    return this.renderPdf(proposal, config);
  }

  /**
   * The proposal PDF. Typed template content the renderer cannot render (TEMPLATE_BLOCK_ERROR, e.g. an
   * unsupported block) is a 400 naming the problem instead of a generic 500; other failures are unchanged.
   */
  private async renderPdf(proposal: any, config?: any): Promise<Buffer> {
    try {
      return await this.pdfService.generateProposalPdf(proposal, config);
    } catch (e) {
      const message = String((e as any)?.message ?? '');
      const at = message.indexOf(TEMPLATE_BLOCK_ERROR_MARKER);
      if (at < 0) throw e;
      const detail = message.slice(at + TEMPLATE_BLOCK_ERROR_MARKER.length).split(/\r?\n/)[0].trim();
      throw new BadRequestException(`The proposal content cannot be rendered: ${detail}`);
    }
  }

  /**
   * Live preview of unsaved Builder pricing: the rows and discount in the posted config are validated and
   * totalled by the same rules as a save (400 with the same messages), and the PDF is rendered from that result,
   * so the preview shows exactly what saving would store.
   */
  private applyPreviewPricing(proposal: any, config: any) {
    const pricing = isPlainObject(config) ? config.pricing : undefined;
    if (!isPlainObject(pricing) || !Array.isArray(pricing.items)) return { proposal, config };
    const lines = normalizeProposalItems(pricing.items);
    const totals = resolveProposalTotals({ items: lines, discount: pricing.discount ?? 0 });
    return {
      proposal: { ...proposal, items: lines, ...totals },
      config: { ...config, pricing: pricingSnapshot(lines, totals) },
    };
  }

  async previewPdfStream(user: any, body: any): Promise<Buffer> {
    try {
      let proposal: any = {};
      if (body.id) {
        try {
          proposal = await this.findOne(Number(body.id), user);
        } catch {
          proposal = {
            title: body.title || 'Project Proposal',
            subtotal: body.subtotal || 0,
            discount: body.discount || 0,
            amount: body.amount || 0,
            items: body.items || [],
          };
        }
      } else {
        proposal = {
          title: body.title || 'Project Proposal',
          subtotal: body.subtotal || 0,
          discount: body.discount || 0,
          amount: body.amount || 0,
          items: body.items || [],
        };
      }

      // The server-owned template keys come from the saved proposal (none for an unsaved or legacy one), so a
      // preview renders typed blocks only for a proposal that was created from a template
      const posted = body.builder_config || body;
      const config = isPlainObject(posted) ? withServerOwnedKeys(posted, proposal.builder_config) : posted;
      const preview = this.applyPreviewPricing(proposal, config);
      return await this.renderPdf(preview.proposal, preview.config);
    } catch (err) {
      console.error('PREVIEW_PDF_STREAM_ERROR:', err);
      throw err;
    }
  }
}
