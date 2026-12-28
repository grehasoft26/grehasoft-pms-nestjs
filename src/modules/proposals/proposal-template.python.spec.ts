import { execFileSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Test } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { ProposalsService } from './proposals.service';
import { PrismaService } from '../../core/prisma.service';
import { PdfService } from '../../core/pdf.service';
import { MailerService } from '../../core/mailer.service';
import { STANDARD_WEBSITE_STARTER_KEY, getStarterBlueprint } from '../proposal-templates/starter-blueprints';
import { templateContentSha256, validateTemplateContent } from '../proposal-templates/template-content';

/**
 * Proposal Template Management, Phase 5, through the REAL Python renderer (scripts/generate_proposal_pdf.py):
 * - a proposal created from a published template (the Standard Website starter, published with its website
 *   structure filled in) renders through the block renderer: lead values, saved pricing, Builder edits, every
 *   fixed policy page exactly once (no legacy FIXED_SECTIONS appended on top of the template's own blocks);
 * - legacy proposals render exactly as the renderer renders their stored config (GET, POST download and preview).
 * Skipped when Python with reportlab and pypdf is not available.
 */
const BACKEND_ROOT = path.resolve(__dirname, '..', '..', '..');
const PYTHON = process.env.PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3');
const pythonReady = spawnSync(PYTHON, ['-c', 'import reportlab, pypdf'], { encoding: 'utf8' }).status === 0;
const PY_ENV = { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' };

function pdfPages(buffer: Buffer): string[] {
  const file = path.join(os.tmpdir(), `tpl_proposal_${process.pid}_${Date.now()}.pdf`);
  fs.writeFileSync(file, buffer);
  try {
    const out = execFileSync(
      PYTHON,
      ['-B', '-W', 'ignore', '-c', 'import sys, json\nfrom pypdf import PdfReader\nprint(json.dumps([" ".join((p.extract_text() or "").split()) for p in PdfReader(sys.argv[1]).pages]))', file],
      { cwd: BACKEND_ROOT, encoding: 'utf8', env: PY_ENV, timeout: 120000 },
    );
    return JSON.parse(out);
  } finally {
    fs.unlinkSync(file);
  }
}

const count = (text: string, s: string) => text.split(s).length - 1;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const staff = { id: 7, is_superuser: true, role: { name: 'SUPER_ADMIN' } };

(pythonReady ? describe : describe.skip)('template proposals through the Python renderer', () => {
  const content = clone(getStarterBlueprint(STANDARD_WEBSITE_STARTER_KEY)!.content) as any;
  content.blocks.b_website_structure.data.html = '<p>Home, About {{client_company}}, Services, Contact</p>';

  let stored: any = null;
  const LEAD = { id: 5, name: 'Jane Cooper', company_name: 'Acme Ltd', client_id: null, email: 'jane@example.test', service_required: ['Business Website'] };
  let leadRow: any = LEAD;
  const prisma: any = {
    lead: { findUnique: async () => clone(leadRow) },
    client: { findUnique: async () => null, findFirst: async () => null },
    proposalTemplate: {
      findUnique: async () => ({
        id: 9, name: 'Standard Website', service_key: 'standard-website', crm_services: ['Business Website'], is_active: true, archived_at: null,
        versions: [{ id: 21, version_number: 1, schema_version: 1, content: clone(content), content_sha256: templateContentSha256(content) }],
      }),
    },
    proposal: {
      create: async ({ data }: any) => (stored = { id: 31, ...clone(data), items: [], lead: { name: 'Jane Cooper', email: 'jane@example.test' } }),
      update: async ({ data }: any) => (stored = { ...stored, ...clone(data) }),
      findUnique: async () => stored && clone(stored),
    },
    proposalItem: {
      create: async ({ data }: any) => stored.items.push({ id: stored.items.length + 1, ...data }),
      deleteMany: async () => ((stored.items = []), { count: 0 }),
    },
  };
  let svc: ProposalsService;
  const pdf = new PdfService();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [ProposalsService, { provide: PdfService, useValue: pdf }, { provide: PrismaService, useValue: prisma }, { provide: MailerService, useValue: {} }],
    }).compile();
    svc = moduleRef.get(ProposalsService);
  });

  it('the published content is valid (the starter with its website structure filled in)', () => {
    expect(validateTemplateContent(content, 'publish').valid).toBe(true);
  });

  it('renders a proposal created from the template: lead values, saved pricing, each policy page once', async () => {
    await svc.create(staff, { lead: 5, title: 'Acme Website', status: 'draft', items: [{ service: 'Business Website', qty: 1, rate: 0 }], template_id: 9 });
    expect(stored.builder_config.content_schema).toBe(1);
    // Price it in the "Builder" (the existing pricing rules), then download the saved proposal
    await svc.update(31, staff, { builder_config: clone(stored.builder_config), items: [{ service: 'Business Website', qty: 1, rate: 45000 }, { service: 'Hosting', qty: 1, rate: 5000 }], discount: 0 });
    const pages = pdfPages(await svc.generatePdfStream(31, staff));
    const text = pages.join(' ');

    expect(text).toContain('Acme Website Proposal');
    expect(text).toContain('Acme Ltd');
    expect(text).toContain('Home, About Acme Ltd, Services, Contact');
    expect(text).toContain('Grand Total Rs 50,000.00');
    expect(text).toContain('Business Website');
    for (const heading of ['Financial Investment', 'Additional Charges', '3. Maintenance Cost', 'TERMS AND CONDITIONS', 'WISHING YOU A GREAT DAY!!']) {
      expect(count(text, heading)).toBe(1);
    }
    expect(text).not.toContain('Cover Letter');
    expect(text).not.toContain('Payment Terms & Schedule'); // disabled block of the template, kept but not printed
    expect(text).not.toContain('{{');
  }, 180000);

  it('renders Builder edits to blocks and section order, keeping the template reference', async () => {
    const config = clone(stored.builder_config);
    config.blocks.b_project_overview.data.html = '<p>Edited overview for Acme.</p>';
    config.sections = config.sections.filter((s: string) => s !== 'b_scope_of_work');
    await svc.update(31, staff, { builder_config: config });
    expect(stored.builder_config.source_template).toMatchObject({ template_id: 9, version_id: 21, version_number: 1 });
    const text = pdfPages(await svc.generatePdfStream(31, staff)).join(' ');
    expect(text).toContain('Edited overview for Acme.');
    expect(text).not.toContain('Scope of Work');
    expect(count(text, 'TERMS AND CONDITIONS')).toBe(1);
  }, 180000);

  it('the live preview renders unsaved edits through the block renderer', async () => {
    const config = clone(stored.builder_config);
    config.blocks.b_project_overview.data.html = '<p>Unsaved preview text.</p>';
    const text = pdfPages(await svc.previewPdfStream(staff, { id: 31, title: 'Acme Website', builder_config: config })).join(' ');
    expect(text).toContain('Unsaved preview text.');
    expect(count(text, 'TERMS AND CONDITIONS')).toBe(1);
  }, 180000);

  it('a block the renderer cannot render is reported as a 400', async () => {
    const config = clone(stored.builder_config);
    config.blocks.b_project_overview.type = 'EVAL';
    const err = await svc.previewPdfStream(staff, { id: 31, builder_config: config }).catch((e) => e);
    expect(err).toBeInstanceOf(BadRequestException);
    expect(err.message).toMatch(/^The proposal content cannot be rendered: blocks\.b_project_overview\.type: Unknown block type 'EVAL'/);
  }, 120000);

  it('a lead with markup-like characters and no company: the new proposal saves and renders (audit M1)', async () => {
    leadRow = { ...LEAD, name: 'Jane <b>Cooper</b> & Co', company_name: '' };
    try {
      await svc.create(staff, { lead: 5, title: 'Jane Website', status: 'draft', items: [{ service: 'Business Website', qty: 1, rate: 0 }], template_id: 9 });
      // The untouched materialized content passes the save rules (an autosave right after opening it succeeds)
      await svc.update(31, staff, { builder_config: clone(stored.builder_config) });
      const text = pdfPages(await svc.generatePdfStream(31, staff)).join(' ');
      // {{client_company}} falls back to the lead name; < > are shown as ‹ › and never become markup
      expect(text).toContain('Home, About Jane ‹b›Cooper‹/b› & Co, Services, Contact');
      expect(text).not.toContain('{{');
    } finally {
      leadRow = LEAD;
    }
  }, 180000);

  describe('legacy proposals', () => {
    const legacy = () => ({
      id: 32, lead_id: 5, client_id: null, title: 'Legacy Site', status: 'sent', subtotal: 1500, discount: 0, amount: 1500,
      items: [{ id: 1, service: 'SEO', description: '', cost: 1500 }],
      lead: { name: 'Jane Cooper', email: 'jane@example.test' },
      builder_config: {
        template: 'corporate',
        sections: ['cover', 'cover_letter', 'project_overview', 'pricing'],
        cover_page: { title: 'Legacy Site Proposal', preparedForName: 'Jane Cooper', preparedForCompany: 'Acme Ltd', proposalDate: 'December 23, 2026' },
        cover_letter: '<p>Dear Jane,</p>',
        project_overview: '<p>Legacy overview.</p>',
        pricing: { items: [{ service: 'SEO', description: '', cost: 1500, qty: 1, rate: 1500, discount: 0, tax: 0 }], subtotal: 1500, discount: 0, amount: 1500 },
      },
    });

    it('download, posted-config download and preview render exactly what the renderer renders for the stored config', async () => {
      stored = legacy();
      const formatted = await svc.findOne(32, staff);
      const direct = pdfPages(await pdf.generateProposalPdf(formatted));
      expect(direct.join(' ')).toContain('TERMS AND CONDITIONS'); // legacy fixed pages still appended
      expect(pdfPages(await svc.generatePdfStream(32, staff))).toEqual(direct);
      expect(pdfPages(await svc.generatePdfStream(32, staff, clone(legacy().builder_config)))).toEqual(direct);
      expect(pdfPages(await svc.previewPdfStream(staff, { id: 32, title: 'Legacy Site', builder_config: clone(legacy().builder_config) }))).toEqual(direct);
    }, 240000);
  });
});
