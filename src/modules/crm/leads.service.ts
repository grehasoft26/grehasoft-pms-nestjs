import { Injectable, NotFoundException, BadRequestException, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../../core/prisma.service';
import { formatUserResponse } from '../users/user.serializer';
import { hasEffectivePermission, isClientUser } from '../../core/utils/role-access.util';

/** Longest lead-level "Last Notes" accepted (TEXT column; well under its 64 KB limit in utf8mb4). */
export const LEAD_NOTES_MAX_LENGTH = 10000;
const COMPANY_EMAIL_MAX_LENGTH = 150;
const COMPANY_PHONE_MAX_LENGTH = 20;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Digits with an optional leading +, spaces, dashes, dots and parentheses; 7-15 digits (E.164 allows 15)
const PHONE_PATTERN = /^\+?[0-9\s\-().]+$/;

const invalidField = (field: string, message: string) => new BadRequestException({ [field]: [message] });

/**
 * An optional text field from the request body: trimmed, blank -> null. undefined means the field
 * was not sent (PATCH leaves the stored value unchanged).
 */
const optionalText = (body: any, field: string, label: string, maxLength: number): string | null | undefined => {
  const raw = body?.[field];
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== 'string') throw invalidField(field, `${label} must be text.`);
  const value = raw.trim();
  if (!value) return null;
  if (value.length > maxLength) throw invalidField(field, `${label} must be at most ${maxLength} characters.`);
  return value;
};

const companyEmailFrom = (body: any): string | null | undefined => {
  const value = optionalText(body, 'company_email', 'Company email', COMPANY_EMAIL_MAX_LENGTH);
  if (value && !EMAIL_PATTERN.test(value)) throw invalidField('company_email', 'Enter a valid company email address.');
  return value;
};

const companyPhoneFrom = (body: any): string | null | undefined => {
  const value = optionalText(body, 'company_phone', 'Company phone', COMPANY_PHONE_MAX_LENGTH);
  if (value) {
    const digits = value.replace(/\D/g, '').length;
    if (!PHONE_PATTERN.test(value) || digits < 7 || digits > 15) {
      throw invalidField('company_phone', 'Enter a valid company phone number.');
    }
  }
  return value;
};

const leadNotesFrom = (body: any): string | null | undefined =>
  optionalText(body, 'notes', 'Last notes', LEAD_NOTES_MAX_LENGTH);

/**
 * Lead visibility, shared by leads, lead assignments and lead follow-ups (RBAC Phase 6.1):
 * users holding VIEW_ALL_LEADS (any active role, built-in or custom; RBAC Phase 6.4 replaced the
 * SALES_MANAGER role-name rule) and super admins (system bypass, as in PermissionsGuard) see every lead;
 * other staff see the leads they are assigned to through lead_assignments and, since Phase 6.3
 * (approved decision D1), the leads they created (leads.created_by_id). VIEW_ALL_LEADS only widens the
 * scope of routes the user can already reach (VIEW_LEADS / MANAGE_LEADS routes, the proposal lead
 * picker); it grants no route and no write. VIEW_LEADS and MANAGE_LEADS never widen it. CLIENT users
 * never reach these routes (PermissionsGuard; no @ClientAccess) and never hold staff permissions.
 */
export function canSeeAllLeads(user: any): boolean {
  return hasEffectivePermission(user, 'VIEW_ALL_LEADS');
}

/**
 * Prisma `where` fragment on Lead for the leads this user may see ({} when they see every lead).
 * Uses a top-level OR: add it with AND (not by spreading) where the query has its own OR, e.g. search.
 * Without a valid user id it matches nothing (an undefined id would otherwise drop the filter).
 */
export function leadVisibilityWhere(user: any): Record<string, any> {
  if (canSeeAllLeads(user)) return {};
  const userId = Number(user?.id);
  if (!Number.isInteger(userId) || userId <= 0) return { id: { in: [] } };
  return { OR: [{ created_by_id: userId }, { assignments: { some: { sales_exec_id: userId } } }] };
}

@Injectable()
export class LeadsService {
  constructor(private readonly prisma: PrismaService) {}

  private formatLead(l: any) {
    if (!l) return null;
    return {
      id: l.id,
      name: l.name || '',
      email: l.email || '',
      phone: l.phone || '',
      source: l.source || 'Website',
      status: l.status || 'new',
      client: l.client_id,
      client_name: l.client ? l.client.name : null,
      converted_project: l.converted_project_id,
      converted_project_name: l.converted_project ? l.converted_project.name : null,
      enquiry_from: l.enquiry_from || null,
      how_contacted: l.how_contacted || null,
      contacted_person: l.contacted_person || null,
      reference_person: l.reference_person || null,
      company_name: l.company_name || null,
      company_email: l.company_email || null,
      company_phone: l.company_phone || null,
      service_required: Array.isArray(l.service_required) ? l.service_required : [],
      client_requirements: l.client_requirements || null,
      details_given: l.details_given || null,
      competitor_websites: l.competitor_websites || null,
      notes: l.notes || null,
      documents_given: Array.isArray(l.documents_given) ? l.documents_given : [],
      login_credentials: Array.isArray(l.login_credentials) ? l.login_credentials : [],
      followups: (l.followups || []).map((f: any) => ({
        id: f.id,
        lead: f.lead_id,
        followup_type: f.followup_type,
        notes: f.notes,
        next_followup: f.next_followup ? f.next_followup.toISOString().split('T')[0] : null,
        status: f.status,
        created_by: f.created_by_id,
        created_by_name: f.created_by ? f.created_by.name || f.created_by.username : 'User',
        created_at: f.created_at ? f.created_at.toISOString() : null,
      })),
      assignments: (l.assignments || []).map((a: any) => ({
        id: a.id,
        lead: a.lead_id,
        sales_exec: a.sales_exec_id,
        assigned_at: a.assigned_at ? a.assigned_at.toISOString() : null,
        sales_exec_details: a.sales_exec ? formatUserResponse(a.sales_exec) : null,
      })),
      /** The creator's user id (RBAC Phase 6.3); null for leads created before it was recorded */
      created_by: l.created_by_id ?? null,
      created_at: l.created_at ? l.created_at.toISOString() : null,
      updated_at: l.updated_at ? l.updated_at.toISOString() : null,
    };
  }

  async findAll(user: any, query: { status?: string; search?: string; all?: string; page?: string; limit?: string }) {
    const where: any = { deleted_at: null };

    if (query.status) {
      where.status = query.status;
    }

    // Partial, case-insensitive through the columns' *_ci collation (Prisma's `mode: 'insensitive'`
    // is not supported on MySQL and made every search fail with a 500)
    const search = String(query.search ?? '').trim();
    if (search) {
      where.OR = [
        { name: { contains: search } },
        { company_name: { contains: search } },
        { email: { contains: search } },
        { phone: { contains: search } },
      ];
    }

    if (!this.canSeeAllLeads(user)) {
      // AND, not a spread: the search above already uses where.OR
      where.AND = [leadVisibilityWhere(user)];
    }

    if (query.all === 'true') {
      const leads = await this.prisma.lead.findMany({
        where,
        include: {
          client: true,
          converted_project: true,
          followups: { include: { created_by: true } },
          assignments: {
            include: { sales_exec: { include: { role: true, department: true, client: true } } },
          },
        },
        orderBy: { id: 'desc' },
      });

      const formatted = leads.map((l) => this.formatLead(l));
      return formatted;
    }

    const pageNum = Math.max(1, Number(query.page) || 1);
    const limitNum = Math.max(1, Number(query.limit) || 5);
    const skip = (pageNum - 1) * limitNum;

    const count = await this.prisma.lead.count({ where });

    const leads = await this.prisma.lead.findMany({
      where,
      include: {
        client: true,
        converted_project: true,
        followups: { include: { created_by: true } },
        assignments: {
          include: { sales_exec: { include: { role: true, department: true, client: true } } },
        },
      },
      orderBy: { id: 'desc' },
      skip,
      take: limitNum,
    });

    const formatted = leads.map((l) => this.formatLead(l));

    return {
      count,
      next: pageNum * limitNum < count ? `/api/leads?page=${pageNum + 1}` : null,
      previous: pageNum > 1 ? `/api/leads?page=${pageNum - 1}` : null,
      results: formatted,
    };
  }

  /**
   * Lead picker for proposal creation (GET /leads/proposal-options): only the fields a proposal needs (no
   * follow-ups, assignments, notes, documents or login credentials). Non-deleted leads; super admins, sales
   * managers and ADMIN (approved for proposal creation) see every lead, other staff only assigned ones. The
   * lead list and every other lead route keep canSeeAllLeads (ADMIN is not added there).
   */
  async findProposalOptions(user: any) {
    const where: any = { deleted_at: null };
    if (!this.canSeeAllProposalLeadOptions(user)) {
      where.AND = [leadVisibilityWhere(user)];
    }
    const leads = await this.prisma.lead.findMany({
      where,
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        company_name: true,
        status: true,
        service_required: true,
        client_id: true,
        client: { select: { name: true } },
      },
      orderBy: { id: 'desc' },
    });
    return leads.map((l: any) => ({
      id: l.id,
      name: l.name || '',
      email: l.email || '',
      phone: l.phone || '',
      company_name: l.company_name || null,
      status: l.status || 'new',
      service_required: Array.isArray(l.service_required) ? l.service_required : [],
      client: l.client_id,
      client_name: l.client ? l.client.name : null,
    }));
  }

  /**
   * Proposal lead picker: the same rule as the lead list (VIEW_ALL_LEADS or super admin). RBAC Phase
   * 6.4 removed the extra ADMIN role-name rule: a role needs VIEW_ALL_LEADS to see every lead here
   * (the route itself still needs a proposal write permission).
   */
  private canSeeAllProposalLeadOptions(user: any): boolean {
    return this.canSeeAllLeads(user);
  }

  /** Existing list rule: VIEW_ALL_LEADS holders and super admins see every lead; others only created or assigned ones. */
  private canSeeAllLeads(user: any): boolean {
    return canSeeAllLeads(user);
  }

  async findOne(id: number, user: any) {
    // Same scope as findAll (previously any lead was readable/editable by id). Used by update/remove.
    const scope = leadVisibilityWhere(user);
    const lead = await this.prisma.lead.findFirst({
      where: { id, deleted_at: null, ...scope },
      include: {
        client: true,
        converted_project: true,
        followups: { include: { created_by: true } },
        assignments: {
          include: { sales_exec: { include: { role: true, department: true, client: true } } },
        },
      },
    });

    if (!lead) throw new NotFoundException('Lead not found');

    return this.formatLead(lead);
  }

  async create(user: any, body: any) {
    if (isClientUser(user)) {
      throw new ForbiddenException('Clients do not have permission to modify lead data.');
    }

    const companyName = (body.company_name || body.name || 'Unnamed Lead').trim();
    // Validated before anything is written
    const companyEmail = companyEmailFrom(body) ?? null;
    const companyPhone = companyPhoneFrom(body) ?? null;
    const notes = leadNotesFrom(body) ?? null;

    const lead = await this.prisma.lead.create({
      data: {
        name: body.name || '',
        email: body.email || '',
        phone: body.phone || '',
        source: body.source || 'Website',
        status: body.status || 'new',
        client_id: body.client ? Number(body.client) : null,
        enquiry_from: body.enquiry_from || null,
        how_contacted: body.how_contacted || null,
        contacted_person: body.contacted_person || null,
        reference_person: body.reference_person || null,
        company_name: companyName,
        company_email: companyEmail,
        company_phone: companyPhone,
        service_required: Array.isArray(body.service_required) ? body.service_required : [],
        client_requirements: body.client_requirements || null,
        details_given: body.details_given || null,
        competitor_websites: body.competitor_websites || null,
        notes,
        documents_given: Array.isArray(body.documents_given) ? body.documents_given : [],
        login_credentials: Array.isArray(body.login_credentials) ? body.login_credentials : [],
        // Always the authenticated user (any created_by / created_by_id in the request is ignored)
        created_by_id: user.id,
      },
      include: {
        client: true,
        converted_project: true,
        followups: { include: { created_by: true } },
        assignments: {
          include: { sales_exec: { include: { role: true, department: true, client: true } } },
        },
      },
    });

    return this.formatLead(lead);
  }

  async update(id: number, user: any, body: any) {
    if (isClientUser(user)) {
      throw new ForbiddenException('Clients do not have permission to modify lead data.');
    }

    await this.findOne(id, user);

    // Validated before anything is written; fields that are not sent keep their stored values.
    // created_by_id is never updated: the creator is set once, on create (RBAC Phase 6.3)
    const companyEmail = companyEmailFrom(body);
    const companyPhone = companyPhoneFrom(body);
    const notes = leadNotesFrom(body);

    const data: any = {};
    if (body.name !== undefined) data.name = body.name;
    if (body.email !== undefined) data.email = body.email;
    if (body.phone !== undefined) data.phone = body.phone;
    if (body.source !== undefined) data.source = body.source;
    if (body.status !== undefined) data.status = body.status;
    if (body.client !== undefined) data.client_id = body.client ? Number(body.client) : null;
    if (body.enquiry_from !== undefined) data.enquiry_from = body.enquiry_from;
    if (body.how_contacted !== undefined) data.how_contacted = body.how_contacted;
    if (body.contacted_person !== undefined) data.contacted_person = body.contacted_person;
    if (body.reference_person !== undefined) data.reference_person = body.reference_person;
    if (body.company_name !== undefined) data.company_name = body.company_name;
    if (companyEmail !== undefined) data.company_email = companyEmail;
    if (companyPhone !== undefined) data.company_phone = companyPhone;
    if (notes !== undefined) data.notes = notes;
    if (body.service_required !== undefined) {
      data.service_required = Array.isArray(body.service_required) ? body.service_required : [];
    }
    if (body.client_requirements !== undefined) data.client_requirements = body.client_requirements;
    if (body.details_given !== undefined) data.details_given = body.details_given;
    if (body.competitor_websites !== undefined) data.competitor_websites = body.competitor_websites;
    if (body.documents_given !== undefined) {
      data.documents_given = Array.isArray(body.documents_given) ? body.documents_given : [];
    }
    if (body.login_credentials !== undefined) {
      data.login_credentials = Array.isArray(body.login_credentials) ? body.login_credentials : [];
    }

    const updated = await this.prisma.lead.update({
      where: { id },
      data,
      include: {
        client: true,
        converted_project: true,
        followups: { include: { created_by: true } },
        assignments: {
          include: { sales_exec: { include: { role: true, department: true, client: true } } },
        },
      },
    });

    return this.formatLead(updated);
  }

  async remove(id: number, user: any) {
    if (isClientUser(user)) {
      throw new ForbiddenException('Clients do not have permission to modify lead data.');
    }

    await this.findOne(id, user);

    await this.prisma.lead.update({
      where: { id },
      data: { deleted_at: new Date() },
    });

    return null;
  }

  async convertToProject(id: number, user: any, body: any) {
    if (isClientUser(user)) {
      throw new ForbiddenException('Clients do not have permission to modify lead data.');
    }

    const scope = leadVisibilityWhere(user);
    const lead = await this.prisma.lead.findFirst({
      where: { id, deleted_at: null, ...scope },
      include: { client: true },
    });

    if (!lead) throw new NotFoundException('Lead not found');

    if (lead.status === 'converted') {
      throw new BadRequestException({ error: 'Lead already converted' });
    }

    // The contact person's email/phone first; the company's own as fallbacks when blank
    const email = (lead.email || '').trim() || (lead.company_email || '').trim();
    const phone = (lead.phone || '').trim() || (lead.company_phone || '').trim();

    let client = lead.client;
    if (!client) {
      // Find active client or create. Only a real email is matched: an empty one would link the
      // lead to any unrelated client stored without an email.
      client = email
        ? await this.prisma.client.findFirst({
            where: { email, deleted_at: null },
          })
        : null;

      if (!client) {
        client = await this.prisma.client.create({
          data: {
            name: lead.name || 'Converted Lead',
            email: email || `client_${Date.now()}@example.com`,
            phone,
            company_name: lead.company_name || lead.name || 'Converted Company',
            address: body.client_address || '',
            status: 'active',
          },
        });
      }

      await this.prisma.lead.update({
        where: { id },
        data: { client_id: client.id },
      });
    }

    // Create project
    const project = await this.prisma.project.create({
      data: {
        name: body.name || `Project - ${lead.company_name || lead.name}`,
        client_id: client.id,
        department_id: body.department ? Number(body.department) : null,
        project_manager_id: body.project_manager ? Number(body.project_manager) : null,
        created_by_id: user.id,
        start_date: new Date(body.start_date || new Date()),
        end_date: new Date(body.end_date || new Date(Date.now() + 30 * 86400000)),
        status: body.status || 'not_started',
        progress_percentage: body.progress_percentage || 0,
      },
    });

    await this.prisma.lead.update({
      where: { id },
      data: {
        status: 'converted',
        converted_project_id: project.id,
      },
    });

    return {
      message: 'Lead converted successfully',
      project_id: project.id,
    };
  }
}
