// Contact.BankAccountDetails is free text in Xero. Paylock writes a fixed format and reads it tolerantly:
//   "IBAN GB29NWBK60161331926819 BIC NWBKGB2L"   "SC 601613 AC 31926819"   "ABA 021000021 AC 123456789"
export interface ParsedBank {
  kind: 'iban' | 'sort' | 'aba' | 'unknown';
  iban?: string;
  bic?: string;
  /** Six digits, no dashes. */
  sortCode?: string;
  account?: string;
  aba?: string;
}

const IBAN_RE = /\b([A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]){10,30})\b/;
const compact = (s: string): string => s.replace(/[\s-]/g, '').toUpperCase();

function after(text: string, labels: string): string | undefined {
  const m = new RegExp(`\\b(?:${labels})\\b\\s*(?:no\\.?|number|code|#)?\\s*[:=]?\\s*(\\d[\\d -]*\\d)`, 'i').exec(text);
  return m?.[1];
}

export function parseBankDetails(raw: string | undefined | null): ParsedBank {
  const text = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return { kind: 'unknown' };
  const out: ParsedBank = { kind: 'unknown' };

  const bic = /\b(?:BIC|SWIFT)(?:\/(?:BIC|SWIFT))?\s*[:=]?\s*([A-Za-z]{4}[A-Za-z]{2}[A-Za-z0-9]{2}(?:[A-Za-z0-9]{3})?)\b/i.exec(text);
  if (bic) out.bic = bic[1]!.toUpperCase();

  const ibanLabelled = /\bIBAN\s*[:=]?\s*([A-Za-z]{2}\d{2}[A-Za-z0-9 ]{8,40}?)(?=\s+(?:BIC|SWIFT|SC|AC)\b|$)/i.exec(text);
  const ibanRaw = ibanLabelled?.[1] ?? IBAN_RE.exec(text.toUpperCase())?.[1];
  if (ibanRaw && /^[A-Z]{2}\d{2}/i.test(ibanRaw.trim())) {
    out.iban = compact(ibanRaw);
    out.kind = 'iban';
    return out;
  }

  const aba = after(text, 'ABA|routing|rtn');
  const acct = after(text, 'AC|A\\/C|acct|account');
  const sc = after(text, 'SC|sort');
  if (aba && /^\d{9}$/.test(compact(aba))) {
    out.aba = compact(aba);
    if (acct) out.account = compact(acct);
    out.kind = 'aba';
    return out;
  }
  if (sc && /^\d{6}$/.test(compact(sc))) {
    out.sortCode = compact(sc);
    if (acct) out.account = compact(acct);
    out.kind = 'sort';
    return out;
  }
  const bare = /\b(\d{2}-\d{2}-\d{2})\b\D{0,12}\b(\d{8})\b/.exec(text) ?? /\b(\d{6})\b\D{0,12}\b(\d{8})\b/.exec(text);
  if (bare) return { ...out, kind: 'sort', sortCode: compact(bare[1]!), account: bare[2]! };
  return out;
}

export type BankInput = { iban?: string; bic?: string; sortCode?: string; account?: string; aba?: string };

/** The fixed format Paylock writes. */
export function formatBankDetails(b: BankInput): string {
  if (b.iban) return `IBAN ${compact(b.iban)}${b.bic ? ` BIC ${b.bic.toUpperCase()}` : ''}`;
  if (b.aba) return `ABA ${b.aba} AC ${b.account ?? ''}`.trim();
  if (b.sortCode) return `SC ${compact(b.sortCode)} AC ${b.account ?? ''}`.trim();
  return '';
}

export interface PayoutBank {
  account: string;
  ifscOrIban: string;
  bic: string;
  mode: 'SWIFT' | 'ACH';
}

/** The three bank columns of payment_run.csv and vendors.csv. */
export function toBankColumns(p: ParsedBank): PayoutBank {
  if (p.kind === 'iban') return { account: p.iban!, ifscOrIban: p.iban!, bic: p.bic ?? '', mode: 'SWIFT' };
  if (p.kind === 'aba') return { account: p.account ?? '', ifscOrIban: p.aba!, bic: '', mode: 'ACH' };
  if (p.kind === 'sort') {
    const s = p.sortCode!;
    return { account: p.account ?? '', ifscOrIban: `${s.slice(0, 2)}-${s.slice(2, 4)}-${s.slice(4)}`, bic: p.bic ?? '', mode: 'SWIFT' };
  }
  return { account: '', ifscOrIban: '', bic: '', mode: 'SWIFT' };
}
