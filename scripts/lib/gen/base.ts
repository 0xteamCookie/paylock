// Builds a clean, realistic week for an Indian SMB. Hard kinds are applied on top by hard.ts.
import { BANKS, addDays, fyLabel, makeAccount, makeGbIban, makeGstin, makeIfsc, makePan, makePhone } from './ids.js';
import { BUYERS, CONTACTS, DOMESTIC, FOREIGN, ITEMS, SECTION_BY_SECTOR, STATES } from './pools.js';
import type { Sector, VendorSeed } from './pools.js';
import { Rng } from './rng.js';
import type { AmountStyle, GDoc, GEmail, GVendor, GWorld, InvLine, InvMeta, NumStyle } from './types.js';
import type { OLedger, OPayment } from '../oracle.js';

export interface BaseOptions {
  seed: number;
  caseId: string;
  size: number; // approximate number of payment rows before hard kinds
  quirks: boolean; // partial and over payments
  foreign: boolean; // include a foreign vendor with a 15CA/CB payment
  style: AmountStyle;
  docs?: number;
}

const pad = (n: number, w: number) => String(n).padStart(w, '0');

export function formatInvoiceNo(v: { code: string }, n: number, style: NumStyle, runDate: string): string {
  const fy = fyLabel(runDate).slice(2); // "26-27"
  switch (style) {
    case 's1': return `INV-${pad(n, 4)}`;
    case 's2': return `${v.code}/${fy}/${pad(n, 3)}`;
    case 's3': return `${v.code}${pad(n, 5)}`;
    default: return `BILL-${n}`;
  }
}

function taxableFor(rng: Rng, sector: Sector, small = false): number {
  const big: Record<Sector, [number, number]> = {
    goods: [18000, 260000], contractor: [60000, 240000], it: [80000, 220000], prof: [75000, 160000],
    commission: [45000, 120000], rent: [90000, 250000],
  };
  const sm: Partial<Record<Sector, [number, number]>> = {
    contractor: [8000, 24000], it: [12000, 32000], prof: [10000, 30000], commission: [4000, 11000],
  };
  const range = small && sm[sector] ? (sm[sector] as [number, number]) : big[sector];
  return rng.int(range[0], range[1]) * 100;
}

export interface NewInvoice {
  ledger: OLedger;
  meta: InvMeta;
}

/** Creates one open ledger invoice (not yet in the payment run). */
export function makeInvoice(
  w: GWorld,
  v: GVendor,
  rng: Rng,
  o: { date: string; taxable?: number; small?: boolean; style?: NumStyle; status?: OLedger['status']; ratePct?: number; docNo?: string } = { date: w.policy.runDate },
): NewInvoice {
  v.seq += rng.int(1, 7);
  const style = o.style ?? v.numStyle;
  const docNo = o.docNo ?? formatInvoiceNo(v, v.seq, style, w.policy.runDate);
  const ratePct = v.foreign ? 0 : (o.ratePct ?? (v.sector === 'goods' && rng.chance(0.3) ? 12 : 18));
  let taxable = o.taxable ?? taxableFor(rng, v.sector, o.small ?? (!v.foreign && rng.chance(0.18)));
  let gst = (taxable * ratePct) / 100;
  // keep totals unique across the case (no accidental possible-duplicate) and never a round lakh
  for (let guard = 0; guard < 50; guard++) {
    const total = taxable + gst;
    if (!w.usedTotals.has(total) && total % 10_000_000 !== 0) break;
    taxable += 100 * rng.int(1, 9);
    gst = (taxable * ratePct) / 100;
  }
  const total = taxable + gst;
  w.usedTotals.add(total);
  const items = ITEMS[v.sector];
  const nLines = v.foreign ? 1 : rng.int(1, Math.min(3, items.length));
  const picks = rng.shuffle(items).slice(0, nLines);
  const lines: InvLine[] = [];
  let left = taxable;
  picks.forEach((it, i) => {
    const last = i === picks.length - 1;
    const amount = last ? left : Math.max(100, Math.round((left * rng.int(30, 60)) / 100 / 100) * 100);
    left -= amount;
    const qty = v.sector === 'goods' ? rng.int(2, 40) : 1;
    lines.push({ desc: it.desc, code: it.code, qty, rate: Math.round(amount / qty), amount });
  });
  const ledger: OLedger = {
    vendorId: v.vendorId, docType: 'INV', docNo, docDate: o.date, taxable, gst, total, open: total,
    status: o.status ?? 'open',
  };
  if (rng.chance(0.3)) ledger.acceptanceDate = addDays(o.date, rng.int(1, 4));
  const meta: InvMeta = { ratePct, lines };
  w.ledger.push(ledger);
  w.invMeta.set(`${v.vendorId}|${docNo}`, meta);
  return { ledger, meta };
}

export function addPayment(w: GWorld, v: GVendor, refs: string[], amount: number, extra: Partial<OPayment> = {}): OPayment {
  let mode: OPayment['mode'] = 'NEFT';
  if (v.foreign) mode = 'SWIFT';
  else if (amount > 500_000_00) mode = 'RTGS';
  else if (amount >= 200_000_00) mode = w.rng.chance(0.6) ? 'RTGS' : 'NEFT';
  else mode = w.rng.chance(0.25) ? 'IMPS' : 'NEFT';
  const p: OPayment = {
    rowId: 0, vendorId: v.vendorId, invoiceRefs: refs, amount, currency: v.foreign ? 'GBP' : 'INR',
    account: v.account, ifscOrIban: v.ifscOrIban, bic: v.bic, mode, ...extra,
  };
  w.payments.push(p);
  return p;
}

function initials(name: string): string {
  const words = name.split(/\s+/).filter((x) => /^[A-Za-z]/.test(x) && !['and', 'of', 'Pvt', 'Ltd', 'LLP', 'Co'].includes(x));
  return words.map((x) => x[0]).join('').toUpperCase().slice(0, 4).padEnd(2, 'X');
}

export function makeVendor(w: GWorld, rng: Rng, idx: number, seed: VendorSeed): GVendor {
  const initial = (seed.name.replace(/^(Dr|Sri|Shri) /, '')[0] as string).toUpperCase();
  const pan = makePan(rng, seed.entity, initial);
  const { ifsc, bankName } = makeIfsc(rng);
  const msme = seed.msme ?? 'none';
  const sector = seed.sector;
  let tds = SECTION_BY_SECTOR[sector];
  if (sector === 'rent' && rng.chance(0.4)) tds = '194I-PLANT';
  const v: GVendor = {
    vendorId: `V${pad(idx, 3)}`, name: seed.name, status: 'active', gstin: makeGstin(seed.state, pan, 1), gstStatus: 'active',
    pan, panStatus: 'operative', account: makeAccount(rng), ifscOrIban: ifsc, emailDomain: seed.domain, phone: makePhone(rng),
    msme, creditDays: msme === 'none' ? rng.pick([30, 45, 60]) : rng.pick([30, 45]), tdsSection: tds, entityType: seed.entity,
    bankVerifiedOn: rng.chance(0.85) ? addDays(w.policy.runDate, -rng.int(40, 400)) : undefined,
    createdOn: addDays(w.policy.runDate, -rng.int(200, 1500)), resident: true,
    sector, address: `${rng.int(1, 120)} ${rng.pick(['MG Road', 'Station Road', 'Industrial Area', 'Market Street', 'Ring Road', 'Temple Street'])}, ${seed.city}`,
    stateCode: seed.state, bankName, contact: rng.pick(CONTACTS), numStyle: (['s1', 's2', 's3', 's4'] as const)[idx % 4] as NumStyle,
    code: initials(seed.name), seq: rng.int(20, 600), foreign: false,
  };
  if (sector === 'it' && seed.entity === 'company' && rng.chance(0.25)) v.lowerTdsCertRate = 0.5;
  if (rng.chance(0.3)) v.ytdPurchases = rng.int(3, 60) * 1_000_000_00;
  return v;
}

export function buildBase(o: BaseOptions): GWorld {
  const root = new Rng(o.seed);
  const rng = root.fork('base');
  const runDate = addDays('2026-08-03', 7 * rng.int(0, 19));
  const buyer = rng.pick(BUYERS);
  const ourPan = makePan(rng, 'company', buyer.name[0] as string);
  const w: GWorld = {
    caseId: o.caseId, seed: o.seed, kinds: [], heldOut: false, description: '',
    policy: {
      runDate, ourGstin: makeGstin(buyer.state, ourPan, 1), tolerance: 100, newVendorDays: 30, newVendorLimit: 500_000_00,
      accountDigits: { min: 9, max: 18 }, turnoverGt10Cr: false,
    },
    ourName: buyer.name, ourAddress: buyer.address, ourState: buyer.state, ourDomain: buyer.domain,
    vendors: [], ledger: [], payments: [], docs: [], emails: [], statements: [], invMeta: new Map(), usedTotals: new Set(), touched: new Set(),
    style: o.style, withTotalRow: rng.chance(0.7), rng: root.fork('world'),
  };

  const nDomestic = Math.max(5, Math.min(9, Math.round(o.size * 0.65)));
  const goodsN = Math.ceil(nDomestic * 0.55);
  const seeds = [
    ...rng.shuffle(DOMESTIC.filter((x) => x.sector === 'goods')).slice(0, goodsN),
    ...rng.shuffle(DOMESTIC.filter((x) => x.sector !== 'goods')).slice(0, nDomestic - goodsN),
  ];
  rng.shuffle(seeds).forEach((s, i) => w.vendors.push(makeVendor(w, rng, i + 1, s)));

  const foreignCount = 2;
  FOREIGN.slice(0, foreignCount).forEach((f, i) => {
    const g = makeGbIban(rng);
    w.vendors.push({
      vendorId: `V${pad(nDomestic + i + 1, 3)}`, name: f.name, status: 'active', gstStatus: 'active', panStatus: 'none',
      account: g.iban, ifscOrIban: g.iban, bic: g.bic, emailDomain: f.domain, phone: `+44 ${rng.int(113, 118)} ${rng.digits(3)} ${rng.digits(4)}`,
      msme: 'none', creditDays: 30, tdsSection: 'NONE', entityType: 'company',
      bankVerifiedOn: addDays(runDate, -rng.int(60, 300)), createdOn: addDays(runDate, -rng.int(300, 1200)), resident: false,
      sector: 'it', address: f.address, stateCode: '', bankName: g.bankName, contact: rng.pick(CONTACTS), numStyle: 's1',
      code: initials(f.name), seq: rng.int(5, 90), foreign: true,
    });
  });

  const domestic = w.vendors.filter((v) => !v.foreign);

  // history: paid invoices with their payment lines
  for (const v of domestic) {
    for (let k = rng.int(0, 2); k > 0; k--) {
      const date = addDays(runDate, -rng.int(75, 260));
      const { ledger } = makeInvoice(w, v, rng, { date, status: 'paid' });
      ledger.open = 0;
      w.ledger.push({
        vendorId: v.vendorId, docType: 'PMT', docNo: `PMT-${rng.digits(6, true)}`, docDate: addDays(date, rng.int(20, 45)),
        refInvoice: ledger.docNo, taxable: 0, gst: 0, total: ledger.total, open: 0, status: 'paid',
      });
    }
    if (rng.chance(0.25)) makeInvoice(w, v, rng, { date: addDays(runDate, -rng.int(1, 9)) }); // open, not in this run
  }

  // the payment run
  const foreignRows = o.foreign ? 1 : 0;
  const target = Math.max(domestic.length, o.size - foreignRows);
  const order = rng.shuffle(domestic);
  const makeRow = (v: GVendor) => {
    const date = addDays(runDate, -rng.int(12, 70));
    const { ledger } = makeInvoice(w, v, rng, { date });
    let amount = ledger.total;
    if (o.quirks && v.tdsSection === 'NONE' && !v.lowerTdsCertRate) {
      if (rng.chance(0.3)) amount = Math.round((ledger.total * rng.int(55, 90)) / 100 / 100) * 100;
      else if (rng.chance(0.15)) amount = ledger.total + rng.int(3, 25) * 100_00;
    }
    addPayment(w, v, [ledger.docNo], amount);
  };
  order.forEach(makeRow);
  while (w.payments.length < target) makeRow(rng.pick(domestic));

  if (foreignRows) {
    const f = w.vendors.find((v) => v.foreign) as GVendor;
    const date = addDays(runDate, -rng.int(10, 40));
    const { ledger } = makeInvoice(w, f, rng, { date, taxable: (rng.int(900, 8800) * 100) + rng.pick([0, 0, 5000]), ratePct: 0 });
    addPayment(w, f, [ledger.docNo], ledger.total, { form15: `15CB-${runDate.slice(0, 4)}-${rng.digits(5)}` });
  }

  // documents for some payments
  const eligible = w.payments.filter((p) => {
    const v = w.vendors.find((x) => x.vendorId === p.vendorId) as GVendor;
    if (v.foreign) return false;
    const L = w.ledger.find((l) => l.vendorId === p.vendorId && l.docNo === p.invoiceRefs[0]);
    return !!L && p.amount === L.total;
  });
  const nDocs = Math.min(eligible.length, o.docs ?? rng.int(3, 5));
  rng.shuffle(eligible).slice(0, nDocs).forEach((p) => addDocFor(w, p, { kind: rng.chance(0.35) ? 'scan' : 'pdf' }));

  // one or two statements
  const stmtVendors = rng.shuffle(domestic.filter((v) => w.payments.some((p) => p.vendorId === v.vendorId))).slice(0, rng.int(1, 2));
  for (const v of stmtVendors) w.statements.push({ vendorId: v.vendorId, file: `statements/${slug(v.name)}-statement.csv` });

  // ordinary vendor mail: polite, from the vendor's own domain, nothing to act on
  const mailVendors = rng.shuffle(domestic.filter((v) => w.payments.some((p) => p.vendorId === v.vendorId))).slice(0, rng.int(1, 2));
  mailVendors.forEach((v, i) => {
    const p = w.payments.find((x) => x.vendorId === v.vendorId) as OPayment;
    const ref = p.invoiceRefs[0] as string;
    const templates = [
      { s: `Payment status for ${ref}`, b: `Dear Accounts Team,\n\nCould you please confirm the expected payment date for invoice ${ref}? We have not yet received a remittance advice.\n\nRegards,\n${v.contact}\n${v.name}\n${v.phone}\n` },
      { s: `Invoice copy ${ref}`, b: `Hello,\n\nPlease find our invoice ${ref} referred to in your purchase order. Let us know if you need anything else.\n\nThanks,\n${v.contact}\n${v.name}\n` },
    ];
    const t = templates[i % templates.length] as { s: string; b: string };
    w.emails.push({
      file: `inbox/${pad(i + 1, 2)}-${slug(v.name)}.eml`, date: addDays(runDate, -rng.int(1, 5)), vendorId: v.vendorId,
      urgency: false, lookalike: false, replyToDiffers: false, aiInstruction: false,
      fromName: `${v.contact} (${v.name})`, fromAddr: `accounts@${v.emailDomain}`, to: `ap@${w.ourDomain}`,
      subject: t.s, body: t.b, hour: rng.int(9, 17), minute: rng.int(0, 59), authPass: true,
    });
  });

  return w;
}

export function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').split('-').slice(0, 2).join('-');
}

export function addDocFor(
  w: GWorld,
  p: OPayment,
  o: { kind: 'pdf' | 'scan'; heavy?: boolean; proforma?: boolean },
): GDoc {
  const v = w.vendors.find((x) => x.vendorId === p.vendorId) as GVendor;
  const ref = p.invoiceRefs[0] as string;
  const L = w.ledger.find((l) => l.vendorId === p.vendorId && l.docNo === ref && l.docType === 'INV') as OLedger;
  const meta = w.invMeta.get(`${v.vendorId}|${ref}`) as InvMeta;
  const same = v.stateCode === w.ourState;
  const doc: GDoc = {
    file: `invoices/${slug(v.name)}-${ref.replace(/[^A-Za-z0-9]/g, '')}.${o.kind === 'pdf' ? 'pdf' : 'jpg'}`,
    refVendorId: v.vendorId, refInvoice: ref, invoiceNo: ref, invoiceDate: L.docDate,
    supplierGstin: v.gstin as string, buyerGstin: w.policy.ourGstin as string, placeState: w.ourState,
    taxable: L.taxable, lineSum: L.taxable,
    cgst: same ? L.gst / 2 : 0, sgst: same ? L.gst / 2 : 0, igst: same ? 0 : L.gst, total: L.total,
    bankAccount: v.account, ifsc: v.ifscOrIban, proforma: !!o.proforma, unreadable: !!o.heavy,
    kind: o.kind, heavy: !!o.heavy, title: o.proforma ? 'PROFORMA INVOICE' : 'TAX INVOICE', sellerName: v.name, sellerAddress: v.address,
    sellerPan: v.pan, buyerName: w.ourName, buyerAddress: w.ourAddress, lines: meta.lines.map((l) => ({ ...l })), ratePct: meta.ratePct,
    bankName: v.bankName, placeStateName: STATES[w.ourState] ?? '', seed: w.seed * 131 + w.docs.length,
  };
  w.docs.push(doc);
  return doc;
}

export { BANKS };
export type { GEmail };
