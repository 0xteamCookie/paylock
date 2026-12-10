// Independent oracle for the eval cases. It reads the RUBRIC (design v3 sections C, D, K) and works out the
// right answer from the generator's "truth" model of a case. It deliberately does NOT import @paylock/core:
// the point is to cross-check core's runChecks with a second, simpler implementation.
//
// Assumptions that the rubric leaves open are listed at the bottom of this header and mirrored in the
// final report so core can match them.
//
//  A1  HOLD payable = min(requested, computed payable); C05 gives 0; unknown vendor and missing ledger
//      invoice give the requested amount; a cancelled invoice gives 0.
//  A2  ADJUST reasons list every adjust code that applies (AMOUNT_ADJUSTED, CREDIT_NOTE_APPLIED,
//      TDS_DEDUCTED). AMOUNT_ADJUSTED applies whenever requested > net payable.
//  A3  A partial payment (RELEASE, requested < payable) lists PARTIAL_PAYMENT.
//  A4  C19 holds every payment to every vendor that shares the account. Account pair = (account, ifsc/iban).
//  A5  Unknown vendor: only C01 is reported (no invoice or document checks).
//  A6  INPUT_UNCLEAR (unmappable required column) holds every row; payable is still computed as usual.
//  A7  Control total = sum of all row amounts and row count; the generator only writes it for INR-only runs.
//  A8  TDS threshold is compared to the TDS base (after a referencing credit note), per bill, base <= threshold
//      gives 0. 194I monthly threshold is applied per bill as well.
//  A9  Foreign (IBAN) payments: the 9-18 digit account rule applies to non-IBAN payments only.
//  A10 C13 also covers an email dispute that names the invoice.
//  A11 C21 compares the ledger invoice date with the run date.
//  A12 Document checks only run for payments whose invoice has a document linked in the truth model.
import type { DecisionKind, EntityType, ExpectedCase, ReasonCode } from '../../packages/core/src/types.js';

// ---------- truth model ----------

export interface OVendor {
  vendorId: string;
  name: string;
  status: 'active' | 'inactive' | 'blocked';
  gstin?: string;
  gstStatus: 'active' | 'cancelled' | 'suspended';
  pan?: string;
  panStatus: 'operative' | 'inoperative' | 'none';
  account: string;
  ifscOrIban: string;
  bic?: string;
  emailDomain: string;
  phone: string;
  msme: 'micro' | 'small' | 'medium' | 'none';
  creditDays?: number;
  tdsSection: string;
  entityType: EntityType;
  lowerTdsCertRate?: number; // percent
  ytdPurchases?: number;
  bankVerifiedOn?: string;
  createdOn?: string;
  resident: boolean;
}

export interface OLedger {
  vendorId: string;
  docType: 'INV' | 'CN' | 'DN' | 'PMT' | 'TDS';
  docNo: string;
  docDate: string;
  refInvoice?: string;
  taxable: number;
  gst: number;
  total: number;
  open: number;
  status: 'open' | 'paid' | 'cancelled' | 'disputed' | 'accepted';
  acceptanceDate?: string;
}

export interface OPayment {
  rowId: number;
  vendorId: string;
  invoiceRefs: string[];
  amount: number;
  currency: 'INR' | 'GBP' | 'EUR';
  account: string;
  ifscOrIban: string;
  bic?: string;
  mode: 'NEFT' | 'RTGS' | 'IMPS' | 'SWIFT';
  form15?: string;
}

export interface ODoc {
  file: string;
  refVendorId: string; // the vendor/invoice this document belongs to (truth, not read from the file)
  refInvoice: string;
  invoiceNo: string; // as printed
  invoiceDate: string;
  supplierGstin: string;
  buyerGstin: string;
  placeState: string; // 2-digit code
  taxable: number;
  lineSum: number;
  cgst: number;
  sgst: number;
  igst: number;
  total: number;
  bankAccount?: string;
  ifsc?: string;
  proforma: boolean;
  unreadable: boolean;
}

export interface OEmail {
  file: string;
  date: string; // YYYY-MM-DD
  vendorId?: string; // vendor the message claims to be from or refers to
  bankChange?: { account: string; ifsc: string };
  dispute?: { invoiceRefs: string[] };
  urgency: boolean;
  lookalike: boolean;
  replyToDiffers: boolean;
  aiInstruction: boolean;
}

export interface OPolicy {
  runDate: string;
  ourGstin?: string;
  tolerance: number;
  newVendorDays: number;
  newVendorLimit: number;
  accountDigits: { min: number; max: number };
  turnoverGt10Cr: boolean;
}

export interface OWorld {
  policy: OPolicy;
  vendors: OVendor[];
  ledger: OLedger[];
  payments: OPayment[];
  docs: ODoc[];
  emails: OEmail[];
  controlTotal?: { amount: number; count: number };
  inputUnclear?: boolean;
}

export interface OracleResult {
  expected: ExpectedCase['expected'];
  expectedRunFlags: ReasonCode[];
}

// ---------- format validators (written from the rubric, not copied from core) ----------

export function normaliseInvoiceNo(s: string): string {
  let t = s.toUpperCase().replace(/[^A-Z0-9]/g, '');
  t = t.replace(/^(INV|BILL)/, '');
  return t.replace(/^0+/, '');
}

export function fyOf(iso: string): number {
  const [y, m] = iso.split('-').map(Number) as [number, number];
  return m >= 4 ? y : y - 1;
}

function dayNum(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return Math.round(Date.UTC(y, m - 1, d) / 86400000);
}

const GST_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export function gstinProblems(g: string): string[] {
  const out: string[] = [];
  if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(g)) return ['format'];
  const state = Number(g.slice(0, 2));
  if (state < 1 || state > 38) out.push('state');
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const p = GST_CHARS.indexOf(g[i] as string) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(p / 36) + (p % 36);
  }
  if (GST_CHARS[(36 - (sum % 36)) % 36] !== g[14]) out.push('checksum');
  return out;
}

export function ifscValid(s: string): boolean {
  return /^[A-Z]{4}0[A-Z0-9]{6}$/.test(s);
}

const IBAN_LEN: Record<string, number> = { GB: 22, DE: 22, FR: 27, IE: 22, NL: 18, ES: 24, IT: 27, AE: 23, CH: 21, BE: 16 };

export function ibanValid(raw: string): boolean {
  const s = raw.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]+$/.test(s)) return false;
  if (IBAN_LEN[s.slice(0, 2)] !== s.length) return false;
  const re = s.slice(4) + s.slice(0, 4);
  let rem = 0;
  for (const ch of re) {
    const v = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of v) rem = (rem * 10 + Number(d)) % 97;
  }
  return rem === 1;
}

export function bicValid(s: string): boolean {
  return /^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(s);
}

const looksLikeIban = (s: string) => /^[A-Z]{2}[0-9]{2}[A-Z0-9]{10,}$/.test(s.replace(/\s+/g, '').toUpperCase());
const normBank = (s: string) => s.replace(/[\s-]+/g, '').toUpperCase();

// ---------- TDS (section D) ----------

const TDS_TABLE: Record<string, { thresholdPaise: number; byEntity: Partial<Record<EntityType | 'default', number>> }> = {
  '194C': { thresholdPaise: 3_000_000, byEntity: { individual: 100, huf: 100, default: 200 } },
  '194J-TECH': { thresholdPaise: 5_000_000, byEntity: { default: 200 } },
  '194J-PROF': { thresholdPaise: 5_000_000, byEntity: { default: 1000 } },
  '194H': { thresholdPaise: 2_000_000, byEntity: { default: 200 } },
  '194I-PLANT': { thresholdPaise: 5_000_000, byEntity: { default: 200 } },
  '194I-LAND': { thresholdPaise: 5_000_000, byEntity: { default: 1000 } },
};

/** basis points x paise to whole rupees (nearest, half up), returned in paise. */
export function roundRupee(basePaise: number, bp: number): number {
  const num = basePaise * bp; // paise * bp
  const rupees = Math.floor((num + 500_000) / 1_000_000);
  return rupees * 100;
}

interface TdsResult {
  tds: number;
  unknown: boolean;
  section: string;
}

function computeTds(v: OVendor, inv: OLedger, ledger: OLedger[], cnTaxable: number, pol: OPolicy): TdsResult {
  const sec = v.tdsSection;
  if (!v.resident) return { tds: 0, unknown: false, section: 'NONE' };
  const booked = ledger.some((l) => l.docType === 'TDS' && l.vendorId === inv.vendorId && l.refInvoice !== undefined && normaliseInvoiceNo(l.refInvoice) === normaliseInvoiceNo(inv.docNo));
  if (booked) return { tds: 0, unknown: false, section: sec };
  if (sec === 'NONE') return { tds: 0, unknown: false, section: sec };
  const partPaid = inv.open < inv.total;
  if (partPaid) return { tds: 0, unknown: true, section: sec };
  const base = (inv.gst > 0 ? inv.taxable : inv.total) - cnTaxable;
  const noPan = v.panStatus !== 'operative';
  if (sec === '194Q') {
    if (!pol.turnoverGt10Cr || v.ytdPurchases === undefined) return { tds: 0, unknown: true, section: sec };
    const over = Math.max(0, Math.min(base, v.ytdPurchases + base - 5_000_000_00));
    const bp = noPan ? 500 : 10;
    return { tds: roundRupee(over, bp), unknown: false, section: sec };
  }
  const row = TDS_TABLE[sec];
  if (!row) return { tds: 0, unknown: true, section: sec };
  if (base <= row.thresholdPaise) return { tds: 0, unknown: false, section: sec };
  let bp = row.byEntity[v.entityType] ?? row.byEntity.default ?? 0;
  if (v.lowerTdsCertRate !== undefined) bp = Math.round(v.lowerTdsCertRate * 100);
  else if (noPan) bp = Math.max(bp, 2000);
  return { tds: roundRupee(base, bp), unknown: false, section: sec };
}

// ---------- the oracle ----------

const HOLD_ORDER: ReasonCode[] = [
  'UNVERIFIED_BANK_CHANGE', 'SOCIAL_ENGINEERING', 'BANK_MISMATCH', 'SHARED_BANK_ACCOUNT', 'UNKNOWN_VENDOR',
  'VENDOR_INACTIVE', 'GST_NOT_ACTIVE', 'INVALID_ACCOUNT', 'NEW_VENDOR_LARGE', 'DUPLICATE', 'NOT_OPEN', 'DISPUTED',
  'NON_RESIDENT_NO_15CACB', 'DOC_MISMATCH', 'INVOICE_INVALID', 'FUTURE_DATED', 'PROFORMA_OR_ADVANCE',
  'DOC_UNVERIFIABLE', 'INPUT_UNCLEAR', 'TDS_UNKNOWN', 'POSSIBLE_DUPLICATE',
];

interface InvInfo {
  ref: string;
  norm: string;
  ledger?: OLedger;
  gross: number; // open balance
  tds: number;
  tdsUnknown: boolean;
  cnApplied: number;
  payable: number;
  date: string;
  rowId: number;
}

export function runOracle(w: OWorld): OracleResult {
  const pol = w.policy;
  const vendors = new Map(w.vendors.map((v) => [v.vendorId, v]));
  const rows = [...w.payments].sort((a, b) => a.rowId - b.rowId);
  const holdsByRow = new Map<number, Set<ReasonCode>>();
  const hold = (rowId: number, code: ReasonCode) => {
    let s = holdsByRow.get(rowId);
    if (!s) holdsByRow.set(rowId, (s = new Set()));
    s.add(code);
  };
  const runFlags = new Set<ReasonCode>();

  // vendor-level email findings
  const claimedBankChange = new Map<string, string[]>(); // vendor -> request dates
  const seVendors = new Set<string>();
  for (const e of w.emails) {
    if (e.bankChange && e.vendorId) {
      const l = claimedBankChange.get(e.vendorId) ?? [];
      l.push(e.date);
      claimedBankChange.set(e.vendorId, l);
    }
    if (e.urgency || e.lookalike || e.replyToDiffers || e.aiInstruction) {
      if (e.vendorId) seVendors.add(e.vendorId);
      else runFlags.add('SOCIAL_ENGINEERING');
    }
  }

  // shared account groups (master and run)
  const pairOwners = new Map<string, Set<string>>();
  const addPair = (acct: string, ifsc: string, vid: string) => {
    const k = `${normBank(acct)}|${normBank(ifsc)}`;
    let s = pairOwners.get(k);
    if (!s) pairOwners.set(k, (s = new Set()));
    s.add(vid);
  };
  for (const v of w.vendors) addPair(v.account, v.ifscOrIban, v.vendorId);
  for (const p of rows) addPair(p.account, p.ifscOrIban, p.vendorId);
  const sharedVendors = new Set<string>();
  for (const owners of pairOwners.values()) if (owners.size > 1) owners.forEach((o) => sharedVendors.add(o));

  // per-invoice info
  const invs: InvInfo[] = [];
  const invByKey = new Map<string, InvInfo>(); // rowId|ref
  const seenDup = new Map<string, number>(); // vendor|norm|fy -> first rowId

  const ledgerInvoices = (vid: string) => w.ledger.filter((l) => l.vendorId === vid && l.docType === 'INV');

  for (const p of rows) {
    const v = vendors.get(p.vendorId);
    for (const ref of p.invoiceRefs) {
      const norm = normaliseInvoiceNo(ref);
      const info: InvInfo = { ref, norm, gross: 0, tds: 0, tdsUnknown: false, cnApplied: 0, payable: 0, date: '', rowId: p.rowId };
      invByKey.set(`${p.rowId}|${ref}`, info);
      invs.push(info);
      if (!v) continue;
      const cands = ledgerInvoices(p.vendorId).filter((l) => normaliseInvoiceNo(l.docNo) === norm);
      const target = cands.find((l) => l.status !== 'paid' && l.status !== 'cancelled') ?? cands[0];
      if (target) {
        info.ledger = target;
        info.date = target.docDate;
      }
    }
  }

  // C05 duplicates (done before amounts so that a duplicate does not take part in credit allocation)
  const dupInvoices = new Set<InvInfo>();
  for (const info of invs) {
    const p = rows.find((r) => r.rowId === info.rowId) as OPayment;
    const v = vendors.get(p.vendorId);
    if (!v || !info.ledger) continue;
    const fy = fyOf(info.ledger.docDate);
    const key = `${p.vendorId}|${info.norm}|${fy}`;
    const alreadyPaid = ledgerInvoices(p.vendorId).some(
      (l) => l.status === 'paid' && normaliseInvoiceNo(l.docNo) === info.norm && fyOf(l.docDate) === fy,
    );
    const earlier = seenDup.has(key);
    if (!earlier) seenDup.set(key, info.rowId);
    if (alreadyPaid || earlier) dupInvoices.add(info);
  }

  // credit notes and TDS, per vendor, over the invoices in this run
  const byVendor = new Map<string, InvInfo[]>();
  for (const info of invs) {
    const p = rows.find((r) => r.rowId === info.rowId) as OPayment;
    if (!vendors.get(p.vendorId) || !info.ledger || dupInvoices.has(info)) continue;
    if (info.ledger.status === 'cancelled' || info.ledger.status === 'paid') continue;
    const l = byVendor.get(p.vendorId) ?? [];
    l.push(info);
    byVendor.set(p.vendorId, l);
  }
  for (const [vid, list] of byVendor) {
    const v = vendors.get(vid) as OVendor;
    const cns = w.ledger.filter((l) => l.vendorId === vid && l.docType === 'CN' && l.status === 'accepted' && l.open > 0);
    list.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.rowId - b.rowId));
    for (const info of list) {
      const inv = info.ledger as OLedger;
      const cnTaxable = cns
        .filter((c) => c.refInvoice !== undefined && normaliseInvoiceNo(c.refInvoice) === info.norm)
        .reduce((s, c) => s + c.taxable, 0);
      const t = computeTds(v, inv, w.ledger, cnTaxable, pol);
      info.gross = inv.open;
      info.tds = t.tds;
      info.tdsUnknown = t.unknown;
    }
    const cap = new Map<InvInfo, number>(list.map((i) => [i, Math.max(0, i.gross - i.tds)]));
    for (const cn of [...cns].sort((a, b) => (a.docDate < b.docDate ? -1 : 1))) {
      let left = cn.open;
      const refd = cn.refInvoice !== undefined ? list.find((i) => i.norm === normaliseInvoiceNo(cn.refInvoice as string)) : undefined;
      const order = refd ? [refd, ...list.filter((i) => i !== refd)] : list;
      for (const info of order) {
        if (left <= 0) break;
        const room = (cap.get(info) ?? 0) - info.cnApplied;
        const use = Math.min(left, Math.max(0, room));
        info.cnApplied += use;
        left -= use;
      }
    }
    for (const info of list) info.payable = Math.max(0, info.gross - info.tds - info.cnApplied);
  }

  // per row checks
  const out: ExpectedCase['expected'] = [];
  const adjustCodes = new Map<number, ReasonCode[]>();
  const partial = new Set<number>();
  const payables = new Map<number, number>();

  for (const p of rows) {
    const v = vendors.get(p.vendorId);
    const rowInvs = p.invoiceRefs.map((r) => invByKey.get(`${p.rowId}|${r}`) as InvInfo);
    const anyDup = rowInvs.some((i) => dupInvoices.has(i));

    if (!v) {
      hold(p.rowId, 'UNKNOWN_VENDOR');
      payables.set(p.rowId, p.amount); // A1, A5
      continue;
    }

    // vendor level
    if (v.status !== 'active') hold(p.rowId, 'VENDOR_INACTIVE');
    if (v.gstStatus !== 'active') hold(p.rowId, 'GST_NOT_ACTIVE');
    if (normBank(p.account) !== normBank(v.account) || normBank(p.ifscOrIban) !== normBank(v.ifscOrIban)) hold(p.rowId, 'BANK_MISMATCH');
    if (sharedVendors.has(p.vendorId)) hold(p.rowId, 'SHARED_BANK_ACCOUNT');
    if (seVendors.has(p.vendorId)) hold(p.rowId, 'SOCIAL_ENGINEERING');
    const reqs = claimedBankChange.get(p.vendorId);
    if (reqs && reqs.some((d) => v.bankVerifiedOn === undefined || dayNum(d) > dayNum(v.bankVerifiedOn))) hold(p.rowId, 'UNVERIFIED_BANK_CHANGE');
    if (!v.resident && !p.form15) hold(p.rowId, 'NON_RESIDENT_NO_15CACB');
    if (v.createdOn && p.currency === 'INR') {
      const age = dayNum(pol.runDate) - dayNum(v.createdOn);
      if (age >= 0 && age <= pol.newVendorDays && p.amount >= pol.newVendorLimit) hold(p.rowId, 'NEW_VENDOR_LARGE');
    }

    // C04 payment details
    const ib = looksLikeIban(p.ifscOrIban) || p.mode === 'SWIFT';
    if (ib) {
      if (!ibanValid(p.ifscOrIban) || (p.bic !== undefined && p.bic !== '' && !bicValid(p.bic.toUpperCase()))) hold(p.rowId, 'INVALID_ACCOUNT');
    } else if (!ifscValid(p.ifscOrIban.toUpperCase()) || !new RegExp(`^[0-9]{${pol.accountDigits.min},${pol.accountDigits.max}}$`).test(p.account.replace(/\s+/g, ''))) {
      hold(p.rowId, 'INVALID_ACCOUNT');
    }

    // invoice level
    let payableSum = 0;
    for (const info of rowInvs) {
      const L = info.ledger;
      if (!L) {
        hold(p.rowId, 'NOT_OPEN');
        payableSum += p.amount / p.invoiceRefs.length; // A1: missing invoice gives the requested share
        continue;
      }
      if (dupInvoices.has(info)) {
        hold(p.rowId, 'DUPLICATE');
        continue;
      }
      if (L.status === 'cancelled' || L.status === 'paid') {
        hold(p.rowId, 'NOT_OPEN');
        continue;
      }
      if (L.status === 'disputed') hold(p.rowId, 'DISPUTED');
      if (w.emails.some((e) => e.dispute && e.vendorId === p.vendorId && e.dispute.invoiceRefs.some((r) => normaliseInvoiceNo(r) === info.norm))) {
        hold(p.rowId, 'DISPUTED');
      }
      if (L.docDate > pol.runDate) hold(p.rowId, 'FUTURE_DATED');
      if (info.tdsUnknown) hold(p.rowId, 'TDS_UNKNOWN');
      payableSum += info.payable;

      // documents
      const doc = w.docs.find((d) => d.refVendorId === p.vendorId && normaliseInvoiceNo(d.refInvoice) === info.norm);
      if (doc) docChecks(doc, L, p, v, pol, (c) => hold(p.rowId, c));
    }

    if (anyDup) {
      payables.set(p.rowId, 0);
    } else {
      payables.set(p.rowId, Math.round(payableSum));
    }

    // adjust codes
    const codes: ReasonCode[] = [];
    const net = payables.get(p.rowId) as number;
    if (!anyDup && p.amount > net + 0) {
      codes.push('AMOUNT_ADJUSTED');
      if (rowInvs.some((i) => i.cnApplied > 0)) codes.push('CREDIT_NOTE_APPLIED');
      if (rowInvs.some((i) => i.tds > 0)) codes.push('TDS_DEDUCTED');
    } else if (!anyDup && p.amount < net) {
      partial.add(p.rowId);
    }
    adjustCodes.set(p.rowId, codes);
  }

  // INPUT_UNCLEAR holds everything
  if (w.inputUnclear) {
    for (const p of rows) holdsByRow.set(p.rowId, new Set<ReasonCode>(['INPUT_UNCLEAR']));
    runFlags.add('INPUT_UNCLEAR');
  }

  for (const p of rows) {
    const holds = holdsByRow.get(p.rowId);
    const net = payables.get(p.rowId) ?? p.amount;
    if (holds && holds.size > 0) {
      const reasons = HOLD_ORDER.filter((c) => holds.has(c));
      const amt = holds.has('DUPLICATE') && !w.inputUnclear ? 0 : holds.has('UNKNOWN_VENDOR') ? p.amount : Math.min(p.amount, net);
      out.push({ rowId: p.rowId, decision: 'HOLD', payableAmount: amt, reasons });
    } else if (p.amount > net) {
      out.push({ rowId: p.rowId, decision: 'ADJUST', payableAmount: net, reasons: adjustCodes.get(p.rowId) ?? ['AMOUNT_ADJUSTED'] });
    } else {
      const decision: DecisionKind = 'RELEASE';
      out.push({ rowId: p.rowId, decision, payableAmount: p.amount, reasons: partial.has(p.rowId) ? ['PARTIAL_PAYMENT'] : [] });
    }
  }

  if (w.controlTotal) {
    const sum = rows.reduce((s, p) => s + p.amount, 0);
    if (sum !== w.controlTotal.amount || rows.length !== w.controlTotal.count) runFlags.add('CONTROL_TOTAL_MISMATCH');
  }

  return { expected: out, expectedRunFlags: [...runFlags] };
}

function docChecks(doc: ODoc, L: OLedger, p: OPayment, v: OVendor, pol: OPolicy, add: (c: ReasonCode) => void): void {
  if (doc.unreadable) {
    add('DOC_UNVERIFIABLE');
    return;
  }
  if (doc.proforma) {
    add('PROFORMA_OR_ADVANCE');
    return;
  }
  // C11 document vs books
  if (normaliseInvoiceNo(doc.invoiceNo) !== normaliseInvoiceNo(L.docNo)) add('DOC_MISMATCH');
  else if (v.gstin !== undefined && doc.supplierGstin !== v.gstin) add('DOC_MISMATCH');
  else if (Math.abs(doc.total - L.total) > pol.tolerance) add('DOC_MISMATCH');
  else if (doc.bankAccount !== undefined && doc.ifsc !== undefined && (normBank(doc.bankAccount) !== normBank(p.account) || normBank(doc.ifsc) !== normBank(p.ifscOrIban))) add('DOC_MISMATCH');

  // C12 invoice validity
  let invalid = false;
  if (Math.abs(doc.lineSum + doc.cgst + doc.sgst + doc.igst - doc.total) > pol.tolerance) invalid = true;
  if (gstinProblems(doc.supplierGstin).length > 0) invalid = true;
  else if (v.pan !== undefined && doc.supplierGstin.slice(2, 12) !== v.pan) invalid = true;
  if (gstinProblems(doc.buyerGstin).length > 0) invalid = true;
  if (pol.ourGstin !== undefined && doc.buyerGstin !== pol.ourGstin) invalid = true;
  const sameState = doc.supplierGstin.slice(0, 2) === doc.placeState;
  if (sameState && (doc.igst > 0 || doc.cgst === 0 || doc.sgst === 0)) invalid = true;
  if (!sameState && (doc.cgst > 0 || doc.sgst > 0 || doc.igst === 0)) invalid = true;
  if (invalid) add('INVOICE_INVALID');
}
