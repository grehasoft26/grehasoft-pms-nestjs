# Email configuration (Hostinger SMTP)

Every email the PMS sends goes through one SMTP transport (`src/core/mailer.service.ts`), authenticated as the
Hostinger mailbox **admin@grehasoft.com** and sent from **Grehasoft &lt;admin@grehasoft.com&gt;**. This one
configuration covers invoices, payment receipts, proposals, HR offer letters and any other email sent through
`MailerService`. Changing it changes all of them. The website contact form is a separate system and is not affected.

## Environment variables (backend server only)

| Variable | Value |
|---|---|
| `EMAIL_HOST` | The outgoing (SMTP) server shown in hPanel |
| `EMAIL_PORT` | `465` (SSL) or `587` (STARTTLS), as shown in hPanel |
| `EMAIL_HOST_USER` | `admin@grehasoft.com` |
| `EMAIL_HOST_PASSWORD` | The mailbox password (never commit it; set it only in the server environment) |
| `DEFAULT_FROM_EMAIL` | `Grehasoft <admin@grehasoft.com>` |

Where to find the host and port: **Hostinger hPanel → Emails → admin@grehasoft.com → Connect apps & devices**
(outgoing / SMTP server). Copy the host name and port exactly as shown there; do not guess them.

## Port 465 or 587

- **465**: implicit TLS (SSL) from the first byte (`secure: true`).
- **587**: plain connection upgraded with STARTTLS; TLS is required (`requireTLS: true`), so the email is never sent
  unencrypted.

Server certificates are always verified. Timeouts: DNS 10 s, connect 10 s, server greeting 10 s, socket inactivity 25 s.
These keep a failing server well within the browser's 45 s limit for an email request.

## Sender must match the mailbox

The address in `DEFAULT_FROM_EMAIL` must be the mailbox in `EMAIL_HOST_USER`. Hostinger rejects or rewrites other
senders, and the PMS refuses that configuration.

## When the configuration is missing or wrong

There is no fallback provider or sender. At startup the backend logs one error that names the missing or invalid
variables (never their values), for example `Email is not configured; every email will fail until this is fixed:
EMAIL_HOST is not set …`. The rest of the PMS keeps running. Every email action then fails with
"… Please check server email configuration." Nothing is marked as sent.

On success, the log shows `SMTP transport ready: <host>:<port> (SSL|STARTTLS), sender admin@grehasoft.com`.
Recipient addresses in the logs are masked (`j***@example.com`); the username and password are never logged.

## Deliverability: SPF, DKIM, DMARC for grehasoft.com

In hPanel (Emails → the domain → DNS / email authentication), check that grehasoft.com has:

- an **SPF** record that includes Hostinger's mail servers,
- **DKIM** enabled for the domain,
- a **DMARC** record (for example `p=none` while monitoring, tightened later).

Without them, emails from admin@grehasoft.com may land in spam or be rejected.

## After changing the configuration

1. Restart the backend and check the `SMTP transport ready` log line.
2. Send one invoice email to an internal test client whose email is a mailbox you control. Check that the sender
   shows "Grehasoft &lt;admin@grehasoft.com&gt;", the PDF opens, and the message is not in spam.
3. Check that the email appears in the mailbox's Sent folder if Hostinger keeps SMTP-sent copies. Not all servers do.
