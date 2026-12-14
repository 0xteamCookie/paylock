import type { Ccy, Money } from './types';

export const CURRENCIES: Ccy[] = ['GBP', 'EUR', 'USD', 'INR'];
const SYM: Record<Ccy, string> = { GBP: '£', EUR: '€', USD: '$', INR: '₹' };

const fmts = new Map<string, Intl.NumberFormat>();
function nf(c: Ccy): Intl.NumberFormat {
  let f = fmts.get(c);
  if (!f) {
    f = new Intl.NumberFormat(c === 'INR' ? 'en-IN' : 'en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    fmts.set(c, f);
  }
  return f;
}

/** Minor units to "£8,420.00" or "₹1,08,591.86". Indian grouping for INR. */
export function money(minor: number, c: Ccy = 'INR'): string {
  const s = `${SYM[c] ?? `${c} `}${nf(c).format(Math.abs(minor) / 100)}`;
  return minor < 0 ? `-${s}` : s;
}

export const fmtMoney = (m: Money): string => money(m.amount, m.currency);

/** Adds amounts per currency. */
export function sumMoney(items: Money[]): Money[] {
  const by = new Map<Ccy, number>();
  for (const m of items) by.set(m.currency, (by.get(m.currency) ?? 0) + m.amount);
  return CURRENCIES.filter((c) => by.has(c)).map((c) => ({ currency: c, amount: by.get(c)! }));
}

/** "£34,214.00 + €21,425.50", in a fixed currency order. Empty list gives "none". */
export function moneyList(items: Money[], sep = ' + '): string {
  const s = sumMoney(items).filter((m) => m.amount !== 0);
  return s.length ? s.map(fmtMoney).join(sep) : 'none';
}

/** Whole units with grouping, for limit inputs: 2500000 minor -> "25,000". */
export function majorUnits(minor: number, c: Ccy): string {
  return (minor / 100).toLocaleString(c === 'INR' ? 'en-IN' : 'en-US', { maximumFractionDigits: 2 });
}

/** Parses "25,000.50" to minor units. Returns null for anything that is not a non-negative number. */
export function parseMajor(s: string): number | null {
  const t = s.replace(/[,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  return Math.round(Number(t) * 100);
}

export function usd(v: number, digits = 2): string {
  return `$${v.toFixed(digits)}`;
}

/** 46000 -> "46 s", 360000 -> "6 min". */
export function dur(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return '…';
  const s = Math.round(ms / 1000);
  return s >= 120 ? `${Math.round(s / 60)} min` : `${s} s`;
}

export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** "…5678". */
export function mask(account: string | undefined): string {
  if (!account) return 'none';
  return `…${account.replace(/[^A-Za-z0-9]/g, '').slice(-4)}`;
}

/** Shortens an IBAN to "GB15…5678"; leaves IFSC and routing numbers whole. */
export function shortCode(code: string | undefined): string {
  if (!code) return 'none';
  return /^[A-Z]{2}\d{2}/.test(code) && code.length > 12 ? `${code.slice(0, 4)}…${code.slice(-4)}` : code;
}

const DT = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const D = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/** "14 Dec 2026, 09:12". */
export function dateTime(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : DT.format(d);
}

export function dateOnly(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : D.format(d);
}

export function compact(n: number): string {
  return new Intl.NumberFormat('en-US').format(n);
}

export const REASON_LABEL: Record<string, string> = {
  UNKNOWN_VENDOR: 'Vendor not in master',
  VENDOR_INACTIVE: 'Vendor inactive',
  GST_NOT_ACTIVE: 'GST registration not active',
  BANK_MISMATCH: 'Bank details differ from master',
  INVALID_ACCOUNT: 'Invalid bank account',
  DUPLICATE: 'Already paid',
  POSSIBLE_DUPLICATE: 'Possible duplicate',
  NOT_OPEN: 'Invoice not open',
  AMOUNT_ADJUSTED: 'Amount corrected',
  PARTIAL_PAYMENT: 'Part payment',
  CREDIT_NOTE_APPLIED: 'Credit note applied',
  TDS_DEDUCTED: 'TDS deducted',
  DOC_MISMATCH: 'Invoice differs from request',
  INVOICE_INVALID: 'Invoice invalid',
  DISPUTED: 'Disputed by vendor',
  UNVERIFIED_BANK_CHANGE: 'Unverified bank change',
  SOCIAL_ENGINEERING: 'Suspicious email',
  DUAL_APPROVAL: 'Needs two approvers',
  MODE_WARNING: 'Payment mode warning',
  MSME_DUE: 'MSME due soon',
  SHARED_BANK_ACCOUNT: 'Account shared with another vendor',
  NEW_VENDOR_LARGE: 'New vendor, large amount',
  FUTURE_DATED: 'Future-dated invoice',
  PROFORMA_OR_ADVANCE: 'Proforma or advance',
  NON_RESIDENT_NO_15CACB: 'No 15CA/CB for foreign vendor',
  DOC_UNVERIFIABLE: 'Document cannot be verified',
  INPUT_UNCLEAR: 'Input unclear',
  ROUND_SUM: 'Round amount',
  CONTROL_TOTAL_MISMATCH: 'Control total mismatch',
  TDS_UNKNOWN: 'TDS section unknown',
  W_BANK_UNVERIFIED: 'Bank account not verified',
};

export function reasonLabel(code: string | undefined): string {
  if (!code) return '';
  return REASON_LABEL[code] ?? code;
}

export const SIGNAL_LABEL: Record<string, string> = {
  LOOKALIKE_DOMAIN: 'Lookalike domain',
  DOMAIN_MISMATCH: 'Sender domain differs',
  REPLY_TO_MISMATCH: 'Reply-To elsewhere',
  AUTH_FAIL: 'SPF/DMARC failed',
  URGENCY: 'Urgent tone',
  SECRECY: 'Asks for secrecy',
  AUTHORITY: 'Claims authority',
  AGENT_INSTRUCTION: 'Text aimed at the AI',
  BANK_CHANGE_LANGUAGE: 'Bank change request',
};

export const signalLabel = (code: string): string => SIGNAL_LABEL[code] ?? code;
