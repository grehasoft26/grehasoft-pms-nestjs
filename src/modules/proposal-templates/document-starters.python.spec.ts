import { execFileSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PdfService } from '../../core/pdf.service';
import { getStarterBlueprint } from './starter-blueprints';
import { DOCUMENT_STARTER_KEYS } from './document-starters';
import { buildTemplatePreview } from './template-preview';
import { materializeTemplateProposal } from '../proposals/proposal-template';

/**
 * The five recreated proposals through the REAL renderer (PdfService -> scripts/generate_proposal_pdf.py):
 * - content parity: the text of each generated PDF equals the text of the original PDF (normalised: whitespace and
 *   list-bullet glyphs removed), except the reviewed differences recorded in the fixture (text that is an image in
 *   the original, the KSFE logo shown as text, the closing's two-column extraction order, a repeated table header);
 * - same page count as the original;
 * - Aura's pricing table prints the saved totals (₹37,750); the other proposals print no pricing table at all,
 *   so their display amounts can never be read as proposal totals;
 * - the template preview of every starter renders.
 * Skipped when Python with reportlab and pypdf is not available.
 */
const BACKEND_ROOT = path.resolve(__dirname, '..', '..', '..');
const PYTHON = process.env.PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3');
const pythonReady = spawnSync(PYTHON, ['-c', 'import reportlab, pypdf'], { encoding: 'utf8' }).status === 0;
const PY_ENV = { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' };
const FIXTURE = JSON.parse(fs.readFileSync(path.join(BACKEND_ROOT, 'test', 'python', 'fixtures', 'document_starter_originals.json'), 'utf8'));

/** Normalised text of a PDF (as the fixture), its page texts and the differences to `original` (difflib). */
const PARITY_PY = `
import sys, json, difflib
from pypdf import PdfReader
BULLETS = {"\\u2022", "\\uf0b7", "o", "\\u2013", "\\u25aa", "\\uf0a7"}
reader = PdfReader(sys.argv[1])
pages = [(p.extract_text() or "") for p in reader.pages]
text = "\\n".join(pages).replace("\\u2011", "-").replace("\\x00", "")
generated = "".join(t for t in text.split() if t not in BULLETS)
original = open(sys.argv[2], encoding="utf-8").read()
sm = difflib.SequenceMatcher(None, original, generated, autojunk=False)
diffs = [{"op": op, "original": original[i1:i2], "generated": generated[j1:j2]} for op, i1, i2, j1, j2 in sm.get_opcodes() if op != "equal"]
print(json.dumps({"pages": [" ".join(p.split()) for p in pages], "diffs": diffs}))
`;

function parity(pdf: Buffer, originalText: string) {
  const stamp = `${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const pdfFile = path.join(os.tmpdir(), `starter_${stamp}.pdf`);
  const textFile = path.join(os.tmpdir(), `starter_${stamp}.txt`);
  fs.writeFileSync(pdfFile, pdf);
  fs.writeFileSync(textFile, originalText, 'utf8');
  try {
    const out = execFileSync(PYTHON, ['-B', '-W', 'ignore', '-c', PARITY_PY, pdfFile, textFile], {
      cwd: BACKEND_ROOT,
      encoding: 'utf8',
      env: PY_ENV,
      timeout: 120000,
    });
    return JSON.parse(out) as { pages: string[]; diffs: { op: string; original: string; generated: string }[] };
  } finally {
    fs.unlinkSync(pdfFile);
    fs.unlinkSync(textFile);
  }
}

const ORIGINALS: Record<string, { client: string; date: [number, number, number] }> = {
  [DOCUMENT_STARTER_KEYS.aura]: { client: 'Aura Uniforms - Sharjah', date: [2026, 9, 10] },
  [DOCUMENT_STARTER_KEYS.ksfe]: { client: 'KSFE', date: [2026, 6, 26] },
  [DOCUMENT_STARTER_KEYS.sg]: { client: 'S & G Massage Clinics', date: [2026, 8, 20] },
  [DOCUMENT_STARTER_KEYS.falcon]: { client: 'Falcon Bottled Drinking Water, U.A.E.', date: [2026, 9, 30] },
  [DOCUMENT_STARTER_KEYS.meral]: { client: 'Meral Exports and Imports Pvt Ltd', date: [2026, 3, 27] },
};

(pythonReady ? describe : describe.skip)('document starters through the Python renderer', () => {
  const pdf = new PdfService();

  async function render(key: string) {
    const starter = getStarterBlueprint(key)!;
    const original = ORIGINALS[key];
    const { lines, totals, builderConfig } = materializeTemplateProposal({
      content: starter.content,
      source: { template_id: 1, version_id: 1, version_number: 1, service_key: 'qa', template_name: starter.name, content_sha256: 'h' },
      proposalTitle: 'Proposal',
      clientName: original.client,
      clientCompany: original.client,
      leadName: original.client,
      serviceName: 'Service',
      selectedItems: [],
      appliedById: 1,
      now: new Date(original.date[0], original.date[1] - 1, original.date[2], 10),
    });
    const buffer = await pdf.generateProposalPdf(
      { id: 1, title: 'Proposal', items: lines, ...totals, client: { name: original.client, company_name: original.client } },
      builderConfig,
    );
    return { buffer, totals };
  }

  it.each(Object.values(DOCUMENT_STARTER_KEYS))(
    '%s: generated text equals the original PDF text except the reviewed differences, on the same number of pages',
    async (key) => {
      const expected = FIXTURE.starters[key];
      const { buffer } = await render(key);
      const result = parity(buffer, expected.original_text);
      expect(result.diffs).toEqual(expected.expected_differences);
      expect(result.pages.length).toBe(expected.original_pages);
    },
    180000,
  );

  it('Aura: the pricing table prints the saved rows and totals (₹37750), with the original labels', async () => {
    const { buffer, totals } = await render(DOCUMENT_STARTER_KEYS.aura);
    expect(totals.amount).toBe(37750);
    const text = parity(buffer, '').pages.join(' ');
    expect(text).toContain('Service Description Cost (INR)');
    expect(text).toContain('Sub Pages About us, Services, Products, Industry We Serve, Contact Us 1250 x 5 ₹6250');
    expect(text).toContain('Contact Forms, Enquiry Form Integration & WhatsApp Chat Integration ₹1000');
    expect(text).toContain('Total Estimated Cost ₹37750 Grand Total ₹37750');
    expect(text).not.toContain('Discount');
  }, 180000);

  it.each([DOCUMENT_STARTER_KEYS.ksfe, DOCUMENT_STARTER_KEYS.sg, DOCUMENT_STARTER_KEYS.falcon, DOCUMENT_STARTER_KEYS.meral])(
    '%s: no pricing table is printed, so display amounts are never shown as proposal totals',
    async (key) => {
      const text = parity((await render(key)).buffer, '').pages.join(' ');
      expect(text).not.toMatch(/Grand Total|Subtotal/);
    },
    180000,
  );

  it.each(Object.values(DOCUMENT_STARTER_KEYS))('%s: the template preview renders with sample data', async (key) => {
    const preview = buildTemplatePreview(getStarterBlueprint(key)!.content, new Date(2026, 11, 24));
    const buffer = await pdf.generateProposalPdf(preview.proposal, preview.builderConfig);
    const pages = parity(buffer, '').pages;
    expect(pages[0]).toContain('Sample Company (Preview Data)');
    expect(pages[0]).toContain('24-12-2026');
  }, 180000);
});
