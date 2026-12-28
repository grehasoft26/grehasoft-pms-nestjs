import { getStarterBlueprint, listStarterBlueprints } from './starter-blueprints';
import { DOCUMENT_STARTER_KEYS } from './document-starters';
import { TEMPLATE_BLOCK_TYPES, TEMPLATE_DOCUMENT_DESIGNS, validateTemplateContent } from './template-content';
import { buildTemplatePreview } from './template-preview';
import { SERVER_OWNED_CONFIG_KEYS, materializeTemplateProposal, withServerOwnedKeys } from '../proposals/proposal-template';

/**
 * The Logo & Branding Proposal (recreated from the Meral Exports PDF): a starter with service defaults, PACKAGE
 * blocks and the fixed document design style.document_design 'logo_branding', which every proposal made from it
 * carries as a server-owned builder_config key (the PDF renderer draws the design from it; the Builder cannot
 * change or remove it). The PDF itself is compared with the original in document-starters.python.spec.ts and
 * test/python/test_logo_branding_design.py.
 */
const KEY = DOCUMENT_STARTER_KEYS.meral;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const content = () => clone(getStarterBlueprint(KEY)!.content) as Record<string, any>;

const materialize = (c: Record<string, any>) =>
  materializeTemplateProposal({
    content: c,
    source: { template_id: 9, version_id: 3, version_number: 1, service_key: 'logo-branding', template_name: 'Logo & Branding Proposal', content_sha256: 'h' },
    proposalTitle: 'Proposal',
    clientName: 'Acme Trading LLC',
    clientCompany: 'Acme Trading LLC',
    leadName: 'Acme Trading LLC',
    serviceName: 'Logo Design',
    selectedItems: [],
    appliedById: 1,
    now: new Date(2026, 11, 28, 10),
  });

describe('Logo & Branding Proposal starter', () => {
  it('keeps its internal key, with a generic name and the logo / branding service defaults', () => {
    const starter = getStarterBlueprint(KEY)!;
    expect(starter.key).toBe('meral-logo-branding');
    expect(starter.name).toBe('Logo & Branding Proposal');
    expect(starter.description).not.toMatch(/Meral/i);
    expect(starter.service_key).toBe('logo-branding');
    expect(starter.service_key).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(starter.crm_services).toEqual(['Logo', 'Logo Design', 'Branding', 'Brand Identity']);
  });

  it('is the only starter with a fixed design or service defaults (the others are unchanged)', () => {
    for (const s of listStarterBlueprints().filter((x) => x.key !== KEY)) {
      expect((s.content as any).style?.document_design).toBeUndefined();
      expect(s.service_key).toBeUndefined();
      expect(s.crm_services).toBeUndefined();
    }
    expect(content().style).toEqual({ template: 'corporate', typography: { fontFamily: 'Poppins' }, document_design: 'logo_branding' });
  });

  it('has the original structure: cover, cover letter, three PACKAGE blocks, add-ons and terms', () => {
    const c = content();
    expect(c.sections).toEqual(['cover', 'b_cover_letter', 'b_logo_package', 'b_basic_branding', 'b_complete_branding', 'b_add_ons', 'b_terms']);
    const packages = ['b_logo_package', 'b_basic_branding', 'b_complete_branding'].map((id) => c.blocks[id]);
    expect(packages.map((b) => b.type)).toEqual(['PACKAGE', 'PACKAGE', 'PACKAGE']);
    expect(packages.map((b) => b.title)).toEqual(['1. Logo Design Package', '2. Basic Branding Package', '3. Complete Branding Package']);
    expect(packages.map((b) => [b.data.price, b.data.working_days])).toEqual([
      ['₹5000', '4–7 working days'],
      ['₹15000', '5–10 working days'],
      ['₹20,000', '7–10 working days'],
    ]);
    expect(packages.map((b) => b.data.deliverables.length)).toEqual([6, 8, 11]);
    expect(packages.every((b) => b.data.deliverables_heading === 'Deliverables')).toBe(true);
    expect(packages.map((b) => b.page_break_before)).toEqual([true, false, false]);
    expect(c.blocks.b_add_ons.type).toBe('RICH_TEXT');
    expect(c.blocks.b_terms.data.clauses).toHaveLength(14);
  });

  it('is valid for publishing', () => {
    expect(validateTemplateContent(content(), 'publish')).toEqual({ errors: {}, warnings: {}, valid: true });
  });
});

describe('PACKAGE block and style.document_design', () => {
  const withPackage = (data: Record<string, unknown>) => ({
    sections: ['b_p'],
    blocks: { b_p: { type: 'PACKAGE', title: '1. Logo Design Package', data } },
  });

  it('PACKAGE is a template block type with separate fields', () => {
    expect(TEMPLATE_BLOCK_TYPES).toContain('PACKAGE');
    const ok = validateTemplateContent(withPackage({ description: 'For a new brand', deliverables_heading: 'Deliverables', deliverables: ['A', 'B'], price: '₹5000', working_days: '4–7 working days' }), 'publish');
    expect(ok.valid).toBe(true);
  });

  it('a package needs a price and at least one deliverable to be published (drafts only warn)', () => {
    const empty = withPackage({ deliverables: [], price: ' ' });
    expect(validateTemplateContent(empty, 'draft').errors).toEqual({});
    expect(Object.keys(validateTemplateContent(empty, 'draft').warnings).sort()).toEqual(['blocks.b_p.data.deliverables', 'blocks.b_p.data.price']);
    expect(Object.keys(validateTemplateContent(empty, 'publish').errors).sort()).toEqual(['blocks.b_p.data.deliverables', 'blocks.b_p.data.price']);
  });

  it('deliverables and the description allow inline formatting only', () => {
    const errors = validateTemplateContent(withPackage({ deliverables: ['<p>x</p>'], price: '₹1', description: '<script>x</script>' }), 'draft').errors;
    expect(Object.keys(errors).sort()).toEqual(['blocks.b_p.data.deliverables[0]', 'blocks.b_p.data.description']);
    expect(validateTemplateContent(withPackage({ deliverables: ['<b>Logo</b> files<br/>(PNG)'], price: '₹1' }), 'publish').valid).toBe(true);
  });

  it('document_design accepts the known designs only', () => {
    expect(TEMPLATE_DOCUMENT_DESIGNS).toEqual(['logo_branding']);
    const style = (document_design: unknown) => ({ sections: [], blocks: {}, style: { document_design } });
    expect(validateTemplateContent(style('logo_branding'), 'draft').errors).toEqual({});
    expect(Object.keys(validateTemplateContent(style('fancy'), 'draft').errors)).toEqual(['style.document_design']);
    expect(Object.keys(validateTemplateContent(style(1), 'draft').errors)).toEqual(['style.document_design']);
  });
});

describe('the fixed design in proposals', () => {
  it('a proposal made from the starter carries document_design in builder_config', () => {
    const { builderConfig } = materialize(content());
    expect(builderConfig.document_design).toBe('logo_branding');
    expect(builderConfig.content_schema).toBe(1);
    expect(builderConfig.blocks.b_logo_package.data.price).toBe('₹5000');
    expect(builderConfig.cover_page.design.prepared_for[0].text).toBe('Acme Trading LLC');
  });

  it('proposals from other starters have no document_design', () => {
    for (const key of Object.values(DOCUMENT_STARTER_KEYS).filter((k) => k !== KEY)) {
      expect(materialize(clone(getStarterBlueprint(key)!.content) as any).builderConfig.document_design).toBeUndefined();
    }
  });

  it('document_design is server-owned: the Builder can neither change, remove nor add it', () => {
    expect(SERVER_OWNED_CONFIG_KEYS).toContain('document_design');
    const stored = materialize(content()).builderConfig;
    const edited = clone(stored);
    edited.blocks.b_logo_package.data.price = '₹7500';
    expect(withServerOwnedKeys({ ...edited, document_design: 'other' }, stored).document_design).toBe('logo_branding');
    const { document_design: _removed, ...withoutDesign } = edited;
    const kept = withServerOwnedKeys(withoutDesign, stored);
    expect(kept.document_design).toBe('logo_branding');
    expect(kept.blocks.b_logo_package.data.price).toBe('₹7500');
    expect(withServerOwnedKeys({ sections: [], document_design: 'logo_branding' }, { sections: [] }).document_design).toBeUndefined();
  });

  it('the template preview uses the design too', () => {
    expect(buildTemplatePreview(content(), new Date(2026, 11, 24)).builderConfig.document_design).toBe('logo_branding');
  });
});
