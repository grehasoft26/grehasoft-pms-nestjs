import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../core/guards/permissions.guard';
import { Permissions } from '../../core/decorators/permissions.decorator';
import { CurrentUser } from '../../core/decorators/current-user.decorator';
import { HOLIDAY_MANAGE_PERMISSION } from '../../core/utils/permission-catalog';
import { isClientUser } from '../../core/utils/role-access.util';
import { HolidaysService } from './holidays.service';

export const HOLIDAYS_CLIENT_PORTAL_MESSAGE = 'Holidays are not available in the client portal.';

/**
 * Holidays (Work Tracker > Holidays).
 *
 * Reads: every signed-in STAFF user. They carry no @Permissions, which PermissionsGuard lets through for anyone
 * signed in, so client-portal users are refused explicitly here (assertStaff). Writes: MANAGE_HOLIDAYS, from any of
 * the user's active roles (PermissionsGuard: union of all roles; super admins bypass; CLIENT users are refused as the
 * routes have no @ClientAccess). No role names are checked.
 */
@Controller('api/v1/holidays')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class HolidaysController {
  constructor(private readonly holidaysService: HolidaysService) {}

  @Get()
  list(@Query() query: { year?: string }, @CurrentUser() user: any) {
    this.assertStaff(user);
    return this.holidaysService.listYear(query);
  }

  // Declared before ':id' so "range" is never parsed as an id
  @Get('range')
  range(@Query() query: { from?: string; to?: string }, @CurrentUser() user: any) {
    this.assertStaff(user);
    return this.holidaysService.listRange(query);
  }

  @Get(':id')
  findOne(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: any) {
    this.assertStaff(user);
    return this.holidaysService.findOne(id);
  }

  @Post()
  @Permissions(HOLIDAY_MANAGE_PERMISSION)
  create(@Body() body: unknown, @CurrentUser() user: any) {
    this.assertStaff(user);
    return this.holidaysService.create(body, user);
  }

  @Patch(':id')
  @Permissions(HOLIDAY_MANAGE_PERMISSION)
  update(@Param('id', ParseIntPipe) id: number, @Body() body: unknown, @CurrentUser() user: any) {
    this.assertStaff(user);
    return this.holidaysService.update(id, body, user);
  }

  @Delete(':id')
  @Permissions(HOLIDAY_MANAGE_PERMISSION)
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: any) {
    this.assertStaff(user);
    await this.holidaysService.remove(id, user);
  }

  private assertStaff(user: any) {
    if (!user || isClientUser(user)) throw new ForbiddenException(HOLIDAYS_CLIENT_PORTAL_MESSAGE);
  }
}
