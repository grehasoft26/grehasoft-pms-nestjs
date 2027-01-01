import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../core/guards/permissions.guard';
import { Permissions } from '../../core/decorators/permissions.decorator';
import { CurrentUser } from '../../core/decorators/current-user.decorator';
import { LEAVE_MANAGE_PERMISSION } from '../../core/utils/permission-catalog';
import { isClientUser } from '../../core/utils/role-access.util';
import { LeaveService } from './leave.service';

export const LEAVE_CLIENT_PORTAL_MESSAGE = 'Leave is not available in the client portal.';

/**
 * Leave (Desktop Tracker: apply and follow your own requests; PMS Work Tracker > Leave: review and manage).
 *
 * `me/...` routes: every signed-in STAFF user, always for themselves (the employee is the signed-in user; ids in the
 * body are ignored). They carry no @Permissions, which PermissionsGuard lets through for anyone signed in, so
 * client-portal users are refused explicitly here (assertStaff).
 * Every other route: MANAGE_LEAVE from any active role (PermissionsGuard: union of roles; super admins bypass; CLIENT
 * users refused as the routes have no @ClientAccess). No role names are checked.
 */
@Controller('api/v1/leave')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class LeaveController {
  constructor(private readonly leaveService: LeaveService) {}

  // ------------------------------------------------------------------ employee: own requests

  @Get('me/requests')
  listMine(@Query() query: { limit?: string }, @CurrentUser() user: any) {
    this.assertStaff(user);
    return this.leaveService.listMine(user, query);
  }

  @Post('me/requests/preview')
  @HttpCode(HttpStatus.OK)
  previewMine(@Body() body: unknown, @CurrentUser() user: any) {
    this.assertStaff(user);
    return this.leaveService.previewMine(user, body);
  }

  @Post('me/requests')
  createMine(@Body() body: unknown, @CurrentUser() user: any) {
    this.assertStaff(user);
    return this.leaveService.createMine(user, body);
  }

  @Post('me/requests/:id/cancel')
  @HttpCode(HttpStatus.OK)
  cancelMine(@Param('id', ParseIntPipe) id: number, @Body() body: unknown, @CurrentUser() user: any) {
    this.assertStaff(user);
    return this.leaveService.cancelMine(user, id, body);
  }

  // ------------------------------------------------------------------ MANAGE_LEAVE

  @Get('summary')
  @Permissions(LEAVE_MANAGE_PERMISSION)
  summary(@CurrentUser() user: any) {
    this.assertStaff(user);
    return this.leaveService.summary();
  }

  @Get('employees')
  @Permissions(LEAVE_MANAGE_PERMISSION)
  employees(@CurrentUser() user: any) {
    this.assertStaff(user);
    return this.leaveService.employees();
  }

  @Get('requests')
  @Permissions(LEAVE_MANAGE_PERMISSION)
  list(@Query() query: Record<string, string>, @CurrentUser() user: any) {
    this.assertStaff(user);
    return this.leaveService.list(query);
  }

  @Get('requests/:id')
  @Permissions(LEAVE_MANAGE_PERMISSION)
  findOne(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: any) {
    this.assertStaff(user);
    return this.leaveService.findOne(id);
  }

  @Post('requests')
  @Permissions(LEAVE_MANAGE_PERMISSION)
  createForEmployee(@Body() body: unknown, @CurrentUser() user: any) {
    this.assertStaff(user);
    return this.leaveService.createForEmployee(user, body);
  }

  @Post('requests/:id/approve')
  @Permissions(LEAVE_MANAGE_PERMISSION)
  @HttpCode(HttpStatus.OK)
  approve(@Param('id', ParseIntPipe) id: number, @Body() body: unknown, @CurrentUser() user: any) {
    this.assertStaff(user);
    return this.leaveService.approve(user, id, body);
  }

  @Post('requests/:id/reject')
  @Permissions(LEAVE_MANAGE_PERMISSION)
  @HttpCode(HttpStatus.OK)
  reject(@Param('id', ParseIntPipe) id: number, @Body() body: unknown, @CurrentUser() user: any) {
    this.assertStaff(user);
    return this.leaveService.reject(user, id, body);
  }

  @Post('requests/:id/cancel')
  @Permissions(LEAVE_MANAGE_PERMISSION)
  @HttpCode(HttpStatus.OK)
  cancel(@Param('id', ParseIntPipe) id: number, @Body() body: unknown, @CurrentUser() user: any) {
    this.assertStaff(user);
    return this.leaveService.cancelAsAdmin(user, id, body);
  }

  private assertStaff(user: any) {
    if (!user || isClientUser(user)) throw new ForbiddenException(LEAVE_CLIENT_PORTAL_MESSAGE);
  }
}
