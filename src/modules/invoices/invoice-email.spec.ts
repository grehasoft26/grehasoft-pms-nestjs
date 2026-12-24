import * as fs from 'fs';
import * as path from 'path';
import {
  INVOICE_EMAIL_LOGO_CID,
  buildInvoiceEmail,
  invoiceEmailLogoAttachment,
  loadInvoiceEmailLogo,
} from './invoice-email';

const build = (clientName: string | null, invoiceNumber = 'GSI/2026-27/050', withLogo = true) =>
  buildInvoiceEmail({ clientName, invoiceNumber, withLogo });

describe('invoice email content', () => {
  it('subject and plain-text body', () => {
    const { subject, text } = build('Acme Pvt Ltd');
    expect(subject).toBe('Invoice GSI/2026-27/050 from Grehasoft');
    expect(text).toBe(
      [
        'Hello Acme Pvt Ltd,',
        '',
        'Please find attached invoice GSI/2026-27/050.',
        '',
        'Kindly review the attached invoice and contact us if you have any questions.',
        '',
        'Thank you for choosing Grehasoft.',
        '',
        'Regards,',
        '',
        'Admin,',
        'Grehasoft',
        'Infopark, Kochi',
        '',
        'Email: admin@grehasoft.com',
        'Website: https://grehasoft.com',
      ].join('\n'),
    );
    expect(text).not.toContain('Grehasoft Smart IT Solutions'); // the old signature is gone
  });

  it('HTML body shows the client name, invoice number, wording and signature', () => {
    const { html } = build('Acme Pvt Ltd');
    expect(html).toContain('Hello Acme Pvt Ltd,</p>');
    expect(html).toContain('Please find attached invoice <strong>GSI/2026-27/050</strong>.');
    expect(html).toContain('Kindly review the attached invoice and contact us if you have any questions.');
    expect(html).toContain('Thank you for choosing Grehasoft.');
    expect(html).toContain('Regards,');
    expect(html).toContain('<strong>Admin,</strong>');
    expect(html).toMatch(/<strong[^>]*>Grehasoft<\/strong>/);
    expect(html).toContain('Infopark, Kochi');
    // order: body, regards, signature, contacts, logo
    const at = (s: string) => html.indexOf(s);
    expect(at('Hello')).toBeLessThan(at('Regards,'));
    expect(at('Regards,')).toBeLessThan(at('Admin,'));
    expect(at('Infopark, Kochi')).toBeLessThan(at('mailto:'));
    expect(at('https://grehasoft.com')).toBeLessThan(at('<img'));
  });

  it('a missing client name falls back to "Client" in both parts', () => {
    const { text, html } = build(null);
    expect(text.startsWith('Hello Client,')).toBe(true);
    expect(html).toContain('Hello Client,</p>');
  });

  it('email and website links with their icons', () => {
    const { html } = build('Acme');
    expect(html).toContain('&#9993;</span>&nbsp;<a href="mailto:admin@grehasoft.com"');
    expect(html).toContain('>admin@grehasoft.com</a>');
    expect(html).toContain('&#127760;</span>&nbsp;<a href="https://grehasoft.com" target="_blank"');
    expect(html).toContain('>https://grehasoft.com</a>');
  });

  it('dynamic values are escaped in the HTML (no markup injection)', () => {
    const { html, text } = build(`A & B <script>alert("x")</script> 'Ltd'`, 'INV/<b>1</b>');
    expect(html).toContain('Hello A &amp; B &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &#39;Ltd&#39;,');
    expect(html).toContain('<strong>INV/&lt;b&gt;1&lt;/b&gt;</strong>');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<b>1</b>');
    // the plain-text part shows the values as typed
    expect(text).toContain(`Hello A & B <script>alert("x")</script> 'Ltd',`);
  });

  it('the logo is the inline CID image below the contacts: 130px wide, auto height, with alt text', () => {
    const { html } = build('Acme');
    const img = html.match(/<img [^>]*>/g) ?? [];
    expect(img).toHaveLength(1);
    expect(img[0]).toContain(`src="cid:${INVOICE_EMAIL_LOGO_CID}"`);
    expect(img[0]).toContain('width="130"');
    expect(img[0]).not.toMatch(/\sheight="/); // aspect ratio kept by the client
    expect(img[0]).toContain('height: auto;');
    expect(img[0]).toContain('alt="Grehasoft Smart IT Solutions"');
    // no local path, data URI or remote URL for the image
    expect(html).not.toMatch(/src="(?!cid:)/);
  });

  it('without the logo file the HTML has no image reference', () => {
    const { html } = build('Acme', 'GSI/2026-27/050', false);
    expect(html).not.toContain('<img');
    expect(html).not.toContain('cid:');
    expect(html).toContain('https://grehasoft.com</a>');
  });

  it('email-client friendly markup: table layout, inline styles, no inline SVG, no <style> block', () => {
    const { html } = build('Acme');
    expect(html).toContain('role="presentation"');
    expect(html).toContain('max-width: 600px');
    expect(html).toContain('<meta name="viewport"');
    expect(html).not.toMatch(/<svg|<style|<script|class="/i);
  });
});

describe('invoice email logo', () => {
  const repoLogo = path.join(__dirname, '..', '..', '..', 'media', 'email', 'grehasoft-logo.png');

  it('the official logo file ships in media/email (PNG, 746x273)', () => {
    const png = fs.readFileSync(repoLogo);
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(png.readUInt32BE(16)).toBe(746); // IHDR width
    expect(png.readUInt32BE(20)).toBe(273); // IHDR height
    expect(png.length).toBeLessThan(30 * 1024); // light enough for an email
  });

  it('is loaded from media/email and attached inline with the id the HTML refers to', () => {
    const logo = loadInvoiceEmailLogo();
    expect(logo).not.toBeNull();
    expect(logo!.equals(fs.readFileSync(repoLogo))).toBe(true);
    expect(invoiceEmailLogoAttachment(logo!)).toEqual({
      filename: 'grehasoft-logo.png',
      content: logo,
      contentType: 'image/png',
      cid: INVOICE_EMAIL_LOGO_CID,
      contentDisposition: 'inline',
    });
  });
});
