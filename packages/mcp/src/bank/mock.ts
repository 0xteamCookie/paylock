// Mock bank with deterministic outcomes, using Cashfree-style test accounts.
//   account ending 1190           -> INVALID_ACCOUNT (verify fails, payout FAILED)
//   account 7766666351000         -> PENDING first, then FAILED on the next status read
//   anything else                 -> SUCCESS
import type { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import type { BankAdapter, BankPayRow, PayoutResult, PayoutStatus, VerifyResult } from './types.js';

export const MOCK_INVALID_SUFFIX = '1190';
export const MOCK_PENDING_FAIL_ACCOUNT = '7766666351000';

export class MockBank implements BankAdapter {
  readonly name: string = 'mock';

  constructor(private db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS mock_payouts (
      payoutId TEXT PRIMARY KEY, reference TEXT, account TEXT, amount INTEGER, currency TEXT,
      status TEXT NOT NULL, reason TEXT, polls INTEGER NOT NULL DEFAULT 0)`);
  }

  async verifyAccount(account: string, _ifsc: string, _name: string): Promise<VerifyResult> {
    if (account.endsWith(MOCK_INVALID_SUFFIX)) return { ok: false, reason: 'INVALID_ACCOUNT', provider: this.name };
    return { ok: true, nameMatchScore: 100, provider: this.name };
  }

  async pay(rows: BankPayRow[]): Promise<PayoutResult[]> {
    const out: PayoutResult[] = [];
    for (const r of rows) {
      // Same reference gives the same payout id, so a repeated call cannot pay twice.
      const payoutId = `mock_${createHash('sha256').update(r.reference).digest('hex').slice(0, 12)}`;
      const existing = this.db.prepare('SELECT status, reason FROM mock_payouts WHERE payoutId=?').get(payoutId) as { status: PayoutStatus; reason: string | null } | undefined;
      if (existing) {
        out.push({ rowId: r.rowId, payoutId, status: existing.status, reason: existing.reason ?? undefined, provider: this.name });
        continue;
      }
      let status: PayoutStatus = 'SUCCESS';
      let reason: string | undefined;
      if (r.account.endsWith(MOCK_INVALID_SUFFIX)) {
        status = 'FAILED';
        reason = 'INVALID_ACCOUNT';
      } else if (r.account === MOCK_PENDING_FAIL_ACCOUNT) {
        status = 'PENDING';
      }
      this.db.prepare('INSERT INTO mock_payouts(payoutId,reference,account,amount,currency,status,reason) VALUES(?,?,?,?,?,?,?)')
        .run(payoutId, r.reference, r.account, r.amount, r.currency, status, reason ?? null);
      out.push({ rowId: r.rowId, payoutId, status, reason, provider: this.name });
    }
    return out;
  }

  async status(payoutId: string): Promise<{ status: PayoutStatus; reason?: string }> {
    const r = this.db.prepare('SELECT status, reason, account, polls FROM mock_payouts WHERE payoutId=?').get(payoutId) as
      { status: PayoutStatus; reason: string | null; account: string; polls: number } | undefined;
    if (!r) return { status: 'FAILED', reason: 'UNKNOWN_PAYOUT' };
    if (r.status === 'PENDING') {
      this.db.prepare("UPDATE mock_payouts SET status='FAILED', reason='BENEFICIARY_BANK_REJECTED', polls=polls+1 WHERE payoutId=?").run(payoutId);
      return { status: 'FAILED', reason: 'BENEFICIARY_BANK_REJECTED' };
    }
    return { status: r.status, reason: r.reason ?? undefined };
  }
}
