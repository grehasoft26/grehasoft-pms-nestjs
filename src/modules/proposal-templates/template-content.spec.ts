import { BadRequestException } from '@nestjs/common';
import {
  MAX_TEMPLATE_CONTENT_BYTES,
  assertValidTemplateContent,
  blankTemplateContent,
  canonicalJson,
  templateContentSha256,
  validateTemplateContent,
} from './template-content';

/** A publishable document using every supported block type. */
const fullContent = (): any => ({
  style: {
    template: 'modern',
    colors: { primary: '#0F172A', bg_card: '#f1f5f9' },
    typography: { fontFamily: 'Poppins' },
    branding: { logo: { enabled: true }, watermark: { enabled: false } },
  },
  cover: { subtitle: 'SEO Proposal for {{client_company}}', showSubtitle: true, preparedByCompany: 'Grehasoft', place: 'Kochi' },
  sections: ['cover', 'b_intro', 'b_story', 'b_scope', 'b_features', 'b_pricing', 'b_packages', 'b_timeline', 'b_payment', 'b_note', 'b_terms'],
  blocks: {
    b_intro: { type: 'TEXT', title: 'Dear {{client_name}}', data: { text: 'Thank you for the opportunity, {{lead_name}}.\nWe are glad to help.' } },
    b_story: { type: 'RICH_TEXT', title: 'About us', data: { html: '<h2>Who we are</h2><p>We <b>build</b> <em>things</em>.<br/>Since 2010 (2 < 3).</p>' } },
    b_scope: { type: 'BULLET_LIST', title: 'Scope', layout: 'numbered', data: { items: ['Keyword research', '<b>On-page</b> SEO', 'Reporting<br>monthly'] } },
    b_features: { type: 'FEATURE_LIST', title: 'Highlights', layout: 'grid_3', data: { items: [{ title: 'AEO', desc: 'Answer engines' }, { title: 'GEO' }] } },
    b_pricing: { type: 'PRICING_TABLE', title: 'Investment', data: { show_line_detail: true, show_tax_column: false, note: 'Prices in INR.' } },
    b_packages: {
      type: 'PACKAGE_CARDS',
      title: 'Plans',
      layout: 'cards',
      data: {
        packages: [
          { name: 'Starter', price_label: '₹12,000 / month', price: 12000, period: 'monthly', features: ['10 keywords'] },
          { name: 'Growth', price_label: '₹20,000 / month', price: 20000.5, period: 'monthly', features: ['25 keywords'], highlighted: true },
        ],
        footnote: 'Taxes extra.',
      },
    },
    b_timeline: {
      type: 'MILESTONE_TABLE',
      title: 'Timeline',
      data: { kind: 'delivery', rows: [{ phase: 'Audit', timeline: 'Week 1', details: 'Technical audit' }, { phase: 'Execution' }] },
    },
    b_payment: {
      type: 'MILESTONE_TABLE',
      title: 'Payment schedule',
      layout: 'table',
      data: { kind: 'payment', rows: [{ label: 'Advance', percent: 33.33, due: 'On signing' }, { label: 'Balance', percent: 66.67 }] },
    },
    b_note: { type: 'CALLOUT', title: 'Note', data: { tone: 'info', text: 'Total: <b>{{proposal_total}}</b>' } },
    b_terms: {
      type: 'TERMS_LIST',
      title: 'Terms',
      locked: true,
      page_break_before: true,
      data: {
        numbered: true,
        clauses: [
          { title: 'Payment', body: '<p>As per {{payment_schedule}}.</p>' },
          { title: 'Validity', body: 'Valid for 30 days.' },
        ],
        closing: { heading: 'Acceptance', signatory_html: '<b>Authorised signatory</b>', show_date: true },
      },
    },
  },
  pricing_defaults: {
    currency: 'INR',
    items: [
      { service: 'SEO setup', description: 'On-page + technical', qty: 1, unit: '', rate: 15000, discount: 0, tax: 0 },
      { service: 'Content', qty: 4, unit: 'articles', rate: 2500, discount: 1000, tax: 1800 },
    ],
    discount: 500,
    fill_selected_services: true,
    recurring: [{ label: 'Monthly retainer', amount: 12000, period: 'monthly', note: '' }],
    additional_charges: [{ label: 'Domain & hosting', description: 'Optional', amount_label: 'Starts from ₹5,000 per year' }],
  },
});

const draft = (content: unknown) => validateTemplateContent(content, 'draft');
const publish = (content: unknown) => validateTemplateContent(content, 'publish');
const paths = (issues: Record<string, string[]>) => Object.keys(issues).sort();
const messages = (issues: Record<string, string[]>) => Object.values(issues).flat().join(' | ');

describe('proposal template content (schema v1)', () => {
  describe('a complete document', () => {
    it('is valid to save and to publish, with no warnings', () => {
      expect(draft(fullContent())).toEqual({ errors: {}, warnings: {}, valid: true });
      expect(publish(fullContent())).toEqual({ errors: {}, warnings: {}, valid: true });
    });

    it('a blank template saves (with warnings) but cannot be published', () => {
      const result = draft(blankTemplateContent());
      expect(result.valid).toBe(true);
      expect(result.warnings).toEqual({ sections: ['Enable at least one content block.'] });
      expect(publish(blankTemplateContent())).toMatchObject({ valid: false, errors: { sections: ['Enable at least one content block.'] } });
    });
  });

  describe('structure (always blocking)', () => {
    it.each([
      ['not an object', [], '$'],
      ['a string', 'x', '$'],
      ['null', null, '$'],
    ])('rejects content that is %s', (_label, content, path) => {
      expect(paths(draft(content).errors)).toEqual([path]);
    });

    it('rejects unknown keys at every level', () => {
      const c = fullContent();
      c.extra = 1;
      c.style.css = 'body{}';
      c.blocks.b_intro.html = '<p>x</p>';
      c.blocks.b_intro.data.extra = true;
      c.pricing_defaults.items[0].cost = 5;
      c.blocks.b_terms.data.clauses[0].note = 'x';
      expect(paths(draft(c).errors)).toEqual([
        'blocks.b_intro.data.extra',
        'blocks.b_intro.html',
        'blocks.b_terms.data.clauses[0].note',
        'extra',
        'pricing_defaults.items[0].cost',
        'style.css',
      ]);
    });

    it('requires sections and blocks', () => {
      expect(paths(draft({}).errors)).toEqual(['blocks', 'sections']);
    });

    it('accepts only the registered block types; IMAGE_GALLERY is explicitly not supported yet', () => {
      const c = fullContent();
      c.blocks.b_gallery = { type: 'IMAGE_GALLERY', title: 'Work', data: { images: [] } };
      c.blocks.b_video = { type: 'VIDEO', title: 'Video', data: {} };
      const { errors } = draft(c);
      expect(errors['blocks.b_gallery.type']).toEqual(['IMAGE_GALLERY blocks are not supported yet.']);
      expect(errors['blocks.b_video.type'][0]).toMatch(/^Must be one of: TEXT, RICH_TEXT/);
    });

    it('validates block ids and section references', () => {
      const c = fullContent();
      c.blocks['B_Bad'] = { type: 'TEXT', title: 'x', data: { text: 'x' } };
      c.blocks.pricing = { type: 'TEXT', title: 'x', data: { text: 'x' } };
      c.sections = ['cover', 'cover', 'b_missing', 'pricing', 7, 'b_intro'];
      const { errors } = draft(c);
      expect(errors['blocks.B_Bad'][0]).toMatch(/Block ids must look like/);
      expect(errors['blocks.pricing'][0]).toMatch(/Block ids must look like/);
      expect(errors['sections[1]']).toEqual(['"cover" is listed twice.']);
      expect(errors['sections[2]']).toEqual(['"b_missing" is not a block of this template.']);
      expect(errors['sections[4]']).toEqual(['Must be a section id.']);
    });

    it('enforces the block count and the size limit', () => {
      const many: any = { sections: [], blocks: {} };
      for (let i = 0; i < 41; i++) many.blocks[`b_${i}`] = { type: 'TEXT', title: 'x', data: { text: 'x' } };
      expect(draft(many).errors.blocks).toEqual(['At most 40 blocks are allowed.']);

      const big = fullContent();
      big.blocks.b_intro.data.text = 'x'.repeat(MAX_TEMPLATE_CONTENT_BYTES);
      expect(draft(big).errors).toEqual({ $: ['Template content is too large (at most 64 KB).'] });
    });

    it.each([
      ['TEXT text', (c: any) => (c.blocks.b_intro.data.text = 'x'.repeat(10_001)), 'blocks.b_intro.data.text'],
      ['RICH_TEXT html', (c: any) => (c.blocks.b_story.data.html = 'x'.repeat(20_001)), 'blocks.b_story.data.html'],
      ['block title', (c: any) => (c.blocks.b_intro.title = 'x'.repeat(121)), 'blocks.b_intro.title'],
      ['bullet count', (c: any) => (c.blocks.b_scope.data.items = Array(101).fill('x')), 'blocks.b_scope.data.items'],
      ['bullet length', (c: any) => (c.blocks.b_scope.data.items = ['x'.repeat(501)]), 'blocks.b_scope.data.items[0]'],
      ['feature count', (c: any) => (c.blocks.b_features.data.items = Array(61).fill({ title: 'x' })), 'blocks.b_features.data.items'],
      ['package count', (c: any) => c.blocks.b_packages.data.packages.push({ name: 'a', features: [] }, { name: 'b', features: [] }, { name: 'c', features: [] }), 'blocks.b_packages.data.packages'],
      ['package features', (c: any) => (c.blocks.b_packages.data.packages[0].features = Array(16).fill('x')), 'blocks.b_packages.data.packages[0].features'],
      ['milestone rows', (c: any) => (c.blocks.b_timeline.data.rows = Array(21).fill({ phase: 'x' })), 'blocks.b_timeline.data.rows'],
      ['callout length', (c: any) => (c.blocks.b_note.data.text = 'x'.repeat(1001)), 'blocks.b_note.data.text'],
      ['clause count', (c: any) => (c.blocks.b_terms.data.clauses = Array(41).fill({ title: 'x', body: 'x' })), 'blocks.b_terms.data.clauses'],
      ['clause total', (c: any) => (c.blocks.b_terms.data.clauses = Array(14).fill({ title: 'x', body: 'x'.repeat(2999) })), 'blocks.b_terms.data.clauses'],
      ['pricing items', (c: any) => (c.pricing_defaults.items = Array(51).fill({ service: 'x' })), 'pricing_defaults.items'],
      ['recurring rows', (c: any) => (c.pricing_defaults.recurring = Array(21).fill({ label: 'x', amount: 1, period: 'monthly' })), 'pricing_defaults.recurring'],
      ['cover text', (c: any) => (c.cover.place = 'x'.repeat(201)), 'cover.place'],
    ])('enforces the %s limit', (_label, mutate, path) => {
      const c = fullContent();
      mutate(c);
      expect(paths(draft(c).errors)).toContain(path);
    });

    it.each([
      ['an unknown layout', (c: any) => (c.blocks.b_scope.layout = 'grid_9'), 'blocks.b_scope.layout'],
      ['a layout on a type without layouts', (c: any) => (c.blocks.b_intro.layout = 'bullets'), 'blocks.b_intro.layout'],
      ['a non-boolean flag', (c: any) => (c.blocks.b_intro.locked = 'yes'), 'blocks.b_intro.locked'],
      ['an unknown style', (c: any) => (c.style.template = 'neon'), 'style.template'],
      ['a bad colour', (c: any) => (c.style.colors.primary = 'red'), 'style.colors.primary'],
      ['a short colour', (c: any) => (c.style.colors.primary = '#fff'), 'style.colors.primary'],
      ['an unknown colour key', (c: any) => (c.style.colors.border = '#000000'), 'style.colors.border'],
      ['an unknown font', (c: any) => (c.style.typography.fontFamily = 'Comic Sans'), 'style.typography.fontFamily'],
      ['an unknown callout tone', (c: any) => (c.blocks.b_note.data.tone = 'danger'), 'blocks.b_note.data.tone'],
      ['an unknown milestone kind', (c: any) => (c.blocks.b_timeline.data.kind = 'billing'), 'blocks.b_timeline.data.kind'],
      ['a missing pricing table option', (c: any) => delete c.blocks.b_pricing.data.show_tax_column, 'blocks.b_pricing.data.show_tax_column'],
      ['a negative package price', (c: any) => (c.blocks.b_packages.data.packages[0].price = -1), 'blocks.b_packages.data.packages[0].price'],
      ['a 3-decimal package price', (c: any) => (c.blocks.b_packages.data.packages[0].price = 1.005), 'blocks.b_packages.data.packages[0].price'],
      ['an unknown package period', (c: any) => (c.blocks.b_packages.data.packages[0].period = 'weekly'), 'blocks.b_packages.data.packages[0].period'],
      ['a zero payment percent', (c: any) => (c.blocks.b_payment.data.rows[0].percent = 0), 'blocks.b_payment.data.rows[0].percent'],
      ['a 3-decimal percent', (c: any) => (c.blocks.b_payment.data.rows[0].percent = 33.333), 'blocks.b_payment.data.rows[0].percent'],
      ['a non-INR currency', (c: any) => (c.pricing_defaults.currency = 'USD'), 'pricing_defaults.currency'],
      ['a text rate', (c: any) => (c.pricing_defaults.items[0].rate = '15000'), 'pricing_defaults.items[0].rate'],
      ['an unknown recurring period', (c: any) => (c.pricing_defaults.recurring[0].period = 'weekly'), 'pricing_defaults.recurring[0].period'],
      ['a missing recurring amount', (c: any) => delete c.pricing_defaults.recurring[0].amount, 'pricing_defaults.recurring[0].amount'],
      ['a non-text title', (c: any) => (c.blocks.b_intro.title = 5), 'blocks.b_intro.title'],
      ['a non-boolean hide_title', (c: any) => (c.blocks.b_intro.hide_title = 'yes'), 'blocks.b_intro.hide_title'],
      ['a non-text subtitle', (c: any) => (c.blocks.b_intro.subtitle = 5), 'blocks.b_intro.subtitle'],
      ['a long subtitle', (c: any) => (c.blocks.b_intro.subtitle = 'x'.repeat(201)), 'blocks.b_intro.subtitle'],
      ['a non-boolean package bullets flag', (c: any) => (c.blocks.b_packages.data.packages[0].bullets = 'no'), 'blocks.b_packages.data.packages[0].bullets'],
    ])('rejects %s', (_label, mutate, path) => {
      const c = fullContent();
      mutate(c);
      expect(paths(draft(c).errors)).toEqual([path]);
    });
  });

  it('accepts the optional display options (hidden heading, grey subtitle, unbulleted package lines)', () => {
    const c = fullContent();
    c.blocks.b_intro.hide_title = true;
    c.blocks.b_intro.subtitle = '(* If required by the client only)';
    c.blocks.b_packages.data.packages[0].bullets = false;
    expect(validateTemplateContent(c, 'publish').errors).toEqual({});
  });

  describe('rich text (only the PDF renderer\'s tags, never attributes)', () => {
    const withHtml = (html: string) => {
      const c = fullContent();
      c.blocks.b_story.data.html = html;
      return draft(c).errors['blocks.b_story.data.html'];
    };

    it.each(['<p>ok</p>', '<h1>t</h1><div><strong>s</strong> <i>i</i> <u>u</u></div>', '<li>one</li>', 'a <2 and 3> b', 'x<br />y', '<P>case</P>'])(
      'accepts %s',
      (html) => expect(withHtml(html)).toBeUndefined(),
    );

    it.each([
      ['<script>alert(1)</script>', /<script> tag is not allowed/],
      ['<img src=x onerror=alert(1)>', /<img> tag is not allowed/],
      ['<a href="https://x">x</a>', /<a> tag is not allowed/],
      ['<p style="color:red">x</p>', /Tags cannot have attributes \(<p>\)/],
      ['<b onclick="x()">x</b>', /Tags cannot have attributes/],
      ['<span>x</span>', /<span> tag is not allowed/],
      ['<!-- hidden -->', /Comments and declarations are not allowed/],
      ['<svg/onload=alert(1)>', /<svg> tag is not allowed/],
    ])('rejects %s', (html, message) => {
      expect(withHtml(html)?.[0]).toMatch(message);
    });

    it('list items and callouts allow inline formatting only', () => {
      const c = fullContent();
      c.blocks.b_scope.data.items = ['<p>para</p>'];
      c.blocks.b_note.data.text = '<h2>big</h2>';
      const { errors } = draft(c);
      expect(errors['blocks.b_scope.data.items[0]'][0]).toMatch(/<p> tag is not allowed/);
      expect(errors['blocks.b_note.data.text'][0]).toMatch(/<h2> tag is not allowed/);
    });

    it('plain text fields are not parsed as markup (the renderer escapes them)', () => {
      const c = fullContent();
      c.blocks.b_intro.data.text = '<script>x</script>';
      expect(draft(c).valid).toBe(true);
    });
  });

  describe('semantic rules (warnings on a draft, errors on publish)', () => {
    const both = (mutate: (c: any) => void) => {
      const c = fullContent();
      mutate(c);
      return { draft: draft(c), publish: publish(c) };
    };

    it.each([
      ['an unknown placeholder', (c: any) => (c.blocks.b_intro.data.text = 'Hi {{customer}}'), 'blocks.b_intro.data.text', 'Unknown placeholder {{customer}}.'],
      ['a placeholder with spaces', (c: any) => (c.blocks.b_intro.data.text = 'Hi {{ client_name }}'), 'blocks.b_intro.data.text', 'Unknown placeholder {{ client_name }}.'],
      ['a render-time placeholder outside terms/callouts', (c: any) => (c.blocks.b_intro.data.text = '{{proposal_total}}'), 'blocks.b_intro.data.text', '{{proposal_total}} can only be used in Terms and Callout blocks.'],
      ['payment percentages not adding up to 100', (c: any) => (c.blocks.b_payment.data.rows[1].percent = 50), 'blocks.b_payment.data.rows', 'Payment percentages must add up to 100 (currently 83.33).'],
      ['two payment tables', (c: any) => (c.blocks.b_payment2 = c.blocks.b_payment), 'blocks', 'Only one payment schedule block is allowed.'],
      ['two pricing tables', (c: any) => (c.blocks.b_pricing2 = c.blocks.b_pricing), 'blocks', 'Only one pricing table block is allowed.'],
      ['two highlighted packages', (c: any) => (c.blocks.b_packages.data.packages[0].highlighted = true), 'blocks.b_packages.data.packages', 'At most one package can be highlighted.'],
      ['an empty block title', (c: any) => (c.blocks.b_intro.title = '  '), 'blocks.b_intro.title', 'Required.'],
      ['an empty list', (c: any) => (c.blocks.b_scope.data.items = []), 'blocks.b_scope.data.items', 'Add at least one entry.'],
      ['no payment rows', (c: any) => (c.blocks.b_payment.data.rows = []), 'blocks.b_payment.data.rows', 'Add at least one entry.'],
      ['no enabled block', (c: any) => (c.sections = ['cover']), 'sections', 'Enable at least one content block.'],
      ['a pricing row the proposal calculation rejects', (c: any) => (c.pricing_defaults.items[0].rate = -5), 'pricing_defaults.items', 'Proposal item 1 rate cannot be negative.'],
      ['a line discount above qty × rate', (c: any) => (c.pricing_defaults.items[1].discount = 99999), 'pricing_defaults.items', 'Proposal item 2 discount cannot be greater than quantity × rate (₹10000.00).'],
      ['a proposal discount above the subtotal', (c: any) => (c.pricing_defaults.discount = 1_000_000), 'pricing_defaults.discount', "The discount cannot be greater than the default items' subtotal (25800)."],
    ])('%s', (_label, mutate, path, message) => {
      const result = both(mutate);
      expect(result.draft.valid).toBe(true);
      expect(result.draft.warnings[path]).toEqual([message]);
      expect(result.publish.valid).toBe(false);
      expect(result.publish.errors[path]).toEqual([message]);
    });

    it('a disabled block is kept and validated, but does not count as enabled content', () => {
      const c = fullContent();
      c.sections = ['cover', 'b_intro'];
      expect(publish(c).valid).toBe(true);
    });

    it('render-time placeholders are allowed in terms and callouts', () => {
      expect(messages(publish(fullContent()).errors)).toBe('');
    });
  });

  describe('assertValidTemplateContent', () => {
    it('throws 400 with JSON-path keyed errors and returns warnings otherwise', () => {
      const c = fullContent();
      c.blocks.b_story.data.html = '<script>x</script>';
      try {
        assertValidTemplateContent(c, 'draft');
        fail('expected a 400');
      } catch (e) {
        expect(e).toBeInstanceOf(BadRequestException);
        const body = (e as BadRequestException).getResponse() as any;
        expect(body.message).toBe('Template content is invalid.');
        expect(Object.keys(body.errors)).toEqual(['blocks.b_story.data.html']);
      }
      expect(assertValidTemplateContent(blankTemplateContent(), 'draft').warnings).toHaveProperty('sections');
      expect(() => assertValidTemplateContent(blankTemplateContent(), 'publish')).toThrow(BadRequestException);
    });
  });

  describe('canonical hash', () => {
    it('ignores object key order but not array order or values', () => {
      const a = { sections: ['cover', 'b_x'], blocks: { b_x: { type: 'TEXT', title: 'T', data: { text: 'x' } } } };
      const b = { blocks: { b_x: { data: { text: 'x' }, title: 'T', type: 'TEXT' } }, sections: ['cover', 'b_x'] };
      expect(canonicalJson(a)).toBe(canonicalJson(b));
      expect(templateContentSha256(a)).toBe(templateContentSha256(b));
      expect(templateContentSha256(a)).toMatch(/^[0-9a-f]{64}$/);
      expect(templateContentSha256({ ...a, sections: ['b_x', 'cover'] })).not.toBe(templateContentSha256(a));
      expect(templateContentSha256({ ...b, blocks: { b_x: { ...b.blocks.b_x, title: 'U' } } })).not.toBe(templateContentSha256(a));
    });
  });
});
