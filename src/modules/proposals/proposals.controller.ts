import { Controller, Get, Post, Put, Patch, Delete, Param, Query, Body, UseGuards, ParseIntPipe, HttpCode, HttpStatus, Res } from '@nestjs/common';
import { Response } from 'express';
import { ProposalsService } from './proposals.service';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../core/guards/permissions.guard';
import { Permissions } from '../../core/decorators/permissions.decorator';
import { ClientAccess } from '../../core/decorators/client-access.decorator';
import { CurrentUser } from '../../core/decorators/current-user.decorator';
import { PROPOSAL_READ_PERMISSIONS, PROPOSAL_WRITE_PERMISSIONS } from '../../core/utils/permission-catalog';
import { assertCanConvertToClientProject } from '../../core/utils/conversion-access.util';

/**
 * Every route needs a login and a proposal permission (see PROPOSAL_READ/WRITE_PERMISSIONS); SUPER_ADMIN
 * bypasses as everywhere. CLIENT users reach only the routes marked @ClientAccess, and the service limits
 * them to their own client's non-draft proposals.
 */
@Controller('api/v1/proposals')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class ProposalsController {
  constructor(private readonly proposalsService: ProposalsService) {}

  @Get()
  @Permissions(...PROPOSAL_READ_PERMISSIONS)
  @ClientAccess()
  async findAll(@CurrentUser() user: any, @Query() query: any) {
    return this.proposalsService.findAll(user, query);
  }

  // Live Builder preview of unsaved changes: part of editing
  @Post('preview_pdf')
  @Permissions(...PROPOSAL_WRITE_PERMISSIONS)
  async previewPdf(
    @CurrentUser() user: any,
    @Body() body: any,
    @Res() res: Response,
  ) {
    const pdfBuffer = await this.proposalsService.previewPdfStream(user, body);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="proposal_preview.pdf"');
    res.send(pdfBuffer);
  }

  @Get(':id')
  @Permissions(...PROPOSAL_READ_PERMISSIONS)
  @ClientAccess()
  async findOne(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: any) {
    return this.proposalsService.findOne(id, user);
  }

  @Post()
  @Permissions(...PROPOSAL_WRITE_PERMISSIONS)
  async create(@CurrentUser() user: any, @Body() body: any) {
    return this.proposalsService.create(user, body);
  }

  @Put(':id')
  @Permissions(...PROPOSAL_WRITE_PERMISSIONS)
  async updatePut(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: any,
    @Body() body: any,
  ) {
    return this.proposalsService.update(id, user, body);
  }

  @Patch(':id')
  @Permissions(...PROPOSAL_WRITE_PERMISSIONS)
  async update(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: any,
    @Body() body: any,
  ) {
    return this.proposalsService.update(id, user, body);
  }

  @Delete(':id')
  @Permissions(...PROPOSAL_WRITE_PERMISSIONS)
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: any) {
    return this.proposalsService.remove(id, user);
  }

  // MANAGE_PROPOSALS (guard) AND MANAGE_CLIENTS AND MANAGE_PROJECTS (RBAC Phase 6.7: conversion creates the
  // client and the project), checked before the service's proposal scope and validations
  @Post(':id/convert')
  @Permissions(...PROPOSAL_WRITE_PERMISSIONS)
  async convertToProject(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: any) {
    assertCanConvertToClientProject(user);
    return this.proposalsService.convertToProject(id, user);
  }

  @Post(':id/send')
  @Permissions(...PROPOSAL_WRITE_PERMISSIONS)
  async sendEmail(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: any) {
    return this.proposalsService.sendEmail(id, user);
  }

  @Get(':id/download_pdf')
  @Permissions(...PROPOSAL_READ_PERMISSIONS)
  @ClientAccess()
  async downloadPdfGet(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: any,
    @Res() res: Response,
  ) {
    const pdfBuffer = await this.proposalsService.generatePdfStream(id, user);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="proposal_${id}.pdf"`);
    res.send(pdfBuffer);
  }

  // Download with a posted layout config (prices always come from the saved proposal); staff only
  @Post(':id/download_pdf')
  @Permissions(...PROPOSAL_READ_PERMISSIONS)
  async downloadPdfPost(
    @Param('id', ParseIntPipe) id: number,
    @CurrentUser() user: any,
    @Body() body: any,
    @Res() res: Response,
  ) {
    const pdfBuffer = await this.proposalsService.generatePdfStream(id, user, body);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="proposal_${id}.pdf"`);
    res.send(pdfBuffer);
  }
}
