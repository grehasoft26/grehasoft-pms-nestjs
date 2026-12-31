import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../core/prisma.service';
import { formatUserResponse } from '../users/user.serializer';
import { canSeeAllLeads, leadVisibilityWhere } from './leads.service';

/**
 * Lead assignments follow the lead visibility rule (RBAC Phase 6.1, leadVisibilityWhere): users who
 * see every lead (super admins, VIEW_ALL_LEADS holders since RBAC Phase 6.4) are unchanged; other staff read, add and remove
 * assignments only on leads they can see (assigned to them, or created by them since Phase 6.3), so
 * they cannot assign themselves to an unrelated lead to gain access to it. Any MANAGE_LEADS holder may
 * add or remove co-assignees on such a lead (approved decision D2). Out of scope: not found.
 */

@Injectable()
export class LeadAssignmentsService {
  constructor(private readonly prisma: PrismaService) {}

  private formatAssignment(a: any) {
    if (!a) return null;
    return {
      id: a.id,
      lead: a.lead_id,
      sales_exec: a.sales_exec_id,
      assigned_at: a.assigned_at ? a.assigned_at.toISOString() : null,
      sales_exec_details: a.sales_exec ? formatUserResponse(a.sales_exec) : null,
    };
  }

  /** Throws NotFound unless this user may see the lead (always passes for users who see every lead). */
  private async assertLeadVisible(user: any, leadId: number) {
    if (canSeeAllLeads(user)) return;
    const lead = Number.isInteger(leadId) && leadId > 0
      ? await this.prisma.lead.findFirst({ where: { id: leadId, deleted_at: null, ...leadVisibilityWhere(user) }, select: { id: true } })
      : null;
    if (!lead) throw new NotFoundException('Lead not found');
  }

  /** `where` on LeadAssignment limited to assignments of leads this user may see. */
  private scopedWhere(user: any, where: any = {}) {
    return canSeeAllLeads(user) ? where : { ...where, lead: { deleted_at: null, ...leadVisibilityWhere(user) } };
  }

  async findAll(user: any, query: { lead_id?: string; lead?: string }) {
    const leadId = Number(query.lead_id || query.lead);
    let where: any = {};
    if (leadId) {
      where.lead_id = leadId;
    }
    where = this.scopedWhere(user, where);

    const assignments = await this.prisma.leadAssignment.findMany({
      where,
      include: {
        sales_exec: {
          include: { role: true, department: true, client: true },
        },
      },
      orderBy: { id: 'desc' },
    });

    return assignments.map((a) => this.formatAssignment(a));
  }

  async findOne(id: number, user: any) {
    const assignment = await this.prisma.leadAssignment.findFirst({
      where: this.scopedWhere(user, { id }),
      include: {
        sales_exec: {
          include: { role: true, department: true, client: true },
        },
      },
    });
    if (!assignment) throw new NotFoundException('Lead assignment not found');
    return this.formatAssignment(assignment);
  }

  async create(user: any, body: any) {
    const leadId = Number(body.lead || body.lead_id);
    const salesExecId = Number(body.sales_exec || body.sales_exec_id);
    await this.assertLeadVisible(user, leadId);

    const assignment = await this.prisma.leadAssignment.create({
      data: {
        lead_id: leadId,
        sales_exec_id: salesExecId,
      },
      include: {
        sales_exec: {
          include: { role: true, department: true, client: true },
        },
      },
    });

    return this.formatAssignment(assignment);
  }

  async remove(id: number, user: any) {
    const existing = await this.prisma.leadAssignment.findFirst({ where: this.scopedWhere(user, { id }) });
    if (!existing) throw new NotFoundException('Lead assignment not found');
    await this.prisma.leadAssignment.delete({ where: { id } });
    return null;
  }
}
