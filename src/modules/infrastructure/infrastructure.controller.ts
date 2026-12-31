import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  Param,
  Body,
  Query,
  UseGuards,
  Request,
  ParseIntPipe,
  HttpCode,
  HttpStatus,
  Res,
  Header,
  ForbiddenException,
} from '@nestjs/common';
import { Response } from 'express';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../core/guards/permissions.guard';
import { Permissions } from '../../core/decorators/permissions.decorator';
import {
  CREDENTIAL_METADATA_PERMISSIONS,
  canReadCredentialMetadata,
} from '../../core/utils/credential-access.util';
import { INFRASTRUCTURE_READ_PERMISSIONS } from '../../core/utils/permission-catalog';
import { InfrastructureService } from './infrastructure.service';
import { AssetRenewalsService } from './asset-renewals.service';
import { WebsiteCredentialsService } from './website-credentials.service';
import { auditContextFrom } from '../credential-audit/credential-audit.service';

/** 201 for a new history entry, 200 when an idempotent retry returns the recorded one. */
const renewalResponse = (res: Response, result: { replayed: boolean }) => {
  res.status(result.replayed ? HttpStatus.OK : HttpStatus.CREATED);
  return result;
};

// -------------------------------------------------------------
// 0. SUMMARY (/api/v1/infrastructure/summary/) — overview card totals
// -------------------------------------------------------------
// RBAC Phase 6.7: VIEW_INFRASTRUCTURE or MANAGE_INFRASTRUCTURE (previously every signed-in user), with the
// same record scoping in the service. No @ClientAccess: CLIENT users get 403.
@Controller('api/v1/infrastructure/summary')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class InfrastructureSummaryController {
  constructor(private readonly infraService: InfrastructureService) {}

  @Get()
  @Permissions(...INFRASTRUCTURE_READ_PERMISSIONS)
  async getSummary(@Request() req: any) {
    return this.infraService.getSummary(req.user);
  }
}

// -------------------------------------------------------------
// 1. SERVERS CONTROLLER (/api/v1/infrastructure/servers/)
// -------------------------------------------------------------
@Controller('api/v1/infrastructure/servers')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class ServersController {
  constructor(
    private readonly infraService: InfrastructureService,
    private readonly renewals: AssetRenewalsService,
  ) {}

  // Renewals: confirmed renewal (extends the current expiry), failed attempt, history
  @Post(':id/renew')
  @Permissions('MANAGE_INFRASTRUCTURE')
  async renew(@Request() req: any, @Param('id', ParseIntPipe) id: number, @Body() body: any, @Res({ passthrough: true }) res: Response) {
    return renewalResponse(res, await this.renewals.renew(req.user, 'server', id, body));
  }

  @Post(':id/renewal-failed')
  @Permissions('MANAGE_INFRASTRUCTURE')
  async renewalFailed(@Request() req: any, @Param('id', ParseIntPipe) id: number, @Body() body: any, @Res({ passthrough: true }) res: Response) {
    return renewalResponse(res, await this.renewals.recordFailure(req.user, 'server', id, body));
  }

  @Get(':id/renewals')
  @Permissions('MANAGE_INFRASTRUCTURE')
  async renewalHistory(@Param('id', ParseIntPipe) id: number) {
    return this.renewals.getHistory('server', id);
  }

  @Get(':id/renewal-preview')
  @Permissions('MANAGE_INFRASTRUCTURE')
  async renewalPreview(@Param('id', ParseIntPipe) id: number, @Query() query: any) {
    return this.renewals.preview('server', id, query);
  }

  // Server records (username, IPs, hosts) need MANAGE_INFRASTRUCTURE, MANAGE_CREDENTIALS or
  // REVEAL_CREDENTIALS; fields=expiry (id, name, expiry_date only) stays open to every signed-in
  // user for the notification center. Both keep the project scope of the service.
  @Get()
  async findAll(@Request() req: any, @Query() query: any) {
    if (query?.fields !== 'expiry' && !canReadCredentialMetadata(req.user)) {
      throw new ForbiddenException(
        'You do not have permission to perform this action.',
      );
    }
    return this.infraService.getServers(req.user, query);
  }

  // Add/Edit Server form warnings: { name, ip } booleans only, never a rejection. Same permission
  // as saving a server.
  @Get('check-duplicates')
  @Permissions('MANAGE_INFRASTRUCTURE')
  async checkDuplicates(@Query() query: any) {
    return this.infraService.checkServerDuplicates(query);
  }

  @Get(':id')
  @Permissions(...CREDENTIAL_METADATA_PERMISSIONS)
  async findOne(@Request() req: any, @Param('id', ParseIntPipe) id: number) {
    return this.infraService.getServerById(req.user, id);
  }

  // Responses never contain the server password. No @Permissions on purpose: REVEAL_CREDENTIALS
  // is checked in the service so that refused attempts are audited too
  @Post(':id/reveal')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @Header('Pragma', 'no-cache')
  async reveal(@Request() req: any, @Param('id', ParseIntPipe) id: number) {
    return this.infraService.revealServerPassword(req.user, id, auditContextFrom(req));
  }

  @Post()
  @Permissions('MANAGE_INFRASTRUCTURE')
  async create(@Request() req: any, @Body() body: any) {
    return this.infraService.createServer(req.user, body, auditContextFrom(req));
  }

  @Put(':id')
  @Permissions('MANAGE_INFRASTRUCTURE')
  async updatePut(@Request() req: any, @Param('id', ParseIntPipe) id: number, @Body() body: any) {
    return this.infraService.updateServer(req.user, id, body, auditContextFrom(req));
  }

  @Patch(':id')
  @Permissions('MANAGE_INFRASTRUCTURE')
  async updatePatch(@Request() req: any, @Param('id', ParseIntPipe) id: number, @Body() body: any) {
    return this.infraService.updateServer(req.user, id, body, auditContextFrom(req));
  }

  @Delete(':id')
  @Permissions('MANAGE_INFRASTRUCTURE')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Request() req: any, @Param('id', ParseIntPipe) id: number) {
    await this.infraService.deleteServer(req.user, id, auditContextFrom(req));
  }
}

// -------------------------------------------------------------
// 2. DOMAINS CONTROLLER (/api/v1/infrastructure/domains/)
// -------------------------------------------------------------
@Controller('api/v1/infrastructure/domains')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class DomainsController {
  constructor(
    private readonly infraService: InfrastructureService,
    private readonly renewals: AssetRenewalsService,
  ) {}

  // Renewals: confirmed renewal (extends the current expiry), failed attempt, history
  @Post(':id/renew')
  @Permissions('MANAGE_INFRASTRUCTURE')
  async renew(@Request() req: any, @Param('id', ParseIntPipe) id: number, @Body() body: any, @Res({ passthrough: true }) res: Response) {
    return renewalResponse(res, await this.renewals.renew(req.user, 'domain', id, body));
  }

  @Post(':id/renewal-failed')
  @Permissions('MANAGE_INFRASTRUCTURE')
  async renewalFailed(@Request() req: any, @Param('id', ParseIntPipe) id: number, @Body() body: any, @Res({ passthrough: true }) res: Response) {
    return renewalResponse(res, await this.renewals.recordFailure(req.user, 'domain', id, body));
  }

  @Get(':id/renewals')
  @Permissions('MANAGE_INFRASTRUCTURE')
  async renewalHistory(@Param('id', ParseIntPipe) id: number) {
    return this.renewals.getHistory('domain', id);
  }

  @Get(':id/renewal-preview')
  @Permissions('MANAGE_INFRASTRUCTURE')
  async renewalPreview(@Param('id', ParseIntPipe) id: number, @Query() query: any) {
    return this.renewals.preview('domain', id, query);
  }

  // Domain list (page, search, all=true for notifications): RBAC Phase 6.7 VIEW_INFRASTRUCTURE or
  // MANAGE_INFRASTRUCTURE (previously every signed-in user); the project scope of the service is unchanged
  @Get()
  @Permissions(...INFRASTRUCTURE_READ_PERMISSIONS)
  async findAll(@Request() req: any, @Query() query: any) {
    return this.infraService.getDomains(req.user, query);
  }

  // Name availability for the New/Edit Domain form: { exists }. Same permission as saving a
  // domain (names are unique across all domains, so this is checked across all of them).
  @Get('check-name')
  @Permissions('MANAGE_INFRASTRUCTURE')
  async checkName(@Query('name') name: string, @Query('exclude') exclude?: string) {
    return this.infraService.checkDomainName(name, exclude);
  }

  // Domain details: same rule as the list (RBAC Phase 6.7), then the project check of the service
  @Get(':id')
  @Permissions(...INFRASTRUCTURE_READ_PERMISSIONS)
  async findOne(@Request() req: any, @Param('id', ParseIntPipe) id: number) {
    return this.infraService.getDomainById(req.user, id);
  }

  @Post()
  @Permissions('MANAGE_INFRASTRUCTURE')
  async create(@Request() req: any, @Body() body: any) {
    return this.infraService.createDomain(req.user, body);
  }

  @Put(':id')
  @Permissions('MANAGE_INFRASTRUCTURE')
  async updatePut(@Request() req: any, @Param('id', ParseIntPipe) id: number, @Body() body: any) {
    return this.infraService.updateDomain(req.user, id, body);
  }

  @Patch(':id')
  @Permissions('MANAGE_INFRASTRUCTURE')
  async updatePatch(@Request() req: any, @Param('id', ParseIntPipe) id: number, @Body() body: any) {
    return this.infraService.updateDomain(req.user, id, body);
  }

  @Delete(':id')
  @Permissions('MANAGE_INFRASTRUCTURE')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Request() req: any, @Param('id', ParseIntPipe) id: number) {
    await this.infraService.deleteDomain(req.user, id);
  }
}

// -------------------------------------------------------------
// 3. CREDENTIALS CONTROLLER (/api/v1/infrastructure/credentials/)
// Client (website) credentials, also shown per domain. Responses never contain passwords;
// POST /:id/reveal returns one field (REVEAL_CREDENTIALS, checked and audited in the service).
// -------------------------------------------------------------
@Controller('api/v1/infrastructure/credentials')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class CredentialsController {
  constructor(private readonly websiteCredentials: WebsiteCredentialsService) {}

  // Metadata (usernames, admin/cPanel URLs, FTP hosts, emails; never passwords) needs one of
  // MANAGE_INFRASTRUCTURE, MANAGE_CREDENTIALS, REVEAL_CREDENTIALS, then the project scope applies
  @Get()
  @Permissions(...CREDENTIAL_METADATA_PERMISSIONS)
  async findAll(@Request() req: any, @Query() query: any) {
    return this.websiteCredentials.getCredentials(req.user, query);
  }

  @Get(':id')
  @Permissions(...CREDENTIAL_METADATA_PERMISSIONS)
  async findOne(@Request() req: any, @Param('id', ParseIntPipe) id: number) {
    return this.websiteCredentials.getCredentialById(req.user, id);
  }

  // No @Permissions on purpose: REVEAL_CREDENTIALS is checked in the service so that refused
  // attempts are audited too (the guard would reject them before anything is recorded)
  @Post(':id/reveal')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @Header('Pragma', 'no-cache')
  async reveal(@Request() req: any, @Param('id', ParseIntPipe) id: number, @Body('field') field: unknown) {
    return this.websiteCredentials.revealPassword(req.user, id, field, auditContextFrom(req));
  }

  @Post()
  @Permissions('MANAGE_INFRASTRUCTURE')
  async create(@Request() req: any, @Body() body: any) {
    return this.websiteCredentials.createCredential(req.user, body, auditContextFrom(req));
  }

  @Put(':id')
  @Permissions('MANAGE_INFRASTRUCTURE')
  async updatePut(@Request() req: any, @Param('id', ParseIntPipe) id: number, @Body() body: any) {
    return this.websiteCredentials.updateCredential(req.user, id, body, auditContextFrom(req));
  }

  @Patch(':id')
  @Permissions('MANAGE_INFRASTRUCTURE')
  async updatePatch(@Request() req: any, @Param('id', ParseIntPipe) id: number, @Body() body: any) {
    return this.websiteCredentials.updateCredential(req.user, id, body, auditContextFrom(req));
  }

  @Delete(':id')
  @Permissions('MANAGE_INFRASTRUCTURE')
  @HttpCode(HttpStatus.NO_CONTENT)
  async remove(@Request() req: any, @Param('id', ParseIntPipe) id: number) {
    await this.websiteCredentials.deleteCredential(req.user, id, auditContextFrom(req));
  }
}
