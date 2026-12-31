import { Injectable, ForbiddenException, NotFoundException, BadRequestException, UnprocessableEntityException, ConflictException } from '@nestjs/common';
import { PrismaService } from '../../core/prisma.service';
import { CredentialCryptoService } from '../../core/credential-crypto.service';
import { canRevealCredentials, credentialCryptoHttpError } from '../../core/utils/credential-access.util';
import { getActiveRolePermissions, hasAnyRole, hasRole, isClientUser } from '../../core/utils/role-access.util';
import { resolveClientForUser } from '../../core/utils/client-scope.util';
import {
  businessMonthRange,
  businessToday,
  businessWeekRange,
} from './seo-business-date';
import {
  SEO_MONTH_LABELS,
  seoItemTotals,
  seoPercentage,
  seoTargetAchieved,
  seoTargetCompletion,
} from './seo-metrics';
import { usersWithRoleNamesWhere } from '../../core/utils/user-roles.util';
import { CredentialAuditContext, CredentialAuditService } from '../credential-audit/credential-audit.service';

/** AAD identifiers; must match on encrypt and decrypt. */
const SEO_CREDENTIAL_AAD = { table: 'seo_credential', field: 'password' } as const;
const WORK_LOG_ITEM_AAD = { table: 'seo_daily_work_log_item', field: 'password' } as const;
/** Placeholder returned for a stored password; sent back unchanged by edit forms it is ignored. */
const PASSWORD_MASK = '••••••••';

/**
 * `ordering` values of the SEO Tasks list (the page's sort menu); anything else is the default,
 * newest first. Priority is an enum declared low, medium, high, which MySQL sorts in that order,
 * so descending puts high first. The id tie-breaker keeps paging stable.
 */
const SEO_TASK_ORDERING: Record<string, any[]> = {
  newest: [{ created_at: 'desc' }, { id: 'desc' }],
  oldest: [{ created_at: 'asc' }, { id: 'asc' }],
  due_date: [{ due_date: 'asc' }, { id: 'desc' }],
  priority: [{ priority: 'desc' }, { due_date: 'asc' }, { id: 'desc' }],
  title: [{ title: 'asc' }, { id: 'desc' }],
};
/**
 * User columns returned with any SEO record (websites, logs, targets, tasks, reminders, reports):
 * labels only, never contact, HR or account details (email, address, salary, employee code...).
 * The UI reads only the id and the name/username label.
 */
export const SEO_USER_SELECT = {
  id: true,
  name: true,
  username: true,
} as const;

/**
 * Existing permissions that let staff outside the SEO roles (neither SEO manager, SEO executive nor
 * client) read each kind of SEO data in full. Any one of the listed permissions is enough; without
 * one, list reads return nothing and detail reads answer 404. VIEW_SEO_DASHBOARD (the SEO page) is
 * the umbrella read for every area; the website list also serves the SEO report website picker.
 * Read access only: website, keyword and other SEO writes stay limited to SEO managers/super admins.
 */
export const SEO_STAFF_READ_PERMISSIONS = {
  websites: [
    'VIEW_SEO_WEBSITES',
    'MANAGE_SEO_WEBSITES',
    'VIEW_SEO_REPORTS',
    'MANAGE_SEO_REPORTS',
    'VIEW_SEO_DASHBOARD',
  ],
  keywords: ['VIEW_SEO_WEBSITES', 'MANAGE_SEO_WEBSITES', 'VIEW_SEO_DASHBOARD'],
  dailyLogs: ['VIEW_SEO_ACTIVITIES', 'MANAGE_SEO', 'VIEW_SEO_DASHBOARD'],
  tasks: ['VIEW_SEO_TASKS', 'MANAGE_SEO', 'VIEW_SEO_DASHBOARD'],
  reminders: ['VIEW_SEO_REMINDERS', 'MANAGE_SEO', 'VIEW_SEO_DASHBOARD'],
  targets: ['MANAGE_SEO_TARGETS', 'MANAGE_SEO', 'VIEW_SEO_DASHBOARD'],
} as const;
type SeoReadArea = keyof typeof SEO_STAFF_READ_PERMISSIONS;

/** Every SEOTaskStatus value (schema enum); any other status is refused before it reaches Prisma. */
const SEO_TASK_STATUSES: readonly unknown[] = [
  'pending',
  'in_progress',
  'ready_for_review',
  'completed',
  'on_hold',
  'overdue',
];
/**
 * The only statuses an assigned SEO executive may set on their own task through PUT/PATCH, and the
 * only statuses the task may have when they do. Review statuses use the dedicated actions.
 */
const EXECUTIVE_TASK_STATUSES: readonly unknown[] = ['pending', 'in_progress'];
/** Task body fields (and their relation aliases) only SEO managers may change: 403 for executives. */
const EXECUTIVE_FORBIDDEN_TASK_FIELDS = [
  'title',
  'description',
  'website',
  'website_id',
  'assigned_executive',
  'assigned_executive_id',
  'due_date',
  'priority',
  'activity_type',
  'activity_type_id',
  'review_status',
  'manager_remarks',
  'created_by',
  'created_by_id',
];

/** Daily logs non-privileged owners may still delete (submitted and approved logs are under review or final). */
const OWNER_DELETABLE_LOG_STATUSES = ['draft', 'rejected'];

/**
 * Client columns returned with SEO websites and SEO reports: the label only. The UI, the report
 * formatter (client_name/company_name) and the report PDF read nothing else; the client's contact,
 * tax and address details (email, phone, gst_no, address) are not SEO data.
 */
export const SEO_CLIENT_SELECT = {
  id: true,
  name: true,
  company_name: true,
} as const;

/** Relations returned with every SEO website. */
const WEBSITE_INCLUDE = {
  client: { select: SEO_CLIENT_SELECT },
  assigned_executive: { select: SEO_USER_SELECT },
  assigned_by: { select: SEO_USER_SELECT },
};

/** Daily-log item fields returned to CLIENT users (what the client portal's daily updates show). */
const CLIENT_LOG_ITEM_FIELDS = [
  'id',
  'work_log_id',
  'activity_type_id',
  'activity_type',
  'activity_type_name',
  'count',
  'keyword',
  'submission_url',
  'domain_authority',
  'spam_score',
] as const;

/** A copy of `row` with only the listed keys that it has. */
const pickFields = (row: any, fields: readonly string[]) =>
  Object.fromEntries(fields.filter((f) => f in row).map((f) => [f, row[f]]));

/** Relations returned with every daily work log. */
const DAILY_LOG_INCLUDE = {
  website: true,
  executive: { select: SEO_USER_SELECT },
  created_by: { select: SEO_USER_SELECT },
  updated_by: { select: SEO_USER_SELECT },
  approved_by: { select: SEO_USER_SELECT },
  rejected_by: { select: SEO_USER_SELECT },
  items: { include: { activity_type: true } },
  proof_files: true,
};

@Injectable()
export class SeoService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly credentialCrypto: CredentialCryptoService,
    private readonly credentialAudit: CredentialAuditService,
  ) {}

  // -------------------------------------------------------------
  // HELPER: ROLE CHECKS
  // -------------------------------------------------------------
  // Multi-role: any active role counts (role-access.util). SEO_EXECUTIVE narrows the user to their
  // own websites/keywords/logs, unless they also hold a privileged SEO ROLE (a manager who is also an
  // executive keeps manager access). Other roles, and is_superuser (unchanged single-role
  // behaviour), never lift the executive narrowing.
  // ADMIN is deliberately NOT privileged here (unlike SeoReportsService.PRIVILEGED_ROLES): SEO
  // management here includes SEO credentials and work-log password reveal, which ADMIN does not
  // get. ADMIN reads SEO data only through the staff read permissions (SEO_STAFF_READ_PERMISSIONS).
  private static readonly PRIVILEGED_ROLES = ['SUPER_ADMIN', 'SEO_MANAGER'];

  private isPrivileged(user: any): boolean {
    return !!user.is_superuser || hasAnyRole(user, SeoService.PRIVILEGED_ROLES);
  }

  private isExecutive(user: any): boolean {
    return hasRole(user, 'SEO_EXECUTIVE') && !hasAnyRole(user, SeoService.PRIVILEGED_ROLES);
  }

  private isClient(user: any): boolean {
    return isClientUser(user);
  }

  /**
   * Full read of one kind of SEO data for staff who are neither SEO executives nor clients (those
   * keep their own scopes): SEO managers and super admins, or staff holding one of the area's
   * existing permissions (SEO_STAFF_READ_PERMISSIONS). Permissions are the union over the user's
   * active roles, secondary roles included.
   */
  private staffMayRead(user: any, area: SeoReadArea): boolean {
    if (this.isPrivileged(user)) return true;
    const granted = getActiveRolePermissions(user);
    return SEO_STAFF_READ_PERMISSIONS[area].some((permission) =>
      granted.includes(permission),
    );
  }

  /** Only SEO executives (for themselves) and SEO managers/super admins log daily SEO work. */
  private assertMayLogWork(user: any) {
    if (this.isClient(user)) {
      throw new ForbiddenException(
        'Clients do not have permission to modify daily work logs.',
      );
    }
    if (!this.isPrivileged(user) && !this.isExecutive(user)) {
      throw new ForbiddenException(
        'Only SEO executives and SEO managers can log daily SEO work.',
      );
    }
  }

  /**
   * The website a daily log is written for must exist; a non-privileged executive may only log on
   * websites assigned to them. Missing and unassigned websites both answer 404.
   */
  private async assertMayLogOnWebsite(user: any, websiteId: number) {
    const website = Number.isInteger(websiteId)
      ? await this.prisma.sEOWebsite.findUnique({
          where: { id: websiteId },
          select: { id: true, assigned_executive_id: true },
        })
      : null;
    if (
      !website ||
      (!this.isPrivileged(user) && website.assigned_executive_id !== user.id)
    ) {
      throw new NotFoundException('Website not found');
    }
  }

  /**
   * A task linked to a daily log must exist and belong to the log's website; a non-privileged
   * executive may only link tasks assigned to them. Anything else answers 404.
   */
  private async assertMayLinkTask(
    user: any,
    taskId: number | null,
    websiteId: number,
  ) {
    if (taskId === null) return;
    const task = Number.isInteger(taskId)
      ? await this.prisma.sEOTask.findUnique({
          where: { id: taskId },
          select: { id: true, website_id: true, assigned_executive_id: true },
        })
      : null;
    if (
      !task ||
      task.website_id !== websiteId ||
      (!this.isPrivileged(user) && task.assigned_executive_id !== user.id)
    ) {
      throw new NotFoundException('SEO task not found');
    }
  }

  /** Non-privileged users may only save daily logs as draft or submitted (no self-approval). */
  private assertLogStatusAllowed(user: any, status: any) {
    if (status === undefined || status === null || this.isPrivileged(user)) return;
    if (!['draft', 'submitted'].includes(String(status))) {
      throw new BadRequestException('You can only save as draft or submit.');
    }
  }

  /**
   * Work-log item passwords may be revealed (with REVEAL_CREDENTIALS) only by SEO managers and the
   * log's own executive; never by clients or other roles.
   */
  private canSeeLogPasswords(user: any, log: any): boolean {
    return !!user && (this.isPrivileged(user) || (log?.executive_id !== undefined && log.executive_id === user.id));
  }

  // -------------------------------------------------------------
  // 1. SEO ACTIVITY TYPES
  // -------------------------------------------------------------
  async getActivityTypes(user: any, activeParam?: string) {
    const isPriv = this.isPrivileged(user);
    const where: any = {};

    if (!isPriv) {
      where.is_active = true;
    } else if (activeParam !== undefined) {
      where.is_active = ['true', '1', 'yes'].includes(activeParam.toLowerCase());
    }

    return this.prisma.sEOActivityType.findMany({
      where,
      orderBy: [{ display_order: 'asc' }, { name: 'asc' }],
    });
  }

  async createActivityType(user: any, data: any) {
    if (!this.isPrivileged(user)) {
      throw new ForbiddenException('You do not have permission to manage SEO activity types.');
    }
    return this.prisma.sEOActivityType.create({ data });
  }

  async updateActivityType(user: any, id: number, data: any) {
    if (!this.isPrivileged(user)) {
      throw new ForbiddenException('You do not have permission to manage SEO activity types.');
    }
    return this.prisma.sEOActivityType.update({
      where: { id },
      data,
    });
  }

  async deleteActivityType(user: any, id: number) {
    if (!this.isPrivileged(user)) {
      throw new ForbiddenException('You do not have permission to manage SEO activity types.');
    }
    return this.prisma.sEOActivityType.delete({ where: { id } });
  }

  // -------------------------------------------------------------
  // 2. SEO WEBSITES
  // -------------------------------------------------------------
  /**
   * The client a CLIENT user belongs to: users.client_id, or for older portal users a unique email
   * match (resolveClientForUser, as the client portal uses). Null when it cannot be determined;
   * callers then return nothing.
   */
  private resolveOwnClient(user: any) {
    return resolveClientForUser(this.prisma, user);
  }

  async getWebsites(user: any) {
    if (this.isClient(user)) {
      // The same client resolution as the website detail and the client portal. Previously an
      // email match could select another client than the user's own users.client_id link.
      const client = await this.resolveOwnClient(user);
      if (!client) return [];
      return this.prisma.sEOWebsite.findMany({
        where: { client_id: client.id },
        include: WEBSITE_INCLUDE,
        orderBy: { created_at: 'desc' },
      });
    }

    if (this.isExecutive(user)) {
      return this.prisma.sEOWebsite.findMany({
        where: { assigned_executive_id: user.id },
        include: WEBSITE_INCLUDE,
        orderBy: { created_at: 'desc' },
      });
    }

    // SEO managers and super admins, and staff with a website or SEO report permission, see all
    if (!this.staffMayRead(user, 'websites')) return [];
    return this.prisma.sEOWebsite.findMany({
      include: WEBSITE_INCLUDE,
      orderBy: { created_at: 'desc' },
    });
  }

  async getWebsiteById(user: any, id: number) {
    const website = await this.prisma.sEOWebsite.findUnique({
      where: { id },
      include: WEBSITE_INCLUDE,
    });
    if (!website) throw new NotFoundException('Website not found');

    // CLIENT users: only websites of their own client, resolved like the list. Another client's
    // website is answered like a missing one, so its existence is not revealed.
    if (this.isClient(user)) {
      const client = await this.resolveOwnClient(user);
      if (!client || website.client_id !== client.id) {
        throw new NotFoundException('Website not found');
      }
    }
    if (this.isExecutive(user) && website.assigned_executive_id !== user.id) {
      throw new ForbiddenException('Access denied');
    }
    // Other staff need a website or SEO report permission (answered like a missing website)
    if (
      !this.isClient(user) &&
      !this.isExecutive(user) &&
      !this.staffMayRead(user, 'websites')
    ) {
      throw new NotFoundException('Website not found');
    }
    return website;
  }

  async createWebsite(user: any, data: any) {
    if (this.isClient(user)) {
      throw new ForbiddenException('Clients do not have permission to modify websites.');
    }
    if (!this.isPrivileged(user)) {
      throw new ForbiddenException('Only SEO Managers and Admins can create websites.');
    }

    const payload: any = {
      client_id: Number(data.client_id || data.client),
      website_name: data.website_name,
      domain_url: data.domain_url,
      start_date: data.start_date ? new Date(data.start_date) : null,
      package_plan: data.package_plan || 'basic',
      google_search_console_id: data.google_search_console_id || null,
      google_analytics_id: data.google_analytics_id || null,
      sitemap_url: data.sitemap_url || null,
      target_country: data.target_country || null,
      status: data.status || 'active',
      notes: data.notes || null,
    };

    const assignedExecId = data.assigned_executive_id || data.assigned_executive;
    if (assignedExecId) {
      payload.assigned_executive_id = Number(assignedExecId);
      payload.assigned_by_id = user.id;
      payload.assigned_date = new Date();
    }

    return this.prisma.sEOWebsite.create({
      data: payload,
      include: {
        client: true,
        assigned_executive: { select: SEO_USER_SELECT },
      },
    });
  }

  async updateWebsite(user: any, id: number, data: any) {
    if (this.isClient(user)) {
      throw new ForbiddenException('Clients do not have permission to modify websites.');
    }
    if (!this.isPrivileged(user)) {
      throw new ForbiddenException('Only SEO Managers and Admins can update websites.');
    }

    const website = await this.prisma.sEOWebsite.findUnique({ where: { id } });
    if (!website) throw new NotFoundException('Website not found');

    const payload: any = {};
    if (data.client_id || data.client) payload.client_id = Number(data.client_id || data.client);
    if (data.website_name !== undefined) payload.website_name = data.website_name;
    if (data.domain_url !== undefined) payload.domain_url = data.domain_url;
    if (data.start_date !== undefined) payload.start_date = data.start_date ? new Date(data.start_date) : null;
    if (data.package_plan !== undefined) payload.package_plan = data.package_plan;
    if (data.google_search_console_id !== undefined) payload.google_search_console_id = data.google_search_console_id;
    if (data.google_analytics_id !== undefined) payload.google_analytics_id = data.google_analytics_id;
    if (data.sitemap_url !== undefined) payload.sitemap_url = data.sitemap_url;
    if (data.target_country !== undefined) payload.target_country = data.target_country;
    if (data.status !== undefined) payload.status = data.status;
    if (data.notes !== undefined) payload.notes = data.notes;

    const newExecId = data.assigned_executive_id !== undefined ? data.assigned_executive_id : data.assigned_executive;
    if (newExecId !== undefined) {
      const parsedExecId = newExecId ? Number(newExecId) : null;
      if (parsedExecId !== website.assigned_executive_id) {
        payload.assigned_executive_id = parsedExecId;
        payload.assigned_by_id = user.id;
        payload.assigned_date = new Date();
      }
    }

    return this.prisma.sEOWebsite.update({
      where: { id },
      data: payload,
      include: {
        client: true,
        assigned_executive: { select: SEO_USER_SELECT },
      },
    });
  }

  async deleteWebsite(user: any, id: number) {
    if (this.isClient(user)) {
      throw new ForbiddenException('Clients do not have permission to modify websites.');
    }
    if (!this.isPrivileged(user)) {
      throw new ForbiddenException('Only SEO Managers and Admins can delete websites.');
    }
    return this.prisma.sEOWebsite.delete({ where: { id } });
  }

  // -------------------------------------------------------------
  // 3. SEO KEYWORDS
  // -------------------------------------------------------------
  async getKeywords(user: any, queryParam: any = {}) {
    const query = typeof queryParam === 'object' && queryParam !== null ? queryParam : { website: queryParam };
    const where: any = {};
    const websiteId = query.website || query.website_id;
    if (websiteId) where.website_id = Number(websiteId);

    // Partial, case-insensitive through the column's *_ci collation (Prisma's `mode: 'insensitive'`
    // is not supported on MySQL and made every search fail with a 500)
    const search = String(query.search ?? '').trim();
    if (search) {
      where.keyword = { contains: search };
    }

    if (this.isClient(user)) {
      // The same client resolution as websites and tasks (previously users.client_id only, so
      // email-linked portal users saw no keywords; a soft-deleted client's users still saw them)
      const client = await this.resolveOwnClient(user);
      if (!client) return query.all === 'true' ? [] : { count: 0, next: null, previous: null, results: [] };
      where.website = { client_id: client.id };
    } else if (this.isExecutive(user)) {
      where.website = { assigned_executive_id: user.id };
    } else if (!this.staffMayRead(user, 'keywords')) {
      // Other staff without a website permission: nothing, whatever the filters
      return query.all === 'true'
        ? []
        : { count: 0, next: null, previous: null, results: [] };
    }

    if (query.all === 'true') {
      const keywords = await this.prisma.sEOKeyword.findMany({
        where,
        include: { website: true },
        orderBy: { keyword: 'asc' },
      });
      return keywords;
    }

    const pageNum = Math.max(1, Number(query.page) || 1);
    const limitNum = Math.max(1, Number(query.limit || query.page_size) || 10);
    const skip = (pageNum - 1) * limitNum;

    const count = await this.prisma.sEOKeyword.count({ where });

    const keywords = await this.prisma.sEOKeyword.findMany({
      where,
      include: { website: true },
      orderBy: { id: 'desc' },
      skip,
      take: limitNum,
    });

    return {
      count,
      next: pageNum * limitNum < count ? `/api/seo-keywords?page=${pageNum + 1}` : null,
      previous: pageNum > 1 ? `/api/seo-keywords?page=${pageNum - 1}` : null,
      results: keywords,
    };
  }

  async createKeyword(user: any, data: any) {
    if (this.isClient(user)) {
      throw new ForbiddenException('Clients do not have permission to modify target keywords.');
    }
    if (!this.isPrivileged(user)) {
      throw new ForbiddenException('Only SEO Managers and Admins can add target keywords.');
    }

    return this.prisma.sEOKeyword.create({
      data: {
        website_id: Number(data.website_id || data.website),
        keyword: data.keyword,
        search_volume: Number(data.search_volume || 0),
        difficulty_score: Number(data.difficulty_score || 0),
        priority: data.priority || 'medium',
        target_rank: data.target_rank ? Number(data.target_rank) : null,
        current_rank: data.current_rank ? Number(data.current_rank) : null,
        notes: data.notes || null,
      },
      include: { website: true },
    });
  }

  async updateKeyword(user: any, id: number, data: any) {
    if (this.isClient(user)) {
      throw new ForbiddenException('Clients do not have permission to modify target keywords.');
    }
    if (!this.isPrivileged(user)) {
      throw new ForbiddenException('Only SEO Managers and Admins can update target keywords.');
    }

    return this.prisma.sEOKeyword.update({
      where: { id },
      data: {
        keyword: data.keyword,
        search_volume: data.search_volume !== undefined ? Number(data.search_volume) : undefined,
        difficulty_score: data.difficulty_score !== undefined ? Number(data.difficulty_score) : undefined,
        priority: data.priority,
        target_rank: data.target_rank !== undefined ? (data.target_rank ? Number(data.target_rank) : null) : undefined,
        current_rank: data.current_rank !== undefined ? (data.current_rank ? Number(data.current_rank) : null) : undefined,
        notes: data.notes,
      },
      include: { website: true },
    });
  }

  async deleteKeyword(user: any, id: number) {
    if (this.isClient(user)) {
      throw new ForbiddenException('Clients do not have permission to modify target keywords.');
    }
    if (!this.isPrivileged(user)) {
      throw new ForbiddenException('Only SEO Managers and Admins can delete target keywords.');
    }
    return this.prisma.sEOKeyword.delete({ where: { id } });
  }

  // -------------------------------------------------------------
  // 4. SEO DAILY WORK LOGS
  // -------------------------------------------------------------
  /**
   * Item passwords are never returned. Viewers who may reveal them (SEO managers, the log's
   * executive) see the mask when one is stored; everyone else (clients, other staff) sees '' as before.
   */
  private formatDailyLog(log: any, viewer?: any) {
    if (!log) return null;
    const isClientViewer = this.isClient(viewer ?? {});
    const showMask = !isClientViewer && this.canSeeLogPasswords(viewer, log);
    const exec = log.executive;
    const web = log.website;
    const createdBy = log.created_by;
    const approvedBy = log.approved_by;
    const rejectedBy = log.rejected_by;

    const items = Array.isArray(log.items)
      ? log.items.map((it: any) => {
          const item = {
            ...it,
            activity_type: it.activity_type_id || (it.activity_type ? it.activity_type.id : undefined),
            activity_type_name: it.activity_type ? it.activity_type.name : '',
            password: showMask && it.password ? PASSWORD_MASK : '',
          };
          // Clients get the portal's fields only: no third-party account username, password or
          // internal effort (time_spent_minutes). submission_url stays: it is the backlink evidence.
          if (isClientViewer) return pickFields(item, CLIENT_LOG_ITEM_FIELDS);
          // Staff who may not reveal the item's credentials (read-only SEO staff) get no username;
          // SEO managers and the log's own executive keep it, with the password mask
          if (!showMask) {
            const { username: _username, ...rest } = item;
            return rest;
          }
          return item;
        })
      : [];

    return {
      ...log,
      website: log.website_id,
      executive: log.executive_id,
      website_name: web ? web.website_name : '',
      executive_name: exec ? (exec.name || exec.username) : '',
      created_by_name: createdBy ? (createdBy.name || createdBy.username) : '',
      approved_by_name: approvedBy ? (approvedBy.name || approvedBy.username) : '',
      rejected_by_name: rejectedBy ? (rejectedBy.name || rejectedBy.username) : '',
      items,
    };
  }

  async getDailyLogs(user: any, query: any = {}) {
    const where: any = {};

    if (this.isClient(user)) {
      // Resolved like websites and tasks (previously users.client_id only)
      const client = await this.resolveOwnClient(user);
      if (!client) return query.all === 'true' ? [] : { count: 0, next: null, previous: null, results: [] };
      where.website = { client_id: client.id };
      where.status = 'approved';
    } else if (this.isExecutive(user)) {
      where.executive_id = user.id;
    } else if (!this.staffMayRead(user, 'dailyLogs')) {
      // Other staff without an SEO activity/dashboard permission: nothing, whatever the filters
      return query.all === 'true'
        ? []
        : { count: 0, next: null, previous: null, results: [] };
    }

    // Query filters must not widen the forced scope: clients stay on approved logs,
    // executives stay on their own logs
    if (query.status && !this.isClient(user)) where.status = query.status;
    if (query.website) where.website_id = Number(query.website);
    if (query.executive && !this.isClient(user) && !this.isExecutive(user)) where.executive_id = Number(query.executive);
    if (query.seo_task) where.seo_task_id = Number(query.seo_task);
    if (query.start_date) where.log_date = { gte: new Date(query.start_date) };
    if (query.end_date) {
      where.log_date = { ...(where.log_date || {}), lte: new Date(query.end_date) };
    }
    if (query.activity_type || query.keyword) {
      where.items = {
        some: {
          ...(query.activity_type ? { activity_type_id: Number(query.activity_type) } : {}),
          ...(query.keyword ? { keyword: { contains: query.keyword } } : {}),
        },
      };
    }

    if (query.all === 'true') {
      const logs = await this.prisma.sEODailyWorkLog.findMany({
        where,
        include: DAILY_LOG_INCLUDE,
        orderBy: [{ log_date: 'desc' }, { created_at: 'desc' }],
      });

      return logs.map((l) => this.formatDailyLog(l, user));
    }

    const pageNum = Math.max(1, Number(query.page) || 1);
    const limitNum = Math.max(1, Number(query.limit || query.page_size) || 10);
    const skip = (pageNum - 1) * limitNum;

    // Independent reads of the same filter: run together
    const [count, logs] = await Promise.all([
      this.prisma.sEODailyWorkLog.count({ where }),
      this.prisma.sEODailyWorkLog.findMany({
        where,
        include: DAILY_LOG_INCLUDE,
        orderBy: { id: 'desc' },
        skip,
        take: limitNum,
      }),
    ]);

    const formatted = logs.map((l) => this.formatDailyLog(l, user));

    return {
      count,
      next: pageNum * limitNum < count ? `/api/seo-daily-logs?page=${pageNum + 1}` : null,
      previous: pageNum > 1 ? `/api/seo-daily-logs?page=${pageNum - 1}` : null,
      results: formatted,
    };
  }

  async getDailyLogById(user: any, id: number) {
    const log = await this.prisma.sEODailyWorkLog.findUnique({
      where: { id },
      include: DAILY_LOG_INCLUDE,
    });
    if (!log) throw new NotFoundException('Daily work log not found');
    // Same scope as the list (previously any user could read any log by id)
    if (this.isClient(user)) {
      // Resolved like the list; another client's, an unresolved client's or a non-approved log is
      // answered like a missing one
      const client = await this.resolveOwnClient(user);
      if (!client || log.website?.client_id !== client.id || log.status !== 'approved') {
        throw new NotFoundException('Daily work log not found');
      }
    } else if (this.isExecutive(user)) {
      if (log.executive_id !== user.id)
        throw new NotFoundException('Daily work log not found');
    } else if (!this.staffMayRead(user, 'dailyLogs')) {
      // Other staff need an SEO activity/dashboard permission
      throw new NotFoundException('Daily work log not found');
    }
    return this.formatDailyLog(log, user);
  }

  async createDailyLog(user: any, data: any, context: CredentialAuditContext) {
    // Clients and staff outside the SEO roles never log work
    this.assertMayLogWork(user);

    const website_id = Number(data.website_id || data.website);
    const log_date = new Date(data.log_date);
    const requestedExecutive = data.executive_id || data.executive ? Number(data.executive_id || data.executive) : user.id;
    // Only SEO managers may log work on behalf of another executive or set approval statuses
    if (!this.isPrivileged(user) && requestedExecutive !== user.id) {
      throw new ForbiddenException('You can only log work for yourself.');
    }
    this.assertLogStatusAllowed(user, data.status);
    const executive_id = requestedExecutive;
    const seo_task_id =
      data.seo_task_id || data.seo_task
        ? Number(data.seo_task_id || data.seo_task)
        : null;
    // Checked before anything is written, for a new log and an existing one alike: the website
    // (executives: assigned to them) and any linked task (same website; executives: their own)
    await this.assertMayLogOnWebsite(user, website_id);
    await this.assertMayLinkTask(user, seo_task_id, website_id);

    // Check if existing log for (executive, website, date)
    const existingLog = await this.prisma.sEODailyWorkLog.findFirst({
      where: { executive_id, website_id, log_date },
    });

    if (existingLog) {
      // Append to the resolved executive's existing log (for an SEO manager logging on behalf,
      // that executive's log, not the manager's own). Its task link is kept: no seo_task is passed.
      return this.appendItemsToLog(
        user,
        executive_id,
        {
          website: website_id,
          log_date: data.log_date,
          items: data.items,
          remarks: data.remarks,
          status: data.status,
        },
        context,
      );
    }

    const itemsData = Array.isArray(data.items) ? data.items : [];
    const totalCount = itemsData.reduce((sum: number, item: any) => sum + Number(item.count || 1), 0);
    this.assertCryptoReadyFor(itemsData);

    const createdLog = await this.withCryptoErrors(() =>
      this.prisma.$transaction(async (tx: any) => {
        const log = await tx.sEODailyWorkLog.create({
          data: {
            website_id,
            log_date,
            executive_id,
            created_by_id: user.id,
            remarks: data.remarks || null,
            total_count: totalCount,
            status: data.status || 'draft',
            seo_task_id,
          },
        });
        // Items one by one: each item id is part of its password's AAD
        await this.createLogItems(tx, log.id, itemsData, context);
        return tx.sEODailyWorkLog.findUnique({ where: { id: log.id }, include: DAILY_LOG_INCLUDE });
      }),
    );

    return this.formatDailyLog(createdLog, user);
  }

  /**
   * Creates work-log items without passwords, then stores each password encrypted for its item id
   * (CredentialCryptoService), auditing CREATE per item password. Runs inside the caller's transaction.
   */
  private async createLogItems(tx: any, workLogId: number, itemsData: any[], context: CredentialAuditContext) {
    for (const item of itemsData) {
      const created = await tx.sEODailyWorkLogItem.create({
        data: {
          work_log_id: workLogId,
          activity_type_id: Number(item.activity_type_id || item.activity_type),
          count: Number(item.count || 1),
          keyword: item.keyword || null,
          submission_url: item.submission_url || null,
          domain_authority: item.domain_authority ? Number(item.domain_authority) : null,
          spam_score: item.spam_score ? Number(item.spam_score) : null,
          time_spent_minutes: item.time_spent_minutes ? Number(item.time_spent_minutes) : null,
          username: item.username || null,
          password: null,
        },
      });
      if (item.password) {
        await tx.sEODailyWorkLogItem.update({
          where: { id: created.id },
          data: { password: this.encryptSecret(String(item.password), { ...WORK_LOG_ITEM_AAD, recordId: created.id }) },
        });
        await this.credentialAudit.record(context, { credentialType: 'seo_work_log', credentialId: created.id, action: 'CREATE' }, tx);
      }
    }
  }

  async addItemsToDailyLog(user: any, data: any, context: CredentialAuditContext) {
    // Always the caller's own log: an `executive` in the request body is ignored
    return this.appendItemsToLog(user, user.id, data, context);
  }

  /**
   * Adds items to the log of `executiveId` for the website and date, creating that log when there
   * is none. Only SEO managers and super admins may target another executive (createDailyLog's
   * on-behalf path); everyone else appends to their own log only.
   */
  private async appendItemsToLog(
    user: any,
    executiveId: number,
    data: any,
    context: CredentialAuditContext,
  ) {
    // Clients and staff outside the SEO roles never log work
    this.assertMayLogWork(user);
    if (executiveId !== user.id && !this.isPrivileged(user)) {
      throw new ForbiddenException('You can only log work for yourself.');
    }
    this.assertLogStatusAllowed(user, data.status);
    const website_id = Number(data.website_id || data.website);
    const log_date = new Date(data.log_date);
    const executive_id = executiveId;
    const seo_task_id =
      data.seo_task_id || data.seo_task
        ? Number(data.seo_task_id || data.seo_task)
        : null;
    // Checked before anything is written: the website (executives: assigned to them) and any task
    // linked to a new log (same website; executives: their own)
    await this.assertMayLogOnWebsite(user, website_id);
    await this.assertMayLinkTask(user, seo_task_id, website_id);
    const itemsData = Array.isArray(data.items) ? data.items : [];
    const addedCount = itemsData.reduce((sum: number, item: any) => sum + Number(item.count || 1), 0);
    this.assertCryptoReadyFor(itemsData);

    // One transaction: a failed encryption or audit write leaves no item (and no new log) behind
    const updatedLog = await this.withCryptoErrors(() =>
      this.prisma.$transaction(async (tx: any) => {
        let log = await tx.sEODailyWorkLog.findFirst({
          where: { executive_id, website_id, log_date },
        });

        // An approved log is final for non-privileged users: no items are added and nothing on it
        // changes (it is not reopened either)
        if (log?.status === 'approved' && !this.isPrivileged(user)) {
          throw new ConflictException(
            'This daily work log is already approved; new activities cannot be added to it.',
          );
        }

        if (!log) {
          log = await tx.sEODailyWorkLog.create({
            data: {
              website_id,
              log_date,
              executive_id,
              created_by_id: user.id,
              remarks: data.remarks || '',
              status: data.status || 'submitted',
              seo_task_id,
              total_count: 0,
            },
          });
        }

        await this.createLogItems(tx, log.id, itemsData, context);

        return tx.sEODailyWorkLog.update({
          where: { id: log.id },
          data: {
            total_count: log.total_count + addedCount,
            remarks: data.remarks !== undefined ? data.remarks : log.remarks,
            status: data.status !== undefined ? data.status : log.status,
            updated_by_id: user.id,
          },
          include: DAILY_LOG_INCLUDE,
        });
      }),
    );

    return this.formatDailyLog(updatedLog, user);
  }

  async updateDailyLog(user: any, id: number, data: any) {
    if (this.isClient(user)) {
      throw new ForbiddenException('Clients do not have permission to modify daily work logs.');
    }

    const log = await this.prisma.sEODailyWorkLog.findUnique({ where: { id } });
    if (!log) throw new NotFoundException('Daily work log not found');

    if (!this.isPrivileged(user) && !this.isExecutive(user)) {
      // Previously any other role (e.g. TEAM_MEMBER) could edit any log and set any status
      throw new ForbiddenException('Only SEO managers and the log\'s executive can edit daily work logs.');
    }
    if (this.isExecutive(user)) {
      if (log.executive_id !== user.id) {
        throw new ForbiddenException('You can only edit your own logs.');
      }
      if (!['draft', 'rejected'].includes(log.status)) {
        throw new ForbiddenException('You can only edit logs in Draft or Rejected status.');
      }
      if (data.status && !['draft', 'submitted'].includes(data.status)) {
        throw new BadRequestException('You can only save as draft or submit.');
      }
    }

    const updatePayload: any = { updated_by_id: user.id };
    if (data.remarks !== undefined) updatePayload.remarks = data.remarks;
    if (data.status !== undefined) updatePayload.status = data.status;

    const updatedLog = await this.prisma.sEODailyWorkLog.update({
      where: { id },
      data: updatePayload,
      include: DAILY_LOG_INCLUDE,
    });

    return this.formatDailyLog(updatedLog, user);
  }

  async deleteDailyLog(user: any, id: number, context: CredentialAuditContext) {
    if (this.isClient(user)) {
      throw new ForbiddenException('Clients do not have permission to modify daily work logs.');
    }
    const log = await this.prisma.sEODailyWorkLog.findUnique({ where: { id } });
    if (!log) throw new NotFoundException('Daily work log not found');

    if (!this.isPrivileged(user) && log.executive_id !== user.id) {
      throw new ForbiddenException('You can only delete your own logs.');
    }
    // Submitted logs are under review and approved logs are final: owners delete only drafts and
    // rejected logs (SEO managers and super admins keep deleting any log)
    if (
      !this.isPrivileged(user) &&
      !OWNER_DELETABLE_LOG_STATUSES.includes(log.status)
    ) {
      throw new ConflictException(
        `A ${log.status} daily work log cannot be deleted.`,
      );
    }
    // Items cascade with the log; each stored item password is a deleted credential (audited atomically)
    return this.prisma.$transaction(async (tx: any) => {
      const withPassword = await tx.sEODailyWorkLogItem.findMany({
        where: { work_log_id: id, password: { not: null } },
        select: { id: true, password: true },
      });
      const deleted = await tx.sEODailyWorkLog.delete({ where: { id } });
      for (const item of withPassword.filter((i: any) => i.password)) {
        await this.credentialAudit.record(context, { credentialType: 'seo_work_log', credentialId: item.id, action: 'DELETE' }, tx);
      }
      return deleted;
    });
  }

  /**
   * One decrypted work-log item password. Requires REVEAL_CREDENTIALS (or super admin) and the
   * existing log scope (SEO managers: any log; executives: their own logs; never clients). A
   * refused attempt is audited (REVEAL_DENIED) and answered like a missing record; the password is
   * returned only after the REVEAL row is written.
   */
  async revealWorkLogItemPassword(user: any, logId: number, itemId: number, context: CredentialAuditContext) {
    const deny = () =>
      this.credentialAudit
        .record(context, { credentialType: 'seo_work_log', credentialId: itemId, action: 'REVEAL_DENIED' })
        .catch(() => undefined); // the request is refused either way
    if (!canRevealCredentials(user)) {
      await deny();
      throw new ForbiddenException('You do not have permission to reveal credentials.');
    }
    const log = await this.prisma.sEODailyWorkLog.findUnique({ where: { id: logId }, select: { id: true, executive_id: true } });
    const item = log
      ? await this.prisma.sEODailyWorkLogItem.findFirst({ where: { id: itemId, work_log_id: logId }, select: { id: true, password: true } })
      : null;
    if (!log || !item) throw new NotFoundException('Work log item not found');
    if (this.isClient(user) || !this.canSeeLogPasswords(user, log)) {
      await deny();
      throw new NotFoundException('Work log item not found');
    }
    const password = item.password ? this.readSecret(item.password, { ...WORK_LOG_ITEM_AAD, recordId: itemId }) : '';
    await this.credentialAudit.record(context, { credentialType: 'seo_work_log', credentialId: itemId, action: 'REVEAL' });
    return { password };
  }

  async approveDailyLog(user: any, id: number) {
    if (!this.isPrivileged(user)) {
      throw new ForbiddenException('Only SEO Managers and Admins can approve logs.');
    }

    // Only the columns used below (the task and executive rows were loaded but never read)
    const log = await this.prisma.sEODailyWorkLog.findUnique({
      where: { id },
      select: { id: true, seo_task_id: true, log_date: true },
    });
    if (!log) throw new NotFoundException('Daily work log not found');

    await this.prisma.sEODailyWorkLog.update({
      where: { id },
      data: {
        status: 'approved',
        approved_by_id: user.id,
        approved_date: new Date(),
      },
    });

    if (log.seo_task_id) {
      const execName = user.name || user.username;
      await this.prisma.sEOTaskTimeline.create({
        data: {
          task_id: log.seo_task_id,
          user_id: user.id,
          user_name: execName,
          action: 'Manager Approved Work Log',
          remarks: `Log date: ${log.log_date.toISOString().split('T')[0]}. Approved by manager.`,
        },
      });

      // Automatically complete task if all daily logs are approved: no other log of the task is
      // still submitted or rejected (counted instead of loading the rows; drafts do not block)
      const unapprovedOthers = await this.prisma.sEODailyWorkLog.count({
        where: {
          seo_task_id: log.seo_task_id,
          NOT: { id: log.id },
          status: { in: ['submitted', 'rejected'] },
        },
      });
      const hasUnapproved = unapprovedOthers > 0;
      if (!hasUnapproved) {
        await this.prisma.sEOTask.update({
          where: { id: log.seo_task_id },
          data: { status: 'completed', review_status: 'approved' },
        });
        await this.prisma.sEOTaskTimeline.create({
          data: {
            task_id: log.seo_task_id,
            user_id: user.id,
            user_name: execName,
            action: 'Manager Marked Task as Completed',
            remarks: `Automatically completed after approving the final work log for log date ${log.log_date.toISOString().split('T')[0]}.`,
          },
        });
      }
    }

    return { status: 'approved' };
  }

  async rejectDailyLog(user: any, id: number, remarks: string) {
    if (!this.isPrivileged(user)) {
      throw new ForbiddenException('Only SEO Managers and Admins can reject logs.');
    }
    if (!remarks) throw new BadRequestException('Rejection remarks are required.');

    const log = await this.prisma.sEODailyWorkLog.findUnique({ where: { id } });
    if (!log) throw new NotFoundException('Daily work log not found');

    await this.prisma.sEODailyWorkLog.update({
      where: { id },
      data: {
        status: 'rejected',
        remarks_by_manager: remarks,
        rejected_by_id: user.id,
        rejected_date: new Date(),
      },
    });

    if (log.seo_task_id) {
      await this.prisma.sEOTask.update({
        where: { id: log.seo_task_id },
        data: {
          status: 'in_progress',
          review_status: 'rejected',
          manager_remarks: remarks,
        },
      });

      const execName = user.name || user.username;
      await this.prisma.sEOTaskTimeline.create({
        data: {
          task_id: log.seo_task_id,
          user_id: user.id,
          user_name: execName,
          action: 'Manager Rejected Work Log',
          remarks: `Log date: ${log.log_date.toISOString().split('T')[0]}. Rejection remarks: ${remarks}.`,
        },
      });
      await this.prisma.sEOTaskTimeline.create({
        data: {
          task_id: log.seo_task_id,
          user_id: user.id,
          user_name: execName,
          action: 'Manager Returned Task to In Progress',
          remarks: `Returned to in_progress after rejecting work log of ${log.log_date.toISOString().split('T')[0]}. Remarks: ${remarks}`,
        },
      });
    }

    return { status: 'rejected' };
  }

  // -------------------------------------------------------------
  // 5. SEO DASHBOARD & TEAM PERFORMANCE
  // -------------------------------------------------------------
  async getDashboard(user: any) {
    // Business dates (Asia/Kolkata), stored-DATE representation; previously the server's local
    // midnight, which named the wrong day whenever the server was not on business time
    const now = new Date();
    const today = businessToday(now);
    const month = businessMonthRange(now);

    const isPriv = this.isPrivileged(user);

    // Phase 5.5c: "approved activity" is a log with status approved; the period metrics below use
    // the current business month (target months are stored as 'YYYY-MM')
    const approvedThisMonth = {
      status: 'approved' as const,
      log_date: { gte: month.start, lt: month.end },
    };
    const targetMonth = month.start.toISOString().slice(0, 7);

    if (isPriv) {
      // Six calendar months ending with the current one, oldest first
      const trendMonths = [-5, -4, -3, -2, -1, 0].map((offset) =>
        businessMonthRange(now, offset),
      );
      // Independent reads, run together. Today's and this month's activities: the database sum of
      // total_count over every log of the business day / calendar month, any status (as before);
      // no log gives a null sum, i.e. 0. Everything after pending_reviews is bounded to the
      // current month (the trend to its six months): approved logs and their item counts, the
      // approved/rejected log counts, the month's targets, the executive list and type labels.
      const [
        total_clients,
        total_websites,
        active_projects,
        todayTotals,
        monthTotals,
        pending_reviews,
        trendTotals,
        reviewGroups,
        approvedLogs,
        itemGroups,
        monthTargets,
        execs,
        activityTypes,
      ] = await Promise.all([
        this.prisma.client.count({
          where: { seo_websites: { some: {} } },
        }),
        this.prisma.sEOWebsite.count(),
        this.prisma.sEOWebsite.count({ where: { status: 'active' } }),
        this.prisma.sEODailyWorkLog.aggregate({
          where: { log_date: today },
          _sum: { total_count: true },
        }),
        this.prisma.sEODailyWorkLog.aggregate({
          where: { log_date: { gte: month.start, lt: month.end } },
          _sum: { total_count: true },
        }),
        this.prisma.sEODailyWorkLog.count({ where: { status: 'submitted' } }),
        // One approved total per trend month (the log total_count, as every activity figure)
        Promise.all(
          trendMonths.map((range) =>
            this.prisma.sEODailyWorkLog.aggregate({
              where: {
                status: 'approved',
                log_date: { gte: range.start, lt: range.end },
              },
              _sum: { total_count: true },
            }),
          ),
        ),
        this.prisma.sEODailyWorkLog.groupBy({
          by: ['status'],
          where: {
            status: { in: ['approved', 'rejected'] },
            log_date: { gte: month.start, lt: month.end },
          },
          _count: { _all: true },
        }),
        this.prisma.sEODailyWorkLog.findMany({
          where: approvedThisMonth,
          select: {
            id: true,
            executive_id: true,
            website_id: true,
            total_count: true,
            website: { select: { website_name: true } },
          },
        }),
        this.prisma.sEODailyWorkLogItem.groupBy({
          by: ['work_log_id', 'activity_type_id'],
          where: { work_log: approvedThisMonth },
          _sum: { count: true },
        }),
        this.prisma.sEOMonthlyTarget.findMany({
          where: { month: targetMonth },
          select: {
            executive_id: true,
            website_id: true,
            activity_type_id: true,
            target_count: true,
          },
        }),
        // The same executives as the team board: primary or active secondary SEO_EXECUTIVE. In id
        // order, so equal totals rank the lower id first (top performer and the breakdown)
        this.prisma.user.findMany({
          where: usersWithRoleNamesWhere(['SEO_EXECUTIVE']),
          select: { id: true, name: true, username: true },
          orderBy: { id: 'asc' },
        }),
        this.prisma.sEOActivityType.findMany({
          select: { id: true, name: true },
        }),
      ]);
      const activities_today = todayTotals._sum.total_count ?? 0;
      // Previously a copy of today's figure
      const activities_this_month = monthTotals._sum.total_count ?? 0;

      // Target completion: approved matching item counts per target (website-specific targets on
      // their website only; no-website targets separately), each capped at its target
      const itemTotals = seoItemTotals(approvedLogs, itemGroups as any[]);
      const target_completion_pct = seoTargetCompletion(
        monthTargets,
        seoTargetAchieved(monthTargets, itemTotals),
      );

      // Approval rate: approved / (approved + rejected) logs of the month; drafts and submitted
      // logs are in neither. No reviewed log: null, not 100
      const reviewed = (status: string) =>
        reviewGroups.find((g: any) => g.status === status)?._count._all ?? 0;
      const approval_rate = seoPercentage(
        reviewed('approved'),
        reviewed('approved') + reviewed('rejected'),
      );

      // By executive: eligible executives only, most activity first; a stable sort over the id-ordered
      // list, so ties go to the lower id. The top performer is the first of them
      const approvedByExec = new Map<number, number>();
      const approvedByWebsite = new Map<
        number,
        { website: string; count: number }
      >();
      for (const log of approvedLogs) {
        approvedByExec.set(
          log.executive_id,
          (approvedByExec.get(log.executive_id) ?? 0) + log.total_count,
        );
        const entry = approvedByWebsite.get(log.website_id) ?? {
          // A website that cannot be read is labelled by its id only
          website: log.website?.website_name || `Website #${log.website_id}`,
          count: 0,
        };
        entry.count += log.total_count;
        approvedByWebsite.set(log.website_id, entry);
      }
      const activities_by_executive = execs
        .map((exec) => ({
          executive: exec.name || exec.username,
          count: approvedByExec.get(exec.id) ?? 0,
        }))
        .filter((row) => row.count > 0)
        .sort((a, b) => b.count - a.count);
      const top_performing_executive =
        activities_by_executive[0]?.executive ?? null;

      // By website: most activity first, ties by website id
      const activities_by_website = [...approvedByWebsite]
        .filter(([, entry]) => entry.count > 0)
        .sort(([idA, a], [idB, b]) => b.count - a.count || idA - idB)
        .map(([, entry]) => entry);

      // By type: item counts per activity type; a type that cannot be read is counted as "Unknown"
      const typeName = new Map<number, string>(
        activityTypes.map((t) => [t.id, t.name]),
      );
      const approvedByType = new Map<string, number>();
      for (const total of itemTotals) {
        const type = typeName.get(total.activity_type_id) ?? 'Unknown';
        approvedByType.set(type, (approvedByType.get(type) ?? 0) + total.count);
      }
      const activities_by_type = [...approvedByType]
        .filter(([, count]) => count > 0)
        .map(([type, count]) => ({ type, count }))
        .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));

      // Monthly trend: approved activity per calendar month, oldest first, 0 for an empty month
      const monthly_trend = trendMonths.map((range, i) => ({
        month: SEO_MONTH_LABELS[range.start.getUTCMonth()],
        activities: trendTotals[i]._sum.total_count ?? 0,
      }));

      return {
        kpis: {
          total_clients,
          total_websites,
          active_projects,
          activities_today,
          activities_this_month,
          pending_reviews,
          target_completion_pct,
          top_performing_executive,
          approval_rate,
        },
        monthly_trend,
        activities_by_type,
        activities_by_website,
        activities_by_executive,
      };
    } else {
      // The caller's own figures only; independent reads, run together. A null sum (no log) is 0.
      // Their own targets of the current month, with their own approved logs and item counts of
      // the month (never another executive's).
      const myApprovedThisMonth = {
        ...approvedThisMonth,
        executive_id: user.id,
      };
      const [
        myTodayTotals,
        assigned_websites,
        pending_tasks,
        pending_reminders,
        myTargets,
        myApprovedLogs,
        myItemGroups,
      ] = await Promise.all([
        this.prisma.sEODailyWorkLog.aggregate({
          where: { executive_id: user.id, log_date: today },
          _sum: { total_count: true },
        }),
        this.prisma.sEOWebsite.count({
          where: { assigned_executive_id: user.id, status: 'active' },
        }),
        this.prisma.sEOTask.count({
          where: { assigned_executive_id: user.id, status: 'pending' },
        }),
        this.prisma.sEOReminder.count({
          where: { assigned_executive_id: user.id, status: 'pending' },
        }),
        this.prisma.sEOMonthlyTarget.findMany({
          where: { executive_id: user.id, month: targetMonth },
          select: {
            id: true,
            executive_id: true,
            website_id: true,
            activity_type_id: true,
            target_count: true,
            website: { select: { website_name: true } },
            activity_type: { select: { name: true } },
          },
          orderBy: { id: 'asc' },
        }),
        this.prisma.sEODailyWorkLog.findMany({
          where: myApprovedThisMonth,
          select: { id: true, executive_id: true, website_id: true },
        }),
        this.prisma.sEODailyWorkLogItem.groupBy({
          by: ['work_log_id', 'activity_type_id'],
          where: { work_log: myApprovedThisMonth },
          _sum: { count: true },
        }),
      ]);
      const today_count = myTodayTotals._sum.total_count ?? 0;

      // Achieved = approved matching item counts (the target's activity type; a website target on
      // that website only, a no-website target on any of their websites, as its own entry).
      // Progress is capped at 100%; a target of 0 has no progress figure (null).
      const myAchieved = seoTargetAchieved(
        myTargets,
        seoItemTotals(myApprovedLogs, myItemGroups as any[]),
      );
      const targets = myTargets.map((target, i) => ({
        id: target.id,
        activity_type: target.activity_type?.name ?? '',
        website_id: target.website_id,
        website:
          target.website_id == null
            ? 'Overall'
            : (target.website?.website_name ?? ''),
        completed: myAchieved[i],
        target: target.target_count,
        progress: seoPercentage(myAchieved[i], target.target_count),
      }));

      return {
        kpis: {
          today_count,
          // Deprecated: a constant kept for API compatibility only (no consumer; not a measurement)
          progress_pct: 100,
          assigned_websites,
          pending_tasks,
          pending_reminders,
        },
        targets,
      };
    }
  }

  async getTeamPerformance(user: any) {
    if (!this.isPrivileged(user)) {
      throw new ForbiddenException('Only SEO Managers and Admins can view team performance.');
    }

    const execs = await this.prisma.user.findMany({
      // SEO executives by primary or active secondary role
      where: usersWithRoleNamesWhere(['SEO_EXECUTIVE']),
      select: { id: true, name: true, username: true },
    });

    if (execs.length === 0) return [];

    // Grouped queries for every executive at once (a fixed number, whatever the team size): active
    // websites assigned to each, and the sum of total_count over each one's logs of the business
    // day, the business week (Monday to Sunday) and the calendar month, any status (as before).
    // Previously all three figures were the all-time total. An executive missing from a group has 0.
    const now = new Date();
    const today = businessToday(now);
    const week = businessWeekRange(now);
    const month = businessMonthRange(now);
    const ids = execs.map((exec) => exec.id);
    const activityByExec = (log_date: any) =>
      this.prisma.sEODailyWorkLog.groupBy({
        by: ['executive_id'],
        where: { executive_id: { in: ids }, log_date },
        _sum: { total_count: true },
      });
    // Phase 5.5c: and each one's approved and rejected log counts of the month (approval rate)
    const [websiteGroups, todayGroups, weekGroups, monthGroups, reviewGroups] =
      await Promise.all([
        this.prisma.sEOWebsite.groupBy({
          by: ['assigned_executive_id'],
          where: { assigned_executive_id: { in: ids }, status: 'active' },
          _count: { _all: true },
        }),
        activityByExec(today),
        activityByExec({ gte: week.start, lt: week.end }),
        activityByExec({ gte: month.start, lt: month.end }),
        this.prisma.sEODailyWorkLog.groupBy({
          by: ['executive_id', 'status'],
          where: {
            executive_id: { in: ids },
            status: { in: ['approved', 'rejected'] },
            log_date: { gte: month.start, lt: month.end },
          },
          _count: { _all: true },
        }),
      ]);
    const websitesByExec = new Map(
      websiteGroups.map((g) => [g.assigned_executive_id, g._count._all]),
    );
    const totals = (groups: any[]) =>
      new Map<number, number>(
        groups.map((g) => [g.executive_id, g._sum.total_count ?? 0]),
      );
    const todayByExec = totals(todayGroups);
    const weekByExec = totals(weekGroups);
    const monthByExec = totals(monthGroups);
    const reviewed = (executiveId: number, status: string) =>
      reviewGroups.find(
        (g: any) => g.executive_id === executiveId && g.status === status,
      )?._count._all ?? 0;

    const leaderboard = execs.map((exec) => {
      const assigned_websites = websitesByExec.get(exec.id) ?? 0;

      return {
        id: exec.id,
        name: exec.name || exec.username,
        activities_today: todayByExec.get(exec.id) ?? 0,
        activities_this_week: weekByExec.get(exec.id) ?? 0,
        activities_this_month: monthByExec.get(exec.id) ?? 0,
        // approved / (approved + rejected) logs of the month; none reviewed: null (was 100)
        approval_rate: seoPercentage(
          reviewed(exec.id, 'approved'),
          reviewed(exec.id, 'approved') + reviewed(exec.id, 'rejected'),
        ),
        assigned_websites,
        // Deprecated: always empty, kept for API compatibility only (no consumer)
        breakdown: {},
      };
    });

    return leaderboard.sort((a, b) => b.activities_this_month - a.activities_this_month);
  }

  // -------------------------------------------------------------
  // 6. SEO MONTHLY TARGETS
  // -------------------------------------------------------------
  private formatMonthlyTarget(target: any) {
    if (!target) return null;
    const exec = target.executive;
    const web = target.website;
    const act = target.activity_type;

    return {
      ...target,
      executive_name: exec ? (exec.name || exec.username) : '',
      website_name: web ? web.website_name : 'Overall',
      activity_type_name: act ? act.name : '',
    };
  }

  async getMonthlyTargets(user: any) {
    // Monthly targets are internal staff goals (the SEO page); no client-portal screen uses them.
    // CLIENT users previously received every client's targets; they now receive none.
    if (this.isClient(user)) return [];
    const where: any = {};
    if (this.isExecutive(user)) {
      where.executive_id = user.id;
    } else if (!this.staffMayRead(user, 'targets')) {
      return []; // other staff without an SEO target/dashboard permission
    }
    const targets = await this.prisma.sEOMonthlyTarget.findMany({
      where,
      include: {
        executive: { select: SEO_USER_SELECT },
        website: true,
        activity_type: true,
      },
      orderBy: [{ month: 'desc' }, { executive: { username: 'asc' } }],
    });
    return targets.map((t) => this.formatMonthlyTarget(t));
  }

  async createMonthlyTarget(user: any, data: any) {
    if (!this.isPrivileged(user)) {
      throw new ForbiddenException('Only SEO Managers and Admins can create targets.');
    }
    const created = await this.prisma.sEOMonthlyTarget.create({
      data: {
        executive_id: Number(data.executive_id || data.executive),
        website_id: data.website_id || data.website ? Number(data.website_id || data.website) : null,
        month: data.month,
        activity_type_id: Number(data.activity_type_id || data.activity_type),
        target_count: Number(data.target_count || 0),
      },
      include: {
        executive: { select: SEO_USER_SELECT },
        website: true,
        activity_type: true,
      },
    });
    return this.formatMonthlyTarget(created);
  }

  async deleteMonthlyTarget(user: any, id: number) {
    if (!this.isPrivileged(user)) {
      throw new ForbiddenException('Only SEO Managers and Admins can delete targets.');
    }
    return this.prisma.sEOMonthlyTarget.delete({ where: { id } });
  }

  // -------------------------------------------------------------
  // 7. SEO TASKS
  // -------------------------------------------------------------
  async getTasks(user: any, query: any) {
    // Mandatory access scope, for the list and the stats alike: an SEO executive only ever sees
    // their own tasks, and a CLIENT user only tasks of their own client's websites, whatever the
    // request parameters (a ?website= of another client adds to this scope and matches nothing)
    let scope: any = {};
    if (this.isExecutive(user)) {
      scope = { assigned_executive_id: user.id };
    } else if (this.isClient(user)) {
      const client = await this.resolveOwnClient(user);
      // No client resolved: match no task (Prisma treats `in: []` as always false)
      scope = client
        ? { website: { client_id: client.id } }
        : { id: { in: [] } };
    } else if (!this.staffMayRead(user, 'tasks')) {
      // Other staff without an SEO task/dashboard permission: no task, whatever the filters
      scope = { id: { in: [] } };
    }
    const where: any = { ...scope };

    if (query.website) where.website_id = Number(query.website);
    // Filtering by executive is for roles that may see other executives' tasks (the same rule as
    // the daily logs); it can never replace an executive's own scope
    if (query.executive && !this.isExecutive(user) && !this.isClient(user)) {
      where.assigned_executive_id = Number(query.executive);
    }
    if (query.priority) where.priority = query.priority;
    if (query.activity_type) where.activity_type_id = Number(query.activity_type);

    // "Search by task title, website, or executive...": the executive is shown as name (or
    // username). Partial and case-insensitive through the columns' *_ci collation; an executive's
    // own-tasks restriction above still applies.
    const search = String(query.search ?? '').trim();
    if (search) {
      where.OR = [
        { title: { contains: search } },
        { description: { contains: search } },
        { website: { website_name: { contains: search } } },
        { assigned_executive: { name: { contains: search } } },
        { assigned_executive: { username: { contains: search } } },
      ];
    }

    // Overdue = due before today's business date (Asia/Kolkata, stored-DATE representation;
    // previously the server's local midnight)
    const today = businessToday();

    if (query.status) {
      if (query.status === 'overdue') {
        where.due_date = { lt: today };
        where.NOT = { status: 'completed' };
      } else {
        where.status = query.status;
      }
    }

    const page = Number(query.page || 1);
    const pageSize = Number(query.page_size || 10);
    // Own keys only: "constructor" and the like fall back to the default too
    const orderBy = Object.prototype.hasOwnProperty.call(
      SEO_TASK_ORDERING,
      query.ordering,
    )
      ? SEO_TASK_ORDERING[query.ordering]
      : SEO_TASK_ORDERING.newest;

    // With a status filter the stats cover every status, but never beyond the caller's scope
    const stats_qs: any = { ...(where.status ? scope : where) };

    // Independent reads, run together. The per-status figures come from one grouped count over the
    // stats filter (previously one count per status); its groups add up to the stats total, as
    // every task has a status.
    const [tasks, total, statusGroups, overdue] = await Promise.all([
      this.prisma.sEOTask.findMany({
        where,
        include: {
          website: true,
          assigned_executive: { select: SEO_USER_SELECT },
          created_by: { select: SEO_USER_SELECT },
          activity_type: true,
          timeline: { orderBy: { event_time: 'asc' } },
        },
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy,
      }),
      this.prisma.sEOTask.count({ where }),
      this.prisma.sEOTask.groupBy({
        by: ['status'],
        where: stats_qs,
        _count: { _all: true },
      }),
      this.prisma.sEOTask.count({
        where: {
          ...stats_qs,
          due_date: { lt: today },
          NOT: { status: 'completed' },
        },
      }),
    ]);
    const statusCount = (status: string) =>
      statusGroups.find((g: any) => g.status === status)?._count._all ?? 0;
    const statsTotal = statusGroups.reduce(
      (sum: number, g: any) => sum + g._count._all,
      0,
    );
    const pending = statusCount('pending');
    const in_progress = statusCount('in_progress');
    const ready_for_review = statusCount('ready_for_review');
    const completed = statusCount('completed');

    return {
      count: total,
      next: page * pageSize < total ? `/api/v1/seo-tasks/?page=${page + 1}` : null,
      previous: page > 1 ? `/api/v1/seo-tasks/?page=${page - 1}` : null,
      // The labels the task cards show (executive shown by name, or username when it has none)
      results: tasks.map((t: any) => ({
        ...t,
        assigned_executive_name:
          t.assigned_executive?.name || t.assigned_executive?.username || '',
        website_name: t.website?.website_name ?? '',
        activity_type_name: t.activity_type?.name ?? null,
      })),
      stats: {
        total: statsTotal,
        pending,
        in_progress,
        ready_for_review,
        completed,
        overdue,
        // No reliable completion or review timestamps exist: no average (null), not a measured 0
        avg_completion_time: null,
        avg_review_time: null,
      },
    };
  }

  async createTask(user: any, data: any) {
    if (!this.isPrivileged(user)) {
      throw new ForbiddenException('Only SEO Managers and Admins can assign SEO tasks.');
    }

    const assignedExecId = Number(data.assigned_executive_id || data.assigned_executive);
    // Only the label used in the timeline entry below
    const execUser = await this.prisma.user.findUnique({
      where: { id: assignedExecId },
      select: { name: true, username: true },
    });

    const task = await this.prisma.sEOTask.create({
      data: {
        title: data.title,
        description: data.description,
        website_id: Number(data.website_id || data.website),
        assigned_executive_id: assignedExecId,
        due_date: new Date(data.due_date),
        priority: data.priority || 'medium',
        status: data.status || 'pending',
        activity_type_id: data.activity_type_id || data.activity_type ? Number(data.activity_type_id || data.activity_type) : null,
        created_by_id: user.id,
      },
      include: {
        website: true,
        assigned_executive: { select: SEO_USER_SELECT },
        created_by: { select: SEO_USER_SELECT },
      },
    });

    await this.prisma.sEOTaskTimeline.create({
      data: {
        task_id: task.id,
        user_id: user.id,
        user_name: user.name || user.username,
        action: 'Task Assigned',
        remarks: `Assigned to ${execUser?.name || execUser?.username || 'Executive'}`,
      },
    });

    return task;
  }

  async updateTask(user: any, id: number, data: any) {
    const oldTask = await this.prisma.sEOTask.findUnique({ where: { id } });
    if (!oldTask) throw new NotFoundException('Task not found');
    // Previously any logged-in user (including clients) could edit any SEO task
    const isPriv = this.isPrivileged(user);
    if (!isPriv && !(this.isExecutive(user) && oldTask.assigned_executive_id === user.id)) {
      throw new ForbiddenException('Only SEO managers and the assigned executive can update this task.');
    }
    data = data ?? {};

    // The assigned executive only moves their own task between pending and in_progress. Completion
    // goes through review (ready-for-review, then the manager's review); every other field is the
    // manager's. Previously the executive could change every field, reassign the task, move it to
    // another client's website or mark it completed.
    if (!isPriv) {
      const forbidden = EXECUTIVE_FORBIDDEN_TASK_FIELDS.filter(
        (field) => data[field] !== undefined,
      );
      if (forbidden.length > 0) {
        throw new ForbiddenException(
          `Only SEO managers can change ${forbidden.join(', ')} of a task.`,
        );
      }
      if (!EXECUTIVE_TASK_STATUSES.includes(data.status)) {
        throw new BadRequestException(
          "Status must be 'pending' or 'in_progress'. Use 'Mark Ready for Review' to submit a task.",
        );
      }
      if (!EXECUTIVE_TASK_STATUSES.includes(oldTask.status)) {
        throw new ConflictException(
          `The task is ${oldTask.status} and can no longer be changed by the executive.`,
        );
      }
      const updatedTask = await this.prisma.sEOTask.update({
        where: { id },
        data: { status: data.status },
        include: {
          website: true,
          assigned_executive: { select: SEO_USER_SELECT },
        },
      });
      if (data.status !== oldTask.status) {
        await this.prisma.sEOTaskTimeline.create({
          data: {
            task_id: updatedTask.id,
            user_id: user.id,
            user_name: user.name || user.username,
            action: 'Status Changed',
            remarks: `Status changed from ${oldTask.status} to ${data.status} by the assigned executive.`,
          },
        });
      }
      return updatedTask;
    }

    // Managers: unchanged, except that an unknown status is refused here (it reached Prisma and
    // failed with a 500)
    if (data.status && !SEO_TASK_STATUSES.includes(data.status)) {
      throw new BadRequestException(
        `Invalid task status '${String(data.status)}'.`,
      );
    }

    const updateData: any = {};
    if (data.title !== undefined) updateData.title = data.title;
    if (data.description !== undefined) updateData.description = data.description;
    if (data.website_id || data.website) updateData.website_id = Number(data.website_id || data.website);
    if (data.assigned_executive_id || data.assigned_executive) {
      updateData.assigned_executive_id = Number(data.assigned_executive_id || data.assigned_executive);
    }
    if (data.due_date) updateData.due_date = new Date(data.due_date);
    if (data.priority) updateData.priority = data.priority;
    if (data.status) updateData.status = data.status;

    const updatedTask = await this.prisma.sEOTask.update({
      where: { id },
      data: updateData,
      include: {
        website: true,
        assigned_executive: { select: SEO_USER_SELECT },
      },
    });

    if (updateData.assigned_executive_id && updateData.assigned_executive_id !== oldTask.assigned_executive_id) {
      const newExec = updatedTask.assigned_executive;
      await this.prisma.sEOTaskTimeline.create({
        data: {
          task_id: updatedTask.id,
          user_id: user.id,
          user_name: user.name || user.username,
          action: 'Task Reassigned',
          remarks: `Reassigned to ${newExec?.name || newExec?.username}`,
        },
      });
    }

    return updatedTask;
  }

  async deleteTask(user: any, id: number) {
    if (!this.isPrivileged(user)) {
      throw new ForbiddenException('Only SEO Managers and Admins can delete SEO tasks.');
    }
    return this.prisma.sEOTask.delete({ where: { id } });
  }

  async reviewTask(user: any, id: number, actionType: string, remarks?: string) {
    if (!this.isPrivileged(user)) {
      throw new ForbiddenException('Only SEO Managers and Admins can review tasks.');
    }
    const task = await this.prisma.sEOTask.findUnique({ where: { id } });
    if (!task) throw new NotFoundException('Task not found');

    const execName = user.name || user.username;

    if (actionType === 'approve') {
      await this.prisma.sEOTask.update({
        where: { id },
        data: {
          status: 'completed',
          review_status: 'approved',
          manager_remarks: remarks || null,
        },
      });
      await this.prisma.sEODailyWorkLog.updateMany({
        where: { seo_task_id: id, status: 'submitted' },
        data: {
          status: 'approved',
          approved_by_id: user.id,
          approved_date: new Date(),
        },
      });
      await this.prisma.sEOTaskTimeline.create({
        data: {
          task_id: id,
          user_id: user.id,
          user_name: execName,
          action: 'Manager Marked Task as Completed',
          remarks: remarks || 'Approved and completed by manager.',
        },
      });
      return { status: 'completed', review_status: 'approved' };
    } else if (actionType === 'reject') {
      await this.prisma.sEOTask.update({
        where: { id },
        data: {
          status: 'in_progress',
          review_status: 'rejected',
          manager_remarks: remarks || null,
        },
      });
      await this.prisma.sEODailyWorkLog.updateMany({
        where: { seo_task_id: id, status: 'submitted' },
        data: {
          status: 'rejected',
          rejected_by_id: user.id,
          rejected_date: new Date(),
          remarks_by_manager: remarks || null,
        },
      });
      await this.prisma.sEOTaskTimeline.create({
        data: {
          task_id: id,
          user_id: user.id,
          user_name: execName,
          action: 'Manager Returned Task to In Progress',
          remarks: remarks || 'Returned to in_progress by manager.',
        },
      });
      return { status: 'in_progress', review_status: 'rejected' };
    } else {
      throw new BadRequestException("Invalid action. Must be 'approve' or 'reject'.");
    }
  }

  async markTaskReadyForReview(user: any, id: number) {
    const task = await this.prisma.sEOTask.findUnique({ where: { id } });
    if (!task) throw new NotFoundException('Task not found');

    if (task.assigned_executive_id !== user.id && !this.isPrivileged(user)) {
      throw new ForbiddenException('You are not authorized to mark this task as ready for review.');
    }

    await this.prisma.sEOTask.update({
      where: { id },
      data: { status: 'ready_for_review', review_status: 'pending' },
    });

    await this.prisma.sEOTaskTimeline.create({
      data: {
        task_id: id,
        user_id: user.id,
        user_name: user.name || user.username,
        action: 'Marked Ready for Review',
        remarks: 'Task submitted by executive for manager review.',
      },
    });

    return { status: 'ready_for_review', review_status: 'pending' };
  }

  // -------------------------------------------------------------
  // 8. SEO REMINDERS
  // -------------------------------------------------------------
  async getReminders(user: any) {
    // SEO reminders are an internal staff tool (the SEO page); no client-portal screen uses them.
    // CLIENT users previously received every client's reminders; they now receive none.
    if (this.isClient(user)) return [];
    const where: any = {};
    if (this.isExecutive(user)) {
      where.assigned_executive_id = user.id;
    } else if (!this.staffMayRead(user, 'reminders')) {
      return []; // other staff without an SEO reminder/dashboard permission
    }
    return this.prisma.sEOReminder.findMany({
      where,
      include: {
        website: true,
        assigned_executive: { select: SEO_USER_SELECT },
        created_by: { select: SEO_USER_SELECT },
      },
      orderBy: { due_date: 'asc' },
    });
  }

  async createReminder(user: any, data: any) {
    if (!this.isPrivileged(user)) {
      throw new ForbiddenException('Only SEO Managers and Admins can set SEO reminders.');
    }
    return this.prisma.sEOReminder.create({
      data: {
        title: data.title,
        description: data.description || null,
        website_id: Number(data.website_id || data.website),
        assigned_executive_id: Number(data.assigned_executive_id || data.assigned_executive),
        due_date: new Date(data.due_date),
        priority: data.priority || 'medium',
        status: data.status || 'pending',
        created_by_id: user.id,
      },
      include: {
        website: true,
        assigned_executive: { select: SEO_USER_SELECT },
        created_by: { select: SEO_USER_SELECT },
      },
    });
  }

  async updateReminder(user: any, id: number, data: any) {
    const reminder = await this.prisma.sEOReminder.findUnique({ where: { id } });
    if (!reminder) throw new NotFoundException('Reminder not found');
    if (!this.isPrivileged(user) && !(this.isExecutive(user) && reminder.assigned_executive_id === user.id)) {
      throw new ForbiddenException('Only SEO managers and the assigned executive can update this reminder.');
    }
    return this.prisma.sEOReminder.update({
      where: { id },
      data: {
        status: data.status,
        title: data.title,
        description: data.description,
      },
      include: {
        website: true,
        assigned_executive: { select: SEO_USER_SELECT },
      },
    });
  }

  async deleteReminder(user: any, id: number) {
    // Same rule as creating reminders: SEO managers only
    if (!this.isPrivileged(user)) {
      throw new ForbiddenException('Only SEO managers can delete reminders.');
    }
    return this.prisma.sEOReminder.delete({ where: { id } });
  }

  // -------------------------------------------------------------
  // 9. SEO CREDENTIALS
  // -------------------------------------------------------------
  /** Passwords are never returned (any viewer): the mask when one is stored, else ''. */
  private formatCredential(c: any) {
    return { ...c, password: c.password ? PASSWORD_MASK : '' };
  }

  /** Metadata only. Scope unchanged: SEO managers and super admins all; executives their assigned websites. */
  async getCredentials(user: any) {
    const where: any = {};
    if (this.isExecutive(user)) {
      where.website = { assigned_executive_id: user.id };
    } else if (!this.isPrivileged(user)) {
      throw new ForbiddenException('You do not have permission to view SEO credentials.');
    }
    const creds = await this.prisma.sEOCredential.findMany({
      where,
      include: { website: true },
      orderBy: [{ website_id: 'asc' }, { platform: 'asc' }],
    });
    return creds.map((c) => this.formatCredential(c));
  }

  async createCredential(user: any, data: any, context: CredentialAuditContext) {
    if (!this.isPrivileged(user)) {
      throw new ForbiddenException('Only SEO Managers and Admins can create credentials.');
    }
    const password = data.password ? String(data.password) : '';
    if (password) this.withCryptoErrorsSync(() => this.credentialCrypto.assertReady());

    const cred = await this.withCryptoErrors(() =>
      this.prisma.$transaction(async (tx: any) => {
        // The record id is part of the AAD: create with '' (the column is NOT NULL), then store the
        // encrypted password in the same transaction; any failure rolls both back
        let row = await tx.sEOCredential.create({
          data: {
            website_id: Number(data.website_id || data.website),
            platform: data.platform,
            username: data.username,
            password: '',
            notes: data.notes || null,
          },
          include: { website: true },
        });
        if (password) {
          row = await tx.sEOCredential.update({
            where: { id: row.id },
            data: { password: this.encryptSecret(password, { ...SEO_CREDENTIAL_AAD, recordId: row.id }) },
            include: { website: true },
          });
        }
        await this.credentialAudit.record(context, { credentialType: 'seo', credentialId: row.id, action: 'CREATE' }, tx);
        return row;
      }),
    );
    return this.formatCredential(cred);
  }

  /**
   * Partial update. Password: omitted, null or the mask keeps the stored one; '' clears it (stored
   * as '', the column is NOT NULL); any other value replaces it.
   */
  async updateCredential(user: any, id: number, data: any, context: CredentialAuditContext) {
    if (!this.isPrivileged(user)) {
      throw new ForbiddenException('Only SEO Managers and Admins can update credentials.');
    }
    const existing = await this.prisma.sEOCredential.findUnique({ where: { id }, select: { id: true } });
    if (!existing) throw new NotFoundException('SEO credential not found');

    const payload: any = {};
    if (data.platform) payload.platform = data.platform;
    if (data.username) payload.username = data.username;
    if (data.notes !== undefined) payload.notes = data.notes;
    const secretChanged = data.password !== undefined && data.password !== null && data.password !== PASSWORD_MASK;
    if (secretChanged) {
      payload.password = data.password
        ? (this.withCryptoErrorsSync(() => this.credentialCrypto.assertReady()),
          this.encryptSecret(String(data.password), { ...SEO_CREDENTIAL_AAD, recordId: id }))
        : '';
    }

    const cred = await this.prisma.$transaction(async (tx: any) => {
      const row = await tx.sEOCredential.update({ where: { id }, data: payload, include: { website: true } });
      if (secretChanged) {
        await this.credentialAudit.record(context, { credentialType: 'seo', credentialId: id, action: 'UPDATE_SECRET' }, tx);
      }
      return row;
    });
    return this.formatCredential(cred);
  }

  async deleteCredential(user: any, id: number, context: CredentialAuditContext) {
    if (!this.isPrivileged(user)) {
      throw new ForbiddenException('Only SEO Managers and Admins can delete credentials.');
    }
    const existing = await this.prisma.sEOCredential.findUnique({ where: { id }, select: { id: true } });
    if (!existing) throw new NotFoundException('SEO credential not found');
    return this.prisma.$transaction(async (tx: any) => {
      const deleted = await tx.sEOCredential.delete({ where: { id } });
      await this.credentialAudit.record(context, { credentialType: 'seo', credentialId: id, action: 'DELETE' }, tx);
      return deleted;
    });
  }

  /**
   * One decrypted SEO credential password. Requires REVEAL_CREDENTIALS (or super admin) and the
   * existing scope (SEO managers and super admins: all; executives: assigned websites). A refused
   * attempt is audited (REVEAL_DENIED) and answered like a missing record; the password is returned
   * only after the REVEAL row is written.
   */
  async revealCredentialPassword(user: any, id: number, context: CredentialAuditContext) {
    const deny = () =>
      this.credentialAudit
        .record(context, { credentialType: 'seo', credentialId: id, action: 'REVEAL_DENIED' })
        .catch(() => undefined); // the request is refused either way
    if (!canRevealCredentials(user)) {
      await deny();
      throw new ForbiddenException('You do not have permission to reveal credentials.');
    }
    const cred = await this.prisma.sEOCredential.findUnique({
      where: { id },
      select: { id: true, password: true, website: { select: { assigned_executive_id: true } } },
    });
    if (!cred) throw new NotFoundException('SEO credential not found');
    const inScope = this.isPrivileged(user) || (this.isExecutive(user) && cred.website?.assigned_executive_id === user.id);
    if (!inScope) {
      await deny();
      throw new NotFoundException('SEO credential not found');
    }
    const password = cred.password ? this.readSecret(cred.password, { ...SEO_CREDENTIAL_AAD, recordId: id }) : '';
    await this.credentialAudit.record(context, { credentialType: 'seo', credentialId: id, action: 'REVEAL' });
    return { password };
  }

  // -------------------------------------------------------------
  // HELPER: CREDENTIAL ENCRYPTION (CredentialCryptoService)
  // -------------------------------------------------------------
  private encryptSecret(plaintext: string, aad: { table: string; field: string; recordId: number }): string {
    return this.withCryptoErrorsSync(() => this.credentialCrypto.encrypt(plaintext, aad));
  }

  /**
   * gcm1 values, plus the formats these tables held before: static-key hex (Node) and Django
   * Fernet (needs CREDENTIAL_LEGACY_DJANGO_SECRET_KEY). Anything else is refused for manual review;
   * the stored value is never returned or rewritten.
   */
  private readSecret(stored: string, aad: { table: string; field: string; recordId: number }): string {
    return this.withCryptoErrorsSync(() => {
      const format = this.credentialCrypto.classify(stored);
      if (format === 'gcm1') return this.credentialCrypto.decrypt(stored, aad);
      if (format === 'legacy-cbc-static' || format === 'legacy-fernet') return this.credentialCrypto.decryptLegacy(stored).plaintext;
      throw new UnprocessableEntityException(
        'The stored password is not in a recognised encrypted format and needs manual review. Replace it to continue.',
      );
    });
  }

  /** Fails before any write when new item passwords are sent but encryption is not configured. */
  private assertCryptoReadyFor(items: any[]) {
    if (items.some((item: any) => item?.password)) this.withCryptoErrorsSync(() => this.credentialCrypto.assertReady());
  }

  private withCryptoErrorsSync<T>(fn: () => T): T {
    try {
      return fn();
    } catch (error) {
      throw credentialCryptoHttpError(error);
    }
  }

  private async withCryptoErrors<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      throw credentialCryptoHttpError(error);
    }
  }

}
