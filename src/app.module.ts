import { Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { AppController } from './app.controller';
import { StripPasswordHashesInterceptor } from './core/interceptors/strip-password-hashes.interceptor';
import { AppService } from './app.service';
import { CoreModule } from './core/core.module';
import { AuthModule } from './modules/auth/auth.module';
import { UsersModule } from './modules/users/users.module';
import { RolesModule } from './modules/roles/roles.module';
import { DepartmentsModule } from './modules/departments/departments.module';
import { ProjectsModule } from './modules/projects/projects.module';
import { TasksModule } from './modules/tasks/tasks.module';
import { CrmModule } from './modules/crm/crm.module';
import { ProposalsModule } from './modules/proposals/proposals.module';
import { ProposalTemplatesModule } from './modules/proposal-templates/proposal-templates.module';
import { InvoicesModule } from './modules/invoices/invoices.module';
import { SeoModule } from './modules/seo/seo.module';
import { InfrastructureModule } from './modules/infrastructure/infrastructure.module';
import { CompanyCredentialsModule } from './modules/company-credentials/company-credentials.module';
import { CredentialAuditModule } from './modules/credential-audit/credential-audit.module';
import { HrModule } from './modules/hr/hr.module';
import { HolidaysModule } from './modules/holidays/holidays.module';
import { LeaveModule } from './modules/leave/leave.module';
import { TrackingModule } from './modules/tracking/tracking.module';
import { RemindersModule } from './modules/reminders/reminders.module';
import { ClientPortalModule } from './modules/client-portal/client-portal.module';
import { ReportsModule } from './modules/reports/reports.module';
import { BackupsModule } from './modules/backups/backups.module';
import { InvoiceTemplatesModule } from './modules/invoice-templates/invoice-templates.module';
import { SeoReportsModule } from './modules/seo-reports/seo-reports.module';
import { ExpensesModule } from './modules/expenses/expenses.module';
import { FinancialReportsModule } from './modules/financial-reports/financial-reports.module';

@Module({
  imports: [
    CoreModule,
    AuthModule,
    UsersModule,
    RolesModule,
    DepartmentsModule,
    ProjectsModule,
    TasksModule,
    CrmModule,
    ProposalsModule,
    ProposalTemplatesModule,
    InvoicesModule,
    InvoiceTemplatesModule,
    SeoModule,
    SeoReportsModule,
    InfrastructureModule,
    CompanyCredentialsModule,
    CredentialAuditModule,
    HrModule,
    HolidaysModule,
    LeaveModule,
    TrackingModule,
    RemindersModule,
    ClientPortalModule,
    ReportsModule,
    BackupsModule,
    ExpensesModule,
    FinancialReportsModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    // Never return user login password hashes, whatever a service includes
    { provide: APP_INTERCEPTOR, useClass: StripPasswordHashesInterceptor },
  ],
})
export class AppModule {}
