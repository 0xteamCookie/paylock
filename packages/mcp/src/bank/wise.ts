// Wise adapter for GBP / EUR payouts.
// TODO: real sandbox flow (https://api.sandbox.transferwise.tech): create quote, recipient (IBAN),
// transfer, fund, and walk it with the simulation API. Until WISE_SANDBOX_TOKEN is set, and until
// that is built, this delegates to the mock bank so the run still finishes.
import type { BankAdapter, BankPayRow, PayoutResult, VerifyResult } from './types.js';

export class WiseBank implements BankAdapter {
  readonly name = 'wise';
  constructor(private fallback: BankAdapter, private token = process.env.WISE_SANDBOX_TOKEN) {}

  async verifyAccount(account: string, ifscOrIban: string, name: string): Promise<VerifyResult> {
    return this.fallback.verifyAccount(account, ifscOrIban, name);
  }

  async pay(rows: BankPayRow[]): Promise<PayoutResult[]> {
    // TODO: when this.token is set, call Wise. Not implemented yet.
    void this.token;
    const res = await this.fallback.pay(rows);
    return res.map((r) => ({ ...r, provider: this.token ? 'wise(stub->mock)' : 'wise(mock)' }));
  }

  status(payoutId: string) {
    return this.fallback.status ? this.fallback.status(payoutId) : Promise.resolve({ status: 'SUCCESS' as const });
  }
}
