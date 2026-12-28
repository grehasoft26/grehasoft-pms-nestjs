import * as fs from 'fs';
import * as path from 'path';
import { STANDARD_WEBSITE_STARTER_KEY, getStarterBlueprint, listStarterBlueprints } from './starter-blueprints';
import { validateTemplateContent } from './template-content';

/**
 * The built-in "Standard Website" starter: valid template content, the legacy section order, and the legacy
 * wording word for word (every line is looked up in the legacy PDF renderer's source).
 */
const LEGACY_SOURCE = fs.readFileSync(path.resolve(__dirname, '../../../scripts/generate_proposal_pdf.py'), 'utf8');
const inLegacySource = (line: string) => LEGACY_SOURCE.includes(line);
/** The text lines of rich text (split at <br/> and paragraph ends). */
const lines = (html: string) =>
  html
    .split(/<br\/>|<\/p>/)
    .map((l) => l.replace(/<p>/g, ''))
    .filter(Boolean);

describe('starter blueprints', () => {
  const starter = getStarterBlueprint(STANDARD_WEBSITE_STARTER_KEY)!;
  const content = starter.content as any;
  const blocks = content.blocks;

  it('is listed and returned as independent copies', () => {
    expect(listStarterBlueprints().map((s) => [s.key, s.name])).toEqual([
      ['standard-website', 'Standard Website'],
      ['aura-website-development', 'Aura Uniforms – Website Development Proposal'],
      ['ksfe-meta-ads', 'KSFE – Digital Marketing / Meta Ads Proposal'],
      ['sg-social-media-marketing', 'S&G Massage Clinics – Social Media Marketing Proposal'],
      ['falcon-seo-aeo-geo-gbp', 'Falcon Bottled Water – SEO / AEO / GEO / GBP Proposal'],
      ['meral-logo-branding', 'Logo & Branding Proposal'],
    ]);
    (getStarterBlueprint(STANDARD_WEBSITE_STARTER_KEY)!.content as any).blocks.b_terms.data.clauses.pop();
    expect((getStarterBlueprint(STANDARD_WEBSITE_STARTER_KEY)!.content as any).blocks.b_terms.data.clauses).toHaveLength(15);
    expect(getStarterBlueprint('nope')).toBeUndefined();
  });

  it('is valid template content; the only open item is the website structure, which has no default text today', () => {
    const fresh = getStarterBlueprint(STANDARD_WEBSITE_STARTER_KEY)!.content;
    const draft = validateTemplateContent(fresh, 'draft');
    expect(draft.errors).toEqual({});
    expect(draft.warnings).toEqual({ 'blocks.b_website_structure.data.html': ['Required.'] });
    const publish = validateTemplateContent(fresh, 'publish');
    expect(publish.errors).toEqual({ 'blocks.b_website_structure.data.html': ['Required.'] });
  });

  it('keeps the legacy section order, with the payment schedule kept but not shown as a page', () => {
    const fresh = getStarterBlueprint(STANDARD_WEBSITE_STARTER_KEY)!.content as any;
    expect(fresh.sections).toEqual([
      'cover', 'b_cover_letter', 'b_project_overview', 'b_scope_of_work', 'b_website_structure', 'b_deliverables',
      'b_pricing', 'b_additional_charges', 'b_maintenance', 'b_maintenance_note', 'b_terms',
    ]);
    expect(Object.keys(fresh.blocks).filter((id) => !fresh.sections.includes(id))).toEqual(['b_payment']);
    expect(Object.values(fresh.blocks).map((b: any) => b.type).sort()).toEqual([
      'CALLOUT', 'MILESTONE_TABLE', 'MILESTONE_TABLE', 'PACKAGE_CARDS', 'PRICING_TABLE', 'RICH_TEXT', 'RICH_TEXT', 'RICH_TEXT',
      'RICH_TEXT', 'RICH_TEXT', 'TERMS_LIST',
    ]);
  });

  it('keeps the cover defaults, the 50/30/20 payment terms and has no pricing rows of its own', () => {
    const fresh = getStarterBlueprint(STANDARD_WEBSITE_STARTER_KEY)!.content as any;
    expect(fresh.style).toEqual({ template: 'corporate' });
    expect(fresh.cover).toEqual({
      subtitle: 'Business Proposal', showSubtitle: true, preparedByCompany: 'Grehasoft Smart IT Solutions',
      preparedByAddress: 'Kochi, Kerala', preparedByEmail: 'info@grehasoft.com', preparedByWebsite: 'www.grehasoft.com', place: 'Kochi',
    });
    expect(fresh.blocks.b_payment.data.rows.map((r: any) => [r.label, r.percent])).toEqual([
      ['Advance', 50], ['Development Milestone', 30], ['Final Deployment', 20],
    ]);
    expect(fresh.pricing_defaults).toEqual({ currency: 'INR', items: [], discount: 0, fill_selected_services: true });
    expect(fresh.blocks.b_pricing.data).toEqual({ show_line_detail: true, show_tax_column: false });
  });

  it('uses the legacy wording of the cover letter, deliverables and section fallbacks', () => {
    for (const line of lines(blocks.b_cover_letter.data.html)) expect(inLegacySource(line)).toBe(true);
    for (const row of blocks.b_deliverables.data.rows) {
      expect(LEGACY_SOURCE).toContain(`{"phase": "${row.phase}", "timeline": "${row.timeline}", "details": "${row.details}"}`);
    }
    expect(LEGACY_SOURCE).toContain(blocks.b_project_overview.data.html);
    expect(LEGACY_SOURCE).toContain(blocks.b_scope_of_work.data.html);
    for (const id of ['b_project_overview', 'b_scope_of_work', 'b_website_structure', 'b_deliverables', 'b_pricing']) {
      expect(LEGACY_SOURCE).toContain(`Paragraph("${blocks[id].title}", self.heading1_style)`);
    }
  });

  it('expresses the three fixed policy pages with the legacy wording and prices', () => {
    // Additional charges: item names, every description line and the cost labels
    const charges = blocks.b_additional_charges;
    expect(charges).toMatchObject({ type: 'PACKAGE_CARDS', layout: 'table', title: 'Additional Charges' });
    for (const pkg of charges.data.packages) {
      expect(LEGACY_SOURCE).toContain(`<b>${pkg.name}</b>`);
      for (const f of pkg.features) expect(inLegacySource(f)).toBe(true);
    }
    expect(charges.data.packages.map((p: any) => p.price_label)).toEqual(['Starts from ₹5,000 per year.', '-']);
    expect(charges.data.packages.some((p: any) => p.price !== undefined)).toBe(false); // labels only, nothing to sum

    // Maintenance: heading, services, plan prices and the hourly note
    expect(LEGACY_SOURCE).toContain(`Paragraph("${blocks.b_maintenance.title}", self.heading1_style)`);
    expect(LEGACY_SOURCE).toContain(`Paragraph("${blocks.b_maintenance.subtitle}", grey_style)`);
    // Legacy pages without a heading, and the SSL row's plain (unbulleted) lines
    expect(blocks.b_cover_letter.hide_title).toBe(true);
    expect(blocks.b_maintenance_note.hide_title).toBe(true);
    expect(charges.data.packages.map((p: any) => p.bullets)).toEqual([undefined, false]);
    for (const line of lines(blocks.b_maintenance.data.html)) expect(inLegacySource(line)).toBe(true);
    expect(blocks.b_maintenance.data.html).toContain('Yearly Advance: ₹25,000');
    expect(blocks.b_maintenance.data.html).toContain('Quarterly Advance: ₹7,000');
    expect(blocks.b_maintenance.data.html).toContain('Monthly: ₹3,000');
    expect(blocks.b_maintenance_note).toMatchObject({ type: 'CALLOUT', page_break_before: false });
    expect(LEGACY_SOURCE.replace(/"\s*\n\s*"/g, '')).toContain(blocks.b_maintenance_note.data.text);

    // Terms: the 15 legacy clauses in order (numbered by the renderer), every body line, the closing
    const terms = blocks.b_terms.data;
    expect(terms.numbered).toBe(true);
    expect(terms.clauses).toHaveLength(15);
    terms.clauses.forEach((clause: any, i: number) => {
      expect(LEGACY_SOURCE).toContain(`"${i + 1}. ${clause.title}"`);
      if (i > 0) for (const line of lines(clause.body)) expect(inLegacySource(line)).toBe(true);
    });
    expect(terms.clauses[0].body).toBe('The payment for the project is scheduled as follows:<br/>{{payment_schedule}}');
    expect(LEGACY_SOURCE).toContain(`"${terms.closing.heading}"`);
    for (const line of lines(terms.closing.signatory_html)) expect(inLegacySource(line)).toBe(true);
    expect(terms.closing.show_date).toBe(true);
    // The payment lines {{payment_schedule}} prints are the legacy ones
    for (const row of blocks.b_payment.data.rows) expect(LEGACY_SOURCE).toContain(`% ${row.label}:</b> ${row.due}`);
  });

  it('is pure data: no starter is written to the database or created at startup', () => {
    const source = fs.readFileSync(path.join(__dirname, 'starter-blueprints.ts'), 'utf8');
    expect(source).not.toMatch(/prisma|PrismaService|onModuleInit|onApplicationBootstrap/);
  });
});
