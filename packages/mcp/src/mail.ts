// Supplier queries go to accounts@<the vendor master's emailDomain>, never to an address a model chose. Delivery is
// Resend when RESEND_API_KEY is set, else local Mailpit (SMTP 1025); if that fails the mail is written to
// .runs/<runId>/outbox/*.eml.
import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { sendMail, type TransportOptions } from './transport.js';
import { ToolFail } from './util.js';

export interface SentMail {
  delivery: 'resend' | 'mailpit' | 'outbox';
  to: string;
  file?: string;
  messageId?: string;
}

export interface MailOptions extends TransportOptions {
  /** Skip every network attempt (tests). */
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
      const sent = await sendMail({ to, subject: message.subject, text: m.body, from: message.from, headers: message.headers }, opts);
      return { delivery: sent.provider === 'resend' ? 'resend' : 'mailpit', to, ...(sent.messageId ? { messageId: sent.messageId } : {}) };
    } catch {
      // The mail service is down: fall through to the outbox.
    }
  }
  const raw = await nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' }).sendMail(message);
  const dir = path.join(runDir, 'outbox');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${Date.now()}-${m.vendorId.replace(/[^A-Za-z0-9_-]/g, '')}.eml`);
  fs.writeFileSync(file, raw.message as Buffer);
  return { delivery: 'outbox', to, file, messageId: raw.messageId };
}

/** A plain-text notice to the workspace's own approvers, through the same transport; throws if it cannot be sent. */
export async function sendNoticeMail(m: { to: string[]; subject: string; text: string }, opts: MailOptions = {}): Promise<void> {
  await sendMail({ from: 'Paylock <ap@paylock.local>', to: m.to, subject: m.subject, text: m.text, headers: { 'X-Paylock-Notice': '1' } }, opts);
}
