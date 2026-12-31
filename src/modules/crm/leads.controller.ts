import { Controller, Get, Post, Patch, Delete, Param, Query, Body, UseGuards, ParseIntPipe, HttpCode, HttpStatus } from '@nestjs/common';
import { LeadsService } from './leads.service';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../core/guards/permissions.guard';
import { Permissions } from '../../core/decorators/permissions.decorator';
import { CurrentUser } from '../../core/decorators/current-user.decorator';
import { PROPOSAL_WRITE_PERMISSIONS } from '../../core/utils/permission-catalog';
import { assertCanConvertToClientProject } from '../../core/utils/conversion-access.util';

@Controller('api/v1/leads')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class LeadsController {
  constructor(private readonly leadsService: LeadsService) {}

  @Get()
  @Permissions('VIEW_LEADS')
  async findAll(@CurrentUser() user: any, @Query() query: any) {
    return this.leadsService.findAll(user, query);
  }

  // Lead picker for creating/editing proposals: VIEW_LEADS or MANAGE_PROPOSALS (= proposal write access).
  // Picker fields only, same lead scope as the list; full lead records stay behind VIEW_LEADS above/below.
  // Declared before ':id' so the path is not parsed as an id. No @ClientAccess: CLIENT users get 403.
  @Get('proposal-options')
  @Permissions(...PROPOSAL_WRITE_PERMISSIONS)
  async proposalOptions(@CurrentUser() user: any) {
    return this.leadsService.findProposalOptions(user);
  }

  @Get(':id')
  @Permissions('VIEW_LEADS')
  async findOne(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: any) {
    return this.leadsService.findOne(id, user);
  }

  @Post()
  @Permissions('MANAGE_LEADS')
  async create(@CurrentUser() user: any, @Body() body: any) {
    return this.leadsService.create(user, body);
  }

  @Patch(':id')
  @Permissions('MANAGE_LEADS')
  async update(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: any,
    @Body() body: any,
  ) {
    return this.leadsService.update(id, user, body);
  }

  @Delete(':id')
  @Permissions('MANAGE_LEADS')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: any) {
    return this.leadsService.remove(id, user);
  }

  // MANAGE_LEADS (guard) AND MANAGE_CLIENTS AND MANAGE_PROJECTS (RBAC Phase 6.7: conversion creates the client
  // and the project), checked before the service's lead scope and validations
  @Post(':id/convert_to_project')
  @Permissions('MANAGE_LEADS')
  async convertToProject(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: any,
    @Body() body: any,
  ) {
    assertCanConvertToClientProject(user);
    return this.leadsService.convertToProject(id, user, body);
  }
}
