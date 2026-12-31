import { Controller, Get, Post, Put, Patch, Delete, Param, Query, Body, UseGuards, ParseIntPipe, HttpCode, HttpStatus } from '@nestjs/common';
import { ClientsService } from './clients.service';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../core/guards/permissions.guard';
import { Permissions } from '../../core/decorators/permissions.decorator';
import { ClientAccess } from '../../core/decorators/client-access.decorator';
import { CurrentUser } from '../../core/decorators/current-user.decorator';

/**
 * Client access (RBAC Phase 6.1; each route declares its own permission, nothing at class level):
 * - VIEW_CLIENTS: read client records (list, details, dashboard stats, a client's projects for the
 *   invoice form). Read-only pickers (invoices, expenses, SEO, SEO reports) use these routes.
 * - MANAGE_CLIENTS: create, edit and delete clients, and the form's duplicate check.
 * - MANAGE_CLIENT_PORTAL: client portal accounts (create, rename, password reset, activate/deactivate,
 *   delete, invitation, audit trail). MANAGE_CLIENTS does not include it.
 * - @ClientAccess: CLIENT users reach the list, details and phone update, scoped to their own client
 *   by ClientsService (unchanged).
 */
const CLIENT_READ = 'VIEW_CLIENTS';
const CLIENT_WRITE = 'MANAGE_CLIENTS';
const CLIENT_PORTAL_WRITE = 'MANAGE_CLIENT_PORTAL';

@Controller('api/v1/clients')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class ClientsController {
  constructor(private readonly clientsService: ClientsService) {}

  @Get()
  @Permissions(CLIENT_READ)
  @ClientAccess()
  async findAll(@CurrentUser() user: any, @Query() query: any) {
    return this.clientsService.findAll(user, query);
  }

  @Get('dashboard-stats')
  @Permissions(CLIENT_READ)
  async getDashboardStats(@CurrentUser() user: any) {
    return this.clientsService.getDashboardStats(user);
  }

  // Add/Edit Client form: { company_name, email, gst_no } booleans. Same permission as saving a
  // client; not open to client portal users (no @ClientAccess).
  @Get('check-duplicates')
  @Permissions(CLIENT_WRITE)
  async checkDuplicates(@Query() query: any) {
    return this.clientsService.checkDuplicates(query);
  }

  @Post(':id/create-portal-account')
  @Permissions(CLIENT_PORTAL_WRITE)
  async createPortalAccount(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: any,
    @CurrentUser() user: any,
  ) {
    return this.clientsService.createPortalAccount(id, body, user);
  }

  @Get(':id')
  @Permissions(CLIENT_READ)
  @ClientAccess()
  async findOne(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: any) {
    return this.clientsService.findOne(id, user);
  }

  @Post()
  @Permissions(CLIENT_WRITE)
  async create(@Body() body: any, @CurrentUser() user: any) {
    return this.clientsService.create(body, user);
  }

  @Put([':id', ':id/'])
  @Permissions(CLIENT_WRITE)
  async updatePut(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: any,
    @Body() body: any,
  ) {
    return this.clientsService.update(id, user, body);
  }

  // Staff need MANAGE_CLIENTS; CLIENT users may update only their own record's phone (ClientsService)
  @Patch([':id', ':id/'])
  @Permissions(CLIENT_WRITE)
  @ClientAccess()
  async update(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: any,
    @Body() body: any,
  ) {
    return this.clientsService.update(id, user, body);
  }

  @Delete(':id')
  @Permissions(CLIENT_WRITE)
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: any,
    @Query() query: any,
  ) {
    return this.clientsService.remove(id, user, query);
  }

  @Get(':id/projects')
  @Permissions(CLIENT_READ)
  async getClientProjects(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: any) {
    return this.clientsService.getClientProjects(id, user);
  }

  @Post(':id/edit-portal-user-username')
  @Permissions(CLIENT_PORTAL_WRITE)
  async editPortalUserUsername(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: any,
    @CurrentUser() user: any,
  ) {
    return this.clientsService.editPortalUserUsername(id, body, user);
  }

  @Post(':id/reset-portal-user-password')
  @Permissions(CLIENT_PORTAL_WRITE)
  async resetPortalUserPassword(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: any,
    @CurrentUser() user: any,
  ) {
    return this.clientsService.resetPortalUserPassword(id, body, user);
  }

  @Post(':id/toggle-portal-user-status')
  @Permissions(CLIENT_PORTAL_WRITE)
  async togglePortalUserStatus(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: any,
    @CurrentUser() user: any,
  ) {
    return this.clientsService.togglePortalUserStatus(id, body, user);
  }

  @Post(':id/delete-portal-user')
  @Permissions(CLIENT_PORTAL_WRITE)
  async deletePortalUser(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: any,
    @CurrentUser() user: any,
  ) {
    return this.clientsService.deletePortalUser(id, body, user);
  }

  @Get(':id/portal-user-audit')
  @Permissions(CLIENT_PORTAL_WRITE)
  async getPortalUserAudit(@Param('id', ParseIntPipe) id: number) {
    return this.clientsService.getPortalUserAudit(id);
  }

  @Post(':id/portal-users/:userId/send-invitation')
  @Permissions(CLIENT_PORTAL_WRITE)
  async sendInvitation(
    @Param('id', ParseIntPipe) id: number,
    @Param('userId', ParseIntPipe) userId: number,
    @CurrentUser() user: any,
  ) {
    return this.clientsService.sendInvitation(id, userId, user);
  }

  @Post(':id/portal-users/:userId/reset-password')
  @Permissions(CLIENT_PORTAL_WRITE)
  async resetPasswordByPath(
    @Param('id', ParseIntPipe) id: number,
    @Param('userId', ParseIntPipe) userId: number,
    @Body() body: any,
    @CurrentUser() user: any,
  ) {
    return this.clientsService.resetPasswordByPath(id, userId, body, user);
  }
}
