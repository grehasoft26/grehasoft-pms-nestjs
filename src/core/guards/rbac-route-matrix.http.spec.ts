import { Test } from '@nestjs/testing';
import { CanActivate, ExecutionContext, INestApplication, UnauthorizedException } from '@nestjs/common';
import * as request from 'supertest';
import { JwtAuthGuard } from './jwt-auth.guard';
import { ClientsController } from '../../modules/projects/clients.controller';
import { ProjectsController } from '../../modules/projects/projects.controller';
import { TasksController } from '../../modules/tasks/tasks.controller';
import { TaskCommentsController } from '../../modules/tasks/task-comments.controller';
import { LeadsController } from '../../modules/crm/leads.controller';
import { ServersController, DomainsController, CredentialsController } from '../../modules/infrastructure/infrastructure.controller';
import { InvoicesController } from '../../modules/invoices/invoices.controller';
import { InvoicePaymentsController } from '../../modules/invoices/invoice-payments.controller';
import { InvoiceTemplatesController } from '../../modules/invoice-templates/invoice-templates.controller';
import { TrackingController, TrackingProfilesController } from '../../modules/tracking/tracking.controller';
import { ReportsController } from '../../modules/reports/reports.controller';
import { FinancialReportsController } from '../../modules/financial-reports/financial-reports.controller';
import { SeoReportsController } from '../../modules/seo-reports/seo-reports.controller';
import { ClientPortalController } from '../../modules/client-portal/client-portal.controller';
import { MilestonesController } from '../../modules/projects/milestones.controller';
import { TaskFilesController } from '../../modules/tasks/task-files.controller';
import { TaskReviewsController } from '../../modules/tasks/task-reviews.controller';
import { InfrastructureSummaryController } from '../../modules/infrastructure/infrastructure.controller';
import { RemindersController, DashboardSummaryController } from '../../modules/reminders/reminders.controller';
import { ProposalsController } from '../../modules/proposals/proposals.controller';
import { ProposalTemplatesController } from '../../modules/proposal-templates/proposal-templates.controller';

/**
 * Phase 2.2: route-level authorization matrix. Real controllers and the real PermissionsGuard;
 * every service is an auto-mock, so a 403 can only come from the guard. Roles mirror
 * prisma/seed.ts (ADMIN, TEAM_MEMBER, CLIENT) plus custom roles holding a single permission.
 */
const ADMIN_PERMS = [
  'MANAGE_USERS', 'MANAGE_ROLES', 'MANAGE_DEPARTMENTS', 'MANAGE_PROJECTS', 'MANAGE_TASKS', 'MANAGE_LEADS',
  'MANAGE_PROPOSALS', 'MANAGE_INVOICES', 'MANAGE_SEO', 'GENERATE_HR_DOCS', 'VIEW_DASHBOARD',
];

const role = (name: string, permissions: string[]) => ({ id: name.length, name, permissions, deleted_at: null });
const USERS: Record<string, any> = {
  super: { id: 1, is_superuser: false, role: role('SUPER_ADMIN', []) },
  admin: { id: 2, is_superuser: false, role: role('ADMIN', ADMIN_PERMS) },
  member: { id: 3, is_superuser: false, role: role('TEAM_MEMBER', ['VIEW_DASHBOARD', 'VIEW_PROJECTS', 'VIEW_TASKS', 'MANAGE_TASKS']) },
  client: { id: 4, is_superuser: false, client_id: 1, role: role('CLIENT', ['VIEW_DASHBOARD']) },
  ops: { id: 5, is_superuser: false, role: role('OPS', ['MANAGE_INFRASTRUCTURE']) },
  settings: { id: 6, is_superuser: false, role: role('SETTINGS_ADMIN', ['MANAGE_SETTINGS']) },
  billing: { id: 7, is_superuser: false, role: role('BILLING_VIEWER', ['VIEW_INVOICES']) },
  finance: { id: 8, is_superuser: false, role: role('FINANCE', ['VIEW_FINANCIAL_REPORTS']) },
  leadsViewer: { id: 9, is_superuser: false, role: role('LEADS_VIEWER', ['VIEW_LEADS']) },
  // MANAGE_INVOICES alone (no VIEW_INVOICES): every invoice/template write, and template reads
  invoiceManager: { id: 13, is_superuser: false, role: role('INVOICE_MANAGER', ['MANAGE_INVOICES']) },
  // Mirrors seeded SEO_EXECUTIVE (VIEW_REMINDERS only) and SEO_MANAGER (both)
  remindersViewer: { id: 11, is_superuser: false, role: role('REMINDERS_VIEWER', ['VIEW_REMINDERS']) },
  remindersManager: { id: 12, is_superuser: false, role: role('REMINDERS_MANAGER', ['MANAGE_REMINDERS']) },
  // Proposals: a read-only custom role, and seeded SALES_MANAGER / SALES_EXECUTIVE
  proposalViewer: { id: 14, is_superuser: false, role: role('PROPOSAL_VIEWER', ['VIEW_PROPOSALS']) },
  proposalManager: { id: 17, is_superuser: false, role: role('PROPOSAL_MANAGER', ['MANAGE_PROPOSALS']) },
  salesManager: { id: 15, is_superuser: false, role: role('SALES_MANAGER', ['MANAGE_LEADS', 'MANAGE_PROPOSALS', 'VIEW_DASHBOARD']) },
  salesExecutive: { id: 16, is_superuser: false, role: role('SALES_EXECUTIVE', ['MANAGE_LEADS', 'VIEW_DASHBOARD']) },
  // Proposal templates: the dedicated permission alone, and ADMIN once a super admin grants it
  templateManager: { id: 18, is_superuser: false, role: role('TEMPLATE_MANAGER', ['MANAGE_PROPOSAL_TEMPLATES']) },
  adminWithTemplates: { id: 19, is_superuser: false, role: role('ADMIN', [...ADMIN_PERMS, 'MANAGE_PROPOSAL_TEMPLATES']) },
  // RBAC Phase 6.7: conversion needs MANAGE_CLIENTS + MANAGE_PROJECTS on top of the lead/proposal permission;
  // VIEW_INFRASTRUCTURE is read-only infrastructure
  leadConverter: { id: 20, is_superuser: false, role: role('LEAD_CONVERTER', ['MANAGE_LEADS', 'MANAGE_CLIENTS', 'MANAGE_PROJECTS']) },
  proposalConverter: { id: 21, is_superuser: false, role: role('PROPOSAL_CONVERTER', ['MANAGE_PROPOSALS', 'MANAGE_CLIENTS', 'MANAGE_PROJECTS']) },
  infraViewer: { id: 22, is_superuser: false, role: role('INFRA_VIEWER', ['VIEW_INFRASTRUCTURE']) },
  // A role literally named CLIENT is only trusted while active
  deletedClient: { id: 10, is_superuser: false, client_id: 1, role: { ...role('CLIENT', ['VIEW_DASHBOARD']), deleted_at: new Date('2026-09-01') } },
};

// Any service method resolves to an empty object; 'then' stays undefined so Nest does not treat mocks as promises
const autoMock = () =>
  new Proxy({} as Record<string | symbol, unknown>, {
    get: (target, prop) => {
      if (prop === 'then' || typeof prop === 'symbol') return undefined;
      if (!(prop in target)) target[prop] = jest.fn(async () => ({}));
      return target[prop];
    },
  });

type Case = [method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string, allowed: string[], denied: string[]];

const CASES: Record<string, Case[]> = {
  'CLIENT is limited to @ClientAccess() client routes': [
    ['get', '/api/v1/clients', ['super', 'client'], ['member', 'deletedClient']],
    ['get', '/api/v1/clients/1', ['super', 'client'], ['member']],
    ['patch', '/api/v1/clients/1', ['super', 'client'], ['member']],
    ['post', '/api/v1/clients', ['super'], ['client', 'member']],
    ['put', '/api/v1/clients/1', ['super'], ['client']],
    ['delete', '/api/v1/clients/1', ['super'], ['client']],
    ['get', '/api/v1/clients/dashboard-stats', ['super'], ['client']],
    ['get', '/api/v1/clients/1/projects', ['super'], ['client']],
    ['post', '/api/v1/clients/1/create-portal-account', ['super'], ['client']],
    ['post', '/api/v1/clients/1/edit-portal-user-username', ['super'], ['client']],
    ['post', '/api/v1/clients/1/reset-portal-user-password', ['super'], ['client']],
    ['post', '/api/v1/clients/1/toggle-portal-user-status', ['super'], ['client']],
    ['post', '/api/v1/clients/1/delete-portal-user', ['super'], ['client']],
    ['get', '/api/v1/clients/1/portal-user-audit', ['super'], ['client']],
    ['post', '/api/v1/clients/1/portal-users/2/send-invitation', ['super'], ['client']],
    ['post', '/api/v1/clients/1/portal-users/2/reset-password', ['super'], ['client']],
  ],
  'CLIENT cannot reach project/task writes or unmarked reads': [
    ['get', '/api/v1/projects', ['member', 'client'], []],
    ['get', '/api/v1/projects/1', ['member', 'client'], []],
    ['get', '/api/v1/projects/1/members', ['member'], ['client']],
    ['post', '/api/v1/projects', ['admin'], ['client', 'member']],
    ['get', '/api/v1/tasks', ['member', 'client'], []],
    ['get', '/api/v1/tasks/1', ['member'], ['client']],
    ['post', '/api/v1/tasks', ['member'], ['client']],
    ['patch', '/api/v1/tasks/1', ['member'], ['client']],
    ['delete', '/api/v1/tasks/1', ['member'], ['client']],
    ['get', '/api/v1/task-comments', ['member', 'client'], []],
    ['post', '/api/v1/task-comments', ['member', 'client'], []],
    ['patch', '/api/v1/task-comments/1', ['member'], ['client']],
    ['delete', '/api/v1/task-comments/1', ['member'], ['client']],
  ],
  // Every request the client portal pages make (pages/client/*) passes the guard for CLIENT;
  // record-level scoping is tested in project-task-scope.http.spec. The by-id staff routes below
  // are not used by the portal and stay closed to CLIENT (no @ClientAccess, no bypass).
  'client portal workflow routes': [
    ['get', '/api/v1/client/dashboard/overview', ['client'], []],
    ['get', '/api/v1/client/projects/1/activity', ['client'], []],
    ['get', '/api/v1/dashboard/documents', ['client'], []],
    ['get', '/api/v1/dashboard/client-notifications', ['client'], []],
    ['get', '/api/v1/milestones', ['client'], []],
    ['get', '/api/v1/task-files', ['client'], []],
    ['get', '/api/v1/invoices/1/download', ['client'], []],
    ['get', '/api/v1/milestones/1', ['member'], ['client']],
    ['get', '/api/v1/task-files/1', ['member'], ['client']],
    ['get', '/api/v1/task-comments/1', ['member'], ['client']],
    ['get', '/api/v1/task-reviews', ['member'], ['client']],
    ['get', '/api/v1/task-reviews/1', ['member'], ['client']],
    ['post', '/api/v1/task-reviews', [], ['client', 'member']],
  ],
  'CLIENT cannot read leads or financial reports': [
    ['get', '/api/v1/leads', ['super', 'leadsViewer'], ['client', 'member']],
    ['get', '/api/v1/leads/1', ['super', 'leadsViewer'], ['client', 'member']],
    // ADMIN_PERMS has no MANAGE_CLIENTS, so the seeded-style admin cannot convert (RBAC Phase 6.7)
    ['post', '/api/v1/leads/1/convert_to_project', ['super', 'leadConverter'], ['admin', 'client', 'leadsViewer']],
    // Proposal creation's lead picker: VIEW_LEADS or MANAGE_PROPOSALS; still closed to CLIENT and other staff
    ['get', '/api/v1/leads/proposal-options', ['super', 'proposalManager', 'admin', 'salesManager'], ['client', 'deletedClient', 'member', 'proposalViewer', 'salesExecutive', 'billing', 'leadsViewer']],
    ['get', '/api/v1/financial/dashboard', ['finance'], ['client', 'member']],
    ['get', '/api/v1/financial/reports/income-expense', ['finance'], ['client']],
    ['get', '/api/v1/seo-reports', ['super', 'client'], ['member']],
  ],
  // MANAGE_PROPOSALS opens only the picker above: full lead records and every lead write keep their permissions
  'MANAGE_PROPOSALS alone grants no other lead access': [
    ['get', '/api/v1/leads', ['leadsViewer'], ['proposalManager', 'admin', 'salesManager', 'proposalViewer']],
    ['get', '/api/v1/leads/1', ['leadsViewer'], ['proposalManager', 'admin', 'salesManager', 'proposalViewer']],
    ['post', '/api/v1/leads', ['admin', 'salesExecutive'], ['proposalManager', 'leadsViewer', 'proposalViewer', 'client']],
    ['patch', '/api/v1/leads/1', ['admin', 'salesExecutive'], ['proposalManager', 'leadsViewer', 'proposalViewer', 'client']],
    ['delete', '/api/v1/leads/1', ['admin', 'salesExecutive'], ['proposalManager', 'leadsViewer', 'proposalViewer', 'client']],
    ['post', '/api/v1/leads/1/convert_to_project', ['leadConverter'], ['salesExecutive', 'proposalManager', 'proposalViewer', 'proposalConverter']],
  ],
  'infrastructure writes require MANAGE_INFRASTRUCTURE': [
    // RBAC Phase 6.7: domain list/details and the summary need VIEW_INFRASTRUCTURE or MANAGE_INFRASTRUCTURE
    ['get', '/api/v1/infrastructure/domains', ['infraViewer', 'ops', 'super'], ['member', 'settings', 'client', 'admin']],
    ['get', '/api/v1/infrastructure/domains/1', ['infraViewer', 'ops', 'super'], ['member', 'settings', 'client', 'admin']],
    ['get', '/api/v1/infrastructure/summary', ['infraViewer', 'ops', 'super'], ['member', 'settings', 'client', 'admin']],
    // VIEW_INFRASTRUCTURE grants no write and no renewal
    ['post', '/api/v1/infrastructure/domains/1/renew', ['ops'], ['infraViewer', 'member']],
    ['put', '/api/v1/infrastructure/domains/1', ['ops'], ['infraViewer']],
    ['post', '/api/v1/infrastructure/servers', ['ops', 'super'], ['member', 'admin', 'client']],
    ['put', '/api/v1/infrastructure/servers/1', ['ops'], ['member']],
    ['patch', '/api/v1/infrastructure/servers/1', ['ops'], ['member']],
    ['delete', '/api/v1/infrastructure/servers/1', ['ops'], ['member', 'admin']],
    ['post', '/api/v1/infrastructure/domains', ['ops'], ['member', 'infraViewer']],
    // Name availability for the domain form: same permission as saving a domain
    ['get', '/api/v1/infrastructure/domains/check-name?name=a.test', ['ops', 'super'], ['member', 'client', 'infraViewer']],
    ['patch', '/api/v1/infrastructure/domains/1', ['ops'], ['member', 'infraViewer']],
    ['delete', '/api/v1/infrastructure/domains/1', ['ops'], ['member', 'infraViewer']],
    // Credential metadata (policy B): MANAGE_INFRASTRUCTURE, MANAGE_CREDENTIALS or REVEAL_CREDENTIALS;
    // the server expiry view (id, name, expiry_date) stays open for the notification center
    ['get', '/api/v1/infrastructure/credentials', ['ops', 'super'], ['member', 'client']],
    ['get', '/api/v1/infrastructure/credentials/1', ['ops'], ['member', 'client']],
    ['get', '/api/v1/infrastructure/servers', ['ops', 'super'], ['member', 'client']],
    ['get', '/api/v1/infrastructure/servers/1', ['ops'], ['member', 'client']],
    ['get', '/api/v1/infrastructure/servers?fields=expiry', ['member', 'client', 'ops'], []],
    ['post', '/api/v1/infrastructure/credentials', ['ops'], ['member']],
    ['put', '/api/v1/infrastructure/credentials/1', ['ops'], ['member']],
    ['delete', '/api/v1/infrastructure/credentials/1', ['ops'], ['member', 'client']],
    // Renewals and renewal history: MANAGE_INFRASTRUCTURE (history includes costs and payments)
    ['post', '/api/v1/infrastructure/domains/1/renew', ['ops', 'super'], ['member', 'admin', 'client', 'remindersManager']],
    ['post', '/api/v1/infrastructure/domains/1/renewal-failed', ['ops', 'super'], ['member', 'admin', 'client']],
    ['get', '/api/v1/infrastructure/domains/1/renewals', ['ops', 'super'], ['member', 'admin', 'client']],
    ['post', '/api/v1/infrastructure/servers/1/renew', ['ops', 'super'], ['member', 'admin', 'client', 'remindersManager']],
    ['post', '/api/v1/infrastructure/servers/1/renewal-failed', ['ops', 'super'], ['member', 'admin', 'client']],
    ['get', '/api/v1/infrastructure/servers/1/renewals', ['ops', 'super'], ['member', 'admin', 'client']],
    ['get', '/api/v1/infrastructure/domains/1/renewal-preview', ['ops', 'super'], ['member', 'admin', 'client']],
    ['get', '/api/v1/infrastructure/servers/1/renewal-preview?period_value=1&period_unit=month', ['ops', 'super'], ['member', 'admin', 'client']],
  ],
  // Release 1: reads accept MANAGE_INVOICES, VIEW_INVOICES or VIEW_LEADS; every write (create, edit, delete,
  // preview, email, payments, secure links) needs MANAGE_INVOICES only. VIEW_LEADS is read-only.
  // RBAC Phase 6.5: invoice readers are VIEW_INVOICES / MANAGE_INVOICES only (VIEW_LEADS no longer implies invoice
  // read; VIEW_FINANCIAL_REPORTS never did)
  'invoices and payments: reads open to invoice readers, writes need MANAGE_INVOICES': [
    ['get', '/api/v1/invoices', ['admin', 'billing', 'invoiceManager', 'client'], ['member', 'finance', 'leadsViewer']],
    ['get', '/api/v1/invoices/1', ['admin', 'billing', 'invoiceManager', 'client'], ['member', 'finance', 'leadsViewer']],
    ['get', '/api/v1/invoices/next-number', ['admin', 'billing', 'invoiceManager'], ['member', 'client', 'finance', 'leadsViewer']],
    ['get', '/api/v1/invoices/analytics', ['admin', 'billing', 'invoiceManager'], ['member', 'client', 'finance', 'leadsViewer']],
    ['get', '/api/v1/invoices/1/download', ['billing', 'invoiceManager'], ['member', 'finance', 'leadsViewer']],
    ['post', '/api/v1/invoices', ['admin', 'invoiceManager', 'super'], ['member', 'client', 'billing', 'leadsViewer', 'finance']],
    ['put', '/api/v1/invoices/1', ['admin', 'invoiceManager'], ['member', 'client', 'billing', 'leadsViewer']],
    ['patch', '/api/v1/invoices/1', ['admin', 'invoiceManager'], ['member', 'client', 'billing', 'leadsViewer']],
    ['delete', '/api/v1/invoices/1', ['admin', 'invoiceManager'], ['member', 'client', 'billing', 'leadsViewer']],
    ['get', '/api/v1/invoices/1/secure-link', ['admin', 'invoiceManager'], ['member', 'client', 'billing', 'leadsViewer']],
    ['post', '/api/v1/invoices/1/send_email', ['admin', 'invoiceManager'], ['member', 'client', 'billing', 'leadsViewer']],
    ['post', '/api/v1/invoices/preview', ['invoiceManager'], ['member', 'client', 'billing', 'leadsViewer']],
    ['get', '/api/v1/invoice-payments', ['admin', 'billing', 'invoiceManager'], ['member', 'client', 'finance', 'leadsViewer']],
    ['get', '/api/v1/invoice-payments/1', ['admin', 'billing', 'invoiceManager'], ['member', 'client', 'finance', 'leadsViewer']],
    ['get', '/api/v1/invoice-payments/1/receipt', ['billing', 'invoiceManager'], ['member', 'client', 'finance', 'leadsViewer']],
    ['post', '/api/v1/invoice-payments', ['admin', 'invoiceManager'], ['member', 'client', 'billing', 'leadsViewer']],
    ['patch', '/api/v1/invoice-payments/1', ['admin', 'invoiceManager'], ['member', 'client', 'billing', 'leadsViewer']],
    ['delete', '/api/v1/invoice-payments/1', ['admin', 'invoiceManager'], ['member', 'client', 'billing', 'leadsViewer']],
    ['get', '/api/v1/invoice-payments/1/secure-link', ['admin', 'invoiceManager'], ['member', 'client', 'billing', 'leadsViewer']],
    ['post', '/api/v1/invoice-payments/1/send_email', ['admin', 'invoiceManager'], ['member', 'client', 'billing', 'leadsViewer']],
  ],
  // Invoice templates and their services: every route, reads included, needs MANAGE_INVOICES. VIEW_INVOICES
  // (e.g. ACCOUNTANT) and VIEW_LEADS keep invoice read access only; MANAGE_SETTINGS grants nothing here.
  'invoice templates and services: every route needs MANAGE_INVOICES': [
    ['get', '/api/v1/invoice-templates', ['invoiceManager', 'admin', 'super'], ['billing', 'leadsViewer', 'settings', 'member', 'client', 'finance']],
    ['get', '/api/v1/invoice-templates/1', ['invoiceManager', 'admin'], ['billing', 'leadsViewer', 'settings', 'member', 'client']],
    ['get', '/api/v1/invoice-templates/1/services', ['invoiceManager', 'admin'], ['billing', 'leadsViewer', 'settings', 'member', 'client']],
    ['post', '/api/v1/invoice-templates', ['invoiceManager', 'admin', 'super'], ['billing', 'leadsViewer', 'settings', 'member', 'client']],
    ['patch', '/api/v1/invoice-templates/1', ['invoiceManager', 'admin'], ['billing', 'leadsViewer', 'settings', 'member', 'client']],
    ['delete', '/api/v1/invoice-templates/1', ['invoiceManager', 'admin'], ['billing', 'leadsViewer', 'settings', 'member', 'client']],
    ['post', '/api/v1/invoice-templates/1/services', ['invoiceManager', 'admin', 'super'], ['billing', 'leadsViewer', 'settings', 'member', 'client']],
    ['patch', '/api/v1/invoice-services/1', ['invoiceManager', 'admin'], ['billing', 'leadsViewer', 'settings', 'member', 'client']],
    ['delete', '/api/v1/invoice-services/1', ['invoiceManager', 'admin'], ['billing', 'leadsViewer', 'settings', 'member', 'client']],
  ],
  // Proposal Builder Phase 0: reads need VIEW_PROPOSALS or MANAGE_PROPOSALS; writes, live preview, send and
  // convert need MANAGE_PROPOSALS. RBAC Phase 6.6 retired the legacy VIEW_LEADS alternative. CLIENT reaches the
  // list, details and GET PDF only (the service hides other clients' proposals and drafts).
  'proposals: reads need a proposal permission, writes need MANAGE_PROPOSALS': [
    ['get', '/api/v1/proposals', ['super', 'admin', 'salesManager', 'proposalViewer', 'client'], ['member', 'salesExecutive', 'billing', 'deletedClient', 'leadsViewer']],
    ['get', '/api/v1/proposals/1', ['admin', 'salesManager', 'proposalViewer', 'client'], ['member', 'salesExecutive', 'deletedClient', 'leadsViewer']],
    ['get', '/api/v1/proposals/1/download_pdf', ['admin', 'salesManager', 'proposalViewer', 'client'], ['member', 'salesExecutive', 'leadsViewer']],
    ['post', '/api/v1/proposals/1/download_pdf', ['admin', 'proposalViewer'], ['client', 'member', 'salesExecutive', 'leadsViewer']],
    ['post', '/api/v1/proposals/preview_pdf', ['proposalManager', 'super', 'admin', 'salesManager'], ['client', 'member', 'proposalViewer', 'salesExecutive', 'leadsViewer']],
    ['post', '/api/v1/proposals', ['proposalManager', 'super', 'admin', 'salesManager'], ['client', 'member', 'proposalViewer', 'salesExecutive', 'leadsViewer']],
    ['put', '/api/v1/proposals/1', ['proposalManager', 'admin', 'salesManager'], ['client', 'member', 'proposalViewer', 'salesExecutive', 'leadsViewer']],
    ['patch', '/api/v1/proposals/1', ['proposalManager', 'admin', 'salesManager'], ['client', 'member', 'proposalViewer', 'salesExecutive', 'leadsViewer']],
    ['delete', '/api/v1/proposals/1', ['proposalManager', 'admin', 'salesManager'], ['client', 'member', 'proposalViewer', 'salesExecutive', 'leadsViewer']],
    ['post', '/api/v1/proposals/1/send', ['proposalManager', 'admin', 'salesManager'], ['client', 'member', 'proposalViewer', 'salesExecutive', 'leadsViewer']],
    // RBAC Phase 6.7: conversion also needs MANAGE_CLIENTS + MANAGE_PROJECTS
    ['post', '/api/v1/proposals/1/convert', ['super', 'proposalConverter'], ['proposalManager', 'admin', 'salesManager', 'leadConverter', 'client', 'member', 'proposalViewer', 'salesExecutive', 'leadsViewer']],
  ],
  // Template management needs MANAGE_PROPOSAL_TEMPLATES: MANAGE_PROPOSALS (seeded ADMIN, SALES_MANAGER) is not enough
  'proposal template management requires MANAGE_PROPOSAL_TEMPLATES': [
    ...([
      ['get', '/api/v1/proposal-templates'],
      ['get', '/api/v1/proposal-templates?status=archived'],
      ['post', '/api/v1/proposal-templates'],
      ['get', '/api/v1/proposal-templates/1'],
      ['patch', '/api/v1/proposal-templates/1'],
      ['delete', '/api/v1/proposal-templates/1'],
      ['put', '/api/v1/proposal-templates/1/draft'],
      ['delete', '/api/v1/proposal-templates/1/draft?revision=0'],
      ['post', '/api/v1/proposal-templates/1/publish'],
      ['post', '/api/v1/proposal-templates/1/activate'],
      ['post', '/api/v1/proposal-templates/1/deactivate'],
      ['post', '/api/v1/proposal-templates/1/archive'],
      ['post', '/api/v1/proposal-templates/1/restore'],
      ['post', '/api/v1/proposal-templates/1/duplicate'],
      ['get', '/api/v1/proposal-templates/1/versions'],
      ['get', '/api/v1/proposal-templates/1/versions/2'],
      ['post', '/api/v1/proposal-templates/1/versions/2/restore'],
      // Phase 3: starter blueprints and the read-only preview PDF
      ['get', '/api/v1/proposal-templates/starters'],
      ['post', '/api/v1/proposal-templates/1/preview_pdf'],
    ] as const).map(
      ([method, path]): Case => [
        method,
        path,
        ['super', 'templateManager', 'adminWithTemplates'],
        ['admin', 'salesManager', 'proposalManager', 'leadsViewer', 'proposalViewer', 'salesExecutive', 'member', 'settings', 'invoiceManager', 'client', 'deletedClient'],
      ],
    ),
  ],
  // Active template options: proposal writers (and template managers); metadata only
  'proposal template options are for proposal writers': [
    ['get', '/api/v1/proposal-templates/options', ['super', 'admin', 'salesManager', 'proposalManager', 'templateManager'], ['proposalViewer', 'salesExecutive', 'member', 'client', 'deletedClient', 'billing', 'leadsViewer']],
    ['get', '/api/v1/proposal-templates/for-service?service=SEO', ['super', 'admin', 'salesManager', 'proposalManager', 'templateManager'], ['proposalViewer', 'salesExecutive', 'member', 'client', 'deletedClient', 'leadsViewer']],
  ],
  // Reminders are personal (scoped to the caller in the service); every route needs
  // VIEW_REMINDERS or MANAGE_REMINDERS, like the Reminders page and menu
  'reminders require VIEW_REMINDERS or MANAGE_REMINDERS': [
    ['get', '/api/v1/reminders', ['remindersViewer', 'remindersManager', 'super'], ['member', 'admin', 'client', 'ops']],
    ['get', '/api/v1/reminders/1', ['remindersViewer', 'remindersManager'], ['member', 'client']],
    ['post', '/api/v1/reminders', ['remindersViewer', 'remindersManager', 'super'], ['member', 'admin', 'client']],
    ['put', '/api/v1/reminders/1', ['remindersViewer', 'remindersManager'], ['member', 'client']],
    ['patch', '/api/v1/reminders/1', ['remindersViewer', 'remindersManager'], ['member', 'client']],
    ['delete', '/api/v1/reminders/1', ['remindersViewer', 'remindersManager'], ['member', 'client']],
    ['post', '/api/v1/reminders/test-email', ['remindersViewer', 'remindersManager'], ['member', 'client']],
    ['get', '/api/v1/dashboard-summary', ['remindersViewer', 'remindersManager', 'super'], ['member', 'admin', 'client']],
  ],
  'tracking administration requires MANAGE_SETTINGS': [
    ['get', '/api/v1/tracking/employee-status', ['settings', 'super'], ['member', 'admin', 'client']],
    // Own status (desktop tracker productive_time) is open; other users' status needs MANAGE_SETTINGS
    ['get', '/api/v1/tracking/employee-status/3', ['member', 'settings', 'super'], ['admin', 'client', 'billing', 'deletedClient']],
    ['get', '/api/v1/tracking/employee-status/2', ['admin', 'settings', 'super'], ['member', 'client']],
    ['get', '/api/v1/tracking/employee-status/6', ['settings'], ['member', 'admin']],
    ['post', '/api/v1/tracking/toggle-tracking/3', ['settings'], ['member', 'admin']],
    ['get', '/api/v1/tracking/reports/daily', ['settings'], ['member']],
    ['get', '/api/v1/tracking/reports/weekly', ['settings'], ['member']],
    ['get', '/api/v1/tracking/reports/monthly', ['settings'], ['member']],
    ['get', '/api/v1/tracking/reports/employee-analytics', ['settings'], ['member']],
    // Historical timeline: another employee's history is admin-only, also when the caller asks for their own id
    ['get', '/api/v1/tracking/reports/timeline?user_id=3&date=2026-11-07', ['settings', 'super'], ['member', 'admin', 'client', 'billing', 'deletedClient']],
    ['get', '/api/v1/tracking/reports/timeline?user_id=2&date=2026-11-07', ['settings'], ['member', 'admin']],
    ['get', '/api/v1/tracking/profiles', ['settings'], ['member', 'admin']],
    ['get', '/api/v1/tracking/profiles/1', ['settings'], ['member']],
    // Self-service tracking used by every signed-in employee stays open
    ['post', '/api/v1/tracking/heartbeat', ['member', 'admin'], []],
    ['post', '/api/v1/tracking/events', ['member', 'admin', 'settings'], []],
    ['post', '/api/v1/tracking/logout', ['member', 'admin'], []],
    ['get', '/api/v1/tracking/user-status', ['member'], []],
  ],
};

describe('RBAC route matrix (HTTP, Phase 2.2)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    class TestAuthGuard implements CanActivate {
      canActivate(context: ExecutionContext) {
        const req = context.switchToHttp().getRequest();
        const user = USERS[String(req.headers['x-test-user'])];
        if (!user) throw new UnauthorizedException();
        req.user = user;
        return true;
      }
    }
    const moduleRef = await Test.createTestingModule({
      controllers: [
        ClientsController, ProjectsController, TasksController, TaskCommentsController, LeadsController,
        ServersController, DomainsController, CredentialsController, InvoicesController, InvoicePaymentsController,
        TrackingController, TrackingProfilesController, ReportsController, FinancialReportsController, SeoReportsController,
        ClientPortalController, MilestonesController, TaskFilesController, TaskReviewsController, InfrastructureSummaryController,
        RemindersController, DashboardSummaryController, InvoiceTemplatesController, ProposalsController,
        ProposalTemplatesController,
      ],
    })
      .useMocker(() => autoMock())
      .overrideGuard(JwtAuthGuard)
      .useClass(TestAuthGuard)
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  const call = (method: Case[0], path: string, who: string) =>
    request(app.getHttpServer())[method](path).set('x-test-user', who).send({}).timeout(3000);

  for (const [group, cases] of Object.entries(CASES)) {
    describe(group, () => {
      for (const [method, path, allowed, denied] of cases) {
        for (const who of denied) {
          it(`${method.toUpperCase()} ${path} denies ${who}`, async () => {
            const res = await call(method, path, who);
            expect(res.status).toBe(403);
          });
        }
        for (const who of allowed) {
          it(`${method.toUpperCase()} ${path} allows ${who}`, async () => {
            const res = await call(method, path, who);
            // 404 would mean the route is not registered here, so nothing was checked
            expect([401, 403, 404]).not.toContain(res.status);
          });
        }
      }
    });
  }

  it('rejects unauthenticated requests', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/invoices');
    expect(res.status).toBe(401);
  });

  it('rejects unauthenticated employee-status requests', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/tracking/employee-status/3');
    expect(res.status).toBe(401);
  });
});
