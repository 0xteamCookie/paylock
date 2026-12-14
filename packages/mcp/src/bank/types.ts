// Bank adapter contract. Adapters are called only after the gate and the person's approval.
import type { Currency, Minor, PayMode } from '../../../core/src/types.js';

export interface VerifyResult {
  ok: boolean;
  /** Plain reason when not ok, e.g. INVALID_ACCOUNT. */
  reason?: string;
  /** Name-match score 0..100 when the provider gives one. */
  nameMatchScore?: number;
  /** Account holder name as the bank has it, when the provider gives one. */
  nameAtBank?: string;
  /** Provider's match class, e.g. DIRECT_MATCH or NO_MATCH. */
  nameMatchResult?: string;
  /** True when the provider could not check (product not enabled, no wallet balance). Not a verdict on the account. */
  notAvailable?: boolean;
  provider: string;
}

export interface BankPayRow {
  rowId: number;
  vendorId: string;
  beneficiaryName: string;
  account: string;
  ifscOrIban: string;
  bic?: string;
  mode: PayMode;
  currency: Currency;
  amount: Minor;
  /** Our reference, unique per run and row. */
  reference: string;
}

export type PayoutStatus = 'SUCCESS' | 'PENDING' | 'FAILED' | 'REVERSED';

export interface PayoutResult {
  rowId: number;
  payoutId: string;
  status: PayoutStatus;
  reason?: string;
  provider: string;
}

export interface BankAdapter {
  readonly name: string;
  verifyAccount(account: string, ifscOrIban: string, name: string): Promise<VerifyResult>;
  pay(rows: BankPayRow[]): Promise<PayoutResult[]>;
  /** Re-read the status of an earlier payout (pending ones move on). */
  status?(payoutId: string): Promise<{ status: PayoutStatus; reason?: string }>;
}
