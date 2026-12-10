// Cashfree sandbox adapter (Payouts v2 + bank account verification). Never used in tests with real calls;
// `fetchFn` is injectable. Selected with PAYLOCK_BANK=cashfree and needs CASHFREE_CLIENT_ID / CASHFREE_CLIENT_SECRET.
// Endpoints follow the public Cashfree docs; check them against the dashboard before the live demo
// (sandbox payouts may need to be enabled on the account).
import type { BankAdapter, BankPayRow, PayoutResult, PayoutStatus, VerifyResult } from './types.js';
import { formatMinor } from '../util.js';

const API_VERSION = '2024-01-01';

type FetchFn = typeof fetch;

export class CashfreeBank implements BankAdapter {
  readonly name = 'cashfree';

  constructor(
    private clientId = process.env.CASHFREE_CLIENT_ID,
    private clientSecret = process.env.CASHFREE_CLIENT_SECRET,
    private base = process.env.CASHFREE_BASE_URL ?? 'https://sandbox.cashfree.com',
    private fetchFn: FetchFn = fetch,
  ) {}

  private headers(): Record<string, string> {
    if (!this.clientId || !this.clientSecret) {
      throw new Error('Cashfree is selected but CASHFREE_CLIENT_ID / CASHFREE_CLIENT_SECRET are not set.');
    }
    return {
      'content-type': 'application/json',
      'x-client-id': this.clientId,
      'x-client-secret': this.clientSecret,
      'x-api-version': API_VERSION,
    };
  }

  private async call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number; json: any }> {
    const res = await this.fetchFn(this.base + path, {
      method,
      headers: this.headers(),
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    let json: any = {};
    try { json = await res.json(); } catch { /* empty body */ }
    return { status: res.status, json };
  }

  async verifyAccount(account: string, ifsc: string, name: string): Promise<VerifyResult> {
    try {
      const r = await this.call('POST', '/verification/bank-account/sync', { bank_account: account, ifsc, name });
      if (r.status === 404 || r.status === 403) {
        // Verification not enabled on this sandbox account: do not block, the payout itself is the test.
        return { ok: true, reason: 'VERIFICATION_NOT_AVAILABLE', provider: this.name };
      }
      const valid = String(r.json?.account_status ?? '').toUpperCase() === 'VALID' || r.json?.status === 'SUCCESS';
      const score = typeof r.json?.name_match_score === 'string' ? Number(r.json.name_match_score) : r.json?.name_match_score;
      return {
        ok: valid,
        reason: valid ? undefined : String(r.json?.account_status_code ?? r.json?.message ?? 'INVALID_ACCOUNT'),
        nameMatchScore: typeof score === 'number' && !Number.isNaN(score) ? score : undefined,
        provider: this.name,
      };
    } catch (e) {
      return { ok: false, reason: `VERIFY_ERROR: ${(e as Error).message}`, provider: this.name };
    }
  }

  async pay(rows: BankPayRow[]): Promise<PayoutResult[]> {
    const out: PayoutResult[] = [];
    for (const r of rows) {
      try {
        const benId = `${r.vendorId}_${r.account}`.replace(/[^A-Za-z0-9_]/g, '').slice(0, 50);
        const ben = await this.call('POST', '/payout/beneficiary', {
          beneficiary_id: benId,
          beneficiary_name: r.beneficiaryName,
          beneficiary_instrument_details: { bank_account_number: r.account, bank_ifsc: r.ifscOrIban },
          beneficiary_contact_details: { beneficiary_phone: '9999999999', beneficiary_email: 'ap@example.com' },
        });
        // 409 / beneficiary_already_exists is fine: reuse it.
        if (ben.status >= 400 && ben.status !== 409 && ben.json?.code !== 'beneficiary_already_exists') {
          out.push({ rowId: r.rowId, payoutId: '', status: 'FAILED', reason: String(ben.json?.message ?? `beneficiary ${ben.status}`), provider: this.name });
          continue;
        }
        const tr = await this.call('POST', '/payout/transfers', {
          transfer_id: r.reference.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40),
          transfer_amount: Number(formatMinor(r.amount)),
          transfer_currency: 'INR',
          transfer_mode: r.mode.toLowerCase(),
          beneficiary_details: { beneficiary_id: benId },
          transfer_remarks: `Paylock ${r.reference}`.slice(0, 70),
        });
        if (tr.status >= 400) {
          out.push({ rowId: r.rowId, payoutId: '', status: 'FAILED', reason: String(tr.json?.message ?? `transfer ${tr.status}`), provider: this.name });
          continue;
        }
        out.push({
          rowId: r.rowId,
          payoutId: String(tr.json?.cf_transfer_id ?? tr.json?.transfer_id ?? r.reference),
          status: mapStatus(tr.json?.status),
          reason: tr.json?.status_description,
          provider: this.name,
        });
      } catch (e) {
        out.push({ rowId: r.rowId, payoutId: '', status: 'FAILED', reason: (e as Error).message, provider: this.name });
      }
    }
    return out;
  }

  async status(transferId: string): Promise<{ status: PayoutStatus; reason?: string }> {
    const r = await this.call('GET', `/payout/transfers?transfer_id=${encodeURIComponent(transferId)}`);
    return { status: mapStatus(r.json?.status), reason: r.json?.status_description };
  }
}

function mapStatus(s: unknown): PayoutStatus {
  switch (String(s ?? '').toUpperCase()) {
    case 'SUCCESS': return 'SUCCESS';
    case 'FAILED': case 'REJECTED': return 'FAILED';
    case 'REVERSED': return 'REVERSED';
    default: return 'PENDING';
  }
}
