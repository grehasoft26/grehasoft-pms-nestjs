import * as fs from 'fs';
import * as path from 'path';
import { BadRequestException } from '@nestjs/common';
import {
  MAX_TEMPLATE_BLOCKS,
  MAX_TEMPLATE_CONTENT_BYTES,
  structuredMarkupProblem,
  validateProposalCoverDesign,
  validateTemplateContent,
  resolveTemplateVariables,
} from './template-content';
import { buildTemplatePreview, templateBuilderConfig } from './template-preview';
import { getStarterBlueprint, listStarterBlueprints } from './starter-blueprints';
import { DOCUMENT_STARTERS, DOCUMENT_STARTER_KEYS } from './document-starters';
import {
  SERVER_OWNED_CONFIG_KEYS,
  assertValidProposalBlocks,
  materializeTemplateProposal,
  withServerOwnedKeys,
} from '../proposals/proposal-template';

/* Template content extensions (structured text, heading styles, TABLE, pricing display options, cover design).
 * The cases in test/python/fixtures/template_extension_cases.json are shared with the PDF renderer's tests
 * (test/python/test_template_extensions.py): both validators must agree on every one. */

const CASES = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../test/python/fixtures/template_extension_cases.json'), 'utf8'));
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

const structuralErrors = (content: unknown) => validateTemplateContent(content, 'draft').errors;

describe('shared cases (parity with the PDF renderer)', () => {
  it.each(CASES.structured_markup.map((c: any) => [c.kind, c.text, c.problem]))('structured markup (%s) %j -> %j', (kind, text, problem) => {
    expect(structuredMarkupProblem(text as string, kind as any)).toBe(problem);
  });

  it.each(CASES.blocks.map((c: any) => [c.name, c.block, c.path]))('block: %s', (_name, block, expected) => {
    const errors = structuralErrors({ sections: ['b_x'], blocks: { b_x: block } });
    if (expected === null) expect(errors).toEqual({});
    else expect(Object.keys(errors)).toContain(expected);
  });

  it.each(CASES.cover_designs.map((c: any) => [c.name, c.design, c.path]))('cover design: %s', (_name, design, expected) => {
    // As a template cover (structural rules, paths under cover.design) ...
    const asTemplate = structuralErrors({ sections: ['cover'], blocks: {}, cover: { design } });
    // ... and as a proposal's cover (publish strictness, paths under cover_page.design)
    const asProposal = validateProposalCoverDesign(design).errors;
    if (expected === null) {
      expect(asTemplate).toEqual({});
      expect(asProposal).toEqual({});
    } else {
      expect(Object.keys(asTemplate)).toContain((expected as string).replace(/^cover_page\./, 'cover.'));
      expect(Object.keys(asProposal)).toContain(expected);
    }
  });

  it.each(CASES.heading_styles.map((c: any) => [c.value, c.path]))('template heading default %j', (value, expected) => {
    const errors = structuralErrors({ sections: [], blocks: {}, style: { headings: value } });
    if (expected === null) expect(errors).toEqual({});
    else expect(Object.keys(errors)).toContain((expected as string).replace(/^heading_style/, 'style.headings'));
  });
});

describe('structured text', () => {
  const rich = (html: string, extra: Record<string, unknown> = {}) => ({
    sections: ['b_r'],
    blocks: { b_r: { type: 'RICH_TEXT', title: 'R', data: { html, format: 'structured', ...extra } } },
  });

  it('allows lists up to three levels with bold, italic and underline in list items', () => {
    const html = '<ul><li><b>B</b> <i>I</i> <u>U</u><ul><li>two<ol><li>three</li></ol></li></ul></li></ul>';
    expect(validateTemplateContent(rich(html), 'publish').valid).toBe(true);
  });

  it('rejects a fourth list level and malformed nesting with a controlled error at the html path', () => {
    const deep = '<ul><li>1<ul><li>2<ul><li>3<ul><li>4</li></ul></li></ul></li></ul></li></ul>';
    expect(structuralErrors(rich(deep))).toEqual({ 'blocks.b_r.data.html': ['Lists can be nested at most 3 levels deep.'] });
    expect(structuralErrors(rich('<ul><li>a</ul>'))).toEqual({ 'blocks.b_r.data.html': ['Tags are not properly nested or closed (</ul>).'] });
  });

  it('classic rich text is unchanged: lists stay disallowed and unbalanced tags stay accepted', () => {
    const classic = (html: string) => ({ sections: ['b_r'], blocks: { b_r: { type: 'RICH_TEXT', title: 'R', data: { html } } } });
    expect(Object.keys(structuralErrors(classic('<ul><li>x</li></ul>')))).toEqual(['blocks.b_r.data.html']);
    expect(structuralErrors(classic('<p>a<b>b</p>'))).toEqual({});
  });

  it('empty structured html is a semantic issue (warning on draft, error on publish), as classic', () => {
    expect(validateTemplateContent(rich(''), 'draft')).toMatchObject({ valid: true, warnings: { 'blocks.b_r.data.html': ['Required.'] } });
    expect(validateTemplateContent(rich(''), 'publish').valid).toBe(false);
  });

  it('structured terms: untitled clauses are allowed, classic terms still require titles', () => {
    const terms = (format?: string) => ({
      sections: ['b_t'],
      blocks: { b_t: { type: 'TERMS_LIST', title: 'T', data: { ...(format ? { format } : {}), numbered: true, clauses: [{ body: '<p>x</p>' }] } } },
    });
    expect(validateTemplateContent(terms('structured'), 'publish').valid).toBe(true);
    expect(validateTemplateContent(terms(), 'publish').errors).toEqual({ 'blocks.b_t.data.clauses[0].title': ['Required.'] });
  });

  it('placeholders in structured text follow the same rules (render-time ones only in terms)', () => {
    expect(validateTemplateContent(rich('<p>{{client_company}}</p>'), 'publish').valid).toBe(true);
    expect(validateTemplateContent(rich('<p>{{proposal_total}}</p>'), 'publish').errors).toEqual({
      'blocks.b_r.data.html': ['{{proposal_total}} can only be used in Terms and Callout blocks.'],
    });
  });
});

describe('TABLE block', () => {
  const tableContent = (data: Record<string, unknown>) => ({ sections: ['b_t'], blocks: { b_t: { type: 'TABLE', title: 'Rates', data } } });

  it('needs at least one column and one row to publish (draft: warnings)', () => {
    const empty = tableContent({ columns: [], rows: [] });
    expect(validateTemplateContent(empty, 'draft')).toMatchObject({ valid: true });
    expect(Object.keys(validateTemplateContent(empty, 'publish').errors).sort()).toEqual(['blocks.b_t.data.columns', 'blocks.b_t.data.rows']);
  });

  it('is display-only: no pricing or payment table is counted, so it can sit next to a pricing table', () => {
    const content = {
      sections: ['b_t', 'b_p'],
      blocks: {
        b_t: { type: 'TABLE', title: 'Rates', data: { columns: [{ label: 'A' }], rows: [{ cells: ['₹ 300'] }] } },
        b_p: { type: 'PRICING_TABLE', title: 'P', data: { show_line_detail: false, show_tax_column: false } },
      },
    };
    expect(validateTemplateContent(content, 'publish').valid).toBe(true);
  });

  it('limits rows and the total text size', () => {
    const rows = Array.from({ length: 61 }, () => ({ cells: ['x'] }));
    expect(Object.keys(structuralErrors(tableContent({ columns: [{}], rows })))).toEqual(['blocks.b_t.data.rows']);
    const big = Array.from({ length: 11 }, () => ({ cells: ['y'.repeat(1900)] }));
    expect(structuralErrors(tableContent({ columns: [{}], rows: big }))).toEqual({
      'blocks.b_t.data.rows': ['Table text can total at most 20000 characters.'],
    });
  });
});

describe('cover design in materialization and preview', () => {
  const now = new Date(2026, 8, 10, 10, 0, 0);
  const content = () => ({
    cover: {
      place: 'Kochi',
      design: {
        title: 'Website Development Proposal\nfor {{client_company}}',
        prepared_for: [{ text: '<b>{{client_company}}</b>', size: 'large' }],
        prepared_by: [{ text: 'GREHASOFT,' }],
        date_format: 'DD-MM-YYYY',
      },
    },
    sections: ['cover', 'b_a'],
    blocks: { b_a: { type: 'TEXT', title: 'A', data: { text: 'x' } } },
  });
  const run = (over: Record<string, unknown> = {}, c: any = content()) =>
    materializeTemplateProposal({
      content: c,
      source: { template_id: 1, version_id: 2, version_number: 1, service_key: 'web', template_name: 'Aura', content_sha256: 'h' },
      proposalTitle: 'Website',
      clientName: 'Aura Uniforms - Sharjah',
      clientCompany: 'Aura Uniforms - Sharjah',
      leadName: 'Aura',
      serviceName: 'Web',
      selectedItems: [],
      appliedById: 1,
      now,
      ...over,
    } as any);

  it('fills the design placeholders, takes the title from the design and dates the cover DD-MM-YYYY', () => {
    const { builderConfig } = run();
    expect(builderConfig.cover_page.design.prepared_for[0].text).toBe('<b>Aura Uniforms - Sharjah</b>');
    expect(builderConfig.cover_page.design.title).toBe('Website Development Proposal\nfor Aura Uniforms - Sharjah');
    expect(builderConfig.cover_page.title).toBe('Website Development Proposal for Aura Uniforms - Sharjah');
    expect(builderConfig.cover_page.autoTitle).toBe(false);
    expect(builderConfig.cover_page.proposalDate).toBe('10-09-2026');
    expect(() => assertValidProposalBlocks(builderConfig)).not.toThrow();
  });

  it('without date_format the classic date label is kept', () => {
    const c: any = content();
    delete c.cover.design.date_format;
    expect(run({}, c).builderConfig.cover_page.proposalDate).toBe('September 10, 2026');
  });

  it('a template without a design materializes exactly as before (no design keys, classic cover title and date)', () => {
    const c: any = content();
    delete c.cover.design;
    const { builderConfig } = run({}, c);
    expect(builderConfig.cover_page).toEqual({
      place: 'Kochi',
      title: 'Website Proposal',
      autoTitle: true,
      preparedForName: 'Aura Uniforms - Sharjah',
      preparedForCompany: 'Aura Uniforms - Sharjah',
      proposalId: '',
      proposalDate: 'September 10, 2026',
    });
    expect(builderConfig).not.toHaveProperty('heading_style');
  });

  it('M1: a long company name that overflows a cover line is a controlled 400 naming the cover field; nothing is built', () => {
    const long = 'A'.repeat(200);
    let error: any;
    try {
      run({ clientCompany: long, clientName: long });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.getResponse().template_id[0]).toContain('the cover page (design.prepared_for[0].text)');
    expect(error.getResponse().template_id[0]).toContain('{{client_company}}');
  });

  it('M1: a missing company falls back to the client name on the cover', () => {
    const { builderConfig } = run({ clientCompany: '', clientName: 'Ravi Kumar' });
    expect(builderConfig.cover_page.design.prepared_for[0].text).toBe('<b>Ravi Kumar</b>');
  });

  it('M1: a name with markup or braces stays plain text on the cover', () => {
    const { builderConfig } = run({ clientCompany: 'ACME <Labs> {{x}}' });
    expect(builderConfig.cover_page.design.prepared_for[0].text).toBe('<b>ACME ‹Labs› x</b>');
    expect(() => assertValidProposalBlocks(builderConfig)).not.toThrow();
  });

  it('a proposal save with an invalid cover design is refused (400, path-keyed)', () => {
    const { builderConfig } = run();
    builderConfig.cover_page.design.prepared_by[0].color = 'blue';
    let error: any;
    try {
      assertValidProposalBlocks(builderConfig);
    } catch (e) {
      error = e;
    }
    expect(error.getResponse().errors).toEqual({ 'cover_page.design.prepared_by[0].color': ['Must be a colour like #1A2B3C.'] });
  });

  it('the preview uses the design title and today as DD-MM-YYYY', () => {
    const { builderConfig } = buildTemplatePreview(content(), now);
    expect(builderConfig.cover_page.title).toBe('Website Development Proposal for Sample Company (Preview Data)');
    expect(builderConfig.cover_page.proposalDate).toBe('10-09-2026');
  });
});

describe('template heading default', () => {
  it('is copied to builder_config.heading_style only when the template sets one', () => {
    const lines: any[] = [];
    const totals = { subtotal: 0, discount: 0, amount: 0 };
    expect(templateBuilderConfig({ style: { headings: { color: '#FF0000', underline: true } }, sections: [], blocks: {} }, {}, lines, totals).heading_style).toEqual({
      color: '#FF0000',
      underline: true,
    });
    expect(templateBuilderConfig({ style: {}, sections: [], blocks: {} }, {}, lines, totals)).not.toHaveProperty('heading_style');
  });

  it('is server-owned: a client cannot add, change or drop it', () => {
    expect(SERVER_OWNED_CONFIG_KEYS).toContain('heading_style');
    const stored = { content_schema: 1, blocks: {}, heading_style: { color: '#111111' } };
    expect(withServerOwnedKeys({ heading_style: { color: '#FF0000' } }, stored).heading_style).toEqual({ color: '#111111' });
    expect(withServerOwnedKeys({}, stored).heading_style).toEqual({ color: '#111111' });
    expect(withServerOwnedKeys({ heading_style: { color: '#FF0000' } }, { content_schema: 1, blocks: {} })).not.toHaveProperty('heading_style');
  });
});

describe('document starters (five recreated proposals)', () => {
  const ORIGINAL_CLIENTS: Record<string, string> = {
    [DOCUMENT_STARTER_KEYS.aura]: 'Aura Uniforms - Sharjah',
    [DOCUMENT_STARTER_KEYS.ksfe]: 'KSFE',
    [DOCUMENT_STARTER_KEYS.sg]: 'S & G Massage Clinics',
    [DOCUMENT_STARTER_KEYS.falcon]: 'Falcon Bottled Drinking Water, U.A.E.',
    [DOCUMENT_STARTER_KEYS.meral]: 'Meral Exports and Imports Pvt Ltd',
  };
  const materialize = (key: string, now = new Date(2026, 8, 10)) => {
    const starter = getStarterBlueprint(key)!;
    return materializeTemplateProposal({
      content: starter.content,
      source: { template_id: 1, version_id: 1, version_number: 1, service_key: 'x', template_name: starter.name, content_sha256: 'h' },
      proposalTitle: 'Proposal',
      clientName: ORIGINAL_CLIENTS[key],
      clientCompany: ORIGINAL_CLIENTS[key],
      leadName: ORIGINAL_CLIENTS[key],
      serviceName: 'Service',
      selectedItems: [{ service: 'Selected Service', qty: 1, rate: 1000 }],
      appliedById: 1,
      now,
    });
  };

  it('lists the Standard Website starter first and unchanged, then the five new ones', () => {
    const keys = listStarterBlueprints().map((s) => s.key);
    expect(keys).toEqual(['standard-website', ...Object.values(DOCUMENT_STARTER_KEYS)]);
    expect(DOCUMENT_STARTERS.map((s) => s.name)).toEqual([
      'Aura Uniforms – Website Development Proposal',
      'KSFE – Digital Marketing / Meta Ads Proposal',
      'S&G Massage Clinics – Social Media Marketing Proposal',
      'Falcon Bottled Water – SEO / AEO / GEO / GBP Proposal',
      'Logo & Branding Proposal',
    ]);
  });

  it.each(Object.values(DOCUMENT_STARTER_KEYS))('%s is publishable, within the size and block limits, and materializes', (key) => {
    const starter = getStarterBlueprint(key)!;
    const result = validateTemplateContent(starter.content, 'publish');
    expect(result.errors).toEqual({});
    expect(Object.keys(starter.content.blocks as object).length).toBeLessThanOrEqual(MAX_TEMPLATE_BLOCKS);
    expect(Buffer.byteLength(JSON.stringify(starter.content))).toBeLessThan(MAX_TEMPLATE_CONTENT_BYTES);
    const { builderConfig } = materialize(key);
    expect(() => assertValidProposalBlocks(builderConfig)).not.toThrow();
    expect(builderConfig.cover_page.proposalDate).toBe('10-09-2026');
    expect(JSON.stringify(builderConfig.cover_page.design.prepared_for)).toContain(ORIGINAL_CLIENTS[key].replace(/&/g, '&'));
  });

  it.each(Object.values(DOCUMENT_STARTER_KEYS))('%s: cover letter on its own page, then one continuous flow', (key) => {
    const content: any = getStarterBlueprint(key)!.content;
    const blocks = content.sections.filter((id: string) => id !== 'cover').map((id: string) => content.blocks[id]);
    expect(content.sections[0]).toBe('cover');
    expect(blocks[0].title).toBe('Cover Letter');
    expect(blocks[0].page_break_before).toBe(true);
    expect(blocks[1].page_break_before).toBe(true);
    expect(blocks.slice(2).every((b: any) => b.page_break_before === false)).toBe(true);
    expect(new Set(content.sections).size).toBe(content.sections.length);
    expect(Object.keys(content.blocks).sort()).toEqual(content.sections.filter((s: string) => s !== 'cover').sort());
  });

  it('Aura: itemised pricing through the proposal rules totals ₹37,750; selected services are not added', () => {
    const { lines, totals } = materialize(DOCUMENT_STARTER_KEYS.aura);
    expect(lines.map((l) => [l.service, l.cost])).toEqual([
      ['Website Theme Integration', 5000],
      ['Home page', 5000],
      ['Sub Pages', 6250],
      ['Services Page', 6000],
      ['Product Pages (14 pages)', 13500],
      ['Legal Page', 1000],
      ['Contact Forms, Enquiry Form Integration & WhatsApp Chat Integration', 1000],
    ]);
    expect(totals).toEqual({ subtotal: 37750, discount: 0, amount: 37750 });
  });

  it.each([DOCUMENT_STARTER_KEYS.ksfe, DOCUMENT_STARTER_KEYS.sg, DOCUMENT_STARTER_KEYS.falcon, DOCUMENT_STARTER_KEYS.meral])(
    '%s: display amounts are never summed; the proposal amount is the selected services (entered by the salesperson)',
    (key) => {
      const content: any = getStarterBlueprint(key)!.content;
      expect(content.pricing_defaults).toEqual({ currency: 'INR', items: [], discount: 0, fill_selected_services: true });
      expect(Object.values(content.blocks).some((b: any) => b.type === 'PRICING_TABLE')).toBe(false);
      const { lines, totals } = materialize(key);
      expect(lines.map((l) => l.service)).toEqual(['Selected Service']);
      expect(totals.amount).toBe(1000);
    },
  );

  it('keeps the original wording, mistakes included', () => {
    // The document as it reads: the starter's document variables filled in with their (original) values
    const text = (key: string) => JSON.stringify(resolveTemplateVariables(getStarterBlueprint(key)!.content));
    expect(text(DOCUMENT_STARTER_KEYS.aura)).toContain('Embroidary');
    expect(text(DOCUMENT_STARTER_KEYS.aura)).toContain('S & G Therapeutic Mobile Massage');
    expect(text(DOCUMENT_STARTER_KEYS.aura)).toContain('Supporting <b>insurance-based clients (Canada)</b>');
    expect(text(DOCUMENT_STARTER_KEYS.aura)).toContain('Product Pages (14 pages)');
    expect(text(DOCUMENT_STARTER_KEYS.aura)).toContain('<b>6. Industries We Serve</b>');
    expect(text(DOCUMENT_STARTER_KEYS.aura)).toContain('INFOPARK PAHSE 1');
    expect(text(DOCUMENT_STARTER_KEYS.sg)).toContain('Monthly Package – ₹12,000/month');
    expect(text(DOCUMENT_STARTER_KEYS.sg)).toContain('above ₹10,000 monthly professional fee');
    expect(text(DOCUMENT_STARTER_KEYS.ksfe)).toContain('REGIONAL OFFICE, KAKKAANAD.');
    expect(text(DOCUMENT_STARTER_KEYS.ksfe)).toContain('KSFE Regional Office, Ernakulam');
    expect(text(DOCUMENT_STARTER_KEYS.ksfe)).toContain("Facebook's and LinkedIn terms of service");
    expect(text(DOCUMENT_STARTER_KEYS.falcon)).toContain('↑ 17.3% month over a month');
    expect(text(DOCUMENT_STARTER_KEYS.meral)).toContain('"price":"₹20,000","working_days":"7–10 working days"');
  });

  it('the KSFE logo is not reproduced: the client name is text and no image block exists', () => {
    const content: any = getStarterBlueprint(DOCUMENT_STARTER_KEYS.ksfe)!.content;
    expect(content.cover.design.prepared_for[0].text).toBe('<b>{{client_company}}</b>');
    expect(JSON.stringify(content)).not.toContain('IMAGE_GALLERY');
  });

  it('the Standard Website starter content is unchanged by the new starters', () => {
    const standard: any = getStarterBlueprint('standard-website')!.content;
    expect(standard.cover).not.toHaveProperty('design');
    expect(JSON.stringify(standard)).not.toMatch(/"format":"structured"|"TABLE"|title_color|heading_style/);
  });
});
