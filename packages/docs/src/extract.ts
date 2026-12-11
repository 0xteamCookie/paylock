import { parseDate, parseMoney } from '@paylock/core';
import type { ExtractedField, InvoiceExtraction, Minor, SourceRef } from '@paylock/core';

const GSTIN_RE = /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/g;
const IFSC_RE = /\b[A-Z]{4}0[A-Z0-9]{6}\b/;
const IBAN_RE = /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,4})?\b/;

const STATES: Record<string, string> = {
  'jammu and kashmir': '01', 'himachal pradesh': '02', punjab: '03', chandigarh: '04', uttarakhand: '05',
  haryana: '06', delhi: '07', rajasthan: '08', 'uttar pradesh': '09', bihar: '10', sikkim: '11',
  'arunachal pradesh': '12', nagaland: '13', manipur: '14', mizoram: '15', tripura: '16', meghalaya: '17',
  assam: '18', 'west bengal': '19', jharkhand: '20', odisha: '21', chhattisgarh: '22', 'madhya pradesh': '23',
  gujarat: '24', maharashtra: '27', karnataka: '29', goa: '30', kerala: '32', 'tamil nadu': '33',
  puducherry: '34', telangana: '36', 'andhra pradesh': '37', ladakh: '38',
};

/** A 2-digit GST state code from "27", "27-Maharashtra", "Maharashtra (27)" or "Maharashtra". */
export function stateCodeOf(v: string): string | undefined {
  const digits = /\b(\d{1,2})\b/.exec(v)?.[1];
  if (digits) return digits.padStart(2, '0');
  const low = v.toLowerCase();
  return Object.entries(STATES).sort(([a], [b]) => b.length - a.length).find(([n]) => low.includes(n))?.[1];
}

interface Ln {
  page: number; // 1-based
  text: string;
}

function toLines(pages: string[]): Ln[] {
  const out: Ln[] = [];
  pages.forEach((p, i) => {
    for (const raw of p.split(/\r?\n/)) {
      const t = raw.replace(/\s+/g, ' ').trim();
      if (t) out.push({ page: i + 1, text: t });
    }
  });
  return out;
}

function ref(file: string, l: Ln): SourceRef {
  return { file, page: l.page, quote: l.text.slice(0, 200) };
}

function field<T>(file: string, l: Ln, value: T, confidence: number): ExtractedField<T> {
  return { value, confidence, source: ref(file, l) };
}

/** Last money-looking number on a line, ignoring percentages. */
function lastMoney(text: string): Minor | undefined {
  const cleaned = text.replace(/\d+(?:\.\d+)?\s*%/g, ' ');
  const toks = cleaned.match(/\d[\d,]*(?:\.\d{1,2})?/g);
  if (!toks) return undefined;
  for (let i = toks.length - 1; i >= 0; i--) {
    const v = parseMoney(toks[i]!);
    if (v !== undefined) return v;
  }
  return undefined;
}

/** Finds the first line matching `label` that carries an amount (or whose next line does). */
function labelledAmount(
  lines: Ln[],
  label: RegExp,
  skip?: RegExp,
): { value: Minor; line: Ln } | undefined {
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const m = label.exec(l.text);
    if (!m || (skip && skip.test(l.text))) continue;
    const rest = l.text.slice(m.index + m[0].length);
    const v = lastMoney(rest);
    if (v !== undefined) return { value: v, line: l };
    const next = lines[i + 1];
    if (next && next.page === l.page) {
      const nv = lastMoney(next.text);
      if (nv !== undefined && !/[A-Za-z]{3,}/.test(next.text.replace(/rs\.?|inr/gi, ''))) {
        return { value: nv, line: l };
      }
    }
  }
  return undefined;
}

function firstMatch(lines: Ln[], re: RegExp): { m: RegExpExecArray; line: Ln } | undefined {
  for (const l of lines) {
    const m = re.exec(l.text);
    if (m) return { m, line: l };
  }
  return undefined;
}

/** Cheap first pass over the text layer of an Indian GST invoice. validateExtraction re-checks it. */
export function extractInvoiceFromText(file: string, pages: string[]): InvoiceExtraction {
  const lines = toLines(pages);
  const ex: InvoiceExtraction = { file, method: 'text', validated: false, problems: [] };

  // Invoice number
  const inv = firstMatch(
    lines,
    /\b(?:Invoice\s*(?:No|Number|Num|#)|Inv\.?\s*(?:No|#)|Bill\s*(?:No|Number))\b\.?\s*[:\-#]?\s*([A-Za-z0-9][A-Za-z0-9/\-_.]*)/i,
  );
  if (inv) ex.invoiceNo = field(file, inv.line, inv.m[1]!.replace(/[.,;]+$/, ''), 0.95);

  // Invoice date
  const dt = firstMatch(
    lines,
    /\b(?:Invoice\s*Date|Inv\.?\s*Date|Bill\s*Date|Dated?)\b\s*[:\-]?\s*(\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})/i,
  );
  if (dt) {
    const iso = parseDate(dt.m[1]!);
    if (iso) ex.invoiceDate = field(file, dt.line, iso, 0.95);
  }

  // GSTINs: the seller is the first one before a buyer marker, the buyer the first after it.
  const buyerIdx = lines.findIndex((l) => /\b(?:Bill(?:ed)?\s*To|Buyer|Ship\s*To|Customer|Consignee)\b/i.test(l.text));
  const gstLines: { gstin: string; line: Ln; idx: number }[] = [];
  lines.forEach((l, idx) => {
    for (const g of l.text.matchAll(GSTIN_RE)) gstLines.push({ gstin: g[0], line: l, idx });
  });
  const sup = gstLines.find((g) => buyerIdx < 0 || g.idx < buyerIdx) ?? (buyerIdx < 0 ? gstLines[0] : undefined);
  if (sup) {
    ex.supplierGstin = field(file, sup.line, sup.gstin, /GSTIN|GST\s*(?:No|IN)/i.test(sup.line.text) ? 0.95 : 0.75);
  }
  if (buyerIdx >= 0) {
    const buy = gstLines.find((g) => g.idx >= buyerIdx && g.gstin !== sup?.gstin);
    if (buy) ex.buyerGstin = field(file, buy.line, buy.gstin, /GSTIN|GST\s*(?:No|IN)/i.test(buy.line.text) ? 0.95 : 0.75);
  }

  // Supplier name: labelled, else the first plain heading line.
  const sn = firstMatch(lines, /\b(?:Seller|Supplier|Sold\s*By|Vendor)\s*(?:Name)?\s*[:\-]\s*(.{3,80})/i);
  if (sn) ex.supplierName = field(file, sn.line, sn.m[1]!.trim(), 0.9);
  else {
    const head = lines.find(
      (l) =>
        l.page === 1 &&
        /[A-Za-z]{3,}/.test(l.text) &&
        !/\b(?:tax\s+invoice|invoice|proforma|bill\s+of\s+supply|original|duplicate|gstin|date|page)\b/i.test(l.text) &&
        !/^\d/.test(l.text),
    );
    if (head) ex.supplierName = field(file, head, head.text, 0.6);
  }

  // Place of supply
  const pos = firstMatch(lines, /Place\s*of\s*Supply\s*[:\-]?\s*(.+)$/i);
  if (pos) {
    const v = pos.m[1]!.trim();
    const code = stateCodeOf(v);
    if (code) ex.placeOfSupplyState = field(file, pos.line, code, 0.9);
  }

  // Line items sit between the table header and the first totals row.
  const hdr = lines.findIndex((l) => /\bDescription\b/i.test(l.text) && /\b(?:Amount|Total|Value)\b/i.test(l.text));
  if (hdr >= 0) {
    const items: { description: string; amount: Minor }[] = [];
    let first: Ln | undefined;
    for (let i = hdr + 1; i < lines.length; i++) {
      const l = lines[i]!;
      if (/\b(?:Sub\s*-?\s*total|Taxable|CGST|SGST|IGST|Total|Bank\s*Details)\b/i.test(l.text)) break;
      const amt = lastMoney(l.text);
      if (amt === undefined || !/[A-Za-z]{3,}/.test(l.text)) continue;
      const desc = l.text
        .replace(/^\d+[.)]?\s+/, '')
        .replace(/[\s\d,.]*(?:₹|Rs\.?)?\s*[\d,]+(?:\.\d{1,2})?\s*$/, '')
        .replace(/\s+\d{4,8}(?=\s|$).*$/, '')
        .trim();
      items.push({ description: desc || l.text, amount: amt });
      first ??= l;
    }
    if (items.length && first) ex.lines = field(file, first, items, 0.75);
  }

  // Tax and totals
  const taxable = labelledAmount(lines, /\b(?:Total\s+Taxable\s+(?:Value|Amount)|Taxable\s+(?:Value|Amount)|Sub\s*-?\s*total)\b/i);
  if (taxable) ex.taxableValue = field(file, taxable.line, taxable.value, 0.95);
  const cgst = labelledAmount(lines, /\bCGST\b/i);
  if (cgst) ex.cgst = field(file, cgst.line, cgst.value, 0.95);
  const sgst = labelledAmount(lines, /\b(?:SGST|UTGST)\b/i);
  if (sgst) ex.sgst = field(file, sgst.line, sgst.value, 0.95);
  const igst = labelledAmount(lines, /\bIGST\b/i);
  if (igst) ex.igst = field(file, igst.line, igst.value, 0.95);

  const total =
    labelledAmount(lines, /\bGrand\s+Total\b/i) ??
    labelledAmount(lines, /\bInvoice\s+Total\b/i) ??
    labelledAmount(lines, /\bTotal\s+Amount(?:\s+Payable)?\b/i, /taxable|in\s+words/i) ??
    labelledAmount(lines, /\b(?:Amount\s+Payable|Net\s+Payable)\b/i);
  if (total) ex.total = field(file, total.line, total.value, 0.95);

  // Bank details: only look after the heading.
  const bi = lines.findIndex((l) => /\bBank\s*Details\b/i.test(l.text));
  if (bi >= 0) {
    const bank = lines.slice(bi, bi + 10);
    const acc = firstMatch(bank, /\b(?:A\/?c(?:count)?\.?\s*(?:No|Number|#)?\.?)\s*[:\-]?\s*([A-Z0-9][A-Z0-9 ]{5,33})/i);
    const accVal = acc?.m[1]?.replace(/\s+/g, '').replace(/(?:IFSC|IFS|BANK|BRANCH).*$/i, '');
    if (acc && accVal) ex.bankAccount = field(file, acc.line, accVal, 0.95);
    const ifsc = firstMatch(bank, IFSC_RE);
    if (ifsc) ex.ifscOrIban = field(file, ifsc.line, ifsc.m[0], 0.95);
    else {
      const iban = firstMatch(bank, IBAN_RE);
      if (iban) ex.ifscOrIban = field(file, iban.line, iban.m[0].replace(/\s+/g, ''), 0.9);
    }
  }

  // Proforma or advance
  const pf = firstMatch(lines, /\b(?:pro-?forma|advance)\b/i);
  if (pf) ex.isProforma = field(file, pf.line, true, 0.95);

  return ex;
}
