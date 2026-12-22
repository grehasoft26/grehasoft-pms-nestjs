import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { UsersService } from './users.service';
import { formatUserResponse } from './user.serializer';
import {
  EMPLOYEE_CODE_CONFLICT,
  codeMatchesYear,
  formatEmployeeCode,
  isEmployeeCodeUniqueError,
  joiningYear,
  parseEmployeeCode,
  visibleEmployeeCode,
  withJoiningYear,
} from '../../core/utils/employee-code.util';

/**
 * Permanent Employee Code (GS-YY-NNN): generation on create, joining-year changes with the
 * conflict / confirm flow, CLIENT users, multi-role users, Super Admin corrections and concurrency.
 * The Prisma double below keeps users in memory and enforces the unique index on employee_code the way
 * MySQL does (P2002 with the index name as target).
 */
const ROLES: Record<number, any> = {
  1: { id: 1, name: 'SUPER_ADMIN', permissions: [], deleted_at: null },
  3: { id: 3, name: 'PROJECT_MANAGER', permissions: ['VIEW_PROJECTS'], deleted_at: null },
  4: { id: 4, name: 'TEAM_MEMBER', permissions: ['VIEW_TASKS'], deleted_at: null },
  5: { id: 5, name: 'SALES_EXECUTIVE', permissions: ['VIEW_LEADS'], deleted_at: null },
  7: { id: 7, name: 'CLIENT', permissions: ['VIEW_DASHBOARD'], deleted_at: null },
};

const superUser = { id: 1, is_superuser: true, role: ROLES[1] };
/** A manager allowed to edit staff (holds every permission of the staff roles used here). */
const manager = { id: 2, is_superuser: false, role: { id: 9, name: 'HR_MANAGER', permissions: ['MANAGE_USERS', 'VIEW_PROJECTS', 'VIEW_TASKS', 'VIEW_LEADS', 'VIEW_DASHBOARD'], deleted_at: null } };

function uniqueError(target: string) {
  return Object.assign(new Error(`Unique constraint failed on the constraint: \`${target}\``), { code: 'P2002', meta: { target } });
}

function buildDb() {
  const users: any[] = [];
  let nextId = 100;
  /** When set, findMany calls wait until this many have arrived (forces a race between requests). */
  let barrier: { count: number; waiting: Array<() => void> } | null = null;

  const view = (u: any) =>
    u && {
      ...u,
      role: u.role_id ? ROLES[u.role_id] : null,
      user_roles: (u.roleIds ?? []).map((id: number) => ({ role_id: id, role: ROLES[id] })),
      department: null,
      client: null,
    };
  const assertUnique = (code: string | null | undefined, selfId?: number) => {
    if (code && users.some((u) => u.employee_code === code && u.id !== selfId)) throw uniqueError('users_employee_code_key');
  };
  const applyRoles = (row: any, data: any) => {
    const nested = data.user_roles;
    if (nested?.create) row.roleIds = nested.create.map((r: any) => r.role_id);
    else if (nested?.deleteMany) row.roleIds = [];
  };

  const prisma: any = {
    role: {
      findFirst: jest.fn(async ({ where }: any) => {
        const byId = where.id ?? where.OR?.[0]?.id;
        const byName = where.name ?? where.OR?.[1]?.name;
        return Object.values(ROLES).find((r) => r.id === byId || r.name === byName) ?? null;
      }),
      findMany: jest.fn(async ({ where }: any) => where.id.in.map((id: number) => ROLES[id]).filter(Boolean)),
    },
    user: {
      findMany: jest.fn(async ({ where }: any) => {
        if (barrier) {
          const b = barrier;
          await new Promise<void>((resolve) => {
            b.waiting.push(resolve);
            if (b.waiting.length >= b.count) {
              barrier = null;
              b.waiting.forEach((r) => r());
            }
          });
        }
        const prefix: string = where?.employee_code?.startsWith ?? '';
        return users.filter((u) => u.employee_code && u.employee_code.startsWith(prefix)).map((u) => ({ employee_code: u.employee_code }));
      }),
      findFirst: jest.fn(async ({ where }: any) => {
        if (where.employee_code !== undefined) {
          const holder = users.find((u) => u.employee_code === where.employee_code && u.id !== where.NOT?.id);
          return holder ? { id: holder.id } : null;
        }
        return view(users.find((u) => u.id === where.id && !u.deleted_at)) ?? null;
      }),
      create: jest.fn(async ({ data }: any) => {
        await Promise.resolve();
        assertUnique(data.employee_code);
        const { user_roles, ...rest } = data;
        const row: any = { id: nextId++, deleted_at: null, is_superuser: false, created_at: new Date(), ...rest };
        applyRoles(row, data);
        users.push(row);
        return view(row);
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const row = users.find((u) => u.id === where.id);
        if (data.employee_code !== undefined) assertUnique(data.employee_code, row.id);
        const { user_roles, ...rest } = data;
        Object.assign(row, rest);
        applyRoles(row, data);
        return view(row);
      }),
    },
    employee: { upsert: jest.fn(), findUnique: jest.fn(async () => null), findMany: jest.fn(async () => []), update: jest.fn(), create: jest.fn() },
  };

  /** A stored user, e.g. seed({ joining_date: '2026-03-01', employee_code: 'GS-26-003', roleIds: [4] }). */
  const seed = (fields: any) => {
    const roleIds = fields.roleIds ?? [4];
    const row = {
      id: fields.id ?? nextId++,
      username: `u${nextId}`,
      email: `u${nextId}@x.test`,
      name: 'Seeded',
      deleted_at: null,
      is_superuser: false,
      is_active: true,
      status: 'active',
      client_id: null,
      created_at: new Date(),
      ...fields,
      role_id: roleIds[0] ?? null,
      roleIds,
      joining_date: fields.joining_date ? new Date(fields.joining_date) : null,
      employee_code: fields.employee_code ?? null,
    };
    users.push(row);
    return row;
  };

  return { prisma, users, seed, race: (count: number) => (barrier = { count, waiting: [] }) };
}

/** The response body of a rejected Nest HTTP exception. */
const rejection = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error: any) {
    return { error, status: error.getStatus?.(), body: error.getResponse?.() };
  }
  throw new Error('expected a rejection');
};

describe('Employee Code', () => {
  let db: ReturnType<typeof buildDb>;
  let service: UsersService;
  const staff = (extra: any = {}) => ({ username: `n${Math.random().toString(36).slice(2, 7)}`, email: 'n@x.test', password: 'Secret@123', ...extra });

  beforeEach(() => {
    db = buildDb();
    service = new UsersService(db.prisma);
  });

  describe('helpers', () => {
    it('format, parse and year handling', () => {
      expect(formatEmployeeCode(2026, 1)).toBe('GS-26-001');
      expect(formatEmployeeCode(2025, 42)).toBe('GS-25-042');
      expect(formatEmployeeCode(2026, 1234)).toBe('GS-26-1234'); // never truncated
      expect(parseEmployeeCode('GS-26-003')).toEqual({ yy: '26', serialText: '003', serial: 3 });
      expect(parseEmployeeCode('GS-26-7')).toBeNull(); // the old fallback shape is not a valid code
      expect(parseEmployeeCode('XX-26-001')).toBeNull();
      expect(withJoiningYear('GS-26-003', 2025)).toBe('GS-25-003');
      expect(codeMatchesYear('GS-26-003', 2026)).toBe(true);
      expect(codeMatchesYear('GS-26-003', 2025)).toBe(false);
      // DATE columns arrive as UTC midnight; the year is the UTC year
      expect(joiningYear(new Date('2026-01-01T00:00:00.000Z'))).toBe(2026);
      expect(joiningYear('2025-12-31')).toBe(2025);
      expect(joiningYear(null)).toBeNull();
    });

    it('only an employee_code unique error counts as a code collision', () => {
      expect(isEmployeeCodeUniqueError(uniqueError('users_employee_code_key'))).toBe(true);
      expect(isEmployeeCodeUniqueError({ code: 'P2002', meta: { target: ['employee_code'] } })).toBe(true);
      expect(isEmployeeCodeUniqueError(uniqueError('users_username_key'))).toBe(false);
      expect(isEmployeeCodeUniqueError({ code: 'P2025' })).toBe(false);
    });

    it('CLIENT users never show a code, also when one is stored', () => {
      expect(visibleEmployeeCode({ employee_code: 'GS-26-004', role: ROLES[4] })).toBe('GS-26-004');
      expect(visibleEmployeeCode({ employee_code: 'GS-26-004', role: ROLES[7] })).toBeNull();
      expect(visibleEmployeeCode({ employee_code: 'GS-26-004', role: ROLES[4], user_roles: [{ role: ROLES[7] }] })).toBeNull();
      expect(visibleEmployeeCode({ employee_code: null, role: ROLES[4] })).toBeNull();
    });
  });

  describe('create', () => {
    it('a new staff user gets GS-YY-001 from the joining year', async () => {
      const user: any = await service.create(superUser, staff({ role: 4, joining_date: '2026-05-10' }));
      expect(user.employee_code).toBe('GS-26-001');
      expect(db.users[0].employee_code).toBe('GS-26-001');
    });

    it('same-year users count up; each year starts at 001; the id is not used', async () => {
      db.seed({ id: 7, joining_date: '2026-01-05', employee_code: 'GS-26-007' });
      const a: any = await service.create(superUser, staff({ role: 4, joining_date: '2026-02-01' }));
      const b: any = await service.create(superUser, staff({ role: 3, joining_date: '2026-03-01' }));
      const c: any = await service.create(superUser, staff({ role: 4, joining_date: '2025-11-20' }));
      expect([a.employee_code, b.employee_code, c.employee_code]).toEqual(['GS-26-008', 'GS-26-009', 'GS-25-001']);
      expect(a.id).not.toBe(8);
    });

    it('serials are never reused: soft-deleted users still hold theirs', async () => {
      db.seed({ joining_date: '2026-01-05', employee_code: 'GS-26-005', deleted_at: new Date() });
      const user: any = await service.create(superUser, staff({ role: 4, joining_date: '2026-06-01' }));
      expect(user.employee_code).toBe('GS-26-006');
    });

    it('staff need a joining date; a CLIENT does not and gets no code', async () => {
      const missing = await rejection(service.create(superUser, staff({ role: 4 })));
      expect(missing.error).toBeInstanceOf(BadRequestException);
      expect(missing.body).toEqual({ joining_date: 'Joining Date is required for staff users. It sets the Employee Code.' });
      expect(db.prisma.user.create).not.toHaveBeenCalled();

      const client: any = await service.create(superUser, staff({ role: 7 }));
      expect(client.employee_code).toBeNull();
      expect(db.users[0].employee_code).toBeNull();
      const datedClient: any = await service.create(superUser, staff({ role: 7, joining_date: '2026-01-01' }));
      expect(datedClient.employee_code).toBeNull();
    });

    it('an unreadable joining date is a 400, not a database error', async () => {
      const r = await rejection(service.create(superUser, staff({ role: 4, joining_date: 'not-a-date' })));
      expect(r.body).toEqual({ joining_date: 'Enter a valid Joining Date.' });
    });

    it('a multi-role user gets exactly one code', async () => {
      const user: any = await service.create(superUser, staff({ roles: [3, 5], primary_role: 3, joining_date: '2026-04-01' }));
      expect(user.employee_code).toBe('GS-26-001');
      expect(db.users).toHaveLength(1);
    });

    it('concurrent creates never share a code (the loser recomputes after the unique-index error)', async () => {
      db.race(2); // both requests read the highest serial before either saves
      const [a, b]: any[] = await Promise.all([
        service.create(superUser, staff({ role: 4, joining_date: '2026-01-10' })),
        service.create(superUser, staff({ role: 4, joining_date: '2026-01-11' })),
      ]);
      expect([a.employee_code, b.employee_code].sort()).toEqual(['GS-26-001', 'GS-26-002']);
      expect(db.prisma.user.create).toHaveBeenCalledTimes(3); // one retry
    });

    it('other unique errors (username, email) are not retried', async () => {
      db.prisma.user.create.mockRejectedValueOnce(uniqueError('users_username_key'));
      await expect(service.create(superUser, staff({ role: 4, joining_date: '2026-01-10' }))).rejects.toMatchObject({ code: 'P2002' });
      expect(db.prisma.user.create).toHaveBeenCalledTimes(1);
    });

    it('only a Super Admin may set a code by hand', async () => {
      const r = await rejection(service.create(manager, staff({ role: 4, joining_date: '2026-01-10', employee_code: 'GS-26-050' })));
      expect(r.error).toBeInstanceOf(ForbiddenException);
      const user: any = await service.create(superUser, staff({ role: 4, joining_date: '2026-01-10', employee_code: 'GS-26-050' }));
      expect(user.employee_code).toBe('GS-26-050');
      const wrongYear = await rejection(service.create(superUser, staff({ role: 4, joining_date: '2025-01-10', employee_code: 'GS-26-051' })));
      expect(wrongYear.body).toEqual({ employee_code: 'Employee Code must start with GS-25- because the Joining Date is in 2025.' });
    });
  });

  describe('update', () => {
    it('primary-role and role-set changes keep the code', async () => {
      const u = db.seed({ joining_date: '2026-03-01', employee_code: 'GS-26-003', roleIds: [4] });
      await service.update(superUser, u.id, { roles: [3, 4], primary_role: 3 });
      await service.update(superUser, u.id, { roles: [3, 4], primary_role: 4 });
      const res: any = await service.update(superUser, u.id, { roles: [5], primary_role: 5 });
      expect(res.employee_code).toBe('GS-26-003');
    });

    it('a date change within the same year keeps the code', async () => {
      const u = db.seed({ joining_date: '2026-03-01', employee_code: 'GS-26-003' });
      const res: any = await service.update(manager, u.id, { joining_date: '2026-11-30', name: 'Renamed' });
      expect(res.employee_code).toBe('GS-26-003');
      expect(res.joining_date).toBe('2026-11-30');
    });

    it('a year change keeps the serial and changes only YY when that code is free', async () => {
      const u = db.seed({ joining_date: '2026-03-01', employee_code: 'GS-26-003' });
      const res: any = await service.update(manager, u.id, { joining_date: '2025-08-15' });
      expect(res.employee_code).toBe('GS-25-003');
    });

    it('a taken code is never replaced silently: 409 with the suggested next code', async () => {
      const u = db.seed({ joining_date: '2026-03-01', employee_code: 'GS-26-003' });
      db.seed({ joining_date: '2025-02-01', employee_code: 'GS-25-003' });
      db.seed({ joining_date: '2025-04-01', employee_code: 'GS-25-004' });

      const r = await rejection(service.update(manager, u.id, { joining_date: '2025-08-15' }));
      expect(r.error).toBeInstanceOf(ConflictException);
      expect(r.status).toBe(409);
      expect(r.body).toMatchObject({
        code: EMPLOYEE_CODE_CONFLICT,
        current_employee_code: 'GS-26-003',
        requested_employee_code: 'GS-25-003',
        suggested_employee_code: 'GS-25-005',
      });
      expect((r.body as any).employee_code).toContain('GS-25-003 is already assigned to another user');
      // Nothing saved: the joining date and code are unchanged (what Cancel relies on)
      expect(db.prisma.user.update).not.toHaveBeenCalled();
      expect(db.users[0].employee_code).toBe('GS-26-003');
      expect(db.users[0].joining_date.toISOString().slice(0, 10)).toBe('2026-03-01');
    });

    it('confirming the suggested code saves it with the new joining date', async () => {
      const u = db.seed({ joining_date: '2026-03-01', employee_code: 'GS-26-003' });
      db.seed({ joining_date: '2025-02-01', employee_code: 'GS-25-003' });
      const res: any = await service.update(manager, u.id, { joining_date: '2025-08-15', confirm_employee_code: 'GS-25-004' });
      expect(res.employee_code).toBe('GS-25-004');
      expect(res.joining_date).toBe('2025-08-15');
    });

    it('a confirmation that is no longer the next code is refused with the new suggestion', async () => {
      const u = db.seed({ joining_date: '2026-03-01', employee_code: 'GS-26-003' });
      db.seed({ joining_date: '2025-02-01', employee_code: 'GS-25-003' });
      db.seed({ joining_date: '2025-02-02', employee_code: 'GS-25-004' }); // taken after the dialog was shown
      const r = await rejection(service.update(manager, u.id, { joining_date: '2025-08-15', confirm_employee_code: 'GS-25-004' }));
      expect(r.status).toBe(409);
      expect(r.body).toMatchObject({ suggested_employee_code: 'GS-25-005' });
      expect((r.body as any).employee_code).toContain('taken by another user in the meantime');
      expect(db.users[0].employee_code).toBe('GS-26-003');
    });

    it('a code taken between the check and the save is a 409 too, never a duplicate', async () => {
      const u = db.seed({ joining_date: '2026-03-01', employee_code: 'GS-26-003' });
      // Another request saves GS-25-003 right after this request found it free
      const original = db.prisma.user.findFirst.getMockImplementation()!;
      db.prisma.user.findFirst.mockImplementation(async (args: any) => {
        const result = await original(args);
        if (args.where.employee_code === 'GS-25-003') db.seed({ joining_date: '2025-01-01', employee_code: 'GS-25-003' });
        return result;
      });
      const r = await rejection(service.update(manager, u.id, { joining_date: '2025-08-15' }));
      expect(r.status).toBe(409);
      expect(r.body).toMatchObject({ requested_employee_code: 'GS-25-003', suggested_employee_code: 'GS-25-004' });
      expect(db.users.filter((x) => x.employee_code === 'GS-25-003')).toHaveLength(1);
    });

    it('an undated staff user gets a code when a joining date is first entered', async () => {
      db.seed({ joining_date: '2026-01-01', employee_code: 'GS-26-001' });
      const u = db.seed({ joining_date: null });
      const res: any = await service.update(manager, u.id, { joining_date: '2026-09-09' });
      expect(res.employee_code).toBe('GS-26-002');
    });

    it('an unrelated edit of an undated or legacy dated user assigns nothing', async () => {
      const undated = db.seed({ joining_date: null });
      expect(((await service.update(manager, undated.id, { name: 'X', joining_date: null })) as any).employee_code).toBeNull();
      const legacy = db.seed({ joining_date: '2023-05-05' });
      expect(((await service.update(manager, legacy.id, { name: 'Y', joining_date: '2023-05-05' })) as any).employee_code).toBeNull();
    });

    it('the joining date of a user with a code cannot be removed', async () => {
      const u = db.seed({ joining_date: '2026-03-01', employee_code: 'GS-26-003' });
      const r = await rejection(service.update(manager, u.id, { joining_date: '' }));
      expect(r.body).toEqual({ joining_date: 'Joining Date cannot be removed from a user who has an Employee Code.' });
    });

    it('staff → CLIENT keeps the joining date and the stored code (hidden); back to staff shows it again', async () => {
      const u = db.seed({ joining_date: '2026-03-01', employee_code: 'GS-26-003' });
      // An older form sent joining_date: null for CLIENT users; it is ignored
      const asClient: any = await service.update(superUser, u.id, { role: 7, joining_date: null });
      expect(asClient.employee_code).toBeNull();
      expect(asClient.joining_date).toBe('2026-03-01');
      expect(db.users[0].employee_code).toBe('GS-26-003'); // stored, hidden
      expect(db.users[0].joining_date.toISOString().slice(0, 10)).toBe('2026-03-01');
      // Back to staff without sending a date: the kept date and code come back
      const back: any = await service.update(superUser, u.id, { role: 4 });
      expect(back.employee_code).toBe('GS-26-003');
      expect(back.joining_date).toBe('2026-03-01');
    });

    it('a CLIENT edit that omits the joining date keeps it as well', async () => {
      const u = db.seed({ joining_date: '2026-03-01', employee_code: 'GS-26-003', roleIds: [7] });
      const res: any = await service.update(superUser, u.id, { name: 'Client Renamed' });
      expect(res.employee_code).toBeNull();
      expect(db.users[0].joining_date.toISOString().slice(0, 10)).toBe('2026-03-01');
      expect(db.users[0].employee_code).toBe('GS-26-003');
    });

    it('CLIENT → staff with neither a kept date nor a sent date: Joining Date required', async () => {
      const c = db.seed({ roleIds: [7], joining_date: null });
      const r = await rejection(service.update(superUser, c.id, { role: 4 }));
      expect(r.body).toEqual({ joining_date: 'Joining Date is required for staff users. It sets the Employee Code.' });
    });

    it('a user without a role is created without a joining date and without a code', async () => {
      const user: any = await service.create(superUser, staff({}));
      expect(user.employee_code).toBeNull();
      expect(db.users[0].joining_date).toBeNull();
      // With a date, a role-less user still gets a code (not a CLIENT)
      const dated: any = await service.create(superUser, staff({ joining_date: '2026-02-02' }));
      expect(dated.employee_code).toBe('GS-26-001');
    });

    it('assigning a staff role to an undated user requires the date; with it the code is assigned', async () => {
      const u = db.seed({ roleIds: [], joining_date: null });
      const r = await rejection(service.update(superUser, u.id, { role: 4 }));
      expect(r.body).toEqual({ joining_date: 'Joining Date is required for staff users. It sets the Employee Code.' });
      expect(db.prisma.user.update).not.toHaveBeenCalled();
      const res: any = await service.update(superUser, u.id, { role: 4, joining_date: '2026-10-10' });
      expect(res.employee_code).toBe('GS-26-001');
    });

    it('a role-less user with a legacy date gets a code when a staff role is assigned', async () => {
      const u = db.seed({ roleIds: [], joining_date: '2024-04-04' });
      const res: any = await service.update(superUser, u.id, { role: 4 });
      expect(res.employee_code).toBe('GS-24-001');
    });

    it('joining years outside 2000–2099 are refused with a field error (create and update)', async () => {
      const message = { joining_date: 'Joining Date must be between 2000-01-01 and 2099-12-31.' };
      for (const date of ['1926-05-05', '1999-12-31', '2100-01-01']) {
        expect((await rejection(service.create(superUser, staff({ role: 4, joining_date: date })))).body).toEqual(message);
      }
      expect(db.prisma.user.create).not.toHaveBeenCalled();
      const u = db.seed({ joining_date: '2026-03-01', employee_code: 'GS-26-003' });
      expect((await rejection(service.update(manager, u.id, { joining_date: '1926-03-01' }))).body).toEqual(message);
      expect(db.users[0].employee_code).toBe('GS-26-003');
      // Bounds are accepted
      expect(((await service.create(superUser, staff({ role: 4, joining_date: '2000-01-01' }))) as any).employee_code).toBe('GS-00-001');
      expect(((await service.create(superUser, staff({ role: 4, joining_date: '2099-12-31' }))) as any).employee_code).toBe('GS-99-001');
    });

    it('a CLIENT who never had a code gets a new one on becoming staff', async () => {
      const c = db.seed({ roleIds: [7], joining_date: null });
      const res: any = await service.update(superUser, c.id, { role: 4, joining_date: '2026-07-07' });
      expect(res.employee_code).toBe('GS-26-001');
    });

    it('ordinary users cannot change the code; re-sending the shown value is not a change', async () => {
      const u = db.seed({ joining_date: '2026-03-01', employee_code: 'GS-26-003' });
      const r = await rejection(service.update(manager, u.id, { employee_code: 'GS-26-099' }));
      expect(r.error).toBeInstanceOf(ForbiddenException);
      expect(r.body).toEqual({ employee_code: 'Only Super Admins can change the Employee Code. It is assigned automatically.' });
      const same: any = await service.update(manager, u.id, { employee_code: 'GS-26-003', name: 'Same' });
      expect(same.employee_code).toBe('GS-26-003');
    });

    it('a Super Admin correction is validated: format, year and uniqueness', async () => {
      const u = db.seed({ joining_date: '2026-03-01', employee_code: 'GS-26-003' });
      db.seed({ joining_date: '2026-01-01', employee_code: 'GS-26-010' });
      expect((await rejection(service.update(superUser, u.id, { employee_code: 'GS-26-7' }))).body).toEqual({
        employee_code: 'Employee Code must look like GS-YY-NNN, for example GS-26-001.',
      });
      expect((await rejection(service.update(superUser, u.id, { employee_code: 'GS-25-003' }))).body).toEqual({
        employee_code: 'Employee Code must start with GS-26- because the Joining Date is in 2026.',
      });
      expect((await rejection(service.update(superUser, u.id, { employee_code: 'GS-26-010' }))).body).toEqual({
        employee_code: 'GS-26-010 is already assigned to another user.',
      });
      const fixed: any = await service.update(superUser, u.id, { employee_code: 'gs-26-011' });
      expect(fixed.employee_code).toBe('GS-26-011');
    });
  });

  describe('responses', () => {
    it('details and list include employee_code; CLIENT users show null', async () => {
      const s = db.seed({ joining_date: '2026-03-01', employee_code: 'GS-26-003' });
      expect(((await service.findOne(s.id)) as any).employee_code).toBe('GS-26-003');
      const listed = formatUserResponse({ ...db.users[0], role: ROLES[4], user_roles: [] });
      expect(listed!.employee_code).toBe('GS-26-003');
      expect(formatUserResponse({ id: 9, employee_code: 'GS-26-009', role: ROLES[7] })!.employee_code).toBeNull();
    });
  });
});
