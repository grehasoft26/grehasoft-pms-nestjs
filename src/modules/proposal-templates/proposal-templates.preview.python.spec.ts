import { execFileSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { CanActivate, ExecutionContext, INestApplication, UnauthorizedException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { JwtAuthGuard } from '../../core/guards/jwt-auth.guard';
import { PdfService } from '../../core/pdf.service';
import { PrismaService } from '../../core/prisma.service';
import { ProposalTemplatesController } from './proposal-templates.controller';
import { ProposalTemplatesService } from './proposal-templates.service';
import { STANDARD_WEBSITE_STARTER_KEY, getStarterBlueprint } from './starter-blueprints';
import { BLOCK_ID_PATTERN, BLOCK_LAYOUTS, TEMPLATE_BLOCK_TYPES } from './template-content';
import { buildTemplatePreview } from './template-preview';

/**
 * Template preview through the REAL Python renderer (scripts/generate_proposal_pdf.py):
 * - the TypeScript block registry and the Python renderer registry agree;
 * - POST /proposal-templates/:id/preview_pdf renders the Standard Website starter end to end (guards, controller,
 *   service, PdfService, Python) and is read-only (the Prisma stub allows one read and nothing else);
 * - the starter's terms page prints exactly the legacy terms page.
 * Skipped when Python with reportlab and pypdf is not available.
 */
const BACKEND_ROOT = path.resolve(__dirname, '..', '..', '..');
const SCRIPT = path.join(BACKEND_ROOT, 'scripts', 'generate_proposal_pdf.py');
const PYTHON = process.env.PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3');
const pythonReady = spawnSync(PYTHON, ['-c', 'import reportlab, pypdf'], { encoding: 'utf8' }).status === 0;
const PY_ENV = { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' };

const python = (code: string, ...args: string[]) =>
  execFileSync(PYTHON, ['-B', '-W', 'ignore', '-c', code, ...args], { cwd: BACKEND_ROOT, encoding: 'utf8', env: PY_ENV, timeout: 120000 });

/** Text of every page of a PDF, whitespace collapsed. */
function pdfPages(buffer: Buffer): string[] {
  const file = path.join(os.tmpdir(), `tpl_preview_${process.pid}_${Date.now()}.pdf`);
  fs.writeFileSync(file, buffer);
  try {
    const out = python(
      'import sys, json\nfrom pypdf import PdfReader\nprint(json.dumps([" ".join((p.extract_text() or "").split()) for p in PdfReader(sys.argv[1]).pages]))',
      file,
    );
    return JSON.parse(out);
  } finally {
    fs.unlinkSync(file);
  }
}

const count = (text: string, s: string) => text.split(s).length - 1;

(pythonReady ? describe : describe.skip)('template preview through the Python renderer', () => {
  const pdf = new PdfService();
  const starter = getStarterBlueprint(STANDARD_WEBSITE_STARTER_KEY)!;

  it('the Python renderer registry matches the TypeScript block registry', () => {
    const out = python(
      [
        'import importlib.util, json, sys',
        'spec = importlib.util.spec_from_file_location("g", sys.argv[1]); g = importlib.util.module_from_spec(spec); spec.loader.exec_module(g)',
        'print(json.dumps({"types": sorted(g.BLOCK_RENDERERS), "layouts": g.BLOCK_LAYOUTS, "id": g.BLOCK_ID_RE.pattern, "schema": g.CONTENT_SCHEMA_VERSION}))',
      ].join('\n'),
      SCRIPT,
    );
    const py = JSON.parse(out);
    expect(py.types).toEqual([...TEMPLATE_BLOCK_TYPES].sort());
    expect(py.layouts).toEqual(BLOCK_LAYOUTS);
    expect(py.id).toBe(BLOCK_ID_PATTERN.source);
    expect(py.schema).toBe(1);
  }, 60000);

  describe('POST /api/v1/proposal-templates/:id/preview_pdf', () => {
    let app: INestApplication;
    const prismaCalls: string[] = [];
    const deny = (model: string) =>
      new Proxy(
        {},
        {
          get: (_t, prop) => {
            prismaCalls.push(`${model}.${String(prop)}`);
            if (model === 'proposalTemplate' && prop === 'findUnique') {
              return async () => ({ id: 5, draft_content: starter.content, versions: [] });
            }
            throw new Error(`Unexpected Prisma call ${model}.${String(prop)}`);
          },
        },
      );
    const prismaStub = { proposalTemplate: deny('proposalTemplate'), proposalTemplateVersion: deny('proposalTemplateVersion'), proposal: deny('proposal') };
    const role = (name: string, permissions: string[]) => ({ id: 1, name, permissions, deleted_at: null });
    const USERS: Record<string, any> = {
      templateManager: { id: 18, is_superuser: false, role: role('TEMPLATE_MANAGER', ['MANAGE_PROPOSAL_TEMPLATES']) },
      salesManager: { id: 15, is_superuser: false, role: role('SALES_MANAGER', ['MANAGE_LEADS', 'MANAGE_PROPOSALS']) },
    };

    beforeAll(async () => {
      class TestAuthGuard implements CanActivate {
        canActivate(context: ExecutionContext) {
          const req = context.switchToHttp().getRequest();
          const user = USERS[String(req.headers['x-test-user'])];
          if (!user) throw new UnauthorizedException();
          req.user = user;
          return true;
        }
      }
      const moduleRef = await Test.createTestingModule({
        controllers: [ProposalTemplatesController],
        providers: [ProposalTemplatesService, PdfService, { provide: PrismaService, useValue: prismaStub }],
      })
        .overrideGuard(JwtAuthGuard)
        .useClass(TestAuthGuard)
        .compile();
      app = moduleRef.createNestApplication();
      await app.init();
    });

    afterAll(async () => {
      await app?.close();
    });

    beforeEach(() => prismaCalls.splice(0));

    it('returns the Standard Website starter as a PDF with sample data, reading the template once and writing nothing', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/proposal-templates/5/preview_pdf')
        .set('x-test-user', 'templateManager')
        .send({})
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on('data', (c: Buffer) => chunks.push(c));
          r.on('end', () => cb(null, Buffer.concat(chunks)));
        });
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(res.headers['content-disposition']).toBe('inline; filename="proposal-template-5-preview.pdf"');
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['x-preview-data']).toBe('sample');
      expect((res.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
      expect(prismaCalls).toEqual(['proposalTemplate.findUnique']);

      const pages = pdfPages(res.body);
      const text = pages.join(' ');
      // Sample data, clearly labelled
      expect(text).toContain('Sample Proposal (Template Preview)');
      expect(text).toContain('Sample Company (Preview Data)');
      expect(text).toContain('Grand Total Rs 75,000.00');
      // The legacy page order, each page once; the disabled payment block is not printed as a page
      const headings = [
        'Thank you for considering Grehasoft', 'Project Overview', 'Scope of Work', 'Proposed Website Structure & Pages',
        'Project Deliverables & Milestones', 'Financial Investment', 'Additional Charges', '3. Maintenance Cost',
        'TERMS AND CONDITIONS',
      ];
      const positions = headings.map((h) => text.indexOf(h));
      expect(positions).not.toContain(-1);
      expect(positions).toEqual([...positions].sort((a, b) => a - b));
      for (const h of ['Additional Charges', '3. Maintenance Cost', 'TERMS AND CONDITIONS', 'Financial Investment']) {
        expect(count(text, h)).toBe(1);
      }
      expect(text).not.toContain('Payment Terms & Schedule');
      // Payment terms inside the terms, from the payment block's percentages
      expect(text).toContain('1. Payment Terms The payment for the project is scheduled as follows:');
      expect(text).toContain('• 50% Advance: payable immediately to kick off the development.');
      expect(text).toContain('• 30% Development Milestone: payable upon completion of core modules.');
      expect(text).toContain('• 20% Final Deployment: payable prior to launching the production workspace.');
      expect(text).toContain('15. Support & Availability');
      expect(text).toContain('WISHING YOU A GREAT DAY!!');
      // The maintenance note shares the maintenance page
      const maintenancePage = pages.find((p) => p.includes('3. Maintenance Cost'))!;
      expect(maintenancePage).toContain('If the client does not opt for any maintenance plan');
      expect(maintenancePage).toContain('3. Maintenance Cost (* If required by the client only)');
      // As on the legacy pages: no "Cover Letter" or "Maintenance Note" heading, and the SSL lines are not bulleted
      expect(text).not.toContain('Cover Letter');
      expect(text).not.toContain('Maintenance Note');
      expect(text).toContain('If a free SSL certificate is used, no additional charge applies.');
      expect(text).not.toContain('• If a free SSL certificate');
    }, 120000);

    it('denies a proposal manager without MANAGE_PROPOSAL_TEMPLATES (no read, no render)', async () => {
      const res = await request(app.getHttpServer()).post('/api/v1/proposal-templates/5/preview_pdf').set('x-test-user', 'salesManager').send({});
      expect(res.status).toBe(403);
      expect(prismaCalls).toEqual([]);
    });

    it('rejects invalid content with 400 before rendering', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/v1/proposal-templates/5/preview_pdf')
        .set('x-test-user', 'templateManager')
        .send({ content: { sections: ['b_x'], blocks: { b_x: { type: 'IMAGE_GALLERY', title: 'x', data: {} } } } });
      expect(res.status).toBe(400);
      expect(res.body.errors).toEqual({ 'blocks.b_x.type': ['IMAGE_GALLERY blocks are not supported yet.'] });
    });
  });

  it('the renderer itself refuses unknown block types with a recognisable error', async () => {
    const preview = buildTemplatePreview({ sections: ['b_x'], blocks: { b_x: { type: 'TEXT', title: 'x', data: { text: 'x' } } } });
    preview.builderConfig.blocks.b_x.type = 'EVAL';
    await expect(pdf.generateProposalPdf(preview.proposal, preview.builderConfig)).rejects.toThrow(
      /TEMPLATE_BLOCK_ERROR: blocks\.b_x\.type: Unknown block type 'EVAL'/,
    );
  }, 60000);

  it("the starter's terms page prints exactly the legacy terms and conditions page", async () => {
    const preview = buildTemplatePreview(starter.content as any);
    const fromStarter = pdfPages(await pdf.generateProposalPdf(preview.proposal, preview.builderConfig)).join(' ');
    // The same sample proposal through the legacy path (no content_schema: legacy default pages)
    const legacyConfig = { cover_page: preview.builderConfig.cover_page, pricing: preview.builderConfig.pricing };
    const fromLegacy = pdfPages(await pdf.generateProposalPdf(preview.proposal, legacyConfig)).join(' ');
    const termsOf = (text: string) => text.slice(text.indexOf('TERMS AND CONDITIONS'));
    expect(termsOf(fromLegacy).length).toBeGreaterThan(1000);
    expect(termsOf(fromStarter)).toBe(termsOf(fromLegacy));
  }, 120000);
});
