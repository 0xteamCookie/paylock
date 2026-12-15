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

describe('html part', () => {
  it('sends html next to text through Resend', async () => {
    calls.length = 0;
    await sendMail({ to: ['a@x.example'], subject: 'Hi', text: 'Body', html: '<p>Body</p>' }, { env: { RESEND_API_KEY: 'k' }, fetch: fakeFetch() });
    expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({ text: 'Body', html: '<p>Body</p>' });
  });

  it('omits html when none is given and keeps the recipient guard', async () => {
    calls.length = 0;
    await sendMail({ to: ['a@elsewhere.io'], subject: 'Hi', text: 'Body', html: '<p>x</p>' }, { env: { RESEND_API_KEY: 'k', PAYLOCK_MAIL_REDIRECT_TO: 'me@example.com' }, fetch: fakeFetch() });
    const sent = JSON.parse(String(calls[0]!.init.body));
    expect(sent.to).toEqual(['me@example.com']);
    expect(sent.subject).toContain('[for a@elsewhere.io]');
  });
});

describe('email layout', () => {
  it('escapes interpolated text and renders the code, button and footer', async () => {
    const { renderEmail, renderPage } = await import('../src/emailLayout.js');
    const h = renderEmail({ label: 'Test', heading: '<b>Hi</b>', paragraphs: ['a & "b"'], code: '123456', button: { label: 'Go', url: 'https://paylock.ml.run/app?a=1&b=2' }, why: 'Because.' });
    expect(h).not.toContain('<b>Hi</b>');
    expect(h).toContain('&#60;b&#62;Hi');
    expect(h).toContain('a &#38; &#34;b&#34;');
    expect(h).toContain('123456');
    expect(h).toContain('a=1&#38;b=2');
    expect(h).toContain('paylock.ml.run');
    expect(renderPage({ title: '<x>', text: 't' })).toContain('href="/app"');
  });

  it('builds a supplier mail whose plain text is the whole body', async () => {
    const { supplierHtml } = await import('../src/mail.js');
    expect(supplierHtml('Bank details', 'First para.\n\nSecond <para>.')).toContain('Second &#60;para&#62;.');
  });
});

describe('supplier reply-to', () => {
  it('points replies at the workspace inbox when one is set', async () => {
    const { inboxAddress } = await import('../src/mail.js');
    expect(inboxAddress({ PAYLOCK_INBOUND_DOMAIN: 'in.x.example' })).toBe('ap-main@in.x.example');
    expect(inboxAddress({ PAYLOCK_INBOUND_DOMAIN: 'In.X.example', PAYLOCK_INBOUND_PREFIX: '', PAYLOCK_INBOUND_WORKSPACES: 'acme,b' })).toBe('acme@in.x.example');
    expect(inboxAddress({})).toBeUndefined();
  });
  it('sends reply_to to Resend', async () => {
    let body: Record<string, unknown> = {};
    const f = (async (_u: string, init: { body: string }) => { body = JSON.parse(init.body); return new Response(JSON.stringify({ id: 'x' }), { status: 200 }); }) as unknown as typeof fetch;
    await sendMail({ to: 'a@x.example', subject: 's', text: 't', replyTo: 'ap-main@in.x.example' }, { env: { RESEND_API_KEY: 'k', PAYLOCK_MAIL_ALLOW_DOMAINS: 'x.example' }, fetch: f });
    expect(body.reply_to).toBe('ap-main@in.x.example');
  });
});
