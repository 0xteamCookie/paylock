// loadCase: read a case folder into the canonical CaseInput. Never throws on bad data.
import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import { parse as parseYaml } from 'yaml';
import { defaultPolicy } from './policy.js';
import { parseDate, parseMoney } from './parse.js';
import { ZipError, extractZip } from './zip.js';
import type {
  CaseInput, ControlTotal, Currency, EntityType, GstStatus, InboxMessage, InputProblem, LedgerDocType,
  LedgerEntry, LedgerStatus, LimitName, MsmeCategory, PanStatus, PaymentRow, PayMode, Policy, SourceRef, Vendor,
  VendorStatus,
} from './types.js';

// ---------- Column aliases (normalised: lower case, letters and digits only) ----------

const norm = (h: string): string => String(h ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

type Spec = Record<string, string[]>;

const PAYMENT_SPEC: Spec = {
  row_id: ['rowid', 'row', 'sno', 'srno', 'slno', 'serialno', 'sl'],
  vendor_id: ['vendorid', 'vendorcode', 'vendorno', 'vendor', 'party', 'partycode', 'lifnr', 'supplierid', 'suppliercode', 'beneficiarycode', 'beneficiaryid', 'payeecode', 'payeeid'],
  vendor_name: ['vendorname', 'name', 'partysname', 'partyname', 'suppliername', 'supplier', 'beneficiaryname', 'payeename', 'payee', 'contact', 'name1'],
  invoice_refs: ['invoicerefs', 'invoiceref', 'invoices', 'invoiceno', 'invoicenos', 'invoicenumber', 'invoicenumbers', 'billno', 'billnos', 'billrefs', 'billref', 'bill', 'refno', 'reference', 'num', 'xblnr', 'narration', 'remarks'],
  amount: ['amount', 'amountinr', 'amountgbp', 'amounteur', 'paymentamount', 'payamount', 'payamt', 'amt', 'netamount', 'wrbtr', 'amountdue', 'balancedue', 'pendingamount', 'openbalance', 'payable', 'amountpayable'],
  currency: ['currency', 'ccy', 'curr', 'waers', 'currencycode'],
  account: ['account', 'accountno', 'accountnumber', 'acno', 'acnumber', 'beneficiaryaccount', 'beneficiaryaccountno', 'beneficiaryaccountnumber', 'bankaccount', 'bankaccountno', 'bankn'],
  bic: ['bic', 'swift', 'swiftcode', 'bicswift', 'swiftbic'],
  mode: ['mode', 'paymentmode', 'paymode', 'transfermode', 'paymentmethod', 'method', 'txntype'],
  form_15cacb_ref: ['form15cacbref', 'form15cacb', '15cacb', '15cacbref', 'form15ca', 'form15cb', 'ref15cacb'],
  count: ['count', 'paymentcount', 'noofpayments', 'nopayments', 'numberofpayments'],
};

const VENDOR_SPEC: Spec = {
  vendor_id: ['vendorid', 'vendorcode', 'vendorno', 'id', 'code', 'lifnr', 'supplierid', 'suppliercode', 'partyid', 'partycode'],
  name: ['name', 'vendorname', 'suppliername', 'partysname', 'partyname', 'name1', 'contact', 'vendor', 'supplier', 'party', 'beneficiaryname'],
  status: ['status', 'vendorstatus', 'active'],
  gstin: ['gstin', 'gstidentificationnumbergstin', 'gstidentificationnumber', 'gstno', 'gstnumber', 'gstinuin', 'stcd3'],
  gst_status: ['gststatus', 'gstinstatus'],
  pan: ['pan', 'panno', 'pannumber', 'stcd1'],
  pan_status: ['panstatus'],
  account: ['account', 'accountno', 'accountnumber', 'acno', 'acnumber', 'beneficiaryaccount', 'bankaccount', 'bankaccountno', 'bankn'],
  bic: ['bic', 'swift', 'swiftcode', 'bicswift'],
  email_domain: ['emaildomain', 'domain', 'email', 'emailid'],
  phone: ['phone', 'phoneno', 'phonenumber', 'mobile', 'telephone', 'tel', 'contactno'],
  msme_category: ['msmecategory', 'msme', 'msmetype', 'udyamcategory'],
  credit_days: ['creditdays', 'paymentterms', 'creditperiod', 'terms'],
  tds_section: ['tdssection', 'tds', 'section', 'tdscode'],
  entity_type: ['entitytype', 'vendortype', 'constitution', 'entity'],
  lower_tds_cert_rate: ['lowertdscertrate', 'lowertdsrate', 'lowertdscertificaterate', 'tdscertrate', 'certrate'],
  ytd_purchases: ['ytdpurchases', 'ytd', 'ytdpurchase'],
  bank_verified_on: ['bankverifiedon', 'bankverified', 'bankverifieddate', 'bankverifiedat'],
  created_on: ['createdon', 'createddate', 'createdat', 'dateadded', 'erdat', 'onboardedon'],
  resident: ['resident', 'residentstatus', 'isresident'],
};

const LEDGER_SPEC: Spec = {
  vendor_id: ['vendorid', 'vendorcode', 'vendorno', 'lifnr', 'supplierid', 'suppliercode', 'partyid', 'partycode'],
  vendor_name: ['vendorname', 'partysname', 'partyname', 'name1', 'contact', 'vendor', 'supplier', 'suppliername', 'party', 'name'],
  doc_type: ['doctype', 'documenttype', 'type', 'vouchertype', 'vchtype', 'transactiontype', 'blart'],
  doc_no: ['docno', 'documentno', 'docnumber', 'documentnumber', 'invoiceno', 'invoicenumber', 'billno', 'bill', 'refno', 'num', 'xblnr', 'reference', 'voucherno', 'vchno'],
  doc_date: ['docdate', 'documentdate', 'date', 'billdate', 'invoicedate', 'bldat', 'voucherdate', 'transactiondate', 'postingdate'],
  ref_invoice: ['refinvoice', 'refinvoiceno', 'againstinvoice', 'againstref', 'referenceinvoice', 'originalinvoice', 'appliedto', 'invoiceref'],
  taxable_value: ['taxablevalue', 'taxable', 'basicamount', 'subtotal', 'netamount', 'taxableamount'],
  gst: ['gst', 'gstamount', 'tax', 'taxamount', 'totaltax', 'totalgst'],
  total: ['total', 'totalamount', 'amount', 'grossamount', 'invoiceamount', 'billamount', 'originalamount', 'wrbtr', 'amountinr'],
  open_balance: ['openbalance', 'pendingamount', 'balancedue', 'amountdue', 'outstanding', 'balance', 'openamount', 'pending'],
  status: ['status', 'billstatus'],
  acceptance_date: ['acceptancedate', 'dateofacceptance', 'acceptedon', 'deemedacceptance'],
};

// ---------- Reading tables ----------

interface Table {
  file: string; // relative to the case folder
  headers: string[];
  rows: string[][]; // data rows, aligned with headers
}

function cellText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return '';
    const d = new Date(v.getTime() + 30_000); // spreadsheet dates carry a few seconds of drift
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  return String(v).trim();
}

function toTable(file: string, aoa: unknown[][]): Table {
  const nonEmpty = aoa.filter((r) => r.some((c) => cellText(c) !== ''));
  const headerRow = nonEmpty[0] ?? [];
  const headers = headerRow.map(cellText);
  const rows = nonEmpty.slice(1).map((r) => headers.map((_, i) => cellText(r[i])));
  return { file, headers, rows };
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

const TABLE_EXT = /\.(csv|xlsx|xls)$/i;
const SCI_NOTATION = /^[+-]?\d+(\.\d+)?e[+-]?\d+$/i;

/** True when an account number shows the damage Excel does: scientific notation, or digits past the 15th zeroed. */
export function looksExcelRounded(raw: string): boolean {
  const t = raw.trim();
  if (SCI_NOTATION.test(t)) return true;
  const digits = t.replace(/[\s-]/g, '');
  return /^\d{16,}$/.test(digits) && /^0+$/.test(digits.slice(15));
}
const EXCEL_ROUNDED_MESSAGE = 'Account number looks rounded by Excel; re-export the column as text';

async function readTableFile(caseDir: string, file: string): Promise<{ table?: Table; error?: string }> {
  const full = path.join(caseDir, file);
  try {
    if (/\.csv$/i.test(file)) {
      let text = await fs.readFile(full, 'utf8');
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      const parsed = Papa.parse<string[]>(text, { header: false, skipEmptyLines: 'greedy' });
      return { table: toTable(file, parsed.data) };
    }
    const buf = await fs.readFile(full);
    const wb = XLSX.read(buf, { type: 'buffer', cellDates: true, cellNF: true });
    const sheetName = wb.SheetNames[0];
    const sheet = sheetName ? wb.Sheets[sheetName] : undefined;
    if (!sheet) return { error: `${file} has no sheets` };
    const aoa = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: '' });
    // A number cell formatted as scientific (5.01E+13) keeps its shown form, so the rounding is visible downstream.
    // General-format numbers are exact up to 15 digits, so they are left alone.
    const ref = sheet['!ref'];
    if (ref) {
      const range = XLSX.utils.decode_range(ref);
      for (let r = range.s.r; r <= range.e.r; r++) {
        for (let c = range.s.c; c <= range.e.c; c++) {
          const cell = sheet[XLSX.utils.encode_cell({ r, c })] as XLSX.CellObject | undefined;
          if (cell?.t === 'n' && typeof cell.z === 'string' && /e[+-]0/i.test(cell.z) && typeof cell.w === 'string' && SCI_NOTATION.test(cell.w.trim())) {
            const row = aoa[r - range.s.r];
            if (row) row[c - range.s.c] = cell.w.trim();
          }
        }
      }
    }
    return { table: toTable(file, aoa) };
  } catch (e) {
    return { error: `${file} could not be read: ${(e as Error).message}` };
  }
}

// ---------- Recognising the three tables ----------

type Kind = 'payment_run' | 'vendors' | 'ledger';
const KINDS: Kind[] = ['payment_run', 'vendors', 'ledger'];
const BANK = '*bank_code';

// Each group counts once when any of its fields is present.
const KIND_FIELDS: Record<Kind, { spec: Spec; groups: string[][] }> = {
  payment_run: {
    spec: PAYMENT_SPEC,
    groups: [['vendor_id', 'vendor_name'], ['invoice_refs'], ['amount'], ['currency'], ['account'], [BANK], ['mode'], ['bic'], ['form_15cacb_ref'], ['row_id']],
  },
  vendors: {
    spec: VENDOR_SPEC,
    groups: [['vendor_id'], ['name'], ['status'], ['gstin'], ['gst_status'], ['pan'], ['pan_status'], ['account'], [BANK], ['bic'], ['email_domain'], ['phone'],
      ['msme_category'], ['credit_days'], ['tds_section'], ['entity_type'], ['lower_tds_cert_rate'], ['ytd_purchases'], ['bank_verified_on'], ['created_on'], ['resident']],
  },
  ledger: {
    spec: LEDGER_SPEC,
    groups: [['vendor_id', 'vendor_name'], ['doc_type'], ['doc_no'], ['doc_date'], ['ref_invoice'], ['taxable_value'], ['gst'], ['total'], ['open_balance'], ['status'], ['acceptance_date']],
  },
};

function hasField(headers: Set<string>, spec: Spec, field: string): boolean {
  if (field === BANK) return BANK_CODE_COLUMNS.some((c) => headers.has(c));
  return [norm(field), ...(spec[field] ?? [])].some((a) => headers.has(a));
}

/** Names of the field groups a table's header row satisfies for one kind. */
function matchedFields(table: Table, kind: Kind): string[] {
  const headers = new Set(table.headers.map(norm).filter(Boolean));
  const { spec, groups } = KIND_FIELDS[kind];
  const out: string[] = [];
  for (const g of groups) {
    const hit = g.find((f) => hasField(headers, spec, f));
    if (hit) out.push(hit === BANK ? 'ifsc_or_iban' : hit);
  }
  return out;
}

/** The kind a file name points to: handles "Copy of payment_run (1).csv", "Vendors_Master.XLSX", "AP Ledger". */
export function kindFromFileName(file: string): Kind | undefined {
  const n = norm(path.basename(file).replace(/\.[^.]+$/, '').replace(/\(\d+\)|\bcopy of\b|\s-\s*copy\b/gi, ''));
  if (n.includes('paymentrun') || n.includes('payrun') || n.includes('paymentbatch')) return 'payment_run';
  if (n.includes('vendor') || n.includes('supplier') || n.includes('creditor')) return 'vendors';
  if (n.includes('ledger') || n.includes('billspayable') || n.includes('payables')) return 'ledger';
  if (n.includes('payment')) return 'payment_run';
  return undefined;
}

const isCleanName = (file: string, kind: Kind): boolean => norm(path.basename(file).replace(/\.[^.]+$/, '')).startsWith(norm(kind));

const MIN_CONTENT_SCORE = 3;

interface Picked {
  table?: Table;
  error?: string;
}

/** Finds payment_run, vendors and ledger among the table files in a folder, by header row first and file name second. */
async function pickTables(root: string, notes: string[]): Promise<Record<Kind, Picked>> {
  const names = (await fs.readdir(root, { withFileTypes: true }))
    .filter((e) => e.isFile() && TABLE_EXT.test(e.name) && !/^expected\b/i.test(e.name) && !e.name.startsWith('~$') && !e.name.startsWith('.'))
    .map((e) => e.name)
    .sort();
  const tables: Table[] = [];
  const unreadable: { file: string; error: string }[] = [];
  for (const f of names) {
    const r = await readTableFile(root, f);
    if (r.table) tables.push(r.table);
    else unreadable.push({ file: f, error: r.error ?? `${f} could not be read` });
  }

  // score[kind][i] = content score of table i for kind, plus a small file-name bonus (tie-break only)
  const content = tables.map((t) => Object.fromEntries(KINDS.map((k) => [k, matchedFields(t, k)])) as Record<Kind, string[]>);
  const bonus = (t: Table, k: Kind): number => (kindFromFileName(t.file) === k ? 0.5 + (isCleanName(t.file, k) ? 0.1 : 0) : 0);
  const score = (i: number, k: Kind): number => {
    const c = content[i]![k].length;
    return c >= MIN_CONTENT_SCORE ? c + bonus(tables[i]!, k) : -1;
  };

  let best: (number | undefined)[] = [undefined, undefined, undefined];
  let bestScore = -1;
  const walk = (ki: number, chosen: (number | undefined)[], used: Set<number>, sum: number): void => {
    if (ki === KINDS.length) {
      if (sum > bestScore) {
        bestScore = sum;
        best = chosen.slice();
      }
      return;
    }
    walk(ki + 1, [...chosen, undefined], used, sum);
    for (let i = 0; i < tables.length; i++) {
      const s = score(i, KINDS[ki]!);
      if (used.has(i) || s < 0) continue;
      walk(ki + 1, [...chosen, i], new Set([...used, i]), sum + s);
    }
  };
  walk(0, [], new Set(), 0);

  const result = {} as Record<Kind, Picked>;
  const used = new Set<number>();
  const how = new Map<number, string>();
  KINDS.forEach((k, ki) => {
    const i = best[ki];
    if (i === undefined) return;
    used.add(i);
    const t = tables[i]!;
    result[k] = { table: t };
    const hint = kindFromFileName(t.file);
    const nameNote = hint === k ? 'file name agrees' : hint ? `file name suggests ${hint}, header row decided` : 'file name not used';
    how.set(i, `${t.file}: read as ${k} from its header row (${content[i]![k].length} columns matched: ${content[i]![k].join(', ')}); ${nameNote}`);
  });
  // A kind with no convincing header row falls back to a file whose name points to it.
  for (const k of KINDS) {
    if (result[k]) continue;
    const i = tables.findIndex((t, idx) => !used.has(idx) && kindFromFileName(t.file) === k);
    if (i >= 0) {
      used.add(i);
      result[k] = { table: tables[i]! };
      how.set(i, `${tables[i]!.file}: read as ${k} from its file name only (header row matched ${content[i]![k].length} columns)`);
      continue;
    }
    const bad = unreadable.find((u) => kindFromFileName(u.file) === k);
    result[k] = { error: bad ? bad.error : `${k}.csv or ${k}.xlsx was not found` };
  }
  for (const [, msg] of [...how.entries()].sort((a, b) => a[0] - b[0])) notes.push(msg);
  tables.forEach((t, i) => {
    if (!used.has(i)) notes.push(`${t.file}: not used (no payment_run, vendors or ledger fits it)`);
  });
  return result;
}

class Mapper {
  private resolved = new Map<string, number | undefined>();
  private byNorm = new Map<string, number>();
  constructor(
    readonly table: Table,
    private spec: Spec,
    private notes: string[],
  ) {
    table.headers.forEach((h, i) => {
      const n = norm(h);
      if (n && !this.byNorm.has(n)) this.byNorm.set(n, i);
    });
  }
  /** Column index for a canonical field, or undefined. Records a note when an alias was used. */
  idx(field: string): number | undefined {
    if (this.resolved.has(field)) return this.resolved.get(field);
    let found: number | undefined;
    for (const a of [norm(field), ...(this.spec[field] ?? [])]) {
      const i = this.byNorm.get(a);
      if (i !== undefined) {
        found = i;
        break;
      }
    }
    this.resolved.set(field, found);
    if (found !== undefined) {
      const raw = this.table.headers[found] ?? '';
      if (norm(raw) !== norm(field)) this.notes.push(`${this.table.file}: column "${raw}" read as ${field}`);
    }
    return found;
  }
  get(row: string[], field: string): string {
    const i = this.idx(field);
    return i === undefined ? '' : (row[i] ?? '');
  }
  has(field: string): boolean {
    return this.idx(field) !== undefined;
  }
  /** Value of the first column whose normalised header is in `names`. */
  getAny(row: string[], names: string[]): string {
    for (const n of names) {
      const i = this.byNorm.get(n);
      if (i !== undefined) return row[i] ?? '';
    }
    return '';
  }
  hasAny(names: string[]): boolean {
    return names.some((n) => this.byNorm.has(n));
  }
}

const ROUTING_COLUMNS = ['routingnumber', 'routingno', 'routing', 'aba', 'abanumber', 'abaroutingnumber', 'sortcode'];
const BANK_CODE_COLUMNS = ['ifscoriban', 'ifsc', 'ifsccode', 'iban', 'beneficiaryifsc', 'beneficiaryifsccode', 'bankl', 'bankcode', ...ROUTING_COLUMNS];
const IFSC_LIKE = /^[A-Za-z]{4}0[A-Za-z0-9]{6}$/;

/** Bank code: a combined column, else an IFSC-shaped value, else the IBAN. Records the mapping note. */
function pickBankCode(m: Mapper, row: string[], notes: string[]): string {
  const combined = m.getAny(row, ['ifscoriban']).trim();
  if (combined) return combined;
  const ifsc = m.getAny(row, ['ifsc', 'ifsccode', 'beneficiaryifsc', 'beneficiaryifsccode', 'bankl', 'bankcode']).trim();
  const iban = m.getAny(row, ['iban']).trim();
  const routing = m.getAny(row, ROUTING_COLUMNS).trim();
  void notes;
  if (ifsc && IFSC_LIKE.test(ifsc)) return ifsc;
  if (iban) return iban;
  if (routing) return routing;
  return ifsc;
}

function noteBankColumns(m: Mapper, notes: string[]): void {
  const found = m.table.headers.filter((h) => BANK_CODE_COLUMNS.includes(norm(h)) && norm(h) !== 'ifscoriban');
  if (found.length) notes.push(`${m.table.file}: bank code read from ${found.map((h) => `"${h}"`).join(' / ')} as ifsc_or_iban`);
}

// ---------- Small value parsers ----------

const yes = (s: string): boolean | undefined => {
  const t = s.trim().toLowerCase();
  if (['y', 'yes', 'true', '1', 'resident', 'active'].includes(t)) return true;
  if (['n', 'no', 'false', '0', 'non-resident', 'nonresident', 'non resident'].includes(t)) return false;
  return undefined;
};

function parseCurrency(s: string): Currency | undefined {
  const t = s.trim().toUpperCase();
  if (t === 'INR' || t === '₹' || t === 'RS' || t === 'RUPEES') return 'INR';
  if (t === 'GBP' || t === '£') return 'GBP';
  if (t === 'EUR' || t === '€') return 'EUR';
  if (t === 'USD' || t === '$') return 'USD';
  return undefined;
}

function parseMode(s: string): PayMode | undefined {
  const t = s.trim().toUpperCase();
  return t === 'NEFT' || t === 'RTGS' || t === 'IMPS' || t === 'SWIFT' || t === 'ACH' || t === 'WIRE' ? t : undefined;
}

function splitRefs(s: string): string[] {
  return s.split(/[;|\n]/).map((x) => x.trim()).filter(Boolean);
}

interface SideProblem {
  vendorId: string;
  message: string;
  source: SourceRef;
}

// ---------- Policy ----------

function num(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const m = parseMoney(v);
    if (m !== undefined) return m / 100;
  }
  return undefined;
}

/** policy.yaml: money values are rupees (e.g. 1000000); keys may be snake_case or camelCase. */
function applyPolicyYaml(base: Policy, raw: unknown, problems: InputProblem[], file: string): Policy {
  const p: Policy = { ...base, accountDigits: { ...base.accountDigits }, tdsRates: { ...base.tdsRates }, countryPacks: [...base.countryPacks], currencyLimits: structuredClone(base.currencyLimits) };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return p;
  const o: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) o[norm(k)] = v;
  const money = (key: string): number | undefined => {
    const n = num(o[key]);
    return n === undefined ? undefined : Math.round(n * 100);
  };
  const int = (key: string): number | undefined => {
    const n = num(o[key]);
    return n === undefined ? undefined : Math.round(n);
  };
  const rd = o['rundate'];
  if (rd !== undefined) {
    const d = parseDate(rd instanceof Date ? rd.toISOString().slice(0, 10) : String(rd));
    if (d) p.runDate = d;
    else problems.push({ code: 'INPUT_UNCLEAR', scope: 'run', message: `policy run_date "${String(rd)}" is not a date`, source: { file, column: 'run_date' } });
  }
  const og = o['ourgstin'];
  if (typeof og === 'string' && og.trim()) p.ourGstin = og.trim().toUpperCase();
  const tol = o['amounttoleranceminor'] !== undefined ? int('amounttoleranceminor') : money('amounttolerance');
  if (tol !== undefined) p.amountToleranceMinor = tol;
  const HOME_CURRENCY: Record<string, Currency> = { GB: 'GBP', US: 'USD', EU: 'EUR' };
  const home = typeof o['homecountry'] === 'string' ? o['homecountry'].trim().toUpperCase() : undefined;
  const cp = o['countrypacks'];
  const packList = Array.isArray(cp) ? cp : typeof cp === 'string' ? cp.split(/[\s,;]+/) : undefined;
  if (home) {
    p.homeCountry = home;
    p.countryPacks = home === 'IN' ? ['IN'] : [];
  }
  if (packList) p.countryPacks = [...new Set(packList.map((x) => String(x).trim().toUpperCase()).filter(Boolean))];
  const fy = int('fiscalyearstartmonth');
  if (fy !== undefined && fy >= 1 && fy <= 12) p.fiscalYearStartMonth = fy;
  // A money limit is a number (the INR value, and the home currency's value when it is not IN) or a map of currency to number.
  const limit = (yamlKey: string, name: LimitName): void => {
    const raw = o[yamlKey];
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const per = (p.currencyLimits[name] ??= {});
      for (const [cur, val] of Object.entries(raw as Record<string, unknown>)) {
        const c = parseCurrency(cur);
        const n = num(val);
        if (!c || n === undefined) {
          problems.push({ code: 'INPUT_UNCLEAR', scope: 'run', message: `policy ${yamlKey}: "${cur}: ${String(val)}" is not a currency and amount`, source: { file, column: yamlKey } });
        } else if (c === 'INR') p[name] = Math.round(n * 100);
        else per[c] = Math.round(n * 100);
      }
      return;
    }
    const n = money(yamlKey);
    if (n === undefined) return;
    p[name] = n;
    const hc = HOME_CURRENCY[p.homeCountry];
    if (hc) (p.currencyLimits[name] ??= {})[hc] = n;
  };
  limit('dualapprovallimit', 'dualApprovalLimit');
  limit('newvendorlimit', 'newVendorLimit');
  limit('rtgsmin', 'rtgsMin');
  limit('impsmax', 'impsMax');
  const d2 = int('newvendordays');
  if (d2 !== undefined) p.newVendorDays = d2;
  const d6 = int('duplicatedatewindowdays');
  if (d6 !== undefined) p.duplicateDateWindowDays = d6;
  const d7 = int('msmeduesoondays');
  if (d7 !== undefined) p.msmeDueSoonDays = d7;
  const bt = o['buyerturnovergt10cr'];
  if (typeof bt === 'boolean') p.buyerTurnoverGt10Cr = bt;
  else if (typeof bt === 'string' && yes(bt) !== undefined) p.buyerTurnoverGt10Cr = yes(bt)!;
  const ad = o['accountdigits'];
  if (ad && typeof ad === 'object') {
    const a = ad as Record<string, unknown>;
    const mn = num(a['min']);
    const mx = num(a['max']);
    if (mn !== undefined) p.accountDigits.min = mn;
    if (mx !== undefined) p.accountDigits.max = mx;
  }
  const tr = o['tdsrates'];
  if (tr && typeof tr === 'object') {
    for (const [section, val] of Object.entries(tr as Record<string, unknown>)) {
      if (!val || typeof val !== 'object') continue;
      const v: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(val as Record<string, unknown>)) v[norm(k)] = x;
      const prev = p.tdsRates[section];
      const rateByEntity: Record<string, number> = { ...(prev?.rateByEntity ?? {}) } as Record<string, number>;
      const rbe = v['ratebyentity'];
      if (rbe && typeof rbe === 'object') {
        for (const [e, r] of Object.entries(rbe as Record<string, unknown>)) {
          const n = num(r);
          if (n !== undefined) rateByEntity[e] = n;
        }
      } else if (num(v['rate']) !== undefined) {
        rateByEntity['default'] = num(v['rate'])!;
      }
      const entry: Policy['tdsRates'][string] = {
        rateByEntity,
        newActRef: typeof v['newactref'] === 'string' ? v['newactref'] : (prev?.newActRef ?? 's.393 (see table)'),
      };
      const tb = num(v['thresholdperbill']);
      const tm = num(v['thresholdpermonth']);
      if (tb !== undefined) entry.thresholdPerBill = Math.round(tb * 100);
      else if (prev?.thresholdPerBill !== undefined) entry.thresholdPerBill = prev.thresholdPerBill;
      if (tm !== undefined) entry.thresholdPerMonth = Math.round(tm * 100);
      else if (prev?.thresholdPerMonth !== undefined) entry.thresholdPerMonth = prev.thresholdPerMonth;
      p.tdsRates[section] = entry;
    }
  }
  return p;
}

// ---------- Finding the case root (zip, wrapper folder) ----------

const RESERVED_DIRS = new Set(['inbox', 'invoices', 'statements']);

async function unzipBeside(zipPath: string, notes: string[]): Promise<string> {
  const dest = path.join(path.dirname(zipPath), `${path.basename(zipPath).replace(/\.zip$/i, '')}_unzipped`);
  const files = await extractZip(zipPath, dest);
  notes.push(`${path.basename(zipPath)}: unzipped ${files.length} files into ${path.basename(dest)}/`);
  return dest;
}

/** A zip path, or a folder that holds a zip or one wrapper folder, resolves to the folder with the tables in it. */
async function resolveRoot(input: string, notes: string[]): Promise<string> {
  let dir = input;
  if (/\.zip$/i.test(dir) && (await fs.stat(dir).catch(() => undefined))?.isFile()) dir = await unzipBeside(dir, notes);
  for (let depth = 0; depth < 4; depth++) {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return dir;
    }
    if (entries.some((e) => e.isFile() && TABLE_EXT.test(e.name) && !/^expected\b/i.test(e.name) && !e.name.startsWith('~$') && !e.name.startsWith('.'))) return dir;
    const zip = entries.filter((e) => e.isFile() && /\.zip$/i.test(e.name)).map((e) => e.name).sort()[0];
    if (zip) {
      dir = await unzipBeside(path.join(dir, zip), notes);
      continue;
    }
    const subs = entries.filter((e) => e.isDirectory() && !RESERVED_DIRS.has(e.name.toLowerCase()) && !e.name.startsWith('.') && e.name !== '__MACOSX');
    if (subs.length !== 1) return dir;
    dir = path.join(dir, subs[0]!.name);
    notes.push(`${subs[0]!.name}/: used as the case folder`);
  }
  return dir;
}

// ---------- loadCase ----------

export async function loadCase(givenDir: string, opts?: { policyOverrides?: Partial<Policy> }): Promise<CaseInput> {
  const problems: InputProblem[] = [];
  const notes: string[] = [];
  const side: SideProblem[] = [];
  const runProblem = (message: string, file: string, column?: string) =>
    problems.push({ code: 'INPUT_UNCLEAR', scope: 'run', message, source: column ? { file, column } : { file } });

  let caseDir = givenDir;
  try {
    caseDir = await resolveRoot(givenDir, notes);
  } catch (e) {
    runProblem(`${path.basename(givenDir)} could not be unpacked: ${e instanceof ZipError ? e.message : (e as Error).message}`, path.basename(givenDir));
  }
  const picked = await pickTables(caseDir, notes).catch((): Record<'payment_run' | 'vendors' | 'ledger', { table?: Table; error?: string }> => ({
    payment_run: { error: 'payment_run file was not found' },
    vendors: { error: 'vendors file was not found' },
    ledger: { error: 'ledger file was not found' },
  }));

  // policy
  let policy = defaultPolicy();
  const policyName = ['policy.yaml', 'policy.yml'].find((n) => existsSync(path.join(caseDir, n))) ?? 'policy.yaml';
  const policyPath = path.join(caseDir, policyName);
  if (await exists(policyPath)) {
    try {
      const parsed = parseYaml(await fs.readFile(policyPath, 'utf8'));
      policy = applyPolicyYaml(policy, parsed, problems, policyName);
    } catch (e) {
      runProblem(`${policyName} could not be read: ${(e as Error).message}`, policyName);
    }
  }
  if (opts?.policyOverrides) policy = { ...policy, ...opts.policyOverrides };

  // vendors
  const vendors: Vendor[] = [];
  const nameToId = new Map<string, string>();
  const vres = picked.vendors;
  if (!vres.table) runProblem(vres.error ?? 'vendors file missing', 'vendors');
  else {
    const t = vres.table;
    const m = new Mapper(t, VENDOR_SPEC, notes);
    noteBankColumns(m, notes);
    if (!m.has('vendor_id') && !m.has('name')) runProblem('vendors file has no column that can be read as vendor_id', t.file, 'vendor_id');
    if (!m.has('name')) runProblem('vendors file has no column that can be read as name', t.file, 'name');
    if (!m.has('account')) runProblem('vendors file has no column that can be read as account', t.file, 'account');
    if (!m.hasAny(BANK_CODE_COLUMNS)) runProblem('vendors file has no column that can be read as ifsc_or_iban', t.file, 'ifsc_or_iban');
    if (!m.has('vendor_id') && m.has('name')) notes.push(`${t.file}: no vendor id column, vendor name used as the id`);
    t.rows.forEach((row, i) => {
      const rowNo = i + 1;
      const src = (column?: string): SourceRef => (column ? { file: t.file, row: rowNo, column } : { file: t.file, row: rowNo });
      const name = m.get(row, 'name').trim();
      const vendorId = m.get(row, 'vendor_id').trim() || name;
      if (!vendorId) return;
      const bad = (column: string, value: string) =>
        side.push({ vendorId, message: `vendors row ${rowNo}: "${value}" is not a valid ${column}`, source: src(column) });

      let status: VendorStatus = 'active';
      const st = m.get(row, 'status').trim().toLowerCase();
      if (st) {
        if (['active', 'y', 'yes', 'true'].includes(st)) status = 'active';
        else if (['inactive', 'n', 'no', 'false', 'dormant'].includes(st)) status = 'inactive';
        else if (['blocked', 'blacklisted', 'frozen'].includes(st)) status = 'blocked';
        else bad('status', st);
      }
      const gstinRaw = m.get(row, 'gstin').trim().toUpperCase();
      const gstStRaw = m.get(row, 'gst_status').trim().toLowerCase();
      let gstStatus: GstStatus | undefined;
      if (gstStRaw) {
        if (['active', 'cancelled', 'canceled', 'suspended'].includes(gstStRaw)) gstStatus = (gstStRaw === 'canceled' ? 'cancelled' : gstStRaw) as GstStatus;
        else bad('gst_status', gstStRaw);
      }
      const pan = m.get(row, 'pan').trim().toUpperCase();
      const panStRaw = m.get(row, 'pan_status').trim().toLowerCase();
      let panStatus: PanStatus = pan ? 'operative' : 'none';
      if (panStRaw) {
        if (panStRaw === 'operative' || panStRaw === 'inoperative' || panStRaw === 'none') panStatus = panStRaw;
        else bad('pan_status', panStRaw);
      }
      const msmeRaw = m.get(row, 'msme_category').trim().toLowerCase();
      let msmeCategory: MsmeCategory = 'none';
      if (msmeRaw) {
        if (['micro', 'small', 'medium', 'none'].includes(msmeRaw)) msmeCategory = msmeRaw as MsmeCategory;
        else if (['n', 'no', 'na', 'n/a', '-'].includes(msmeRaw)) msmeCategory = 'none';
        else bad('msme_category', msmeRaw);
      }
      const creditRaw = m.get(row, 'credit_days').trim();
      let creditDays: number | undefined;
      if (creditRaw) {
        const mm = /(\d+)/.exec(creditRaw);
        if (mm) creditDays = Number(mm[1]);
        else bad('credit_days', creditRaw);
      }
      const tdsRaw = m.get(row, 'tds_section').trim().toUpperCase().replace(/\s+/g, '');
      const entRaw = m.get(row, 'entity_type').trim().toLowerCase();
      let entityType: EntityType | undefined;
      if (entRaw) {
        if (['individual', 'huf', 'company', 'firm', 'other'].includes(entRaw)) entityType = entRaw as EntityType;
        else if (['proprietor', 'proprietorship', 'person'].includes(entRaw)) entityType = 'individual';
        else if (['partnership', 'llp'].includes(entRaw)) entityType = 'firm';
        else bad('entity_type', entRaw);
      }
      const lowRaw = m.get(row, 'lower_tds_cert_rate').trim().replace('%', '');
      let lowerTdsCertRate: number | undefined;
      if (lowRaw) {
        const n = Number(lowRaw);
        if (Number.isFinite(n)) lowerTdsCertRate = n;
        else bad('lower_tds_cert_rate', lowRaw);
      }
      const ytdRaw = m.get(row, 'ytd_purchases').trim();
      let ytdPurchases: number | undefined;
      if (ytdRaw) {
        ytdPurchases = parseMoney(ytdRaw);
        if (ytdPurchases === undefined) bad('ytd_purchases', ytdRaw);
      }
      const bvRaw = m.get(row, 'bank_verified_on').trim();
      let bankVerifiedOn: string | undefined;
      if (bvRaw && !['n', 'no', 'never', '-'].includes(bvRaw.toLowerCase())) {
        bankVerifiedOn = parseDate(bvRaw);
        if (!bankVerifiedOn) bad('bank_verified_on', bvRaw);
      }
      const coRaw = m.get(row, 'created_on').trim();
      let createdOn: string | undefined;
      if (coRaw) {
        createdOn = parseDate(coRaw);
        if (!createdOn) bad('created_on', coRaw);
      }
      const resRaw = m.get(row, 'resident').trim();
      let resident = true;
      if (resRaw) {
        const r = yes(resRaw);
        if (r === undefined) bad('resident', resRaw);
        else resident = r;
      }
      const emailRaw = m.get(row, 'email_domain').trim().toLowerCase();
      const emailDomain = emailRaw ? (emailRaw.includes('@') ? emailRaw.split('@').pop() : emailRaw) : undefined;
      const bic = m.get(row, 'bic').trim().toUpperCase();
      const phone = m.get(row, 'phone').trim();
      if (looksExcelRounded(m.get(row, 'account'))) {
        side.push({ vendorId, message: `vendors row ${rowNo}: ${EXCEL_ROUNDED_MESSAGE}`, source: src('account') });
      }
      const v: Vendor = {
        vendorId,
        name: name || vendorId,
        status,
        panStatus,
        account: m.get(row, 'account').trim(),
        ifscOrIban: pickBankCode(m, row, notes).trim().toUpperCase(),
        msmeCategory,
        resident,
        source: src(),
      };
      if (gstinRaw) v.gstin = gstinRaw;
      if (gstStatus) v.gstStatus = gstStatus;
      if (pan) v.pan = pan;
      if (bic) v.bic = bic;
      if (emailDomain) v.emailDomain = emailDomain;
      if (phone) v.phone = phone;
      if (creditDays !== undefined) v.creditDays = creditDays;
      if (tdsRaw) v.tdsSection = tdsRaw;
      if (entityType) v.entityType = entityType;
      if (lowerTdsCertRate !== undefined) v.lowerTdsCertRate = lowerTdsCertRate;
      if (ytdPurchases !== undefined) v.ytdPurchases = ytdPurchases;
      if (bankVerifiedOn) v.bankVerifiedOn = bankVerifiedOn;
      if (createdOn) v.createdOn = createdOn;
      vendors.push(v);
      if (name) nameToId.set(norm(name), vendorId);
    });
  }
  const resolveVendor = (idCell: string, nameCell: string): string => {
    const id = idCell.trim();
    if (id) return vendors.some((v) => v.vendorId === id) ? id : (nameToId.get(norm(id)) ?? id);
    return nameToId.get(norm(nameCell)) ?? nameCell.trim();
  };

  // ledger
  const ledger: LedgerEntry[] = [];
  const lres = picked.ledger;
  if (!lres.table) runProblem(lres.error ?? 'ledger file missing', 'ledger');
  else {
    const t = lres.table;
    const m = new Mapper(t, LEDGER_SPEC, notes);
    if (!m.has('vendor_id') && !m.has('vendor_name')) runProblem('ledger file has no column that can be read as vendor_id', t.file, 'vendor_id');
    if (!m.has('doc_no')) runProblem('ledger file has no column that can be read as doc_no', t.file, 'doc_no');
    if (!m.has('doc_date')) runProblem('ledger file has no column that can be read as doc_date', t.file, 'doc_date');
    if (!m.has('open_balance') && !m.has('total')) runProblem('ledger file has no column that can be read as open_balance or total', t.file, 'open_balance');
    if (!m.has('doc_type')) notes.push(`${t.file}: no doc_type column, every row is read as an invoice (INV)`);
    t.rows.forEach((row, i) => {
      const rowNo = i + 1;
      const src = (column?: string): SourceRef => (column ? { file: t.file, row: rowNo, column } : { file: t.file, row: rowNo });
      const vendorId = resolveVendor(m.get(row, 'vendor_id'), m.get(row, 'vendor_name'));
      const docNo = m.get(row, 'doc_no').trim();
      if (!vendorId && !docNo) return;
      const bad = (column: string, value: string) =>
        side.push({ vendorId, message: `ledger row ${rowNo}: "${value}" is not a valid ${column}`, source: src(column) });
      let docType: LedgerDocType = 'INV';
      const dt = m.get(row, 'doc_type').trim().toLowerCase();
      if (dt) {
        if (/^(inv|invoice|bill|purchase|purchase invoice|vendor bill)$/.test(dt)) docType = 'INV';
        else if (/^(cn|credit note|creditnote|vendor credit|purchase return)$/.test(dt)) docType = 'CN';
        else if (/^(dn|debit note|debitnote)$/.test(dt)) docType = 'DN';
        else if (/^(pmt|payment|paid|payment made)$/.test(dt)) docType = 'PMT';
        else if (/^(tds|tds payable|tds deducted)$/.test(dt)) docType = 'TDS';
        else bad('doc_type', dt);
      }
      const dateRaw = m.get(row, 'doc_date').trim();
      let docDate = parseDate(dateRaw);
      if (!docDate) {
        bad('doc_date', dateRaw);
        docDate = '1970-01-01';
      }
      const money = (field: string): number | undefined => {
        const raw = m.get(row, field).trim();
        if (!raw) return undefined;
        const v = parseMoney(raw);
        if (v === undefined) {
          bad(field, raw);
          return 0;
        }
        return v;
      };
      const taxableRaw = money('taxable_value');
      const gstRaw = money('gst');
      let total = money('total');
      let openBalance = money('open_balance');
      if (total === undefined) total = openBalance ?? (taxableRaw ?? 0) + (gstRaw ?? 0);
      const gst = gstRaw ?? 0;
      const taxableValue = taxableRaw ?? total - gst;
      const stRaw = m.get(row, 'status').trim().toLowerCase();
      let status: LedgerStatus | undefined;
      if (stRaw) {
        if (['open', 'pending', 'unpaid', 'outstanding', 'partially paid', 'partial', 'overdue'].includes(stRaw)) status = 'open';
        else if (['paid', 'settled', 'cleared', 'closed'].includes(stRaw)) status = 'paid';
        else if (['cancelled', 'canceled', 'void', 'voided', 'reversed'].includes(stRaw)) status = 'cancelled';
        else if (['disputed', 'dispute', 'on hold', 'query'].includes(stRaw)) status = 'disputed';
        else if (['accepted', 'approved', 'confirmed'].includes(stRaw)) status = 'accepted';
        else bad('status', stRaw);
      }
      if (openBalance === undefined) openBalance = status === 'paid' || status === 'cancelled' ? 0 : total;
      if (!status) status = openBalance === 0 && total !== 0 ? 'paid' : 'open';
      const e: LedgerEntry = { vendorId, docType, docNo, docDate, taxableValue, gst, total, openBalance, status, source: src() };
      const ref = m.get(row, 'ref_invoice').trim();
      if (ref) e.refInvoice = ref;
      const accRaw = m.get(row, 'acceptance_date').trim();
      if (accRaw) {
        const ad = parseDate(accRaw);
        if (ad) e.acceptanceDate = ad;
        else bad('acceptance_date', accRaw);
      }
      ledger.push(e);
    });
  }

  // payment run
  const payments: PaymentRow[] = [];
  let controlTotal: ControlTotal | undefined;
  const pres = picked.payment_run;
  if (!pres.table) runProblem(pres.error ?? 'payment_run file missing', 'payment_run');
  else {
    const t = pres.table;
    const m = new Mapper(t, PAYMENT_SPEC, notes);
    noteBankColumns(m, notes);
    const missing: string[] = [];
    if (!m.has('vendor_id') && !m.has('vendor_name')) missing.push('vendor_id');
    for (const req of ['invoice_refs', 'amount', 'account']) if (!m.has(req)) missing.push(req);
    if (!m.hasAny(BANK_CODE_COLUMNS)) missing.push('ifsc_or_iban');
    for (const c of missing) runProblem(`payment_run file has no column that can be read as ${c}`, t.file, c);
    if (!m.has('currency')) notes.push(`${t.file}: no currency column, amounts are read as INR`);
    if (!m.has('mode')) notes.push(`${t.file}: no mode column, INR payments are read as NEFT and USD payments as ACH`);
    const amountHeader = m.has('amount') ? norm(t.headers[m.idx('amount')!] ?? '') : '';
    const headerCurrency: Currency | undefined = amountHeader.endsWith('gbp') ? 'GBP' : amountHeader.endsWith('eur') ? 'EUR' : amountHeader.endsWith('usd') ? 'USD' : undefined;
    let seq = 0;
    for (let i = 0; i < t.rows.length; i++) {
      const row = t.rows[i]!;
      const rowNo = i + 1;
      const src = (column?: string): SourceRef => (column ? { file: t.file, row: rowNo, column } : { file: t.file, row: rowNo });
      const vendorId = resolveVendor(m.get(row, 'vendor_id'), m.get(row, 'vendor_name'));
      if (/^total$/i.test(vendorId) || /^total$/i.test(m.get(row, 'vendor_name').trim())) {
        const amt = parseMoney(m.get(row, 'amount'));
        if (amt === undefined) {
          runProblem(`payment_run TOTAL row has an unreadable amount "${m.get(row, 'amount')}"`, t.file, 'amount');
          continue;
        }
        let count: number | undefined;
        for (const c of [m.get(row, 'row_id'), m.get(row, 'count'), m.get(row, 'invoice_refs')]) {
          if (/^\d+$/.test(c.trim())) {
            count = Number(c.trim());
            break;
          }
        }
        if (count === undefined) notes.push(`${t.file}: TOTAL row has no count, the number of payment rows is used`);
        controlTotal = { amount: amt, count: count ?? -1, source: src('amount') };
        continue;
      }
      seq++;
      const idRaw = m.get(row, 'row_id').trim();
      const rowId = /^\d+$/.test(idRaw) ? Number(idRaw) : seq;
      const rowBad = (column: string, value: string) =>
        problems.push({ code: 'INPUT_UNCLEAR', scope: 'row', rowId, message: `payment_run row ${rowNo}: "${value}" is not a valid ${column}`, source: src(column) });
      let currency: Currency = headerCurrency ?? 'INR';
      const curRaw = m.get(row, 'currency').trim();
      if (curRaw) {
        const c = parseCurrency(curRaw);
        if (c) currency = c;
        else rowBad('currency', curRaw);
      }
      let amount = 0;
      if (m.has('amount')) {
        const amtRaw = m.get(row, 'amount').trim();
        const a = parseMoney(amtRaw, currency);
        if (a === undefined) rowBad('amount', amtRaw);
        else amount = a;
      }
      const modeRaw = m.get(row, 'mode').trim();
      let mode: PayMode = currency === 'INR' ? 'NEFT' : currency === 'USD' ? 'ACH' : 'SWIFT';
      if (modeRaw) {
        const md = parseMode(modeRaw);
        if (md) mode = md;
        else rowBad('mode', modeRaw);
      }
      if ((m.has('vendor_id') || m.has('vendor_name')) && !vendorId) rowBad('vendor_id', '');
      if (looksExcelRounded(m.get(row, 'account'))) {
        problems.push({ code: 'INPUT_UNCLEAR', scope: 'row', rowId, message: `payment_run row ${rowNo}: ${EXCEL_ROUNDED_MESSAGE}`, source: src('account') });
      }
      const p: PaymentRow = {
        rowId,
        vendorId,
        invoiceRefs: splitRefs(m.get(row, 'invoice_refs')),
        amount,
        currency,
        account: m.get(row, 'account').trim(),
        ifscOrIban: pickBankCode(m, row, notes).trim().toUpperCase(),
        mode,
        source: src(),
      };
      const bic = m.get(row, 'bic').trim().toUpperCase();
      if (bic) p.bic = bic;
      const f = m.get(row, 'form_15cacb_ref').trim();
      if (f) p.form15CaCbRef = f;
      payments.push(p);
    }
  }

  // side problems from vendors/ledger become row problems on the affected payments
  for (const sp of side) {
    const affected = payments.filter((p) => p.vendorId === sp.vendorId);
    if (affected.length === 0) {
      problems.push({ code: 'INPUT_UNCLEAR', scope: 'row', message: sp.message, source: sp.source });
    } else {
      for (const p of affected) problems.push({ code: 'INPUT_UNCLEAR', scope: 'row', rowId: p.rowId, message: sp.message, source: sp.source });
    }
  }

  // inbox
  const inbox: InboxMessage[] = [];
  const inboxDir = path.join(caseDir, 'inbox');
  if (await exists(inboxDir)) {
    const names = (await fs.readdir(inboxDir)).filter((n) => /\.(eml|txt)$/i.test(n)).sort();
    if (names.length) {
      let parseEml: ((p: string, d: string) => Promise<InboxMessage>) | undefined;
      try {
        // Loaded on demand: @paylock/docs also imports from this package.
        parseEml = (await import('@paylock/docs')).parseEml;
      } catch (e) {
        runProblem(`inbox could not be read: ${(e as Error).message}`, 'inbox');
      }
      if (parseEml) {
        for (const n of names) {
          try {
            const msg = await parseEml(path.join(inboxDir, n), caseDir);
            inbox.push(msg);
            const gaps = [!msg.from && 'From', !msg.date && 'Date', !msg.subject && 'Subject'].filter(Boolean);
            if (gaps.length) runProblem(`inbox/${n} has no ${gaps.join(', ')} line`, `inbox/${n}`);
          } catch (e) {
            runProblem(`inbox/${n} could not be read: ${(e as Error).message}`, `inbox/${n}`);
          }
        }
      }
    }
  }

  // documents
  const documents: string[] = [];
  for (const sub of ['invoices', 'statements']) {
    const dir = path.join(caseDir, sub);
    if (!(await exists(dir))) continue;
    try {
      const entries = await fs.readdir(dir, { recursive: true, withFileTypes: true });
      for (const e of entries) {
        if (!e.isFile()) continue;
        documents.push(path.relative(caseDir, path.join(e.parentPath, e.name)).split(path.sep).join('/'));
      }
    } catch (e) {
      runProblem(`${sub}/ could not be listed: ${(e as Error).message}`, sub);
    }
  }
  documents.sort();

  const input: CaseInput = { caseDir, payments, vendors, ledger, inbox, documents, policy, mappingNotes: notes, inputProblems: problems };
  if (controlTotal) {
    if (controlTotal.count < 0) controlTotal.count = payments.length;
    input.controlTotal = controlTotal;
  }
  return input;
}
