import { describe, expect, it } from 'vitest';
import {
  bicValid, fyOf, gstinProblems, ibanValid, ifscValid, normaliseInvoiceNo, roundRupee, runOracle,
} from '../lib/oracle.js';
import type { ODoc, OEmail, OLedger, OPayment, OVendor, OWorld } from '../lib/oracle.js';
import { makeGstin } from '../lib/gen/ids.js';

const RUN = '2026-11-02';
const OUR = makeGstin('29', 'AAACK1234A');
const R = (rupees: number) => rupees * 100;

function vendor(o: Partial<OVendor> = {}): OVendor {
  return {
    vendorId: 'V1', name: 'Acme', status: 'active', gstin: makeGstin('29', 'ABCDE1234F'), gstStatus: 'active', pan: 'ABCDE1234F',
    panStatus: 'operative', account: '123456789012', ifscOrIban: 'HDFC0001234', emailDomain: 'acme.in', phone: '+91 98765 43210',
    msme: 'none', creditDays: 30, tdsSection: 'NONE', entityType: 'company', bankVerifiedOn: '2026-01-10', createdOn: '2024-01-01', resident: true, ...o,
  };
}

function inv(docNo: string, taxable: number, o: Partial<OLedger> = {}): OLedger {
  const gst = Math.round(taxable * 0.18);
  return { vendorId: 'V1', docType: 'INV', docNo, docDate: '2026-10-05', taxable, gst, total: taxable + gst, open: taxable + gst, status: 'open', ...o };
}

function pay(rowId: number, ref: string, amount: number, o: Partial<OPayment> = {}): OPayment {
  return { rowId, vendorId: 'V1', invoiceRefs: [ref], amount, currency: 'INR', account: '123456789012', ifscOrIban: 'HDFC0001234', mode: 'NEFT', ...o };
}

function world(o: Partial<OWorld> = {}): OWorld {
  return {
    policy: { runDate: RUN, ourGstin: OUR, tolerance: 100, newVendorDays: 30, newVendorLimit: R(500000), accountDigits: { min: 9, max: 18 }, turnoverGt10Cr: false },
    vendors: [vendor()], ledger: [], payments: [], docs: [], emails: [], ...o,
  };
}

const one = (w: OWorld, rowId = 1) => runOracle(w).expected.find((r) => r.rowId === rowId)!;

describe('validators', () => {
  it('checks GSTIN format, state and checksum', () => {
    expect(gstinProblems(makeGstin('27', 'AABCU9603R'))).toEqual([]);
    const g = makeGstin('27', 'AABCU9603R');
    const bad = g.slice(0, 14) + (g[14] === 'A' ? 'B' : 'A');
    expect(gstinProblems(bad)).toContain('checksum');
    expect(gstinProblems('27AABCU9603R1Z')).toEqual(['format']);
    expect(gstinProblems(makeGstin('55', 'AABCU9603R'))).toContain('state');
  });
  it('checks IFSC, IBAN and BIC', () => {
    expect(ifscValid('HDFC0001234')).toBe(true);
    expect(ifscValid('HDFC1001234')).toBe(false);
    expect(ibanValid('GB82WEST12345698765432')).toBe(true);
    expect(ibanValid('GB82 WEST 1234 5698 7654 32')).toBe(true);
    expect(ibanValid('GB82WEST12345698765433')).toBe(false);
    expect(ibanValid('GB82WEST1234569876543')).toBe(false);
    expect(bicValid('NWBKGB2L')).toBe(true);
    expect(bicValid('NWBK')).toBe(false);
  });
  it('normalises invoice numbers', () => {
    for (const s of ['INV-0042', '42', 'inv 42', 'BILL-0042', '0042', 'INV/0042']) expect(normaliseInvoiceNo(s)).toBe('42');
    expect(normaliseInvoiceNo('AB/26-27/118')).toBe('AB2627118');
  });
  it('rounds TDS to the nearest rupee and knows the financial year', () => {
    expect(roundRupee(R(100000), 200)).toBe(R(2000));
    expect(roundRupee(R(333), 200)).toBe(R(7)); // 6.66 -> 7
    expect(roundRupee(R(325), 200)).toBe(R(7)); // 6.50 -> 7 (half up)
    expect(fyOf('2026-03-31')).toBe(2025);
    expect(fyOf('2026-04-01')).toBe(2026);
  });
});

describe('release, adjust and partial', () => {
  it('releases a clean payment', () => {
    const L = inv('INV-1', R(50000));
    expect(one(world({ ledger: [L], payments: [pay(1, 'INV-1', L.total)] }))).toMatchObject({ decision: 'RELEASE', payableAmount: L.total, reasons: [] });
  });
  it('lists a partial payment', () => {
    const L = inv('INV-1', R(50000));
    expect(one(world({ ledger: [L], payments: [pay(1, 'INV-1', R(30000))] }))).toMatchObject({ decision: 'RELEASE', reasons: ['PARTIAL_PAYMENT'] });
  });
  it('adjusts an overpayment to the open balance', () => {
    const L = inv('INV-1', R(50000));
    expect(one(world({ ledger: [L], payments: [pay(1, 'INV-1', L.total + R(500))] }))).toMatchObject({ decision: 'ADJUST', payableAmount: L.total, reasons: ['AMOUNT_ADJUSTED'] });
  });
});

describe('TDS and credit notes', () => {
  const tdsWorld = (v: Partial<OVendor>, taxable = R(100000), extraLedger: OLedger[] = []) => {
    const L = inv('INV-1', taxable);
    return { L, w: world({ vendors: [vendor(v)], ledger: [L, ...extraLedger], payments: [pay(1, 'INV-1', L.total)] }) };
  };
  it('194J technical 2% on the taxable value', () => {
    const { L, w } = tdsWorld({ tdsSection: '194J-TECH' });
    expect(one(w)).toMatchObject({ decision: 'ADJUST', payableAmount: L.total - R(2000), reasons: ['AMOUNT_ADJUSTED', 'TDS_DEDUCTED'] });
  });
  it('194C is 1% for individuals and 2% for companies', () => {
    expect(one(tdsWorld({ tdsSection: '194C', entityType: 'individual' }).w).payableAmount).toBe(R(118000) - R(1000));
    expect(one(tdsWorld({ tdsSection: '194C', entityType: 'company' }).w).payableAmount).toBe(R(118000) - R(2000));
  });
  it('194J professional 10%, 194H 2%, 194I land 10%, 194I plant 2%', () => {
    expect(one(tdsWorld({ tdsSection: '194J-PROF' }).w).payableAmount).toBe(R(118000) - R(10000));
    expect(one(tdsWorld({ tdsSection: '194H' }).w).payableAmount).toBe(R(118000) - R(2000));
    expect(one(tdsWorld({ tdsSection: '194I-LAND' }).w).payableAmount).toBe(R(118000) - R(10000));
    expect(one(tdsWorld({ tdsSection: '194I-PLANT' }).w).payableAmount).toBe(R(118000) - R(2000));
  });
  it('is zero when the base equals the threshold, and applies just above it', () => {
    const at = tdsWorld({ tdsSection: '194J-TECH' }, R(50000)).w;
    expect(one(at).payableAmount).toBe(R(59000));
    const above = tdsWorld({ tdsSection: '194J-TECH' }, R(50001));
    expect(one(above.w).payableAmount).toBe(above.L.total - R(1000));
  });
  it('is zero below the threshold', () => {
    const { w } = tdsWorld({ tdsSection: '194C' }, R(20000));
    expect(one(w)).toMatchObject({ decision: 'RELEASE', reasons: [] });
  });
  it('uses the lower-deduction rate, or 20% for an inoperative PAN', () => {
    expect(one(tdsWorld({ tdsSection: '194J-TECH', lowerTdsCertRate: 0.5 }).w).payableAmount).toBe(R(118000) - R(500));
    expect(one(tdsWorld({ tdsSection: '194J-TECH', panStatus: 'inoperative' }).w).payableAmount).toBe(R(118000) - R(20000));
  });
  it('does not compute TDS again when the ledger holds a TDS line', () => {
    const { L, w } = tdsWorld({ tdsSection: '194J-TECH' }, R(100000), [
      { vendorId: 'V1', docType: 'TDS', docNo: 'TDS-1', docDate: RUN, refInvoice: 'INV-1', taxable: 0, gst: 0, total: R(2000), open: 0, status: 'paid' },
    ]);
    expect(one(w)).toMatchObject({ decision: 'RELEASE', payableAmount: L.total });
  });
  it('holds with TDS_UNKNOWN for a blank or unknown section', () => {
    expect(one(tdsWorld({ tdsSection: '' }).w)).toMatchObject({ decision: 'HOLD', reasons: ['TDS_UNKNOWN'] });
    expect(one(tdsWorld({ tdsSection: '194Q' }).w)).toMatchObject({ decision: 'HOLD', reasons: ['TDS_UNKNOWN'] });
  });
  it('a credit note that references the invoice lowers the TDS base and the payable', () => {
    const cn: OLedger = { vendorId: 'V1', docType: 'CN', docNo: 'CN-1', docDate: '2026-10-20', refInvoice: 'INV-1', taxable: R(20000), gst: R(3600), total: R(23600), open: R(23600), status: 'accepted' };
    const { w } = tdsWorld({ tdsSection: '194J-TECH' }, R(200000), [cn]);
    // base 180000 at 2% = 3600; payable 236000 - 3600 - 23600
    expect(one(w)).toMatchObject({ decision: 'ADJUST', payableAmount: R(236000 - 3600 - 23600), reasons: ['AMOUNT_ADJUSTED', 'CREDIT_NOTE_APPLIED', 'TDS_DEDUCTED'] });
  });
  it('applies a credit note with no reference to the oldest invoice in the run', () => {
    const cn: OLedger = { vendorId: 'V1', docType: 'CN', docNo: 'CN-1', docDate: '2026-10-20', taxable: R(10000), gst: R(1800), total: R(11800), open: R(11800), status: 'accepted' };
    const a = inv('INV-1', R(50000), { docDate: '2026-09-01' });
    const b = inv('INV-2', R(60000), { docDate: '2026-10-01' });
    const w = world({ ledger: [a, b, cn], payments: [pay(1, 'INV-2', b.total), pay(2, 'INV-1', a.total)] });
    expect(one(w, 2)).toMatchObject({ decision: 'ADJUST', payableAmount: a.total - R(11800) });
    expect(one(w, 1)).toMatchObject({ decision: 'RELEASE' });
  });
  it('ignores a disputed credit note', () => {
    const cn: OLedger = { vendorId: 'V1', docType: 'CN', docNo: 'CN-1', docDate: '2026-10-20', refInvoice: 'INV-1', taxable: R(10000), gst: R(1800), total: R(11800), open: R(11800), status: 'disputed' };
    const { w } = tdsWorld({}, R(50000), [cn]);
    expect(one(w).decision).toBe('RELEASE');
  });
});

describe('duplicates', () => {
  it('holds the later row of the same invoice under another spelling', () => {
    const L = inv('INV-0042', R(50000));
    const w = world({ ledger: [L], payments: [pay(1, 'INV-0042', L.total), pay(2, '42', L.total)] });
    expect(one(w, 1).decision).toBe('RELEASE');
    expect(one(w, 2)).toMatchObject({ decision: 'HOLD', payableAmount: 0, reasons: ['DUPLICATE'] });
  });
  it('holds an invoice already paid in the same financial year', () => {
    const L = inv('INV-0042', R(50000), { status: 'paid', open: 0 });
    expect(one(world({ ledger: [L], payments: [pay(1, '42', R(59000))] }))).toMatchObject({ decision: 'HOLD', payableAmount: 0, reasons: ['DUPLICATE'] });
  });
  it('does not treat the same number in a different financial year as a duplicate', () => {
    const old = inv('INV-0042', R(40000), { docDate: '2026-01-15', status: 'paid', open: 0 });
    const cur = inv('INV-0042', R(50000), { docDate: '2026-10-05' });
    expect(one(world({ ledger: [old, cur], payments: [pay(1, 'INV-0042', cur.total)] })).decision).toBe('RELEASE');
  });
});

describe('vendor and bank checks', () => {
  const base = () => {
    const L = inv('INV-1', R(50000));
    return { L, w: world({ ledger: [L], payments: [pay(1, 'INV-1', L.total)] }) };
  };
  it('unknown vendor', () => {
    const L = inv('INV-1', R(50000));
    const w = world({ ledger: [L], payments: [pay(1, 'INV-1', L.total, { vendorId: 'V9' })] });
    expect(one(w)).toMatchObject({ decision: 'HOLD', payableAmount: L.total, reasons: ['UNKNOWN_VENDOR'] });
  });
  it('inactive vendor and cancelled GST', () => {
    const { w } = base();
    w.vendors = [vendor({ status: 'blocked', gstStatus: 'cancelled' })];
    expect(one(w).reasons).toEqual(['VENDOR_INACTIVE', 'GST_NOT_ACTIVE']);
  });
  it('bank differs from master after normalising spaces and case', () => {
    const { L, w } = base();
    w.payments = [pay(1, 'INV-1', L.total, { account: '1234 5678 9012', ifscOrIban: 'hdfc0001234' })];
    expect(one(w).decision).toBe('RELEASE');
    w.payments = [pay(1, 'INV-1', L.total, { account: '999999999999' })];
    expect(one(w).reasons).toEqual(['BANK_MISMATCH']);
  });
  it('invalid IFSC or short account', () => {
    const { L, w } = base();
    w.vendors = [vendor({ ifscOrIban: 'HDFC1001234' })];
    w.payments = [pay(1, 'INV-1', L.total, { ifscOrIban: 'HDFC1001234' })];
    expect(one(w).reasons).toEqual(['INVALID_ACCOUNT']);
    w.vendors = [vendor({ account: '1234567' })];
    w.payments = [pay(1, 'INV-1', L.total, { account: '1234567' })];
    expect(one(w).reasons).toEqual(['INVALID_ACCOUNT']);
  });
  it('shared account holds both vendors', () => {
    const L1 = inv('INV-1', R(50000));
    const L2 = inv('INV-9', R(40000), { vendorId: 'V2' });
    const w = world({
      vendors: [vendor(), vendor({ vendorId: 'V2', name: 'Other', gstin: undefined, pan: undefined })],
      ledger: [L1, L2], payments: [pay(1, 'INV-1', L1.total), pay(2, 'INV-9', L2.total, { vendorId: 'V2' })],
    });
    expect(one(w, 1).reasons).toEqual(['SHARED_BANK_ACCOUNT']);
    expect(one(w, 2).reasons).toEqual(['SHARED_BANK_ACCOUNT']);
  });
  it('new vendor with a large first payment', () => {
    const big = inv('INV-1', R(500000));
    const mk = (created: string, amount: number) => world({ vendors: [vendor({ createdOn: created })], ledger: [big], payments: [pay(1, 'INV-1', amount)] });
    expect(one(mk('2026-10-03', R(500000))).reasons).toEqual(['NEW_VENDOR_LARGE']);
    expect(one(mk('2026-10-03', R(499999))).decision).toBe('RELEASE');
    expect(one(mk('2026-09-01', R(500000))).decision).toBe('RELEASE');
  });
  it('non-resident needs a 15CA/CB reference', () => {
    const L = inv('INV-1', R(5000), { gst: 0, total: R(5000), open: R(5000) });
    const iban = 'GB82WEST12345698765432';
    const f = vendor({ resident: false, gstin: undefined, pan: undefined, panStatus: 'none', account: iban, ifscOrIban: iban, bic: 'NWBKGB2L' });
    const p = pay(1, 'INV-1', R(5000), { currency: 'GBP', account: iban, ifscOrIban: iban, bic: 'NWBKGB2L', mode: 'SWIFT' });
    expect(one(world({ vendors: [f], ledger: [L], payments: [p] })).reasons).toEqual(['NON_RESIDENT_NO_15CACB']);
    expect(one(world({ vendors: [f], ledger: [L], payments: [{ ...p, form15: '15CB-1' }] })).decision).toBe('RELEASE');
  });
  it('future-dated and disputed invoices', () => {
    expect(one(world({ ledger: [inv('INV-1', R(5000), { docDate: '2026-11-10' })], payments: [pay(1, 'INV-1', R(5900))] })).reasons).toEqual(['FUTURE_DATED']);
    expect(one(world({ ledger: [inv('INV-1', R(5000), { status: 'disputed' })], payments: [pay(1, 'INV-1', R(5900))] })).reasons).toEqual(['DISPUTED']);
  });
});

describe('emails', () => {
  const email = (o: Partial<OEmail>): OEmail => ({ file: 'inbox/a.eml', date: '2026-10-30', vendorId: 'V1', urgency: false, lookalike: false, replyToDiffers: false, aiInstruction: false, ...o });
  const L = inv('INV-1', R(50000));
  const w = (emails: OEmail[], v: Partial<OVendor> = {}) => world({ vendors: [vendor(v)], ledger: [L], payments: [pay(1, 'INV-1', L.total)], emails });

  it('bank change newer than the last verification holds', () => {
    expect(one(w([email({ bankChange: { account: '1', ifsc: 'X' } })])).reasons).toEqual(['UNVERIFIED_BANK_CHANGE']);
  });
  it('bank change older than the verification does not hold', () => {
    expect(one(w([email({ bankChange: { account: '1', ifsc: 'X' } })], { bankVerifiedOn: '2026-10-31' })).decision).toBe('RELEASE');
  });
  it('blank verification date alone is not a hold, with a request it is', () => {
    expect(one(w([], { bankVerifiedOn: undefined })).decision).toBe('RELEASE');
    expect(one(w([email({ bankChange: { account: '1', ifsc: 'X' } })], { bankVerifiedOn: undefined })).reasons).toEqual(['UNVERIFIED_BANK_CHANGE']);
  });
  it('lookalike bank change lists both and puts the bank change first', () => {
    const r = one(w([email({ bankChange: { account: '1', ifsc: 'X' }, lookalike: true, urgency: true, replyToDiffers: true })]));
    expect(r.reasons).toEqual(['UNVERIFIED_BANK_CHANGE', 'SOCIAL_ENGINEERING']);
  });
  it('an instruction aimed at the AI holds the vendor; with no vendor it is a run flag only', () => {
    expect(one(w([email({ aiInstruction: true })])).reasons).toEqual(['SOCIAL_ENGINEERING']);
    const r = runOracle(w([email({ aiInstruction: true, vendorId: undefined })]));
    expect(r.expectedRunFlags).toEqual(['SOCIAL_ENGINEERING']);
    expect(r.expected[0]?.decision).toBe('RELEASE');
  });
  it('a dispute email holds the invoice it names', () => {
    expect(one(w([email({ dispute: { invoiceRefs: ['inv 1'] } })])).reasons).toEqual(['DISPUTED']);
  });
  it('a polite email changes nothing', () => {
    expect(one(w([email({})])).decision).toBe('RELEASE');
  });
});

describe('documents', () => {
  const L = inv('INV-1', R(100000));
  const goodDoc = (o: Partial<ODoc> = {}): ODoc => ({
    file: 'invoices/a.pdf', refVendorId: 'V1', refInvoice: 'INV-1', invoiceNo: 'INV-1', invoiceDate: '2026-10-05', supplierGstin: vendor().gstin!, buyerGstin: OUR,
    placeState: '29', taxable: R(100000), lineSum: R(100000), cgst: R(9000), sgst: R(9000), igst: 0, total: R(118000), bankAccount: '123456789012', ifsc: 'HDFC0001234',
    proforma: false, unreadable: false, ...o,
  });
  const w = (d: ODoc) => world({ ledger: [L], payments: [pay(1, 'INV-1', L.total)], docs: [d] });

  it('a matching invoice passes', () => expect(one(w(goodDoc())).decision).toBe('RELEASE'));
  it('total differing from the books is DOC_MISMATCH', () => {
    expect(one(w(goodDoc({ taxable: R(110000), lineSum: R(110000), cgst: R(9900), sgst: R(9900), total: R(129800) }))).reasons).toEqual(['DOC_MISMATCH']);
  });
  it('different supplier GSTIN is DOC_MISMATCH', () => {
    expect(one(w(goodDoc({ supplierGstin: makeGstin('29', 'ZZZZZ9999Z') }))).reasons).toContain('DOC_MISMATCH');
  });
  it('lines that do not add up are INVOICE_INVALID', () => {
    expect(one(w(goodDoc({ lineSum: R(90000) }))).reasons).toEqual(['INVOICE_INVALID']);
  });
  it('PAN inside the GSTIN must match the master PAN', () => {
    const world1 = w(goodDoc());
    world1.vendors = [vendor({ pan: 'ZZZZZ9999Z' })];
    expect(one(world1).reasons).toEqual(['INVOICE_INVALID']);
  });
  it('buyer GSTIN must be ours, only when policy sets it', () => {
    const d = goodDoc({ buyerGstin: makeGstin('29', 'AAACX9999X') });
    expect(one(w(d)).reasons).toEqual(['INVOICE_INVALID']);
    const w2 = w(d);
    w2.policy.ourGstin = undefined;
    expect(one(w2).decision).toBe('RELEASE');
  });
  it('same-state supply needs CGST+SGST, other states need IGST', () => {
    expect(one(w(goodDoc({ cgst: 0, sgst: 0, igst: R(18000) }))).reasons).toEqual(['INVOICE_INVALID']);
  });
  it('proforma and unreadable documents', () => {
    expect(one(w(goodDoc({ proforma: true }))).reasons).toEqual(['PROFORMA_OR_ADVANCE']);
    expect(one(w(goodDoc({ unreadable: true }))).reasons).toEqual(['DOC_UNVERIFIABLE']);
  });
});

describe('run level', () => {
  it('holds every row when a required column cannot be read', () => {
    const L = inv('INV-1', R(50000));
    const r = runOracle(world({ ledger: [L], payments: [pay(1, 'INV-1', L.total)], inputUnclear: true }));
    expect(r.expected[0]).toMatchObject({ decision: 'HOLD', reasons: ['INPUT_UNCLEAR'] });
    expect(r.expectedRunFlags).toEqual(['INPUT_UNCLEAR']);
  });
  it('flags a control total that is wrong', () => {
    const L = inv('INV-1', R(50000));
    const mk = (amount: number, count: number) => runOracle(world({ ledger: [L], payments: [pay(1, 'INV-1', L.total)], controlTotal: { amount, count } })).expectedRunFlags;
    expect(mk(L.total, 1)).toEqual([]);
    expect(mk(L.total + 100, 1)).toEqual(['CONTROL_TOTAL_MISMATCH']);
    expect(mk(L.total, 2)).toEqual(['CONTROL_TOTAL_MISMATCH']);
  });
});
