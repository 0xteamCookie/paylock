import { describe, expect, it } from 'vitest';
import { sendMail, RESEND_URL } from '../src/transport.js';
import { sendSupplierMail } from '../src/mail.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const calls: { url: string; init: RequestInit }[] = [];
const fakeFetch = (status = 200, body: unknown = { id: 're_1' }): typeof fetch =>
  (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init! });
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;

describe('transport', () => {
  it('posts to Resend with the from address and custom headers', async () => {
    calls.length = 0;
    const r = await sendMail(
      { to: ['a@x.example'], subject: 'Hi', text: 'Body', headers: { 'X-Paylock-Vendor': 'V-1' } },
      { env: { RESEND_API_KEY: 'key_test', PAYLOCK_MAIL_FROM: 'Paylock <ap@mail.test>' }, fetch: fakeFetch() },
    );
    expect(r).toEqual({ provider: 'resend', messageId: 're_1' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(RESEND_URL);
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer key_test');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ from: 'Paylock <ap@mail.test>', to: ['a@x.example'], subject: 'Hi', text: 'Body', headers: { 'X-Paylock-Vendor': 'V-1' } });
  });

  it('throws on a Resend error without leaking the key', async () => {
    const err = await sendMail({ to: 'a@x.example', subject: 's', text: 't' }, { env: { RESEND_API_KEY: 'key_secret' }, fetch: fakeFetch(422, { message: 'domain not verified' }) }).catch((e: Error) => e);
    expect((err as Error).message).toMatch(/Resend answered 422/);
    expect((err as Error).message).not.toContain('key_secret');
  });

  it('falls back to SMTP and fails when nothing listens', async () => {
    const f = fakeFetch();
    calls.length = 0;
    await expect(sendMail({ to: 'a@x.test', subject: 's', text: 't' }, { env: {}, fetch: f, port: 1 })).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });

  it('supplier mail goes through Resend and keeps X-Paylock-Vendor', async () => {
    calls.length = 0;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-'));
    const r = await sendSupplierMail(dir, { emailDomain: 'vendor.example', subject: 'Q', body: 'B', vendorId: 'V-9' }, { env: { RESEND_API_KEY: 'k' }, fetch: fakeFetch() });
    expect(r).toMatchObject({ delivery: 'resend', to: 'accounts@vendor.example', messageId: 're_1' });
    expect(JSON.parse(String(calls[0]!.init.body)).headers).toEqual({ 'X-Paylock-Vendor': 'V-9' });
    expect(fs.existsSync(path.join(dir, 'outbox'))).toBe(false);
  });

  it('supplier mail lands in the outbox when Resend fails', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-'));
    const r = await sendSupplierMail(dir, { emailDomain: 'vendor.example', subject: 'Q', body: 'B', vendorId: 'V-9' }, { env: { RESEND_API_KEY: 'k' }, fetch: fakeFetch(500, {}) });
    expect(r.delivery).toBe('outbox');
  });
});

describe('production guard', () => {
  it('refuses SMTP and fails startup without a Resend key', async () => {
    const { assertMailConfigured } = await import('../src/transport.js');
    expect(() => assertMailConfigured({ NODE_ENV: 'production' })).toThrow(/RESEND_API_KEY/);
    expect(() => assertMailConfigured({ PAYLOCK_ENV: 'production', RESEND_API_KEY: 'k' })).not.toThrow();
    expect(() => assertMailConfigured({})).not.toThrow();
    await expect(sendMail({ to: 'a@x.test', subject: 's', text: 't' }, { env: { PAYLOCK_ENV: 'production' } })).rejects.toThrow(/RESEND_API_KEY/);
  });
});

import { guardRecipients, mailAllowed } from '../src/transport.js';
describe('recipient guard', () => {
  it('allows example and own domains by default, blocks others', () => {
    expect(mailAllowed('a@harlowfinch.example', {})).toBe(true);
    expect(mailAllowed('Paylock <notify@paylock.ml.run>', {})).toBe(true);
    expect(mailAllowed('accounts@joshiagents.in', {})).toBe(false);
  });
  it('redirects blocked recipients when a redirect is set', () => {
    const g = guardRecipients(['accounts@joshiagents.in'], 'Confirm bank', { PAYLOCK_MAIL_REDIRECT_TO: 'ops@paylock.ml.run' });
    expect(g.to).toEqual(['ops@paylock.ml.run']);
    expect(g.subject).toBe('[for accounts@joshiagents.in] Confirm bank');
  });
  it('drops blocked recipients without a redirect', () => {
    expect(guardRecipients(['x@real.com'], 's', {}).to).toEqual([]);
  });
});
