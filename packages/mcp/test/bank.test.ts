import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { CashfreeBank } from '../src/bank/cashfree.js';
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

describe('cashfree (fake fetch)', () => {
  it('sends the documented headers and creates beneficiary then transfer', async () => {
    const calls: { url: string; headers: Record<string, string>; body: any }[] = [];
    const f = (async (url: string, init: any) => {
      calls.push({ url, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
      return new Response(JSON.stringify(url.includes('transfers') ? { cf_transfer_id: 'cf1', status: 'RECEIVED' } : {}), { status: 200 });
    }) as unknown as typeof fetch;
    const b = new CashfreeBank('id', 'secret', 'https://sandbox.cashfree.com', f);
    const [r] = await b.pay([row(1, '123456789')]);
    expect(r).toMatchObject({ payoutId: 'cf1', status: 'PENDING' });
    expect(calls[0]!.url).toBe('https://sandbox.cashfree.com/payout/beneficiary');
    expect(calls[1]!.url).toBe('https://sandbox.cashfree.com/payout/transfers');
    expect(calls[1]!.headers).toMatchObject({ 'x-client-id': 'id', 'x-client-secret': 'secret', 'x-api-version': '2024-01-01' });
    expect(calls[1]!.body.transfer_amount).toBe(123.45);
  });
});
