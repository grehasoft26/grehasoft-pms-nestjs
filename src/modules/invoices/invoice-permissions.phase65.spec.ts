import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PermissionsGuard } from '../../core/guards/permissions.guard';
import { INVOICE_READ_PERMISSIONS, INVOICE_WRITE_PERMISSIONS } from '../../core/utils/permission-catalog';
import { attachActiveRoles, getEffectiveAccess } from '../../core/utils/role-access.util';
import { FinancialReportsController } from '../financial-reports/financial-reports.controller';
import { InvoicePaymentsController } from './invoice-payments.controller';
import { InvoicesController } from './invoices.controller';
import { InvoicesService } from './invoices.service';

/**
 * RBAC Phase 6.5: invoice and payment reads need an explicitly assigned VIEW_INVOICES or MANAGE_INVOICES.
 * The legacy VIEW_LEADS → invoice read implication is retired; no permission implies another.
 * - VIEW_INVOICES: every invoice/payment read (list, details, analytics, next number, PDF, payments, receipts).
 * - MANAGE_INVOICES: the same reads plus every write (unchanged).
 * - VIEW_FINANCIAL_REPORTS: the financial dashboard and reports only (unchanged), no invoice list.
 * - VIEW_LEADS: leads only.
 * The real PermissionsGuard runs with the controllers' metadata.
 */
const guard = new PermissionsGuard(new Reflector());
const allowed = (user: any, controller: any, method: string) => {
  if (typeof controller.prototype[method] !== 'function') throw new Error(`${controller.name}.${method} does not exist`);
  const ctx: any = { getHandler: () => controller.prototype[method], getClass: () => controller, switchToHttp: () => ({ getRequest: () => ({ user }) }) };
  try {
    return guard.canActivate(ctx) === true;
  } catch (e) {
    if (e instanceof ForbiddenException) return false;
    throw e;
  }
};
let nextRoleId = 500;
const role = (name: string, permissions: string[], extra: any = {}) => ({ id: nextRoleId++, name, permissions, deleted_at: null, ...extra });
const user = (id: number, primary: any, secondary: any[] = [], extra: any = {}) =>
  attachActiveRoles({ id, role: primary, role_id: primary?.id, user_roles: secondary.map((r) => ({ role: r })), is_superuser: false, ...extra });

const READS: [any, string][] = [
  [InvoicesController, 'findAll'],
  [InvoicesController, 'findOne'],
  [InvoicesController, 'getAnalytics'],
  [InvoicesController, 'nextNumber'],
  [InvoicesController, 'downloadPdf'],
  [InvoicePaymentsController, 'findAll'],
  [InvoicePaymentsController, 'findOne'],
  [InvoicePaymentsController, 'downloadReceipt'],
  // (The duplicate ReportsController GET /invoices/analytics was removed in RBAC Phase 6.7.)
];
const WRITES: [any, string][] = [
  [InvoicesController, 'create'],
  [InvoicesController, 'updatePut'],
  [InvoicesController, 'update'],
  [InvoicesController, 'remove'],
  [InvoicesController, 'sendEmail'],
  [InvoicesController, 'getSecureLink'],
  [InvoicesController, 'previewPdf'],
  [InvoicePaymentsController, 'create'],
  [InvoicePaymentsController, 'update'],
  [InvoicePaymentsController, 'remove'],
  [InvoicePaymentsController, 'sendEmail'],
  [InvoicePaymentsController, 'getSecureLink'],
];
const FINANCIAL: [any, string][] = [
  [FinancialReportsController, 'getDashboard'],
  [FinancialReportsController, 'getIncomeExpenseStatement'],
  [FinancialReportsController, 'getFinancialYearSummary'],
];
const reads = (u: any) => READS.map(([c, m]) => allowed(u, c, m));
const writes = (u: any) => WRITES.map(([c, m]) => allowed(u, c, m));
const financial = (u: any) => FINANCIAL.map(([c, m]) => allowed(u, c, m));
const all = (n: number, v: boolean) => Array(n).fill(v);

describe('RBAC Phase 6.5: invoice access needs explicit invoice permissions', () => {
  it('the read list no longer contains VIEW_LEADS; writes stay MANAGE_INVOICES only', () => {
    expect([...INVOICE_READ_PERMISSIONS]).toEqual(['MANAGE_INVOICES', 'VIEW_INVOICES']);
    expect([...INVOICE_WRITE_PERMISSIONS]).toEqual(['MANAGE_INVOICES']);
  });

  it('VIEW_LEADS alone: no invoice or payment route at all (leads routes unaffected elsewhere)', () => {
    const u = user(10, role('LEADS_ONLY', ['VIEW_LEADS', 'MANAGE_LEADS']));
    expect(reads(u)).toEqual(all(READS.length, false));
    expect(writes(u)).toEqual(all(WRITES.length, false));
    expect(financial(u)).toEqual(all(FINANCIAL.length, false));
  });

  it('VIEW_INVOICES: every invoice and payment read; no write; no financial reports', () => {
    const u = user(11, role('BILLING', ['VIEW_INVOICES']));
    expect(reads(u)).toEqual(all(READS.length, true));
    expect(writes(u)).toEqual(all(WRITES.length, false));
    expect(financial(u)).toEqual(all(FINANCIAL.length, false));
  });

  it('MANAGE_INVOICES: every read and every write (unchanged)', () => {
    const u = user(12, role('INVOICE_MANAGER', ['MANAGE_INVOICES']));
    expect(reads(u)).toEqual(all(READS.length, true));
    expect(writes(u)).toEqual(all(WRITES.length, true));
  });

  it('VIEW_FINANCIAL_REPORTS alone: financial dashboard and reports, but no invoice list, details or payments', () => {
    const u = user(13, role('FINANCE', ['VIEW_FINANCIAL_REPORTS']));
    expect(financial(u)).toEqual(all(FINANCIAL.length, true));
    expect(reads(u)).toEqual(all(READS.length, false));
    expect(writes(u)).toEqual(all(WRITES.length, false));
  });

  it('SEO_MANAGER-like role with VIEW_LEADS but without VIEW_INVOICES: no invoices; once VIEW_INVOICES is assigned: read-only', () => {
    const seoPerms = ['VIEW_DASHBOARD', 'VIEW_CLIENTS', 'VIEW_SEO_DASHBOARD', 'MANAGE_PROPOSALS', 'VIEW_PROPOSALS', 'VIEW_LEADS', 'MANAGE_LEADS', 'MANAGE_CLIENTS'];
    expect(reads(user(14, role('SEO_MANAGER', seoPerms)))).toEqual(all(READS.length, false));
    const granted = user(14, role('SEO_MANAGER', [...seoPerms, 'VIEW_INVOICES']));
    expect(reads(granted)).toEqual(all(READS.length, true));
    expect(writes(granted)).toEqual(all(WRITES.length, false));
  });

  it('custom roles behave by their explicit permissions only, identically to built-in names', () => {
    for (const name of ['ACCOUNTS_DESK', 'ADMIN', 'SALES_MANAGER']) {
      expect(reads(user(15, role(name, ['VIEW_INVOICES'])))).toEqual(all(READS.length, true));
      expect(reads(user(15, role(name, ['VIEW_LEADS'])))).toEqual(all(READS.length, false));
    }
  });

  it('multi-role: the union of active roles counts; deleted roles and removed permissions do not', () => {
    const leads = role('LEADS', ['VIEW_LEADS']);
    const billing = role('BILLING2', ['VIEW_INVOICES']);
    expect(reads(user(16, leads, [billing]))).toEqual(all(READS.length, true));
    expect(reads(user(16, billing, [leads]))).toEqual(all(READS.length, true));
    expect(reads(user(16, leads, [{ ...billing, deleted_at: new Date('2026-12-01') }]))).toEqual(all(READS.length, false));
    expect(reads(user(16, leads, [{ ...billing, permissions: [] }]))).toEqual(all(READS.length, false));
    const eff = getEffectiveAccess(user(16, leads, [billing])).effective_permissions;
    expect(eff.sort()).toEqual(['VIEW_INVOICES', 'VIEW_LEADS']); // no implied permission is added
    expect(getEffectiveAccess(user(17, leads)).effective_permissions).toEqual(['VIEW_LEADS']);
  });

  it('super admins keep every invoice route (system bypass)', () => {
    for (const u of [user(1, role('SUPER_ADMIN', [])), user(2, null, [], { is_superuser: true })]) {
      expect(reads(u)).toEqual(all(READS.length, true));
      expect(writes(u)).toEqual(all(WRITES.length, true));
    }
  });

  it('CLIENT isolation: only the @ClientAccess invoice reads (list, details, PDF); never payments, analytics or writes', () => {
    const client = user(40, role('CLIENT', ['VIEW_DASHBOARD', 'VIEW_INVOICES', 'VIEW_LEADS']), [], { client_id: 1 });
    const result = Object.fromEntries(READS.map(([c, m]) => [`${c.name}.${m}`, allowed(client, c, m)]));
    expect(result).toEqual({
      'InvoicesController.findAll': true,
      'InvoicesController.findOne': true,
      'InvoicesController.getAnalytics': false,
      'InvoicesController.nextNumber': false,
      'InvoicesController.downloadPdf': true,
      'InvoicePaymentsController.findAll': false,
      'InvoicePaymentsController.findOne': false,
      'InvoicePaymentsController.downloadReceipt': false,
    });
    expect(writes(client)).toEqual(all(WRITES.length, false));
  });

  it('CLIENT invoice list stays scoped to the client account (service level, unchanged)', async () => {
    const findMany = jest.fn(async () => []);
    const prisma: any = {
      client: { findFirst: jest.fn(async () => ({ id: 77 })) },
      invoice: { findMany, count: jest.fn(async () => 0) },
    };
    const svc = new InvoicesService(prisma, {} as any, {} as any, { get: () => undefined } as any);
    await svc.findAll(user(40, role('CLIENT', ['VIEW_DASHBOARD']), [], { client_id: 77 }), { all: 'true', client: '5' });
    expect((findMany.mock.calls[0] as any)[0].where.client_id).toBe(77);
  });
});
