// Statement reconciliation: informational, never changes a decision.
import { daysBetween, normaliseInvoiceNo } from './parse.js';
import type { CaseInput, IsoDate, LedgerEntry, Minor, ReconClass, SourceRef, StatementLine, StatementReconciliation } from './types.js';

type Kind = 'OPENING' | 'INV' | 'CN' | 'DN' | 'PMT' | 'TDS' | 'OTHER';

function kindOf(t: string): Kind {
  const s = String(t ?? '').trim().toUpperCase().replace(/[^A-Z]/g, '');
  if (s.startsWith('OPEN')) return 'OPENING';
  if (s === 'INV' || s.startsWith('INVOICE') || s === 'BILL') return 'INV';
  if (s === 'CN' || s.startsWith('CREDIT')) return 'CN';
  if (s === 'DN' || s.startsWith('DEBIT')) return 'DN';
  if (s === 'PMT' || s.startsWith('PAY') || s === 'RECEIPT') return 'PMT';
  if (s.startsWith('TDS')) return 'TDS';
  return 'OTHER';
}

const sign = (k: Kind): number => (k === 'INV' || k === 'OPENING' ? 1 : k === 'OTHER' ? 0 : -1);

export function reconcileStatement(input: CaseInput, vendorId: string, statement: StatementLine[], statementFile: string, statementDate?: IsoDate): StatementReconciliation {
  const vk = vendorId.trim().toLowerCase();
  const lines = statement.map((l) => ({ l, k: kindOf(l.type), amt: Math.abs(l.amount) }));
  const dates = lines.map((x) => x.l.date).filter(Boolean).sort();
  const first = dates[0];
  // The closing balance is as of the statement date. Without one, the cut-off is the end of the month of the last line.
  const lastLine = dates[dates.length - 1];
  const cutoff = statementDate ? statementDate : lastLine ? new Date(Date.UTC(Number(lastLine.slice(0, 4)), Number(lastLine.slice(5, 7)), 0)).toISOString().slice(0, 10) : undefined;
  const stmtBalance = lines.reduce((a, x) => a + sign(x.k) * x.amt, 0);

  const ledgerAll = input.ledger.filter((e) => e.vendorId.trim().toLowerCase() === vk && e.status !== 'cancelled' && (!cutoff || e.docDate <= cutoff));
  const lk = (e: LedgerEntry): Kind => (e.docType === 'INV' ? 'INV' : e.docType === 'CN' ? 'CN' : e.docType === 'DN' ? 'DN' : e.docType === 'PMT' ? 'PMT' : 'TDS');
  const ledgerBalance = ledgerAll.reduce((a, e) => a + sign(lk(e)) * Math.abs(e.total), 0);
  const diff = stmtBalance - ledgerBalance;

  const result: StatementReconciliation = { vendorId, statementFile, statementBalance: stmtBalance, ledgerBalance, items: [], residual: diff, ...(statementDate ? { statementDate } : {}) };

  // Opening balances must agree, else stop
  const opening = lines.find((x) => x.k === 'OPENING');
  let ledger = ledgerAll;
  if (opening && first) {
    const before = ledgerAll.filter((e) => e.docDate < first);
    const ledgerOpening = before.reduce((a, e) => a + sign(lk(e)) * Math.abs(e.total), 0);
    if (ledgerOpening !== opening.amt) {
      result.openingDiff = opening.amt - ledgerOpening;
      return result;
    }
    ledger = ledgerAll.filter((e) => e.docDate >= first);
  }

  const items: StatementReconciliation['items'] = [];
  const addItem = (cls: ReconClass, docNo: string | undefined, amount: Minor, sources: SourceRef[]) => {
    if (amount === 0 && cls !== 'DISPUTED') return;
    items.push({ cls, ...(docNo ? { docNo } : {}), amount, sources });
  };

  const usedLedger = new Set<LedgerEntry>();
  const body = lines.filter((x) => x.k !== 'OPENING');

  // Invoices, credit notes, debit notes: match by type and normalised number
  const seenStmt = new Set<string>();
  for (const x of body) {
    if (x.k !== 'INV' && x.k !== 'CN' && x.k !== 'DN') continue;
    const n = normaliseInvoiceNo(x.l.docNo);
    const dupKey = `${x.k}|${n}`;
    if (seenStmt.has(dupKey)) {
      addItem('DUPLICATE_ON_STATEMENT', x.l.docNo, sign(x.k) === 1 ? x.amt : -x.amt, [x.l.source]);
      continue;
    }
    seenStmt.add(dupKey);
    const m = ledger.find((e) => !usedLedger.has(e) && lk(e) === x.k && normaliseInvoiceNo(e.docNo) === n);
    if (m) {
      usedLedger.add(m);
      const effect = sign(x.k) * (x.amt - Math.abs(m.total));
      addItem(m.status === 'disputed' ? 'DISPUTED' : 'AMOUNT_DIFFERENCE', x.l.docNo, effect, [x.l.source, m.source]);
    } else if (x.k === 'INV') {
      addItem('THEIR_INVOICE_NOT_IN_BOOKS', x.l.docNo, x.amt, [x.l.source]);
    } else {
      addItem('CREDIT_NOTE_ONE_SIDE', x.l.docNo, -x.amt, [x.l.source]);
    }
  }

  // Payments: match by amount, then nearest date
  const stmtPay = body.filter((x) => x.k === 'PMT');
  const ledgerPay = ledger.filter((e) => lk(e) === 'PMT');
  const stmtLeft: typeof stmtPay = [];
  for (const x of stmtPay) {
    const cands = ledgerPay.filter((e) => !usedLedger.has(e) && Math.abs(e.total) === x.amt);
    cands.sort((a, b) => Math.abs(daysBetween(a.docDate, x.l.date)) - Math.abs(daysBetween(b.docDate, x.l.date)));
    const m = cands[0];
    if (m) usedLedger.add(m);
    else stmtLeft.push(x);
  }
  for (const x of stmtLeft) addItem('AMOUNT_DIFFERENCE', x.l.docNo || undefined, -x.amt, [x.l.source]);

  // TDS lines match statement TDS lines by amount (rare), else not booked by supplier
  const stmtTds = body.filter((x) => x.k === 'TDS');
  for (const e of ledger.filter((e) => lk(e) === 'TDS')) {
    const i = stmtTds.findIndex((x) => x.amt === Math.abs(e.total));
    if (i >= 0) {
      stmtTds.splice(i, 1);
      usedLedger.add(e);
    }
  }
  for (const x of stmtTds) addItem('AMOUNT_DIFFERENCE', x.l.docNo || undefined, -x.amt, [x.l.source]);

  // Whatever is left on our side
  for (const e of ledger) {
    if (usedLedger.has(e)) continue;
    const amt = Math.abs(e.total);
    switch (lk(e)) {
      case 'PMT': addItem('OUR_PAYMENT_IN_TRANSIT', e.docNo, amt, [e.source]); break;
      case 'TDS': addItem('TDS_NOT_BOOKED_BY_SUPPLIER', e.docNo, amt, [e.source]); break;
      case 'DN': addItem('OUR_DEBIT_NOTE_NOT_BOOKED', e.docNo, amt, [e.source]); break;
      case 'CN': addItem('CREDIT_NOTE_ONE_SIDE', e.docNo, amt, [e.source]); break;
      default: addItem('AMOUNT_DIFFERENCE', e.docNo, -amt, [e.source]); break;
    }
  }

  result.items = items;
  result.residual = diff - items.reduce((a, i) => a + i.amount, 0);
  return result;
}
