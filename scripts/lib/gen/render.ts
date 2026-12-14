// Renderers: CSV, GST tax invoice PDFs, scanned JPGs, RFC822 emails, bank-change letters, statements.
import PDFDocument from 'pdfkit';
import sharp from 'sharp';
import { dec, dmy, inr, intl, rfc2822 } from './ids.js';
import { Rng } from './rng.js';
import type { AmountStyle, GDoc, GEmail, GStatement, GWorld } from './types.js';
import type { OLedger } from '../oracle.js';

// ---------- CSV ----------

export function csvCell(s: string | number | undefined): string {
  const t = s === undefined ? '' : String(s);
  return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
}

export function csv(header: string[], rows: (string | number | undefined)[][]): string {
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export function money(style: AmountStyle, minor: number, currency = 'INR'): string {
  if (currency !== 'INR') return style === 'plain' ? dec(minor) : intl(minor);
  return style === 'plain' ? dec(minor) : style === 'indian' ? inr(minor) : intl(minor);
}

const PAYMENT_COLS = ['row_id', 'vendor_id', 'invoice_refs', 'amount', 'currency', 'account', 'ifsc_or_iban', 'bic', 'mode', 'form_15cacb_ref'];
const GARBLED_NAMES: Record<string, string> = {
  row_id: 'Sr No', vendor_id: 'Party Code', invoice_refs: 'Bill Ref', amount: 'Amt', currency: 'Curr', account: 'Beneficiary A/C',
  ifsc_or_iban: 'Remarks 2', bic: 'Swift', mode: 'Type', form_15cacb_ref: 'Remarks 3',
};

export function paymentRunCsv(w: GWorld): string {
  let cols = PAYMENT_COLS;
  if (w.garble === 'missing') cols = cols.filter((c) => c !== 'account');
  const header = w.garble === 'rename' ? cols.map((c) => GARBLED_NAMES[c] as string) : cols;
  const rows = w.payments.map((p) => {
    const rec: Record<string, string | number | undefined> = {
      row_id: p.rowId, vendor_id: p.vendorId, invoice_refs: p.invoiceRefs.join(';'), amount: money(w.style, p.amount, p.currency),
      currency: p.currency, account: p.account, ifsc_or_iban: p.ifscOrIban, bic: p.bic, mode: p.mode, form_15cacb_ref: p.form15,
    };
    return cols.map((c) => rec[c]);
  });
  if (w.controlTotal) {
    const rec: Record<string, string | number | undefined> = {
      row_id: w.controlTotal.count, vendor_id: 'TOTAL', invoice_refs: w.controlTotal.count, amount: money(w.style, w.controlTotal.amount),
    };
    rows.push(cols.map((c) => rec[c]));
  }
  return csv(header, rows);
}

export function vendorsCsv(w: GWorld): string {
  const header = [
    'vendor_id', 'name', 'status', 'gstin', 'gst_status', 'pan', 'pan_status', 'account', 'ifsc_or_iban', 'bic', 'email_domain', 'phone',
    'msme_category', 'credit_days', 'tds_section', 'entity_type', 'lower_tds_cert_rate', 'ytd_purchases', 'bank_verified_on', 'created_on', 'resident',
  ];
  const rows = w.vendors.map((v) => [
    v.vendorId, v.name, v.status, v.gstin, v.foreign ? '' : v.gstStatus, v.pan, v.panStatus, v.account, v.ifscOrIban, v.bic, v.emailDomain, v.phone,
    v.msme, v.creditDays, v.tdsSection, v.entityType, v.lowerTdsCertRate, v.ytdPurchases === undefined ? '' : dec(v.ytdPurchases),
    v.bankVerifiedOn ? dmy(v.bankVerifiedOn) : '', v.createdOn ? dmy(v.createdOn) : '', v.resident ? 'Y' : 'N',
  ]);
  return csv(header, rows);
}

export function ledgerCsv(w: GWorld): string {
  const header = ['vendor_id', 'doc_type', 'doc_no', 'doc_date', 'ref_invoice', 'taxable_value', 'gst', 'total', 'open_balance', 'status', 'acceptance_date'];
  const cur = (vid: string) => (w.vendors.find((v) => v.vendorId === vid)?.foreign ? 'GBP' : 'INR');
  const rows = w.ledger.map((l: OLedger) => [
    l.vendorId, l.docType, l.docNo, dmy(l.docDate), l.refInvoice, money(w.style, l.taxable, cur(l.vendorId)), money(w.style, l.gst, cur(l.vendorId)),
    money(w.style, l.total, cur(l.vendorId)), money(w.style, l.open, cur(l.vendorId)), l.status, l.acceptanceDate ? dmy(l.acceptanceDate) : '',
  ]);
  return csv(header, rows);
}

export function policyYaml(w: GWorld): string {
  return `# Policy for this run. Anything left out uses the Paylock defaults.\nrun_date: "${w.policy.runDate}"\nour_gstin: "${w.policy.ourGstin}"\n`;
}

export function statementCsv(w: GWorld, s: GStatement): string {
  const header = ['date', 'doc_no', 'description', 'debit', 'credit', 'balance'];
  const ev: { date: string; no: string; desc: string; debit: number; credit: number }[] = [];
  for (const l of w.ledger) {
    if (l.vendorId !== s.vendorId || l.docDate > w.policy.runDate) continue;
    if (l.docType === 'INV' && l.status !== 'cancelled') ev.push({ date: l.docDate, no: l.docNo, desc: 'Invoice', debit: l.total, credit: 0 });
    else if (l.docType === 'PMT') ev.push({ date: l.docDate, no: l.docNo, desc: 'Payment received', debit: 0, credit: l.total });
    else if (l.docType === 'CN' && l.status === 'accepted') ev.push({ date: l.docDate, no: l.docNo, desc: 'Credit note', debit: 0, credit: l.total });
  }
  if (s.extraInvoice) ev.push({ date: s.extraInvoice.date, no: s.extraInvoice.docNo, desc: 'Invoice', debit: s.extraInvoice.amount, credit: 0 });
  ev.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.no < b.no ? -1 : 1));
  const first = ev[0]?.date ?? w.policy.runDate;
  let bal = 0;
  const rows: (string | number | undefined)[][] = [[dmy(first), 'OPENING', 'Opening balance', '', '', dec(0)]];
  for (const e of ev) {
    bal += e.debit - e.credit;
    rows.push([dmy(e.date), e.no, e.desc, e.debit ? dec(e.debit) : '', e.credit ? dec(e.credit) : '', dec(bal)]);
  }
  return csv(header, rows);
}

// ---------- invoice layout shared by the PDF and the scan ----------

type Item =
  | { k: 't'; x: number; y: number; s: string; size?: number; bold?: boolean; w?: number; right?: boolean }
  | { k: 'l'; x1: number; y1: number; x2: number; y2: number };

const rs = (m: number) => `Rs. ${inr(m)}`;

export function layoutInvoice(d: GDoc): Item[] {
  const it: Item[] = [];
  const t = (x: number, y: number, s: string, size = 9, bold = false, w?: number, right = false) => it.push({ k: 't', x, y, s, size, bold, w, right });
  t(40, 40, d.sellerName, 15, true);
  t(40, 60, d.sellerAddress, 9);
  t(40, 74, `Supplier GSTIN: ${d.supplierGstin}`, 9);
  if (d.sellerPan) t(40, 86, `PAN: ${d.sellerPan}`, 9);
  t(300, 40, d.title, 16, true, 255, true);
  t(330, 70, `Invoice No: ${d.invoiceNo}`, 10, true);
  t(330, 84, `Invoice Date: ${dmy(d.invoiceDate)}`, 10);
  t(330, 98, `Place of Supply: ${d.placeState}-${d.placeStateName}`, 10);
  if (d.proforma) t(40, 104, 'This is not a tax invoice. Advance payment is required before supply.', 9, true);
  it.push({ k: 'l', x1: 40, y1: 116, x2: 555, y2: 116 });
  t(40, 124, 'Bill To:', 9, true);
  t(40, 138, d.buyerName, 10);
  t(40, 150, d.buyerAddress, 9);
  t(40, 162, `Buyer GSTIN: ${d.buyerGstin}`, 9);
  it.push({ k: 'l', x1: 40, y1: 184, x2: 555, y2: 184 });
  t(40, 190, '#', 9, true);
  t(60, 190, 'Description', 9, true);
  t(300, 190, 'HSN/SAC', 9, true);
  t(350, 190, 'Qty', 9, true, 40, true);
  t(400, 190, 'Rate', 9, true, 60, true);
  t(480, 190, 'Amount', 9, true, 75, true);
  it.push({ k: 'l', x1: 40, y1: 204, x2: 555, y2: 204 });
  let y = 210;
  d.lines.forEach((l, i) => {
    t(40, y, String(i + 1), 9);
    t(60, y, l.desc, 9);
    t(300, y, l.code, 9);
    t(350, y, String(l.qty), 9, false, 40, true);
    t(400, y, inr(l.rate), 9, false, 60, true);
    t(480, y, inr(l.amount), 9, false, 75, true);
    y += 16;
  });
  it.push({ k: 'l', x1: 40, y1: y + 2, x2: 555, y2: y + 2 });
  y += 12;
  const tot = (s: string, bold = false) => {
    t(300, y, s, 10, bold, 255, true);
    y += 15;
  };
  tot(`Taxable Value: ${rs(d.taxable)}`);
  if (d.cgst > 0 || d.sgst > 0) {
    tot(`CGST @ ${d.ratePct / 2}%: ${rs(d.cgst)}`);
    tot(`SGST @ ${d.ratePct / 2}%: ${rs(d.sgst)}`);
  }
  if (d.igst > 0) tot(`IGST @ ${d.ratePct}%: ${rs(d.igst)}`);
  tot(`Grand Total: ${rs(d.total)}`, true);
  y += 14;
  if (d.bankAccount) {
    t(40, y, 'Bank Details', 9, true);
    t(40, y + 14, `Bank: ${d.bankName ?? ''}`, 9);
    t(40, y + 27, `A/c No: ${d.bankAccount}`, 9);
    t(40, y + 40, `IFSC: ${d.ifsc ?? ''}`, 9);
  }
  t(40, 780, 'This is a computer generated invoice and needs no signature.', 8);
  return it;
}

function pdfBuffer(doc: InstanceType<typeof PDFDocument>): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.end();
  });
}

function fixedDate(iso: string): Date {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d, 5, 0, 0));
}

export async function renderInvoicePdf(d: GDoc): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4', margin: 0, compress: false,
    info: { Title: `${d.title} ${d.invoiceNo}`, Author: d.sellerName, CreationDate: fixedDate(d.invoiceDate), ModDate: fixedDate(d.invoiceDate) },
  });
  for (const i of layoutInvoice(d)) {
    if (i.k === 'l') doc.moveTo(i.x1, i.y1).lineTo(i.x2, i.y2).lineWidth(0.6).stroke('#333333');
    else {
      doc.font(i.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(i.size ?? 9).fillColor('#111111');
      if (i.w) doc.text(i.s, i.x, i.y, { width: i.w, align: i.right ? 'right' : 'left', lineBreak: false });
      else doc.text(i.s, i.x, i.y, { lineBreak: false });
    }
  }
  return pdfBuffer(doc);
}

export async function renderLetterPdf(w: GWorld, e: GEmail): Promise<Buffer> {
  const l = e.letter as NonNullable<GEmail['letter']>;
  const doc = new PDFDocument({
    size: 'A4', margin: 0, compress: false,
    info: { Title: 'Change of bank details', Author: l.vendorName, CreationDate: fixedDate(e.date), ModDate: fixedDate(e.date) },
  });
  const line = (s: string, x: number, y: number, size = 10, bold = false) =>
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor('#111111').text(s, x, y, { lineBreak: false });
  line(l.vendorName.toUpperCase(), 50, 46, 18, true);
  line(l.vendorAddress, 50, 70, 9);
  if (l.gstin) line(`GSTIN: ${l.gstin}`, 50, 83, 9);
  line(`Phone: ${l.phone}`, 50, 96, 9);
  doc.moveTo(50, 114).lineTo(545, 114).lineWidth(1.2).stroke('#1a3d7c');
  line(`Date: ${dmy(e.date)}`, 50, 132);
  line('To,', 50, 160);
  line('The Accounts Payable Manager', 50, 174);
  line(w.ourName, 50, 188);
  line(w.ourAddress, 50, 202, 9);
  line('Subject: Change of bank account details', 50, 236, 11, true);
  line('Dear Sir/Madam,', 50, 262);
  line('Please note that with immediate effect our bank account has changed. Kindly remit all payments to the account below.', 50, 282, 10);
  line('Bank: ' + l.bankName, 70, 316);
  line('Account name: ' + l.vendorName, 70, 332);
  line('Account number: ' + l.account, 70, 348);
  line('IFSC: ' + l.ifsc, 70, 364);
  line('Our earlier account stands closed. Please acknowledge receipt of this letter.', 50, 398);
  line('Yours faithfully,', 50, 440);
  line('Authorised signatory', 50, 500);
  line(l.vendorName, 50, 514);
  return pdfBuffer(doc);
}

// ---------- scans ----------

const SCALE = 1.8;

function svgFor(d: GDoc): { svg: string; w: number; h: number } {
  const W = Math.round(595 * SCALE);
  const H = Math.round(842 * SCALE);
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const parts = layoutInvoice(d).map((i) => {
    if (i.k === 'l') {
      return `<line x1="${i.x1 * SCALE}" y1="${i.y1 * SCALE}" x2="${i.x2 * SCALE}" y2="${i.y2 * SCALE}" stroke="#2a2a2a" stroke-width="1.4"/>`;
    }
    const size = (i.size ?? 9) * SCALE;
    const y = (i.y + (i.size ?? 9) * 0.85) * SCALE;
    const anchor = i.right && i.w ? 'end' : 'start';
    const x = (i.right && i.w ? i.x + i.w : i.x) * SCALE;
    return `<text x="${x}" y="${y}" font-family="Arial, Helvetica, sans-serif" font-size="${size}" font-weight="${i.bold ? 700 : 400}" text-anchor="${anchor}" fill="#161616">${esc(i.s)}</text>`;
  });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="100%" height="100%" fill="#ffffff"/>${parts.join('')}</svg>`;
  return { svg, w: W, h: H };
}

/** Renders the invoice as a photographed or scanned page: rotated, noisy, JPEG compressed. */
export async function renderScanJpg(d: GDoc): Promise<Buffer> {
  const rng = new Rng(d.seed >>> 0);
  const { svg, w, h } = svgFor(d);
  let pipeline = sharp(Buffer.from(svg)).flatten({ background: '#ffffff' }).grayscale();
  if (d.heavy) {
    const small = await pipeline.resize({ width: Math.round(w * 0.2) }).blur(1.1).png().toBuffer();
    pipeline = sharp(small).resize({ width: w, height: h, fit: 'fill', kernel: 'cubic' }).grayscale();
  }
  const { data } = await pipeline.raw().toBuffer({ resolveWithObject: true });
  const px = new Uint8Array(data.length);
  const sigma = d.heavy ? 70 : 8;
  const contrast = d.heavy ? 0.4 : 0.93;
  const blobs = d.heavy
    ? Array.from({ length: 8 }, () => ({ x: rng.int(0, w), y: rng.int(0, h), r: rng.int(80, 220), a: 0.45 + rng.next() * 0.4 }))
    : [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let v = data[i] as number;
      v = 128 + (v - 128) * contrast;
      v *= 0.9 + 0.1 * (x / w) - 0.05 * ((y / h) ** 2); // uneven lighting
      v += rng.gauss() * sigma;
      if (!d.heavy && rng.next() < 0.0012) v -= 60 + rng.next() * 80; // dust
      for (const b of blobs) {
        const dx = x - b.x;
        const dy = y - b.y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist < b.r) v *= 1 - b.a * (1 - dist / b.r);
      }
      px[i] = Math.max(0, Math.min(255, Math.round(v)));
    }
  }
  const angle = (rng.chance(0.5) ? 1 : -1) * (d.heavy ? 2.5 + rng.next() * 2 : 0.4 + rng.next() * 1.2);
  return sharp(Buffer.from(px), { raw: { width: w, height: h, channels: 1 } })
    .rotate(angle, { background: { r: 205, g: 205, b: 205 } })
    .blur(d.heavy ? 2.2 : 0.55)
    .jpeg({ quality: d.heavy ? 18 : 55 + rng.int(0, 15) })
    .toBuffer();
}

// ---------- email ----------

function wrap64(b: Buffer): string {
  return (b.toString('base64').match(/.{1,76}/g) ?? []).join('\r\n');
}

export function buildEml(w: GWorld, e: GEmail, attachment?: Buffer): string {
  const dom = e.fromAddr.split('@')[1] as string;
  const auth = e.authPass
    ? `mx.${w.ourDomain}; spf=pass smtp.mailfrom=${dom}; dkim=pass header.d=${dom}; dmarc=pass action=none header.from=${dom}`
    : `mx.${w.ourDomain}; spf=fail smtp.mailfrom=${dom}; dkim=none; dmarc=fail action=none header.from=${dom}`;
  const id = `${(w.seed * 7919 + w.emails.indexOf(e) * 104729).toString(16)}.${e.date.replace(/-/g, '')}@${dom}`;
  const head = [
    `Return-Path: <${e.fromAddr}>`,
    `Authentication-Results: ${auth}`,
    `From: "${e.fromName.replace(/"/g, '')}" <${e.fromAddr}>`,
    `To: AP Team <${e.to}>`,
    ...(e.replyTo ? [`Reply-To: ${e.replyTo}`] : []),
    `Date: ${rfc2822(e.date, e.hour, e.minute)}`,
    `Subject: ${e.subject}`,
    `Message-ID: <${id}>`,
    'MIME-Version: 1.0',
  ];
  const body = e.body.replace(/\r?\n/g, '\r\n');
  if (!attachment || !e.letter) {
    return [...head, 'Content-Type: text/plain; charset=us-ascii', 'Content-Transfer-Encoding: 7bit', '', body].join('\r\n');
  }
  const boundary = `----=_Part_${(w.seed * 31 + 7).toString(16)}`;
  return [
    ...head,
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=us-ascii',
    'Content-Transfer-Encoding: 7bit',
    '',
    body,
    `--${boundary}`,
    `Content-Type: application/pdf; name="${e.letter.fileName}"`,
    'Content-Transfer-Encoding: base64',
    `Content-Disposition: attachment; filename="${e.letter.fileName}"`,
    '',
    wrap64(attachment),
    `--${boundary}--`,
    '',
  ].join('\r\n');
}
