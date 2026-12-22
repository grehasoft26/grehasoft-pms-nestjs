import { ForbiddenException } from '@nestjs/common';
import { UsersService } from './users.service';
import { userRolesCreateInput, userRolesReplaceInput } from '../../core/utils/user-roles.util';

/**
 * Multi-role Phase 1: users.role_id (primary role) and user_roles are written in the SAME Prisma
 * call, so they cannot drift apart. user_roles is not read for authorization yet.
 */
describe('user_roles dual-write (Phase 1)', () => {
  const ROLES: Record<number, any> = {
    2: { id: 2, name: 'ADMIN', permissions: ['MANAGE_USERS'], deleted_at: null },
    3: { id: 3, name: 'PROJECT_MANAGER', permissions: ['MANAGE_PROJECTS'], deleted_at: null },
    4: { id: 4, name: 'TEAM_MEMBER', permissions: ['VIEW_TASKS'], deleted_at: null },
  };
  const superUser = { id: 99, is_superuser: true, role: null };
  // Non-super manager: may assign TEAM_MEMBER and PROJECT_MANAGER (holds their permissions), never ADMIN
  const manager = {
    id: 98,
    is_superuser: false,
    role: { id: 7, name: 'USER_MANAGERS', permissions: ['MANAGE_USERS', 'MANAGE_PROJECTS', 'VIEW_TASKS'], deleted_at: null },
  };

  let prisma: any;
  let service: UsersService;

  beforeEach(() => {
    prisma = {
      role: {
        findFirst: jest.fn(async ({ where }: any) => {
          const id = where.id ?? where.OR?.[0]?.id;
          const r = ROLES[id];
          return r && !r.deleted_at ? r : null;
        }),
      },
      user: {
        findFirst: jest.fn(async () => ({ id: 5, role_id: 4, role: ROLES[4], is_superuser: false, deleted_at: null, username: 'm', email: 'm@x.test' })),
        create: jest.fn(async ({ data }: any) => ({ id: 50, ...data, role: ROLES[data.role_id] ?? null })),
        update: jest.fn(async ({ data }: any) => ({ id: 5, ...data, role: ROLES[data.role_id] ?? null })),
        // Employee Code serial lookup (no codes issued yet)
        findMany: jest.fn(async () => []),
      },
      employee: { upsert: jest.fn(), findUnique: jest.fn(async () => null) },
    };
    service = new UsersService(prisma);
  });

  const createData = () => prisma.user.create.mock.calls[0][0].data;
  const updateData = () => prisma.user.update.mock.calls[0][0].data;

  describe('helpers', () => {
    it('create: one row for the primary role, nothing without a role', () => {
      expect(userRolesCreateInput(3)).toEqual({ create: [{ role_id: 3 }] });
      expect(userRolesCreateInput(null)).toBeUndefined();
      expect(userRolesCreateInput(undefined)).toBeUndefined();
    });

    it('replace: all rows replaced by the new primary role; clearing removes every row', () => {
      expect(userRolesReplaceInput(4)).toEqual({ deleteMany: {}, create: [{ role_id: 4 }] });
      expect(userRolesReplaceInput(null)).toEqual({ deleteMany: {} });
    });
  });

  describe('create', () => {
    it('writes role_id and the matching user_roles row in the same create call', async () => {
      await service.create(superUser, { username: 'n', email: 'n@x.test', password: 'Secret@123', joining_date: '2026-01-15', role: 3 });
      expect(prisma.user.create).toHaveBeenCalledTimes(1);
      expect(createData()).toMatchObject({ role_id: 3, user_roles: { create: [{ role_id: 3 }] } });
    });

    it('a user created without a role gets no user_roles row', async () => {
      await service.create(superUser, { username: 'n', email: 'n@x.test', password: 'Secret@123', joining_date: '2026-01-15' });
      expect(createData().role_id).toBeNull();
      expect(createData().user_roles).toBeUndefined();
    });

    it('a refused role assignment creates nothing (no user, no user_roles)', async () => {
      await expect(service.create(manager, { username: 'n', email: 'n@x.test', password: 'Secret@123', joining_date: '2026-01-15', role: 2 })).rejects.toThrow(ForbiddenException);
      expect(prisma.user.create).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    it('a role change replaces user_roles in the same update call', async () => {
      await service.update(superUser, 5, { role: 3 });
      expect(prisma.user.update).toHaveBeenCalledTimes(1);
      expect(updateData()).toMatchObject({ role_id: 3, user_roles: { deleteMany: {}, create: [{ role_id: 3 }] } });
    });

    it('clearing the role removes every user_roles row', async () => {
      await service.update(superUser, 5, { role: null });
      expect(updateData()).toMatchObject({ role_id: null, user_roles: { deleteMany: {} } });
      expect(updateData().user_roles.create).toBeUndefined();
    });

    it('re-sending the current role touches neither role_id nor user_roles', async () => {
      await service.update(superUser, 5, { role: 4, name: 'Renamed' });
      expect(updateData()).toEqual({ name: 'Renamed' });
    });

    it('an update without a role field never touches user_roles', async () => {
      await service.update(superUser, 5, { name: 'Renamed', position: 'Dev' });
      expect(updateData().user_roles).toBeUndefined();
      expect(updateData().role_id).toBeUndefined();
    });

    it('a refused role change writes nothing at all', async () => {
      await expect(service.update(manager, 5, { role: 2 })).rejects.toThrow(ForbiddenException);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });
  });
});
