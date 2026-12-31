import { Test } from '@nestjs/testing';
import { CanActivate, ExecutionContext, INestApplication, RequestMethod, UnauthorizedException } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import * as request from 'supertest';
import { ExpenseCategoriesController } from './expense-categories.controller';
import { ExpensesService } from './expenses.service';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { attachActiveRoles } from '../../core/utils/role-access.util';

/**
 * Expense Categories over HTTP, with the real controller, the real PermissionsGuard and the real ExpensesService
 * category methods on an in-memory Prisma fake:
 * - PATCH /expense-categories/:id (what the frontend sends, services/expensesApi.ts) is registered and updates the
 *   category; previously the stacked @Put/@Patch registered PUT only and PATCH returned 404. PUT still works.
 * - Reads: VIEW_EXPENSES or MANAGE_EXPENSES; create/update/delete: MANAGE_EXPENSES; MANAGE_SETTINGS grants nothing.
 */
const role = (name: string, permissions: string[]) => ({ id: name.length, name, permissions, deleted_at: null });
const staff = (id: number, permissions: string[]) => attachActiveRoles({ id, role: role(`CUSTOM_${id}`, permissions), is_superuser: false });
const USERS: Record<string, any> = {
  super: attachActiveRoles({ id: 1, role: role('SUPER_ADMIN', []), is_superuser: false }),
  manageExpenses: staff(2, ['MANAGE_EXPENSES']),
  viewExpenses: staff(3, ['VIEW_EXPENSES']),
  settings: staff(4, ['MANAGE_SETTINGS']),
  none: staff(5, ['VIEW_DASHBOARD']),
  client: { ...attachActiveRoles({ id: 6, role: role('CLIENT', ['VIEW_DASHBOARD', 'MANAGE_EXPENSES']), is_superuser: false }), client_id: 1 },
};

class TestAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const user = USERS[req.headers['x-test-user']];
    if (!user) throw new UnauthorizedException();
    req.user = user;
    return true;
  }
}

/** In-memory expenseCategory table with just what the category methods use. */
const fakePrisma = () => {
  const rows: any[] = [
    { id: 1, name: 'Travel', description: 'Trips', is_active: true, deleted_at: null },
    { id: 2, name: 'Old', description: '', is_active: true, deleted_at: new Date('2026-01-01') },
  ];
  const prisma: any = {
    rows,
    expenseCategory: {
      findUnique: jest.fn(async ({ where, include }: any) => {
        const row = rows.find((r) => (where.id !== undefined ? r.id === where.id : r.name === where.name));
        return row ? { ...row, ...(include?.expenses ? { expenses: [] } : {}) } : null;
      }),
      findMany: jest.fn(async () => rows.filter((r) => !r.deleted_at)),
      // onModuleInit seeds the default categories with upsert; a no-op here (in memory, nothing persisted)
      upsert: jest.fn(async () => ({})),
      update: jest.fn(async ({ where, data }: any) => Object.assign(rows.find((r) => r.id === where.id), data)),
      create: jest.fn(async ({ data }: any) => {
        const row = { id: rows.length + 1, deleted_at: null, ...data };
        rows.push(row);
        return row;
      }),
    },
  };
  return prisma;
};

describe('Expense Categories HTTP (PATCH registration and permissions)', () => {
  let app: INestApplication;
  let prisma: any;

  beforeEach(async () => {
    prisma = fakePrisma();
    const moduleRef = await Test.createTestingModule({
      controllers: [ExpenseCategoriesController],
      providers: [{ provide: ExpensesService, useFactory: () => new ExpensesService(prisma) }],
    })
      .overrideGuard(JwtAuthGuard)
      .useClass(TestAuthGuard)
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });
  afterEach(async () => app.close());

  const send = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, who: string, body: object = {}) =>
    (request(app.getHttpServer()) as any)[method](url).set('x-test-user', who).send(body);

  it('PUT and PATCH are registered as separate handlers on the same URL', () => {
    const proto = ExpenseCategoriesController.prototype as any;
    expect(Reflect.getMetadata(METHOD_METADATA, proto.update)).toBe(RequestMethod.PUT);
    expect(Reflect.getMetadata(METHOD_METADATA, proto.partialUpdate)).toBe(RequestMethod.PATCH);
    expect(Reflect.getMetadata(PATH_METADATA, proto.update)).toEqual([':id', ':id/']);
    expect(Reflect.getMetadata(PATH_METADATA, proto.partialUpdate)).toEqual([':id', ':id/']);
  });

  it('PATCH with MANAGE_EXPENSES updates the category and returns the updated values (the frontend request)', async () => {
    const res = await send('patch', '/api/v1/expense-categories/1', 'manageExpenses', { name: '  Travel & Stay ', description: 'Trips and hotels', is_active: false });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: 1, name: 'Travel & Stay', description: 'Trips and hotels', is_active: false, deleted_at: null });
    expect(prisma.rows[0]).toMatchObject({ name: 'Travel & Stay', description: 'Trips and hotels', is_active: false });
  });

  it('PATCH is partial: omitted fields keep their values (unchanged service logic); trailing slash works', async () => {
    const res = await send('patch', '/api/v1/expense-categories/1/', 'manageExpenses', { is_active: false });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: 1, name: 'Travel', description: 'Trips', is_active: false });
  });

  it('PUT keeps working exactly as before (compatibility)', async () => {
    const res = await send('put', '/api/v1/expense-categories/1', 'manageExpenses', { name: 'Travel', description: 'Updated' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: 1, name: 'Travel', description: 'Updated', is_active: true });
  });

  it('nonexistent or deleted category: the existing 404 for PATCH and PUT', async () => {
    for (const method of ['patch', 'put'] as const) {
      for (const id of [999, 2]) {
        const res = await send(method, `/api/v1/expense-categories/${id}`, 'manageExpenses', { name: 'X' });
        expect({ method, id, status: res.status, message: res.body.message }).toEqual({ method, id, status: 404, message: 'Expense category not found.' });
      }
    }
    expect(prisma.expenseCategory.update).not.toHaveBeenCalled();
  });

  it('invalid id: the existing ParseIntPipe 400 (no other body validation exists on this route, as before)', async () => {
    for (const method of ['patch', 'put'] as const) {
      const res = await send(method, '/api/v1/expense-categories/abc', 'manageExpenses', { name: 'X' });
      expect(res.status).toBe(400);
    }
    expect(prisma.expenseCategory.update).not.toHaveBeenCalled();
  });

  it('PATCH and PUT without MANAGE_EXPENSES: 403 and nothing changes (VIEW_EXPENSES, MANAGE_SETTINGS, none, CLIENT)', async () => {
    for (const who of ['viewExpenses', 'settings', 'none', 'client']) {
      for (const method of ['patch', 'put'] as const) {
        const res = await send(method, '/api/v1/expense-categories/1', who, { name: 'Hijack' });
        expect({ who, method, status: res.status }).toEqual({ who, method, status: 403 });
      }
    }
    expect(prisma.rows[0].name).toBe('Travel');
    expect(prisma.expenseCategory.findUnique).not.toHaveBeenCalled();
  });

  it('permissions of every category route', async () => {
    const routes: [('get' | 'post' | 'put' | 'patch' | 'delete'), string, string[]][] = [
      ['get', '/api/v1/expense-categories', ['super', 'manageExpenses', 'viewExpenses']],
      ['post', '/api/v1/expense-categories', ['super', 'manageExpenses']],
      ['put', '/api/v1/expense-categories/1', ['super', 'manageExpenses']],
      ['patch', '/api/v1/expense-categories/1', ['super', 'manageExpenses']],
      ['delete', '/api/v1/expense-categories/1', ['super', 'manageExpenses']],
    ];
    for (const [method, url, allowed] of routes) {
      for (const who of Object.keys(USERS)) {
        prisma.rows[0].deleted_at = null; // a previous allowed DELETE soft-deletes it
        const body = method === 'post' ? { name: `New ${who} ${method}` } : { name: 'Travel' };
        const res = await send(method, url, who, body);
        const ok = res.status >= 200 && res.status < 300;
        expect({ route: `${method} ${url}`, who, ok, status: ok ? 'ok' : res.status }).toEqual({ route: `${method} ${url}`, who, ok: allowed.includes(who), status: allowed.includes(who) ? 'ok' : 403 });
      }
    }
  });
});
