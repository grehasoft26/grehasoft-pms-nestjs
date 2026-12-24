import * as fs from 'fs';
import * as path from 'path';
import { BadRequestException, ForbiddenException, InternalServerErrorException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import { MailerService } from './mailer.service';
import { PERMISSIONS_KEY } from './decorators/permissions.decorator';
import { InvoicesService } from '../modules/invoices/invoices.service';
import { InvoicePaymentsService } from '../modules/invoices/invoice-payments.service';
import { InvoicesController } from '../modules/invoices/invoices.controller';
import { InvoicePaymentsController } from '../modules/invoices/invoice-payments.controller';
import { ProposalsService } from '../modules/proposals/proposals.service';
import { ProposalsController } from '../modules/proposals/proposals.controller';
import { HrService } from '../modules/hr/hr.service';
import { HrDocumentsController } from '../modules/hr/hr.controller';

jest.mock('nodemailer', () => ({ createTransport: jest.fn() }));

/**
 * Every PMS email goes through the one shared transport and sender (Hostinger, admin@grehasoft.com): invoices,
 * payment receipts, proposals and HR offer letters, each with the REAL MailerService over a mocked nodemailer
 * transport (no email is ever sent). An SMTP failure is an error for every flow, and nothing is marked as sent.
 */
const SENDER = 'Grehasoft <admin@grehasoft.com>';
const ENV: Record<string, string> = {
  EMAIL_HOST: 'smtp.mailhost.test',
  EMAIL_PORT: '587',
  EMAIL_HOST_USER: 'admin@grehasoft.com',
  EMAIL_HOST_PASSWORD: 'never-logged-secret',
  DEFAULT_FROM_EMAIL: SENDER,
};
const config = { get: jest.fn((key: string) => ENV[key]) } as unknown as ConfigService;
const PDF = Buffer.from('%PDF-1.4 test');

let transport: { sendMail: jest.Mock };
let mailer: MailerService;
const sent = () => transport.sendMail.mock.calls.map((c) => c[0]);

beforeEach(() => {
  jest.restoreAllMocks();
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  transport = { sendMail: jest.fn(async () => ({ messageId: 'm-1' })) };
  (nodemailer.createTransport as jest.Mock).mockReset().mockReturnValue(transport);
  mailer = new MailerService(config);
});

const smtpFails = () => transport.sendMail.mockRejectedValue(Object.assign(new Error('Connection timeout'), { code: 'ETIMEDOUT' }));

describe('invoice email', () => {
  const setup = () => {
    const prisma: any = { client: { findUnique: jest.fn(async () => ({ id: 10, name: 'Acme', email: 'billing@acme.test' })) } };
    const pdf: any = { generateInvoicePdf: jest.fn(async () => PDF) };
    const svc = new InvoicesService(prisma, pdf, mailer, config);
    jest.spyOn(svc, 'findOne').mockResolvedValue({ id: 50, client: 10, invoice_number: 'GSI/2026-27/050' } as any);
    return { svc, prisma, pdf };
  };

  it("is sent from the shared sender to the invoice client's email with the generated PDF", async () => {
    const { svc, pdf } = setup();
    await expect(svc.sendEmail(50, { id: 1 })).resolves.toEqual({ message: 'Email sent' });
    expect(pdf.generateInvoicePdf).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual([
      expect.objectContaining({
        from: SENDER,
        to: 'billing@acme.test',
        subject: 'Invoice GSI/2026-27/050 from Grehasoft',
        attachments: [
          { filename: 'invoice_GSI_2026-27_050.pdf', content: PDF },
          expect.objectContaining({ filename: 'grehasoft-logo.png', cid: 'grehasoft-logo@grehasoft.com', contentDisposition: 'inline' }),
        ],
      }),
    ]);
    // Both parts reach the transport
    expect(sent()[0].text).toContain('Hello Acme,');
    expect(sent()[0].html).toContain('Hello Acme,');
  });

  it('an SMTP failure is a 500 error (never "Email sent")', async () => {
    const { svc } = setup();
    smtpFails();
    await expect(svc.sendEmail(50, { id: 1 })).rejects.toThrow(
      new InternalServerErrorException('Failed to send invoice email. Please check server email configuration.'),
    );
  });

  it('a client without email is a 400 and nothing is sent', async () => {
    const { svc, prisma } = setup();
    prisma.client.findUnique.mockResolvedValue({ id: 10, name: 'Acme', email: '' });
    await expect(svc.sendEmail(50, { id: 1 })).rejects.toThrow(BadRequestException);
    expect(transport.sendMail).not.toHaveBeenCalled();
  });
});

describe('payment receipt email', () => {
  const payment = (client: Record<string, unknown>) => ({
    id: 10,
    amount: 5000,
    payment_date: new Date('2026-09-05T00:00:00.000Z'),
    payment_mode: 'bank',
    invoice: { invoice_number: 'GSI/2026-27/012', client_id: 5, client },
  });
  const setup = (client: Record<string, unknown> = { name: 'Jane', company_name: 'TechCorp', email: 'jane@techcorp.test' }) => {
    const prisma: any = {
      invoicePayment: { findUnique: jest.fn(async () => payment(client)) },
      client: { findFirst: jest.fn(async () => ({ id: 99 })) },
    };
    const svc = new InvoicePaymentsService(prisma, {} as any, mailer, config);
    jest.spyOn(svc, 'generateReceiptPdfStream').mockResolvedValue({ buffer: PDF, filename: 'receipt_RCT-2026-27-012_TechCorp.pdf' } as any);
    jest.spyOn(svc, 'getOrAssignReceiptNumber').mockResolvedValue('RCT-2026-27-012');
    return { svc, prisma };
  };

  it('is sent from the shared sender with the receipt PDF; subject and text unchanged', async () => {
    const { svc } = setup();
    await expect(svc.sendEmail(10, { id: 1, role: { name: 'ADMIN' } })).resolves.toEqual({ message: 'Email sent' });
    const [mail] = sent();
    expect(mail).toMatchObject({
      from: SENDER,
      to: 'jane@techcorp.test',
      subject: 'Payment Receipt - RCT-2026-27-012',
      attachments: [{ filename: 'receipt_RCT-2026-27-012_TechCorp.pdf', content: PDF }],
    });
    expect(mail.text).toContain('Dear Jane,');
    expect(mail.html).toContain('<p style="margin: 0 0 12px 0;">Dear Jane,</p>');
    expect(mail.html).toContain('<strong>Receipt No:</strong> RCT-2026-27-012<br />');
    expect(mail.html).toContain('<strong>Amount Received:</strong> ₹5,000<br />');
  });

  it('client-provided values are escaped in the HTML part (the text part keeps them as typed)', async () => {
    const { svc } = setup({ name: 'A & B <script>alert("x")</script> \'Ltd\'', email: 'ab@client.test' });
    await svc.sendEmail(10, { id: 1, role: { name: 'ADMIN' } });
    const [mail] = sent();
    expect(mail.html).toContain('Dear A &amp; B &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &#39;Ltd&#39;,');
    expect(mail.html).not.toContain('<script>');
    expect(mail.text).toContain('Dear A & B <script>alert("x")</script> \'Ltd\',');
  });

  it('an SMTP failure is a 500 error', async () => {
    const { svc } = setup();
    smtpFails();
    await expect(svc.sendEmail(10, { id: 1, role: { name: 'ADMIN' } })).rejects.toThrow(InternalServerErrorException);
  });

  it("a client portal user cannot email another client's receipt (nothing is sent)", async () => {
    const { svc } = setup();
    await expect(svc.sendEmail(10, { id: 7, role: { name: 'CLIENT' }, role_name: 'CLIENT' })).rejects.toThrow(ForbiddenException);
    expect(transport.sendMail).not.toHaveBeenCalled();
  });
});

describe('proposal email', () => {
  const setup = (status = 'draft') => {
    const prisma: any = { proposal: { update: jest.fn(async () => ({})) } };
    const pdf: any = { generateProposalPdf: jest.fn(async () => PDF) };
    const svc = new ProposalsService(prisma, pdf, mailer);
    jest.spyOn(svc, 'findOne').mockResolvedValue({ id: 7, title: 'Website', status, leadEmail: 'lead@client.test', leadName: 'Lee' } as any);
    return { svc, prisma };
  };

  it('is sent from the shared sender; the proposal is marked sent only after the server accepted it', async () => {
    const { svc, prisma } = setup();
    transport.sendMail.mockImplementation(async () => {
      expect(prisma.proposal.update).not.toHaveBeenCalled(); // not yet marked while sending
      return { messageId: 'm-2' };
    });
    await expect(svc.sendEmail(7, { id: 1 })).resolves.toEqual({ message: 'Proposal sent successfully.' });
    expect(sent()).toEqual([
      expect.objectContaining({ from: SENDER, to: 'lead@client.test', subject: 'Business Proposal - Website', attachments: [{ filename: 'proposal_7.pdf', content: PDF }] }),
    ]);
    expect(prisma.proposal.update).toHaveBeenCalledWith({ where: { id: 7 }, data: { status: 'sent', last_sent_at: expect.any(Date) } });
  });

  it('an SMTP failure is a 500 error and the proposal is NOT marked sent', async () => {
    const { svc, prisma } = setup();
    smtpFails();
    await expect(svc.sendEmail(7, { id: 1 })).rejects.toThrow(
      new InternalServerErrorException('Failed to send proposal email. Please check server email configuration.'),
    );
    expect(prisma.proposal.update).not.toHaveBeenCalled();
  });

  it('without email configuration nothing is sent and the proposal stays as it was', async () => {
    mailer = new MailerService({ get: () => undefined } as unknown as ConfigService);
    const { svc, prisma } = setup('sent');
    await expect(svc.sendEmail(7, { id: 1 })).rejects.toThrow(InternalServerErrorException);
    expect(transport.sendMail).not.toHaveBeenCalled();
    expect(prisma.proposal.update).not.toHaveBeenCalled();
  });

  it('a lead without email is a 400 and nothing is sent', async () => {
    const { svc, prisma } = setup();
    (svc.findOne as jest.Mock).mockResolvedValue({ id: 7, title: 'Website', leadEmail: null });
    await expect(svc.sendEmail(7, { id: 1 })).rejects.toThrow(BadRequestException);
    expect(transport.sendMail).not.toHaveBeenCalled();
    expect(prisma.proposal.update).not.toHaveBeenCalled();
  });
});

describe('HR offer letter email', () => {
  const setup = () => {
    const prisma: any = { user: { findUnique: jest.fn(async () => ({ id: 3, name: 'Ravi Kumar', email: 'ravi@staff.test' })) } };
    const svc = new HrService(prisma, {} as any, mailer, config);
    jest.spyOn(svc, 'generateOfferLetterPdf').mockResolvedValue(PDF as any);
    return { svc };
  };

  it('is sent from the shared sender with the offer letter PDF', async () => {
    const { svc } = setup();
    await expect(svc.sendOfferLetterEmail({ employee_id: 3 })).resolves.toEqual({ message: 'Email sent successfully' });
    expect(sent()).toEqual([
      expect.objectContaining({ from: SENDER, to: 'ravi@staff.test', subject: 'Your Job Offer Letter – Grehasoft', attachments: [{ filename: 'Offer_Letter_Ravi_Kumar.pdf', content: PDF }] }),
    ]);
  });

  it('an SMTP failure is a 500 error', async () => {
    const { svc } = setup();
    smtpFails();
    await expect(svc.sendOfferLetterEmail({ employee_id: 3 })).rejects.toThrow(InternalServerErrorException);
  });
});

describe('one transport, one sender', () => {
  it('the send endpoints keep their permissions', () => {
    const perms = (ctrl: any, method: string) => Reflect.getMetadata(PERMISSIONS_KEY, ctrl.prototype[method]) ?? Reflect.getMetadata(PERMISSIONS_KEY, ctrl);
    expect(perms(InvoicesController, 'sendEmail')).toEqual(['MANAGE_INVOICES']);
    expect(perms(InvoicePaymentsController, 'sendEmail')).toEqual(['MANAGE_INVOICES']);
    // The proposal endpoint's exact permission belongs to the proposal module (covered by the RBAC route matrix);
    // here it only has to stay permission-guarded
    expect(perms(ProposalsController, 'sendEmail')).toEqual(expect.arrayContaining([expect.any(String)]));
    expect(perms(HrDocumentsController, 'sendOfferLetterEmail')).toEqual(['GENERATE_HR_DOCS']);
  });

  it('no module creates its own transport or passes its own sender', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(p);
        else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts')) files.push(p);
      }
    };
    walk(path.join(__dirname, '..'));
    const transports = files.filter((f) => /nodemailer|createTransport/.test(fs.readFileSync(f, 'utf8')));
    expect(transports.map((f) => path.relative(path.join(__dirname, '..'), f).replace(/\\/g, '/'))).toEqual(['core/mailer.service.ts']);
    for (const f of files) {
      const src = fs.readFileSync(f, 'utf8');
      if (!src.includes('mailerService.sendMail')) continue;
      expect(src).not.toMatch(/sendMail\(\{[^}]*\bfrom\s*:/s);
      expect(src).not.toMatch(/noreply@|@gmail\.com/);
    }
  });
});
