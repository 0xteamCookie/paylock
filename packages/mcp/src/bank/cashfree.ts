// Cashfree adapter: Payouts v2 (beneficiary, standard transfer, status) and Secure ID bank account verification (sync).
// Checked against the sandbox on 14 Dec 2026. `fetchFn` is injectable; tests never call the network.
// Selected with PAYLOCK_BANK=cashfree; needs CASHFREE_CLIENT_ID / CASHFREE_CLIENT_SECRET (IP whitelist handles 2FA).
// Failures come back as typed reasons (INSUFFICIENT_BALANCE, SERVICE_NOT_ENABLED, ...), never as a crash.
import { createHash } from 'node:crypto';
import type { BankAdapter, BankPayRow, PayoutResult, PayoutStatus, VerifyResult } from './types.js';
import { formatMinor } from '../util.js';

const PAYOUT_API_VERSION = '2024-01-01';

type FetchFn = typeof fetch;

export interface CashfreeResponse { status: number; json: any }

export class CashfreeBank implements BankAdapter {
  readonly name = 'cashfree';

  constructor(
    private clientId = process.env.CASHFREE_CLIENT_ID,
    private clientSecret = process.env.CASHFREE_CLIENT_SECRET,
    private base = process.env.CASHFREE_BASE_URL ?? 'https://sandbox.cashfree.com',
    private fetchFn: FetchFn = fetch,
  ) {}

  get configured(): boolean {
    return !!this.clientId && !!this.clientSecret;
  }

  private headers(withVersion: boolean): Record<string, string> {
    const h: Record<string, string> = {
      'content-type': 'application/json',
      'x-client-id': this.clientId ?? '',
      'x-client-secret': this.clientSecret ?? '',
    };
    if (withVersion) h['x-api-version'] = PAYOUT_API_VERSION;
    return h;
  }

  /** Payouts calls carry x-api-version; Secure ID (verification) calls do not. */
  async call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<CashfreeResponse> {
    if (!this.configured) throw new Error('Cashfree is selected but CASHFREE_CLIENT_ID / CASHFREE_CLIENT_SECRET are not set.');
    const res = await this.fetchFn(this.base + path, {
      method,
      headers: this.headers(path.startsWith('/payout')),
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    let json: any = {};
    try { json = await res.json(); } catch { /* empty body */ }
    return { status: res.status, json };
  }

  /** Bank account check with a name match. Informational: the release path only reads ok / notAvailable. */
  async verifyAccount(account: string, ifsc: string, name: string): Promise<VerifyResult> {
    try {
      const r = await this.call('POST', '/verification/bank-account/sync', { bank_account: account, ifsc, name: cleanVerifyName(name) });
      if (r.status >= 200 && r.status < 300) {
        const j = r.json ?? {};
        const valid = String(j.account_status ?? '').toUpperCase() === 'VALID';
        const score = Number(j.name_match_score);
        return {
          ok: valid,
          reason: valid ? undefined : String(j.account_status_code ?? 'INVALID_ACCOUNT'),
          nameMatchScore: Number.isFinite(score) ? score : undefined,
          nameAtBank: typeof j.name_at_bank === 'string' ? j.name_at_bank : undefined,
          nameMatchResult: typeof j.name_match_result === 'string' ? j.name_match_result : undefined,
          provider: this.name,
        };
      }
      const reason = errorReason(r);
      // Product not enabled, wallet empty or rate limited: not a verdict on the account, so do not block the payout.
      if (NOT_AVAILABLE.has(reason) || r.status === 403 || r.status === 404 || r.status === 429) {
        return { ok: true, reason: 'VERIFICATION_NOT_AVAILABLE:' + reason, notAvailable: true, provider: this.name };
      }
      return { ok: false, reason, provider: this.name };
    } catch (e) {
      return { ok: false, reason: `VERIFY_ERROR: ${(e as Error).message}`, provider: this.name };
    }
  }

  async pay(rows: BankPayRow[]): Promise<PayoutResult[]> {
    const out: PayoutResult[] = [];
    for (const r of rows) out.push(await this.payOne(r));
    return out;
  }

  private async payOne(r: BankPayRow): Promise<PayoutResult> {
    const fail = (reason: string, payoutId = ''): PayoutResult => ({ rowId: r.rowId, payoutId, status: 'FAILED', reason, provider: this.name });
    try {
      const ben = await this.ensureBeneficiary(r);
      if ('reason' in ben) return fail(ben.reason);
      const benId = ben.id;

      const transferId = transferIdFor(r.reference);
      let tr: CashfreeResponse;
      try {
        tr = await this.call('POST', '/payout/transfers', {
          transfer_id: transferId,
          transfer_amount: Number(formatMinor(r.amount)),
          transfer_currency: 'INR',
          transfer_mode: r.mode.toLowerCase(),
          beneficiary_details: { beneficiary_id: benId },
          transfer_remarks: `Paylock ${r.rowId}`,
        });
      } catch (e) {
        // The request may have gone through. Never resend; the status call settles it.
        return { rowId: r.rowId, payoutId: transferId, status: 'PENDING', reason: `UNCERTAIN_CHECK_STATUS: ${(e as Error).message}`, provider: this.name };
      }
      if (tr.status >= 500) return { rowId: r.rowId, payoutId: transferId, status: 'PENDING', reason: `UNCERTAIN_CHECK_STATUS: HTTP ${tr.status}`, provider: this.name };
      if (tr.status >= 400) {
        // A repeated transfer_id means we already sent this one: read its state instead of failing.
        if (tr.json?.code === 'transfer_id_already_exists' || tr.json?.code === 'duplicate_transfer') {
          const s = await this.status(transferId);
          return { rowId: r.rowId, payoutId: transferId, status: s.status, reason: s.reason, provider: this.name };
        }
        return fail(errorReason(tr));
      }
      return {
        rowId: r.rowId,
        payoutId: String(tr.json?.cf_transfer_id ?? tr.json?.transfer_id ?? transferId),
        status: mapStatus(tr.json?.status),
        reason: transferReason(tr.json),
        provider: this.name,
      };
    } catch (e) {
      return fail((e as Error).message);
    }
  }

  /**
   * Cashfree allows one beneficiary per account + IFSC, whatever the id. Look it up first, create it when missing,
   * and treat a conflict as "already there" (read it again).
   */
  async ensureBeneficiary(r: Pick<BankPayRow, 'vendorId' | 'account' | 'ifscOrIban' | 'beneficiaryName'>): Promise<{ id: string } | { reason: string }> {
    const lookup = async (): Promise<{ id: string } | undefined> => {
      const g = await this.call('GET', `/payout/beneficiary?bank_account_number=${encodeURIComponent(r.account)}&bank_ifsc=${encodeURIComponent(r.ifscOrIban)}`);
      return g.status === 200 && g.json?.beneficiary_id ? { id: String(g.json.beneficiary_id) } : undefined;
    };
    const found = await lookup();
    if (found) return found;
    const id = `pl_${r.account}_${r.ifscOrIban}`.replace(/[^A-Za-z0-9_]/g, '').slice(0, 50);
    const c = await this.call('POST', '/payout/beneficiary', {
      beneficiary_id: id,
      beneficiary_name: cleanBeneficiaryName(r.beneficiaryName),
      beneficiary_instrument_details: { bank_account_number: r.account, bank_ifsc: r.ifscOrIban },
      beneficiary_contact_details: { beneficiary_phone: '9999999999', beneficiary_email: 'ap@example.com' },
    });
    if (c.status >= 200 && c.status < 300) return { id: String(c.json?.beneficiary_id ?? id) };
    if (c.status === 409) return (await lookup()) ?? { id };
    return { reason: errorReason(c) };
  }

  /** `id` is a cf_transfer_id (digits) or our transfer_id. */
  async status(id: string): Promise<{ status: PayoutStatus; reason?: string }> {
    try {
      const q = /^\d+$/.test(id) ? `cf_transfer_id=${id}` : `transfer_id=${encodeURIComponent(id)}`;
      const r = await this.call('GET', `/payout/transfers?${q}`);
      if (r.status >= 400) return { status: 'PENDING', reason: errorReason(r) };
      return { status: mapStatus(r.json?.status), reason: transferReason(r.json) };
    } catch (e) {
      return { status: 'PENDING', reason: `STATUS_UNREADABLE: ${(e as Error).message}` };
    }
  }
}

const NOT_AVAILABLE = new Set(['SERVICE_NOT_ENABLED', 'INSUFFICIENT_BALANCE', 'AUTH_FAILED', 'IP_NOT_WHITELISTED']);

/** A short typed reason from an error response. Codes are safe to log; no key ever appears in a body. */
export function errorReason(r: CashfreeResponse): string {
  const j = r.json ?? {};
  const msg = typeof j.message === 'string' ? j.message : '';
  if (/service not enabled/i.test(msg)) return 'SERVICE_NOT_ENABLED';
  if (r.status === 401) return 'AUTH_FAILED';
  if (/ip.*(not|white)/i.test(msg)) return 'IP_NOT_WHITELISTED';
  if (/insufficient/i.test(msg) || /insufficient/i.test(String(j.code ?? ''))) return 'INSUFFICIENT_BALANCE';
  const code = typeof j.code === 'string' ? j.code : '';
  return [code || `HTTP_${r.status}`, msg].filter(Boolean).join(': ').slice(0, 160);
}

/** Terminal-ish detail for a transfer: the status code when it is a problem, so INSUFFICIENT_BALANCE etc. show up. */
function transferReason(j: any): string | undefined {
  const s = String(j?.status ?? '').toUpperCase();
  if (s === 'SUCCESS' || s === 'RECEIVED') return undefined;
  const code = typeof j?.status_code === 'string' ? j.status_code : '';
  const desc = typeof j?.status_description === 'string' ? j.status_description : '';
  return [code, desc].filter(Boolean).join(': ').slice(0, 200) || undefined;
}

/** Transfer ids allow letters, digits and underscore, max 40. Long references are hashed so they stay unique. */
export function transferIdFor(reference: string): string {
  const clean = reference.replace(/[^A-Za-z0-9_]/g, '_');
  if (clean.length <= 40) return clean;
  return `${clean.slice(0, 27)}_${createHash('sha256').update(reference).digest('hex').slice(0, 12)}`;
}

function cleanBeneficiaryName(n: string): string {
  return n.replace(/[^A-Za-z ]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) || 'Beneficiary';
}

function cleanVerifyName(n: string): string {
  return n.replace(/[^A-Za-z0-9 .\-/&]/g, ' ').replace(/\s+/g, ' ').trim();
}

function mapStatus(s: unknown): PayoutStatus {
  switch (String(s ?? '').toUpperCase()) {
    case 'SUCCESS': return 'SUCCESS';
    case 'FAILED': case 'REJECTED': case 'MANUALLY_REJECTED': return 'FAILED';
    case 'REVERSED': return 'REVERSED';
    default: return 'PENDING';
  }
}
