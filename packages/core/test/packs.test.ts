import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  defaultPolicy, limitFor, loadCase, packOn, runChecks, validateAbaRouting, validateUkSortCode,
} from '../src/index';
import type { CaseInput, LedgerEntry, PaymentRow, Vendor } from '../src/index';

const R = (n: number) => Math.round(n * 100);
const RUN = '2026-12-14';

const usdVendor = (o: Partial<Vendor> = {}): Vendor => ({
  vendorId: 'V1', name: 'Lakeshore Inc', status: 'active', panStatus: 'none', account: '483920174455', ifscOrIban: '021000021',
  msmeCategory: 'none', resident: true, bankVerifiedOn: '2026-01-01', createdOn: '2020-01-01', source: { file: 'vendors.csv', row: 1 }, ...o,
});
const inv = (docNo: string, total: number): LedgerEntry => ({
  vendorId: 'V1', docType: 'INV', docNo, docDate: '2026-12-01', taxableValue: R(total), gst: 0, total: R(total), openBalance: R(total),
  status: 'open', source: { file: 'ledger.csv', row: 1 },
});
const usdPay = (amount: number, o: Partial<PaymentRow> = {}): PaymentRow => ({
  rowId: 1, vendorId: 'V1', invoiceRefs: ['INV-1'], amount: R(amount), currency: 'USD', account: '483920174455', ifscOrIban: '021000021',
  mode: 'ACH', source: { file: 'payment_run.csv', row: 1 }, ...o,
});
function mk(o: Partial<CaseInput> & { packs?: string[] } = {}): CaseInput {
  const policy = defaultPolicy(RUN);
  policy.countryPacks = o.packs ?? [];
  const { packs: _p, ...rest } = o;
  return { caseDir: 'x', payments: [usdPay(1000)], vendors: [usdVendor()], ledger: [inv('INV-1', 1000)], inbox: [], documents: [], policy, mappingNotes: [], inputProblems: [], ...rest };
}
const codes = (c: CaseInput) => runChecks(c, { findings: [], extractions: [] }).decisions.map((d) => d.hits.map((h) => h.code));

describe('ABA routing numbers', () => {
  it('accepts valid checksums and rejects the rest', () => {
    for (const ok of ['021000021', '121000248', '026009593', '101050001']) expect(validateAbaRouting(ok)).toBe(true);
    for (const bad of ['021000022', '12345678', '0210000210', 'abcdefghi', '000000000', '']) expect(validateAbaRouting(bad)).toBe(false);
  });
  it('validates UK sort codes', () => {
    expect(validateUkSortCode('23-14-70')).toBe(true);
    expect(validateUkSortCode('231470')).toBe(true);
    expect(validateUkSortCode('2314')).toBe(false);
  });
  it('releases a clean USD ACH row', () => {
    const [d] = runChecks(mk(), { findings: [], extractions: [] }).decisions;
    expect(d!.decision).toBe('RELEASE');
  });
  it('holds a USD row whose routing number fails the checksum', () => {
    const c = mk({ payments: [usdPay(1000, { ifscOrIban: '021000022' })], vendors: [usdVendor({ ifscOrIban: '021000022' })] });
    const [d] = runChecks(c, { findings: [], extractions: [] }).decisions;
    expect(d!.decision).toBe('HOLD');
    expect(d!.primaryReason).toBe('INVALID_ACCOUNT');
  });
  it('holds a USD row whose routing or account number differs from the master', () => {
    expect(codes(mk({ payments: [usdPay(1000, { ifscOrIban: '026009593' })] }))[0]).toContain('BANK_MISMATCH');
    expect(codes(mk({ payments: [usdPay(1000, { account: '483920174456' })] }))[0]).toContain('BANK_MISMATCH');
  });
  it('rejects a USD account number that is too short', () => {
    expect(codes(mk({ payments: [usdPay(1000, { account: '123' })], vendors: [usdVendor({ account: '123' })] }))[0]).toContain('INVALID_ACCOUNT');
  });
  it('checks a GBP sort code and account, and an IBAN with mod-97', () => {
    const gbp = (o: Partial<PaymentRow>) => usdPay(1000, { currency: 'GBP', mode: 'SWIFT', account: '28821822', ifscOrIban: '23-14-70', ...o });
    const v = usdVendor({ account: '28821822', ifscOrIban: '23-14-70' });
    expect(codes(mk({ payments: [gbp({})], vendors: [v] }))[0]).not.toContain('INVALID_ACCOUNT');
    expect(codes(mk({ payments: [gbp({ account: '2882' })], vendors: [usdVendor({ account: '2882', ifscOrIban: '23-14-70' })] }))[0]).toContain('INVALID_ACCOUNT');
    const iban = 'GB29NWBK60161331926819';
    const ibanRow = gbp({ account: iban, ifscOrIban: iban });
    expect(codes(mk({ payments: [ibanRow], vendors: [usdVendor({ account: iban, ifscOrIban: iban })] }))[0]).not.toContain('INVALID_ACCOUNT');
    const bad = 'GB29NWBK60161331926818';
    expect(codes(mk({ payments: [gbp({ account: bad, ifscOrIban: bad })], vendors: [usdVendor({ account: bad, ifscOrIban: bad })] }))[0]).toContain('INVALID_ACCOUNT');
  });
});

describe('country packs', () => {
  it('defaults to the India pack', () => {
    expect(defaultPolicy(RUN).countryPacks).toEqual(['IN']);
    expect(packOn(defaultPolicy(RUN), 'in')).toBe(true);
  });
  const inr = (o: Partial<PaymentRow> = {}) => usdPay(1000, { currency: 'INR', mode: 'NEFT', account: '50100234567819', ifscOrIban: 'HDFC0001234', ...o });
  const inVendor = (o: Partial<Vendor> = {}) => usdVendor({ account: '50100234567819', ifscOrIban: 'HDFC0001234', ...o });

  it('runs the India checks when the IN pack is on', () => {
    const c = mk({ packs: ['IN'], payments: [inr({ ifscOrIban: 'BAD' })], vendors: [inVendor({ ifscOrIban: 'BAD', gstStatus: 'cancelled', resident: false })] });
    const got = codes(c)[0]!;
    expect(got).toEqual(expect.arrayContaining(['INVALID_ACCOUNT', 'GST_NOT_ACTIVE', 'NON_RESIDENT_NO_15CACB']));
  });
  it('skips the India checks when the IN pack is off but keeps the universal ones', () => {
    const c = mk({
      packs: [], payments: [inr({ ifscOrIban: 'BAD' })],
      vendors: [inVendor({ ifscOrIban: 'BAD', gstStatus: 'cancelled', resident: false, tdsSection: '', msmeCategory: 'micro' })],
    });
    const got = codes(c)[0]!;
    expect(got).not.toContain('INVALID_ACCOUNT');
    expect(got).not.toContain('GST_NOT_ACTIVE');
    expect(got).not.toContain('NON_RESIDENT_NO_15CACB');
    expect(got).not.toContain('TDS_UNKNOWN');
    expect(got).not.toContain('MSME_DUE');
    const mismatch = mk({ packs: [], payments: [inr({ account: '50100234567810' })], vendors: [inVendor()] });
    expect(codes(mismatch)[0]).toContain('BANK_MISMATCH');
  });
  it('deducts TDS only with the IN pack', () => {
    const base = { payments: [inr({ amount: R(100000) })], vendors: [inVendor({ tdsSection: '194C', entityType: 'company' })], ledger: [inv('INV-1', 100000)] };
    const [off] = runChecks(mk({ packs: [], ...base }), { findings: [], extractions: [] }).decisions;
    expect(off!.tds).toBeUndefined();
    expect(off!.payableAmount).toBe(R(100000));
    const [on] = runChecks(mk({ packs: ['IN'], ...base }), { findings: [], extractions: [] }).decisions;
    expect(on!.tds?.section).toBe('194C');
    expect(on!.payableAmount).toBeLessThan(R(100000));
  });
});

describe('per-currency limits', () => {
  const young = { createdOn: '2026-12-01' };
  it('uses the entry for the row currency', () => {
    const c = mk({ vendors: [usdVendor(young)], payments: [usdPay(11_000)], ledger: [inv('INV-1', 11_000)] });
    c.policy.currencyLimits = { newVendorLimit: { USD: 12_000 * 100 } };
    expect(codes(c)[0]).not.toContain('NEW_VENDOR_LARGE');
    c.policy.currencyLimits = { newVendorLimit: { USD: 10_000 * 100 } };
    expect(codes(c)[0]).toContain('NEW_VENDOR_LARGE');
  });
  it('falls back to the scalar for INR and to nothing for dual approval in other currencies', () => {
    const p = defaultPolicy(RUN);
    expect(limitFor(p, 'newVendorLimit', 'INR')).toBe(p.newVendorLimit);
    expect(limitFor(p, 'dualApprovalLimit', 'USD')).toBeUndefined();
    p.currencyLimits.dualApprovalLimit = { USD: R(5000) };
    expect(limitFor(p, 'dualApprovalLimit', 'USD')).toBe(R(5000));
  });
  it('flags dual approval per currency', () => {
    const c = mk({ payments: [usdPay(6000)], ledger: [inv('INV-1', 6000)] });
    c.policy.currencyLimits = { dualApprovalLimit: { USD: R(5000) } };
    const [d] = runChecks(c, { findings: [], extractions: [] }).decisions;
    expect(d!.needsDualApproval).toBe(true);
  });
  it('keeps the old scalar form and reads the map form from policy.yaml', async () => {
    const dir = (yaml: string): string => {
      const d = mkdtempSync(path.join(tmpdir(), 'pack-'));
      writeFileSync(path.join(d, 'payment_run.csv'), 'row_id,vendor_id,invoice_refs,amount,currency,account,ifsc_or_iban,mode\n1,V1,INV-1,100,USD,483920174455,021000021,ACH\n');
      writeFileSync(path.join(d, 'vendors.csv'), 'vendor_id,name,status,account,ifsc_or_iban\nV1,Lakeshore,active,483920174455,021000021\n');
      writeFileSync(path.join(d, 'ledger.csv'), 'vendor_id,doc_type,doc_no,doc_date,total,open_balance,status\nV1,INV,INV-1,01-12-2026,100,100,open\n');
      writeFileSync(path.join(d, 'policy.yaml'), yaml);
      return d;
    };
    const old = await loadCase(dir('new_vendor_limit: 700000\ndual_approval_limit: 2000000\n'));
    expect(old.policy.newVendorLimit).toBe(R(700000));
    expect(old.policy.dualApprovalLimit).toBe(R(2000000));
    expect(old.policy.countryPacks).toEqual(['IN']);
    expect(old.payments[0]!.mode).toBe('ACH');
    const map = await loadCase(dir('home_country: US\nnew_vendor_limit:\n  INR: 600000\n  USD: 8000\n'));
    expect(map.policy.countryPacks).toEqual([]);
    expect(map.policy.newVendorLimit).toBe(R(600000));
    expect(limitFor(map.policy, 'newVendorLimit', 'USD')).toBe(R(8000));
    const scalarUs = await loadCase(dir('home_country: US\nnew_vendor_limit: 9000\n'));
    expect(limitFor(scalarUs.policy, 'newVendorLimit', 'USD')).toBe(R(9000));
    const packs = await loadCase(dir('home_country: GB\ncountry_packs: [GB, IN]\n'));
    expect(packs.policy.countryPacks).toEqual(['GB', 'IN']);
  });
});
