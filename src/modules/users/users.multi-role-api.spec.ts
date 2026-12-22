import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { UsersService } from './users.service';
import { formatUserResponse } from './user.serializer';
import { USER_ROLES_INCLUDE } from '../../core/utils/role-access.util';

/**
 * Multi-role Phase 4: the users API accepts `roles` + `primary_role` next to the single `role`
 * field, validates every role and their combination, writes users.role_id and user_roles in one
 * call, and returns roles / role_names / union role_permissions.
 */
const role = (id: number, name: string, permissions: unknown[], deleted = false) => ({
  id,
  name,
  permissions,
  deleted_at: deleted ? new Date('2026-01-01') : null,
});

const ROLES: Record<number, any> = {
  1: role(1, 'SUPER_ADMIN', ['MANAGE_USERS']),
  2: role(2, 'ADMIN', ['MANAGE_USERS', 'MANAGE_ROLES']),
  3: role(3, 'PROJECT_MANAGER', ['MANAGE_PROJECTS', 'VIEW_TASKS']),
  4: role(4, 'TEAM_MEMBER', ['VIEW_TASKS']),
  5: role(5, 'SALES_MANAGER', ['MANAGE_LEADS', 'VIEW_LEADS']),
  6: role(6, 'SALES_EXECUTIVE', ['VIEW_LEADS']),
  7: role(7, 'CLIENT', ['VIEW_CLIENT_PORTAL']),
  8: role(8, 'SEO_MANAGER', ['MANAGE_SEO']),
  9: role(9, 'VAULT_KEEPER', ['REVEAL_CREDENTIALS']),
  10: role(10, 'ZZ_DELETED', ['VIEW_TASKS'], true),
  11: role(11, 'FINANCE', ['MANAGE_INVOICES']),
};

/** A requester as JwtStrategy attaches it: primary role plus every active role. */
const requester = (id: number, primary: any, ...others: any[]) => ({
  id,
  is_superuser: false,
  role: primary,
  roles: [primary, ...others].filter((r) => r && !r.deleted_at),
});
const superUser = { id: 99, is_superuser: true, role: null, roles: [] };
const USER_MANAGERS = role(20, 'USER_MANAGERS', ['MANAGE_USERS', 'MANAGE_PROJECTS', 'VIEW_TASKS', 'VIEW_LEADS']);
const manager = requester(98, USER_MANAGERS);

/** A target user as UsersService loads it (role + raw user_roles rows). */
const target = (primaryId: number | null, extraIds: number[] = [], over: Record<string, unknown> = {}) => ({
  id: 5,
  username: 'target',
  email: 'target@x.test',
  is_superuser: false,
  is_active: true,
  status: 'active',
  deleted_at: null,
  department_id: null,
  client_id: null,
  role_id: primaryId,
  role: primaryId ? ROLES[primaryId] : null,
  user_roles: primaryId ? [primaryId, ...extraIds].map((id) => ({ role_id: id, role: ROLES[id] })) : [],
  ...over,
});

describe('users API multi-role assignment (Phase 4)', () => {
  let prisma: any;
  let service: UsersService;
  let current: any;

  beforeEach(() => {
    current = target(4);
    prisma = {
      role: {
        findFirst: jest.fn(async ({ where }: any) => {
          const id = Number(where.id ?? where.OR?.[0]?.id);
          const byName = where.OR?.[1]?.name;
          const r = ROLES[id] ?? Object.values(ROLES).find((x: any) => x.name === byName);
          return r && !r.deleted_at ? r : null;
        }),
        findMany: jest.fn(async ({ where }: any) => where.id.in.map((id: number) => ROLES[id]).filter(Boolean)),
      },
      user: {
        findFirst: jest.fn(async () => current),
        findMany: jest.fn(async () => []),
        count: jest.fn(async () => 0),
        create: jest.fn(async ({ data }: any) => ({ id: 50, ...data, role: ROLES[data.role_id] ?? null })),
        update: jest.fn(async ({ data }: any) => ({ ...current, ...data, role: ROLES[data.role_id ?? current.role_id] ?? null })),
      },
      employee: { upsert: jest.fn(), findUnique: jest.fn(async () => null), findMany: jest.fn(async () => []) },
    };
    service = new UsersService(prisma);
  });

  // joining_date: required for staff since Employee Codes (GS-YY-NNN from the joining year)
  const newUser = (extra: Record<string, unknown>) => ({ username: 'n', email: 'n@x.test', password: 'Secret@123', joining_date: '2026-01-15', ...extra });
  const createData = () => prisma.user.create.mock.calls[0][0].data;
  const updateData = () => prisma.user.update.mock.calls[0][0].data;
  const rejection = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e: any) {
      return { type: e.constructor, body: e.getResponse() };
    }
    throw new Error('expected a rejection');
  };
  const expectNothingWritten = () => {
    expect(prisma.user.create).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
  };

  describe('request format', () => {
    it.each([
      ['role + roles', { role: 3, roles: [3] }],
      ['role + primary_role', { role: 3, primary_role: 3 }],
      ['role: null + roles', { role: null, roles: [3] }],
    ])('rejects an ambiguous payload (%s) on create and update', async (_label, payload) => {
      for (const call of [() => service.create(superUser, newUser(payload)), () => service.update(superUser, 5, payload)]) {
        const r = await rejection(call());
        expect(r.type).toBe(BadRequestException);
        expect(r.body).toEqual({ roles: 'Send either role, or roles with primary_role, not both.' });
      }
      expectNothingWritten();
    });

    it.each([
      ['primary_role without roles', { primary_role: 3 }, { roles: 'roles must be a list of role IDs.' }],
      ['roles not a list', { roles: 3 }, { roles: 'roles must be a list of role IDs.' }],
      ['an empty role list', { roles: [] }, { roles: 'Assign at least one role.' }],
      ['a non-numeric id', { roles: ['abc'] }, { roles: 'Every role must be a valid role ID.' }],
      ['id 0', { roles: [0] }, { roles: 'Every role must be a valid role ID.' }],
      ['a negative id', { roles: [-3] }, { roles: 'Every role must be a valid role ID.' }],
      ['a fractional id', { roles: [3.5] }, { roles: 'Every role must be a valid role ID.' }],
      ['null in the list', { roles: [3, null] }, { roles: 'Every role must be a valid role ID.' }],
      ['a duplicate id', { roles: [3, 4, 3], primary_role: 3 }, { roles: 'Each role can be assigned only once (repeated: 3).' }],
      ['a duplicate given as number and string', { roles: [3, '3'], primary_role: 3 }, { roles: 'Each role can be assigned only once (repeated: 3).' }],
      ['several roles without primary_role', { roles: [3, 4] }, { primary_role: 'Choose the primary role when assigning more than one role.' }],
      ['an invalid primary_role', { roles: [3, 4], primary_role: 'x' }, { primary_role: 'Invalid primary role.' }],
      ['a primary_role outside the list', { roles: [3, 4], primary_role: 5 }, { primary_role: 'The primary role must be one of the assigned roles.' }],
    ])('rejects %s with 400 before touching the database', async (_label, payload, body) => {
      const r = await rejection(service.create(superUser, newUser(payload)));
      expect(r).toEqual({ type: BadRequestException, body });
      const u = await rejection(service.update(superUser, 5, payload));
      expect(u).toEqual({ type: BadRequestException, body });
      expect(prisma.role.findMany).not.toHaveBeenCalled();
      expectNothingWritten();
    });

    it('rejects roles that do not exist or are deleted, naming them', async () => {
      const r = await rejection(service.create(superUser, newUser({ roles: [3, 10, 404], primary_role: 3 })));
      expect(r).toEqual({ type: BadRequestException, body: { roles: 'Role not found or has been deleted: 10, 404.' } });
      expectNothingWritten();
    });

    it('a deleted role cannot be the primary role either', async () => {
      const r = await rejection(service.create(superUser, newUser({ roles: [10] })));
      expect(r.body).toEqual({ roles: 'Role not found or has been deleted: 10.' });
    });

    it('accepts numeric strings (form encodings) and a single role without primary_role', async () => {
      await service.create(superUser, newUser({ roles: ['3', '4'], primary_role: '4' }));
      expect(createData()).toMatchObject({ role_id: 4, user_roles: { create: [{ role_id: 4 }, { role_id: 3 }] } });
      prisma.user.create.mockClear();
      await service.create(superUser, newUser({ roles: [6] }));
      expect(createData()).toMatchObject({ role_id: 6, user_roles: { create: [{ role_id: 6 }] } });
    });
  });

  describe('CLIENT exclusivity and client links', () => {
    it('CLIENT cannot be combined with another role (create and update, as primary or secondary)', async () => {
      for (const payload of [{ roles: [7, 4], primary_role: 7 }, { roles: [4, 7], primary_role: 4 }]) {
        const c = await rejection(service.create(superUser, newUser(payload)));
        expect(c).toEqual({ type: BadRequestException, body: { roles: 'The CLIENT role cannot be combined with other roles.' } });
        const u = await rejection(service.update(superUser, 5, payload));
        expect(u.body).toEqual({ roles: 'The CLIENT role cannot be combined with other roles.' });
      }
      expectNothingWritten();
    });

    it('CLIENT alone is accepted, with a client link', async () => {
      await service.create(superUser, newUser({ roles: [7], client: 12 }));
      expect(createData()).toMatchObject({ role_id: 7, client_id: 12, user_roles: { create: [{ role_id: 7 }] } });
    });

    it('a client link is refused for a non-CLIENT assignment (both formats)', async () => {
      const body = { client: 'Only a user whose only role is CLIENT can be linked to a client.' };
      expect((await rejection(service.create(superUser, newUser({ roles: [4], client: 12 })))).body).toEqual(body);
      expect((await rejection(service.create(superUser, newUser({ role: 4, client: 12 })))).body).toEqual(body);
      expect((await rejection(service.create(superUser, newUser({ client: 12 })))).body).toEqual(body);
      expect((await rejection(service.update(superUser, 5, { client: 12 })))).toEqual({ type: BadRequestException, body });
      expectNothingWritten();
    });

    it('an empty client value is not a link', async () => {
      await service.create(superUser, newUser({ roles: [4], client: '' }));
      expect(createData().client_id).toBeNull();
    });

    it('changing the roles of a linked CLIENT user to staff roles requires clearing the link', async () => {
      // joining_date: becoming staff needs one (Employee Code)
      current = target(7, [], { client_id: 12, joining_date: new Date('2026-01-15') });
      const r = await rejection(service.update(superUser, 5, { roles: [4] }));
      expect(r.body).toEqual({ client: 'Only a user whose only role is CLIENT can be linked to a client.' });
      expect((await rejection(service.update(superUser, 5, { role: 4 }))).type).toBe(BadRequestException);
      expectNothingWritten();

      await service.update(superUser, 5, { roles: [4], client: null });
      expect(updateData()).toMatchObject({ role_id: 4, client_id: null, user_roles: { deleteMany: {}, create: [{ role_id: 4 }] } });
    });

    it('a linked CLIENT user can still be edited and re-linked', async () => {
      current = target(7, [], { client_id: 12 });
      await service.update(superUser, 5, { role: 7, client: 13, name: 'Renamed' });
      expect(updateData()).toEqual({ name: 'Renamed', client_id: 13 });
    });
  });

  describe('create and update (multi-role format)', () => {
    it('create writes role_id and every user_roles row in one create call, primary first', async () => {
      await service.create(superUser, newUser({ roles: [4, 3], primary_role: 3 }));
      expect(prisma.user.create).toHaveBeenCalledTimes(1);
      expect(createData()).toMatchObject({ role_id: 3, user_roles: { create: [{ role_id: 3 }, { role_id: 4 }] } });
    });

    it('update replaces role_id and every user_roles row in one update call', async () => {
      await service.update(superUser, 5, { roles: [5, 8], primary_role: 8 });
      expect(prisma.user.update).toHaveBeenCalledTimes(1);
      expect(updateData()).toMatchObject({ role_id: 8, user_roles: { deleteMany: {}, create: [{ role_id: 8 }, { role_id: 5 }] } });
    });

    it('re-sending the same roles (any order) changes nothing; a new primary alone is a change', async () => {
      current = target(3, [4]);
      await service.update(manager, 5, { roles: [4, 3], primary_role: 3, name: 'Renamed' });
      expect(updateData()).toEqual({ name: 'Renamed' });

      prisma.user.update.mockClear();
      await service.update(superUser, 5, { roles: [3, 4], primary_role: 4 });
      expect(updateData()).toMatchObject({ role_id: 4, user_roles: { deleteMany: {}, create: [{ role_id: 4 }, { role_id: 3 }] } });
    });

    it('removing secondary roles down to one role works', async () => {
      current = target(3, [4]);
      await service.update(superUser, 5, { roles: [3] });
      expect(updateData()).toMatchObject({ role_id: 3, user_roles: { deleteMany: {}, create: [{ role_id: 3 }] } });
    });

    it('a stale deleted row makes the same active roles a change (the deleted row is dropped)', async () => {
      current = target(3, [10]);
      await service.update(superUser, 5, { roles: [3] });
      expect(updateData()).toMatchObject({ user_roles: { deleteMany: {}, create: [{ role_id: 3 }] } });
    });
  });

  describe('single-role format compatibility', () => {
    it('create by id and by name still writes one role', async () => {
      await service.create(superUser, newUser({ role: 3 }));
      expect(createData()).toMatchObject({ role_id: 3, user_roles: { create: [{ role_id: 3 }] } });
      prisma.user.create.mockClear();
      await service.create(superUser, newUser({ role: 'SALES_EXECUTIVE' }));
      expect(createData()).toMatchObject({ role_id: 6, user_roles: { create: [{ role_id: 6 }] } });
    });

    it('create without a role still creates a user without roles', async () => {
      await service.create(superUser, newUser({}));
      expect(createData()).toMatchObject({ role_id: null });
      expect(createData().user_roles).toBeUndefined();
    });

    it('update of a single-role user replaces its role; clearing still works', async () => {
      await service.update(superUser, 5, { role: 3 });
      expect(updateData()).toMatchObject({ role_id: 3, user_roles: { deleteMany: {}, create: [{ role_id: 3 }] } });
      prisma.user.update.mockClear();
      await service.update(superUser, 5, { role: null });
      expect(updateData()).toMatchObject({ role_id: null, user_roles: { deleteMany: {} } });
    });

    it('a multi-role user cannot be re-roled through the single role field (it would drop roles)', async () => {
      current = target(3, [4]);
      const r = await rejection(service.update(superUser, 5, { role: 5 }));
      expect(r).toEqual({ type: BadRequestException, body: { role: 'This user has more than one role. Send roles and primary_role to change its roles.' } });
      expect((await rejection(service.update(superUser, 5, { role: null }))).type).toBe(BadRequestException);
      expectNothingWritten();
    });

    it('re-sending the primary role of a multi-role user (old edit form) keeps every role', async () => {
      current = target(3, [4]);
      await service.update(superUser, 5, { role: 3, name: 'Renamed' });
      expect(updateData()).toEqual({ name: 'Renamed' });
    });

    it('single-role refusals keep their `role` error key', async () => {
      const r = await rejection(service.update(manager, 5, { role: 2 }));
      expect(r).toEqual({ type: ForbiddenException, body: { role: 'Only Super Admins can assign the ADMIN role.' } });
    });
  });

  describe('assignment security', () => {
    it.each([
      ['ADMIN', [4, 2]],
      ['SUPER_ADMIN', [4, 1]],
    ])('only super admins can assign %s, also as a secondary role', async (name, roles) => {
      const r = await rejection(service.create(manager, newUser({ roles, primary_role: 4 })));
      expect(r).toEqual({ type: ForbiddenException, body: { roles: `Only Super Admins can assign the ${name} role.` } });
      expect((await rejection(service.update(manager, 5, { roles, primary_role: 4 }))).type).toBe(ForbiddenException);
      expectNothingWritten();

      await service.create(superUser, newUser({ roles, primary_role: 4 }));
      expect(createData().user_roles.create).toEqual(roles.map((role_id) => ({ role_id })));
    });

    it('a role granting credential permissions is refused for non-super requesters', async () => {
      const r = await rejection(service.create(manager, newUser({ roles: [4, 9], primary_role: 4 })));
      expect(r.body).toEqual({
        roles: 'Only Super Admins can assign the VAULT_KEEPER role because it grants credential permissions: REVEAL_CREDENTIALS.',
      });
    });

    it('every role is checked on its own: one role with permissions the requester lacks refuses the whole request', async () => {
      const r = await rejection(service.create(manager, newUser({ roles: [4, 11], primary_role: 4 })));
      expect(r).toEqual({
        type: ForbiddenException,
        body: { roles: 'You cannot assign the FINANCE role because it grants permissions you do not have: MANAGE_INVOICES.' },
      });
      expectNothingWritten();
    });

    it('the requester holds the union of its active roles: PM + SALES_MANAGER may assign both, PM alone may not', async () => {
      // (MANAGE_USERS itself is checked by PermissionsGuard on the route, not here)
      const pmSales = requester(97, ROLES[3], ROLES[5]);
      await service.create(pmSales, newUser({ roles: [3, 5], primary_role: 3 }));
      expect(createData()).toMatchObject({ role_id: 3, user_roles: { create: [{ role_id: 3 }, { role_id: 5 }] } });

      const pmOnly = requester(96, ROLES[3]);
      const r = await rejection(service.create(pmOnly, newUser({ roles: [3, 5], primary_role: 3 })));
      expect(r.body).toEqual({ roles: 'You cannot assign the SALES_MANAGER role because it grants permissions you do not have: MANAGE_LEADS, VIEW_LEADS.' });
    });

    it("a requester's deleted secondary role grants nothing to delegate", async () => {
      // requester() (like JwtStrategy) leaves the deleted SALES_MANAGER secondary role out of `roles`
      const withDeletedSales = requester(95, USER_MANAGERS, { ...ROLES[5], deleted_at: new Date() });
      const r = await rejection(service.create(withDeletedSales, newUser({ roles: [4, 5], primary_role: 4 })));
      expect(r.body).toEqual({ roles: 'You cannot assign the SALES_MANAGER role because it grants permissions you do not have: MANAGE_LEADS.' });
    });

    it('the combined permission check runs over the union (defence in depth)', () => {
      const check = (roles: any[]) => (service as any).assertCanAssignRoles(manager, false, roles);
      // Each role alone passes; the guard still evaluates the union
      expect(() => check([ROLES[4], ROLES[6]])).not.toThrow();
      const permissionsNotHeld = jest.spyOn(service as any, 'permissionsNotHeld');
      check([ROLES[4], ROLES[6]]);
      expect(permissionsNotHeld).toHaveBeenLastCalledWith(manager, { permissions: ['VIEW_TASKS', 'VIEW_LEADS'] });
      // and refuses a union with permissions the requester lacks, even if each role were allowed
      jest.spyOn(service as any, 'assertCanAssignRole').mockImplementation(() => undefined);
      const bodyOf = (roles: any[]) => {
        try {
          check(roles);
        } catch (e: any) {
          return e.getResponse();
        }
        return null;
      };
      expect(bodyOf([ROLES[4], ROLES[8]])).toEqual({
        roles: 'You cannot assign these roles together because they grant permissions you do not have: MANAGE_SEO.',
      });
      expect(bodyOf([ROLES[4], ROLES[9]])).toEqual({
        roles: 'Only Super Admins can assign these roles together because they grant credential permissions: REVEAL_CREDENTIALS.',
      });
    });
  });

  describe('privileged target protection', () => {
    it.each([
      ['a secondary ADMIN role', target(4, [2]), 'an account that has the ADMIN role'],
      [
        'a deleted secondary ADMIN role (it could be restored)',
        target(4, [], { user_roles: [{ role_id: 4, role: ROLES[4] }, { role_id: 2, role: { ...ROLES[2], deleted_at: new Date() } }] }),
        'an account that has the ADMIN role',
      ],
      ['a secondary role with permissions the requester lacks', target(4, [8]), 'an account whose role grants permissions you do not have (MANAGE_SEO)'],
      ['a secondary credential role', target(4, [9]), 'an account whose role grants credential permissions (REVEAL_CREDENTIALS)'],
    ])('a non-super requester cannot change the roles of a user with %s', async (_label, tgt, protection) => {
      current = tgt;
      const r = await rejection(service.update(manager, 5, { roles: [4] }));
      expect(r).toEqual({ type: ForbiddenException, body: { roles: `Only Super Admins can change the roles of ${protection}.` } });
      expectNothingWritten();
    });

    it('a secondary SUPER_ADMIN role protects the account from non-super requesters', async () => {
      current = target(4, [1]);
      const r = await rejection(service.update(manager, 5, { roles: [4] }));
      expect(r).toEqual({ type: ForbiddenException, body: { role: 'Only Super Admins can modify other Super Admin accounts.' } });
    });

    it('super admins can change the roles of protected accounts', async () => {
      current = target(4, [2]);
      await service.update(superUser, 5, { roles: [4] });
      expect(updateData()).toMatchObject({ role_id: 4, user_roles: { deleteMany: {}, create: [{ role_id: 4 }] } });
    });

    it('an unprotected single-role target can be given several roles by a manager', async () => {
      await service.update(manager, 5, { roles: [4, 6], primary_role: 4 });
      expect(updateData()).toMatchObject({ role_id: 4, user_roles: { deleteMany: {}, create: [{ role_id: 4 }, { role_id: 6 }] } });
    });
  });

  describe('self-edit', () => {
    it('nobody can change their own roles, super admins included', async () => {
      for (const self of [{ ...manager, id: 5 }, { ...superUser, id: 5 }]) {
        const r = await rejection(service.update(self, 5, { roles: [4, 6], primary_role: 4 }));
        expect(r).toEqual({ type: ForbiddenException, body: { roles: 'You cannot change your own roles.' } });
      }
      expectNothingWritten();
    });

    it('re-sending your own unchanged roles is allowed', async () => {
      current = target(4, [6]);
      await service.update({ ...manager, id: 5 }, 5, { roles: [6, 4], primary_role: 4, name: 'Me' });
      expect(updateData()).toEqual({ name: 'Me' });
    });
  });

  describe('responses', () => {
    it('findOne, findAll, create and update load every role row', async () => {
      await service.findOne(5);
      expect(prisma.user.findFirst.mock.calls.at(-1)[0].include).toMatchObject(USER_ROLES_INCLUDE);
      await service.findAll({ all: 'true' });
      await service.findAll({});
      for (const call of prisma.user.findMany.mock.calls) expect(call[0].include).toMatchObject(USER_ROLES_INCLUDE);
      await service.create(superUser, newUser({ roles: [4] }));
      expect(prisma.user.create.mock.calls[0][0].include).toMatchObject(USER_ROLES_INCLUDE);
      await service.update(superUser, 5, { name: 'x' });
      expect(prisma.user.update.mock.calls[0][0].include).toMatchObject(USER_ROLES_INCLUDE);
    });

    it('a multi-role user: role / role_name primary, roles / role_names active roles, role_permissions the union', () => {
      const out = formatUserResponse(target(5, [8, 10, 7]))!;
      expect(out).toMatchObject({
        role: 5,
        role_name: 'SALES_MANAGER',
        roles: [5, 8], // deleted role 10 and a stray CLIENT row (7) are left out
        role_names: ['SALES_MANAGER', 'SEO_MANAGER'],
        role_permissions: ['MANAGE_LEADS', 'VIEW_LEADS', 'MANAGE_SEO'],
      });
    });

    it('role_permissions de-duplicates the union and keeps the primary role first', () => {
      const out = formatUserResponse(target(3, [4]))!;
      expect(out.role_permissions).toEqual(['MANAGE_PROJECTS', 'VIEW_TASKS']);
      expect(out.roles).toEqual([3, 4]);
    });

    it('a single-role user keeps the exact stored role_permissions value', () => {
      const raw = ['view_tasks', 'VIEW_TASKS', 'BOGUS', 5, null];
      const out = formatUserResponse({ ...target(4), role: { ...ROLES[4], permissions: raw } })!;
      expect(out.role_permissions).toBe(raw);
      expect(out).toMatchObject({ role: 4, role_name: 'TEAM_MEMBER', roles: [4], role_names: ['TEAM_MEMBER'] });
    });

    it('a CLIENT user lists only CLIENT', () => {
      expect(formatUserResponse(target(7, [4]))).toMatchObject({ roles: [7], role_names: ['CLIENT'], role_permissions: ['VIEW_CLIENT_PORTAL'] });
    });

    it('a deleted primary role: the primary role alone, as before (it grants nothing at authentication)', () => {
      const user = { ...target(3, [4]), role: ROLES[10], role_id: 10, user_roles: [{ role_id: 10, role: ROLES[10] }, { role_id: 4, role: ROLES[4] }] };
      expect(formatUserResponse(user)).toMatchObject({ role: 10, role_name: 'ZZ_DELETED', roles: [10], role_names: ['ZZ_DELETED'], role_permissions: ['VIEW_TASKS'] });
    });

    it('a user without a role, and a user loaded without user_roles', () => {
      expect(formatUserResponse(target(null))).toMatchObject({ role: null, role_name: '', roles: [], role_names: [], role_permissions: [] });
      const { user_roles: _rows, ...bare } = target(3, [4]);
      expect(formatUserResponse(bare)).toMatchObject({ roles: [3], role_names: ['PROJECT_MANAGER'], role_permissions: ['MANAGE_PROJECTS', 'VIEW_TASKS'] });
    });

    it('a user with attached `roles` (GET /users/me) is serialized from them', () => {
      const out = formatUserResponse({ ...target(5), user_roles: undefined, roles: [ROLES[5], ROLES[6]] })!;
      expect(out).toMatchObject({ roles: [5, 6], role_names: ['SALES_MANAGER', 'SALES_EXECUTIVE'] });
    });
  });

  describe('filters match any active assigned role', () => {
    const whereOf = () => prisma.user.count.mock.calls.at(-1)[0].where;

    it('?role=<id> matches the primary role or an active secondary role', async () => {
      await service.findAll({ role: '6' });
      expect(whereOf().AND).toEqual([
        {
          OR: [
            { role_id: 6 },
            { role: { deleted_at: null, name: { not: 'CLIENT' } }, user_roles: { some: { role_id: 6, role: { deleted_at: null, name: { not: 'CLIENT' } } } } },
          ],
        },
      ]);
    });

    it('?role_name= matches primary or active secondary roles; CLIENT only as the primary role', async () => {
      await service.findAll({ role_name: 'SEO_MANAGER,CLIENT' });
      expect(whereOf().AND).toEqual([
        {
          OR: [
            { role: { name: { in: ['SEO_MANAGER', 'CLIENT'] } } },
            {
              role: { deleted_at: null, name: { not: 'CLIENT' } },
              user_roles: { some: { role: { name: { in: ['SEO_MANAGER'] }, deleted_at: null } } },
            },
          ],
        },
      ]);
    });
  });
});
