import type { Currency, Minor } from './types';

const fmt = new Map<string, Intl.NumberFormat>();
function nf(c: Currency): Intl.NumberFormat {
  let f = fmt.get(c);
  if (!f) {
    f = new Intl.NumberFormat(c === 'INR' ? 'en-IN' : 'en-GB', { style: 'currency', currency: c, minimumFractionDigits: 2 });
    fmt.set(c, f);
  }
  return f;
}

/** Minor units (paise) to "₹1,23,456.00". */
export function money(m: Minor, c: Currency = 'INR'): string {
  return nf(c).format(m / 100);
}

export function usd(v: number): string {
  return `$${v.toFixed(3)}`;
}

export function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function compact(n: number): string {
  return new Intl.NumberFormat('en-IN').format(n);
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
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
