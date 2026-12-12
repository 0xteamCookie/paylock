// Write-side logic: release_payments, denial markers, vendor bank updates. Pure of MCP, testable.
import fs from 'node:fs';
import path from 'node:path';
import type { Currency } from '../../core/src/types.js';
import { appendAudit } from './audit.js';
import type { BankAdapter, BankPayRow, PayoutResult } from './bank/types.js';
import { buildCard, verifyCard, type ReleaseCard } from './card.js';
import { readDecisions } from './gate.js';
import { effectiveEnv } from './workspaceData.js';
import type { PayoutRecord, Store } from './store.js';
import { canonical, formatMinor, sha, ToolFail } from './util.js';

// ---------- denial markers ----------

/** Strip any "server__" or "server:" prefix a client puts on a tool name. */
export function baseToolName(tool: string): string {
  const parts = tool.split(/__|[/:.]/);
  return parts[parts.length - 1] ?? tool;
}

export function denialHash(tool: string, args: Record<string, unknown>): string {
  const a: Record<string, unknown> = { ...args };
  delete a.approverNote; // free text added at approval time, not part of what was denied
  if (Array.isArray(a.rowIds)) a.rowIds = [...(a.rowIds as number[])].map(Number).sort((x, y) => x - y);
  return sha(JSON.stringify(canonical({ tool: baseToolName(tool), args: a })));
}

export function recordDenial(store: Store, tool: string, args: unknown, reason?: string): void {
  const a = typeof args === 'string' ? (JSON.parse(args) as Record<string, unknown>) : (args as Record<string, unknown>);
  store.addDenial(denialHash(tool, a), baseToolName(tool), a, reason);
  appendAudit(store.runDir, store.runId, 'approvals', { tool: baseToolName(tool), outcome: 'denied', reason: reason ?? null });
}

export function assertNotDenied(store: Store, tool: string, args: Record<string, unknown>): void {
  const d = store.getDenial(denialHash(tool, args));
  if (d) {
    throw new ToolFail(
      `${baseToolName(tool)} was denied earlier (${d.at}${d.reason ? `: ${d.reason}` : ''}); do not retry.`,
      'The approver said no to exactly this request. Do not repeat it. Hold the payment or tell the user what was denied.',
    );
  }
}

// ---------- release ----------

/** The approval card (copied from propose_decisions) plus an optional note. Every card field is checked against decisions.json. */
export interface ReleaseArgs extends ReleaseCard {
  approverNote?: string;
}

/** Bank mode: the INR adapter, plus any other rail a currency is routed to. Anything but "mock" calls a real provider. */
export function bankMode(env: NodeJS.ProcessEnv = effectiveEnv()): string {
  const inr = env.PAYLOCK_BANK ?? 'mock';
  const extra = (['GBP', 'EUR', 'USD'] as const).map((c) => env[`PAYLOCK_BANK_${c}`]?.trim().toLowerCase()).filter((r) => r && r !== 'mock');
  if (inr === 'mock' && extra.length) return `mock+${[...new Set(extra)].join('+')}`;
  return inr;
}

export interface ReleaseRow {
  rowId: number;
  vendorId: string;
  amount: number;
  currency: Currency;
  payoutId: string;
  status: string;
  provider: string;
  reason?: string;
}

export interface ReleaseResult {
  runId: string;
  idempotencyKey: string;
  dualApproved: boolean;
  released: ReleaseRow[];
  failed: ReleaseRow[];
  bankUploadFile: string;
  idempotentReplay?: boolean;
}

const CSV_HEADER = 'run_id,row_id,vendor_id,beneficiary_name,account_number,ifsc_or_iban,bic,mode,currency,amount,reference,payout_id,status,released_at,dual_approved';

function csv(v: unknown): string {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function releasePayments(store: Store, args: ReleaseArgs, bankFor: (c: Currency) => BankAdapter, mode: string = bankMode()): Promise<ReleaseResult> {
  const rowIds = [...new Set(args.rowIds)].sort((a, b) => a - b);
  if (rowIds.length === 0) throw new ToolFail('rowIds is empty.', 'Pass the row ids from propose_decisions that you want to pay.');
  assertNotDenied(store, 'release_payments', { ...args, runId: store.runId, rowIds });

  const key = `${store.runId}:${rowIds.join(',')}`;
  const prev = store.getIdem(key) as ReleaseResult | undefined;
  if (prev) return { ...prev, idempotentReplay: true };

  const decisions = readDecisions(store.runDir);
  if (!decisions) {
    throw new ToolFail('No decisions.json for this run.', 'Call propose_decisions first. Nothing can be released before the gate has run.');
  }
  const input = store.getCase();
  const holds = store.getHolds();
  const changes = store.getBankChanges();

  const rows = rowIds.map((rowId) => {
    const d = decisions.result.decisions.find((x) => x.rowId === rowId);
    if (!d) throw new ToolFail(`Row ${rowId} is not in decisions.json.`, 'Only rows decided by propose_decisions can be released. Check the row id.');
    if (d.decision === 'HOLD') {
      throw new ToolFail(`Row ${rowId} is on HOLD (${d.primaryReason ?? 'see decisions'}). It cannot be released.`, 'Remove this row from the call. A hold can only be cleared by fixing the cause and running propose_decisions again.');
    }
    if (holds.has(rowId)) {
      throw new ToolFail(`Row ${rowId} was put on hold: ${holds.get(rowId)}.`, 'Run propose_decisions again after the hold is resolved, or leave the row out.');
    }
    if (!(d.payableAmount > 0)) throw new ToolFail(`Row ${rowId} has nothing payable.`, 'Leave this row out.');
    const existing = store.getPayout(rowId);
    if (existing && existing.status !== 'FAILED') {
      throw new ToolFail(`Row ${rowId} was already paid (payout ${existing.payoutId}, ${existing.status}).`, 'Do not pay a row twice. Leave it out.');
    }
    const pay = input.payments.find((p) => p.rowId === rowId);
    if (!pay) throw new ToolFail(`Row ${rowId} is not in the payment run.`, 'Check the row id.');
    const changedAfter = changes.find((c) => c.vendorId === d.vendorId && c.at > decisions.writtenAt);
    if (changedAfter) {
      throw new ToolFail(`The bank details of vendor ${d.vendorId} changed after decisions were written.`, 'Call propose_decisions again so the checks run on the new details.');
    }
    return { d, pay };
  });

  const dual = rows.filter((r) => r.d.needsDualApproval);
  if (dual.length > 0 && dual.length < rows.length) {
    throw new ToolFail(
      `Rows ${dual.map((r) => r.d.rowId).join(', ')} need dual approval and must be released on their own.`,
      'Call release_payments with only the dual-approval rows, and a separate call for the others.',
    );
  }
  const dualApproved = dual.length > 0;

  verifyCard(args, buildCard(decisions, input, rowIds));
  if (mode !== 'mock' && (store.isEvalAutoApproved() || process.env.PAYLOCK_EVAL_AUTO_APPROVE === '1')) {
    throw new ToolFail(
      `This run is set to approve payments automatically, which is only allowed with the mock bank (PAYLOCK_BANK is "${mode}").`,
      'Do not retry. A person must approve payments on a real bank. Start the run again without the eval auto-approve option.',
    );
  }

  const vendorName = (id: string) => input.vendors.find((v) => v.vendorId === id)?.name ?? id;
  const now = new Date().toISOString();
  const payRows: BankPayRow[] = rows.map(({ d, pay }) => ({
    rowId: d.rowId, vendorId: d.vendorId, beneficiaryName: vendorName(d.vendorId), account: pay.account,
    ifscOrIban: pay.ifscOrIban, bic: pay.bic, mode: pay.mode, currency: d.currency, amount: d.payableAmount,
    reference: `${store.runId}-${d.rowId}`,
  }));

  const results: PayoutResult[] = [];
  for (const currency of new Set(payRows.map((r) => r.currency))) {
    const bank = bankFor(currency);
    const batch: BankPayRow[] = [];
    for (const r of payRows.filter((x) => x.currency === currency)) {
      const v = await bank.verifyAccount(r.account, r.ifscOrIban, r.beneficiaryName);
      if (!v.ok) results.push({ rowId: r.rowId, payoutId: '', status: 'FAILED', reason: v.reason ?? 'ACCOUNT_NOT_VERIFIED', provider: v.provider });
      else batch.push(r);
    }
    if (batch.length) results.push(...(await bank.pay(batch)));
  }

  const released: ReleaseRow[] = [];
  const failed: ReleaseRow[] = [];
  const uploadLines: string[] = [];
  for (const res of results.sort((a, b) => a.rowId - b.rowId)) {
    const r = payRows.find((x) => x.rowId === res.rowId)!;
    const out: ReleaseRow = { rowId: r.rowId, vendorId: r.vendorId, amount: r.amount, currency: r.currency, payoutId: res.payoutId, status: res.status, provider: res.provider, reason: res.reason };
    const rec: PayoutRecord = { runId: store.runId, rowId: r.rowId, vendorId: r.vendorId, amount: r.amount, currency: r.currency, payoutId: res.payoutId, status: res.status, provider: res.provider, detail: res.reason, at: now };
    store.addPayout(rec);
    appendAudit(store.runDir, store.runId, 'payouts', { ...rec, dualApproved });
    if (res.status === 'FAILED') { failed.push(out); continue; }
    released.push(out);
    uploadLines.push([store.runId, r.rowId, r.vendorId, r.beneficiaryName, r.account, r.ifscOrIban, r.bic ?? '', r.mode, r.currency, formatMinor(r.amount), r.reference, res.payoutId, res.status, now, dualApproved].map(csv).join(','));
  }

  const file = path.join(store.runDir, 'bank_upload.csv');
  if (uploadLines.length) {
    if (!fs.existsSync(file)) fs.writeFileSync(file, CSV_HEADER + '\n');
    fs.appendFileSync(file, uploadLines.join('\n') + '\n');
  }
  appendAudit(store.runDir, store.runId, 'approvals', {
    tool: 'release_payments', outcome: 'approved', rowIds, dualApproved, approverNote: args.approverNote ?? null,
  });

  const result: ReleaseResult = { runId: store.runId, idempotencyKey: key, dualApproved, released, failed, bankUploadFile: file };
  if (failed.length === 0) store.setIdem(key, result);
  return result;
}

// ---------- vendor bank update ----------

export function updateVendorBank(
  store: Store,
  a: { vendorId: string; account: string; ifscOrIban: string; callbackEvidence: string },
  validators: { validateIfsc(s: string): boolean; validateIban(s: string): boolean },
): { vendorId: string; previous: { account: string; ifscOrIban: string }; current: { account: string; ifscOrIban: string }; bankVerifiedOn: string; note: string } {
  assertNotDenied(store, 'update_vendor_bank', { runId: store.runId, ...a });
  if (!a.callbackEvidence || a.callbackEvidence.trim().length < 15) {
    throw new ToolFail(
      'callbackEvidence is missing or too short.',
      'Describe the call-back made to a phone number from the vendor master (who, when, number used, what was confirmed). Without it the bank details cannot change.',
    );
  }
  const input = store.getCase();
  const vendor = input.vendors.find((v) => v.vendorId === a.vendorId);
  if (!vendor) throw new ToolFail(`Unknown vendor ${a.vendorId}.`, 'Use a vendorId from list_payments.');
  const code = a.ifscOrIban.trim().toUpperCase();
  if (!(validators.validateIfsc(code) || validators.validateIban(code))) {
    throw new ToolFail(`"${a.ifscOrIban}" is not a valid IFSC or IBAN.`, 'Check the code in the vendor request and try again.');
  }
  const previous = { account: vendor.account, ifscOrIban: vendor.ifscOrIban };
  vendor.account = a.account.trim();
  vendor.ifscOrIban = code;
  vendor.bankVerifiedOn = input.policy.runDate;
  store.setCase(input);
  const at = new Date().toISOString();
  store.addBankChange({ vendorId: a.vendorId, prevAccount: previous.account, prevIfscOrIban: previous.ifscOrIban, account: vendor.account, ifscOrIban: code, callbackEvidence: a.callbackEvidence, at });
  appendAudit(store.runDir, store.runId, 'events', { kind: 'vendor_bank_updated', vendorId: a.vendorId, previous, current: { account: vendor.account, ifscOrIban: code }, callbackEvidence: a.callbackEvidence });
  return {
    vendorId: a.vendorId, previous, current: { account: vendor.account, ifscOrIban: code }, bankVerifiedOn: input.policy.runDate,
    note: 'Recorded. Run propose_decisions again: earlier decisions for this vendor are no longer valid for release.',
  };
}
