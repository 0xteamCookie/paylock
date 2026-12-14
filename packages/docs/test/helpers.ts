import { createWriteStream } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import PDFDocument from 'pdfkit';

const CH = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** Builds a GSTIN with a correct check character. */
export function makeGstin(state: string, pan: string, entity = '1'): string {
  const body = `${state}${pan}${entity}Z`;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = CH.indexOf(body[i]!) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(v / 36) + (v % 36);
  }
  return body + CH[(36 - (sum % 36)) % 36];
}

export const SUPPLIER_GSTIN = makeGstin('27', 'AABCA1234F');
export const BUYER_GSTIN = makeGstin('27', 'AAACB5678K');
export const KA_GSTIN = makeGstin('29', 'AAKCS9876M');

export async function tmpCase(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'paylock-docs-'));
}

export function writePdf(path: string, lines: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const out = createWriteStream(path);
    out.on('finish', () => resolve());
    out.on('error', reject);
    doc.pipe(out);
    doc.fontSize(10);
    for (const l of lines) doc.text(l);
    doc.end();
  });
}

export const INVOICE_INTRA = [
  'Acme Cloud Services Pvt Ltd',
  'TAX INVOICE',
  `GSTIN: ${SUPPLIER_GSTIN}`,
  'Invoice No: ACS/2026/0042',
  'Invoice Date: 05-11-2026',
  'Bill To: Beta Traders Pvt Ltd',
  `Buyer GSTIN: ${BUYER_GSTIN}`,
  'Place of Supply: 27-Maharashtra',
  'S.No Description HSN Amount',
  '1 Cloud hosting services 998315 1,00,000.00',
  '2 Support retainer 998313 25,000.00',
  'Taxable Value 1,25,000.00',
  'CGST @ 9% 11,250.00',
  'SGST @ 9% 11,250.00',
  'Grand Total Rs. 1,47,500.00',
  'Bank Details',
  'A/c No: 123456789012',
  'IFSC: HDFC0001234',
];

export const INVOICE_INTER = [
  'Sunrise Software LLP',
  'PROFORMA INVOICE',
  `GSTIN: ${KA_GSTIN}`,
  'Inv No: SS-77',
  'Date: 12-11-2026',
  'Billed To: Beta Traders Pvt Ltd',
  `GSTIN: ${BUYER_GSTIN}`,
  'Place of Supply: Maharashtra (27)',
  'Description Amount',
  '1 Annual licence 50,000.00',
  'Taxable Value 50,000.00',
  'IGST @ 18% 9,000.00',
  'Total Amount 59,000.00',
];
