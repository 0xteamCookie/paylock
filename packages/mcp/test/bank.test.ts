import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { bankFor } from '../src/bank/index.js';
import { CashfreeBank, transferIdFor } from '../src/bank/cashfree.js';
import { mapWiseStatus, WiseBank } from '../src/bank/wise.js';
import { MockBank } from '../src/bank/mock.js';
import type { BankPayRow } from '../src/bank/types.js';

const row = (rowId: number, account: string): BankPayRow => ({
  rowId, vendorId: 'V1', beneficiaryName: 'Acme', account, ifscOrIban: 'HDFC0001234', mode: 'NEFT', currency: 'INR', amount: 12345, reference: `run-${rowId}`,
});

describe('mock bank', () => {
  const bank = () => new MockBank(new DatabaseSync(':memory:'));
  it('succeeds for an ordinary account', async () => {
    const b = bank();
    expect((await b.verifyAccount('026291800001191', 'HDFC0001234', 'x')).ok).toBe(true);
    expect((await b.pay([row(1, '026291800001191')]))[0]!.status).toBe('SUCCESS');
  });
  it('fails INVALID_ACCOUNT for an account ending 1190', async () => {
    const b = bank();
    expect(await b.verifyAccount('0262918000011190', 'HDFC0001234', 'x')).toMatchObject({ ok: false, reason: 'INVALID_ACCOUNT' });
    expect((await b.pay([row(2, '0262918000011190')]))[0]).toMatchObject({ status: 'FAILED', reason: 'INVALID_ACCOUNT' });
  });
  it('is pending, then failed, for 7766666351000', async () => {
    const b = bank();
    const [p] = await b.pay([row(3, '7766666351000')]);
    expect(p!.status).toBe('PENDING');
    expect((await b.status(p!.payoutId)).status).toBe('FAILED');
  });
  it('gives the same payout for the same reference', async () => {
    const b = bank();
    const a = await b.pay([row(4, '123456789')]);
    const c = await b.pay([row(4, '123456789')]);
    expect(c[0]!.payoutId).toBe(a[0]!.payoutId);
  });
});

const fx = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/sandbox.json'), 'utf8'));

type Route = (url: string, init: any) => { status: number; body: unknown } | undefined;
function fakeFetch(routes: Route[]) {
  const calls: { method: string; url: string; headers: Record<string, string>; body: any }[] = [];
  const f = (async (url: string, init: any) => {
    const call = { method: init.method, url, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined };
    calls.push(call);
    for (const r of routes) {
      const hit = r(url, init);
      if (hit) return new Response(JSON.stringify(hit.body), { status: hit.status });
    }
    return new Response('{}', { status: 404 });
  }) as unknown as typeof fetch;
  return { f, calls };
}
const on = (method: string, frag: string, status: number, body: unknown): Route => (url, init) => (init.method === method && url.includes(frag) ? { status, body } : undefined);

describe('cashfree (fixtures, no network)', () => {
  const mk = (routes: Route[]) => { const t = fakeFetch(routes); return { ...t, bank: new CashfreeBank('id', 'secret', 'https://sandbox.cashfree.com', t.f) }; };

  it('creates a beneficiary when none exists, then a transfer, with the documented headers', async () => {
    const { bank, calls } = mk([
      on('GET', '/payout/beneficiary?', 404, fx.cashfree.beneficiaryNotFound),
      on('POST', '/payout/beneficiary', 201, fx.cashfree.beneficiaryCreated),
      on('POST', '/payout/transfers', 200, fx.cashfree.transferReceived),
    ]);
    const [r] = await bank.pay([row(1, '026291800001191')]);
    expect(r).toMatchObject({ payoutId: '668080150', status: 'PENDING', provider: 'cashfree' });
    const tr = calls.find((c) => c.url.endsWith('/payout/transfers'))!;
    expect(tr.headers).toMatchObject({ 'x-client-id': 'id', 'x-client-secret': 'secret', 'x-api-version': '2024-01-01' });
    expect(tr.body).toMatchObject({ transfer_amount: 123.45, transfer_mode: 'neft', transfer_id: 'run_1' });
  });
  it('reuses an existing beneficiary and survives a 409 conflict', async () => {
    const a = mk([on('GET', '/payout/beneficiary?', 200, fx.cashfree.beneficiaryFound), on('POST', '/payout/transfers', 200, fx.cashfree.transferReceived)]);
    await a.bank.pay([row(1, '123456789')]);
    expect(a.calls.some((c) => c.method === 'POST' && c.url.endsWith('/payout/beneficiary'))).toBe(false);
    expect(a.calls.find((c) => c.url.endsWith('/payout/transfers'))!.body.beneficiary_details.beneficiary_id).toBe('existing_ben_1');
    let n = 0;
    const b = mk([
      (url, init) => (init.method === 'GET' && url.includes('/payout/beneficiary?') ? (n++ === 0 ? { status: 404, body: fx.cashfree.beneficiaryNotFound } : { status: 200, body: fx.cashfree.beneficiaryFound }) : undefined),
      on('POST', '/payout/beneficiary', 409, fx.cashfree.beneficiaryConflict),
      on('POST', '/payout/transfers', 200, fx.cashfree.transferReceived),
    ]);
    expect((await b.bank.pay([row(1, '123456789')]))[0]!.status).toBe('PENDING');
  });
  it('turns a rejected transfer into a typed FAILED result and never throws', async () => {
    const { bank } = mk([on('GET', '/payout/beneficiary?', 200, fx.cashfree.beneficiaryFound), on('POST', '/payout/transfers', 200, fx.cashfree.transferRejected)]);
    expect((await bank.pay([row(1, '123456789')]))[0]).toMatchObject({ status: 'FAILED', reason: expect.stringContaining('ERROR_SELECTING_FUND_SOURCE') });
    const down = new CashfreeBank('id', 'secret', 'https://x', (async () => { throw new Error('network down'); }) as unknown as typeof fetch);
    expect((await down.pay([row(1, '123456789')]))[0]).toMatchObject({ status: 'FAILED', reason: 'network down' });
  });
  it('does not resend after a 5xx: PENDING with the transfer id', async () => {
    const { bank, calls } = mk([on('GET', '/payout/beneficiary?', 200, fx.cashfree.beneficiaryFound), on('POST', '/payout/transfers', 502, {})]);
    const [r] = await bank.pay([row(1, '123456789')]);
    expect(r).toMatchObject({ status: 'PENDING', payoutId: 'run_1' });
    expect(calls.filter((c) => c.url.endsWith('/payout/transfers'))).toHaveLength(1);
  });
  it('reads status by cf_transfer_id or transfer_id', async () => {
    const { bank, calls } = mk([on('GET', '/payout/transfers?', 200, fx.cashfree.transferSuccess)]);
    expect((await bank.status('668080150')).status).toBe('SUCCESS');
    await bank.status('run_1');
    expect(calls[0]!.url).toContain('cf_transfer_id=668080150');
    expect(calls[1]!.url).toContain('transfer_id=run_1');
  });
  it('verifies with a name match, and does not send x-api-version', async () => {
    const { bank, calls } = mk([on('POST', '/verification/bank-account/sync', 200, fx.cashfree.bavValid)]);
    expect(await bank.verifyAccount('026291800001191', 'YESB0000262', 'John Doe')).toMatchObject({ ok: true, nameMatchScore: 90, nameAtBank: 'JOHN DOE', nameMatchResult: 'GOOD_PARTIAL_MATCH' });
    expect(calls[0]!.headers['x-api-version']).toBeUndefined();
  });
  it('flags an invalid account and reports a disabled product as not available', async () => {
    const bad = mk([on('POST', '/verification/bank-account/sync', 200, fx.cashfree.bavInvalid)]);
    expect(await bad.bank.verifyAccount('1', 'YESB0000262', 'x')).toMatchObject({ ok: false, reason: 'INVALID_ACCOUNT_FAIL' });
    const off = mk([on('POST', '/verification/bank-account/sync', 400, fx.cashfree.bavNotEnabled)]);
    expect(await off.bank.verifyAccount('1', 'YESB0000262', 'x')).toMatchObject({ ok: true, notAvailable: true, reason: 'VERIFICATION_NOT_AVAILABLE:SERVICE_NOT_ENABLED' });
  });
  it('shortens long transfer ids to 40 letters, digits and underscores', () => {
    const id = transferIdFor('run-20261214-abcdef0123456789abcdef-12');
    expect(id).toMatch(/^[A-Za-z0-9_]{1,40}$/);
    expect(transferIdFor('run-20261214-abcdef0123456789abcdef-13')).not.toBe(id);
  });
});

describe('wise (fixtures, no network)', () => {
  const gbp = (rowId: number): BankPayRow => ({ ...row(rowId, '28821822'), ifscOrIban: '23-14-70', currency: 'GBP', mode: 'FPS' as never, amount: 1050 });
  const flow = (fund: Route): Route[] => [
    on('GET', '/v2/profiles', 200, fx.wise.profiles),
    on('POST', '/quotes', 200, fx.wise.quote),
    on('POST', '/v1/accounts', 200, fx.wise.recipient),
    on('POST', '/v1/transfers', 200, fx.wise.transferWaiting),
    fund,
    on('GET', '/simulation/transfers/2150214441/processing', 200, fx.wise.sim.processing),
    on('GET', '/simulation/transfers/2150214441/funds_converted', 200, fx.wise.sim.funds_converted),
    on('GET', '/simulation/transfers/2150214441/outgoing_payment_sent', 200, fx.wise.sim.outgoing_payment_sent),
  ];
  const mk = (routes: Route[], base = 'https://api.wise-sandbox.com', profile?: string) => {
    const t = fakeFetch(routes);
    return { ...t, bank: new WiseBank(new MockBank(new DatabaseSync(':memory:')), 'tok', base, profile, t.f) };
  };

  it('uses the BUSINESS profile, sends a sort-code recipient and walks a refused funding step through the simulation', async () => {
    const { bank, calls } = mk(flow(on('POST', '/payments', 403, fx.wise.fundForbidden)));
    const [r] = await bank.pay([gbp(1)]);
    expect(r).toMatchObject({ payoutId: '2150214441', status: 'SUCCESS', provider: 'wise' });
    expect(calls.find((c) => c.url.endsWith('/quotes'))!.url).toContain('/v3/profiles/222/');
    expect(calls.find((c) => c.url.endsWith('/v1/accounts'))!.body).toMatchObject({ type: 'sort_code', currency: 'GBP', details: { sortCode: '231470', accountNumber: '28821822' } });
    expect(calls.find((c) => c.url.endsWith('/quotes'))!.body.targetAmount).toBe(10.5);
  });
  it('honours WISE_PROFILE_ID and sends a stable customerTransactionId', async () => {
    const a = mk(flow(on('POST', '/payments', 403, {})), undefined, '111');
    await a.bank.pay([gbp(1)]);
    expect(a.calls.some((c) => c.url.includes('/v2/profiles'))).toBe(false);
    expect(a.calls.find((c) => c.url.endsWith('/quotes'))!.url).toContain('/v3/profiles/111/');
    const b = mk(flow(on('POST', '/payments', 403, {})));
    await b.bank.pay([gbp(1)]);
    const key = (t: typeof a) => t.calls.find((c) => c.url.endsWith('/v1/transfers'))!.body.customerTransactionId;
    expect(key(b)).toBe(key(a));
  });
  it('sends an IBAN recipient when the row carries an IBAN', async () => {
    const { bank, calls } = mk(flow(on('POST', '/payments', 403, {})));
    await bank.pay([{ ...gbp(1), account: 'GB08BARC15259007186640', ifscOrIban: 'GB08BARC15259007186640' }]);
    expect(calls.find((c) => c.url.endsWith('/v1/accounts'))!.body).toMatchObject({ type: 'iban', details: { IBAN: 'GB08BARC15259007186640' } });
  });
  it('reports a refused funding step as FAILED on a live host (no simulation)', async () => {
    const { bank, calls } = mk(flow(on('POST', '/payments', 403, fx.wise.fundForbidden)), 'https://api.wise.example');
    const [r] = await bank.pay([gbp(1)]);
    expect(r).toMatchObject({ status: 'FAILED', payoutId: '2150214441', reason: expect.stringContaining('FUNDING_REFUSED') });
    expect(calls.some((c) => c.url.includes('/simulation/'))).toBe(false);
  });
  it('returns a typed failure, never throws, and never prints the token', async () => {
    const { bank } = mk([on('GET', '/v2/profiles', 401, { error: 'unauthorized' })]);
    const [r] = await bank.pay([gbp(1)]);
    expect(r).toMatchObject({ status: 'FAILED', reason: 'PROFILES: AUTH_FAILED' });
    expect(JSON.stringify(r)).not.toContain('tok');
  });
  it('maps Wise states to payout states', () => {
    expect(['incoming_payment_waiting', 'processing', 'funds_converted', 'weird'].map(mapWiseStatus)).toEqual(['PENDING', 'PENDING', 'PENDING', 'PENDING']);
    expect(mapWiseStatus('outgoing_payment_sent')).toBe('SUCCESS');
    expect(mapWiseStatus('cancelled')).toBe('FAILED');
    expect(['funds_refunded', 'bounced_back', 'charged_back'].map(mapWiseStatus)).toEqual(['REVERSED', 'REVERSED', 'REVERSED']);
  });
  it('falls back to the mock when no token is set', async () => {
    const w = new WiseBank(new MockBank(new DatabaseSync(':memory:')), undefined, 'https://api.wise-sandbox.com', undefined, (async () => { throw new Error('no network in tests'); }) as unknown as typeof fetch);
    expect((await w.pay([gbp(1)]))[0]).toMatchObject({ status: 'SUCCESS', provider: 'wise(mock)' });
  });
});

describe('bank selection', () => {
  const db = () => new DatabaseSync(':memory:');
  it('defaults everything to mock', () => {
    for (const c of ['INR', 'GBP', 'EUR'] as const) expect(bankFor(c, db(), 'mock', 'mock').name).toBe('mock');
  });
  it('routes INR to cashfree and GBP to wise only when asked', () => {
    expect(bankFor('INR', db(), 'cashfree', 'mock').name).toBe('cashfree');
    expect(bankFor('GBP', db(), 'mock', 'wise').name).toBe('wise');
    expect(bankFor('GBP', db(), 'cashfree', 'mock').name).toBe('mock');
    expect(bankFor('EUR', db(), 'mock', 'wise').name).toBe('mock');
  });
});
