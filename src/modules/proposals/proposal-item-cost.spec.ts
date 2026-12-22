import { Test } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { ProposalsService } from './proposals.service';
import { PrismaService } from '../../core/prisma.service';
import { PdfService } from '../../core/pdf.service';
import { MailerService } from '../../core/mailer.service';
import { proposalItemCostError, assertValidProposalItemCosts, resolveProposalTotals } from './proposal-items';

/**
 * Proposal item cost (Create/Edit Proposal → Estimated Cost Table): a negative cost is rejected with a clear 400
 * before anything is written; 0 and positive costs (including 2-decimal amounts) are accepted; subtotal is the
 * sum of the item costs and the discount handling is unchanged.
 */
const staff = { id: 1, is_superuser: true, role: { name: 'SUPER_ADMIN' } };

const setup = async () => {
  let stored: any = null;
  const prisma: any = {
    lead: { findUnique: jest.fn(async () => ({ id: 5, name: 'Jane Cooper', company_name: null, client_id: null })) },
    proposal: {
      create: jest.fn(async ({ data }: any) => {
        stored = { id: 11, ...data, items: [] };
        return stored;
      }),
      update: jest.fn(async ({ data }: any) => {
        stored = { ...stored, ...data };
        return stored;
      }),
      findUnique: jest.fn(async () => stored),
    },
    proposalItem: {
      create: jest.fn(async ({ data }: any) => {
        stored.items.push({ id: stored.items.length + 1, ...data });
        return data;
      }),
      deleteMany: jest.fn(async () => {
        stored.items = [];
        return { count: 0 };
      }),
    },
    client: { findFirst: jest.fn() },
  };
  const module = await Test.createTestingModule({
    providers: [
      ProposalsService,
      { provide: PrismaService, useValue: prisma },
      { provide: PdfService, useValue: {} },
      { provide: MailerService, useValue: {} },
    ],
  }).compile();
  const seed = (s: any) => { stored = s; };
  return { svc: module.get(ProposalsService), prisma, seed };
};

const body = (costs: any[], extra: any = {}) => ({
  lead: 5,
  title: 'Website proposal',
  items: costs.map((cost, i) => ({ service: `Service ${i + 1}`, description: '', cost })),
  ...extra,
});

describe('proposalItemCostError', () => {
  it.each([[-1], [-100], [-0.01], ['-1'], ['-100']])('rejects negative cost %p', (cost) => {
    expect(proposalItemCostError(cost, 1)).toBe('Proposal item 1 cost cannot be negative.');
  });

  it.each([[0], ['0'], [100], ['100'], [1499.5], ['2499.99'], [undefined], [null], ['']])('accepts %p', (cost) => {
    expect(proposalItemCostError(cost, 1)).toBeNull();
  });

  it.each([['abc'], [NaN], [Infinity], [true], [{}]])('rejects non-numeric cost %p', (cost) => {
    expect(proposalItemCostError(cost, 3)).toBe('Proposal item 3 cost must be a valid number.');
  });

  it('names the first invalid row', () => {
    expect(() => assertValidProposalItemCosts([{ cost: 100 }, { cost: 0 }, { cost: -5 }, { cost: -1 }])).toThrow(
      new BadRequestException('Proposal item 3 cost cannot be negative.'),
    );
  });
});

describe('ProposalsService.create — item cost', () => {
  it.each([[-1], [-100]])('rejects %p with 400 and writes nothing', async (cost) => {
    const { svc, prisma } = await setup();
    const err = await svc.create(staff, body([100, cost])).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getStatus()).toBe(400);
    expect(err.message).toBe('Proposal item 2 cost cannot be negative.');
    expect(prisma.proposal.create).not.toHaveBeenCalled();
    expect(prisma.proposalItem.create).not.toHaveBeenCalled();
  });

  it('accepts 0 and 100; subtotal and amount follow the items and discount', async () => {
    const { svc } = await setup();
    const res: any = await svc.create(staff, body([0, 100], { discount: 20 }));
    expect(res.items.map((i: any) => i.cost)).toEqual([0, 100]);
    expect(res.subtotal).toBe(100);
    expect(res.discount).toBe(20);
    expect(res.amount).toBe(80);
  });

  it('keeps decimal costs and multi-row totals', async () => {
    const { svc } = await setup();
    const res: any = await svc.create(staff, body([1499.5, 2499.99, 0.51], { discount: 1000 }));
    expect(res.items.map((i: any) => i.cost)).toEqual([1499.5, 2499.99, 0.51]);
    expect(res.subtotal).toBeCloseTo(4000, 2);
    expect(res.amount).toBeCloseTo(3000, 2);
  });
});

describe('ProposalsService.update — item cost', () => {
  const existing = () => ({ id: 11, lead_id: 5, title: 'Old', subtotal: 300, discount: 0, amount: 300, items: [{ id: 1, service: 'A', cost: 300 }] });

  it('rejects a negative cost before updating the proposal or replacing its items', async () => {
    const { svc, prisma, seed } = await setup();
    seed(existing());
    const err = await svc.update(11, staff, body([-1], { subtotal: -1, amount: -1 })).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.message).toBe('Proposal item 1 cost cannot be negative.');
    expect(prisma.proposal.update).not.toHaveBeenCalled();
    expect(prisma.proposalItem.deleteMany).not.toHaveBeenCalled();
    expect(prisma.proposalItem.create).not.toHaveBeenCalled();
  });

  it('accepts 0 and positive costs', async () => {
    const { svc, prisma, seed } = await setup();
    seed(existing());
    const res: any = await svc.update(11, staff, body([0, 250], { subtotal: 250, discount: 50, amount: 200 }));
    expect(prisma.proposal.update).toHaveBeenCalled();
    expect(res.items.map((i: any) => i.cost)).toEqual([0, 250]);
    expect(res.amount).toBe(200);
  });

  it('an update without items is unaffected', async () => {
    const { svc, prisma, seed } = await setup();
    seed(existing());
    await svc.update(11, staff, { title: 'Renamed' });
    expect(prisma.proposal.update).toHaveBeenCalled();
    expect(prisma.proposalItem.deleteMany).not.toHaveBeenCalled();
  });
});

/* ---------------------------------------------- totals ---------------------------------------------- */

describe('resolveProposalTotals', () => {
  const items = (...costs: any[]) => costs.map((cost) => ({ service: 'S', cost }));

  it('calculates subtotal from the items and amount = subtotal − discount', () => {
    expect(resolveProposalTotals({ items: items(0, 100, 2499.99), discount: 99.99 })).toEqual({ subtotal: 2599.99, discount: 99.99, amount: 2500 });
  });

  it('accepts matching submitted totals (float noise within a paisa is fine)', () => {
    expect(resolveProposalTotals({ items: items(0.1, 0.2), subtotal: 0.1 + 0.2, discount: 0.3, amount: 0 })).toEqual({ subtotal: 0.3, discount: 0.3, amount: 0 });
  });

  it('zero-cost items with no discount are valid', () => {
    expect(resolveProposalTotals({ items: items(0, 0), subtotal: 0, discount: 0, amount: 0 })).toEqual({ subtotal: 0, discount: 0, amount: 0 });
  });

  it.each([
    [{ subtotal: -1 }, 'Subtotal cannot be negative.'],
    [{ discount: -1 }, 'Discount cannot be negative.'],
    [{ amount: -1 }, 'Amount cannot be negative.'],
    [{ discount: 'ten' }, 'Discount must be a valid number.'],
  ])('rejects %p', (extra, message) => {
    expect(() => resolveProposalTotals({ items: items(100), ...extra })).toThrow(new BadRequestException(message));
  });

  it('rejects a discount greater than the subtotal', () => {
    expect(() => resolveProposalTotals({ items: items(100, 50), discount: 150.01 })).toThrow(
      new BadRequestException('Discount cannot be greater than the subtotal (₹150.00).'),
    );
  });

  it('rejects a subtotal that does not match the items', () => {
    expect(() => resolveProposalTotals({ items: items(100, 50), subtotal: 200 })).toThrow(
      new BadRequestException('Subtotal must equal the sum of the item costs (₹150.00).'),
    );
  });

  it('rejects an amount that is not subtotal − discount', () => {
    expect(() => resolveProposalTotals({ items: items(100), discount: 10, amount: 100 })).toThrow(
      new BadRequestException('Amount must equal subtotal minus discount (₹90.00).'),
    );
  });

  it('without items, keeps the stored subtotal/discount and validates against them', () => {
    const stored = { subtotal: '300.00', discount: '20.00' };
    expect(resolveProposalTotals({ discount: 50 }, stored)).toEqual({ subtotal: 300, discount: 50, amount: 250 });
    expect(resolveProposalTotals({ amount: 280 }, stored)).toEqual({ subtotal: 300, discount: 20, amount: 280 });
    expect(() => resolveProposalTotals({ discount: 301 }, stored)).toThrow(BadRequestException);
    expect(() => resolveProposalTotals({ subtotal: 500 }, stored)).toThrow(
      new BadRequestException('Subtotal must equal the sum of the item costs (₹300.00); send the items to change it.'),
    );
  });
});

describe('ProposalsService.create — totals', () => {
  it.each([
    [{ discount: 150 }, 'Discount cannot be greater than the subtotal (₹100.00).'],
    [{ subtotal: -100 }, 'Subtotal cannot be negative.'],
    [{ discount: -5 }, 'Discount cannot be negative.'],
    [{ amount: -1 }, 'Amount cannot be negative.'],
    [{ subtotal: 100, discount: 10, amount: 100 }, 'Amount must equal subtotal minus discount (₹90.00).'],
    [{ subtotal: 999 }, 'Subtotal must equal the sum of the item costs (₹100.00).'],
  ])('rejects %p with 400 and writes nothing', async (extra, message) => {
    const { svc, prisma } = await setup();
    const err = await svc.create(staff, body([0, 100], extra)).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getStatus()).toBe(400);
    expect(err.message).toBe(message);
    expect(prisma.proposal.create).not.toHaveBeenCalled();
    expect(prisma.proposalItem.create).not.toHaveBeenCalled();
  });

  it('stores the server-calculated totals for a consistent request', async () => {
    const { svc, prisma } = await setup();
    await svc.create(staff, body([0, 1500, 999.5], { subtotal: 2499.5, discount: 499.5, amount: 2000 }));
    const data = prisma.proposal.create.mock.calls[0][0].data;
    expect([data.subtotal, data.discount, data.amount]).toEqual([2499.5, 499.5, 2000]);
  });

  it('a discount equal to the subtotal is allowed (amount 0)', async () => {
    const { svc } = await setup();
    const res: any = await svc.create(staff, body([250], { discount: 250 }));
    expect(res.amount).toBe(0);
  });
});

describe('ProposalsService.update — totals', () => {
  const original = () => ({
    id: 11, lead_id: 5, title: 'Old', subtotal: '300.00', discount: '20.00', amount: '280.00',
    items: [{ id: 1, service: 'A', cost: '300.00' }],
  });

  it.each([
    [{ items: [{ service: 'A', cost: 100 }], discount: 150 }, 'Discount cannot be greater than the subtotal (₹100.00).'],
    [{ discount: 301 }, 'Discount cannot be greater than the subtotal (₹300.00).'],
    [{ subtotal: -1 }, 'Subtotal cannot be negative.'],
    [{ discount: -1 }, 'Discount cannot be negative.'],
    [{ amount: -280 }, 'Amount cannot be negative.'],
    [{ amount: 999 }, 'Amount must equal subtotal minus discount (₹280.00).'],
    [{ subtotal: 1000, amount: 980 }, 'Subtotal must equal the sum of the item costs (₹300.00); send the items to change it.'],
    [{ items: [{ service: 'A', cost: 100 }], subtotal: 100, discount: 0, amount: 90 }, 'Amount must equal subtotal minus discount (₹100.00).'],
  ])('rejects %p and leaves the proposal unchanged', async (patch, message) => {
    const { svc, prisma, seed } = await setup();
    const before = original();
    seed(before);
    const snapshot = JSON.parse(JSON.stringify(before));
    const err = await svc.update(11, staff, { title: 'Changed', ...patch }).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.message).toBe(message);
    expect(prisma.proposal.update).not.toHaveBeenCalled();
    expect(prisma.proposalItem.deleteMany).not.toHaveBeenCalled();
    expect(prisma.proposalItem.create).not.toHaveBeenCalled();
    expect(before).toEqual(snapshot);
  });

  it('a valid update with items stores the recalculated totals', async () => {
    const { svc, prisma, seed } = await setup();
    seed(original());
    const res: any = await svc.update(11, staff, body([0, 400, 100.25], { subtotal: 500.25, discount: 0.25, amount: 500 }));
    expect(prisma.proposal.update.mock.calls[0][0].data).toMatchObject({ subtotal: 500.25, discount: 0.25, amount: 500 });
    expect(res.items.map((i: any) => i.cost)).toEqual([0, 400, 100.25]);
  });

  it('a discount-only update recalculates amount from the stored subtotal', async () => {
    const { svc, prisma, seed } = await setup();
    seed(original());
    await svc.update(11, staff, { discount: 50 });
    expect(prisma.proposal.update.mock.calls[0][0].data).toEqual({ subtotal: 300, discount: 50, amount: 250 });
    expect(prisma.proposalItem.deleteMany).not.toHaveBeenCalled();
  });

  it('an update without items or totals does not touch the stored totals', async () => {
    const { svc, prisma, seed } = await setup();
    seed(original());
    await svc.update(11, staff, { title: 'Renamed', status: 'sent' });
    expect(prisma.proposal.update.mock.calls[0][0].data).toEqual({ title: 'Renamed', status: 'sent' });
  });
});
