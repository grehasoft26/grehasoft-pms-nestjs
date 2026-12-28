import { Test } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { ProposalsService } from './proposals.service';
import { PrismaService } from '../../core/prisma.service';
import { PdfService } from '../../core/pdf.service';
import { MailerService } from '../../core/mailer.service';
import { normalizeProposalItems, pricingSnapshot } from './proposal-items';
import {
  assertValidProposalBlocks,
  materializeTemplateProposal,
  mergeTemplatePricing,
  parseTemplateId,
  withServerOwnedKeys,
} from './proposal-template';
import { templateContentSha256, validateTemplateContent } from '../proposal-templates/template-content';
import { buildTemplatePreview } from '../proposal-templates/template-preview';

/**
 * Proposal Template Management, Phase 5: proposals created from a published template version.
 * - POST /proposals {template_id}: the server materializes the latest published version of an active template
 *   (placeholders, cover, merged pricing, server-owned source_template); client content/metadata is ignored.
 * - Updates, downloads and previews keep content_schema / source_template from the stored proposal.
 * - Legacy proposals (no content_schema) are unchanged.
 */
const staff = { id: 7, is_superuser: true, role: { name: 'SUPER_ADMIN' } };
const clientUser = { id: 40, is_superuser: false, role: { name: 'CLIENT', permissions: [], deleted_at: null } };

const CONTENT = {
  style: { template: 'modern', colors: { primary: '#112233' } },
  cover: { subtitle: 'SEO Proposal', place: 'Kochi' },
  sections: ['cover', 'b_intro', 'b_pricing', 'b_terms'],
  blocks: {
    b_intro: {
      type: 'RICH_TEXT',
      title: 'Hello {{client_company}}',
      data: { html: '<p>Dear {{client_name}}, {{service_name}} for {{proposal_title}} ({{lead_name}})</p>' },
    },
    b_pricing: { type: 'PRICING_TABLE', title: 'Investment', data: { show_line_detail: true, show_tax_column: false } },
    b_terms: {
      type: 'TERMS_LIST',
      title: 'Terms',
      locked: true,
      data: { clauses: [{ title: 'Payment', body: 'Total {{proposal_total}}' }], numbered: true },
    },
    b_off: { type: 'TEXT', title: 'Optional', data: { text: 'Kept but disabled' } },
  },
  pricing_defaults: { currency: 'INR', items: [{ service: 'SEO Setup', qty: 1, rate: 15000 }], discount: 1000, fill_selected_services: true },
};

const SOURCE = { template_id: 4, version_id: 17, version_number: 3, service_key: 'seo', template_name: 'SEO', content_sha256: 'a'.repeat(64) };
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

describe('template content fixture', () => {
  it('is publishable (the materializer only ever sees published content)', () => {
    expect(validateTemplateContent(CONTENT, 'publish')).toMatchObject({ valid: true, errors: {} });
  });
});

describe('parseTemplateId', () => {
  it('accepts positive integers (numbers or digit strings) and treats absence as "no template"', () => {
    expect(parseTemplateId(undefined)).toBeUndefined();
    expect(parseTemplateId(null)).toBeUndefined();
    expect(parseTemplateId('')).toBeUndefined();
    expect(parseTemplateId(4)).toBe(4);
    expect(parseTemplateId(' 12 ')).toBe(12);
  });

  it.each([[0], [-1], [1.5], ['abc'], ['4x'], [true], [{}], [[4]], [Number.NaN]])('rejects %p with a controlled 400', (raw) => {
    expect(() => parseTemplateId(raw)).toThrow(BadRequestException);
    try {
      parseTemplateId(raw);
    } catch (e: any) {
      expect(e.getResponse()).toEqual({ template_id: ['Invalid template specified.'] });
    }
  });
});

describe('mergeTemplatePricing', () => {
  const selected = [{ service: 'seo setup ', qty: 1, rate: 0 }, { service: 'Logo Design', qty: 1, rate: 0 }, { service: 'Logo design', qty: 1, rate: 0 }];

  it('appends selected services not already a template row (case-insensitive, trimmed) when asked to', () => {
    const { rows, discount } = mergeTemplatePricing(CONTENT.pricing_defaults, selected);
    expect(rows.map((r: any) => r.service)).toEqual(['SEO Setup', 'Logo Design']);
    expect(discount).toBe(1000);
  });

  it('keeps only the template rows when fill_selected_services is off', () => {
    const { rows } = mergeTemplatePricing({ ...CONTENT.pricing_defaults, fill_selected_services: false }, selected);
    expect(rows.map((r: any) => r.service)).toEqual(['SEO Setup']);
  });

  it('a template without default rows keeps the selected services and applies no discount', () => {
    const { rows, discount } = mergeTemplatePricing({ discount: 0 }, selected);
    expect(rows.map((r: any) => r.service)).toEqual(['seo setup ', 'Logo Design']);
    expect(discount).toBe(0);
    expect(mergeTemplatePricing(undefined, undefined)).toEqual({ rows: [], discount: 0 });
  });
});

describe('materializeTemplateProposal', () => {
  const now = new Date('2026-12-23T10:00:00.000Z');
  const run = (over: Partial<Parameters<typeof materializeTemplateProposal>[0]> = {}) =>
    materializeTemplateProposal({
      content: clone(CONTENT),
      source: SOURCE,
      proposalTitle: 'Acme SEO',
      clientName: 'Jane Cooper',
      clientCompany: 'Acme Ltd',
      leadName: 'Jane Cooper',
      serviceName: 'SEO',
      selectedItems: [{ service: 'SEO', qty: 1, rate: 0 }],
      appliedById: 7,
      now,
      ...over,
    });

  it('copies the version: style, typed blocks with their ids, the section order and disabled blocks', () => {
    const { builderConfig } = run();
    expect(builderConfig.content_schema).toBe(1);
    expect(builderConfig.template).toBe('modern');
    expect(builderConfig.colors).toEqual({ primary: '#112233' });
    expect(builderConfig.sections).toEqual(['cover', 'b_intro', 'b_pricing', 'b_terms']);
    expect(Object.keys(builderConfig.blocks)).toEqual(['b_intro', 'b_pricing', 'b_terms', 'b_off']);
    expect(builderConfig.blocks.b_terms).toEqual({ ...CONTENT.blocks.b_terms, data: CONTENT.blocks.b_terms.data });
    expect(builderConfig).not.toHaveProperty('pricing_defaults');
  });

  it('fills the fill-once placeholders and keeps the render-time ones', () => {
    const { builderConfig } = run();
    expect(builderConfig.blocks.b_intro.title).toBe('Hello Acme Ltd');
    expect(builderConfig.blocks.b_intro.data.html).toBe('<p>Dear Jane Cooper, SEO for Acme SEO (Jane Cooper)</p>');
    expect(builderConfig.blocks.b_terms.data.clauses[0].body).toBe('Total {{proposal_total}}');
  });

  it('filled values can never introduce a new placeholder', () => {
    const { builderConfig } = run({ clientCompany: '{{proposal_total}} Corp' });
    expect(builderConfig.blocks.b_intro.title).toBe('Hello proposal_total Corp');
  });

  it('builds the cover from the template and the lead', () => {
    const { builderConfig } = run();
    expect(builderConfig.cover_page).toEqual({
      subtitle: 'SEO Proposal',
      place: 'Kochi',
      title: 'Acme SEO Proposal',
      autoTitle: true,
      preparedForName: 'Jane Cooper',
      preparedForCompany: 'Acme Ltd',
      proposalId: '',
      proposalDate: 'December 23, 2026',
    });
  });

  it('prices through the proposal rules: template rows + selected services, template discount, mirror snapshot', () => {
    const { lines, totals, builderConfig } = run();
    expect(lines.map((l) => [l.service, l.cost])).toEqual([['SEO Setup', 15000], ['SEO', 0]]);
    expect(totals).toEqual({ subtotal: 15000, discount: 1000, amount: 14000 });
    expect(builderConfig.pricing).toEqual(pricingSnapshot(lines, totals));
  });

  it('records the server-owned source reference', () => {
    expect(run().builderConfig.source_template).toEqual({ ...SOURCE, applied_at: '2026-12-23T10:00:00.000Z', applied_by_id: 7 });
  });

  it('refuses content that is not valid template content (controlled 400 on template_id)', () => {
    const broken = clone(CONTENT) as any;
    broken.blocks.b_intro.type = 'EVAL';
    const err = (() => {
      try {
        run({ content: broken });
      } catch (e) {
        return e as BadRequestException;
      }
    })();
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as any).getResponse().template_id[0]).toMatch(/cannot be used/);
  });

  it('rejects selected rows the proposal rules reject (400 before anything is written)', () => {
    expect(() => run({ selectedItems: [{ service: 'Hosting', qty: 1, rate: -5 }] })).toThrow('Proposal item 2 rate cannot be negative.');
  });

  describe('the filled content always passes the rules of every later save (audit M1)', () => {
    const errorOf = (fn: () => unknown) => {
      try {
        fn();
      } catch (e) {
        return e as BadRequestException;
      }
      throw new Error('expected a 400');
    };

    it('boundary: a filled title of exactly the limit is accepted, one character more is refused (400, named field)', () => {
      // Block title "Hello {{client_company}}": 6 characters + the company, at most 120
      const atLimit = run({ clientCompany: 'C'.repeat(114) });
      expect(atLimit.builderConfig.blocks.b_intro.title).toHaveLength(120);
      expect(() => assertValidProposalBlocks(atLimit.builderConfig)).not.toThrow();

      const err = errorOf(() => run({ clientCompany: 'C'.repeat(115) }));
      expect(err).toBeInstanceOf(BadRequestException);
      const message = (err as any).getResponse().template_id[0];
      expect(message).toContain('The template "SEO" cannot be filled in for this lead');
      expect(message).toContain('(title): At most 120 characters are allowed.');
      expect(message).toContain('{{client_company}}');
    });

    it('a very long company name is refused before anything is built (never an unsaveable proposal)', () => {
      expect(() => run({ clientCompany: 'Acme '.repeat(200) })).toThrow(BadRequestException);
    });

    it('a missing company falls back to the client name (the cover keeps the real, empty company)', () => {
      const { builderConfig } = run({ clientCompany: '' });
      expect(builderConfig.blocks.b_intro.title).toBe('Hello Jane Cooper');
      expect(builderConfig.cover_page.preparedForCompany).toBe('');
      expect(() => assertValidProposalBlocks(builderConfig)).not.toThrow();
      // Whitespace-only counts as missing; an empty client name falls back to the lead name
      expect(run({ clientCompany: '   ', clientName: '', leadName: 'Lee Lead' }).builderConfig.blocks.b_intro.title).toBe('Hello Lee Lead');
    });

    it('a required field that is only a placeholder with no value anywhere is a 400, not an empty block', () => {
      const content = clone(CONTENT) as any;
      content.blocks.b_off = { type: 'TEXT', title: 'Company', data: { text: '{{client_company}}' } };
      content.sections = [...content.sections, 'b_off'];
      const err = errorOf(() => run({ content, clientCompany: '', clientName: '', leadName: '' }));
      expect((err as any).getResponse().template_id[0]).toContain('the "Company" block (data.text): Required.');
    });

    it('special characters never become markup or placeholders and pass the rich-text rules', () => {
      const { builderConfig } = run({ clientCompany: 'ACME <Labs> & Sons', clientName: '<b>Jane</b>\n\tCooper {{x}}' });
      expect(builderConfig.blocks.b_intro.title).toBe('Hello ACME ‹Labs› & Sons');
      expect(builderConfig.blocks.b_intro.data.html).toBe('<p>Dear ‹b›Jane‹/b› Cooper x, SEO for Acme SEO (Jane Cooper)</p>');
      expect(() => assertValidProposalBlocks(builderConfig)).not.toThrow();
    });

    it('every materialized proposal passes the save rules (several inputs)', () => {
      for (const over of [
        {},
        { clientCompany: '' },
        { clientCompany: 'Ünïcødé Ltd — “quotes”' },
        { proposalTitle: 'A'.repeat(200) }, // used only in the rich text (20 000) and the cover
        { serviceName: '' },
      ]) {
        expect(() => assertValidProposalBlocks(run(over).builderConfig)).not.toThrow();
      }
    });

    it('a version whose blocks no longer pass the publish rules is refused as a template problem', () => {
      const content = clone(CONTENT) as any;
      content.blocks.b_intro.data.html = '   '; // structurally fine, semantically empty
      const err = errorOf(() => run({ content }));
      expect((err as any).getResponse().template_id[0]).toMatch(/cannot be used; ask an administrator to publish it again/);
    });
  });

  it('shares its builder_config shape with the template preview (same renderer input)', () => {
    const preview = buildTemplatePreview(clone(CONTENT));
    const { builderConfig } = run();
    expect(Object.keys(builderConfig).filter((k) => k !== 'source_template')).toEqual(Object.keys(preview.builderConfig));
  });
});

describe('withServerOwnedKeys', () => {
  const stored = { content_schema: 1, source_template: { template_id: 4, version_id: 17 }, blocks: { b_a: { type: 'TEXT' } }, sections: ['b_a'] };

  it('puts back the stored template keys over forged or dropped client values', () => {
    const next = withServerOwnedKeys({ sections: ['b_a'], content_schema: 2, source_template: { template_id: 99 }, blocks: { b_a: { type: 'TEXT', title: 'x' } } }, stored);
    expect(next.content_schema).toBe(1);
    expect(next.source_template).toEqual({ template_id: 4, version_id: 17 });
    expect(next.blocks).toEqual({ b_a: { type: 'TEXT', title: 'x' } });
    const dropped = withServerOwnedKeys({ sections: ['b_a'] }, stored);
    expect(dropped.content_schema).toBe(1);
    expect(dropped.source_template).toEqual(stored.source_template);
    expect(dropped.blocks).toEqual(stored.blocks);
  });

  it('removes template keys a client tries to add to a legacy proposal', () => {
    const next = withServerOwnedKeys({ sections: ['cover'], content_schema: 1, source_template: { template_id: 4 }, blocks: {} }, { sections: ['cover'] });
    expect(next).toEqual({ sections: ['cover'] });
    expect(withServerOwnedKeys({ a: 1 }, null)).toEqual({ a: 1 });
  });

  it('does not modify the client object', () => {
    const posted = { content_schema: 9 };
    withServerOwnedKeys(posted, {});
    expect(posted).toEqual({ content_schema: 9 });
  });
});

describe('assertValidProposalBlocks', () => {
  const config = () => materializeTemplateProposal({
    content: clone(CONTENT), source: SOURCE, proposalTitle: 'Acme', clientName: 'J', clientCompany: 'A', leadName: 'J', serviceName: 'SEO', selectedItems: [], appliedById: 1,
  }).builderConfig;

  it('accepts materialized content and edits that keep it valid', () => {
    const c = config();
    c.blocks.b_intro.data.html = '<p>Edited</p>';
    c.sections = ['cover', 'b_terms', 'b_intro', 'b_off'];
    expect(() => assertValidProposalBlocks(c)).not.toThrow();
  });

  it('rejects invalid blocks with path-keyed errors (structural and publish-level rules)', () => {
    const c = config();
    c.blocks.b_intro.data.html = '<script>x</script>';
    c.blocks.b_terms.data.clauses[0].title = '';
    c.sections.push('b_missing');
    const err: any = (() => { try { assertValidProposalBlocks(c); } catch (e) { return e; } })();
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse().message).toBe('The proposal content is invalid.');
    expect(Object.keys(err.getResponse().errors).sort()).toEqual(['blocks.b_intro.data.html', 'blocks.b_terms.data.clauses[0].title', 'sections[4]']);
  });

  it('rejects an unsupported content schema', () => {
    const c = config();
    c.content_schema = 2;
    expect(() => assertValidProposalBlocks(c)).toThrow('Unsupported proposal content schema 2.');
  });
});

/* ------------------------------------------------ the service ------------------------------------------------ */

const setup = async () => {
  let stored: any = null;
  let template: any = {
    id: 4,
    name: 'SEO',
    service_key: 'seo',
    crm_services: ['SEO', 'Search Engine Optimisation'],
    is_active: true,
    archived_at: null,
    versions: [{ id: 17, version_number: 3, schema_version: 1, content: clone(CONTENT), content_sha256: templateContentSha256(CONTENT) }],
  };
  const pdf = { generateProposalPdf: jest.fn(async () => Buffer.from('%PDF')) };
  const prisma: any = {
    lead: {
      findUnique: jest.fn(async () => ({ id: 5, name: 'Jane Cooper', company_name: null, client_id: 3, service_required: ['Other: Branding', 'SEO'] })),
    },
    client: {
      findFirst: jest.fn(async () => ({ id: 3 })),
      findUnique: jest.fn(async () => ({ name: 'Acme Holdings', company_name: 'Acme Ltd' })),
    },
    proposalTemplate: { findUnique: jest.fn(async () => template && clone(template)) },
    proposal: {
      create: jest.fn(async ({ data }: any) => {
        stored = { id: 11, ...clone(data), items: [] };
        return stored;
      }),
      update: jest.fn(async ({ data }: any) => {
        stored = { ...stored, ...clone(data) };
        return stored;
      }),
      findUnique: jest.fn(async () => stored && clone(stored)),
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
  };
  const module = await Test.createTestingModule({
    providers: [
      ProposalsService,
      { provide: PrismaService, useValue: prisma },
      { provide: PdfService, useValue: pdf },
      { provide: MailerService, useValue: { sendMail: jest.fn(async () => true) } },
    ],
  }).compile();
  return {
    svc: module.get(ProposalsService),
    prisma,
    pdf,
    stored: () => stored,
    seed: (s: any) => { stored = s; },
    setTemplate: (t: any) => { template = t; },
    template: () => template,
  };
};

const writes = (prisma: any) =>
  prisma.proposal.create.mock.calls.length + prisma.proposal.update.mock.calls.length + prisma.proposalItem.create.mock.calls.length + prisma.proposalItem.deleteMany.mock.calls.length;

const createBody = (over: any = {}) => ({
  lead: 5,
  title: 'Acme SEO',
  status: 'draft',
  items: [{ service: 'SEO', qty: 1, rate: 0 }, { service: 'Branding', qty: 1, rate: 0 }],
  template_id: 4,
  ...over,
});

describe('POST /proposals with template_id', () => {
  it('materializes the latest published version server-side into a new draft', async () => {
    const { svc, prisma, stored } = await setup();
    const res: any = await svc.create(staff, createBody());
    expect(prisma.proposalTemplate.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 4 } }));
    const row = stored();
    expect(row.status).toBe('draft');
    expect(row.title).toBe('Acme SEO');
    expect(row.builder_config.content_schema).toBe(1);
    expect(row.builder_config.sections).toEqual(CONTENT.sections);
    expect(row.builder_config.source_template).toMatchObject({ template_id: 4, version_id: 17, version_number: 3, service_key: 'seo', template_name: 'SEO', applied_by_id: 7 });
    expect(row.builder_config.source_template.content_sha256).toBe(templateContentSha256(CONTENT));
    // Lead / client values; {{service_name}} = the requested service the template is mapped to
    expect(row.builder_config.blocks.b_intro.title).toBe('Hello Acme Ltd');
    expect(row.builder_config.blocks.b_intro.data.html).toBe('<p>Dear Jane Cooper, SEO for Acme SEO (Jane Cooper)</p>');
    expect(row.builder_config.cover_page).toMatchObject({ title: 'Acme SEO Proposal', preparedForName: 'Jane Cooper', preparedForCompany: 'Acme Ltd' });
    // Pricing: template rows + the selected services, totals by the proposal rules
    expect(row.items.map((i: any) => [i.service, Number(i.cost)])).toEqual([['SEO Setup', 15000], ['SEO', 0], ['Branding', 0]]);
    expect([Number(row.subtotal), Number(row.discount), Number(row.amount)]).toEqual([15000, 1000, 14000]);
    expect(res).toMatchObject({ id: 11, status: 'draft', amount: 14000 });
  });

  it('a lead whose details would make the content unsaveable is refused with a named field, nothing written (M1)', async () => {
    const { svc, prisma } = await setup();
    prisma.lead.findUnique.mockResolvedValueOnce({ id: 5, name: 'Jane Cooper', company_name: 'X'.repeat(115), client_id: 3, service_required: ['SEO'] });
    await expect(svc.create(staff, createBody())).rejects.toMatchObject({
      response: { template_id: [expect.stringContaining('cannot be filled in for this lead')] },
    });
    expect(writes(prisma)).toBe(0);
  });

  it('a lead without any company gets the lead name in {{client_company}} and stays saveable (M1)', async () => {
    const { svc, prisma, stored } = await setup();
    prisma.lead.findUnique.mockResolvedValueOnce({ id: 5, name: 'Jane Cooper', company_name: null, client_id: null, service_required: ['SEO'] });
    await svc.create(staff, createBody());
    expect(stored().builder_config.blocks.b_intro.title).toBe('Hello Jane Cooper');
    expect(() => assertValidProposalBlocks(stored().builder_config)).not.toThrow();
  });

  it('{{service_name}} is the requested service the template is mapped to ("Other: X" matches "X")', async () => {
    const { svc, stored, setTemplate, template } = await setup();
    setTemplate({ ...template(), crm_services: ['Other: Branding'] });
    await svc.create(staff, createBody());
    expect(stored().builder_config.blocks.b_intro.data.html).toBe('<p>Dear Jane Cooper, Branding for Acme SEO (Jane Cooper)</p>');
    const unmapped = await setup();
    unmapped.setTemplate({ ...unmapped.template(), crm_services: ['Logo Design'] });
    await unmapped.svc.create(staff, createBody());
    // Not mapped to any requested service: the first requested service
    expect(unmapped.stored().builder_config.blocks.b_intro.data.html).toBe('<p>Dear Jane Cooper, SEO for Acme SEO (Jane Cooper)</p>');
  });

  it('ignores template content, source metadata and pricing sent by the client', async () => {
    const { svc, stored } = await setup();
    await svc.create(staff, createBody({
      subtotal: 1, discount: 0, amount: 1,
      builder_config: {
        content_schema: 1,
        source_template: { template_id: 99, version_id: 1, version_number: 1 },
        sections: ['b_evil'],
        blocks: { b_evil: { type: 'TEXT', title: 'Forged', data: { text: 'forged' } } },
        pricing: { items: [{ service: 'Forged', cost: 1 }], subtotal: 1, amount: 1 },
        template: 'classic',
      },
    }));
    const config = stored().builder_config;
    expect(config.source_template.template_id).toBe(4);
    expect(config.blocks).not.toHaveProperty('b_evil');
    expect(config.sections).toEqual(CONTENT.sections);
    expect(config.template).toBe('modern');
    expect(config.pricing.amount).toBe(14000);
  });

  it.each([
    ['a missing template', null, 'The selected template does not exist.'],
    ['an archived template', { archived_at: new Date(), is_active: false }, 'The selected template is archived and cannot be used for new proposals.'],
    ['an inactive template', { is_active: false }, 'The selected template is not active and cannot be used for new proposals.'],
    ['an unpublished template', { versions: [] }, 'The selected template has no published version yet.'],
    ['an unsupported schema', { versions: [{ id: 17, version_number: 3, schema_version: 2, content: {}, content_sha256: 'x' }] }, 'The selected template version uses an unsupported content schema.'],
  ])('refuses %s with a controlled 400 and writes nothing', async (_label, change, message) => {
    const { svc, prisma, setTemplate, template } = await setup();
    setTemplate(change === null ? null : { ...template(), ...change });
    const err: any = await svc.create(staff, createBody()).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse()).toEqual({ template_id: [message] });
    expect(writes(prisma)).toBe(0);
  });

  it('refuses a stored version that is no longer valid content (400, nothing written)', async () => {
    const { svc, prisma, setTemplate, template } = await setup();
    const t = template();
    t.versions[0].content.blocks.b_intro.type = 'EVAL';
    setTemplate(t);
    const err: any = await svc.create(staff, createBody()).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.getResponse().template_id[0]).toMatch(/cannot be used/);
    expect(writes(prisma)).toBe(0);
  });

  it('refuses invalid template ids before reading anything', async () => {
    const { svc, prisma } = await setup();
    const err: any = await svc.create(staff, createBody({ template_id: 'abc' })).catch((e) => e);
    expect(err.getResponse()).toEqual({ template_id: ['Invalid template specified.'] });
    expect(prisma.lead.findUnique).not.toHaveBeenCalled();
    expect(prisma.proposalTemplate.findUnique).not.toHaveBeenCalled();
  });

  it.each(['sent', 'accepted', 'rejected'])('only creates drafts from a template (status %s is refused)', async (status) => {
    const { svc, prisma } = await setup();
    const err: any = await svc.create(staff, createBody({ status })).catch((e) => e);
    expect(err.getResponse()).toEqual({ status: ['A proposal created from a template starts as a draft.'] });
    expect(prisma.proposalTemplate.findUnique).not.toHaveBeenCalled();
    expect(writes(prisma)).toBe(0);
  });

  it('CLIENT users cannot create proposals, with or without a template', async () => {
    const { svc, prisma } = await setup();
    await expect(svc.create(clientUser, createBody())).rejects.toThrow('Clients do not have permission to modify proposals.');
    expect(prisma.proposalTemplate.findUnique).not.toHaveBeenCalled();
  });

  it('an invalid lead is still reported as before', async () => {
    const { svc, prisma } = await setup();
    prisma.lead.findUnique.mockResolvedValueOnce(null);
    const err: any = await svc.create(staff, createBody()).catch((e) => e);
    expect(err.getResponse()).toEqual({ lead: ['Invalid lead specified.'] });
  });

  it('the proposal is a snapshot: later template edits, deactivation or deletion never change it', async () => {
    const { svc, stored, setTemplate, template, prisma } = await setup();
    await svc.create(staff, createBody());
    const before = clone(stored().builder_config);
    const t = template();
    t.versions = [{ ...t.versions[0], id: 18, version_number: 4, content: { ...clone(CONTENT), sections: ['cover'] } }];
    t.is_active = false;
    setTemplate(t);
    prisma.proposalTemplate.findUnique.mockClear();
    const opened: any = await svc.findOne(11, staff);
    expect(opened.builder_config).toEqual(before);
    setTemplate(null);
    await svc.update(11, staff, { builder_config: { ...before, cover_page: { ...before.cover_page, place: 'Kochi, Kerala' } } });
    expect(stored().builder_config.source_template).toEqual(before.source_template);
    expect(stored().builder_config.blocks).toEqual(before.blocks);
    await svc.generatePdfStream(11, staff);
    expect(prisma.proposalTemplate.findUnique).not.toHaveBeenCalled();
  });
});

describe('updating a template proposal', () => {
  const created = async () => {
    const ctx = await setup();
    await ctx.svc.create(staff, createBody());
    ctx.prisma.proposal.update.mockClear();
    return ctx;
  };

  it('keeps the id, edits blocks and section order, and keeps the server-owned keys', async () => {
    const { svc, stored, prisma } = await created();
    const config = clone(stored().builder_config);
    config.blocks.b_intro.data.html = '<p>Edited intro</p>';
    config.sections = ['cover', 'b_terms', 'b_intro', 'b_pricing', 'b_off'];
    config.source_template = { template_id: 1, version_id: 1, version_number: 1 };
    config.content_schema = 2;
    const res: any = await svc.update(11, staff, { builder_config: config });
    expect(res.id).toBe(11);
    expect(prisma.proposal.create).toHaveBeenCalledTimes(1);
    const saved = stored().builder_config;
    expect(saved.blocks.b_intro.data.html).toBe('<p>Edited intro</p>');
    expect(saved.sections).toEqual(['cover', 'b_terms', 'b_intro', 'b_pricing', 'b_off']);
    expect(saved.content_schema).toBe(1);
    expect(saved.source_template).toMatchObject({ template_id: 4, version_id: 17, version_number: 3 });
  });

  it('a config without blocks or template keys keeps the saved ones (never turns the proposal into a legacy one)', async () => {
    const { svc, stored } = await created();
    const before = clone(stored().builder_config);
    const { blocks, content_schema, source_template, ...rest } = before;
    await svc.update(11, staff, { builder_config: rest });
    expect(stored().builder_config).toEqual(before);
  });

  it('rejects invalid blocks with path-keyed errors and writes nothing', async () => {
    const { svc, stored, prisma } = await created();
    const config = clone(stored().builder_config);
    config.blocks.b_intro.data.html = '<img src=x onerror=alert(1)>';
    const err: any = await svc.update(11, staff, { builder_config: config, items: [{ service: 'SEO', qty: 1, rate: 50000 }] }).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(Object.keys(err.getResponse().errors)).toEqual(['blocks.b_intro.data.html']);
    expect(prisma.proposal.update).not.toHaveBeenCalled();
    expect(prisma.proposalItem.deleteMany).not.toHaveBeenCalled();
  });

  it('refuses to replace the config with a non-object', async () => {
    const { svc, prisma } = await created();
    const err: any = await svc.update(11, staff, { builder_config: null }).catch((e) => e);
    expect(err.getResponse()).toEqual({ builder_config: ['Must be an object for a proposal created from a template.'] });
    expect(prisma.proposal.update).not.toHaveBeenCalled();
  });

  it('pricing edits go through the existing rules and the mirror', async () => {
    const { svc, stored } = await created();
    const config = clone(stored().builder_config);
    await svc.update(11, staff, { builder_config: config, items: [{ service: 'SEO Setup', qty: 2, rate: 10000 }], discount: 500 });
    const row = stored();
    expect([Number(row.subtotal), Number(row.discount), Number(row.amount)]).toEqual([20000, 500, 19500]);
    expect(row.builder_config.pricing).toEqual(pricingSnapshot(normalizeProposalItems([{ service: 'SEO Setup', qty: 2, rate: 10000 }]), { subtotal: 20000, discount: 500, amount: 19500 }));
    expect(row.builder_config.source_template.template_id).toBe(4);
  });

  it('a modal edit without a config keeps the template content', async () => {
    const { svc, stored } = await created();
    const before = clone(stored().builder_config);
    await svc.update(11, staff, { title: 'Renamed', status: 'sent' });
    expect(stored().builder_config).toEqual(before);
    expect(stored().title).toBe('Renamed');
  });
});

describe('legacy proposals are unchanged', () => {
  const legacyConfig = () => ({ template: 'corporate', sections: ['cover', 'pricing'], cover_page: { title: 'Acme' }, cover_letter: '<p>Hi</p>' });

  it('create without template_id stores the posted config (pricing mirrored) and reads no template', async () => {
    const { svc, stored, prisma } = await setup();
    await svc.create(staff, { lead: 5, title: 'Acme', items: [{ service: 'SEO', qty: 1, rate: 100 }], builder_config: legacyConfig() });
    expect(prisma.proposalTemplate.findUnique).not.toHaveBeenCalled();
    const lines = normalizeProposalItems([{ service: 'SEO', qty: 1, rate: 100 }]);
    expect(stored().builder_config).toEqual({ ...legacyConfig(), pricing: pricingSnapshot(lines, { subtotal: 100, discount: 0, amount: 100 }) });
  });

  it('create without template_id cannot forge template keys', async () => {
    const { svc, stored } = await setup();
    await svc.create(staff, {
      lead: 5, title: 'Acme', items: [],
      builder_config: { ...legacyConfig(), content_schema: 1, source_template: { template_id: 4 }, blocks: { b_x: {} } },
    });
    const config = stored().builder_config;
    expect(config).not.toHaveProperty('content_schema');
    expect(config).not.toHaveProperty('source_template');
    expect(config).not.toHaveProperty('blocks');
  });

  it('a legacy update keeps working and cannot turn the proposal into a template proposal', async () => {
    const { svc, stored, seed } = await setup();
    seed({ id: 11, lead_id: 5, title: 'Acme', status: 'draft', subtotal: 0, discount: 0, amount: 0, items: [], builder_config: legacyConfig() });
    await svc.update(11, staff, { builder_config: { ...legacyConfig(), cover_letter: '<p>Edited</p>', content_schema: 1, source_template: { template_id: 4 }, blocks: {} } });
    expect(stored().builder_config).toEqual({ ...legacyConfig(), cover_letter: '<p>Edited</p>', pricing: { items: [], subtotal: 0, discount: 0, amount: 0 } });
  });

  it('a legacy config can still be replaced by a non-object (unchanged behaviour)', async () => {
    const { svc, stored, seed } = await setup();
    seed({ id: 11, lead_id: 5, title: 'Acme', status: 'draft', subtotal: 0, discount: 0, amount: 0, items: [], builder_config: legacyConfig() });
    await svc.update(11, staff, { builder_config: null });
    expect(stored().builder_config).toBeNull();
  });
});

describe('template proposal PDFs', () => {
  const created = async () => {
    const ctx = await setup();
    await ctx.svc.create(staff, createBody());
    ctx.pdf.generateProposalPdf.mockClear();
    return ctx;
  };

  it('the saved PDF is rendered from the saved config (blocks + server-owned keys) and saved pricing', async () => {
    const { svc, pdf, stored } = await created();
    await svc.generatePdfStream(11, staff);
    const [proposal, config] = pdf.generateProposalPdf.mock.calls[0] as any[];
    expect(config).toBeUndefined();
    expect(proposal.builder_config).toEqual(stored().builder_config);
    expect(proposal.amount).toBe(14000);
  });

  it('a posted download config cannot forge or drop the template keys, nor change prices', async () => {
    const { svc, pdf, stored } = await created();
    await svc.generatePdfStream(11, staff, { sections: ['cover', 'b_intro'], content_schema: 5, source_template: null, pricing: { amount: 1 } });
    const [, config] = pdf.generateProposalPdf.mock.calls[0] as any[];
    expect(config.content_schema).toBe(1);
    expect(config.source_template).toEqual(stored().builder_config.source_template);
    expect(config.blocks).toEqual(stored().builder_config.blocks);
    expect(config.sections).toEqual(['cover', 'b_intro']);
    expect(config.pricing).toEqual(stored().builder_config.pricing);
  });

  it('the live preview renders unsaved block edits with the stored template keys', async () => {
    const { svc, pdf, stored } = await created();
    const config = clone(stored().builder_config);
    config.blocks.b_intro.data.html = '<p>Unsaved</p>';
    delete config.content_schema;
    await svc.previewPdfStream(staff, { id: 11, builder_config: config });
    const [, rendered] = pdf.generateProposalPdf.mock.calls[0] as any[];
    expect(rendered.content_schema).toBe(1);
    expect(rendered.blocks.b_intro.data.html).toBe('<p>Unsaved</p>');
  });

  it('a preview of a legacy or unsaved proposal never renders forged typed blocks', async () => {
    const { svc, pdf } = await setup();
    await svc.previewPdfStream(staff, { title: 'x', builder_config: { sections: ['b_x'], content_schema: 1, blocks: { b_x: { type: 'TEXT', title: 'x', data: { text: 'x' } } } } });
    const [, rendered] = pdf.generateProposalPdf.mock.calls[0] as any[];
    expect(rendered).not.toHaveProperty('content_schema');
    expect(rendered).not.toHaveProperty('blocks');
  });

  it('typed content the renderer refuses is a 400 naming the problem; other failures are unchanged', async () => {
    const { svc, pdf } = await created();
    pdf.generateProposalPdf.mockRejectedValueOnce(new Error("Command failed\nTEMPLATE_BLOCK_ERROR: blocks.b_x.type: Unknown block type 'EVAL'\nmore"));
    const err: any = await svc.generatePdfStream(11, staff).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.message).toBe("The proposal content cannot be rendered: blocks.b_x.type: Unknown block type 'EVAL'");
    pdf.generateProposalPdf.mockRejectedValueOnce(new Error('spawn python ENOENT'));
    await expect(svc.generatePdfStream(11, staff)).rejects.toThrow('spawn python ENOENT');
  });

  it('the emailed PDF is the saved template proposal', async () => {
    const { svc, pdf, prisma } = await created();
    prisma.lead.findUnique.mockResolvedValue({ id: 5, name: 'Jane', email: 'jane@example.test' });
    // findOne reads the lead from the stored row's include; give it an email
    const row = prisma.proposal.findUnique;
    row.mockImplementationOnce(async () => ({ ...(await row.getMockImplementation()!()), lead: { name: 'Jane', email: 'jane@example.test' } }));
    await svc.sendEmail(11, staff);
    const [proposal, config] = pdf.generateProposalPdf.mock.calls[0] as any[];
    expect(config).toBeUndefined();
    expect(proposal.builder_config.content_schema).toBe(1);
  });
});
