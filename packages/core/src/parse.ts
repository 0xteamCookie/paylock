// Parsing and validation helpers. Pure functions, no I/O.
import type { Currency, IsoDate, Minor } from './types.js';

const CURRENCY_PREFIX = /^(?:rs\.?|inr|₹|gbp|£|eur|€|usd|\$)\s*/i;

/** Parse "1,23,456.50", "₹ 1,23,456", "Rs. 500", "(1,200.00)", "-300" into integer minor units. */
export function parseMoney(s: string, currency?: Currency): Minor | undefined {
  if (typeof s !== 'string') return undefined;
  let t = s.trim();
  if (!t) return undefined;
  let negative = false;
  if (/^\(.*\)$/.test(t)) {
    negative = true;
    t = t.slice(1, -1).trim();
  }
  if (t.startsWith('-') || t.startsWith('−')) {
    negative = !negative;
    t = t.slice(1).trim();
  }
  t = t.replace(CURRENCY_PREFIX, '');
  if (t.startsWith('-')) {
    negative = !negative;
    t = t.slice(1).trim();
  }
  t = t.replace(/\s*(?:rs\.?|inr|gbp|eur|usd|₹|£|€)$/i, '').replace(/\s+/g, '');
  if (!/^[\d.,]+$/.test(t)) return undefined;
  // Decide which separator is the decimal point.
  const lastDot = t.lastIndexOf('.');
  const lastComma = t.lastIndexOf(',');
  let intPart: string;
  let frac = '';
  if (lastDot >= 0 && lastComma >= 0) {
    if (lastComma > lastDot) {
      // 1.234,50 (continental)
      intPart = t.slice(0, lastComma).replace(/[.,]/g, '');
      frac = t.slice(lastComma + 1);
    } else {
      intPart = t.slice(0, lastDot).replace(/[.,]/g, '');
      frac = t.slice(lastDot + 1);
    }
  } else if (lastDot >= 0) {
    const dots = t.split('.').length - 1;
    if (dots > 1) {
      intPart = t.replace(/\./g, '');
    } else {
      intPart = t.slice(0, lastDot);
      frac = t.slice(lastDot + 1);
    }
  } else if (lastComma >= 0) {
    const after = t.slice(lastComma + 1);
    const commas = t.split(',').length - 1;
    // Continental decimal comma: "12,50" for EUR/GBP only, a single comma, 1-2 digits after.
    if (currency && currency !== 'INR' && currency !== 'USD' && commas === 1 && after.length <= 2) {
      intPart = t.slice(0, lastComma);
      frac = after;
    } else {
      intPart = t.replace(/,/g, '');
    }
  } else {
    intPart = t;
  }
  if (intPart === '') intPart = '0';
  if (!/^\d+$/.test(intPart) || (frac !== '' && !/^\d+$/.test(frac))) return undefined;
  let minor = Number(intPart) * 100;
  if (frac) {
    const f2 = (frac + '00').slice(0, 2);
    minor += Number(f2);
    // round half up on the third digit
    if (frac.length > 2 && Number(frac[2]) >= 5) minor += 1;
  }
  if (!Number.isSafeInteger(minor)) return undefined;
  return negative ? -minor : minor;
}

/** Format minor units: "₹1,23,456.50", "£1,234.50", "€1,234.50", "$1,234.50". */
export function formatMoney(m: Minor, c: Currency): string {
  const neg = m < 0;
  const abs = Math.abs(m);
  const major = Math.floor(abs / 100);
  const minor = String(abs % 100).padStart(2, '0');
  let grouped: string;
  const digits = String(major);
  if (c === 'INR') {
    if (digits.length <= 3) grouped = digits;
    else {
      const last3 = digits.slice(-3);
      const rest = digits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
      grouped = `${rest},${last3}`;
    }
  } else {
    grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }
  const sym = c === 'INR' ? '₹' : c === 'GBP' ? '£' : c === 'USD' ? '$' : '€';
  return `${neg ? '-' : ''}${sym}${grouped}.${minor}`;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
  january: 1, february: 2, march: 3, april: 4, june: 6, july: 7, august: 8, september: 9, october: 10,
  november: 11, december: 12,
};

function iso(y: number, m: number, d: number): IsoDate | undefined {
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1) return undefined;
  const dim = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (d > dim) return undefined;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** DD-MM-YYYY, DD/MM/YYYY, YYYY-MM-DD, "12 Mar 2026". Ambiguous dates are read day-first. */
export function parseDate(s: string): IsoDate | undefined {
  if (typeof s !== 'string') return undefined;
  const t = s.trim();
  if (!t) return undefined;
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/.exec(t);
  if (m) return iso(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(t);
  if (m) return iso(Number(m[3]), Number(m[2]), Number(m[1]));
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2})$/.exec(t);
  if (m) return iso(2000 + Number(m[3]), Number(m[2]), Number(m[1]));
  m = /^(\d{1,2})(?:st|nd|rd|th)?[\s\-/.,]+([A-Za-z]+)[\s\-/.,]+(\d{4}|\d{2})$/.exec(t);
  if (m) {
    const mon = MONTHS[m[2]!.toLowerCase()];
    if (!mon) return undefined;
    const yr = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return iso(yr, mon, Number(m[1]));
  }
  m = /^([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/.exec(t);
  if (m) {
    const mon = MONTHS[m[1]!.toLowerCase()];
    if (!mon) return undefined;
    return iso(Number(m[3]), mon, Number(m[2]));
  }
  return undefined;
}

/** Days between two ISO dates (b - a). */
export function daysBetween(a: IsoDate, b: IsoDate): number {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86_400_000);
}

export function addDays(d: IsoDate, n: number): IsoDate {
  return new Date(Date.parse(d + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);
}

/** Financial year start year. Default April start (India, UK): 2026-03-31 -> 2025, 2026-04-01 -> 2026. */
export function financialYear(d: IsoDate, startMonth = 4): number {
  const y = Number(d.slice(0, 4));
  const mo = Number(d.slice(5, 7));
  return mo >= startMonth ? y : y - 1;
}

/** Upper-case, strip spaces and punctuation, strip INVOICE/INV/BILL prefix, strip leading zeros. */
export function normaliseInvoiceNo(s: string): string {
  let t = String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const stripped = t.replace(/^(?:INVOICE|INV|BILL)/, '');
  if (stripped !== '') t = stripped;
  const noZeros = t.replace(/^0+/, '');
  if (noZeros === '') return t === '' ? '' : '0';
  return noZeros;
}

// ---------- Bank and tax identifiers ----------

export function validateIfsc(s: string): boolean {
  return /^[A-Z]{4}0[A-Z0-9]{6}$/.test(String(s ?? '').trim().toUpperCase());
}

const IBAN_LENGTHS: Record<string, number> = {
  GB: 22, DE: 22, FR: 27, ES: 24, NL: 18, IE: 22, IT: 27, BE: 16, AT: 20, CH: 21,
  PT: 25, LU: 20, SE: 24, DK: 18, NO: 15, FI: 18, PL: 28, GR: 27, CZ: 24, HU: 28,
};

export function validateIban(s: string): boolean {
  const t = String(s ?? '').replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(t)) return false;
  const len = IBAN_LENGTHS[t.slice(0, 2)];
  if (!len || t.length !== len) return false;
  const rearranged = t.slice(4) + t.slice(0, 4);
  let rem = 0;
  for (const ch of rearranged) {
    const v = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of v) rem = (rem * 10 + Number(d)) % 97;
  }
  return rem === 1;
}

/** US ABA routing number: 9 digits and the 3-7-1 weighted checksum is a multiple of 10. */
export function validateAbaRouting(s: string): boolean {
  const t = String(s ?? '').replace(/[\s-]/g, '');
  if (!/^\d{9}$/.test(t) || /^0+$/.test(t)) return false;
  const d = [...t].map(Number);
  const sum = 3 * (d[0]! + d[3]! + d[6]!) + 7 * (d[1]! + d[4]! + d[7]!) + (d[2]! + d[5]! + d[8]!);
  return sum % 10 === 0;
}

/** UK sort code: 6 digits, written 12-34-56 or 123456. */
export function validateUkSortCode(s: string): boolean {
  return /^\d{2}-?\d{2}-?\d{2}$/.test(String(s ?? '').trim());
}

/** True when the value is shaped like an IBAN (2 letters, 2 digits, then the rest). */
export function looksLikeIban(s: string): boolean {
  return /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(String(s ?? '').replace(/\s+/g, '').toUpperCase());
}

export function validateBic(s: string): boolean {
  return /^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}(?:[A-Z0-9]{3})?$/.test(String(s ?? '').trim().toUpperCase());
}

export function validatePan(s: string): boolean {
  return /^[A-Z]{5}\d{4}[A-Z]$/.test(String(s ?? '').trim().toUpperCase());
}

const GST_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** Check character for the first 14 characters of a GSTIN (GST mod-36 algorithm). */
export function gstinCheckChar(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = GST_CHARS.indexOf(first14[i] ?? '');
    const prod = v * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(prod / 36) + (prod % 36);
  }
  return GST_CHARS[(36 - (sum % 36)) % 36]!;
}

export function validateGstin(s: string): { ok: boolean; stateCode?: string; pan?: string; problems: string[] } {
  const t = String(s ?? '').trim().toUpperCase();
  const problems: string[] = [];
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(t)) {
    problems.push('GSTIN is not in the 15-character GST format');
    return { ok: false, problems };
  }
  const stateCode = t.slice(0, 2);
  const pan = t.slice(2, 12);
  const sc = Number(stateCode);
  if (!((sc >= 1 && sc <= 38) || sc === 97 || sc === 99)) problems.push(`GSTIN state code ${stateCode} is not valid`);
  if (gstinCheckChar(t.slice(0, 14)) !== t[14]) problems.push('GSTIN check character is wrong');
  return { ok: problems.length === 0, stateCode, pan, problems };
}
