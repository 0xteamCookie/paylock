import type { DatabaseSync } from 'node:sqlite';
import type { Currency } from '../../../core/src/types.js';
import { CashfreeBank } from './cashfree.js';
import { MockBank } from './mock.js';
import type { BankAdapter } from './types.js';
import { WiseBank } from './wise.js';

export * from './types.js';
export { MockBank, CashfreeBank, WiseBank };

/** Picks the adapter for a currency. INR uses PAYLOCK_BANK (mock | cashfree); GBP and EUR use Wise. */
export function bankFor(currency: Currency, db: DatabaseSync, mode = process.env.PAYLOCK_BANK ?? 'mock'): BankAdapter {
  const mock = new MockBank(db);
  if (currency !== 'INR') return new WiseBank(mock);
  return mode === 'cashfree' ? new CashfreeBank() : mock;
}
