import { Controller, Get, UseGuards, Request } from '@nestjs/common';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../core/guards/permissions.guard';
import { Permissions } from '../../core/decorators/permissions.decorator';
import { ClientAccess } from '../../core/decorators/client-access.decorator';
import { ReportsService } from './reports.service';
import { QUARTERLY_REPORT_PERMISSION } from '../../core/utils/permission-catalog';

@Controller()
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  // Dashboard stat cards: VIEW_DASHBOARD, like the dashboard page and its widgets (RBAC Phase 6.6; previously any
  // signed-in user). @ClientAccess keeps the existing client branch of the service reachable for portal users.
  @Get('api/v1/dashboard/stats')
  @Permissions('VIEW_DASHBOARD')
  @ClientAccess()
  async getDashboardStats(@Request() req: any) {
    return this.reportsService.getDashboardStats(req.user);
  }

  // Company-wide project/task totals and revenue. The Dashboard only requests it from the
  // "Quarterly Report" button, which is shown with MANAGE_SETTINGS; previously any user could call it.
  // RBAC Phase 6.7: the invoice revenue figure also needs invoice read access (decided in the service).
  // GET /api/v1/invoices/analytics is served by InvoicesController only: the unreachable duplicate that
  // used to be declared here (shadowed, InvoicesModule is registered first) was removed in RBAC Phase 6.7.
  @Get('api/v1/dashboard/quarterly-report')
  @Permissions(QUARTERLY_REPORT_PERMISSION)
  async getQuarterlyReport(@Request() req: any) {
    return this.reportsService.getQuarterlyReport(req.user);
  }
}
