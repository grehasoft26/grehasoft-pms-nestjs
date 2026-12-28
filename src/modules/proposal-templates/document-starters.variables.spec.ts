import { execFileSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PdfService } from '../../core/pdf.service';
import {
  FILL_ONCE_PLACEHOLDERS,
  MAX_TEMPLATE_VARIABLES,
  RENDER_TIME_PLACEHOLDERS,
  resolveTemplateVariables,
  templateVariableValues,
  validateTemplateContent,
} from './template-content';
import { buildTemplatePreview } from './template-preview';
import { getStarterBlueprint, listStarterBlueprints } from './starter-blueprints';
import { DOCUMENT_STARTERS, DOCUMENT_STARTER_KEYS } from './document-starters';
import { materializeTemplateProposal } from '../proposals/proposal-template';

/**
 * N1: the five document starters are fully editable. Every client-specific reference in their text is a document
 * variable ({{key}} with an editable value, content.variables) or the CRM placeholder {{client_company}}; the
 * values are the original wording, so the initial documents are unchanged (fixture: the starter content before
 * the change). Proposals and the preview are made from the content with the variables filled in.
 * The Logo & Branding entry (meral-logo-branding) is its later restructured content (PACKAGE blocks, the fixed
 * logo_branding design); its text still equals the original PDF exactly (document-starters.python.spec.ts).
 */
const BACKEND_ROOT = path.resolve(__dirname, '..', '..', '..');
const ORIGINAL_CONTENT: Record<string, unknown> = JSON.parse(
  fs.readFileSync(path.join(BACKEND_ROOT, 'test', 'python', 'fixtures', 'document_starter_content_original.json'), 'utf8'),
);

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const starter = (key: string) => clone(getStarterBlueprint(key)!.content) as Record<string, any>;
const KEYS = Object.values(DOCUMENT_STARTER_KEYS);
const BUILT_INS: readonly string[] = [...FILL_ONCE_PLACEHOLDERS, ...RENDER_TIME_PLACEHOLDERS];

/** Every string of `value` with its JSON path. */
function strings(value: unknown, at = ''): { path: string; text: string }[] {
  if (typeof value === 'string') return [{ path: at, text: value }];
  if (Array.isArray(value)) return value.flatMap((v, i) => strings(v, `${at}[${i}]`));
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => strings(v, at ? `${at}.${k}` : k));
  return [];
}
const placeholdersIn = (value: unknown) =>
  strings(value).flatMap(({ text }) => [...text.matchAll(/\{\{([^{}]*)\}\}/g)].map((m) => m[1]));
const withoutVariables = (content: Record<string, any>) => {
  const { variables: _variables, ...rest } = content;
  return rest;
};

/** The client-specific wording of the five original documents (client names, places, offices, products, sites, dates). */
const CLIENT_SPECIFIC = [
  /\bAura\b/i,
  /\bSharjah\b/i,
  /S\s*&\s*G\b/,
  /\bTherapeutic\b/i,
  /\bMassage\b/i,
  /\bCanada\b/i,
  /\bKSFE\b/i,
  /\bErnakulam\b/i,
  /\bKakkaanad\b/i,
  /\bChitty\b/i,
  /\b42 branches\b/i,
  /\bRegional Office\b/i,
  /\bClinics?\b/i,
  /\bFalcon/i,
  /\bDubai\b/i,
  /U\.A\.E/i,
  /\bAugust 2026\b/i,
  /\bMeral\b/i,
  /\bExports\b/i,
];

const materialize = (content: Record<string, any>, client = 'Acme Trading LLC') =>
  materializeTemplateProposal({
    content,
    source: { template_id: 1, version_id: 1, version_number: 1, service_key: 'qa', template_name: 'QA', content_sha256: 'h' },
    proposalTitle: 'Proposal',
    clientName: client,
    clientCompany: client,
    leadName: client,
    serviceName: 'Service',
    selectedItems: [{ service: 'Selected Service', qty: 1, rate: 1000 }],
    appliedById: 1,
    now: new Date(2026, 11, 24, 10),
  });

const setVariable = (content: Record<string, any>, key: string, value: string) => {
  const entry = content.variables.find((v: any) => v.key === key);
  expect(entry).toBeDefined();
  entry.value = value;
  return content;
};

describe('document variables (content.variables)', () => {
  const doc = (text: string, variables?: unknown) => ({
    ...(variables === undefined ? {} : { variables }),
    sections: ['cover', 'b_intro'],
    blocks: { b_intro: { type: 'TEXT', title: 'Intro', data: { text } } },
  });

  it('a declared variable is a known placeholder in any text; an undeclared one stays unknown', () => {
    const ok = validateTemplateContent(doc('For {{client_short}}', [{ key: 'client_short', label: 'Client', value: 'Acme' }]), 'publish');
    expect(ok).toEqual({ errors: {}, warnings: {}, valid: true });
    const unknown = validateTemplateContent(doc('For {{client_short}}'), 'publish');
    expect(unknown.errors['blocks.b_intro.data.text']).toEqual(['Unknown placeholder {{client_short}}.']);
  });

  it.each([
    [{ key: 'Client', label: 'x', value: 'y' }, 'variables[0].key', 'Use 2–40 lower-case letters, digits or underscores, starting with a letter.'],
    [{ key: '1st', label: 'x', value: 'y' }, 'variables[0].key', 'Use 2–40 lower-case letters, digits or underscores, starting with a letter.'],
    [{ key: 'client_company', label: 'x', value: 'y' }, 'variables[0].key', '{{client_company}} is a built-in placeholder.'],
    [{ key: 'proposal_total', label: 'x', value: 'y' }, 'variables[0].key', '{{proposal_total}} is a built-in placeholder.'],
    [{ key: 'ok_key', label: 'x', value: '<b>Acme</b>' }, 'variables[0].value', 'One line of text without < > { or }.'],
    [{ key: 'ok_key', label: 'x', value: '{{client_name}}' }, 'variables[0].value', 'One line of text without < > { or }.'],
    [{ key: 'ok_key', label: 'x', value: 'two\nlines' }, 'variables[0].value', 'One line of text without < > { or }.'],
    [{ key: 'ok_key', label: 'x', value: 'a'.repeat(301) }, 'variables[0].value', 'At most 300 characters are allowed.'],
    [{ key: 'ok_key', label: 'l'.repeat(81), value: 'y' }, 'variables[0].label', 'At most 80 characters are allowed.'],
    [{ key: 'ok_key', label: 'x' }, 'variables[0].value', 'Required.'],
    [{ key: 'ok_key', label: 'x', value: 'y', extra: 1 }, 'variables[0].extra', 'Unknown field.'],
  ])('rejects the variable %j (%s)', (variable, at, message) => {
    const result = validateTemplateContent(doc('text', [variable]), 'draft');
    expect(result.valid).toBe(false);
    expect(result.errors[at]).toContain(message);
  });

  it('rejects duplicate keys, a non-list and more than the maximum', () => {
    const dup = validateTemplateContent(doc('{{aa}}', [{ key: 'aa', label: 'A', value: '1' }, { key: 'aa', label: 'B', value: '2' }]), 'draft');
    expect(dup.errors['variables[1].key']).toEqual(['{{aa}} is declared twice.']);
    expect(validateTemplateContent(doc('x', { aa: '1' }), 'draft').errors.variables).toEqual(['Must be a list.']);
    const many = Array.from({ length: MAX_TEMPLATE_VARIABLES + 1 }, (_, i) => ({ key: `v${i}x`, label: 'L', value: 'V' }));
    expect(validateTemplateContent(doc('x', many), 'draft').errors.variables).toEqual([`At most ${MAX_TEMPLATE_VARIABLES} entries are allowed.`]);
  });

  it('an empty label or value can be saved as a draft but not published', () => {
    const content = doc('{{aa}}', [{ key: 'aa', label: ' ', value: '' }]);
    expect(validateTemplateContent(content, 'draft')).toMatchObject({ valid: true, warnings: { 'variables[0].label': ['Required.'], 'variables[0].value': ['Required.'] } });
    expect(validateTemplateContent(content, 'publish').valid).toBe(false);
  });

  it('with the values filled in, every field must still be within its limit', () => {
    const content = {
      variables: [{ key: 'long_name', label: 'Name', value: 'x'.repeat(130) }],
      sections: ['cover', 'b_intro'],
      blocks: { b_intro: { type: 'TEXT', title: 'About {{long_name}}', data: { text: 'ok' } } },
    };
    const result = validateTemplateContent(content, 'draft');
    expect(result.valid).toBe(false);
    expect(result.errors['blocks.b_intro.title']).toEqual(['With the document variables filled in: At most 120 characters are allowed.']);
  });

  it('resolveTemplateVariables fills declared variables everywhere, keeps built-in and unknown placeholders, drops `variables`', () => {
    const content = {
      variables: [{ key: 'brand', label: 'Brand', value: 'S & G' }],
      cover: { design: { title: '{{brand}} Proposal', prepared_for: [{ text: '<b>{{client_company}}</b>' }, { text: '{{brand}}, {{brand}}' }] } },
      sections: ['cover', 'b_t'],
      blocks: { b_t: { type: 'TABLE', title: '{{brand}} rates', data: { columns: [{ label: '{{brand}}' }], rows: [{ cells: ['{{brand}} {{other}} {{proposal_total}}'] }] } } },
      pricing_defaults: { items: [{ service: '{{brand}} setup', qty: 1, rate: 1 }] },
    };
    const before = clone(content);
    const resolved: any = resolveTemplateVariables(content);
    expect(content).toEqual(before); // not mutated
    expect(resolved).not.toHaveProperty('variables');
    expect(resolved.cover.design.title).toBe('S & G Proposal');
    expect(resolved.cover.design.prepared_for).toEqual([{ text: '<b>{{client_company}}</b>' }, { text: 'S & G, S & G' }]);
    expect(resolved.blocks.b_t.title).toBe('S & G rates');
    expect(resolved.blocks.b_t.data.columns[0].label).toBe('S & G');
    expect(resolved.blocks.b_t.data.rows[0].cells[0]).toBe('S & G {{other}} {{proposal_total}}');
    expect(resolved.pricing_defaults.items[0].service).toBe('S & G setup');
  });

  it('content without variables resolves to an equal copy (existing templates and the Standard Website starter are unaffected)', () => {
    const standard = getStarterBlueprint('standard-website')!.content;
    expect(standard).not.toHaveProperty('variables');
    expect(resolveTemplateVariables(standard)).toEqual(standard);
    expect(templateVariableValues(standard)).toEqual({});
  });
});

describe('the five document starters are fully editable (N1)', () => {
  it('the Standard Website starter is not changed', () => {
    const standard = listStarterBlueprints().find((s) => s.key === 'standard-website')!;
    expect(JSON.stringify(standard.content)).not.toMatch(/variables/);
  });

  it.each(KEYS)('%s: the initial document is exactly the original starter (variables filled with the original wording)', (key) => {
    expect(clone(resolveTemplateVariables(starter(key)))).toEqual(ORIGINAL_CONTENT[key]);
  });

  it.each(KEYS)('%s: valid for publishing', (key) => {
    expect(validateTemplateContent(starter(key), 'publish')).toEqual({ errors: {}, warnings: {}, valid: true });
  });

  it.each(KEYS)('%s: no client-specific wording is hardcoded outside the document variables', (key) => {
    const hits = strings(withoutVariables(starter(key))).flatMap(({ path: at, text }) =>
      CLIENT_SPECIFIC.filter((re) => re.test(text)).map((re) => `${at}: ${re}`),
    );
    expect(hits).toEqual([]);
  });

  it('the original client-specific wording is in the variable values (with the cover client name from the CRM)', () => {
    const values = (key: string) => (starter(key).variables ?? []).map((v: any) => v.value);
    expect(values(DOCUMENT_STARTER_KEYS.aura)).toEqual(['Aura Uniforms', 'Sharjah', 'S & G Therapeutic Mobile Massage', 'Canada']);
    expect(values(DOCUMENT_STARTER_KEYS.ksfe)).toEqual(['KSFE', 'Regional Office', 'Ernakulam', 'REGIONAL OFFICE, KAKKAANAD.', 'Chitty', 'chitty', '42']);
    expect(values(DOCUMENT_STARTER_KEYS.sg)).toEqual(['massage therapy and wellness']);
    expect(values(DOCUMENT_STARTER_KEYS.falcon)).toEqual(['Falcon Bottled Water', 'Falcon', 'https://falconbottledwater.com', 'Dubai', 'U.A.E.', 'August 2026']);
    expect(values(DOCUMENT_STARTER_KEYS.meral)).toEqual([]);
    for (const key of KEYS) expect(placeholdersIn(starter(key).cover)).toContain('client_company');
  });

  it.each(KEYS)('%s: every placeholder is declared or built in, and every variable is used', (key) => {
    const content = starter(key);
    const declared = (content.variables ?? []).map((v: any) => v.key);
    const used = new Set(placeholdersIn(withoutVariables(content)));
    for (const name of used) expect([...declared, ...BUILT_INS]).toContain(name);
    for (const name of declared) expect(used.has(name)).toBe(true);
  });

  it.each(KEYS)('%s: every variable occurrence changes with its value (proposal content and preview)', (key) => {
    const content = starter(key);
    for (const v of content.variables ?? []) {
      const marker = `Edited ${v.key.toUpperCase()}`;
      const uses = strings(withoutVariables(content)).reduce((n, { text }) => n + text.split(`{{${v.key}}}`).length - 1, 0);
      const edited = setVariable(clone(content), v.key, marker);
      const count = (value: unknown) => strings(value).reduce((n, { text }) => n + text.split(marker).length - 1, 0);
      const { builderConfig } = materialize(edited);
      expect(count({ ...builderConfig, cover_page: builderConfig.cover_page.design, source_template: null })).toBe(uses);
      const preview = buildTemplatePreview(edited, new Date(2026, 11, 24));
      expect(count({ ...preview.builderConfig, cover_page: preview.builderConfig.cover_page.design })).toBe(uses);
    }
  });

  it('a created proposal holds the filled text only: no document variables or their placeholders', () => {
    for (const key of KEYS) {
      const { builderConfig } = materialize(starter(key));
      expect(JSON.stringify(builderConfig)).not.toMatch(/"variables"/);
      expect(placeholdersIn(builderConfig).filter((n) => !(RENDER_TIME_PLACEHOLDERS as readonly string[]).includes(n))).toEqual([]);
      expect(builderConfig.cover_page.design.prepared_for[0].text).toContain('Acme Trading LLC');
    }
  });

  it('KSFE: renaming the client changes every reference; the original name is gone from the proposal', () => {
    const content = starter(DOCUMENT_STARTER_KEYS.ksfe);
    setVariable(content, 'client_short_name', 'ACME Chits');
    setVariable(content, 'client_region', 'Thrissur');
    setVariable(content, 'client_address', 'HEAD OFFICE, THRISSUR.');
    const json = JSON.stringify(materialize(content, 'ACME Chits Ltd').builderConfig);
    expect(json).not.toMatch(/KSFE|Ernakulam|KAKKAANAD/);
    expect(json).toContain('We look forward to supporting ACME Chits Regional Office Thrissur in generating quality chitty enquiries');
    expect(json).toContain('HEAD OFFICE, THRISSUR.');
  });

  it('text can also be edited directly: a placeholder replaced by literal text, a variable removed when unused', () => {
    const content = starter(DOCUMENT_STARTER_KEYS.aura);
    content.blocks.b_project_overview.data.html = content.blocks.b_project_overview.data.html
      .replace('{{overview_client_name}}', 'Aura Uniforms')
      .replace('({{overview_client_region}})', '(UAE)');
    content.variables = content.variables.filter((v: any) => !v.key.startsWith('overview_'));
    expect(validateTemplateContent(content, 'publish').valid).toBe(true);
    const html = materialize(content).builderConfig.blocks.b_project_overview.data.html;
    expect(html).toContain('for <i>Aura Uniforms</i>, focused on:');
    expect(html).toContain('insurance-based clients (UAE)');
  });

  it('a variable left in the text after its declaration is removed cannot be published', () => {
    const content = starter(DOCUMENT_STARTER_KEYS.falcon);
    content.variables = content.variables.filter((v: any) => v.key !== 'client_city');
    const result = validateTemplateContent(content, 'publish');
    expect(result.errors['blocks.b_problem.data.html']).toEqual(['Unknown placeholder {{client_city}}.']);
  });

  it('a proposal snapshot does not change when the template is edited afterwards', () => {
    const v1 = starter(DOCUMENT_STARTER_KEYS.falcon);
    const snapshot = clone(materialize(v1).builderConfig);
    const v2 = setVariable(clone(v1), 'client_brand', 'Blue Spring Water');
    v2.blocks.b_goal.data.html = '<p>Edited goal</p>';
    expect(JSON.stringify(materialize(v2).builderConfig)).toContain('Blue Spring Water');
    expect(clone(materialize(v1).builderConfig)).toEqual(snapshot); // v1 still gives the same proposal
    expect(JSON.stringify(snapshot)).toContain('Falcon Bottled Water — SEO · AEO · GEO · GBP Proposal');
  });

  it('DOCUMENT_STARTERS lists the same five starters', () => {
    expect(DOCUMENT_STARTERS.map((s) => s.key)).toEqual(KEYS);
  });
});

/* ---------------------------------- edited values in the generated PDF (Python) ---------------------------------- */

const PYTHON = process.env.PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3');
const pythonReady = spawnSync(PYTHON, ['-c', 'import reportlab, pypdf'], { encoding: 'utf8' }).status === 0;
const PY_ENV = { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' };
const TEXT_PY = `
import sys, json
from pypdf import PdfReader
print(json.dumps([" ".join((p.extract_text() or "").replace("\\u2011", "-").split()) for p in PdfReader(sys.argv[1]).pages]))
`;

function pdfPages(pdf: Buffer): string[] {
  const file = path.join(os.tmpdir(), `starter_vars_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2)}.pdf`);
  fs.writeFileSync(file, pdf);
  try {
    return JSON.parse(execFileSync(PYTHON, ['-B', '-W', 'ignore', '-c', TEXT_PY, file], { cwd: BACKEND_ROOT, encoding: 'utf8', env: PY_ENV, timeout: 120000 }));
  } finally {
    fs.unlinkSync(file);
  }
}

(pythonReady ? describe : describe.skip)('edited document variables in the generated PDF', () => {
  const pdf = new PdfService();

  it('KSFE preview: the edited client name, office and address are printed everywhere instead of the original', async () => {
    const content = starter(DOCUMENT_STARTER_KEYS.ksfe);
    setVariable(content, 'client_short_name', 'ACME Chits');
    setVariable(content, 'client_region', 'Thrissur');
    setVariable(content, 'client_address', 'HEAD OFFICE, THRISSUR.');
    const preview = buildTemplatePreview(content, new Date(2026, 11, 24));
    const text = pdfPages(await pdf.generateProposalPdf(preview.proposal, preview.builderConfig)).join(' ');
    expect(text).not.toMatch(/KSFE|Ernakulam|KAKKAANAD/);
    expect(text).toContain('HEAD OFFICE, THRISSUR.');
    expect(text).toContain('ACME Chits Regional Office, Thrissur');
    expect(text).toContain("through ACME Chits's advertising account");
    expect(text).toContain('Sample Company (Preview Data)');
  }, 180000);

  it('Falcon proposal: the cover title, website and body use the edited values; the CRM company is on the cover', async () => {
    const content = starter(DOCUMENT_STARTER_KEYS.falcon);
    setVariable(content, 'client_brand', 'Blue Spring Water');
    setVariable(content, 'client_short_name', 'Blue Spring');
    setVariable(content, 'client_website', 'https://bluespring.example');
    setVariable(content, 'client_city', 'Abu Dhabi');
    setVariable(content, 'baseline_period', 'November 2026');
    const { lines, totals, builderConfig } = materialize(content, 'Blue Spring Trading LLC');
    const pages = pdfPages(
      await pdf.generateProposalPdf({ id: 1, title: 'Proposal', items: lines, ...totals, client: { name: 'Blue Spring Trading LLC', company_name: 'Blue Spring Trading LLC' } }, builderConfig),
    );
    const text = pages.join(' ');
    expect(pages[0]).toContain('Blue Spring Water — SEO · AEO · GEO · GBP Proposal');
    expect(pages[0]).toContain('Blue Spring Trading LLC');
    expect(pages[0]).toContain('Website: https://bluespring.example');
    expect(text).toContain("Blue Spring's website shows strong organic visibility");
    expect(text).toContain('Current baseline (November 2026)');
    expect(text).toContain('bottled water delivery Abu Dhabi');
    expect(text).not.toMatch(/Falcon|Dubai|August 2026/);
  }, 180000);
});
