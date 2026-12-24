import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';

/**
 * The single SMTP transport of the PMS. Every PMS email (invoices, payment receipts, proposals, HR offer letters,
 * …) is sent through it, authenticated as EMAIL_HOST_USER and sent from DEFAULT_FROM_EMAIL, which must be the same
 * mailbox (the Hostinger mailbox admin@grehasoft.com). See docs/EMAIL_CONFIGURATION.md.
 *
 * There is no fallback provider or sender: when the configuration is missing or invalid, a clear error is logged at
 * startup and every send fails (returns false, so the caller reports a failure); the rest of the PMS keeps running.
 */

/** SMTP ports supported by Hostinger: 465 = implicit TLS (SSL), 587 = STARTTLS (TLS required). */
export const SUPPORTED_SMTP_PORTS = [465, 587] as const;

/**
 * Transport timeouts (ms). The browser gives an email request 45 s, and the PDF is generated before sending, so
 * the SMTP part must fail well within that: DNS 10 s, TCP connect 10 s, server greeting 10 s, and at most 25 s of
 * socket inactivity during the session.
 */
export const SMTP_TIMEOUTS = {
  dnsTimeout: 10_000,
  connectionTimeout: 10_000,
  greetingTimeout: 10_000,
  socketTimeout: 25_000,
} as const;

export interface MailerConfig {
  host: string;
  port: (typeof SUPPORTED_SMTP_PORTS)[number];
  user: string;
  pass: string;
  /** DEFAULT_FROM_EMAIL as configured, e.g. "Grehasoft <admin@grehasoft.com>". */
  from: string;
  /** The address part of `from`. */
  fromAddress: string;
}

const EMAIL_ADDRESS = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
const HOSTNAME = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

/** "Name <addr>" or "addr" -> the address (undefined when it is not one of those forms). */
export function senderAddress(from: string): string | undefined {
  const named = /^[^<>]*<([^<>]+)>\s*$/.exec(from);
  const address = (named ? named[1] : from).trim();
  return EMAIL_ADDRESS.test(address) ? address : undefined;
}

/**
 * The SMTP configuration from the environment, or the problems that prevent sending. Messages name the
 * environment variables only, never their values.
 */
export function resolveMailerConfig(get: (key: string) => unknown): { config?: MailerConfig; problems: string[] } {
  const str = (key: string) => {
    const v = get(key);
    return v === undefined || v === null ? '' : String(v).trim();
  };
  const problems: string[] = [];

  const host = str('EMAIL_HOST');
  if (!host) problems.push('EMAIL_HOST is not set (the outgoing SMTP host from Hostinger hPanel).');
  else if (!HOSTNAME.test(host)) problems.push('EMAIL_HOST must be a host name only (no protocol, port, path or spaces).');

  const portRaw = str('EMAIL_PORT');
  const port = Number(portRaw);
  if (!portRaw) problems.push('EMAIL_PORT is not set (465 for SSL or 587 for STARTTLS).');
  else if (!(SUPPORTED_SMTP_PORTS as readonly number[]).includes(port)) problems.push('EMAIL_PORT must be 465 (SSL) or 587 (STARTTLS).');

  const user = str('EMAIL_HOST_USER');
  if (!user) problems.push('EMAIL_HOST_USER is not set (the mailbox address used to log in, e.g. admin@grehasoft.com).');
  else if (!EMAIL_ADDRESS.test(user)) problems.push('EMAIL_HOST_USER must be the full mailbox address.');

  // The password is checked for presence only and never trimmed or echoed
  const passValue = get('EMAIL_HOST_PASSWORD');
  const pass = passValue === undefined || passValue === null ? '' : String(passValue);
  if (!pass) problems.push('EMAIL_HOST_PASSWORD is not set.');

  const from = str('DEFAULT_FROM_EMAIL');
  const fromAddress = from ? senderAddress(from) : undefined;
  if (!from) problems.push('DEFAULT_FROM_EMAIL is not set (e.g. "Grehasoft <admin@grehasoft.com>").');
  else if (!fromAddress) problems.push('DEFAULT_FROM_EMAIL must be "Name <mailbox address>" or a mailbox address.');
  else if (user && EMAIL_ADDRESS.test(user) && fromAddress.toLowerCase() !== user.toLowerCase()) {
    problems.push('The DEFAULT_FROM_EMAIL address must be the same mailbox as EMAIL_HOST_USER (the server rejects or rewrites other senders).');
  }

  if (problems.length) return { problems };
  return { config: { host, port: port as MailerConfig['port'], user, pass, from, fromAddress: fromAddress! }, problems };
}

/** Transport options for the configuration: 465 implicit TLS; 587 STARTTLS with TLS required. Certificates are always verified. */
export function smtpTransportOptions(config: MailerConfig) {
  return {
    host: config.host,
    port: config.port,
    secure: config.port === 465,
    requireTLS: config.port === 587,
    auth: { user: config.user, pass: config.pass },
    ...SMTP_TIMEOUTS,
  };
}

/** "jane.doe@example.com" -> "j***@example.com" (log lines never carry full recipient addresses). */
export function maskEmail(address: string): string {
  const at = String(address).lastIndexOf('@');
  if (at < 1) return '***';
  return `${address[0]}***${address.slice(at)}`;
}

const maskRecipients = (to: string | string[]) => (Array.isArray(to) ? to : String(to).split(',')).map((a) => maskEmail(a.trim())).join(', ');

@Injectable()
export class MailerService {
  private readonly logger = new Logger(MailerService.name);
  private transporter: nodemailer.Transporter | null = null;
  private readonly config?: MailerConfig;
  private readonly problems: string[];

  constructor(private readonly configService: ConfigService) {
    const { config, problems } = resolveMailerConfig((key) => this.configService.get(key));
    this.config = config;
    this.problems = problems;
    if (config) {
      this.transporter = nodemailer.createTransport(smtpTransportOptions(config));
      this.logger.log(`SMTP transport ready: ${config.host}:${config.port} (${config.port === 465 ? 'SSL' : 'STARTTLS'}), sender ${config.fromAddress}`);
    } else {
      this.logger.error(`Email is not configured; every email will fail until this is fixed: ${problems.join(' ')}`);
    }
  }

  /** True when the SMTP configuration is complete and valid. */
  isConfigured(): boolean {
    return this.transporter !== null;
  }

  /** The configured sender ("Name <address>"), or undefined when email is not configured. */
  get sender(): string | undefined {
    return this.config?.from;
  }

  /** The error text with the SMTP username and password removed (nodemailer messages can quote server replies). */
  private redact(text: unknown): string {
    let out = String(text ?? '');
    for (const secret of [this.config?.pass, this.config?.user]) {
      if (secret) out = out.split(secret).join('[redacted]');
    }
    return out.replace(/\s+/g, ' ').trim();
  }

  /**
   * Send an email from the configured sender. Returns true only when the SMTP server accepted it; false when it
   * failed or email is not configured (callers turn false into an error response).
   */
  async sendMail(options: {
    to: string | string[];
    subject: string;
    text?: string;
    html?: string;
    attachments?: Array<{ filename: string; content: Buffer | string }>;
  }): Promise<boolean> {
    if (!this.transporter || !this.config) {
      this.logger.error(`Email to ${maskRecipients(options.to)} not sent: email is not configured. ${this.problems.join(' ')}`);
      return false;
    }
    try {
      const info = await this.transporter.sendMail({
        from: this.config.from,
        to: options.to,
        subject: options.subject,
        text: options.text,
        html: options.html,
        attachments: options.attachments,
      });
      this.logger.log(`[SUCCESS] Email sent: ${info.messageId} to ${maskRecipients(options.to)}`);
      return true;
    } catch (error) {
      const e = error as { code?: unknown; responseCode?: unknown; command?: unknown; message?: unknown };
      const details = [e?.code, e?.responseCode, e?.command].filter((v) => v !== undefined && v !== null && v !== '').map((v) => this.redact(v));
      this.logger.error(`[ERROR] Failed to send email to ${maskRecipients(options.to)}${details.length ? ` (${details.join(' ')})` : ''}: ${this.redact(e?.message ?? error)}`);
      return false;
    }
  }

  /**
   * Send Invoice Email with PDF Attachment
   */
  async sendInvoiceEmail(to: string, invoiceNumber: string, pdfBuffer: Buffer): Promise<boolean> {
    return this.sendMail({
      to,
      subject: `Invoice #${invoiceNumber} from Grehasoft`,
      text: `Dear Client,\n\nPlease find attached your invoice #${invoiceNumber}.\n\nThank you,\nGrehasoft Team`,
      attachments: [
        {
          filename: `Invoice_${invoiceNumber}.pdf`,
          content: pdfBuffer,
        },
      ],
    });
  }

  /**
   * Send Domain Alert Email to Admins
   */
  async sendDomainAlertEmail(adminEmails: string[], domainName: string, alertType: string, expiryDate: string): Promise<boolean> {
    const subject = `Grehasoft PMS - Domain Alert (${alertType})`;
    const message = `Grehasoft PMS Domain Alert\n\nAlert Type: ${alertType}\nDomain Name: ${domainName}\nExpiry Date: ${expiryDate}\n\nPlease login to Grehasoft PMS to renew the domain.`;
    return this.sendMail({
      to: adminEmails,
      subject,
      text: message,
    });
  }
}
