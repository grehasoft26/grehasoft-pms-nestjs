import * as path from 'path';
import { ConflictException } from '@nestjs/common';
import { PrismaService } from '../../core/prisma.service';
import { ProposalTemplatesService } from './proposal-templates.service';

/**
 * Activation race against a REAL local MySQL/MariaDB database (the row locks are the database's own).
 *
 * Skipped unless RUN_DB_TESTS=1. Refuses to run unless DATABASE_URL points at localhost / 127.0.0.1.
 * It creates templates whose service_key starts with "it-race-" and deletes them again after each test.
 *
 *   RUN_DB_TESTS=1 npx jest proposal-templates.activation.db
 *
 * The CRM conflict query is slowed down (DELAY_MS after its result) so that concurrent requests are all inside
 * the check-then-write window at the same time: without the activation lock they would all pass the check.
 */
const RUN = process.env.RUN_DB_TESTS === '1';
const describeDb = RUN ? describe : describe.skip;
const DELAY_MS = 300;
const PREFIX = 'it-race-';
const ADMIN = { id: 1 };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isConflictCheck = (args: any) => args?.where?.is_active === true && args?.where?.id?.not !== undefined;

/** Pass-through proxy whose transaction clients answer the CRM conflict query slowly. */
function slowConflictCheck(prisma: PrismaService): PrismaService {
  const bindAll = <T extends object>(target: T, override: (prop: string | symbol) => unknown): T =>
    new Proxy(target, {
      get(t, prop) {
        const special = override(prop);
        if (special !== undefined) return special;
        const value = Reflect.get(t, prop, t);
        return typeof value === 'function' ? value.bind(t) : value;
      },
    });
  const slowTx = (tx: any) =>
    bindAll(tx, (prop) =>
      prop === 'proposalTemplate'
        ? bindAll(tx.proposalTemplate, (p) =>
            p === 'findMany'
              ? async (args: any) => {
                  const rows = await tx.proposalTemplate.findMany(args);
                  if (isConflictCheck(args)) await sleep(DELAY_MS);
                  return rows;
                }
              : undefined,
          )
        : undefined,
    );
  return bindAll(prisma, (prop) =>
    prop === '$transaction' ? (fn: any, options: any) => prisma.$transaction((tx: any) => fn(slowTx(tx)), options) : undefined,
  );
}

describeDb('ProposalTemplatesService activation race (real local database)', () => {
  let prisma: PrismaService;
  let service: ProposalTemplatesService;
  let counter = 0;

  beforeAll(async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    require('dotenv').config({ path: path.resolve(__dirname, '../../../.env') });
    const host = new URL(String(process.env.DATABASE_URL)).hostname;
    if (!['localhost', '127.0.0.1'].includes(host)) throw new Error('Refusing to run: DATABASE_URL is not a local database.');
    prisma = new PrismaService();
    await prisma.$connect();
    service = new ProposalTemplatesService(slowConflictCheck(prisma), {} as any); // no PDFs in this spec
  });

  const cleanup = async () => {
    await prisma.proposalTemplateVersion.deleteMany({ where: { template: { service_key: { startsWith: PREFIX } } } });
    await prisma.proposalTemplate.deleteMany({ where: { service_key: { startsWith: PREFIX } } });
  };
  afterEach(cleanup);
  afterAll(async () => {
    if (!prisma) return;
    await cleanup();
    await prisma.$disconnect();
  });

  /** A published, inactive template with these CRM services. */
  const candidate = async (crm: string[]) => {
    counter += 1;
    const t = await service.create(
      {
        name: `IT race ${counter}`,
        service_key: `${PREFIX}${counter}`,
        crm_services: crm,
        content: { sections: ['cover', 'b_intro'], blocks: { b_intro: { type: 'TEXT', title: 'Intro', data: { text: `v${counter}` } } } },
      },
      ADMIN,
    );
    await service.publish(t.id, { revision: 0 }, ADMIN);
    return t.id;
  };
  const activeOf = async (ids: number[]) =>
    (await prisma.proposalTemplate.findMany({ where: { id: { in: ids }, is_active: true }, select: { id: true } })).map((t) => t.id);
  const statuses = (results: PromiseSettledResult<unknown>[]) => results.map((r) => r.status).sort();
  const reasons = (results: PromiseSettledResult<unknown>[]) =>
    results.filter((r): r is PromiseRejectedResult => r.status === 'rejected').map((r) => r.reason);

  it('two concurrent activations claiming the same service: one succeeds, the other gets 409', async () => {
    const ids = [await candidate(['SEO']), await candidate(['SEO'])];
    const started = Date.now();
    const results = await Promise.allSettled(ids.map((id) => service.activate(id)));
    const elapsed = Date.now() - started;

    expect(statuses(results)).toEqual(['fulfilled', 'rejected']);
    expect(reasons(results)[0]).toBeInstanceOf(ConflictException);
    expect(reasons(results)[0].message).toMatch(/already used by another active template/);
    expect(await activeOf(ids)).toHaveLength(1);
    // The checks ran one after the other (the second waited for the first's lock)
    expect(elapsed).toBeGreaterThanOrEqual(2 * DELAY_MS - 20);
  });

  it('overlap in different casing / whitespace: one succeeds, the other gets 409', async () => {
    const ids = [await candidate(['Local SEO', 'Google Ads']), await candidate(['  local seo ', 'Meta Ads'])];
    const results = await Promise.allSettled(ids.map((id) => service.activate(id)));
    expect(statuses(results)).toEqual(['fulfilled', 'rejected']);
    expect(reasons(results)[0]).toBeInstanceOf(ConflictException);
    expect(await activeOf(ids)).toHaveLength(1);
  });

  it('four concurrent activations of the same service: exactly one wins', async () => {
    const ids = [await candidate(['SEO']), await candidate(['seo']), await candidate([' SEO ']), await candidate(['Seo', 'Web'])];
    const results = await Promise.allSettled(ids.map((id) => service.activate(id)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(reasons(results).every((e) => e instanceof ConflictException)).toBe(true);
    expect(await activeOf(ids)).toHaveLength(1);
  });

  it('concurrent activations with non-overlapping services all succeed', async () => {
    const ids = [await candidate(['SEO']), await candidate(['Business Website']), await candidate([])];
    const results = await Promise.allSettled(ids.map((id) => service.activate(id)));
    expect(statuses(results)).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
    expect((await activeOf(ids)).sort()).toEqual([...ids].sort());
  });

  it('changing the CRM services of an active template races safely with an activation', async () => {
    const a = await candidate(['Business Website']);
    const b = await candidate(['SEO']);
    await service.activate(a);
    const results = await Promise.allSettled([service.update(a, { crm_services: ['seo'] }), service.activate(b)]);
    expect(statuses(results)).toEqual(['fulfilled', 'rejected']);
    const active = await prisma.proposalTemplate.findMany({ where: { id: { in: [a, b] }, is_active: true }, select: { crm_services: true } });
    const seoClaims = active.flatMap((t) => (t.crm_services as string[]) ?? []).filter((s) => s.trim().toLowerCase() === 'seo');
    expect(seoClaims).toHaveLength(1);
  });

  it('an archive running during an activation never leaves an archived template active', async () => {
    const a = await candidate(['SEO']);
    await Promise.allSettled([service.activate(a), (async () => (await sleep(50), service.archive(a)))()]);
    const row = await prisma.proposalTemplate.findUnique({ where: { id: a }, select: { is_active: true, archived_at: true } });
    expect(row!.archived_at).not.toBeNull();
    expect(row!.is_active).toBe(false);
  });
});
