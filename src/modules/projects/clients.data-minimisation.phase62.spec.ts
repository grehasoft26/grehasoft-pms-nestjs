import { NotFoundException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { ClientsService } from './clients.service';
import { PasswordUtil, TEMP_PASSWORD_LENGTH } from '../../core/utils/password.util';
import { attachActiveRoles } from '../../core/utils/role-access.util';

/**
 * RBAC Phase 6.2.
 * N5: client responses carry portal-account details (portal user identities, email, role, status,
 *     last login) only for MANAGE_CLIENT_PORTAL holders and super admins. VIEW_CLIENTS and
 *     MANAGE_CLIENTS get the ordinary client fields plus two neutral facts (portal_user_count,
 *     has_active_portal_users) the client screens need. A CLIENT never gets portal-account details.
 * N6: resetPasswordByPath generates temporary passwords with crypto.randomInt (was Math.random).
 */
const role = (id: number, name: string, permissions: string[] = []) => ({ id, name, permissions, deleted_at: null });
const asUser = (id: number, primary: any, ...secondary: any[]) =>
  attachActiveRoles({ id, is_superuser: false, role: primary, user_roles: [primary, ...secondary].map((r) => ({ role: r })) } as any);

const VIEWER = asUser(2, role(20, 'ACCOUNTS', ['VIEW_CLIENTS']));
const MANAGER = asUser(3, role(21, 'SALES_OPS', ['VIEW_CLIENTS', 'MANAGE_CLIENTS']));
const PORTAL = asUser(4, role(22, 'SUPPORT', ['VIEW_CLIENTS', 'MANAGE_CLIENT_PORTAL']));
const SECONDARY_PORTAL = asUser(5, role(20, 'ACCOUNTS', ['VIEW_CLIENTS']), role(22, 'SUPPORT', ['MANAGE_CLIENT_PORTAL']));
const SUPER = asUser(1, role(1, 'SUPER_ADMIN'));
const SUPER_FLAG = { id: 9, is_superuser: true, role: null };
// CLIENT users: one whose role was (wrongly) given MANAGE_CLIENT_PORTAL, one with a staff secondary role
const CLIENT = asUser(40, role(7, 'CLIENT', ['MANAGE_CLIENT_PORTAL']));
const CLIENT_WITH_STAFF = asUser(40, role(7, 'CLIENT'), role(22, 'SUPPORT', ['MANAGE_CLIENT_PORTAL']));

const LAST_LOGIN = new Date('2026-12-01T10:00:00Z');
const portalUser = (id: number, extra: any = {}) => ({
  id, name: `Portal ${id}`, username: `portal${id}`, email: `portal${id}@client.example`, role_id: 7,
  is_active: true, last_login: LAST_LOGIN, deleted_at: null, client_id: 1, ...extra,
});
const clientRow = (id: number, portal_users: any[]) => ({
  id, name: `Contact ${id}`, email: `office${id}@client.example`, phone: '999', company_name: `Company ${id}`,
  gst_no: 'GST1', address: 'Street 1', status: 'active', deleted_at: null,
  created_at: new Date('2026-01-01'), updated_at: new Date('2026-02-01'), portal_users,
});
const ROWS = [
  clientRow(1, [portalUser(40), portalUser(41, { is_active: false, last_login: null })]),
  clientRow(2, [portalUser(50, { is_active: false })]),
  clientRow(3, []),
  clientRow(4, [portalUser(60, { deleted_at: new Date('2026-06-01') })]), // a soft-deleted portal user only
];
const PORTAL_DETAIL = /portal40@client\.example|portal41|"last_login"|"username"|2026-12-01T10:00:00/;

const build = () => {
  const prisma: any = {
    client: {
      findMany: jest.fn(async ({ where }: any) => ROWS.filter((r) => where?.id === undefined || r.id === where.id)),
      count: jest.fn(async ({ where }: any) => ROWS.filter((r) => where?.id === undefined || r.id === where.id).length),
      findFirst: jest.fn(async ({ where }: any) => {
        if (where?.portal_users?.some?.id !== undefined) {
          return ROWS.find((r) => r.portal_users.some((u) => u.id === where.portal_users.some.id) && (where.id === undefined || r.id === where.id)) ?? null;
        }
        return ROWS.find((r) => r.id === where?.id) ?? null;
      }),
      create: jest.fn(async ({ data }: any) => ({ ...clientRow(99, []), ...data })),
      update: jest.fn(async ({ where, data }: any) => ({ ...ROWS.find((r) => r.id === where.id), ...data })),
    },
    user: {
      count: jest.fn(async () => 1),
      findFirst: jest.fn(async ({ where }: any) => (where.id === 40 && where.client_id === 1 ? portalUser(40) : null)),
      update: jest.fn(async () => ({})),
    },
    portalUserAudit: { create: jest.fn(async () => ({})) },
    $queryRawUnsafe: jest.fn(async () => [{ locked: 1 }]),
    $executeRawUnsafe: jest.fn(async () => 1),
    $queryRaw: jest.fn(async () => [{ locked: 1 }]),
  };
  return { service: new ClientsService(prisma), prisma };
};

const listFor = async (user: any) => ((await build().service.findAll(user, {})) as any).results;

describe('N5: client list/detail responses (Phase 6.2)', () => {
  it('VIEW_CLIENTS and MANAGE_CLIENTS: ordinary client fields and neutral portal facts, no portal details', async () => {
    for (const user of [VIEWER, MANAGER]) {
      const results = await listFor(user);
      expect(results).toHaveLength(4);
      for (const row of results) {
        expect(row).not.toHaveProperty('portal_users');
        expect(Object.keys(row).sort()).toEqual([
          'address', 'company_name', 'created_at', 'email', 'gst_no', 'gst_number', 'has_active_portal_users',
          'id', 'name', 'phone', 'portal_user_count', 'status', 'updated_at',
        ]);
      }
      expect(JSON.stringify(results)).not.toMatch(PORTAL_DETAIL);
      // The client's own contact email (ordinary client data) is kept
      expect(results[0]).toMatchObject({ email: 'office1@client.example', company_name: 'Company 1' });
    }
  });

  it('neutral facts: counts exclude deleted portal users; "active" follows the delete rule (active, not deleted)', async () => {
    const results = await listFor(VIEWER);
    expect(results.map((r: any) => [r.id, r.portal_user_count, r.has_active_portal_users])).toEqual([
      [1, 2, true], [2, 1, false], [3, 0, false], [4, 0, false],
    ]);
  });

  it('MANAGE_CLIENT_PORTAL (primary or secondary role) and super admins: portal details included', async () => {
    for (const user of [PORTAL, SECONDARY_PORTAL, SUPER, SUPER_FLAG]) {
      const results = await listFor(user);
      expect(results[0].portal_users).toEqual([
        { id: 40, name: 'Portal 40', username: 'portal40', email: 'portal40@client.example', role: 7, is_active: true, last_login: LAST_LOGIN.toISOString() },
        { id: 41, name: 'Portal 41', username: 'portal41', email: 'portal41@client.example', role: 7, is_active: false, last_login: null },
      ]);
      expect(results[2].portal_users).toEqual([]);
      expect(results[0]).toMatchObject({ portal_user_count: 2, has_active_portal_users: true });
    }
  });

  it('CLIENT users: only their own record, never portal details (even with the permission on the role or a staff secondary role)', async () => {
    for (const user of [CLIENT, CLIENT_WITH_STAFF]) {
      const results = await listFor(user);
      expect(results.map((r: any) => r.id)).toEqual([1]);
      expect(results[0]).not.toHaveProperty('portal_users');
      expect(JSON.stringify(results)).not.toMatch(PORTAL_DETAIL);
      const detail: any = await build().service.findOne(1, user);
      expect(detail.id).toBe(1);
      expect(detail).not.toHaveProperty('portal_users');
      await expect(build().service.findOne(2, user)).rejects.toThrow('You can only view your own client record.');
    }
  });

  it('detail (findOne): same rule as the list', async () => {
    const { service } = build();
    expect(await service.findOne(1, VIEWER)).not.toHaveProperty('portal_users');
    expect(await service.findOne(1, MANAGER)).not.toHaveProperty('portal_users');
    expect(((await service.findOne(1, PORTAL)) as any).portal_users).toHaveLength(2);
    await expect(service.findOne(77, VIEWER)).rejects.toThrow(NotFoundException);
  });

  it('create and update responses: same rule (the caller is passed through)', async () => {
    const { service } = build();
    expect(await service.create({ company_name: 'New Co' }, MANAGER)).not.toHaveProperty('portal_users');
    expect(((await service.create({ company_name: 'New Co 2' }, SUPER)) as any).portal_users).toEqual([]);
    expect(await service.create({ company_name: 'New Co 3' })).not.toHaveProperty('portal_users');
    const updated: any = await service.update(1, MANAGER, { address: 'Street 2' });
    expect(updated).not.toHaveProperty('portal_users');
    expect(updated).toMatchObject({ address: 'Street 2', has_active_portal_users: true, portal_user_count: 2 });
    expect(((await service.update(1, PORTAL, { address: 'Street 3' })) as any).portal_users).toHaveLength(2);
  });

  it('picker list (all=true) is unchanged: id, company name, contact person, address only', async () => {
    const rows: any[] = (await build().service.findAll(SUPER, { all: 'true' })) as any;
    for (const row of rows) expect(Object.keys(row).sort()).toEqual(['address', 'company_name', 'contact_person', 'id']);
  });

  it('pagination, search and count are unchanged', async () => {
    const { service, prisma } = build();
    const res: any = await service.findAll(VIEWER, { search: ' Co ', page: '1', limit: '2' });
    expect(res.count).toBe(4);
    expect(prisma.client.findMany.mock.calls[0][0]).toMatchObject({ skip: 0, take: 2, include: { portal_users: true } });
    expect(prisma.client.findMany.mock.calls[0][0].where.OR).toHaveLength(6);
    expect(res.next).toBe('/api/clients?page=2&search=Co');
  });
});

describe('N6: temporary password generation (Phase 6.2)', () => {
  const ALPHABET = /^[A-HJ-NP-Za-km-z2-9!@#$%^&*\-_=+?]+$/;

  it('is TEMP_PASSWORD_LENGTH characters from the allowed alphabet with every character class', () => {
    expect(TEMP_PASSWORD_LENGTH).toBe(16);
    for (let i = 0; i < 300; i++) {
      const p = PasswordUtil.generateTemporaryPassword();
      expect(p).toHaveLength(16);
      expect(p).toMatch(ALPHABET);
      expect(p).toMatch(/[A-Z]/);
      expect(p).toMatch(/[a-z]/);
      expect(p).toMatch(/[2-9]/);
      expect(p).toMatch(/[!@#$%^&*\-_=+?]/);
    }
  });

  it('uses crypto.randomInt, never Math.random', () => {
    const randomInt = jest.spyOn(crypto, 'randomInt');
    const mathRandom = jest.spyOn(Math, 'random');
    PasswordUtil.generateTemporaryPassword();
    expect(randomInt).toHaveBeenCalled();
    expect(mathRandom).not.toHaveBeenCalled();
    randomInt.mockRestore();
    mathRandom.mockRestore();
  });

  it('is unpredictable in practice: no repeats over many draws, no fixed suffix, varied positions', () => {
    const draws = Array.from({ length: 2000 }, () => PasswordUtil.generateTemporaryPassword());
    expect(new Set(draws).size).toBe(draws.length);
    expect(draws.filter((p) => p.endsWith('A1!')).length).toBeLessThan(5);
    // Symbols are not pinned to one position
    const symbolPositions = new Set(draws.map((p) => p.search(/[!@#$%^&*\-_=+?]/)));
    expect(symbolPositions.size).toBeGreaterThan(8);
  });

  it('refuses lengths that cannot hold every character class', () => {
    expect(() => PasswordUtil.generateTemporaryPassword(3)).toThrow();
    expect(PasswordUtil.generateTemporaryPassword(4)).toHaveLength(4);
  });
});

describe('N6: resetPasswordByPath keeps its flow', () => {
  afterEach(() => jest.restoreAllMocks());

  it('without a password: a secure temporary password is hashed and stored; it is not returned, logged or audited', async () => {
    const { service, prisma } = build();
    const generate = jest.spyOn(PasswordUtil, 'generateTemporaryPassword');
    const mathRandom = jest.spyOn(Math, 'random');
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => jest.spyOn(console, m).mockImplementation(() => {}));
    const res = await service.resetPasswordByPath(1, 40, {}, SUPER);
    expect(res).toEqual({ status: 'success', message: 'Password reset successfully.' });
    expect(generate).toHaveBeenCalledTimes(1);
    expect(mathRandom).not.toHaveBeenCalled();
    const temporary = generate.mock.results[0].value as string;
    const stored = prisma.user.update.mock.calls[0][0].data.password;
    expect(stored).not.toBe(temporary);
    expect(await bcrypt.compare(temporary, stored)).toBe(true);
    const audit = prisma.portalUserAudit.create.mock.calls[0][0].data;
    expect(audit).toMatchObject({ action: 'Password Reset', remarks: 'Temporary password generated and emailed to user.' });
    const everything = JSON.stringify([res, audit, ...logs.map((l) => l.mock.calls)]);
    expect(everything).not.toContain(temporary);
  });

  it('with a password: that password is hashed (no generation), as before', async () => {
    const { service, prisma } = build();
    const generate = jest.spyOn(PasswordUtil, 'generateTemporaryPassword');
    await service.resetPasswordByPath(1, 40, { password: 'Chosen#Pass9' }, SUPER);
    expect(generate).not.toHaveBeenCalled();
    expect(await bcrypt.compare('Chosen#Pass9', prisma.user.update.mock.calls[0][0].data.password)).toBe(true);
    expect(prisma.portalUserAudit.create.mock.calls[0][0].data.remarks).toBe('Password reset by administrator.');
  });

  it('a portal user of another client is not found and nothing is written', async () => {
    const { service, prisma } = build();
    await expect(service.resetPasswordByPath(2, 40, {}, SUPER)).rejects.toThrow(NotFoundException);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });
});
