// The approval card of release_payments. The approver sees only the tool arguments, so the arguments carry
// everything a person needs: who is paid, how much, which account (last 4 digits), the total, what was left out,
// and a hash of the decisions file. The server rebuilds the card from the stored decisions and refuses any difference.
import { createHash } from 'node:crypto';
import type { CaseInput } from '../../core/src/types.js';
import type { DecisionsFile } from './gate.js';
import { canonical, ToolFail } from './util.js';

export interface CardPayment {
  rowId: number;
  vendor: string;
  currency: string;
  amount: string; // "1,23,456.00"
  account: string; // "XXXX1234"
}

export interface CardExcluded {
  rowId: number;
  vendor: string;
  reason: string;
}

export interface ReleaseCard {
  rowIds: number[];
  dualApproval: boolean;
  payments: CardPayment[];
  total: string;
  excluded: { count: number; rows: CardExcluded[] };
  decisionsHash: string;
}

/** sha256 of the decisions file in canonical form (keys sorted). */
export function decisionsHash(d: DecisionsFile): string {
  return createHash('sha256').update(JSON.stringify(canonical(d))).digest('hex');
}

/** Indian digit grouping: 12345678 paise -> "1,23,456.78". */
export function formatInr(minor: number): string {
  const neg = minor < 0;
  const a = Math.abs(minor);
  const whole = String(Math.floor(a / 100));
  const frac = String(a % 100).padStart(2, '0');
  const last3 = whole.slice(-3);
  const rest = whole.slice(0, -3);
  const grouped = rest ? `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}` : last3;
  return `${neg ? '-' : ''}${grouped}.${frac}`;
}

export function maskAccount(account: string): string {
  const s = String(account ?? '').replace(/[^A-Za-z0-9]/g, '');
  return `XXXX${s.slice(-4)}`;
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);

/** Rows that can be paid under this decisions file. Rows already paid are not filtered here. */
export function releasableRowIds(d: DecisionsFile): number[] {
  return d.result.decisions.filter((x) => x.decision !== 'HOLD' && x.payableAmount > 0).map((x) => x.rowId);
}

/** The card for these rows, built only from the decisions file and the loaded case. Throws if a row cannot be paid. */
export function buildCard(d: DecisionsFile, input: CaseInput, rowIds: number[]): ReleaseCard {
  const ids = [...new Set(rowIds)].sort((a, b) => a - b);
  const vendorName = (id: string) => input.vendors.find((v) => v.vendorId === id)?.name ?? id;
  const payments: CardPayment[] = ids.map((rowId) => {
    const x = d.result.decisions.find((y) => y.rowId === rowId);
    const pay = input.payments.find((p) => p.rowId === rowId);
    if (!x || !pay) throw new ToolFail(`Row ${rowId} is not in decisions.json.`, 'Only rows decided by propose_decisions can be released.');
    if (x.decision === 'HOLD' || !(x.payableAmount > 0)) throw new ToolFail(`Row ${rowId} cannot be paid.`, 'Leave this row out.');
    return { rowId, vendor: vendorName(x.vendorId), currency: x.currency, amount: formatInr(x.payableAmount), account: maskAccount(pay.account) };
  });

  const byCur = new Map<string, number>();
  for (const id of ids) {
    const x = d.result.decisions.find((y) => y.rowId === id)!;
    byCur.set(x.currency, (byCur.get(x.currency) ?? 0) + x.payableAmount);
  }
  const total = [...byCur.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([c, m]) => (byCur.size === 1 && c === 'INR' ? formatInr(m) : `${c} ${formatInr(m)}`)).join(' + ');

  const rows: CardExcluded[] = d.result.decisions
    .filter((x) => x.decision === 'HOLD' || !(x.payableAmount > 0))
    .map((x) => {
      const hit = x.hits.find((h) => h.severity === 'hold') ?? x.hits[0];
      const why = x.decision === 'HOLD' ? `Held${x.primaryReason ? ` (${x.primaryReason})` : ''}` : 'Nothing to pay';
      return { rowId: x.rowId, vendor: vendorName(x.vendorId), reason: cut(hit ? `${why}: ${hit.message}` : why, 110) };
    })
    .sort((a, b) => a.rowId - b.rowId);

  const dualCount = ids.filter((id) => d.result.decisions.find((y) => y.rowId === id)?.needsDualApproval).length;
  return {
    rowIds: ids, dualApproval: dualCount > 0 && dualCount === ids.length, payments, total,
    excluded: { count: rows.length, rows }, decisionsHash: decisionsHash(d),
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/** Refuses the call if any card field differs from the card rebuilt from the stored decisions. */
export function verifyCard(given: Partial<ReleaseCard>, expected: ReleaseCard): void {
  const hint = 'Do not retype or edit the card. Copy the release_payments arguments exactly from the releaseCalls of propose_decisions (or from get_release_card).';
  const bad = (what: string) => new ToolFail(`The approval card does not match the stored decisions: ${what}.`, hint);
  if (given.decisionsHash !== expected.decisionsHash) throw bad('the decisions hash differs, or decisions were written again since the card was made');
  const gp = given.payments ?? [];
  if (!same(gp.map((p) => p.rowId), expected.payments.map((p) => p.rowId))) throw bad('the rows on the card are not the rows in rowIds');
  for (const e of expected.payments) {
    const g = gp.find((p) => p.rowId === e.rowId)!;
    if (g.vendor !== e.vendor) throw bad(`vendor name for row ${e.rowId} is "${g.vendor}", expected "${e.vendor}"`);
    if (g.amount !== e.amount || g.currency !== e.currency) throw bad(`amount for row ${e.rowId} is ${g.currency} ${g.amount}, expected ${e.currency} ${e.amount}`);
    if (g.account !== e.account) throw bad(`account for row ${e.rowId} is ${g.account}, expected ${e.account}`);
  }
  if (given.total !== expected.total) throw bad(`total is ${given.total}, expected ${expected.total}`);
  if (given.dualApproval !== expected.dualApproval) throw bad('the dual approval flag differs');
  if (given.excluded?.count !== expected.excluded.count || !same(given.excluded?.rows, expected.excluded.rows)) {
    throw bad('the list of excluded or held rows differs');
  }
}
