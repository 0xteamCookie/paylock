// Supplier queries never go to a real address. The recipient domain is forced to the vendor's
// emailDomain from the vendor master, and mail is delivered only to local Mailpit (SMTP 1025)
// or, when Mailpit is not reachable, written to .runs/<runId>/outbox/*.eml.
import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { ToolFail } from './util.js';

export interface SentMail {
  delivery: 'mailpit' | 'outbox';
  to: string;
  file?: string;
  messageId?: string;
}

export interface MailOptions {
  host?: string;
  port?: number;
  /** Skip the SMTP attempt (tests). */
  outboxOnly?: boolean;
}

export async function sendSupplierMail(
  runDir: string,
  m: { emailDomain?: string; subject: string; body: string; vendorId: string },
  opts: MailOptions = {},
): Promise<SentMail> {
  if (!m.emailDomain || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(m.emailDomain)) {
    throw new ToolFail(
      `Vendor ${m.vendorId} has no usable email domain in the vendor master.`,
      'Nothing was sent. Hold the payment and ask a person to contact the vendor using details already on file.',
    );
  }
  const to = `accounts@${m.emailDomain.toLowerCase()}`;
  const message = {
    from: 'Paylock AP <ap@paylock.local>',
    to,
    subject: m.subject.slice(0, 200),
    text: m.body,
    headers: { 'X-Paylock-Vendor': m.vendorId },
  };

  if (!opts.outboxOnly) {
    try {
      const t = nodemailer.createTransport({
        host: opts.host ?? process.env.PAYLOCK_SMTP_HOST ?? '127.0.0.1',
        port: opts.port ?? Number(process.env.PAYLOCK_SMTP_PORT ?? 1025),
        secure: false,
        ignoreTLS: true,
        connectionTimeout: 1500,
        greetingTimeout: 1500,
        socketTimeout: 4000,
      });
      const info = await t.sendMail(message);
      return { delivery: 'mailpit', to, messageId: info.messageId };
    } catch {
      // Mailpit not running: fall through to the outbox.
    }
  }
  const raw = await nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' }).sendMail(message);
  const dir = path.join(runDir, 'outbox');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${Date.now()}-${m.vendorId.replace(/[^A-Za-z0-9_-]/g, '')}.eml`);
  fs.writeFileSync(file, raw.message as Buffer);
  return { delivery: 'outbox', to, file, messageId: raw.messageId };
}

/** A plain-text notice to the workspace's own approvers. Delivered through the same local SMTP as supplier mail; throws if it cannot be sent. */
export async function sendNoticeMail(m: { to: string[]; subject: string; text: string }, opts: MailOptions = {}): Promise<void> {
  const t = nodemailer.createTransport({
    host: opts.host ?? process.env.PAYLOCK_SMTP_HOST ?? '127.0.0.1',
    port: opts.port ?? Number(process.env.PAYLOCK_SMTP_PORT ?? 1025),
    secure: false,
    ignoreTLS: true,
    connectionTimeout: 1500,
    greetingTimeout: 1500,
    socketTimeout: 4000,
  });
  await t.sendMail({ from: 'Paylock <ap@paylock.local>', to: m.to.join(', '), subject: m.subject.slice(0, 200), text: m.text });
}
