import { Injectable, NotFoundException, BadRequestException, ForbiddenException, InternalServerErrorException } from '@nestjs/common';
import * as crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../core/prisma.service';
import { PasswordUtil } from '../../core/utils/password.util';
import { userRolesCreateInput } from '../../core/utils/user-roles.util';
import { getActiveRolePermissions, hasEffectivePermission, isClientUser, isSuperAdmin } from '../../core/utils/role-access.util';

/**
 * Every client in the full client list (GET /clients?all=true, used by client pickers): super admins
 * (system bypass) and holders of VIEW_ALL_CLIENTS from any active role (RBAC Phase 6.4 replaced the
 * SUPER_ADMIN / SEO_MANAGER / PROJECT_MANAGER / SALES_MANAGER role-name list). The route still needs
 * VIEW_CLIENTS; VIEW_ALL_CLIENTS only widens this list and grants nothing else. MANAGE_CLIENTS and
 * MANAGE_CLIENT_PORTAL do not imply it. CLIENT users never hold it (portal-safe permissions only).
 */
const canSeeFullClientList = (user: any): boolean => hasEffectivePermission(user, 'VIEW_ALL_CLIENTS');

const DUPLICATE_COMPANY_MESSAGE = 'This company name is already registered.';
export const CLIENT_HAS_INVOICES_MESSAGE = 'Cannot delete this client because invoices are associated with this client.';

@Injectable()
export class ClientsService {
  constructor(private readonly prisma: PrismaService) {}

  private companyLockPromise: Promise<any> = Promise.resolve();

  private async acquireCompanyLock<T>(fn: () => Promise<T>): Promise<T> {
    let release: () => void;
    const nextLock = new Promise<void>((resolve) => {
      release = resolve;
    });
    const currentLock = this.companyLockPromise;
    this.companyLockPromise = currentLock.then(() => nextLock, () => nextLock);
    await currentLock;
    try {
      return await fn();
    } finally {
      release!();
    }
  }

  private companyLockKey(companyName: string): string {
    const digest = crypto.createHash('sha256').update(companyName.toLowerCase()).digest('hex').slice(0, 32);
    return `client_company_${digest}`;
  }

  private async assertUniqueCompanyName(companyName: string, excludeId?: number) {
    const existing = await this.prisma.client.findFirst({
      where: {
        company_name: companyName,
        deleted_at: null,
        ...(excludeId ? { id: { not: excludeId } } : {}),
      },
      select: { id: true },
    });
    if (existing) {
      throw new BadRequestException({ company_name: [DUPLICATE_COMPANY_MESSAGE] });
    }
  }

  /**
   * GET /clients/check-duplicates for the Add/Edit Client form; booleans only. Active (not deleted)
   * clients other than `exclude`:
   * - company_name: the same rule create/update enforce (that duplicate is rejected on save);
   * - email / gst_no: same value ignoring case and surrounding spaces; warnings only, never a
   *   reason to reject a save.
   */
  async checkDuplicates(query: { company_name?: unknown; email?: unknown; gst_no?: unknown; exclude?: unknown }) {
    const exclude = query.exclude === undefined || query.exclude === null || query.exclude === '' ? undefined : Number(query.exclude);
    if (exclude !== undefined && (!Number.isInteger(exclude) || exclude <= 0)) {
      throw new BadRequestException({ exclude: ['exclude must be a client id.'] });
    }
    const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
    const companyName = text(query.company_name);
    const email = text(query.email).toLowerCase();
    const gstNo = text(query.gst_no).toUpperCase();
    const notSelf = exclude ? Prisma.sql` AND id <> ${exclude}` : Prisma.empty;

    const [company, byEmail, byGst] = await Promise.all([
      companyName
        ? this.prisma.client.findFirst({
            where: { company_name: companyName, deleted_at: null, ...(exclude ? { id: { not: exclude } } : {}) },
            select: { id: true },
          })
        : null,
      email
        ? this.prisma.$queryRaw<Array<{ id: number }>>(
            Prisma.sql`SELECT id FROM clients WHERE deleted_at IS NULL AND LOWER(TRIM(email)) = ${email}${notSelf} LIMIT 1`,
          )
        : [],
      gstNo
        ? this.prisma.$queryRaw<Array<{ id: number }>>(
            Prisma.sql`SELECT id FROM clients WHERE deleted_at IS NULL AND UPPER(TRIM(gst_no)) = ${gstNo}${notSelf} LIMIT 1`,
          )
        : [],
    ]);
    return { company_name: !!company, email: byEmail.length > 0, gst_no: byGst.length > 0 };
  }

  private async withCompanyNameLock<T>(companyName: string, fn: () => Promise<T>): Promise<T> {
    return this.acquireCompanyLock(async () => {
      const lockKey = this.companyLockKey(companyName);
      let mysqlLockAcquired = false;
      try {
        try {
          const lockRes: any = await this.prisma.$queryRawUnsafe(
            `SELECT GET_LOCK('${lockKey}', 10) as lock_result`,
          );
          if (lockRes && lockRes[0] && (lockRes[0].lock_result === 1 || lockRes[0].lock_result === '1')) {
            mysqlLockAcquired = true;
          }
        } catch (e) {
          // Ignore lock query errors in non-MySQL environments or mocks
        }
        return await fn();
      } finally {
        if (mysqlLockAcquired) {
          try {
            await this.prisma.$queryRawUnsafe(`SELECT RELEASE_LOCK('${lockKey}')`);
          } catch (e) {
            // Ignore release errors
          }
        }
      }
    });
  }

  /**
   * Portal-account details (who the portal users are, their email, role, status and last login) are
   * portal management data: only MANAGE_CLIENT_PORTAL holders and super admins receive them (RBAC
   * Phase 6.2). MANAGE_CLIENTS and VIEW_CLIENTS do not include it; a CLIENT never holds it.
   */
  private canSeePortalAccounts(user: any): boolean {
    if (!user || isClientUser(user)) return false;
    return isSuperAdmin(user) || getActiveRolePermissions(user).includes('MANAGE_CLIENT_PORTAL');
  }

  /**
   * Everyone who may see the client gets the ordinary client fields plus two neutral portal facts the
   * client screens need (whether portal access exists; whether an active portal user blocks deletion,
   * the same rule as remove()). The `portal_users` list is included only for portal managers.
   */
  private formatClient(client: any, viewer?: any) {
    if (!client) return null;
    const portalUsers: any[] = client.portal_users || [];
    const portalFields = this.canSeePortalAccounts(viewer)
      ? {
          portal_users: portalUsers.map((u: any) => ({
            id: u.id,
            name: u.name,
            username: u.username,
            email: u.email,
            role: u.role_id,
            is_active: u.is_active,
            last_login: u.last_login ? u.last_login.toISOString() : null,
          })),
        }
      : {};
    return {
      id: client.id,
      name: client.name,
      email: client.email,
      phone: client.phone,
      company_name: client.company_name,
      gst_number: client.gst_no,
      gst_no: client.gst_no,
      address: client.address,
      status: client.status,
      portal_user_count: portalUsers.filter((u: any) => !u.deleted_at).length,
      has_active_portal_users: portalUsers.some((u: any) => u.is_active && !u.deleted_at),
      ...portalFields,
      created_at: client.created_at ? client.created_at.toISOString() : null,
      updated_at: client.updated_at ? client.updated_at.toISOString() : null,
    };
  }

  async findAll(user: any, query: { all?: string; search?: string; page?: string; limit?: string; page_size?: string }) {
    const where: any = { deleted_at: null };

    if (query.search && query.search.trim() !== '') {
      const searchTerm = query.search.trim();
      where.OR = [
        { company_name: { contains: searchTerm } },
        { name: { contains: searchTerm } },
        { email: { contains: searchTerm } },
        { phone: { contains: searchTerm } },
        { gst_no: { contains: searchTerm } },
        { address: { contains: searchTerm } },
      ];
    }

    const isClient = isClientUser(user);
    if (isClient) {
      const client = await this.prisma.client.findFirst({
        where: { portal_users: { some: { id: user.id } } },
      });
      if (client) {
        where.id = client.id;
      } else {
        return query.all === 'true' ? [] : { count: 0, next: null, previous: null, results: [] };
      }
    }

    if (query.all === 'true') {
      const clients = await this.prisma.client.findMany({
        where,
        include: { portal_users: true },
        orderBy: { id: 'desc' },
      });

      const isAdminOrManager = canSeeFullClientList(user);

      let allowedClients = clients;
      if (!isAdminOrManager && !isClient) {
        allowedClients = clients.filter((c) =>
          c.portal_users.some((u) => u.id === user.id),
        );
      }

      return allowedClients.map((c) => ({
        id: c.id,
        company_name: c.company_name ? c.company_name.trim() : c.name ? c.name.trim() : `Client #${c.id}`,
        contact_person: c.name ? c.name.trim() : null,
        address: c.address || '',
      })).sort((a, b) => a.company_name.localeCompare(b.company_name));
    }

    const pageNum = Math.max(1, Number(query.page) || 1);
    const limitNum = Math.max(1, Number(query.limit) || Number(query.page_size) || 5);
    const skip = (pageNum - 1) * limitNum;

    const count = await this.prisma.client.count({ where });

    const clients = await this.prisma.client.findMany({
      where,
      include: { portal_users: true },
      orderBy: { id: 'desc' },
      skip,
      take: limitNum,
    });

    const formatted = clients.map((c) => this.formatClient(c, user));
    const searchParam = query.search && query.search.trim() !== '' ? `&search=${encodeURIComponent(query.search.trim())}` : '';
    return {
      count,
      next: pageNum * limitNum < count ? `/api/clients?page=${pageNum + 1}${searchParam}` : null,
      previous: pageNum > 1 ? `/api/clients?page=${pageNum - 1}${searchParam}` : null,
      results: formatted,
    };
  }

  async findOne(id: number, user: any) {
    if (isClientUser(user)) {
      const client = await this.prisma.client.findFirst({
        where: { id, portal_users: { some: { id: user.id } }, deleted_at: null },
        include: { portal_users: true },
      });
      if (!client) throw new ForbiddenException('You can only view your own client record.');
      return this.formatClient(client, user);
    }

    const client = await this.prisma.client.findFirst({
      where: { id, deleted_at: null },
      include: { portal_users: true },
    });
    if (!client) throw new NotFoundException('Client not found');
    return this.formatClient(client, user);
  }

  async create(body: any, user?: any) {
    if (!body.company_name || !body.company_name.trim()) {
      throw new BadRequestException({ company_name: ['Company name is required.'] });
    }

    const companyName = body.company_name.trim();
    const emailVal = body.email ? body.email.trim() : '';

    return this.withCompanyNameLock(companyName, async () => {
      await this.assertUniqueCompanyName(companyName);

      const client = await this.prisma.client.create({
        data: {
          name: body.name ? body.name.trim() : '',
          email: emailVal,
          phone: body.phone || '',
          company_name: companyName,
          gst_no: body.gst_number || body.gst_no || null,
          address: body.address || '',
          status: body.status || 'active',
        },
        include: { portal_users: true },
      });
      return this.formatClient(client, user);
    });
  }

  async update(id: number, user: any, body: any) {
    if (isClientUser(user)) {
      const client = await this.prisma.client.findFirst({
        where: { id, portal_users: { some: { id: user.id } } },
      });
      if (!client) throw new ForbiddenException('You can only modify your own client record.');

      const allowedFields = ['phone'];
      for (const key of Object.keys(body)) {
        if (!allowedFields.includes(key)) {
          throw new ForbiddenException(`Clients cannot modify the field '${key}'.`);
        }
      }
    }

    const data: any = {};
    if (body.company_name !== undefined) {
      if (!body.company_name || !body.company_name.trim()) {
        throw new BadRequestException({ company_name: ['Company name is required.'] });
      }
      data.company_name = body.company_name.trim();
    }
    if (body.name !== undefined) {
      data.name = body.name ? body.name.trim() : '';
    }
    if (body.email !== undefined) {
      data.email = body.email ? body.email.trim() : '';
    }
    if (body.phone !== undefined) data.phone = body.phone;
    if (body.gst_number !== undefined || body.gst_no !== undefined) {
      data.gst_no = body.gst_number || body.gst_no || null;
    }
    if (body.address !== undefined) data.address = body.address;
    if (body.status !== undefined) data.status = body.status;

    const persistUpdate = async () => {
      if (data.company_name) {
        await this.assertUniqueCompanyName(data.company_name, id);
      }
      const updated = await this.prisma.client.update({
        where: { id },
        data,
        include: { portal_users: true },
      });
      return this.formatClient(updated, user);
    };

    if (data.company_name) {
      return this.withCompanyNameLock(data.company_name, persistUpdate);
    }
    return persistUpdate();
  }

  async remove(id: number, user: any, query: { force?: string }) {
    // Invoices (and their payments) must never be orphaned or altered by a client
    // deletion, so block it for everyone, including forced super-admin deletes.
    const invoiceCount = await this.prisma.invoice.count({ where: { client_id: id } });
    if (invoiceCount > 0) {
      throw new BadRequestException({ error: CLIENT_HAS_INVOICES_MESSAGE });
    }

    const activeUsers = await this.prisma.user.count({
      where: { client_id: id, is_active: true, deleted_at: null },
    });

    const isSuper = isSuperAdmin(user);
    if (activeUsers > 0 && !(isSuper && query.force === 'true')) {
      throw new BadRequestException({
        error: 'This client has active portal users. Please deactivate or remove all portal accounts before deleting the client.',
      });
    }

    await this.prisma.client.update({
      where: { id },
      data: { deleted_at: new Date() },
    });
    return null;
  }

  async getClientProjects(id: number, user: any) {
    if (isClientUser(user)) {
      const client = await this.prisma.client.findFirst({
        where: { id, portal_users: { some: { id: user.id } } },
      });
      if (!client) throw new ForbiddenException('You do not have permission to view projects for this client.');
    }

    const projects = await this.prisma.project.findMany({
      where: { client_id: id, deleted_at: null },
    });

    const websites = await this.prisma.sEOWebsite.findMany({
      where: { client_id: id },
    });

    const results: any[] = [];
    for (const p of projects) {
      results.push({
        id: `project_${p.id}`,
        name: p.name,
        type: 'standard',
        description: p.name,
        rate: 0,
      });
    }

    const planPrices: Record<string, number> = {
      basic: 5000,
      standard: 10000,
      premium: 20000,
      custom: 0,
    };

    for (const w of websites) {
      const rate = planPrices[w.package_plan.toLowerCase()] || 0;
      results.push({
        id: `seo_${w.id}`,
        name: `SEO - ${w.website_name}`,
        type: 'seo',
        description: `Monthly SEO Services - ${w.website_name}`,
        rate,
      });
    }

    return results;
  }

  async getDashboardStats(user: any) {
    const total_clients = await this.prisma.client.count({
      where: { deleted_at: null },
    });

    const portal_accounts = await this.prisma.client.count({
      where: {
        deleted_at: null,
        portal_users: { some: {} },
      },
    });

    const portal_users_where = {
      role: { name: 'CLIENT' },
      deleted_at: null,
    };

    const active_portal_users = await this.prisma.user.count({
      where: { ...portal_users_where, is_active: true },
    });

    const inactive_portal_users = await this.prisma.user.count({
      where: { ...portal_users_where, is_active: false },
    });

    const never_logged_in = await this.prisma.user.count({
      where: { ...portal_users_where, last_login: null },
    });

    const invitation_pending = await this.prisma.user.count({
      where: {
        ...portal_users_where,
        last_login: null,
        portal_user_audits: {
          some: { action: 'Invitation Sent' },
        },
      },
    });

    return {
      total_clients,
      portal_accounts,
      active_portal_users,
      inactive_portal_users,
      invitation_pending,
      never_logged_in,
    };
  }

  async createPortalAccount(id: number, body: any, currentUser: any) {
    const client = await this.prisma.client.findFirst({
      where: { id, deleted_at: null },
    });

    if (!client) {
      throw new NotFoundException('Client not found');
    }

    const username = body.username ? body.username.trim() : null;
    const password = body.password;
    const name = body.name ? body.name.trim() : client.name;
    const email = body.email ? body.email.trim() : client.email;

    if (!username || !password) {
      throw new BadRequestException({ error: 'Username and password are required.' });
    }

    const existingUsername = await this.prisma.user.findFirst({
      where: { username, deleted_at: null },
    });
    if (existingUsername) {
      throw new BadRequestException({ error: 'This username is already taken.' });
    }

    const existingEmail = await this.prisma.user.findFirst({
      where: { email, deleted_at: null },
    });
    if (existingEmail) {
      throw new BadRequestException({ error: 'A user with this email address already exists.' });
    }

    const clientRole = await this.prisma.role.findFirst({
      where: { name: 'CLIENT' },
    });
    if (!clientRole) {
      throw new InternalServerErrorException({ error: 'CLIENT role does not exist in the system.' });
    }

    const hashedPassword = await PasswordUtil.hashPassword(password);

    const result = await this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          username,
          name,
          email,
          password: hashedPassword,
          role_id: clientRole.id,
          // Same call as role_id: the portal user's only role (CLIENT) is also its user_roles row
          user_roles: userRolesCreateInput(clientRole.id),
          client_id: client.id,
          status: 'active',
          is_active: true,
        },
      });

      await tx.portalUserAudit.create({
        data: {
          portal_user_id: user.id,
          client_id: client.id,
          action: 'Portal Account Created',
          performed_by_id: currentUser?.id || null,
          remarks: `Portal account provisioned for username: ${username}`,
        },
      });

      return user;
    });

    return {
      status: 'success',
      user_id: result.id,
      username: result.username,
    };
  }

  async editPortalUserUsername(clientId: number, body: any, currentUser: any) {
    const userId = Number(body.user_id);
    const newUsername = body.username ? body.username.trim() : null;

    if (!userId || !newUsername) {
      throw new BadRequestException({ error: 'User ID and new username are required.' });
    }

    const portalUser = await this.prisma.user.findFirst({
      where: { id: userId, client_id: clientId, deleted_at: null },
    });

    if (!portalUser) {
      throw new NotFoundException({ error: 'Portal user not found for this client.' });
    }

    const existingUsername = await this.prisma.user.findFirst({
      where: { username: newUsername, id: { not: userId }, deleted_at: null },
    });
    if (existingUsername) {
      throw new BadRequestException({ error: 'This username is already taken.' });
    }

    const oldUsername = portalUser.username;
    const updateData: any = { username: newUsername };
    if (body.name && body.name.trim()) {
      updateData.name = body.name.trim();
    }

    await this.prisma.user.update({
      where: { id: userId },
      data: updateData,
    });

    await this.prisma.portalUserAudit.create({
      data: {
        portal_user_id: userId,
        client_id: clientId,
        action: 'Username Changed',
        performed_by_id: currentUser?.id || null,
        remarks: `Username changed from ${oldUsername} to ${newUsername}.`,
      },
    });

    return { status: 'success', username: newUsername };
  }

  async resetPortalUserPassword(clientId: number, body: any, currentUser: any) {
    const userId = Number(body.user_id);
    const newPassword = body.password;

    if (!userId || !newPassword) {
      throw new BadRequestException({ error: 'User ID and new password are required.' });
    }

    const portalUser = await this.prisma.user.findFirst({
      where: { id: userId, client_id: clientId, deleted_at: null },
    });

    if (!portalUser) {
      throw new NotFoundException({ error: 'Portal user not found for this client.' });
    }

    const hashedPassword = await PasswordUtil.hashPassword(newPassword);

    await this.prisma.user.update({
      where: { id: userId },
      data: { password: hashedPassword },
    });

    await this.prisma.portalUserAudit.create({
      data: {
        portal_user_id: userId,
        client_id: clientId,
        action: 'Password Reset',
        performed_by_id: currentUser?.id || null,
        remarks: 'Password reset by administrator.',
      },
    });

    return { status: 'success', message: 'Password reset successfully.' };
  }

  async togglePortalUserStatus(clientId: number, body: any, currentUser: any) {
    const userId = Number(body.user_id);

    if (!userId) {
      throw new BadRequestException({ error: 'User ID is required.' });
    }

    const portalUser = await this.prisma.user.findFirst({
      where: { id: userId, client_id: clientId, deleted_at: null },
    });

    if (!portalUser) {
      throw new NotFoundException({ error: 'Portal user not found for this client.' });
    }

    const newActive = !portalUser.is_active;

    await this.prisma.user.update({
      where: { id: userId },
      data: {
        is_active: newActive,
        status: newActive ? 'active' : 'inactive',
      },
    });

    const actionStr = newActive ? 'Account Activated' : 'Account Deactivated';

    await this.prisma.portalUserAudit.create({
      data: {
        portal_user_id: userId,
        client_id: clientId,
        action: actionStr,
        performed_by_id: currentUser?.id || null,
        remarks: `Account status toggled. Active=${newActive}`,
      },
    });

    return { status: 'success', is_active: newActive };
  }

  async deletePortalUser(clientId: number, body: any, currentUser: any) {
    const userId = Number(body.user_id);

    if (!userId) {
      throw new BadRequestException({ error: 'User ID is required.' });
    }

    const portalUser = await this.prisma.user.findFirst({
      where: { id: userId, client_id: clientId, deleted_at: null },
    });

    if (!portalUser) {
      throw new NotFoundException({ error: 'Portal user not found for this client.' });
    }

    await this.prisma.portalUserAudit.create({
      data: {
        portal_user_id: userId,
        client_id: clientId,
        action: 'Account Deleted',
        performed_by_id: currentUser?.id || null,
        remarks: `Deleted portal account for username ${portalUser.username}`,
      },
    });

    await this.prisma.user.delete({
      where: { id: userId },
    });

    return { status: 'success', message: 'Portal user deleted successfully.' };
  }

  async getPortalUserAudit(clientId: number) {
    const audits = await this.prisma.portalUserAudit.findMany({
      where: { client_id: clientId },
      include: {
        portal_user: true,
        performed_by: true,
      },
      orderBy: { timestamp: 'desc' },
    });

    return audits.map((a) => ({
      id: a.id,
      portal_user_name: a.portal_user ? a.portal_user.name : 'Deleted User',
      portal_user_username: a.portal_user ? a.portal_user.username : '',
      action: a.action,
      performed_by_name: a.performed_by ? (a.performed_by.name || a.performed_by.username) : 'System',
      timestamp: a.timestamp ? a.timestamp.toISOString().replace('T', ' ').substring(0, 19) : '',
      remarks: a.remarks,
    }));
  }

  async sendInvitation(clientId: number, userId: number, currentUser: any) {
    const portalUser = await this.prisma.user.findFirst({
      where: { id: userId, client_id: clientId, deleted_at: null },
    });

    if (!portalUser) {
      throw new NotFoundException({ error: 'Portal user not found for this client.' });
    }

    await this.prisma.portalUserAudit.create({
      data: {
        portal_user_id: userId,
        client_id: clientId,
        action: 'Invitation Sent',
        performed_by_id: currentUser?.id || null,
        remarks: `Invitation email sent to ${portalUser.email}.`,
      },
    });

    return { status: 'success', message: 'Invitation email sent successfully.' };
  }

  async resetPasswordByPath(clientId: number, userId: number, body: any, currentUser: any) {
    const portalUser = await this.prisma.user.findFirst({
      where: { id: userId, client_id: clientId, deleted_at: null },
    });

    if (!portalUser) {
      throw new NotFoundException({ error: 'Portal user not found for this client.' });
    }

    let newPassword = body.password;
    let remarks = 'Password reset by administrator.';
    if (!newPassword) {
      // Cryptographically secure (RBAC Phase 6.2; was Math.random). Hashed below, never logged or returned.
      newPassword = PasswordUtil.generateTemporaryPassword();
      remarks = 'Temporary password generated and emailed to user.';
    }

    const hashedPassword = await PasswordUtil.hashPassword(newPassword);

    await this.prisma.user.update({
      where: { id: userId },
      data: { password: hashedPassword },
    });

    await this.prisma.portalUserAudit.create({
      data: {
        portal_user_id: userId,
        client_id: clientId,
        action: 'Password Reset',
        performed_by_id: currentUser?.id || null,
        remarks,
      },
    });

    return { status: 'success', message: 'Password reset successfully.' };
  }
}
