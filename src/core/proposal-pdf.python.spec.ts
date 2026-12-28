import { execFileSync, spawnSync } from 'child_process';
import * as path from 'path';

/**
 * Runs the Python tests of the proposal PDF generator (test/python/test_*.py):
 * - test_generate_proposal_pdf.py: section order (saved order, disabled sections, legacy configs) and pricing
 *   (saved items/totals are authoritative, stale builder pricing is never printed, qty/rate/discount/tax lines);
 * - test_proposal_blocks.py: typed template blocks (rendering, validation, section order with blocks) and
 *   legacy parity with the generator as it was before typed blocks (test/python/fixtures).
 * Skipped when Python with reportlab and pypdf is not available on this machine.
 */
const BACKEND_ROOT = path.resolve(__dirname, '..', '..');
const PYTHON = process.env.PYTHON_BIN || (process.platform === 'win32' ? 'python' : 'python3');

const pythonReady = (() => {
  const probe = spawnSync(PYTHON, ['-c', 'import reportlab, pypdf'], { encoding: 'utf8' });
  return probe.status === 0;
})();

(pythonReady ? describe : describe.skip)('proposal PDF generator (Python)', () => {
  it('passes its unittest suite', () => {
    let output = '';
    try {
      output = execFileSync(
        PYTHON,
        ['-B', '-W', 'ignore', '-m', 'unittest', 'discover', '-s', 'test/python', '-p', 'test_*.py'],
        { cwd: BACKEND_ROOT, encoding: 'utf8', stdio: 'pipe', timeout: 300000 },
      );
    } catch (err: any) {
      throw new Error(`Python tests failed:\n${err.stdout || ''}\n${err.stderr || ''}`);
    }
    expect(output).toBeDefined();
  }, 330000);
});
