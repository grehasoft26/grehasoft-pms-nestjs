import * as fs from 'fs';
import * as path from 'path';

/**
 * Content of the invoice email ("Send Email" on an invoice): subject, plain-text and HTML parts, and the
 * signature with the official Grehasoft logo. The logo travels with the email as an inline (CID) image, so it
 * shows in Gmail, Outlook and mobile clients without a hosted URL or a local path in the HTML.
 */

export const INVOICE_EMAIL_LOGO_FILE = 'grehasoft-logo.png';
/** Content-ID the HTML refers to as cid:… (the inline logo attachment carries the same id). */
export const INVOICE_EMAIL_LOGO_CID = 'grehasoft-logo@grehasoft.com';
export const INVOICE_EMAIL_LOGO_ALT = 'Grehasoft Smart IT Solutions';
/** Display width in the email; the height follows the logo's own aspect ratio. */
export const INVOICE_EMAIL_LOGO_WIDTH = 130;

export const SIGNATURE_EMAIL = 'admin@grehasoft.com';
export const SIGNATURE_WEBSITE = 'https://grehasoft.com';

// Grehasoft brand colours (from the official logo)
const BRAND_BLUE = '#0050F0';
const BRAND_GREEN = '#18B028';
const TEXT = '#333333';
const MUTED = '#5F6372';
const FONT = 'Arial, Helvetica, sans-serif';

/** Text for the HTML part: & < > " ' escaped. */
export const escapeHtml = (value: unknown) =>
  String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

export interface InvoiceEmailInput {
  clientName?: string | null;
  invoiceNumber: string;
  /** Whether the inline logo is attached (the HTML only refers to it then). */
  withLogo: boolean;
}

export function buildInvoiceEmail({ clientName, invoiceNumber, withLogo }: InvoiceEmailInput) {
  const name = clientName || 'Client';
  const subject = `Invoice ${invoiceNumber} from Grehasoft`;

  const text = [
    `Hello ${name},`,
    '',
    `Please find attached invoice ${invoiceNumber}.`,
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
    `Email: ${SIGNATURE_EMAIL}`,
    `Website: ${SIGNATURE_WEBSITE}`,
  ].join('\n');

  const p = `margin: 0 0 14px 0; font-family: ${FONT}; font-size: 14px; line-height: 21px; color: ${TEXT};`;
  const link = `color: ${BRAND_BLUE}; text-decoration: none;`;
  const logo = withLogo
    ? `
          <tr>
            <td style="padding: 12px 0 0 12px;">
              <img src="cid:${INVOICE_EMAIL_LOGO_CID}" width="${INVOICE_EMAIL_LOGO_WIDTH}" alt="${escapeHtml(INVOICE_EMAIL_LOGO_ALT)}" style="display: block; width: ${INVOICE_EMAIL_LOGO_WIDTH}px; max-width: ${INVOICE_EMAIL_LOGO_WIDTH}px; height: auto; border: 0; outline: none; text-decoration: none;" />
            </td>
          </tr>`
    : '';

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin: 0; padding: 0; background-color: #ffffff;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse: collapse;">
    <tr>
      <td style="padding: 16px;">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse: collapse; width: 100%; max-width: 600px;">
          <tr>
            <td>
              <p style="${p}">Hello ${escapeHtml(name)},</p>
              <p style="${p}">Please find attached invoice <strong>${escapeHtml(invoiceNumber)}</strong>.</p>
              <p style="${p}">Kindly review the attached invoice and contact us if you have any questions.</p>
              <p style="${p}">Thank you for choosing Grehasoft.</p>
              <p style="${p} margin-bottom: 12px;">Regards,</p>
            </td>
          </tr>
          <tr>
            <td>
              <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse: collapse;">
                <tr>
                  <td style="border-left: 3px solid ${BRAND_GREEN}; padding: 0 0 0 12px; font-family: ${FONT}; font-size: 14px; line-height: 20px; color: ${TEXT};">
                    <strong>Admin,</strong><br />
                    <strong style="color: ${BRAND_BLUE};">Grehasoft</strong><br />
                    <span style="color: ${MUTED};">Infopark, Kochi</span>
                  </td>
                </tr>
                <tr>
                  <td style="padding: 8px 0 0 12px; font-family: ${FONT}; font-size: 13px; line-height: 20px; color: ${MUTED};">
                    <span style="color: ${BRAND_BLUE};">&#9993;</span>&nbsp;<a href="mailto:${SIGNATURE_EMAIL}" style="${link}">${SIGNATURE_EMAIL}</a><br />
                    <span>&#127760;</span>&nbsp;<a href="${SIGNATURE_WEBSITE}" target="_blank" style="${link}">${SIGNATURE_WEBSITE}</a>
                  </td>
                </tr>${logo}
              </table>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return { subject, text, html };
}

let cachedLogo: Buffer | null | undefined;

/** The official logo file (media/email/grehasoft-logo.png, copied to dist/media by the build), or null if absent. */
export function loadInvoiceEmailLogo(): Buffer | null {
  if (cachedLogo !== undefined) return cachedLogo;
  const candidates = [
    path.join(process.cwd(), 'media', 'email', INVOICE_EMAIL_LOGO_FILE),
    path.join(process.cwd(), 'dist', 'media', 'email', INVOICE_EMAIL_LOGO_FILE),
    path.join(__dirname, '..', '..', '..', 'media', 'email', INVOICE_EMAIL_LOGO_FILE),
    path.join(__dirname, '..', '..', '..', '..', 'media', 'email', INVOICE_EMAIL_LOGO_FILE),
  ];
  const found = candidates.find((p) => fs.existsSync(p));
  cachedLogo = found ? fs.readFileSync(found) : null;
  return cachedLogo;
}

/** Inline attachment for the logo, referenced from the HTML as cid:INVOICE_EMAIL_LOGO_CID. */
export function invoiceEmailLogoAttachment(logo: Buffer) {
  return {
    filename: INVOICE_EMAIL_LOGO_FILE,
    content: logo,
    contentType: 'image/png',
    cid: INVOICE_EMAIL_LOGO_CID,
    contentDisposition: 'inline' as const,
  };
}
