import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../core/prisma.service';
import { canSeeAllLeads, leadVisibilityWhere } from './leads.service';

/**
 * Lead follow-ups follow the lead visibility rule (RBAC Phase 6.1, leadVisibilityWhere): users who
 * see every lead (super admins, VIEW_ALL_LEADS holders since RBAC Phase 6.4) are unchanged; other staff read, add, edit and delete
 * follow-ups only on leads they can see (assigned to them, or created by them since Phase 6.3).
 * A lead or follow-up outside their scope is not found.
 */

@Injectable()
export class LeadFollowupsService {
  constructor(private readonly prisma: PrismaService) {}

  private formatFollowup(f: any) {
    if (!f) return null;
    return {
      id: f.id,
      lead: f.lead_id,
      followup_type: f.followup_type,
      notes: f.notes,
      next_followup: f.next_followup ? f.next_followup.toISOString().split('T')[0] : null,
      status: f.status,
      created_by: f.created_by_id,
      created_by_name: f.created_by ? f.created_by.name || f.created_by.username : 'User',
      created_at: f.created_at ? f.created_at.toISOString() : null,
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

  /** `where` on LeadFollowup limited to follow-ups of leads this user may see. */
  private scopedWhere(user: any, where: any = {}) {
    return canSeeAllLeads(user) ? where : { ...where, lead: { deleted_at: null, ...leadVisibilityWhere(user) } };
  }

  async findAll(user: any, query: { lead?: string; lead_id?: string; status?: string; followup_type?: string }) {
    const leadId = Number(query.lead || query.lead_id);
    const where: any = {};
    if (leadId) where.lead_id = leadId;
    if (query.status) where.status = query.status;
    if (query.followup_type) where.followup_type = query.followup_type;

    const followups = await this.prisma.leadFollowup.findMany({
      where: this.scopedWhere(user, where),
      include: { created_by: true },
      orderBy: { id: 'desc' },
    });

    return followups.map((f) => this.formatFollowup(f));
  }

  async findOne(id: number, user: any) {
    const followup = await this.prisma.leadFollowup.findFirst({
      where: this.scopedWhere(user, { id }),
      include: { created_by: true },
    });
    if (!followup) throw new NotFoundException('Lead followup not found');
    return this.formatFollowup(followup);
  }

  async create(user: any, body: any) {
    const leadId = Number(body.lead || body.lead_id);
    await this.assertLeadVisible(user, leadId);
    const followup = await this.prisma.leadFollowup.create({
      data: {
        lead_id: leadId,
        followup_type: body.followup_type || 'call',
        notes: body.notes || '',
        next_followup: new Date(body.next_followup),
        status: body.status || 'pending',
        created_by_id: user.id,
      },
      include: { created_by: true },
    });

    return this.formatFollowup(followup);
  }

  async update(id: number, user: any, body: any) {
    const existing = await this.prisma.leadFollowup.findFirst({ where: this.scopedWhere(user, { id }) });
    if (!existing) throw new NotFoundException('Lead followup not found');

    const data: any = {};
    if (body.followup_type !== undefined) data.followup_type = body.followup_type;
    if (body.notes !== undefined) data.notes = body.notes;
    if (body.next_followup !== undefined) data.next_followup = new Date(body.next_followup);
    if (body.status !== undefined) data.status = body.status;

    const updated = await this.prisma.leadFollowup.update({
      where: { id },
      data,
      include: { created_by: true },
    });

    return this.formatFollowup(updated);
  }

  async remove(id: number, user: any) {
    const existing = await this.prisma.leadFollowup.findFirst({ where: this.scopedWhere(user, { id }) });
    if (!existing) throw new NotFoundException('Lead followup not found');
    await this.prisma.leadFollowup.delete({ where: { id } });
    return null;
  }
}
