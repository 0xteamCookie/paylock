import type { DatabaseSync } from 'node:sqlite';
import type { Currency } from '../../../core/src/types.js';
import { CashfreeBank } from './cashfree.js';
import { MockBank } from './mock.js';
import type { BankAdapter } from './types.js';
import { WiseBank } from './wise.js';

export * from './types.js';
export { MockBank, CashfreeBank, WiseBank };

/**
 * Picks the adapter for a currency. INR uses PAYLOCK_BANK (mock | cashfree). GBP uses Wise only when
 * PAYLOCK_BANK_GBP=wise. Everything else is the mock bank.
 */
export function bankFor(
  currency: Currency,
  db: DatabaseSync,
  mode = process.env.PAYLOCK_BANK ?? 'mock',
  gbpMode = process.env.PAYLOCK_BANK_GBP ?? 'mock',
): BankAdapter {
  const mock = new MockBank(db);
  if (currency === 'INR') return mode === 'cashfree' ? new CashfreeBank() : mock;
  if (currency === 'GBP' && gbpMode === 'wise') return new WiseBank(mock);
  return mock;
}

/** The adapter behind verify_bank_account: Cashfree when PAYLOCK_BANK=cashfree and keys are set, else none. */
export function verifierFor(mode = process.env.PAYLOCK_BANK ?? 'mock'): CashfreeBank | undefined {
  if (mode !== 'cashfree') return undefined;
  const b = new CashfreeBank();
  return b.configured ? b : undefined;
}
