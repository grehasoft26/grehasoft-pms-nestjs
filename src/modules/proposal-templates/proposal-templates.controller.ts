import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Response } from 'express';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../core/guards/permissions.guard';
import { Permissions } from '../../core/decorators/permissions.decorator';
import { CurrentUser } from '../../core/decorators/current-user.decorator';
import {
  PROPOSAL_TEMPLATE_MANAGE_PERMISSION,
  PROPOSAL_TEMPLATE_OPTION_PERMISSIONS,
} from '../../core/utils/permission-catalog';
import { ProposalTemplatesService } from './proposal-templates.service';

/**
 * Proposal templates.
 * - Management routes: MANAGE_PROPOSAL_TEMPLATES only (SUPER_ADMIN bypasses as everywhere).
 * - `options` and `for-service`: proposal writers (MANAGE_PROPOSALS / legacy VIEW_LEADS) or template managers;
 *   metadata only, never template content. Declared before ':id' so they are not parsed as ids.
 * - No @ClientAccess: CLIENT users get 403 on every route.
 */
@Controller('api/v1/proposal-templates')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class ProposalTemplatesController {
  constructor(private readonly templates: ProposalTemplatesService) {}

  @Get('options')
  @Permissions(...PROPOSAL_TEMPLATE_OPTION_PERMISSIONS)
  options() {
    return this.templates.findOptions();
  }

  @Get('for-service')
  @Permissions(...PROPOSAL_TEMPLATE_OPTION_PERMISSIONS)
  forService(@Query('service') service: unknown) {
    return this.templates.findForService(service);
  }

  /** Built-in starter blueprints (content to create a template from); declared before ':id'. */
  @Get('starters')
  @Permissions(PROPOSAL_TEMPLATE_MANAGE_PERMISSION)
  starters() {
    return this.templates.listStarters();
  }

  @Get()
  @Permissions(PROPOSAL_TEMPLATE_MANAGE_PERMISSION)
  findAll(@Query() query: { status?: string; search?: string }) {
    return this.templates.findAll(query);
  }

  @Post()
  @Permissions(PROPOSAL_TEMPLATE_MANAGE_PERMISSION)
  create(@Body() body: unknown, @CurrentUser() user: any) {
    return this.templates.create(body, user);
  }

  @Get(':id')
  @Permissions(PROPOSAL_TEMPLATE_MANAGE_PERMISSION)
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.templates.findOne(id);
  }

  @Patch(':id')
  @Permissions(PROPOSAL_TEMPLATE_MANAGE_PERMISSION)
  update(@Param('id', ParseIntPipe) id: number, @Body() body: unknown) {
    return this.templates.update(id, body);
  }

  @Delete(':id')
  @Permissions(PROPOSAL_TEMPLATE_MANAGE_PERMISSION)
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Param('id', ParseIntPipe) id: number) {
    await this.templates.remove(id);
  }

  @Put(':id/draft')
  @Permissions(PROPOSAL_TEMPLATE_MANAGE_PERMISSION)
  saveDraft(@Param('id', ParseIntPipe) id: number, @Body() body: unknown, @CurrentUser() user: any) {
    return this.templates.saveDraft(id, body, user);
  }

  @Delete(':id/draft')
  @Permissions(PROPOSAL_TEMPLATE_MANAGE_PERMISSION)
  discardDraft(@Param('id', ParseIntPipe) id: number, @Query('revision') revision: unknown, @CurrentUser() user: any) {
    return this.templates.discardDraft(id, revision, user);
  }

  @Post(':id/publish')
  @Permissions(PROPOSAL_TEMPLATE_MANAGE_PERMISSION)
  publish(@Param('id', ParseIntPipe) id: number, @Body() body: unknown, @CurrentUser() user: any) {
    return this.templates.publish(id, body, user);
  }

  @Post(':id/activate')
  @Permissions(PROPOSAL_TEMPLATE_MANAGE_PERMISSION)
  @HttpCode(HttpStatus.OK)
  activate(@Param('id', ParseIntPipe) id: number) {
    return this.templates.activate(id);
  }

  @Post(':id/deactivate')
  @Permissions(PROPOSAL_TEMPLATE_MANAGE_PERMISSION)
  @HttpCode(HttpStatus.OK)
  deactivate(@Param('id', ParseIntPipe) id: number) {
    return this.templates.deactivate(id);
  }

  @Post(':id/archive')
  @Permissions(PROPOSAL_TEMPLATE_MANAGE_PERMISSION)
  @HttpCode(HttpStatus.OK)
  archive(@Param('id', ParseIntPipe) id: number) {
    return this.templates.archive(id);
  }

  @Post(':id/restore')
  @Permissions(PROPOSAL_TEMPLATE_MANAGE_PERMISSION)
  @HttpCode(HttpStatus.OK)
  restore(@Param('id', ParseIntPipe) id: number) {
    return this.templates.restore(id);
  }

  /** Preview PDF with sample data; read-only (no proposal, version or draft is written). */
  @Post(':id/preview_pdf')
  @Permissions(PROPOSAL_TEMPLATE_MANAGE_PERMISSION)
  @HttpCode(HttpStatus.OK)
  async previewPdf(@Param('id', ParseIntPipe) id: number, @Body() body: unknown, @Res() res: Response) {
    const { buffer, filename } = await this.templates.previewPdf(id, body);
    res.status(HttpStatus.OK); // nothing is created
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Preview-Data', 'sample');
    res.send(buffer);
  }

  @Post(':id/duplicate')
  @Permissions(PROPOSAL_TEMPLATE_MANAGE_PERMISSION)
  duplicate(@Param('id', ParseIntPipe) id: number, @Body() body: unknown, @CurrentUser() user: any) {
    return this.templates.duplicate(id, body, user);
  }

  @Get(':id/versions')
  @Permissions(PROPOSAL_TEMPLATE_MANAGE_PERMISSION)
  versions(@Param('id', ParseIntPipe) id: number) {
    return this.templates.listVersions(id);
  }

  @Get(':id/versions/:versionId')
  @Permissions(PROPOSAL_TEMPLATE_MANAGE_PERMISSION)
  version(@Param('id', ParseIntPipe) id: number, @Param('versionId', ParseIntPipe) versionId: number) {
    return this.templates.findVersion(id, versionId);
  }

  @Post(':id/versions/:versionId/restore')
  @Permissions(PROPOSAL_TEMPLATE_MANAGE_PERMISSION)
  @HttpCode(HttpStatus.OK)
  restoreVersion(
    @Param('id', ParseIntPipe) id: number,
    @Param('versionId', ParseIntPipe) versionId: number,
    @Body() body: unknown,
    @CurrentUser() user: any,
  ) {
    return this.templates.restoreVersionToDraft(id, versionId, body, user);
  }
}
