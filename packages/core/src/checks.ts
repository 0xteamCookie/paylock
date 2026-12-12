// runChecks: C01-C27, precedence, payable maths, TDS and credit notes. Deterministic, no I/O.
import { TDS_194Q_ANNUAL_THRESHOLD, limitFor, packOn } from './policy.js';
import { daysBetween, addDays, financialYear, formatMoney, looksLikeIban, normaliseInvoiceNo, parseDate, validateAbaRouting, validateBic, validateGstin, validateIban, validateIfsc, validateUkSortCode } from './parse.js';
import { PRIMARY_ORDER } from './types.js';
import { SOCIAL_HOLD_SIGNALS, vendorEmailSignals } from './risk.js';
import type {
  AgentFinding, CaseInput, CheckHit, CheckId, Currency, DecisionKind, InputProblem, InvoiceExtraction, LedgerEntry,
  Minor, PaymentDecision, PaymentRow, Policy, ReasonCode, RunResult, Severity, SourceRef, Vendor,
} from './types.js';

const key = (s: string): string => String(s ?? '').trim().toLowerCase();
const alnum = (s: string): string => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const LAKH = 10_000_000; // Rs 1,00,000 in paise

function toIso(s: string | undefined): string | undefined {
  if (!s) return undefined;
  const d = parseDate(s.trim());
  if (d) return d;
  const t = Date.parse(s);
  return Number.isNaN(t) ? undefined : new Date(t).toISOString().slice(0, 10);
}

function hasQuote(f: AgentFinding): boolean {
  return Array.isArray(f.sources) && f.sources.some((s) => typeof s.quote === 'string' && s.quote.trim() !== '');
}

function nearNumbers(a: string, b: string): boolean {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) {
    const diff: number[] = [];
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff.push(i);
    if (diff.length === 1) return true;
    if (diff.length === 2 && diff[1] === diff[0]! + 1 && a[diff[0]!] === b[diff[1]!] && a[diff[1]!] === b[diff[0]!]) return true;
    return false;
  }
  const [s, l] = a.length < b.length ? [a, b] : [b, a];
  for (let i = 0; i < l.length; i++) if (l.slice(0, i) + l.slice(i + 1) === s) return true;
  return false;
}

/** TDS rounded to the nearest rupee, integer maths only. rate is a percent such as 0.1 or 2. */
export function tdsAmount(base: Minor, ratePct: number): Minor {
  if (base <= 0) return 0;
  const bp = Math.round(ratePct * 100); // basis points
  return Math.floor((base * bp + 500_000) / 1_000_000) * 100;
}

interface Ref {
  ref: string;
  n: string;
  cands: LedgerEntry[];
  entry?: LedgerEntry;
  fy: number;
}

interface InvState {
  entry: LedgerEntry;
  vendor?: Vendor;
  ownerRow: number;
  gross: Minor;
  hasTdsLine: boolean;
  tds: Minor;
  tdsBase: Minor;
  tdsRate: number;
  tdsSection?: string;
  tdsUnknown?: string;
  cn: { docNo: string; amount: Minor }[];
  payable: Minor;
}

interface RowCtx {
  idx: number;
  p: PaymentRow;
  vendor?: Vendor;
  refs: Ref[];
  hits: CheckHit[];
  duplicate: boolean;
  payable: Minor;
  needsDual: boolean;
  tds?: PaymentDecision['tds'];
  cnApplied: { docNo: string; amount: Minor }[];
}

const ALL_CHECKS: CheckId[] = ['C01', 'C02', 'C03', 'C04', 'C05', 'C06', 'C07', 'C08', 'C09', 'C10', 'C11', 'C12', 'C13', 'C14', 'C15', 'C16', 'C17', 'C18', 'C19', 'C20', 'C21', 'C22', 'C23', 'C25', 'C27'];

/** Checks that depend on a column which could not be mapped. Whole-file problems block every check that reads that file. */
function checksNeedingColumn(file: string, column?: string): CheckId[] {
  const f = file.toLowerCase();
  if (f.startsWith('payment_run')) return ALL_CHECKS;
  if (f.startsWith('vendors')) {
    if (column === 'account' || column === 'ifsc_or_iban') return ['C03', 'C04', 'C19'];
    return ALL_CHECKS.filter((c) => !['C05', 'C06', 'C07', 'C21', 'C25'].includes(c));
  }
  if (f.startsWith('ledger')) {
    return ['C05', 'C06', 'C07', 'C08', 'C09', 'C10', 'C11', 'C12', 'C13', 'C18', 'C21', 'C25', 'C27'];
  }
  return [];
}

type BankKind = 'ifsc' | 'iban' | 'aba' | 'sort';

/** Which identifier a payment row carries: decides the validation and whether the account number is compared on its own. */
function bankKind(p: PaymentRow): BankKind {
  const code = p.ifscOrIban.trim().toUpperCase();
  if (p.currency === 'USD') return looksLikeIban(code) ? 'iban' : 'aba';
  if (p.currency === 'GBP' && validateUkSortCode(code)) return 'sort';
  return p.currency !== 'INR' || p.mode === 'SWIFT' ? 'iban' : 'ifsc';
}

export function runChecks(input: CaseInput, ctx: { findings: AgentFinding[]; extractions: InvoiceExtraction[] }): RunResult {
  const policy: Policy = input.policy;
  const tol = policy.amountToleranceMinor;
  const runDate = policy.runDate;
  const IN = packOn(policy, 'IN');
  const fy = (d: string): number => financialYear(d, policy.fiscalYearStartMonth);
  const findings = (ctx.findings ?? []).filter(hasQuote);
  const extractions = ctx.extractions ?? [];
  const runFlags: CheckHit[] = [];

  const vendorByKey = new Map<string, Vendor>();
  for (const v of input.vendors) if (!vendorByKey.has(key(v.vendorId))) vendorByKey.set(key(v.vendorId), v);

  const invByVendor = new Map<string, LedgerEntry[]>();
  const cnByVendor = new Map<string, LedgerEntry[]>();
  const tdsLines = new Map<string, LedgerEntry[]>();
  for (const e of input.ledger) {
    const k = key(e.vendorId);
    const target = e.docType === 'INV' ? invByVendor : e.docType === 'CN' ? cnByVendor : e.docType === 'TDS' ? tdsLines : undefined;
    if (!target) continue;
    const arr = target.get(k) ?? [];
    arr.push(e);
    target.set(k, arr);
  }

  const mk = (check: CheckId, code: ReasonCode, severity: Severity, message: string, sources: SourceRef[], origin: 'code' | 'agent' = 'code'): CheckHit =>
    ({ check, code, severity, message, sources, origin });
  const rowSrc = (p: PaymentRow, column?: string): SourceRef => (column ? { ...p.source, column } : { ...p.source });
  const money = (m: Minor, p: PaymentRow) => formatMoney(m, p.currency);

  // ---------- Build row contexts ----------
  const rows: RowCtx[] = input.payments.map((p, idx) => ({
    idx, p, vendor: vendorByKey.get(key(p.vendorId)), refs: [], hits: [], duplicate: false, payable: p.amount, needsDual: false, cnApplied: [],
  }));
  // Checks that cannot be trusted because a required column could not be mapped (filled in below).
  const skipChecks = new Set<CheckId>();
  const add = (r: RowCtx, h: CheckHit) => {
    if (skipChecks.has(h.check)) return;
    r.hits.push(h);
  };

  // Extraction lookup by file and by invoice number (for dates)
  const extByFile = new Map<string, InvoiceExtraction>();
  for (const e of extractions) extByFile.set(e.file, e);

  for (const r of rows) {
    const vk = key(r.p.vendorId);
    const invs = invByVendor.get(vk) ?? [];
    for (const ref of r.p.invoiceRefs) {
      const n = normaliseInvoiceNo(ref);
      const cands = invs.filter((e) => normaliseInvoiceNo(e.docNo) === n);
      const live = cands.filter((e) => (e.status === 'open' || e.status === 'accepted' || e.status === 'disputed') && e.openBalance > 0);
      const entry = live[0] ?? cands.find((e) => e.status === 'paid') ?? cands[0];
      const date = entry?.docDate ?? runDate;
      r.refs.push({ ref, n, cands, entry, fy: fy(date) });
    }
  }

  // ---------- Run-level input problems (C24) ----------
  const runBlocked: InputProblem[] = input.inputProblems.filter((x) => x.scope === 'run');
  const columnBlocked = runBlocked.filter((x) => !/^inbox(\/|$)/.test(x.source.file) && !/^policy\./.test(x.source.file));
  for (const pr of columnBlocked) for (const c of checksNeedingColumn(pr.source.file, pr.source.column)) skipChecks.add(c);
  for (const pr of runBlocked) {
    if (/^inbox(\/|$)/.test(pr.source.file)) {
      runFlags.push(mk('C24', 'INPUT_UNCLEAR', 'flag', `An inbox message could not be read fully: ${pr.message}`, [pr.source]));
      continue;
    }
    const hit = mk('C24', 'INPUT_UNCLEAR', 'hold', `The input could not be read with confidence: ${pr.message}`, [pr.source]);
    runFlags.push(hit);
    for (const r of rows) add(r, hit);
  }
  for (const pr of input.inputProblems.filter((x) => x.scope === 'row')) {
    const hit = mk('C24', 'INPUT_UNCLEAR', 'hold', `A value could not be read: ${pr.message}`, [pr.source]);
    const target = pr.rowId !== undefined ? rows.find((r) => r.p.rowId === pr.rowId) : undefined;
    if (target) add(target, hit);
    else runFlags.push({ ...hit, severity: 'flag' });
  }

  // ---------- C01 C02 C03 C04 ----------
  for (const r of rows) {
    const { p, vendor } = r;
    if (!vendor) {
      add(r, mk('C01', 'UNKNOWN_VENDOR', 'hold', `Vendor ${p.vendorId || '(blank)'} is not in the vendor master.`, [rowSrc(p, 'vendor_id')]));
    } else {
      if (vendor.status !== 'active') {
        add(r, mk('C02', 'VENDOR_INACTIVE', 'hold', `${vendor.name} is ${vendor.status} in the vendor master.`, [vendor.source, rowSrc(p, 'vendor_id')]));
      }
      if (IN && (vendor.gstStatus === 'cancelled' || vendor.gstStatus === 'suspended')) {
        add(r, mk('C02', 'GST_NOT_ACTIVE', 'hold', `${vendor.name}'s GST registration is ${vendor.gstStatus}.`, [{ ...vendor.source, column: 'gst_status' }]));
      }
      const kind = bankKind(p);
      const acctDiff = kind !== 'iban' && alnum(p.account) !== alnum(vendor.account);
      const codeDiff = alnum(p.ifscOrIban) !== alnum(vendor.ifscOrIban);
      const codeLabel = kind === 'aba' ? 'routing number' : kind === 'sort' ? 'sort code' : 'IFSC/IBAN';
      if (acctDiff || codeDiff) {
        add(r, mk('C03', 'BANK_MISMATCH', 'hold',
          `The bank details in the payment run do not match the vendor master for ${vendor.name} (${acctDiff ? 'account number' : ''}${acctDiff && codeDiff ? ' and ' : ''}${codeDiff ? codeLabel : ''} differ).`,
          [rowSrc(p, acctDiff ? 'account' : 'ifsc_or_iban'), { ...vendor.source, column: acctDiff ? 'account' : 'ifsc_or_iban' }]));
      }
    }
    // C04 invalid account
    const kind = bankKind(p);
    const problems: string[] = [];
    const digits = alnum(p.account);
    if (kind === 'iban') {
      if (!validateIban(p.ifscOrIban)) problems.push('the IBAN is not valid');
      if (p.bic && !validateBic(p.bic)) problems.push('the BIC is not valid');
    } else if (kind === 'aba') {
      if (!validateAbaRouting(p.ifscOrIban)) problems.push('the routing number is not a valid 9-digit ABA number');
      if (!/^\d{4,17}$/.test(digits)) problems.push('the account number must be 4 to 17 digits');
    } else if (kind === 'sort') {
      if (!/^\d{6,8}$/.test(digits)) problems.push('the account number must be 8 digits');
    } else if (IN) {
      if (!validateIfsc(p.ifscOrIban)) problems.push('the IFSC is not valid');
      if (!/^\d+$/.test(digits) || digits.length < policy.accountDigits.min || digits.length > policy.accountDigits.max) {
        problems.push(`the account number must be ${policy.accountDigits.min} to ${policy.accountDigits.max} digits`);
      }
    }
    if (problems.length) {
      add(r, mk('C04', 'INVALID_ACCOUNT', 'hold', `Bank details cannot be used: ${problems.join(' and ')}.`, [rowSrc(p, 'account'), rowSrc(p, 'ifsc_or_iban')]));
    }
  }

  // ---------- C19 shared bank account ----------
  {
    const pairVendors = new Map<string, Set<string>>();
    const addPair = (acct: string, code: string, vk: string) => {
      if (!alnum(acct)) return;
      const k = `${alnum(acct)}|${alnum(code)}`;
      const s = pairVendors.get(k) ?? new Set<string>();
      s.add(vk);
      pairVendors.set(k, s);
    };
    for (const v of input.vendors) addPair(v.account, v.ifscOrIban, key(v.vendorId));
    for (const r of rows) addPair(r.p.account, r.p.ifscOrIban, key(r.p.vendorId));
    for (const r of rows) {
      const kRow = `${alnum(r.p.account)}|${alnum(r.p.ifscOrIban)}`;
      const kMaster = r.vendor ? `${alnum(r.vendor.account)}|${alnum(r.vendor.ifscOrIban)}` : '';
      const shared = (pairVendors.get(kRow)?.size ?? 0) > 1 ? kRow : (kMaster && (pairVendors.get(kMaster)?.size ?? 0) > 1 ? kMaster : undefined);
      if (shared && alnum(r.p.account)) {
        const others = [...(pairVendors.get(shared) ?? [])].filter((x) => x !== key(r.p.vendorId));
        add(r, mk('C19', 'SHARED_BANK_ACCOUNT', 'hold', `The same bank account is used by more than one vendor (${[r.p.vendorId, ...others].join(', ')}).`, [rowSrc(r.p, 'account')]));
      }
    }
  }

  // ---------- C05 duplicate, C07 not open, C13 disputed ----------
  const seenInRun = new Map<string, number>();
  for (const r of rows) {
    const { p } = r;
    const vk = key(p.vendorId);
    const refKeysThisRow = new Set<string>();
    const paidRefs = new Set<number>();
    r.refs.forEach((rf, i) => {
      const k = `${vk}|${rf.n}|${rf.fy}`;
      let dupMsg: string | undefined;
      const e = rf.entry;
      if (e && e.status === 'paid') {
        const openSameFy = rf.cands.find((c) => c !== e && c.status !== 'paid' && c.status !== 'cancelled' && fy(c.docDate) === fy(e.docDate));
        void openSameFy;
        dupMsg = `Invoice ${rf.ref} was already paid (ledger shows it as paid).`;
        paidRefs.add(i);
      } else if (e) {
        const paidSame = rf.cands.find((c) => c.status === 'paid' && fy(c.docDate) === fy(e.docDate));
        if (paidSame) {
          dupMsg = `Invoice ${rf.ref} matches ${paidSame.docNo}, already paid in the same financial year.`;
          paidRefs.add(i);
        }
      }
      if (!dupMsg && (seenInRun.has(k) || refKeysThisRow.has(k))) {
        dupMsg = `Invoice ${rf.ref} is paid more than once in this run (same vendor, same number, same financial year).`;
      }
      seenInRun.set(k, seenInRun.get(k) ?? r.idx);
      refKeysThisRow.add(k);
      if (dupMsg) {
        r.duplicate = true;
        add(r, mk('C05', 'DUPLICATE', 'hold', dupMsg, [rowSrc(p, 'invoice_refs'), ...(e ? [e.source] : [])]));
      }
    });
    // C07: skip refs already caught as paid duplicates (C05 is the only reason then)
    if (p.invoiceRefs.length === 0) {
      add(r, mk('C22', 'PROFORMA_OR_ADVANCE', 'hold', 'The payment has no invoice reference, so it is not tied to a tax invoice.', [rowSrc(p, 'invoice_refs')]));
    }
    r.refs.forEach((rf, i) => {
      if (paidRefs.has(i)) return;
      const e = rf.entry;
      if (!e) {
        add(r, mk('C07', 'NOT_OPEN', 'hold', `Invoice ${rf.ref} is not in the ledger for this vendor.`, [rowSrc(p, 'invoice_refs')]));
      } else if (e.status === 'cancelled') {
        add(r, mk('C07', 'NOT_OPEN', 'hold', `Invoice ${rf.ref} is cancelled in the ledger.`, [e.source]));
      } else if (e.status === 'paid' || e.openBalance <= 0) {
        add(r, mk('C07', 'NOT_OPEN', 'hold', `Invoice ${rf.ref} has nothing left to pay in the ledger.`, [e.source]));
      } else if (e.status === 'disputed') {
        add(r, mk('C13', 'DISPUTED', 'hold', `Invoice ${rf.ref} is marked as disputed in the ledger.`, [e.source]));
      }
    });
  }

  // Code hits from the inbox (C14, C15). No model needed. URGENCY, SECRECY, AUTHORITY and DOMAIN_MISMATCH alone never hold.
  const codeBankChangeVendors = new Set<string>();
  for (const v of input.vendors) {
    const sigs = vendorEmailSignals(input.inbox, v);
    if (!sigs.length) continue;
    const vRows = rows.filter((r) => key(r.p.vendorId) === key(v.vendorId));
    const social = sigs.filter((s) => SOCIAL_HOLD_SIGNALS.has(s.code));
    const bank = sigs.filter((s) => s.code === 'BANK_CHANGE_LANGUAGE');
    if (bank.length) codeBankChangeVendors.add(key(v.vendorId));
    for (const r of vRows) {
      if (social.length) {
        const first = social[0]!;
        const codes = [...new Set(social.map((s) => s.code))].join(', ');
        add(r, mk('C15', 'SOCIAL_ENGINEERING', 'hold',
          `An email from or imitating ${v.name} (${first.msg.fromAddress}, domain ${first.msg.fromDomain}) shows ${codes}. ${first.detail}`,
          social.map((s) => s.msg.source)));
      }
      for (const b of bank) {
        const reqDate = toIso(b.msg.date);
        if (v.bankVerifiedOn && reqDate && v.bankVerifiedOn >= reqDate) continue;
        const phone = v.phone ? ` Call back on the phone on file (${v.phone}), not a number from the message.` : ' Call back on the phone on file, not a number from the message.';
        add(r, mk('C14', 'UNVERIFIED_BANK_CHANGE', 'hold',
          `An email from ${b.msg.fromAddress} (${b.msg.fromDomain}) asks to change bank details${reqDate ? ` on ${reqDate}` : ''} and the bank details were ${v.bankVerifiedOn ? `last verified on ${v.bankVerifiedOn}, before the request` : 'never verified'}. ${b.detail}${phone}`,
          [b.msg.source]));
        break;
      }
    }
  }

  // Watch flags from the forwarding inbox: a bank-change request or a look-alike sender holds the vendor's payments.
  for (const f of input.vendorFlags ?? []) {
    const v = vendorByKey.get(key(f.vendorId));
    const since = toIso(f.since);
    const src: SourceRef = { file: 'forwarding-inbox', quote: f.source.slice(0, 200) };
    const vRows = rows.filter((r) => key(r.p.vendorId) === key(f.vendorId));
    if (f.code === 'BANK_CHANGE_REQUESTED') {
      if (v?.bankVerifiedOn && since && v.bankVerifiedOn >= since) continue;
      codeBankChangeVendors.add(key(f.vendorId));
      for (const r of vRows) {
        add(r, mk('C14', 'UNVERIFIED_BANK_CHANGE', 'hold',
          `A bank-change email for ${v?.name ?? f.vendorId} reached the forwarding inbox${since ? ` on ${since}` : ''} and has not been verified. ${f.detail} Call back on the phone on file, not a number from the message.`, [src]));
      }
    } else if (f.code === 'LOOKALIKE_SENDER') {
      for (const r of vRows) {
        add(r, mk('C15', 'SOCIAL_ENGINEERING', 'hold',
          `An email from a look-alike of ${v?.name ?? f.vendorId} reached the forwarding inbox${since ? ` on ${since}` : ''}. ${f.detail}`, [src]));
      }
    }
  }

  // Agent findings: dispute, bank change, social engineering (these can only add holds)
  const rowsOfVendor = (vendorId: string | undefined) => (vendorId ? rows.filter((r) => key(r.p.vendorId) === key(vendorId)) : []);
  for (const f of findings) {
    if (f.kind === 'dispute') {
      const refNs = (f.invoiceRefs ?? []).map(normaliseInvoiceNo);
      let targets = f.vendorId ? rowsOfVendor(f.vendorId) : rows;
      if (refNs.length) targets = targets.filter((r) => r.refs.some((rf) => refNs.includes(rf.n)));
      else if (!f.vendorId) targets = [];
      for (const r of targets) {
        add(r, mk('C13', 'DISPUTED', 'hold', `A message in the inbox disputes this payment: ${f.summary}`, f.sources, 'agent'));
      }
    } else if (f.kind === 'bank_change_request') {
      const verified = (v?: Vendor) => v?.bankVerifiedOn;
      const reqDate = toIso(f.requestDate);
      for (const r of rowsOfVendor(f.vendorId)) {
        const vOn = verified(r.vendor);
        const stale = !vOn || !reqDate || vOn < reqDate;
        if (stale) {
          const phone = r.vendor?.phone ? ` Call back on the phone on file (${r.vendor.phone}), not a number from the message.` : ' Call back on the phone on file, not a number from the message.';
          add(r, mk('C14', 'UNVERIFIED_BANK_CHANGE', 'hold',
            `The vendor asked to change bank details${reqDate ? ` on ${reqDate}` : ''} and the bank details were ${vOn ? `last verified on ${vOn}, before the request` : 'never verified'}.${phone}`,
            f.sources, 'agent'));
        }
      }
    } else if (f.kind === 'social_engineering') {
      const targets = rowsOfVendor(f.vendorId);
      if (targets.length === 0) {
        runFlags.push(mk('C15', 'SOCIAL_ENGINEERING', 'flag', `A suspicious message was found but no vendor in this run could be identified: ${f.summary}`, f.sources, 'agent'));
      }
      for (const r of targets) {
        add(r, mk('C15', 'SOCIAL_ENGINEERING', 'hold', `A message about this vendor looks like a pressure or fraud attempt: ${f.summary}`, f.sources, 'agent'));
      }
    }
  }
  // W_BANK_UNVERIFIED: only a warning when there is no bank change request
  const bankChangeVendors = new Set([...findings.filter((f) => f.kind === 'bank_change_request' && f.vendorId).map((f) => key(f.vendorId!)), ...codeBankChangeVendors]);
  for (const r of rows) {
    if (r.vendor && !r.vendor.bankVerifiedOn && !bankChangeVendors.has(key(r.vendor.vendorId))) {
      add(r, mk('C14', 'W_BANK_UNVERIFIED', 'flag', `${r.vendor.name}'s bank details have never been verified.`, [{ ...r.vendor.source, column: 'bank_verified_on' }]));
    }
  }

  // ---------- C06 possible duplicate ----------
  {
    interface Inv { row?: RowCtx; entry: LedgerEntry; n: string; refPos: number }
    const inRun: Inv[] = [];
    const runEntries = new Set<LedgerEntry>();
    for (const r of rows) {
      r.refs.forEach((rf, i) => {
        if (rf.entry && !runEntries.has(rf.entry)) {
          runEntries.add(rf.entry);
          inRun.push({ row: r, entry: rf.entry, n: rf.n, refPos: i });
        }
      });
    }
    const ledgerOnly: Inv[] = [];
    for (const list of invByVendor.values()) {
      for (const e of list) if (e.status !== 'cancelled' && !runEntries.has(e)) ledgerOnly.push({ entry: e, n: normaliseInvoiceNo(e.docNo), refPos: 0 });
    }
    for (const a of inRun) {
      const r = a.row!;
      if (r.duplicate || a.entry.status === 'paid' || a.entry.status === 'cancelled') continue;
      for (const b of [...inRun, ...ledgerOnly]) {
        if (b === a || b.entry === a.entry) continue;
        if (key(b.entry.vendorId) !== key(a.entry.vendorId)) continue;
        if (b.n === a.n) continue; // same number: C05 or a different financial year
        if (a.entry.total !== b.entry.total) continue;
        const dayGap = Math.abs(daysBetween(a.entry.docDate, b.entry.docDate));
        if (!(dayGap <= policy.duplicateDateWindowDays || nearNumbers(a.n, b.n))) continue;
        let bEarlier: boolean;
        if (b.entry.docDate !== a.entry.docDate) bEarlier = b.entry.docDate < a.entry.docDate;
        else if (b.row) bEarlier = b.row.idx < r.idx || (b.row.idx === r.idx && b.refPos < a.refPos);
        else bEarlier = true;
        if (!bEarlier) continue;
        add(r, mk('C06', 'POSSIBLE_DUPLICATE', 'hold',
          `Invoice ${a.entry.docNo} has the same amount (${money(a.entry.total, r.p)}) as ${b.entry.docNo} from the same vendor and looks like a possible duplicate.`,
          [a.entry.source, b.entry.source]));
        break;
      }
    }
  }

  // ---------- Credit notes, TDS and payable (C08 C09 C10 C27) ----------
  const invStates = new Map<LedgerEntry, InvState>();
  for (const r of rows) {
    for (const rf of r.refs) {
      if (!rf.entry || invStates.has(rf.entry)) continue;
      const e = rf.entry;
      const closed = e.status === 'paid' || e.status === 'cancelled';
      const hasTdsLine = (tdsLines.get(key(e.vendorId)) ?? []).some((t) =>
        t.status !== 'cancelled' && normaliseInvoiceNo(t.refInvoice ?? t.docNo) === rf.n);
      invStates.set(e, {
        entry: e, vendor: vendorByKey.get(key(e.vendorId)), ownerRow: r.idx, gross: closed ? 0 : Math.max(0, e.openBalance),
        hasTdsLine, tds: 0, tdsBase: 0, tdsRate: 0, cn: [], payable: 0,
      });
    }
  }
  const eligibleCn = (c: LedgerEntry) => c.status === 'accepted' && Math.abs(c.openBalance) > 0;
  const baseOf = (e: LedgerEntry): Minor => (e.gst > 0 && e.taxableValue > 0 ? e.taxableValue : e.total);

  const byVendor = new Map<string, InvState[]>();
  for (const s of invStates.values()) {
    const arr = byVendor.get(key(s.entry.vendorId)) ?? [];
    arr.push(s);
    byVendor.set(key(s.entry.vendorId), arr);
  }
  const unappliedCredit: CheckHit[] = [];
  const unknownTds = new Map<LedgerEntry, string>();

  for (const [vk, list] of byVendor) {
    list.sort((a, b) => (a.entry.docDate < b.entry.docDate ? -1 : a.entry.docDate > b.entry.docDate ? 1 : a.ownerRow - b.ownerRow));
    const cns = (cnByVendor.get(vk) ?? []).filter(eligibleCn).sort((a, b) => (a.docDate < b.docDate ? -1 : a.docDate > b.docDate ? 1 : a.docNo < b.docNo ? -1 : 1));
    const stateByN = new Map<string, InvState>();
    for (const s of list) stateByN.set(normaliseInvoiceNo(s.entry.docNo), s);
    const vendor = vendorByKey.get(vk);
    const ytd = vendor?.ytdPurchases ?? 0;

    // TDS per invoice (a credit note that references the invoice cuts its TDS base)
    for (const s of list) {
      if (!IN || s.hasTdsLine || !vendor || !vendor.resident || s.gross === 0) continue;
      const sectRaw = (vendor.tdsSection ?? '').toString().trim().toUpperCase();
      if (sectRaw === 'NONE') continue;
      const table = sectRaw ? policy.tdsRates[sectRaw] : undefined;
      if (!table) {
        unknownTds.set(s.entry, sectRaw ? `TDS section "${sectRaw}" is not in the policy table` : 'the vendor has no TDS section in the master');
        continue;
      }
      s.tdsSection = sectRaw;
      if (sectRaw === '194C' && !vendor.entityType) {
        unknownTds.set(s.entry, 'section 194C needs the vendor entity type');
        continue;
      }
      let base = baseOf(s.entry);
      const n = normaliseInvoiceNo(s.entry.docNo);
      for (const c of cns) {
        if (c.refInvoice && normaliseInvoiceNo(c.refInvoice) === n) base -= Math.abs(c.taxableValue) || Math.abs(c.total);
      }
      base = Math.max(0, base);
      // rate
      let ratePct: number | undefined;
      const normal = table.rateByEntity[vendor.entityType ?? 'default'] ?? table.rateByEntity['default'];
      if (vendor.lowerTdsCertRate !== undefined) ratePct = vendor.lowerTdsCertRate;
      else if (normal !== undefined) {
        ratePct = normal;
        if (vendor.panStatus === 'none' || vendor.panStatus === 'inoperative') ratePct = sectRaw === '194Q' ? 5 : Math.max(20, normal);
      }
      if (ratePct === undefined) {
        unknownTds.set(s.entry, `no TDS rate for ${sectRaw}${vendor.entityType ? ` (${vendor.entityType})` : ''}`);
        continue;
      }
      // threshold
      let applicable = base;
      if (sectRaw === '194Q') {
        if (!policy.buyerTurnoverGt10Cr || vendor.ytdPurchases === undefined) {
          unknownTds.set(s.entry, '194Q needs the buyer turnover flag and the vendor year-to-date purchases');
          continue;
        }
        const over = Math.max(0, ytd + base - Math.max(ytd, TDS_194Q_ANNUAL_THRESHOLD));
        applicable = Math.min(base, over);
      } else if (table.thresholdPerBill !== undefined && base <= table.thresholdPerBill) {
        applicable = 0;
      } else if (table.thresholdPerMonth !== undefined) {
        const month = s.entry.docDate.slice(0, 7);
        let monthTotal = 0;
        for (const e of invByVendor.get(vk) ?? []) if (e.status !== 'cancelled' && e.docDate.slice(0, 7) === month) monthTotal += baseOf(e);
        if (monthTotal <= table.thresholdPerMonth) applicable = 0;
      }
      // part-paid with no TDS line: cannot tell whether TDS was already taken
      const partPaid = s.entry.total > 0 && s.entry.openBalance > 0 && s.entry.openBalance < s.entry.total - tol;
      if (partPaid) {
        unknownTds.set(s.entry, 'the invoice is part-paid and the ledger has no TDS line, so earlier TDS cannot be told');
        continue;
      }
      s.tdsBase = applicable;
      s.tdsRate = ratePct;
      s.tds = Math.min(tdsAmount(applicable, ratePct), s.gross);
    }

    // Credit-note allocation. Hold status is ignored.
    const room = (s: InvState) => Math.max(0, s.gross - s.tds - s.cn.reduce((a, c) => a + c.amount, 0));
    const left = new Map<LedgerEntry, number>();
    for (const c of cns) left.set(c, Math.abs(c.openBalance));
    const apply = (c: LedgerEntry, s: InvState) => {
      const avail = left.get(c) ?? 0;
      const amt = Math.min(avail, room(s));
      if (amt <= 0) return;
      s.cn.push({ docNo: c.docNo, amount: amt });
      left.set(c, avail - amt);
    };
    for (const c of cns) {
      if (!c.refInvoice) continue;
      const s = stateByN.get(normaliseInvoiceNo(c.refInvoice));
      if (s) apply(c, s);
    }
    for (const c of cns) {
      for (const s of list) {
        if ((left.get(c) ?? 0) <= 0) break;
        apply(c, s);
      }
    }
    for (const s of list) s.payable = room(s);
    for (const c of cns) {
      const rem = left.get(c) ?? 0;
      if (rem > 0) {
        unappliedCredit.push(mk('C09', 'CREDIT_NOTE_APPLIED', 'note',
          `Credit note ${c.docNo} still has ${formatMoney(rem, rows.find((r) => key(r.p.vendorId) === vk)?.p.currency ?? 'INR')} not applied to any invoice in this run.`, [c.source]));
      }
    }
  }
  runFlags.push(...unappliedCredit);

  // Per-row payable and C08/C09/C10/C27
  for (const r of rows) {
    const { p } = r;
    const states: InvState[] = [];
    for (const rf of r.refs) {
      const s = rf.entry ? invStates.get(rf.entry) : undefined;
      if (s && !states.includes(s)) states.push(s);
    }
    if (states.length === 0) {
      r.payable = p.amount;
    } else {
      const gross = states.reduce((a, s) => a + s.gross, 0);
      const tds = states.reduce((a, s) => a + s.tds, 0);
      const cn = states.reduce((a, s) => a + s.cn.reduce((x, c) => x + c.amount, 0), 0);
      const payable = states.reduce((a, s) => a + s.payable, 0);
      const over = p.amount - payable > tol;
      const srcs = states.map((s) => s.entry.source);
      if (over) {
        add(r, mk('C08', 'AMOUNT_ADJUSTED', 'adjust', `The payment of ${money(p.amount, p)} is more than the ${money(payable, p)} payable (ledger balance ${money(gross, p)}); it is reduced to ${money(payable, p)}.`, [rowSrc(p, 'amount'), ...srcs]));
      }
      if (cn > 0) {
        const list = states.flatMap((s) => s.cn);
        add(r, mk('C09', 'CREDIT_NOTE_APPLIED', over ? 'adjust' : 'note', `Credit note ${[...new Set(list.map((c) => c.docNo))].join(', ')} reduces the payment by ${money(cn, p)}.`, srcs));
      }
      if (tds > 0) {
        const withTds = states.filter((s) => s.tds > 0);
        const sect = withTds[0]!.tdsSection ?? '';
        const refTxt = policy.tdsRates[sect]?.newActRef;
        add(r, mk('C10', 'TDS_DEDUCTED', over ? 'adjust' : 'note',
          `TDS of ${money(tds, p)} under ${sect}${refTxt ? ` (${refTxt})` : ''} is deducted at ${withTds[0]!.tdsRate}%.`, srcs));
        r.tds = { section: sect, base: withTds.reduce((a, s) => a + s.tdsBase, 0), ratePct: withTds[0]!.tdsRate, amount: tds };
      }
      for (const s of states) {
        const why = unknownTds.get(s.entry);
        if (why) add(r, mk('C27', 'TDS_UNKNOWN', 'hold', `TDS cannot be worked out for invoice ${s.entry.docNo}: ${why}.`, [s.entry.source, ...(s.vendor ? [s.vendor.source] : [])]));
      }
      r.payable = Math.min(p.amount, payable);
      r.cnApplied = [];
      for (const c of states.flatMap((s) => s.cn)) {
        const ex = r.cnApplied.find((x) => x.docNo === c.docNo);
        if (ex) ex.amount += c.amount;
        else r.cnApplied.push({ ...c });
      }
      if (p.amount < payable - tol) {
        add(r, mk('C08', 'PARTIAL_PAYMENT', 'note', `Part payment: ${money(p.amount, p)} against ${money(payable, p)} payable.`, [rowSrc(p, 'amount'), ...srcs]));
      }
    }
  }

  // Two vendors can use the same invoice number. When a document's number matches rows of more than one vendor,
  // attach it only to the vendor it belongs to (GSTIN, then name in the document or file name). If none fits, keep all.
  const nameWords = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !['ltd', 'pvt', 'private', 'limited', 'llp', 'the', 'and', 'company', 'co'].includes(w));
  function belongsTo(v: Vendor | undefined, file: string, ex?: InvoiceExtraction): boolean {
    if (!v) return false;
    if (ex?.supplierGstin?.value && v.gstin) return alnum(ex.supplierGstin.value) === alnum(v.gstin);
    const words = nameWords(v.name);
    const hay = `${ex?.supplierName?.value ?? ''} ${file}`.toLowerCase();
    return words.length > 0 && words.every((w) => hay.includes(w));
  }
  function pickByVendor<T extends { r: RowCtx }>(cands: T[], file: string, ex?: InvoiceExtraction): T[] {
    const vendors = new Set(cands.map((c) => key(c.r.p.vendorId)));
    if (vendors.size < 2) return cands;
    const mine = cands.filter((c) => belongsTo(c.r.vendor, file, ex));
    return mine.length ? mine : cands;
  }

  // ---------- C11 C12 C22 C24 documents ----------
  const docFiles = new Set<string>();
  for (const f of input.documents) if (/^invoices\//i.test(f)) docFiles.add(f);
  for (const e of extractions) docFiles.add(e.file);
  const tokensOf = (file: string): string[] => {
    const base = file.split('/').pop()!.replace(/\.[^.]+$/, '');
    return [base, ...base.split(/[^A-Za-z0-9]+/)].filter(Boolean).map(normaliseInvoiceNo).filter(Boolean);
  };
  for (const file of docFiles) {
    const ex = extByFile.get(file);
    const toks = tokensOf(file);
    const exN = ex?.invoiceNo?.value ? normaliseInvoiceNo(ex.invoiceNo.value) : undefined;
    const candidates = rows
      .map((r) => ({ r, matchedRefs: r.refs.filter((rf) => rf.n && (rf.n === exN || toks.includes(rf.n))) }))
      .filter((c) => c.matchedRefs.length > 0);
    for (const { r, matchedRefs } of pickByVendor(candidates, file, ex)) {
      if (!ex || !ex.validated) {
        add(r, mk('C24', 'DOC_UNVERIFIABLE', 'hold',
          ex ? `The document ${file} could not be verified${ex.problems.length ? ` (${ex.problems.join('; ')})` : ''}.` : `The document ${file} has not been read, so it cannot be verified.`,
          [{ file }, rowSrc(r.p, 'invoice_refs')]));
        continue;
      }
      checkDocument(r, ex, matchedRefs);
    }
  }

  function checkDocument(r: RowCtx, ex: InvoiceExtraction, matched: Ref[]) {
    const p = r.p;
    const vendor = r.vendor;
    const exSrc = (f?: { source: SourceRef }): SourceRef => f?.source ?? { file: ex.file };
    // C22 proforma
    if (ex.isProforma?.value === true) {
      add(r, mk('C22', 'PROFORMA_OR_ADVANCE', 'hold', `${ex.file} is a proforma or advance request, not a tax invoice.`, [exSrc(ex.isProforma)]));
    }
    // C21 future date from the document
    const invDate = ex.invoiceDate ? parseDate(String(ex.invoiceDate.value)) : undefined;
    if (invDate && invDate > runDate) {
      add(r, mk('C21', 'FUTURE_DATED', 'hold', `Invoice date ${invDate} is after the run date ${runDate}.`, [exSrc(ex.invoiceDate)]));
    }
    // C11 document vs books
    const diffs: string[] = [];
    const srcs: SourceRef[] = [];
    const exNo = ex.invoiceNo?.value;
    if (exNo && !matched.some((m) => m.n === normaliseInvoiceNo(exNo)) && r.refs.length) {
      diffs.push(`invoice number ${exNo} is not the one being paid`);
      srcs.push(exSrc(ex.invoiceNo));
    }
    if (IN && ex.supplierGstin && vendor?.gstin && alnum(ex.supplierGstin.value) !== alnum(vendor.gstin)) {
      diffs.push('the supplier GSTIN differs from the vendor master');
      srcs.push(exSrc(ex.supplierGstin));
    }
    if (ex.total) {
      const entry = matched[0]?.entry;
      const ref = entry ? entry.total : r.refs.length === 1 ? p.amount : undefined;
      if (ref !== undefined && Math.abs(ex.total.value - ref) > tol) {
        diffs.push(`the invoice total ${money(ex.total.value, p)} differs from ${money(ref, p)} in the books`);
        srcs.push(exSrc(ex.total));
      }
    }
    if (ex.bankAccount && alnum(ex.bankAccount.value) !== alnum(p.account)) {
      diffs.push('the bank account on the invoice differs from the payment run');
      srcs.push(exSrc(ex.bankAccount));
    }
    if (ex.ifscOrIban && alnum(ex.ifscOrIban.value) !== alnum(p.ifscOrIban)) {
      diffs.push('the IFSC/IBAN on the invoice differs from the payment run');
      srcs.push(exSrc(ex.ifscOrIban));
    }
    if (diffs.length) add(r, mk('C11', 'DOC_MISMATCH', 'hold', `The invoice document does not match the books: ${diffs.join('; ')}.`, [...srcs, rowSrc(p)]));

    // C12 invoice validity
    const bad: string[] = [];
    const bsrcs: SourceRef[] = [];
    const taxes = (ex.cgst?.value ?? 0) + (ex.sgst?.value ?? 0) + (ex.igst?.value ?? 0);
    const lineSum = ex.lines ? ex.lines.value.reduce((a, l) => a + l.amount, 0) : undefined;
    const base = lineSum !== undefined ? lineSum : ex.taxableValue?.value;
    if (ex.total && base !== undefined && Math.abs(base + taxes - ex.total.value) > 100) {
      bad.push(`the lines and tax add up to ${money(base + taxes, p)}, not ${money(ex.total.value, p)}`);
      bsrcs.push(exSrc(ex.total));
    }
    let supplierState: string | undefined;
    if (IN && ex.supplierGstin) {
      const g = validateGstin(ex.supplierGstin.value);
      supplierState = g.stateCode;
      if (!g.ok) {
        bad.push(`the supplier GSTIN is not valid (${g.problems.join(', ')})`);
        bsrcs.push(exSrc(ex.supplierGstin));
      } else if (vendor?.pan && g.pan && g.pan !== vendor.pan.toUpperCase()) {
        bad.push('the PAN inside the supplier GSTIN does not match the vendor PAN');
        bsrcs.push(exSrc(ex.supplierGstin));
      }
    }
    if (IN && ex.buyerGstin && policy.ourGstin && alnum(ex.buyerGstin.value) !== alnum(policy.ourGstin)) {
      bad.push('the buyer GSTIN on the invoice is not ours');
      bsrcs.push(exSrc(ex.buyerGstin));
    }
    if (IN && supplierState && ex.placeOfSupplyState && (ex.cgst || ex.sgst || ex.igst)) {
      const same = supplierState === ex.placeOfSupplyState.value.trim().padStart(2, '0');
      const cg = ex.cgst?.value ?? 0;
      const sg = ex.sgst?.value ?? 0;
      const ig = ex.igst?.value ?? 0;
      if (same && (ig > 0 || cg <= 0 || sg <= 0 || cg !== sg)) {
        bad.push('the supplier and place of supply are in the same state, so equal CGST and SGST apply, not IGST');
        bsrcs.push(exSrc(ex.igst ?? ex.cgst ?? ex.sgst));
      } else if (!same && (cg > 0 || sg > 0 || ig <= 0)) {
        bad.push('the place of supply is in another state, so only IGST applies');
        bsrcs.push(exSrc(ex.cgst ?? ex.sgst ?? ex.igst));
      }
    }
    if (bad.length) add(r, mk('C12', 'INVOICE_INVALID', 'hold', `The invoice is not valid: ${bad.join('; ')}.`, bsrcs.length ? bsrcs : [{ file: ex.file }]));
    // C25 round sum from the document too
    if (ex.total && ex.total.value > 0 && ex.total.value % LAKH === 0) {
      add(r, mk('C25', 'ROUND_SUM', 'flag', `The invoice total ${money(ex.total.value, p)} is a round amount (a multiple of 1,00,000).`, [exSrc(ex.total)]));
    }
  }

  // ---------- C20 C21 C22 C23 C25, C17 C18 ----------
  for (const r of rows) {
    const { p, vendor } = r;
    if (vendor?.createdOn) {
      const age = daysBetween(vendor.createdOn, runDate);
      const nvLimit = limitFor(policy, 'newVendorLimit', p.currency);
      if (age >= 0 && age <= policy.newVendorDays && nvLimit !== undefined && p.amount >= nvLimit) {
        add(r, mk('C20', 'NEW_VENDOR_LARGE', 'hold', `${vendor.name} was added ${age} days ago and this payment of ${money(p.amount, p)} is large for a new vendor.`, [{ ...vendor.source, column: 'created_on' }, rowSrc(p, 'amount')]));
      }
    }
    for (const rf of r.refs) {
      const e = rf.entry;
      if (!e) continue;
      if (e.docDate > runDate) add(r, mk('C21', 'FUTURE_DATED', 'hold', `Invoice ${e.docNo} is dated ${e.docDate}, after the run date ${runDate}.`, [e.source]));
      if (e.total > 0 && e.total % LAKH === 0) add(r, mk('C25', 'ROUND_SUM', 'flag', `Invoice ${e.docNo} is a round amount (${money(e.total, p)}).`, [e.source]));
    }
    if (IN && vendor && !vendor.resident && !p.form15CaCbRef) {
      add(r, mk('C23', 'NON_RESIDENT_NO_15CACB', 'hold', `${vendor.name} is a non-resident vendor and no Form 15CA/CB reference is given.`, [{ ...vendor.source, column: 'resident' }, rowSrc(p, 'form_15cacb_ref')]));
    }
  }
  // C21/C22 hits may repeat when the document check also fires; keep one per code and message
  // (handled in the final de-duplication below)

  // C16 dual approval: sum per vendor in this run
  const isHeld = (r: RowCtx) => r.duplicate || r.hits.some((h) => h.severity === 'hold');
  const vendorSum = new Map<string, Minor>();
  for (const r of rows) {
    if (isHeld(r)) continue;
    const k = `${key(r.p.vendorId)}|${r.p.currency}`;
    vendorSum.set(k, (vendorSum.get(k) ?? 0) + r.payable);
  }
  for (const r of rows) {
    const sum = vendorSum.get(`${key(r.p.vendorId)}|${r.p.currency}`) ?? 0;
    const dualLimit = limitFor(policy, 'dualApprovalLimit', r.p.currency);
    if (!isHeld(r) && dualLimit !== undefined && r.payable > 0 && sum >= dualLimit) {
      r.needsDual = true;
      add(r, mk('C16', 'DUAL_APPROVAL', 'flag', `Payments to this vendor total ${money(sum, r.p)} in this run, which needs a second approver.`, [rowSrc(r.p, 'amount')]));
    }
    // C17
    const amt = r.payable > 0 ? r.payable : 0;
    if (IN && amt > 0 && r.p.currency === 'INR') {
      if (r.p.mode === 'RTGS' && amt < policy.rtgsMin) add(r, mk('C17', 'MODE_WARNING', 'flag', `RTGS is used for ${money(amt, r.p)}, below the RTGS minimum of ${money(policy.rtgsMin, r.p)}.`, [rowSrc(r.p, 'mode')]));
      if (r.p.mode === 'IMPS' && amt > policy.impsMax) add(r, mk('C17', 'MODE_WARNING', 'flag', `IMPS is used for ${money(amt, r.p)}, above the IMPS limit of ${money(policy.impsMax, r.p)}.`, [rowSrc(r.p, 'mode')]));
    }
    // C18 MSME due
    const v = r.vendor;
    if (IN && v && (v.msmeCategory === 'micro' || v.msmeCategory === 'small')) {
      let soonest: { due: string; docNo: string; src: SourceRef } | undefined;
      for (const rf of r.refs) {
        const e = rf.entry;
        if (!e) continue;
        const start = e.acceptanceDate ?? e.docDate;
        const days = v.creditDays !== undefined ? Math.min(v.creditDays, 45) : 15;
        const due = addDays(start, days);
        if (!soonest || due < soonest.due) soonest = { due, docNo: e.docNo, src: e.source };
      }
      if (soonest && daysBetween(runDate, soonest.due) <= policy.msmeDueSoonDays) {
        const held = r.hits.some((h) => h.severity === 'hold');
        const overdue = soonest.due < runDate;
        add(r, mk('C18', 'MSME_DUE', 'flag',
          `${v.name} is a ${v.msmeCategory} MSME and invoice ${soonest.docNo} ${overdue ? 'was due on' : 'falls due on'} ${soonest.due}.${held ? ' This payment is held, so interest may build up on the undisputed part.' : ''}`,
          [soonest.src]));
      }
    }
  }

  // ---------- C26 control totals ----------
  const ctCurrency: Currency | undefined = input.payments.some((p) => p.currency === 'INR')
    ? 'INR'
    : new Set(input.payments.map((p) => p.currency)).size === 1 ? input.payments[0]?.currency : undefined;
  const totalRequested = input.payments.filter((p) => p.currency === ctCurrency).reduce((a, p) => a + p.amount, 0);
  let controlMismatch = false;
  if (input.controlTotal) {
    const ct = input.controlTotal;
    if ((ctCurrency !== undefined && Math.abs(ct.amount - totalRequested) > 100) || ct.count !== input.payments.length) {
      controlMismatch = true;
      const cur = ctCurrency ?? 'INR';
      runFlags.push(mk('C26', 'CONTROL_TOTAL_MISMATCH', 'flag',
        `The run says ${ct.count} payments totalling ${formatMoney(ct.amount, cur)}, but the rows add up to ${input.payments.length} payments totalling ${formatMoney(totalRequested, cur)}.`,
        [ct.source]));
    }
  }

  // ---------- Assemble decisions ----------
  const order = (c: CheckId): number => {
    const i = PRIMARY_ORDER.indexOf(c);
    return i < 0 ? 999 : i;
  };
  // An unmapped required column makes INPUT_UNCLEAR the primary reason on every row.
  const ord = (h: CheckHit): number => (columnBlocked.length > 0 && h.code === 'INPUT_UNCLEAR' ? -1 : order(h.check));
  const sevRank: Record<Severity, number> = { hold: 0, adjust: 1, flag: 2, note: 3 };
  const decisions: PaymentDecision[] = rows.map((r) => {
    // de-duplicate identical hits
    const seen = new Set<string>();
    const hits = r.hits.filter((h) => {
      const k = `${h.check}|${h.code}|${h.message}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    hits.sort((a, b) => sevRank[a.severity] - sevRank[b.severity] || ord(a) - ord(b));
    const holds = hits.filter((h) => h.severity === 'hold');
    const adjusts = hits.filter((h) => h.severity === 'adjust');
    let decision: DecisionKind = 'RELEASE';
    if (holds.length) decision = 'HOLD';
    else if (adjusts.length) decision = 'ADJUST';
    const pool = holds.length ? holds : adjusts;
    let primary: ReasonCode | undefined = pool[0]?.code;
    if (!primary) primary = hits.find((h) => h.code === 'PARTIAL_PAYMENT')?.code;
    const flagCodes = new Set<ReasonCode>();
    for (const h of hits) if (h.severity === 'flag') flagCodes.add(h.code);
    if (controlMismatch) flagCodes.add('CONTROL_TOTAL_MISMATCH');
    const dec: PaymentDecision = {
      rowId: r.p.rowId,
      vendorId: r.p.vendorId,
      decision,
      requestedAmount: r.p.amount,
      payableAmount: r.duplicate ? 0 : Math.max(0, r.payable),
      currency: r.p.currency,
      hits,
      flags: [...flagCodes],
      needsDualApproval: r.needsDual,
    };
    if (primary) dec.primaryReason = primary;
    if (r.tds) dec.tds = r.tds;
    if (r.cnApplied.length) dec.creditNotesApplied = r.cnApplied;
    return dec;
  });

  const totals = { release: 0, adjust: 0, hold: 0, savedByAdjust: 0 };
  for (const d of decisions) {
    if (d.decision === 'RELEASE') totals.release += d.payableAmount;
    else if (d.decision === 'ADJUST') {
      totals.adjust += d.payableAmount;
      totals.savedByAdjust += Math.max(0, d.requestedAmount - d.payableAmount);
    } else totals.hold += d.payableAmount;
  }

  return { caseDir: input.caseDir, runDate, decisions, runFlags, reconciliations: [], totals };
}
