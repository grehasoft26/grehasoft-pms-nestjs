import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as nodemailer from 'nodemailer';
import { MailerService, SMTP_TIMEOUTS, maskEmail, resolveMailerConfig, senderAddress, smtpTransportOptions } from './mailer.service';

jest.mock('nodemailer', () => ({ createTransport: jest.fn() }));

/**
 * The shared SMTP transport (Hostinger, admin@grehasoft.com): configuration validation without fallbacks, the
 * transport mode per port, and safe logging. nodemailer is mocked: no connection is ever opened.
 */
const PASSWORD = 'S3cr3t-Mailbox-P@ss';
const HOSTINGER = {
  EMAIL_HOST: 'smtp.mailhost.test',
  EMAIL_PORT: '465',
  EMAIL_HOST_USER: 'admin@grehasoft.com',
  EMAIL_HOST_PASSWORD: PASSWORD,
  DEFAULT_FROM_EMAIL: 'Grehasoft <admin@grehasoft.com>',
};

const configOf = (values: Record<string, unknown>) => ({ get: jest.fn((key: string) => values[key]) }) as unknown as ConfigService;

describe('MailerService', () => {
  let transport: { sendMail: jest.Mock };
  let logs: string[];

  beforeEach(() => {
    jest.clearAllMocks();
    transport = { sendMail: jest.fn() };
    (nodemailer.createTransport as jest.Mock).mockReturnValue(transport);
    logs = [];
    for (const level of ['log', 'error', 'warn', 'debug', 'verbose'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
        logs.push(args.map((a) => (a instanceof Error ? `${a.message} ${a.stack}` : typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
      });
    }
  });
  afterEach(() => jest.restoreAllMocks());

  const make = (values: Record<string, unknown> = HOSTINGER) => new MailerService(configOf(values));
  const allLogs = () => logs.join('\n');

  describe('configuration (no fallbacks)', () => {
    it('a complete Hostinger configuration is accepted', () => {
      const { config, problems } = resolveMailerConfig((k) => (HOSTINGER as any)[k]);
      expect(problems).toEqual([]);
      expect(config).toEqual({
        host: 'smtp.mailhost.test',
        port: 465,
        user: 'admin@grehasoft.com',
        pass: PASSWORD,
        from: 'Grehasoft <admin@grehasoft.com>',
        fromAddress: 'admin@grehasoft.com',
      });
    });

    it.each([
      ['EMAIL_HOST', undefined, 'EMAIL_HOST is not set'],
      ['EMAIL_HOST', '   ', 'EMAIL_HOST is not set'],
      ['EMAIL_HOST', 'smtp://smtp.mailhost.test', 'EMAIL_HOST must be a host name only'],
      ['EMAIL_HOST', 'smtp.mailhost.test:465', 'EMAIL_HOST must be a host name only'],
      ['EMAIL_PORT', undefined, 'EMAIL_PORT is not set'],
      ['EMAIL_PORT', '25', 'EMAIL_PORT must be 465 (SSL) or 587 (STARTTLS)'],
      ['EMAIL_PORT', 'abc', 'EMAIL_PORT must be 465 (SSL) or 587 (STARTTLS)'],
      ['EMAIL_HOST_USER', undefined, 'EMAIL_HOST_USER is not set'],
      ['EMAIL_HOST_USER', 'admin', 'EMAIL_HOST_USER must be the full mailbox address'],
      ['EMAIL_HOST_PASSWORD', undefined, 'EMAIL_HOST_PASSWORD is not set'],
      ['EMAIL_HOST_PASSWORD', '', 'EMAIL_HOST_PASSWORD is not set'],
      ['DEFAULT_FROM_EMAIL', undefined, 'DEFAULT_FROM_EMAIL is not set'],
      ['DEFAULT_FROM_EMAIL', 'Grehasoft', 'DEFAULT_FROM_EMAIL must be "Name <mailbox address>" or a mailbox address'],
      ['DEFAULT_FROM_EMAIL', 'Grehasoft <noreply@grehasoft.com>', 'must be the same mailbox as EMAIL_HOST_USER'],
      ['DEFAULT_FROM_EMAIL', 'Grehasoft <someone@gmail.com>', 'must be the same mailbox as EMAIL_HOST_USER'],
    ])('%s = %j is refused clearly', (key, value, message) => {
      const { config, problems } = resolveMailerConfig((k) => (k === key ? value : (HOSTINGER as any)[k]));
      expect(config).toBeUndefined();
      expect(problems.join(' ')).toContain(message);
      expect(problems.join(' ')).not.toContain(PASSWORD);
    });

    it('the sender may be a bare address or "Name <address>" and matches the login case-insensitively', () => {
      expect(senderAddress('admin@grehasoft.com')).toBe('admin@grehasoft.com');
      expect(senderAddress('Grehasoft <admin@grehasoft.com>')).toBe('admin@grehasoft.com');
      expect(senderAddress('Grehasoft <not an address>')).toBeUndefined();
      expect(resolveMailerConfig((k) => (k === 'DEFAULT_FROM_EMAIL' ? 'Grehasoft <Admin@Grehasoft.com>' : (HOSTINGER as any)[k])).problems).toEqual([]);
    });

    it('with nothing configured: no transport, no Gmail host, no noreply sender; a clear startup error naming every variable', () => {
      const svc = make({});
      expect(nodemailer.createTransport).not.toHaveBeenCalled();
      expect(svc.isConfigured()).toBe(false);
      expect(svc.sender).toBeUndefined();
      const startup = allLogs();
      expect(startup).toContain('Email is not configured; every email will fail until this is fixed');
      for (const key of ['EMAIL_HOST', 'EMAIL_PORT', 'EMAIL_HOST_USER', 'EMAIL_HOST_PASSWORD', 'DEFAULT_FROM_EMAIL']) expect(startup).toContain(key);
      expect(startup).not.toMatch(/gmail|noreply/i);
    });

    it('an unconfigured mailer never sends and reports failure (callers turn it into an error response)', async () => {
      const svc = make({ ...HOSTINGER, EMAIL_HOST: undefined });
      await expect(svc.sendMail({ to: 'client@example.com', subject: 'S', text: 'T' })).resolves.toBe(false);
      expect(transport.sendMail).not.toHaveBeenCalled();
      expect(allLogs()).toContain('c***@example.com not sent: email is not configured');
      expect(allLogs()).not.toContain(PASSWORD);
    });

    it('the source has no Gmail host or noreply sender fallback', () => {
      const source = require('fs').readFileSync(require('path').join(__dirname, 'mailer.service.ts'), 'utf8');
      expect(source).not.toMatch(/smtp\.gmail\.com|noreply@grehasoft\.com/);
    });
  });

  describe('transport', () => {
    it('port 465: implicit TLS (secure), authenticated as the mailbox, with timeouts; certificates verified', () => {
      make();
      expect(nodemailer.createTransport).toHaveBeenCalledTimes(1);
      const options = (nodemailer.createTransport as jest.Mock).mock.calls[0][0];
      expect(options).toEqual({
        host: 'smtp.mailhost.test',
        port: 465,
        secure: true,
        requireTLS: false,
        auth: { user: 'admin@grehasoft.com', pass: PASSWORD },
        ...SMTP_TIMEOUTS,
      });
      expect(options).not.toHaveProperty('tls'); // rejectUnauthorized stays at its secure default
    });

    it('port 587: STARTTLS with TLS required', () => {
      make({ ...HOSTINGER, EMAIL_PORT: 587 });
      expect((nodemailer.createTransport as jest.Mock).mock.calls[0][0]).toMatchObject({ port: 587, secure: false, requireTLS: true });
    });

    it('timeouts keep a failing server well within the 45 s browser limit', () => {
      expect(SMTP_TIMEOUTS.dnsTimeout + SMTP_TIMEOUTS.connectionTimeout + SMTP_TIMEOUTS.greetingTimeout).toBeLessThanOrEqual(30_000);
      expect(SMTP_TIMEOUTS.socketTimeout).toBeLessThan(45_000);
      const options = smtpTransportOptions(resolveMailerConfig((k) => (HOSTINGER as any)[k]).config!);
      expect(options).toMatchObject(SMTP_TIMEOUTS);
    });

    it('the startup log names host, mode and sender, never the password', () => {
      make();
      expect(allLogs()).toContain('SMTP transport ready: smtp.mailhost.test:465 (SSL), sender admin@grehasoft.com');
      expect(allLogs()).not.toContain(PASSWORD);
    });
  });

  describe('sending', () => {
    it('every email is sent from DEFAULT_FROM_EMAIL; success is logged with a masked recipient', async () => {
      const svc = make();
      transport.sendMail.mockResolvedValue({ messageId: 'msg-123' });
      const attachments = [{ filename: 'invoice.pdf', content: Buffer.from('PDF') }];
      await expect(svc.sendMail({ to: 'client@example.com', subject: 'Subject', text: 'Body', attachments })).resolves.toBe(true);
      expect(transport.sendMail).toHaveBeenCalledWith({
        from: 'Grehasoft <admin@grehasoft.com>',
        to: 'client@example.com',
        subject: 'Subject',
        text: 'Body',
        html: undefined,
        attachments,
      });
      expect(svc.sender).toBe('Grehasoft <admin@grehasoft.com>');
      expect(allLogs()).toContain('Email sent: msg-123 to c***@example.com');
      expect(allLogs()).not.toContain('client@example.com');
    });

    it('a failed send returns false; the log has the SMTP code but no password, username or full recipient', async () => {
      const svc = make();
      const err: any = new Error(`Invalid login: 535 5.7.8 Authentication failed for admin@grehasoft.com (${PASSWORD})`);
      err.code = 'EAUTH';
      err.responseCode = 535;
      err.command = 'AUTH PLAIN';
      transport.sendMail.mockRejectedValue(err);
      await expect(svc.sendMail({ to: ['a.person@client.test', 'b@client.test'], subject: 'S', text: 'T' })).resolves.toBe(false);
      const failure = logs.find((l) => l.includes('[ERROR]'))!;
      expect(failure).toContain('Failed to send email to a***@client.test, b***@client.test (EAUTH 535 AUTH PLAIN)');
      expect(failure).toContain('[redacted]');
      expect(allLogs()).not.toContain(PASSWORD);
      expect(failure).not.toContain('admin@grehasoft.com');
      expect(allLogs()).not.toContain('a.person@client.test');
    });

    it('connection timeouts are reported as failures', async () => {
      const svc = make();
      transport.sendMail.mockRejectedValue(Object.assign(new Error('Connection timeout'), { code: 'ETIMEDOUT' }));
      await expect(svc.sendMail({ to: 'x@y.test', subject: 'S' })).resolves.toBe(false);
      expect(allLogs()).toContain('(ETIMEDOUT): Connection timeout');
    });
  });

  it('maskEmail keeps the first character and the domain only', () => {
    expect(maskEmail('jane.doe@example.com')).toBe('j***@example.com');
    expect(maskEmail('not-an-email')).toBe('***');
  });
});
