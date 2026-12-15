// One outgoing mail path. RESEND_API_KEY set: Resend's HTTP API, sent from PAYLOCK_MAIL_FROM. Otherwise SMTP
// (Mailpit in dev, PAYLOCK_SMTP_HOST/PORT). Callers add their own X-Paylock-* headers; they are passed through.
import nodemailer from 'nodemailer';

export interface OutMail {
  to: string | string[];
  subject: string;
  text: string;
  /** Optional HTML alternative; text is always sent as the fallback part. */
  html?: string;
  /** Used when PAYLOCK_MAIL_FROM is not set. */
  from?: string;
  headers?: Record<string, string>;
  /** Where replies go, e.g. the workspace's forwarding inbox. */
  replyTo?: string;
  /** Skips PAYLOCK_MAIL_ALLOW_DOMAINS. Only for mail to the person who asked for it, such as a sign-in code. */
  bypassGuard?: boolean;
}

export interface TransportOptions {
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  host?: string;
  port?: number;
}

export interface Sent {
  provider: 'resend' | 'smtp';
  messageId?: string;
}

export const RESEND_URL = 'https://api.resend.com/emails';
const DEFAULT_FROM = 'Paylock <ap@paylock.local>';

export const resendEnabled = (env: NodeJS.ProcessEnv = process.env): boolean => !!env.RESEND_API_KEY?.trim();

export const isProduction = (env: NodeJS.ProcessEnv = process.env): boolean => env.NODE_ENV === 'production' || env.PAYLOCK_ENV === 'production';

/** Production never sends over SMTP (outbound SMTP is blocked there): call at startup to fail loudly when Resend is not set. */
export function assertMailConfigured(env: NodeJS.ProcessEnv = process.env): void {
  if (isProduction(env) && !resendEnabled(env)) {
    throw new Error('RESEND_API_KEY is not set. In production (NODE_ENV or PAYLOCK_ENV = production) mail goes out through Resend only.');
  }
}

const DEFAULT_ALLOW = 'example,example.com,example.org,example.net,paylock.ml.run';

/** True when real mail may go to this address: its domain is, or ends in, an entry of PAYLOCK_MAIL_ALLOW_DOMAINS. */
export function mailAllowed(addr: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const domain = addr.replace(/^.*<|>.*$/g, '').split('@')[1]?.trim().toLowerCase() ?? '';
  if (!domain) return false;
  const allow = (env.PAYLOCK_MAIL_ALLOW_DOMAINS ?? DEFAULT_ALLOW).split(',').map((d) => d.trim().toLowerCase()).filter(Boolean);
  return allow.some((d) => d === '*' || domain === d || domain.endsWith(`.${d}`));
}

/**
 * Real mail never reaches a domain outside the allow list. Those recipients go to PAYLOCK_MAIL_REDIRECT_TO instead,
 * with the intended address in the subject, or are dropped when no redirect is set.
 */
export function guardRecipients(to: string[], subject: string, env: NodeJS.ProcessEnv = process.env): { to: string[]; subject: string } {
  const ok = to.filter((a) => mailAllowed(a, env));
  const blocked = to.filter((a) => !mailAllowed(a, env));
  if (!blocked.length) return { to, subject };
  const redirect = env.PAYLOCK_MAIL_REDIRECT_TO?.trim();
  return {
    to: redirect ? [...new Set([...ok, redirect])] : ok,
    subject: redirect ? `[for ${blocked.join(', ')}] ${subject}` : subject,
  };
}

export async function sendMail(m: OutMail, opts: TransportOptions = {}): Promise<Sent> {
  const env = opts.env ?? process.env;
  const key = env.RESEND_API_KEY?.trim();
  const guarded = key && !m.bypassGuard ? guardRecipients(Array.isArray(m.to) ? m.to : [m.to], m.subject, env) : { to: Array.isArray(m.to) ? m.to : [m.to], subject: m.subject };
  const to = guarded.to;
  const subject = guarded.subject.slice(0, 200);
  if (key && !to.length) return { provider: 'resend' };

  if (key) {
    const from = env.PAYLOCK_MAIL_FROM?.trim() || m.from || DEFAULT_FROM;
    const r = await (opts.fetch ?? globalThis.fetch)(RESEND_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from, to, subject, text: m.text, ...(m.html ? { html: m.html } : {}), ...(m.replyTo ? { reply_to: m.replyTo } : {}), ...(m.headers ? { headers: m.headers } : {}) }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) {
      const detail = await r.text().catch(() => '');
      throw new Error(`Resend answered ${r.status}${detail ? `: ${detail.slice(0, 200)}` : ''}`);
    }
    const body = (await r.json().catch(() => ({}))) as { id?: string };
    return { provider: 'resend', ...(body.id ? { messageId: body.id } : {}) };
  }

  if (isProduction(env)) assertMailConfigured(env);
  const t = nodemailer.createTransport({
    host: opts.host ?? env.PAYLOCK_SMTP_HOST ?? '127.0.0.1',
    port: opts.port ?? Number(env.PAYLOCK_SMTP_PORT ?? 1025),
    secure: false,
    ignoreTLS: true,
    connectionTimeout: 1500,
    greetingTimeout: 1500,
    socketTimeout: 4000,
  });
  const info = await t.sendMail({ from: m.from ?? DEFAULT_FROM, to: to.join(', '), subject, text: m.text, ...(m.html ? { html: m.html } : {}), ...(m.replyTo ? { replyTo: m.replyTo } : {}), ...(m.headers ? { headers: m.headers } : {}) });
  return { provider: 'smtp', messageId: info.messageId };
}
