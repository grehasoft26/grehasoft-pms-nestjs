import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PermissionsGuard } from './permissions.guard';
import { KNOWN_PERMISSIONS, PROPOSAL_READ_PERMISSIONS, PROPOSAL_WRITE_PERMISSIONS } from '../utils/permission-catalog';
import { attachActiveRoles, getEffectiveAccess } from '../utils/role-access.util';
import { LeadsController } from '../../modules/crm/leads.controller';
import { ProposalsController } from '../../modules/proposals/proposals.controller';
import { ProposalTemplatesController } from '../../modules/proposal-templates/proposal-templates.controller';
import { InvoicesController } from '../../modules/invoices/invoices.controller';
import { InvoicePaymentsController } from '../../modules/invoices/invoice-payments.controller';
import { ExpensesController } from '../../modules/expenses/expenses.controller';
import { FinancialReportsController } from '../../modules/financial-reports/financial-reports.controller';
import { ReportsController } from '../../modules/reports/reports.controller';

/**
 * RBAC Phase 6.6: permission independence. Every catalogue permission is checked ON ITS OWN against the real
 * PermissionsGuard and the controllers' metadata; the features it opens must be exactly its own. This catches any
 * permission silently accepted as an alternative for another feature (VIEW_LEADS → invoices/proposals,
 * VIEW_FINANCIAL_REPORTS → expense records, an unguarded dashboard endpoint, ...).
 */
const guard = new PermissionsGuard(new Reflector());
const allowed = (user: any, controller: any, method: string): boolean => {
  if (typeof controller.prototype[method] !== 'function') throw new Error(`${controller.name}.${method} does not exist`);
  const ctx: any = { getHandler: () => controller.prototype[method], getClass: () => controller, switchToHttp: () => ({ getRequest: () => ({ user }) }) };
  try {
    return guard.canActivate(ctx) === true;
  } catch (e) {
    if (e instanceof ForbiddenException) return false;
    throw e;
  }
};
let nextRoleId = 600;
const role = (name: string, permissions: string[], extra: any = {}) => ({ id: nextRoleId++, name, permissions, deleted_at: null, ...extra });
const user = (id: number, primary: any, secondary: any[] = [], extra: any = {}) =>
  attachActiveRoles({ id, role: primary, role_id: primary?.id, user_roles: secondary.map((r) => ({ role: r })), is_superuser: false, ...extra });

/** Feature areas, each a list of representative handlers (reads and writes). */
const FEATURES: Record<string, [any, string][]> = {
  'leads.read': [[LeadsController, 'findAll'], [LeadsController, 'findOne']],
  'leads.write': [[LeadsController, 'create'], [LeadsController, 'update'], [LeadsController, 'remove'], [LeadsController, 'convertToProject']],
  'proposals.read': [[ProposalsController, 'findAll'], [ProposalsController, 'findOne'], [ProposalsController, 'downloadPdfGet']],
  'proposals.write': [
    [ProposalsController, 'create'], [ProposalsController, 'update'], [ProposalsController, 'remove'],
    [ProposalsController, 'sendEmail'], [ProposalsController, 'convertToProject'], [ProposalsController, 'previewPdf'],
    // Proposal-flow lead picker (picker fields only)
    [LeadsController, 'proposalOptions'],
  ],
  // Active proposal template options (metadata only): proposal writers and template managers (same feature)
  'proposalTemplates.options': [[ProposalTemplatesController, 'options'], [ProposalTemplatesController, 'forService']],
  'invoices.read': [[InvoicesController, 'findAll'], [InvoicesController, 'findOne'], [InvoicesController, 'getAnalytics'], [InvoicePaymentsController, 'findAll']],
  'invoices.write': [[InvoicesController, 'create'], [InvoicesController, 'remove'], [InvoicePaymentsController, 'create']],
  'expenses.read': [[ExpensesController, 'findAll'], [ExpensesController, 'findOne'], [ExpensesController, 'getReceipt']],
  'expenses.write': [[ExpensesController, 'create'], [ExpensesController, 'remove']],
  'financial.reports': [[FinancialReportsController, 'getDashboard'], [FinancialReportsController, 'getExpenseLedger'], [FinancialReportsController, 'getIncomeExpenseStatement']],
  'dashboard.stats': [[ReportsController, 'getDashboardStats']],
};
/** Which features a user opens. A feature counts only when ALL of its handlers are open, and partial access fails loudly. */
const opened = (u: any): string[] =>
  Object.entries(FEATURES)
    .filter(([name, handlers]) => {
      const results = handlers.map(([c, m]) => allowed(u, c, m));
      if (results.some(Boolean) && !results.every(Boolean)) throw new Error(`${name}: partially open ${JSON.stringify(results)}`);
      return results.every(Boolean);
    })
    .map(([name]) => name);
const only = (permission: string) => user(10, role(`ONLY_${permission}`, [permission]));

/** Expected features per permission held alone; every other catalogue permission opens none of these. */
const EXPECTED: Record<string, string[]> = {
  VIEW_LEADS: ['leads.read'],
  MANAGE_LEADS: ['leads.write'],
  VIEW_PROPOSALS: ['proposals.read'],
  MANAGE_PROPOSALS: ['proposals.read', 'proposals.write', 'proposalTemplates.options'],
  MANAGE_PROPOSAL_TEMPLATES: ['proposalTemplates.options'],
  VIEW_INVOICES: ['invoices.read'],
  MANAGE_INVOICES: ['invoices.read', 'invoices.write'],
  VIEW_EXPENSES: ['expenses.read'],
  MANAGE_EXPENSES: ['expenses.read', 'expenses.write'],
  VIEW_FINANCIAL_REPORTS: ['financial.reports'],
  VIEW_DASHBOARD: ['dashboard.stats'],
};

describe('RBAC Phase 6.6: each permission opens only its own feature', () => {
  it('legacy alternatives are gone from the shared permission lists', () => {
    expect([...PROPOSAL_READ_PERMISSIONS]).toEqual(['VIEW_PROPOSALS', 'MANAGE_PROPOSALS']);
    expect([...PROPOSAL_WRITE_PERMISSIONS]).toEqual(['MANAGE_PROPOSALS']);
  });

  it.each(KNOWN_PERMISSIONS.map((p) => [p]))('%s alone opens exactly its expected features', (permission) => {
    expect(opened(only(permission))).toEqual(EXPECTED[permission] ?? []);
  });

  it('VIEW_LEADS alone: leads only, no proposals, proposal pickers, invoices or payments', () => {
    const u = only('VIEW_LEADS');
    expect(opened(u)).toEqual(['leads.read']);
    expect(allowed(u, LeadsController, 'proposalOptions')).toBe(false);
    expect(allowed(u, ProposalTemplatesController, 'options')).toBe(false);
  });

  it('VIEW_FINANCIAL_REPORTS alone: financial dashboard and reports, never the expense records list', () => {
    expect(allowed(only('VIEW_FINANCIAL_REPORTS'), ExpensesController, 'findAll')).toBe(false);
    expect(allowed(only('VIEW_FINANCIAL_REPORTS'), FinancialReportsController, 'getExpenseLedger')).toBe(true);
  });

  it('a custom role and a built-in role with the same permissions open the same features', () => {
    const perms = ['VIEW_LEADS', 'MANAGE_LEADS', 'VIEW_PROPOSALS', 'VIEW_DASHBOARD'];
    for (const name of ['SALES_MANAGER', 'SEO_MANAGER', 'ADMIN', 'DEAL_DESK']) {
      expect(opened(user(11, role(name, perms)))).toEqual(['leads.read', 'leads.write', 'proposals.read', 'dashboard.stats']);
    }
  });

  it('multi-role: the union of explicitly assigned permissions, nothing implied; removal and deleted roles take access away', () => {
    const leads = role('LEADS_DESK', ['VIEW_LEADS']);
    const proposals = role('PROPOSAL_DESK', ['MANAGE_PROPOSALS']);
    expect(opened(user(12, leads, [proposals]))).toEqual(['leads.read', 'proposals.read', 'proposals.write', 'proposalTemplates.options']);
    expect(getEffectiveAccess(user(12, leads, [proposals])).effective_permissions.sort()).toEqual(['MANAGE_PROPOSALS', 'VIEW_LEADS']);
    expect(opened(user(12, leads, [{ ...proposals, permissions: [] }]))).toEqual(['leads.read']);
    expect(opened(user(12, leads, [{ ...proposals, deleted_at: new Date('2026-12-01') }]))).toEqual(['leads.read']);
  });

  it('super admins keep every feature (system bypass)', () => {
    expect(opened(user(1, role('SUPER_ADMIN', [])))).toEqual(Object.keys(FEATURES));
  });

  it('CLIENT isolation: only @ClientAccess routes (own proposals/invoices lists and details, own dashboard stats)', () => {
    const client = user(40, role('CLIENT', ['VIEW_DASHBOARD', ...KNOWN_PERMISSIONS]), [], { client_id: 1 });
    expect(allowed(client, ProposalsController, 'findAll')).toBe(true);
    expect(allowed(client, InvoicesController, 'findAll')).toBe(true);
    expect(allowed(client, ReportsController, 'getDashboardStats')).toBe(true);
    for (const [c, m] of [...FEATURES['leads.read'], ...FEATURES['leads.write'], ...FEATURES['proposals.write'], ...FEATURES['invoices.write'],
      ...FEATURES['expenses.read'], ...FEATURES['financial.reports']]) {
      expect(allowed(client, c, m)).toBe(false);
    }
  });
});
