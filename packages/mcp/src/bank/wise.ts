// Wise adapter for GBP / EUR payouts (GBP to a UK sort-code account, EUR to an IBAN).
// Flow: quote -> recipient -> transfer -> fund from balance. Checked against https://api.wise-sandbox.com on 14 Dec 2026.
// A personal token cannot fund under PSD2 (403). In the sandbox only, the simulation endpoints then walk the transfer
// to outgoing_payment_sent; against a live host a refused funding step is reported as FAILED.
// The idempotency key is derived from our reference, so a repeated call returns the same Wise transfer.
import { createHash } from 'node:crypto';
import type { BankAdapter, BankPayRow, PayoutResult, PayoutStatus, VerifyResult } from './types.js';
import { formatMinor } from '../util.js';

type FetchFn = typeof fetch;
interface WiseResponse { status: number; json: any }

export class WiseBank implements BankAdapter {
  readonly name = 'wise';
  private profile?: number;

  constructor(
    private fallback: BankAdapter,
    private token = process.env.WISE_SANDBOX_TOKEN,
    private base = process.env.WISE_BASE_URL ?? 'https://api.wise-sandbox.com',
    private profileId: string | undefined = process.env.WISE_PROFILE_ID,
    private fetchFn: FetchFn = fetch,
  ) {}

  get configured(): boolean {
    return !!this.token;
  }

  private get sandbox(): boolean {
    return /sandbox/i.test(this.base);
  }

  async call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<WiseResponse> {
    const res = await this.fetchFn(this.base + path, {
      method,
      headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(25000),
    });
    let json: any = {};
    try { json = await res.json(); } catch { /* empty body */ }
    return { status: res.status, json };
  }

  async verifyAccount(account: string, ifscOrIban: string, name: string): Promise<VerifyResult> {
    return this.fallback.verifyAccount(account, ifscOrIban, name);
  }

  /** BUSINESS profile unless WISE_PROFILE_ID names one. */
  async resolveProfile(): Promise<number> {
    if (this.profile !== undefined) return this.profile;
    if (this.profileId) return (this.profile = Number(this.profileId));
    const r = await this.call('GET', '/v2/profiles');
    if (r.status !== 200 || !Array.isArray(r.json)) throw new WiseError(reasonOf(r, 'PROFILES'));
    const p = r.json.find((x: any) => String(x.type).toUpperCase() === 'BUSINESS') ?? r.json[0];
    if (!p?.id) throw new WiseError('NO_PROFILE');
    return (this.profile = Number(p.id));
  }

  async pay(rows: BankPayRow[]): Promise<PayoutResult[]> {
    if (!this.configured) {
      const res = await this.fallback.pay(rows);
      return res.map((r) => ({ ...r, provider: 'wise(mock)' }));
    }
    const out: PayoutResult[] = [];
    for (const r of rows) out.push(await this.payOne(r));
    return out;
  }

  private async payOne(r: BankPayRow): Promise<PayoutResult> {
    const fail = (reason: string, payoutId = ''): PayoutResult => ({ rowId: r.rowId, payoutId, status: 'FAILED', reason, provider: this.name });
    let transferId = '';
    try {
      const pid = await this.resolveProfile();
      const amount = Number(formatMinor(r.amount));
      const q = await this.call('POST', `/v3/profiles/${pid}/quotes`, { sourceCurrency: r.currency, targetCurrency: r.currency, targetAmount: amount, payOut: 'BANK_TRANSFER' });
      if (q.status !== 200 || !q.json?.id) return fail(reasonOf(q, 'QUOTE'));

      const rec = await this.call('POST', '/v1/accounts', recipientBody(pid, r));
      if (rec.status !== 200 || !rec.json?.id) return fail(reasonOf(rec, 'RECIPIENT'));

      const tr = await this.call('POST', '/v1/transfers', {
        targetAccount: rec.json.id,
        quoteUuid: q.json.id,
        customerTransactionId: uuidFor(r.reference),
        details: { reference: `Paylock ${r.rowId}`.slice(0, 18) },
      });
      if (tr.status !== 200 || !tr.json?.id) return fail(reasonOf(tr, 'TRANSFER'));
      transferId = String(tr.json.id);
      let state = String(tr.json.status ?? '');

      // A repeated call finds the earlier transfer already past the waiting state: report it, do not fund again.
      if (state === 'incoming_payment_waiting') {
        const f = await this.call('POST', `/v3/profiles/${pid}/transfers/${transferId}/payments`, { type: 'BALANCE' });
        const funded = f.status >= 200 && f.status < 300 && String(f.json?.status ?? '').toUpperCase() === 'COMPLETED';
        if (funded) {
          state = (await this.readState(transferId)) ?? 'processing';
        } else if (this.sandbox) {
          state = await this.simulate(transferId, state);
        } else {
          return fail(`FUNDING_REFUSED: ${reasonOf(f, 'FUND')}`, transferId);
        }
      }
      const status = mapWiseStatus(state);
      return { rowId: r.rowId, payoutId: transferId, status, reason: status === 'SUCCESS' ? undefined : `wise:${state}`, provider: this.name };
    } catch (e) {
      // After the transfer exists, an unreadable answer is "unknown, check status", not a failure.
      if (transferId) return { rowId: r.rowId, payoutId: transferId, status: 'PENDING', reason: `UNCERTAIN_CHECK_STATUS: ${(e as Error).message}`, provider: this.name };
      return fail((e as Error).message);
    }
  }

  /** Sandbox only: move a transfer along as the real rails would. */
  private async simulate(id: string, from: string): Promise<string> {
    let state = from;
    for (const step of ['processing', 'funds_converted', 'outgoing_payment_sent']) {
      const s = await this.call('GET', `/v1/simulation/transfers/${id}/${step}`);
      if (s.status !== 200) return state;
      state = String(s.json?.status ?? step);
    }
    return state;
  }

  private async readState(id: string): Promise<string | undefined> {
    const r = await this.call('GET', `/v1/transfers/${id}`);
    return r.status === 200 ? String(r.json?.status ?? '') : undefined;
  }

  async status(payoutId: string): Promise<{ status: PayoutStatus; reason?: string }> {
    if (!this.configured) return this.fallback.status ? this.fallback.status(payoutId) : { status: 'SUCCESS' };
    try {
      const state = await this.readState(payoutId);
      if (state === undefined) return { status: 'PENDING', reason: 'STATUS_UNREADABLE' };
      const status = mapWiseStatus(state);
      return { status, reason: status === 'SUCCESS' ? undefined : `wise:${state}` };
    } catch (e) {
      return { status: 'PENDING', reason: `STATUS_UNREADABLE: ${(e as Error).message}` };
    }
  }
}

class WiseError extends Error {}

export function mapWiseStatus(s: string): PayoutStatus {
  switch (s) {
    case 'outgoing_payment_sent': return 'SUCCESS';
    case 'cancelled': return 'FAILED';
    case 'funds_refunded': case 'bounced_back': case 'charged_back': return 'REVERSED';
    default: return 'PENDING'; // incoming_payment_waiting / initiated, processing, funds_converted, unknown
  }
}

/** Wise takes Latin letters, digits and . , ' - in a holder name; "&" is rejected, so it becomes "and". */
export function wiseHolderName(name: string): string {
  return name.replace(/&/g, ' and ').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9 .,'-]/g, ' ').replace(/\s+/g, ' ').trim();
}

const COMPANY = /\b(ltd|limited|llp|plc|inc|llc|gmbh|sarl|bv|ag|co)\.?$/i;

export function recipientBody(profile: number, r: BankPayRow): Record<string, unknown> {
  const name = wiseHolderName(r.beneficiaryName);
  const legalType = COMPANY.test(name) ? 'BUSINESS' : 'PRIVATE';
  const base = { profile, accountHolderName: name, currency: r.currency };
  const clean = (x: string) => x.replace(/[\s-]/g, '').toUpperCase();
  const isIban = (x: string) => /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(clean(x));
  const iban = [r.account, r.ifscOrIban].find(isIban);
  if (iban) return { ...base, type: 'iban', details: { legalType, IBAN: clean(iban) } };
  return { ...base, type: 'sort_code', details: { legalType, sortCode: r.ifscOrIban.replace(/\D/g, ''), accountNumber: r.account.replace(/\s/g, '') } };
}

/** A stable UUID from our reference: Wise returns the same transfer for a repeated customerTransactionId. */
export function uuidFor(reference: string): string {
  const h = createHash('sha256').update(`paylock:${reference}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function reasonOf(r: WiseResponse, step: string): string {
  const j = r.json ?? {};
  const first = Array.isArray(j.errors) ? j.errors[0] : undefined;
  const code = first?.code ?? j.error ?? j.code;
  const msg = first?.message ?? j.error_description ?? j.message;
  if (r.status === 401) return `${step}: AUTH_FAILED`;
  return `${step}: HTTP ${r.status}${code ? ` ${String(code)}` : ''}${msg ? ` ${String(msg).slice(0, 120)}` : ''}`;
}
