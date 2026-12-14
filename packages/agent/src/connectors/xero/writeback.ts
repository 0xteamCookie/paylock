// After a run ends: write the outcome back to Xero, only for runs whose case folder came from a Xero sync.
//   paid (RELEASE) and adjusted rows -> a Payment against the bill (the payable amount), and a History note for ADJUST
//   held rows                        -> a History note "HELD: <primary reason>, Paylock run <runId>"
// A row is paid only if it has a payout in the run store that did not fail. Each row is written once (writeback.json in the run folder).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { Store } from '../../../../mcp/src/store.js';
import type { PaymentDecision } from '../../../../core/src/types.js';
import type { XeroClient } from './client.js';
import type { SourceFile } from './sync.js';

const NOTE_MAX = 249;

export function readSource(caseDir: string): SourceFile | undefined {
  try {
    const v = JSON.parse(readFileSync(path.join(caseDir, 'source.json'), 'utf8')) as SourceFile;
    return v.source === 'xero' && Array.isArray(v.rows) ? v : undefined;
  } catch {
    return undefined;
  }
}

export function note(text: string): string {
  return text.length <= NOTE_MAX ? text : `${text.slice(0, NOTE_MAX - 1)}…`;
}

const minor = (n: number): number => Math.round(n) / 100;

export interface PaymentBody {
  Invoice: { InvoiceID: string };
  Account: { AccountID: string };
  Amount: number;
  Date: string;
  Reference: string;
}

export function paymentBody(invoiceId: string, accountId: string, amountMinor: number, date: string, runId: string): PaymentBody {
  return { Invoice: { InvoiceID: invoiceId }, Account: { AccountID: accountId }, Amount: minor(amountMinor), Date: date, Reference: `Paylock ${runId}` };
}

export function heldNote(d: Pick<PaymentDecision, 'primaryReason'>, runId: string): string {
  return note(`HELD: ${d.primaryReason ?? 'held for review'}, Paylock run ${runId}`);
}

export function adjustNote(d: Pick<PaymentDecision, 'requestedAmount' | 'payableAmount' | 'currency' | 'primaryReason'>, runId: string): string {
  return note(`ADJUSTED: paid ${d.currency} ${minor(d.payableAmount).toFixed(2)} of ${minor(d.requestedAmount).toFixed(2)}${d.primaryReason ? ` (${d.primaryReason})` : ''}, Paylock run ${runId}`);
}

export interface WriteBackResult {
  paid: number[];
  adjusted: number[];
  held: number[];
  skipped: { rowId: number; reason: string }[];
}

async function bankAccountId(client: XeroClient): Promise<string> {
  const r = await client.get<{ Accounts?: { AccountID: string; Status?: string }[] }>('/Accounts', { where: 'Type=="BANK"' });
  const a = (r.Accounts ?? []).find((x) => x.Status !== 'ARCHIVED') ?? r.Accounts?.[0];
  if (!a) throw new Error('The Xero organisation has no bank account to record payments against.');
  return a.AccountID;
}

export async function writeBackRun(client: XeroClient, o: { caseDir: string; runId: string; runsDir: string; today?: () => Date }): Promise<WriteBackResult | undefined> {
  const source = readSource(o.caseDir);
  const runDir = path.join(o.runsDir, o.runId);
  const decisionsFile = path.join(runDir, 'decisions.json');
  if (!source || !existsSync(decisionsFile) || !Store.exists(o.runId, o.runsDir)) return undefined;

  const decisions = (JSON.parse(readFileSync(decisionsFile, 'utf8')) as { result: { decisions: PaymentDecision[] } }).result.decisions;
  const doneFile = path.join(runDir, 'xero-writeback.json');
  const done: number[] = existsSync(doneFile) ? (JSON.parse(readFileSync(doneFile, 'utf8')) as number[]) : [];
  const store = new Store(o.runId, o.runsDir);
  let payouts: ReturnType<Store['allPayouts']>;
  try {
    payouts = store.allPayouts();
  } finally {
    store.db.close();
  }
  const paidRows = new Map(payouts.filter((p) => p.status !== 'FAILED').map((p) => [p.rowId, p]));
  const date = (o.today?.() ?? new Date()).toISOString().slice(0, 10);
  const out: WriteBackResult = { paid: [], adjusted: [], held: [], skipped: [] };
  let accountId: string | undefined;

  for (const d of decisions) {
    if (done.includes(d.rowId)) continue;
    const row = source.rows.find((r) => r.rowId === d.rowId);
    if (!row) continue;
    try {
      if (d.decision === 'HOLD') {
        await client.request('PUT', `/Invoices/${row.invoiceId}/History`, { json: { HistoryRecords: [{ Details: heldNote(d, o.runId) }] } });
        out.held.push(d.rowId);
      } else {
        const payout = paidRows.get(d.rowId);
        if (!payout) {
          out.skipped.push({ rowId: d.rowId, reason: 'no payout was made for this row' });
          continue;
        }
        accountId ??= await bankAccountId(client);
        await client.request('PUT', '/Payments', { json: paymentBody(row.invoiceId, accountId, payout.amount, date, o.runId) });
        if (d.decision === 'ADJUST') {
          await client.request('PUT', `/Invoices/${row.invoiceId}/History`, { json: { HistoryRecords: [{ Details: adjustNote(d, o.runId) }] } });
          out.adjusted.push(d.rowId);
        } else out.paid.push(d.rowId);
      }
      done.push(d.rowId);
      writeFileSync(doneFile, JSON.stringify(done));
    } catch (e) {
      out.skipped.push({ rowId: d.rowId, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}
