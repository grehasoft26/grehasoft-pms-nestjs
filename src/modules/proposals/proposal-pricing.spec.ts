import { Test } from '@nestjs/testing';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ProposalsService } from './proposals.service';
import { PrismaService } from '../../core/prisma.service';
import { PdfService } from '../../core/pdf.service';
import { MailerService } from '../../core/mailer.service';
import { normalizeProposalItems, reconcilePricingLines, pricingSnapshot } from './proposal-items';

/**
 * Proposal Builder Phase 0: line pricing (quantity × rate − discount + tax) is calculated and validated by the
 * server, builder_config.pricing always mirrors the saved rows and totals (no stale Builder prices after a
 * modal edit), PDFs price from saved data, and CLIENT users never see drafts.
 */
const staff = { id: 1, is_superuser: true, role: { name: 'SUPER_ADMIN' } };
const clientUser = { id: 40, is_superuser: false, role: { name: 'CLIENT', permissions: [], deleted_at: null } };

const setup = async () => {
  let stored: any = null;
  const pdf = { generateProposalPdf: jest.fn(async () => Buffer.from('%PDF')) };
  const prisma: any = {
    lead: { findUnique: jest.fn(async () => ({ id: 5, name: 'Jane Cooper', company_name: null, client_id: 3 })) },
    proposal: {
      create: jest.fn(async ({ data }: any) => {
        stored = { id: 11, ...data, items: [] };
        return stored;
      }),
      update: jest.fn(async ({ data }: any) => {
        stored = { ...stored, ...data };
        return stored;
      }),
      findUnique: jest.fn(async () => stored && { ...stored, items: [...stored.items] }),
      findMany: jest.fn(async () => []),
      count: jest.fn(async () => 0),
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
    client: { findFirst: jest.fn(async () => ({ id: 3 })) },
  };
  const module = await Test.createTestingModule({
    providers: [
      ProposalsService,
      { provide: PrismaService, useValue: prisma },
      { provide: PdfService, useValue: pdf },
      { provide: MailerService, useValue: {} },
    ],
  }).compile();
  const seed = (s: any) => { stored = s; };
  return { svc: module.get(ProposalsService), prisma, pdf, seed, stored: () => stored };
};

const bad = (fn: () => unknown, message: string) => expect(fn).toThrow(new BadRequestException(message));

describe('normalizeProposalItems', () => {
  it('calculates line totals in paise: quantity × rate − discount + tax', () => {
    const [line] = normalizeProposalItems([{ service: 'SEO', qty: 3, unit: 'month', rate: 333.33, discount: 0.99, tax: 18.01 }]);
    expect(line).toEqual({ service: 'SEO', description: '', cost: 1017.01, qty: 3, unit: 'month', rate: 333.33, discount: 0.99, tax: 18.01 });
  });

  it('accepts "quantity" and fractional quantities', () => {
    expect(normalizeProposalItems([{ service: 'Dev', quantity: 1.5, rate: 1000 }])[0].cost).toBe(1500);
  });

  it('keeps single-cost rows (proposal modal, older clients) as quantity 1, rate = cost', () => {
    expect(normalizeProposalItems([{ service: 'Logo', cost: 2500 }])[0]).toMatchObject({ cost: 2500, qty: 1, rate: 2500, discount: 0, tax: 0 });
    expect(normalizeProposalItems([{ service: 'Logo', cost: '' }])[0].cost).toBe(0);
  });

  it('a quantity with a cost but no rate must still add up (the cost is read as the rate)', () => {
    expect(normalizeProposalItems([{ service: 'Hosting', qty: 1, cost: 500 }])[0]).toMatchObject({ rate: 500, cost: 500 });
    bad(() => normalizeProposalItems([{ service: 'Hosting', qty: 2, cost: 500 }]),
      'Proposal item 1 cost must equal quantity × rate − discount + tax (₹1000.00).');
    expect(normalizeProposalItems([{ service: 'Hosting', qty: 2, rate: 500 }])[0].cost).toBe(1000);
  });

  it('accepts a zero rate and a cost that matches the calculation', () => {
    expect(normalizeProposalItems([{ service: 'Free audit', qty: 1, rate: 0, cost: 0 }])[0].cost).toBe(0);
    expect(normalizeProposalItems([{ service: 'SEO', qty: 2, rate: 500, discount: 100, tax: 18, cost: 918 }])[0].cost).toBe(918);
  });

  it('accepts a discount equal to quantity × rate', () => {
    expect(normalizeProposalItems([{ service: 'Promo', qty: 2, rate: 50, discount: 100 }])[0].cost).toBe(0);
  });

  it.each([
    [{ qty: 0, rate: 10 }, 'Proposal item 1 quantity must be greater than 0.'],
    [{ qty: -1, rate: 10 }, 'Proposal item 1 quantity must be greater than 0.'],
    [{ qty: 'x', rate: 10 }, 'Proposal item 1 quantity must be greater than 0.'],
    [{ qty: 1, rate: -5 }, 'Proposal item 1 rate cannot be negative.'],
    [{ qty: 1, rate: 'abc' }, 'Proposal item 1 rate must be a valid number.'],
    [{ qty: 1, rate: 10, discount: -1 }, 'Proposal item 1 discount cannot be negative.'],
    [{ qty: 1, rate: 10, tax: -1 }, 'Proposal item 1 tax cannot be negative.'],
    [{ qty: 2, rate: 10, discount: 21 }, 'Proposal item 1 discount cannot be greater than quantity × rate (₹20.00).'],
    [{ qty: 1, rate: 10, cost: 11 }, 'Proposal item 1 cost must equal quantity × rate − discount + tax (₹10.00).'],
    [{ qty: 1, rate: 100000000 }, 'Proposal item 1 cost is too large.'],
  ])('rejects %p', (item, message) => {
    bad(() => normalizeProposalItems([{ service: 'X', ...item }]), message);
  });

  it('still rejects a negative single cost with the existing message', () => {
    bad(() => normalizeProposalItems([{ service: 'A', cost: 1 }, { service: 'B', cost: -1 }]), 'Proposal item 2 cost cannot be negative.');
  });
});

describe('reconcilePricingLines', () => {
  const saved = [{ service: 'SEO', description: 'Monthly', cost: 918 }, { service: 'Hosting', description: '', cost: 0 }];

  it('restores matching line metadata onto the saved rows', () => {
    const lines = reconcilePricingLines(saved, [
      { service: 'SEO', cost: 918, qty: 2, unit: 'month', rate: 500, discount: 100, tax: 18 },
      { service: 'Hosting', cost: 0, qty: 1, rate: 0 },
    ]);
    expect(lines[0]).toMatchObject({ qty: 2, unit: 'month', rate: 500, discount: 100, tax: 18, cost: 918, description: 'Monthly' });
  });

  it('drops metadata that no longer matches the saved rows', () => {
    expect(reconcilePricingLines(saved, [{ service: 'SEO', cost: 700, qty: 2, rate: 350 }, { service: 'Hosting', cost: 0 }])[0])
      .toMatchObject({ qty: 1, rate: 918, cost: 918 });
    expect(reconcilePricingLines(saved, [{ service: 'SEO', cost: 918, qty: 3, rate: 500 }, { service: 'Hosting', cost: 0 }])[0])
      .toMatchObject({ qty: 1, rate: 918 }); // does not add up
    expect(reconcilePricingLines(saved, null).map((l) => l.cost)).toEqual([918, 0]);
  });
});

describe('ProposalsService.create — line pricing', () => {
  it('stores the calculated line totals and mirrors them, with the totals, in builder_config.pricing', async () => {
    const { svc, stored } = await setup();
    const res: any = await svc.create(staff, {
      lead: 5,
      title: 'Website',
      discount: 18,
      items: [{ service: 'SEO', qty: 2, unit: 'month', rate: 500, discount: 100, tax: 18 }, { service: 'Hosting', qty: 1, rate: 0 }],
      builder_config: { sections: ['cover', 'pricing'], pricing: { items: [{ service: 'stale', cost: 1 }], subtotal: 1, discount: 0, amount: 1 } },
    });
    expect(res.items.map((i: any) => i.cost)).toEqual([918, 0]);
    expect(res.subtotal).toBe(918);
    expect(res.amount).toBe(900);
    expect(stored().builder_config.sections).toEqual(['cover', 'pricing']);
    expect(stored().builder_config.pricing).toEqual({
      items: [
        { service: 'SEO', description: '', cost: 918, qty: 2, unit: 'month', rate: 500, discount: 100, tax: 18 },
        { service: 'Hosting', description: '', cost: 0, qty: 1, unit: '', rate: 0, discount: 0, tax: 0 },
      ],
      subtotal: 918,
      discount: 18,
      amount: 900,
    });
  });

  it('rejects an inconsistent line with 400 and writes nothing', async () => {
    const { svc, prisma } = await setup();
    const err = await svc.create(staff, { lead: 5, items: [{ service: 'SEO', qty: 2, rate: 500, cost: 900 }] }).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.message).toBe('Proposal item 1 cost must equal quantity × rate − discount + tax (₹1000.00).');
    expect(prisma.proposal.create).not.toHaveBeenCalled();
  });

  it('leaves the config untouched when none is sent (proposal modal)', async () => {
    const { svc, stored } = await setup();
    await svc.create(staff, { lead: 5, items: [{ service: 'Logo', cost: 100 }] });
    expect(stored().builder_config).toEqual({});
  });
});

describe('ProposalsService.update — builder pricing never goes stale', () => {
  const builderProposal = () => ({
    id: 11, lead_id: 5, client_id: 3, title: 'Website', status: 'draft', subtotal: 918, discount: 18, amount: 900,
    items: [{ id: 1, service: 'SEO', description: '', cost: 918 }],
    builder_config: {
      sections: ['pricing'],
      theme: { primary: '#123456' },
      pricing: { items: [{ service: 'SEO', cost: 918, qty: 2, unit: 'month', rate: 500, discount: 100, tax: 18 }], subtotal: 918, discount: 18, amount: 900 },
    },
  });

  it('a proposal-modal edit (items, no config) rewrites the Builder pricing from the saved rows', async () => {
    const { svc, seed, stored } = await setup();
    seed(builderProposal());
    await svc.update(11, staff, { items: [{ service: 'SEO', cost: 1500 }], subtotal: 1500, discount: 0, amount: 1500 });
    expect(stored().builder_config.theme).toEqual({ primary: '#123456' });
    expect(stored().builder_config.pricing).toEqual({
      items: [{ service: 'SEO', description: '', cost: 1500, qty: 1, unit: '', rate: 1500, discount: 0, tax: 0 }],
      subtotal: 1500, discount: 0, amount: 1500,
    });
  });

  it('a discount-only edit keeps the line metadata and updates the totals', async () => {
    const { svc, seed, stored } = await setup();
    seed(builderProposal());
    await svc.update(11, staff, { discount: 118 });
    expect(stored().amount).toBe(800);
    expect(stored().builder_config.pricing.items[0]).toMatchObject({ qty: 2, rate: 500, discount: 100, tax: 18, cost: 918 });
    expect(stored().builder_config.pricing).toMatchObject({ subtotal: 918, discount: 118, amount: 800 });
  });

  it('a Builder save that sends a stale pricing copy gets the authoritative one', async () => {
    const { svc, seed, stored } = await setup();
    seed(builderProposal());
    const config = { ...builderProposal().builder_config, pricing: { items: [], subtotal: 5, discount: 0, amount: 5 } };
    await svc.update(11, staff, { builder_config: config });
    expect(stored().builder_config.pricing).toMatchObject({ subtotal: 918, discount: 18, amount: 900 });
    expect(stored().builder_config.pricing.items[0]).toMatchObject({ qty: 2, cost: 918 });
  });

  it('a title-only edit does not touch the config', async () => {
    const { svc, seed, prisma } = await setup();
    seed(builderProposal());
    await svc.update(11, staff, { title: 'Renamed' });
    expect(prisma.proposal.update.mock.calls[0][0].data).toEqual({ title: 'Renamed' });
  });

  it('a legacy proposal without a config is not given one', async () => {
    const { svc, seed, prisma } = await setup();
    seed({ ...builderProposal(), builder_config: null });
    await svc.update(11, staff, { items: [{ service: 'SEO', cost: 10 }], discount: 0 });
    expect(prisma.proposal.update.mock.calls[0][0].data.builder_config).toBeUndefined();
  });

  it('an invalid line changes nothing', async () => {
    const { svc, seed, prisma } = await setup();
    seed(builderProposal());
    const err = await svc.update(11, staff, { items: [{ service: 'SEO', qty: 1, rate: 10, discount: 11 }] }).catch((e) => e);
    expect(err.message).toBe('Proposal item 1 discount cannot be greater than quantity × rate (₹10.00).');
    expect(prisma.proposal.update).not.toHaveBeenCalled();
    expect(prisma.proposalItem.deleteMany).not.toHaveBeenCalled();
  });
});

describe('ProposalsService PDFs — one source of prices', () => {
  const saved = () => ({
    id: 11, lead_id: 5, client_id: 3, title: 'Website', status: 'sent', subtotal: 1500, discount: 0, amount: 1500,
    items: [{ id: 1, service: 'SEO', description: '', cost: 1500 }],
    builder_config: { sections: ['pricing'], pricing: { items: [{ service: 'SEO', cost: 1500 }], subtotal: 1500, discount: 0, amount: 1500 } },
  });

  it('a download with a posted config keeps the saved pricing', async () => {
    const { svc, seed, pdf } = await setup();
    seed(saved());
    await svc.generatePdfStream(11, staff, { sections: ['cover'], pricing: { items: [{ service: 'SEO', cost: 1 }], subtotal: 1, amount: 1 } });
    const [proposal, config] = (pdf.generateProposalPdf.mock.calls[0] as any[]);
    expect(proposal.amount).toBe(1500);
    expect(config.sections).toEqual(['cover']);
    expect(config.pricing.amount).toBe(1500);
  });

  it('the live preview prices the unsaved rows with the save rules', async () => {
    const { svc, seed, pdf } = await setup();
    seed(saved());
    await svc.previewPdfStream(staff, { id: 11, builder_config: { sections: ['pricing'], pricing: { items: [{ service: 'SEO', qty: 2, rate: 500 }], discount: 100 } } });
    const [proposal, config] = (pdf.generateProposalPdf.mock.calls[0] as any[]);
    expect(proposal).toMatchObject({ subtotal: 1000, discount: 100, amount: 900 });
    expect(proposal.items[0]).toMatchObject({ service: 'SEO', cost: 1000 });
    expect(config.pricing).toEqual(pricingSnapshot(normalizeProposalItems([{ service: 'SEO', qty: 2, rate: 500 }]), { subtotal: 1000, discount: 100, amount: 900 }));
  });

  it('the live preview reports invalid pricing as a 400', async () => {
    const { svc, seed, pdf } = await setup();
    seed(saved());
    const err = await svc.previewPdfStream(staff, { id: 11, builder_config: { pricing: { items: [{ service: 'SEO', cost: 100 }], discount: 150 } } }).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.message).toBe('Discount cannot be greater than the subtotal (₹100.00).');
    expect(pdf.generateProposalPdf).not.toHaveBeenCalled();
  });
});

describe('ProposalsService — CLIENT users never see drafts', () => {
  it('filters drafts out of the client list', async () => {
    const { svc, prisma } = await setup();
    await svc.findAll(clientUser, { all: 'true' });
    expect(prisma.proposal.findMany.mock.calls[0][0].where).toMatchObject({ client_id: 3, NOT: { status: 'draft' } });
  });

  it('staff lists are not filtered', async () => {
    const { svc, prisma } = await setup();
    await svc.findAll(staff, { all: 'true' });
    expect(prisma.proposal.findMany.mock.calls[0][0].where.NOT).toBeUndefined();
  });

  it('reports the client\'s own draft as not found (details and PDF)', async () => {
    const { svc, seed } = await setup();
    seed({ id: 11, client_id: 3, status: 'draft', items: [], subtotal: 0, discount: 0, amount: 0 });
    await expect(svc.findOne(11, clientUser)).rejects.toBeInstanceOf(NotFoundException);
    await expect(svc.generatePdfStream(11, clientUser)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('shows the client\'s own sent proposal, and staff see drafts', async () => {
    const { svc, seed } = await setup();
    seed({ id: 11, client_id: 3, status: 'sent', items: [], subtotal: 0, discount: 0, amount: 0 });
    await expect(svc.findOne(11, clientUser)).resolves.toMatchObject({ id: 11 });
    seed({ id: 11, client_id: 3, status: 'draft', items: [], subtotal: 0, discount: 0, amount: 0 });
    await expect(svc.findOne(11, staff)).resolves.toMatchObject({ id: 11 });
  });

  it('still refuses another client\'s proposal', async () => {
    const { svc, seed } = await setup();
    seed({ id: 11, client_id: 99, status: 'sent', items: [], subtotal: 0, discount: 0, amount: 0 });
    await expect(svc.findOne(11, clientUser)).rejects.toMatchObject({ status: 403 });
  });
});
