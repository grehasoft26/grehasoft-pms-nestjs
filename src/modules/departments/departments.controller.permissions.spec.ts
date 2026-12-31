import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PermissionsGuard } from '../../core/guards/permissions.guard';
import { PERMISSIONS_KEY } from '../../core/decorators/permissions.decorator';
import { DepartmentsController } from './departments.controller';

/**
 * RBAC Phase 3: department management uses MANAGE_DEPARTMENTS.
 * - create / update / delete: MANAGE_DEPARTMENTS only (MANAGE_USERS or MANAGE_SETTINGS alone no longer writes);
 * - list / details: MANAGE_DEPARTMENTS or MANAGE_USERS (the user forms' department picker).
 * Checked with the real PermissionsGuard and the controller's own decorators.
 */
const role = (permissions: string[], name = 'CUSTOM') => ({ id: 50, name, permissions, deleted_at: null });
const user = (permissions: string[], extra: Record<string, unknown> = {}) => ({ id: 9, is_superuser: false, role: role(permissions), ...extra });

const HANDLERS = ['findAll', 'findOne', 'create', 'update', 'remove'] as const;
type Handler = (typeof HANDLERS)[number];

const guard = new PermissionsGuard(new Reflector());
const allowed = (handler: Handler, u: any): boolean => {
  const ctx: any = {
    getHandler: () => (DepartmentsController.prototype as any)[handler],
    getClass: () => DepartmentsController,
    switchToHttp: () => ({ getRequest: () => ({ user: u }) }),
  };
  try {
    return guard.canActivate(ctx) === true;
  } catch (e) {
    if (e instanceof ForbiddenException) return false;
    throw e;
  }
};

describe('DepartmentsController permissions (MANAGE_DEPARTMENTS)', () => {
  it('declares the expected permissions on every route', () => {
    const meta = (h: Handler) => Reflect.getMetadata(PERMISSIONS_KEY, (DepartmentsController.prototype as any)[h]);
    expect(meta('findAll')).toEqual(['MANAGE_DEPARTMENTS', 'MANAGE_USERS']);
    expect(meta('findOne')).toEqual(['MANAGE_DEPARTMENTS', 'MANAGE_USERS']);
    for (const h of ['create', 'update', 'remove'] as const) expect(meta(h)).toEqual(['MANAGE_DEPARTMENTS']);
  });

  it('MANAGE_DEPARTMENTS may read and write departments', () => {
    for (const h of HANDLERS) expect(allowed(h, user(['MANAGE_DEPARTMENTS']))).toBe(true);
  });

  it('MANAGE_USERS may still list departments (user forms) but no longer write them', () => {
    const u = user(['MANAGE_USERS']);
    expect(allowed('findAll', u)).toBe(true);
    expect(allowed('findOne', u)).toBe(true);
    for (const h of ['create', 'update', 'remove'] as const) expect(allowed(h, u)).toBe(false);
  });

  it('MANAGE_SETTINGS alone grants no department access', () => {
    for (const h of HANDLERS) expect(allowed(h, user(['MANAGE_SETTINGS']))).toBe(false);
  });

  it('no permission grants nothing; super admins keep full access', () => {
    for (const h of HANDLERS) {
      expect(allowed(h, user([]))).toBe(false);
      expect(allowed(h, user([], { is_superuser: true }))).toBe(true);
    }
  });

  it('a secondary role that grants MANAGE_DEPARTMENTS counts (multi-role)', () => {
    const primary = role(['VIEW_TASKS'], 'TEAM_MEMBER');
    const secondary = { ...role(['MANAGE_DEPARTMENTS'], 'DEPT_ADMIN'), id: 51 };
    const multi = user([], { role: primary, roles: [primary, secondary] });
    expect(allowed('create', multi)).toBe(true);
  });
});
