import type { DatabaseSync } from 'node:sqlite';
import type { Currency } from '../../../core/src/types.js';
import { AirwallexBank } from './airwallex.js';
import { CashfreeBank } from './cashfree.js';
import { IncreaseBank } from './increase.js';
import { MockBank } from './mock.js';
import type { BankAdapter } from './types.js';
import { WiseBank } from './wise.js';

export * from './types.js';
export { MockBank, CashfreeBank, WiseBank, IncreaseBank, AirwallexBank };

/** Rails each currency may be routed to, besides the mock. */
export const RAILS: Record<Currency, readonly string[]> = {
  INR: ['cashfree'],
  GBP: ['wise', 'airwallex'],
  EUR: ['wise', 'airwallex'],
  USD: ['increase', 'airwallex'],
};

const warned = new Set<string>();
function warnOnce(msg: string): void {
  if (warned.has(msg)) return;
  warned.add(msg);
  console.warn(`[paylock] ${msg}`);
}

/** The rail named for a currency: PAYLOCK_BANK for INR, PAYLOCK_BANK_<CCY> for the others. */
export function railSetting(currency: Currency, env: NodeJS.ProcessEnv = process.env): string {
  return (currency === 'INR' ? env.PAYLOCK_BANK : env[`PAYLOCK_BANK_${currency}`])?.trim().toLowerCase() || 'mock';
}

/**
 * Picks the adapter for a currency. INR uses PAYLOCK_BANK (mock | cashfree). Every other currency uses
 * PAYLOCK_BANK_<CCY>: USD = increase | airwallex | mock, EUR and GBP = wise | airwallex | mock. A rail whose keys are
 * missing, or that does not serve the currency, falls back to the mock bank with a one-line warning.
 * `mode` and `gbpMode` override the INR and GBP settings (used by tests).
 */
export function bankFor(
  currency: Currency,
  db: DatabaseSync,
  mode?: string,
  gbpMode?: string,
  env: NodeJS.ProcessEnv = process.env,
): BankAdapter {
  const mock = new MockBank(db);
  const rail = currency === 'INR' ? (mode ?? railSetting('INR', env)) : currency === 'GBP' && gbpMode !== undefined ? gbpMode : railSetting(currency, env);
  if (rail === 'mock') return mock;
  if (!RAILS[currency].includes(rail)) {
    warnOnce(`PAYLOCK_BANK${currency === 'INR' ? '' : `_${currency}`}=${rail} is not a rail for ${currency}; using the mock bank`);
    return mock;
  }
  const bank = rail === 'cashfree' ? new CashfreeBank()
    : rail === 'wise' ? new WiseBank(mock)
    : rail === 'increase' ? new IncreaseBank(mock, env.INCREASE_API_KEY ?? '')
    : new AirwallexBank(mock, env.AIRWALLEX_CLIENT_ID ?? '', env.AIRWALLEX_API_KEY ?? '');
  // Cashfree refuses loudly and Wise answers as wise(mock) without keys, as before; the newer rails fall back here.
  if ((bank instanceof IncreaseBank || bank instanceof AirwallexBank) && !bank.configured) {
    warnOnce(`${rail} keys are missing; ${currency} payouts use the mock bank`);
    return mock;
  }
  return bank;
}

/** The adapter behind verify_bank_account: Cashfree when PAYLOCK_BANK=cashfree and keys are set, else none. */
export function verifierFor(mode = process.env.PAYLOCK_BANK ?? 'mock'): CashfreeBank | undefined {
  if (mode !== 'cashfree') return undefined;
  const b = new CashfreeBank();
  return b.configured ? b : undefined;
}
