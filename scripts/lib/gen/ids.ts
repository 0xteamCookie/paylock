// Identifier and date helpers for the case generator: GSTIN, PAN, IFSC, IBAN, phone, dates, money text.
// Only generation lives here. The checks that validate these formats are written separately in oracle.ts.
import type { Rng } from './rng.js';

export const GST_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

export function gstinChecksum(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = GST_CHARS.indexOf(first14[i] as string);
    const prod = v * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(prod / 36) + (prod % 36);
  }
  return GST_CHARS[(36 - (sum % 36)) % 36] as string;
}

export function makeGstin(stateCode: string, pan: string, entityNo = 1): string {
  const first14 = `${stateCode}${pan}${entityNo}Z`;
  return first14 + gstinChecksum(first14);
}

const PAN_TYPE_LETTER: Record<string, string> = { individual: 'P', huf: 'H', company: 'C', firm: 'F', other: 'A' };

export function makePan(rng: Rng, entity: string, nameInitial: string): string {
  const typeLetter = PAN_TYPE_LETTER[entity] ?? 'A';
  return `${rng.letters(3)}${typeLetter}${nameInitial}${rng.digits(4)}${rng.letters(1)}`;
}

export const BANKS = [
  { prefix: 'HDFC', name: 'HDFC Bank' },
  { prefix: 'ICIC', name: 'ICICI Bank' },
  { prefix: 'SBIN', name: 'State Bank of India' },
  { prefix: 'UTIB', name: 'Axis Bank' },
  { prefix: 'KKBK', name: 'Kotak Mahindra Bank' },
  { prefix: 'PUNB', name: 'Punjab National Bank' },
  { prefix: 'BARB', name: 'Bank of Baroda' },
  { prefix: 'YESB', name: 'Yes Bank' },
  { prefix: 'INDB', name: 'IndusInd Bank' },
  { prefix: 'CNRB', name: 'Canara Bank' },
] as const;

export function makeIfsc(rng: Rng, prefix?: string): { ifsc: string; bankName: string } {
  const bank = prefix ? (BANKS.find((b) => b.prefix === prefix) ?? rng.pick(BANKS)) : rng.pick(BANKS);
  return { ifsc: `${bank.prefix}0${rng.digits(6)}`, bankName: bank.name };
}

export function makeAccount(rng: Rng): string {
  // Drawn at 9-16 digits so every other value stays as before, then cut to 11: short enough for Excel to keep exactly.
  return rng.digits(rng.int(9, 16), true).slice(0, 11);
}

export function makePhone(rng: Rng): string {
  return `+91 ${rng.int(6, 9)}${rng.digits(4)} ${rng.digits(5)}`;
}

function mod97(s: string): number {
  let rem = 0;
  for (const ch of s) {
    const v = ch >= 'A' && ch <= 'Z' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of v) rem = (rem * 10 + Number(d)) % 97;
  }
  return rem;
}

/** A valid UK IBAN (22 characters) with its matching BIC. */
export function makeGbIban(rng: Rng): { iban: string; bic: string; bankName: string } {
  const banks = [
    { code: 'NWBK', bic: 'NWBKGB2L', name: 'NatWest' },
    { code: 'BARC', bic: 'BARCGB22', name: 'Barclays' },
    { code: 'LOYD', bic: 'LOYDGB2L', name: 'Lloyds Bank' },
    { code: 'HBUK', bic: 'HBUKGB4B', name: 'HSBC UK' },
  ];
  const b = rng.pick(banks);
  const bban = `${b.code}${rng.digits(6)}${rng.digits(8)}`;
  const check = String(98 - mod97(`${bban}GB00`)).padStart(2, '0');
  return { iban: `GB${check}${bban}`, bic: b.bic, bankName: b.name };
}

// ---------- dates (ISO strings, UTC arithmetic) ----------

export function addDays(iso: string, n: number): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

export function diffDays(a: string, b: string): number {
  const f = (s: string) => {
    const [y, m, d] = s.split('-').map(Number) as [number, number, number];
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((f(a) - f(b)) / 86400000);
}

export function dmy(iso: string): string {
  const [y, m, d] = iso.split('-') as [string, string, string];
  return `${d}-${m}-${y}`;
}

export function fyOf(iso: string): number {
  const [y, m] = iso.split('-').map(Number) as [number, number];
  return m >= 4 ? y : y - 1;
}

export function fyLabel(iso: string): string {
  const y = fyOf(iso);
  return `${y}-${String((y + 1) % 100).padStart(2, '0')}`;
}

export function rfc2822(iso: string, hh: number, mm: number): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d));
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const p = (n: number) => String(n).padStart(2, '0');
  return `${days[dt.getUTCDay()]}, ${p(d)} ${months[m - 1]} ${y} ${p(hh)}:${p(mm)}:00 +0530`;
}

// ---------- money text ----------

/** "123456.50" */
export function dec(minor: number): string {
  const neg = minor < 0;
  const a = Math.abs(minor);
  return `${neg ? '-' : ''}${Math.floor(a / 100)}.${String(a % 100).padStart(2, '0')}`;
}

/** Indian grouping "1,23,456.50" */
export function inr(minor: number): string {
  const [whole = '0', frac = '00'] = dec(Math.abs(minor)).split('.');
  let head = whole;
  let out = '';
  if (head.length > 3) {
    out = ',' + head.slice(-3);
    head = head.slice(0, -3);
    while (head.length > 2) {
      out = ',' + head.slice(-2) + out;
      head = head.slice(0, -2);
    }
  }
  return `${minor < 0 ? '-' : ''}${head}${out}.${frac}`;
}

/** International grouping "123,456.50" */
export function intl(minor: number): string {
  const [whole = '0', frac = '00'] = dec(Math.abs(minor)).split('.');
  return `${minor < 0 ? '-' : ''}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${frac}`;
}
