import { parseDate, validateGstin } from '@paylock/core';
import type { ExtractedField, InvoiceExtraction } from '@paylock/core';
import { stateCodeOf } from './extract.js';

const TOL = 100; // Rs 1 in paise

function norm(s: string): string {
  return s.replace(/\s+/g, '').toLowerCase();
}

function isField(v: unknown): v is ExtractedField<unknown> {
  return !!v && typeof v === 'object' && 'confidence' in v && 'source' in v && 'value' in v;
}

/** Re-checks an extraction in code. Returns a copy with validated and problems set. */
export function validateExtraction(ex: InvoiceExtraction, pages: string[] | null): InvoiceExtraction {
  const problems: string[] = [];
  // Dates are stored as ISO (YYYY-MM-DD); readers often write DD-MM-YYYY or "22 Sep 2026".
  if (ex.invoiceDate) {
    const d = parseDate(String(ex.invoiceDate.value));
    if (d) ex = { ...ex, invoiceDate: { ...ex.invoiceDate, value: d } };
    else problems.push(`invoiceDate: "${ex.invoiceDate.value}" is not a date.`);
  }
  // Readers write the place of supply many ways; compare and store the 2-digit state code.
  if (ex.placeOfSupplyState) {
    const code = stateCodeOf(String(ex.placeOfSupplyState.value));
    if (code) ex = { ...ex, placeOfSupplyState: { ...ex.placeOfSupplyState, value: code } };
    else problems.push(`placeOfSupplyState: "${ex.placeOfSupplyState.value}" is not a known state.`);
  }
  const named: [string, ExtractedField<unknown>][] = [];
  for (const [k, v] of Object.entries(ex)) if (isField(v)) named.push([k, v]);

  // Arithmetic
  const cg = ex.cgst?.value ?? 0;
  const sg = ex.sgst?.value ?? 0;
  const ig = ex.igst?.value ?? 0;
  const tax = cg + sg + ig;
  if (ex.total) {
    if (ex.lines?.value.length) {
      const sum = ex.lines.value.reduce((s, l) => s + l.amount, 0);
      if (Math.abs(sum + tax - ex.total.value) > TOL) {
        problems.push('The line items plus tax do not add up to the invoice total.');
      }
    }
    if (ex.taxableValue && Math.abs(ex.taxableValue.value + tax - ex.total.value) > TOL) {
      problems.push('Taxable value plus tax does not add up to the invoice total.');
    }
  }

  // GSTIN checks
  let supState: string | undefined;
  for (const [key, label] of [['supplierGstin', 'Supplier'], ['buyerGstin', 'Buyer']] as const) {
    const f = ex[key];
    if (!f) continue;
    const r = validateGstin(f.value);
    if (!r.ok) problems.push(`${label} GSTIN ${f.value} is not valid: ${r.problems.join(', ') || 'bad format'}.`);
    else {
      if (r.pan && !/^[A-Z]{5}\d{4}[A-Z]$/.test(r.pan)) problems.push(`${label} GSTIN ${f.value} has an invalid PAN inside it.`);
      if (key === 'supplierGstin') supState = r.stateCode;
    }
  }

  // Tax type against place of supply
  if (ex.placeOfSupplyState && supState) {
    const same = ex.placeOfSupplyState.value === supState;
    if (same && ig > 0) problems.push('IGST is charged although supplier and place of supply are in the same state.');
    if (!same && (cg > 0 || sg > 0)) problems.push('CGST/SGST is charged although the place of supply is in another state.');
  }

  // Quotes must be in the document text
  if (pages) {
    const all = pages.map(norm);
    for (const [k, f] of named) {
      const q = f.source.quote;
      if (!q) {
        problems.push(`${k}: no quote from the document to back it.`);
        continue;
      }
      const nq = norm(q);
      const hay = f.source.page && all[f.source.page - 1] !== undefined ? [all[f.source.page - 1]!] : all;
      if (!hay.some((p) => p.includes(nq))) problems.push(`${k}: the quoted text "${q.slice(0, 60)}" is not in the document.`);
    }
  } else {
    for (const k of ['invoiceNo', 'total', 'supplierGstin'] as const) {
      const f = ex[k];
      if (f && f.confidence < 0.8) problems.push(`${k}: confidence ${f.confidence} is below 0.8 for a vision reading.`);
    }
  }

  for (const [k, f] of named) {
    if (f.confidence < 0.6) problems.push(`${k}: confidence ${f.confidence} is below 0.6.`);
  }

  const uniq = [...new Set(problems)];
  return { ...ex, problems: uniq, validated: uniq.length === 0 && !!ex.total && !!ex.invoiceNo };
}
