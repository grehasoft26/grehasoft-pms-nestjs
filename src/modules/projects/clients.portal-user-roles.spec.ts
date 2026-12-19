import { ClientsService } from './clients.service';

/** Multi-role Phase 1: a client portal account's CLIENT role is written to role_id and user_roles in one call. */
describe('client portal account: user_roles dual-write', () => {
  const build = () => {
    const tx: any = {
      user: { create: jest.fn(async ({ data }: any) => ({ id: 77, ...data })) },
      portalUserAudit: { create: jest.fn(async () => ({})) },
    };
    const prisma: any = {
      client: { findFirst: jest.fn(async () => ({ id: 3, name: 'Acme', email: 'acme@x.test', deleted_at: null })) },
      user: { findFirst: jest.fn(async () => null) },
      role: { findFirst: jest.fn(async () => ({ id: 7, name: 'CLIENT', permissions: ['VIEW_DASHBOARD'], deleted_at: null })) },
      $transaction: jest.fn(async (cb: any) => cb(tx)),
    };
    return { prisma, tx, service: new ClientsService(prisma) };
  };

  it('creates the portal user with role_id = CLIENT and exactly one CLIENT user_roles row, in the same create call', async () => {
    const { tx, service } = build();
    const res = await service.createPortalAccount(3, { username: 'acme', password: 'Secret@123' }, { id: 1 });

    expect(res).toMatchObject({ status: 'success', user_id: 77, username: 'acme' });
    expect(tx.user.create).toHaveBeenCalledTimes(1);
    const data = tx.user.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ role_id: 7, client_id: 3, user_roles: { create: [{ role_id: 7 }] } });
    expect(data.user_roles.create).toHaveLength(1);
  });

  it('a refused request (username taken) writes nothing', async () => {
    const { prisma, tx, service } = build();
    prisma.user.findFirst.mockResolvedValueOnce({ id: 1, username: 'acme' });
    await expect(service.createPortalAccount(3, { username: 'acme', password: 'Secret@123' }, { id: 1 })).rejects.toThrow();
    expect(tx.user.create).not.toHaveBeenCalled();
  });
});
