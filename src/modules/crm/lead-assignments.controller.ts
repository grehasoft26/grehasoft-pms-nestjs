import { Controller, Get, Post, Delete, Param, Query, Body, UseGuards, ParseIntPipe, HttpCode, HttpStatus } from '@nestjs/common';
import { LeadAssignmentsService } from './lead-assignments.service';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../core/guards/permissions.guard';
import { Permissions } from '../../core/decorators/permissions.decorator';
import { CurrentUser } from '../../core/decorators/current-user.decorator';

@Controller('api/v1/lead-assignments')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class LeadAssignmentsController {
  constructor(private readonly leadAssignmentsService: LeadAssignmentsService) {}

  @Get()
  @Permissions('VIEW_LEADS')
  async findAll(@CurrentUser() user: any, @Query() query: any) {
    return this.leadAssignmentsService.findAll(user, query);
  }

  @Get(':id')
  @Permissions('VIEW_LEADS')
  async findOne(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: any) {
    return this.leadAssignmentsService.findOne(id, user);
  }

  @Post()
  @Permissions('MANAGE_LEADS')
  async create(@CurrentUser() user: any, @Body() body: any) {
    return this.leadAssignmentsService.create(user, body);
  }

  @Delete(':id')
  @Permissions('MANAGE_LEADS')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: any) {
    return this.leadAssignmentsService.remove(id, user);
  }
}
