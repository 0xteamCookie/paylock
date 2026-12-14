// Xero records -> the three tables loadCase reads (payment_run.csv, vendors.csv, ledger.csv) plus policy.yaml.
// Pure: no network, no clock. The sync step fetches, this file maps.
import { parseBankDetails, toBankColumns, type ParsedBank } from './bankDetails.js';
import { SUPPORTED_CURRENCIES } from './config.js';

export interface XContact {
  ContactID: string;
  Name?: string;
  EmailAddress?: string;
  ContactStatus?: string;
  AccountNumber?: string;
  BankAccountDetails?: string;
  Phones?: { PhoneType?: string; PhoneNumber?: string; PhoneAreaCode?: string; PhoneCountryCode?: string }[];
  PaymentTerms?: { Bills?: { Day?: number; Type?: string } };
}

export interface XInvoice {
  InvoiceID: string;
  InvoiceNumber?: string;
  Reference?: string;
  Type?: string;
  Status?: string;
  Contact?: { ContactID: string; Name?: string };
  Date?: string;
  DateString?: string;
  DueDate?: string;
  DueDateString?: string;
  Total?: number;
  AmountDue?: number;
  AmountPaid?: number;
  CurrencyCode?: string;
  HasAttachments?: boolean;
}

export interface XPayment {
  PaymentID: string;
  Date?: string;
  DateString?: string;
  Amount?: number;
  Reference?: string;
  Status?: string;
  Invoice?: { InvoiceID?: string; InvoiceNumber?: string; Contact?: { ContactID: string; Name?: string } };
}

export interface XCreditNote {
  CreditNoteID: string;
  CreditNoteNumber?: string;
  Reference?: string;
  Status?: string;
  Contact?: { ContactID: string; Name?: string };
  Date?: string;
  DateString?: string;
  Total?: number;
  RemainingCredit?: number;
  Allocations?: { Invoice?: { InvoiceNumber?: string }; Amount?: number }[];
}

export interface MasterEntry {
  bank: string;
  verifiedOn?: string;
}

export interface CaseSettings {
  homeCountry: string;
  newVendorDays: number;
  newVendorLimit: Record<string, number>;
  runDate: string;
}

export interface BuildInput {
  openBills: XInvoice[];
  paidBills: XInvoice[];
  payments: XPayment[];
  creditNotes: XCreditNote[];
  contacts: XContact[];
  /** Bank details Paylock has on record per ContactID. Missing means never recorded. */
  master: Record<string, MasterEntry>;
  settings: CaseSettings;
}

export interface SourceRow {
  rowId: number;
  invoiceId: string;
  invoiceNumber: string;
  contactId: string;
  vendorId: string;
  currency: string;
  amount: number;
  total: number;
}

export interface BuiltCase {
  files: Record<'payment_run.csv' | 'vendors.csv' | 'ledger.csv' | 'policy.yaml', string>;
  rows: SourceRow[];
  vendorCount: number;
  skipped: { invoiceNumber: string; reason: string }[];
}

const PAY_HEADER = ['row_id', 'vendor_id', 'invoice_refs', 'amount', 'currency', 'account', 'ifsc_or_iban', 'bic', 'mode', 'form_15cacb_ref'];
const VENDOR_HEADER = [
  'vendor_id', 'name', 'status', 'gstin', 'gst_status', 'pan', 'pan_status', 'account', 'ifsc_or_iban', 'bic', 'email_domain', 'phone',
  'msme_category', 'credit_days', 'tds_section', 'entity_type', 'lower_tds_cert_rate', 'ytd_purchases', 'bank_verified_on', 'created_on',
];
const LEDGER_HEADER = ['vendor_id', 'doc_type', 'doc_no', 'doc_date', 'ref_invoice', 'taxable_value', 'gst', 'total', 'open_balance', 'status', 'acceptance_date'];

export function vendorIdOf(contactId: string): string {
  return `XR${contactId.replace(/-/g, '').slice(0, 6).toUpperCase()}`;
}

/** Xero dates arrive as "2026-11-11T00:00:00" or "/Date(1700000000000+0000)/". Returns YYYY-MM-DD or ''. */
export function xeroDate(v: string | undefined): string {
  if (!v) return '';
  const ms = /\/Date\((-?\d+)/.exec(v);
  if (ms) return new Date(Number(ms[1])).toISOString().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : '';
}

const money = (n: number | undefined): string => (Math.round((n ?? 0) * 100) / 100).toFixed(2);

function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function toCsv(header: string[], rows: (string | number)[][]): string {
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
}

function phoneOf(c: XContact): string {
  const p = c.Phones?.find((x) => x.PhoneType === 'DEFAULT' && x.PhoneNumber) ?? c.Phones?.find((x) => x.PhoneNumber);
  if (!p) return '';
  const cc = p.PhoneCountryCode ? `+${p.PhoneCountryCode.replace(/^\+/, '')} ` : '';
  return `${cc}${p.PhoneAreaCode ? `${p.PhoneAreaCode} ` : ''}${p.PhoneNumber ?? ''}`.trim();
}

function creditDays(c: XContact): number {
  const t = c.PaymentTerms?.Bills;
  return t?.Type === 'DAYSAFTERBILLDATE' && t.Day ? t.Day : 30;
}

function docDate(x: { Date?: string; DateString?: string }): string {
  return xeroDate(x.DateString ?? x.Date);
}

export function buildCase(input: BuildInput): BuiltCase {
  const { settings } = input;
  const contacts = new Map(input.contacts.map((c) => [c.ContactID, c]));
  const skipped: BuiltCase['skipped'] = [];

  const bills = input.openBills
    .filter((b) => {
      const num = b.InvoiceNumber ?? b.InvoiceID;
      if (!b.Contact?.ContactID) return skipped.push({ invoiceNumber: num, reason: 'no supplier on the bill' }), false;
      const cur = b.CurrencyCode ?? 'GBP';
      if (!(SUPPORTED_CURRENCIES as readonly string[]).includes(cur)) return skipped.push({ invoiceNumber: num, reason: `currency ${cur} is not supported` }), false;
      if (!((b.AmountDue ?? 0) > 0)) return skipped.push({ invoiceNumber: num, reason: 'nothing is due' }), false;
      return true;
    })
    .sort((a, b) => (xeroDate(a.DueDateString ?? a.DueDate) + (a.InvoiceNumber ?? '')).localeCompare(xeroDate(b.DueDateString ?? b.DueDate) + (b.InvoiceNumber ?? '')));

  const bankOf = (contactId: string, current: string): ParsedBank => parseBankDetails(input.master[contactId]?.bank ?? current);

  const rows: SourceRow[] = [];
  const payCsv: (string | number)[][] = [];
  bills.forEach((b, i) => {
    const cid = b.Contact!.ContactID;
    const bank = toBankColumns(parseBankDetails(contacts.get(cid)?.BankAccountDetails));
    const cur = b.CurrencyCode ?? 'GBP';
    const rowId = i + 1;
    const num = b.InvoiceNumber ?? b.InvoiceID;
    rows.push({ rowId, invoiceId: b.InvoiceID, invoiceNumber: num, contactId: cid, vendorId: vendorIdOf(cid), currency: cur, amount: b.AmountDue ?? 0, total: b.Total ?? 0 });
    payCsv.push([rowId, vendorIdOf(cid), num, money(b.AmountDue), cur, bank.account, bank.ifscOrIban, bank.bic, bank.mode, '']);
  });

  // Ledger: open bills, paid bills with their payments, and credit notes. Also finds each supplier's first document date.
  const ledger: { vendor: string; type: string; no: string; date: string; ref: string; total: number; open: number; status: string }[] = [];
  const firstSeen = new Map<string, string>();
  const seen = (cid: string, date: string) => {
    if (date && (!firstSeen.has(cid) || date < firstSeen.get(cid)!)) firstSeen.set(cid, date);
  };
  const involved = new Set<string>();
  for (const b of input.openBills) {
    const cid = b.Contact?.ContactID;
    if (!cid) continue;
    involved.add(cid);
    seen(cid, docDate(b));
    ledger.push({ vendor: vendorIdOf(cid), type: 'INV', no: b.InvoiceNumber ?? b.InvoiceID, date: docDate(b), ref: '', total: b.Total ?? 0, open: b.AmountDue ?? 0, status: 'open' });
  }
  const paidById = new Map<string, XInvoice>();
  for (const b of input.paidBills) {
    const cid = b.Contact?.ContactID;
    if (!cid) continue;
    paidById.set(b.InvoiceID, b);
    involved.add(cid);
    seen(cid, docDate(b));
    ledger.push({ vendor: vendorIdOf(cid), type: 'INV', no: b.InvoiceNumber ?? b.InvoiceID, date: docDate(b), ref: '', total: b.Total ?? 0, open: 0, status: 'paid' });
  }
  for (const p of input.payments) {
    if (p.Status && p.Status !== 'AUTHORISED') continue;
    const cid = p.Invoice?.Contact?.ContactID ?? paidById.get(p.Invoice?.InvoiceID ?? '')?.Contact?.ContactID;
    if (!cid) continue;
    involved.add(cid);
    seen(cid, docDate(p));
    ledger.push({ vendor: vendorIdOf(cid), type: 'PMT', no: p.Reference || `PMT-${p.PaymentID.slice(0, 8).toUpperCase()}`, date: docDate(p), ref: p.Invoice?.InvoiceNumber ?? '', total: p.Amount ?? 0, open: 0, status: 'paid' });
  }
  for (const c of input.creditNotes) {
    const cid = c.Contact?.ContactID;
    if (!cid || c.Status === 'VOIDED' || c.Status === 'DELETED') continue;
    involved.add(cid);
    seen(cid, docDate(c));
    const ref = c.Allocations?.find((a) => a.Invoice?.InvoiceNumber)?.Invoice?.InvoiceNumber ?? c.Reference ?? '';
    ledger.push({ vendor: vendorIdOf(cid), type: 'CN', no: c.CreditNoteNumber ?? c.CreditNoteID, date: docDate(c), ref, total: c.Total ?? 0, open: c.RemainingCredit ?? c.Total ?? 0, status: 'accepted' });
  }
  for (const r of rows) involved.add(r.contactId);
  ledger.sort((a, b) => a.vendor.localeCompare(b.vendor) || a.date.localeCompare(b.date) || a.type.localeCompare(b.type) || a.no.localeCompare(b.no));

  const vendorRows = [...involved]
    .map((cid) => {
      const c = contacts.get(cid);
      const name = c?.Name ?? input.openBills.concat(input.paidBills).find((b) => b.Contact?.ContactID === cid)?.Contact?.Name ?? cid;
      const bank = toBankColumns(bankOf(cid, c?.BankAccountDetails ?? ''));
      const email = (c?.EmailAddress ?? '').split('@').pop()?.toLowerCase() ?? '';
      return [
        vendorIdOf(cid), name, c?.ContactStatus && c.ContactStatus !== 'ACTIVE' ? 'inactive' : 'active', '', '', '', 'none',
        bank.account, bank.ifscOrIban, bank.bic, email, c ? phoneOf(c) : '', 'none', c ? creditDays(c) : 30, 'NONE', 'company', '', '',
        input.master[cid]?.verifiedOn ?? '', firstSeen.get(cid) ?? '',
      ] as (string | number)[];
    })
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));

  const limits = Object.entries(settings.newVendorLimit).map(([k, v]) => `  ${k}: ${v}`).join('\n');
  const policy = [
    '# Written by the Xero sync from the workspace settings.',
    `home_country: ${settings.homeCountry}`,
    `run_date: "${settings.runDate}"`,
    `new_vendor_days: ${settings.newVendorDays}`,
    'new_vendor_limit:',
    limits,
    '',
  ].join('\n');

  return {
    files: {
      'payment_run.csv': toCsv(PAY_HEADER, payCsv),
      'vendors.csv': toCsv(VENDOR_HEADER, vendorRows),
      'ledger.csv': toCsv(LEDGER_HEADER, ledger.map((l) => [l.vendor, l.type, l.no, l.date, l.ref, money(l.total), '0.00', money(l.total), money(l.open), l.status, ''])),
      'policy.yaml': policy,
    },
    rows,
    vendorCount: vendorRows.length,
    skipped,
  };
}
