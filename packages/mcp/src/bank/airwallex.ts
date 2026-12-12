// Airwallex adapter for multi-currency payouts (GBP, EUR, USD and any currency a row carries).
// Flow: login (bearer token, cached until expiry) -> beneficiary -> transfer. LOCAL rails where the currency has one
// (GBP Faster Payments, EUR SEPA, USD ACH), else SWIFT. Written from https://www.airwallex.com/docs/api; base https://api-demo.airwallex.com.
// With AIRWALLEX_SIMULATE=1 against the demo host, the simulation endpoint walks the transfer to PAID.
// request_id is derived from our reference, so a repeated call returns the same Airwallex transfer.
import { createHash } from 'node:crypto';
import type { BankAdapter, BankPayRow, PayoutResult, PayoutStatus, VerifyResult } from './types.js';
import { formatMinor } from '../util.js';

type FetchFn = typeof fetch;
interface AwResponse { status: number; json: any }

const LOCAL_RAILS: Record<string, { country: string; system: string; routing?: string }> = {
  GBP: { country: 'GB', system: 'FASTER_PAYMENTS', routing: 'sort_code' },
  USD: { country: 'US', system: 'ACH', routing: 'aba' },
  EUR: { country: '', system: '' },
};

// Rows carry no address, and every LOCAL schema requires one (see /api/v1/beneficiary_api_schemas/generate).
// Placeholder per bank country; AIRWALLEX_BENEFICIARY_ADDRESS="street|city|postcode|state" overrides it.
const ADDRESSES: Record<string, { street: string; city: string; postcode: string; state?: string }> = {
  GB: { street: '10 Downing Street', city: 'London', postcode: 'SW1A 2AA' },
  US: { street: '33 Liberty Street', city: 'New York', postcode: '10045', state: 'US-NY' },
  DE: { street: 'Unter den Linden 77', city: 'Berlin', postcode: '10117' },
  FR: { street: '1 Rue de Rivoli', city: 'Paris', postcode: '75001' },
  NL: { street: 'Dam 1', city: 'Amsterdam', postcode: '1012' },
  IE: { street: '1 College Green', city: 'Dublin', postcode: 'D02 X285' },
};

function addressFor(country: string): Record<string, string> {
  const o = process.env.AIRWALLEX_BENEFICIARY_ADDRESS?.split('|').map((x) => x.trim());
  const a = o && o.length >= 3 ? { street: o[0]!, city: o[1]!, postcode: o[2]!, state: o[3] } : ADDRESSES[country] ?? { street: 'Main Street 1', city: 'Capital', postcode: '00000' };
  return { country_code: country, street_address: a.street, city: a.city, postcode: a.postcode, ...(a.state ? { state: a.state } : {}) };
}

export class AirwallexBank implements BankAdapter {
  readonly name = 'airwallex';
  private token?: string;
  private expiresAt = 0;

  constructor(
    private fallback: BankAdapter,
    private clientId = process.env.AIRWALLEX_CLIENT_ID,
    private apiKey = process.env.AIRWALLEX_API_KEY,
    private base = process.env.AIRWALLEX_BASE_URL ?? 'https://api-demo.airwallex.com',
    private simulate = process.env.AIRWALLEX_SIMULATE === '1',
    private fetchFn: FetchFn = fetch,
  ) {}

  get configured(): boolean {
    return !!this.clientId && !!this.apiKey;
  }

  private get demo(): boolean {
    return /api-demo/i.test(this.base);
  }

  private async raw(method: 'GET' | 'POST', path: string, headers: Record<string, string>, body?: unknown): Promise<AwResponse> {
    const res = await this.fetchFn(this.base + path, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(25000),
    });
    let json: any = {};
    try { json = await res.json(); } catch { /* empty body */ }
    return { status: res.status, json };
  }

  /** Bearer token from the login call, reused until a minute before it expires. */
  async login(): Promise<string> {
    if (this.token && Date.now() < this.expiresAt - 60_000) return this.token;
    const r = await this.raw('POST', '/api/v1/authentication/login', { 'x-client-id': this.clientId!, 'x-api-key': this.apiKey! });
    if (r.status !== 201 && r.status !== 200) throw new AirwallexError(reasonOf(r, 'LOGIN'));
    if (!r.json?.token) throw new AirwallexError('LOGIN: NO_TOKEN');
    this.token = String(r.json.token);
    const exp = Date.parse(String(r.json.expires_at ?? ''));
    this.expiresAt = Number.isFinite(exp) ? exp : Date.now() + 25 * 60_000;
    return this.token;
  }

  async call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<AwResponse> {
    return this.raw(method, path, { authorization: `Bearer ${await this.login()}` }, body);
  }

  async verifyAccount(account: string, ifscOrIban: string, name: string): Promise<VerifyResult> {
    return this.fallback.verifyAccount(account, ifscOrIban, name);
  }

  async pay(rows: BankPayRow[]): Promise<PayoutResult[]> {
    if (!this.configured) {
      const res = await this.fallback.pay(rows);
      return res.map((r) => ({ ...r, provider: 'airwallex(mock)' }));
    }
    const out: PayoutResult[] = [];
    for (const r of rows) out.push(await this.payOne(r));
    return out;
  }

  private async payOne(r: BankPayRow): Promise<PayoutResult> {
    const fail = (reason: string, payoutId = ''): PayoutResult => ({ rowId: r.rowId, payoutId, status: 'FAILED', reason, provider: this.name });
    let transferId = '';
    try {
      const plan = railFor(r);
      if ('error' in plan) return fail(plan.error);
      const ben = await this.call('POST', '/api/v1/beneficiaries/create', {
        request_id: requestId('ben', r.reference),
        nickname: `${r.beneficiaryName} ${r.vendorId}`.slice(0, 50),
        beneficiary: plan.beneficiary,
        transfer_methods: [plan.method],
      });
      const benId = ben.json?.beneficiary_id ?? ben.json?.id;
      if ((ben.status !== 200 && ben.status !== 201) || !benId) return fail(reasonOf(ben, 'BENEFICIARY'));

      const tr = await this.call('POST', '/api/v1/transfers/create', {
        request_id: requestId('tr', r.reference),
        beneficiary_id: benId,
        source_currency: r.currency,
        transfer_currency: r.currency,
        transfer_amount: Number(formatMinor(r.amount)),
        transfer_method: plan.method,
        reason: 'business_expenses',
        reference: `Paylock ${r.rowId}`.slice(0, 35),
      });
      if ((tr.status !== 200 && tr.status !== 201) || !tr.json?.id) return fail(reasonOf(tr, 'TRANSFER'));
      transferId = String(tr.json.id);
      let state = String(tr.json.status ?? '');
      if (this.simulate && this.demo) state = await this.walk(transferId, state);
      const status = mapAirwallexStatus(state);
      return { rowId: r.rowId, payoutId: transferId, status, reason: status === 'SUCCESS' ? undefined : `airwallex:${state}`, provider: this.name };
    } catch (e) {
      // After the transfer exists, an unreadable answer is "unknown, check status", not a failure.
      if (transferId) return { rowId: r.rowId, payoutId: transferId, status: 'PENDING', reason: `UNCERTAIN_CHECK_STATUS: ${(e as Error).message}`, provider: this.name };
      return fail((e as Error).message);
    }
  }

  /** Demo host only: move a transfer along as the real rails would. */
  private async walk(id: string, from: string): Promise<string> {
    let state = from;
    for (const next of ['PROCESSING', 'SENT', 'PAID']) {
      const s = await this.call('POST', `/api/v1/simulation/transfers/${encodeURIComponent(id)}/transition`, { next_status: next });
      // A step the transfer cannot take from its current state (e.g. PROCESSING from SCHEDULED) is skipped.
      if (s.status === 200 || s.status === 201) state = String(s.json?.status ?? next);
    }
    return state;
  }

  async status(payoutId: string): Promise<{ status: PayoutStatus; reason?: string }> {
    if (!this.configured) return this.fallback.status ? this.fallback.status(payoutId) : { status: 'SUCCESS' };
    try {
      const r = await this.call('GET', `/api/v1/transfers/${encodeURIComponent(payoutId)}`);
      if (r.status !== 200) return { status: 'PENDING', reason: 'STATUS_UNREADABLE' };
      const state = String(r.json?.status ?? '');
      const status = mapAirwallexStatus(state);
      return { status, reason: status === 'SUCCESS' ? undefined : `airwallex:${state}` };
    } catch (e) {
      return { status: 'PENDING', reason: `STATUS_UNREADABLE: ${(e as Error).message}` };
    }
  }
}

class AirwallexError extends Error {}

export function mapAirwallexStatus(s: string): PayoutStatus {
  switch (s.toUpperCase()) {
    case 'PAID': return 'SUCCESS';
    case 'FAILED': case 'CANCELLED': return 'FAILED';
    case 'RETURNED': return 'REVERSED';
    default: return 'PENDING'; // CREATED, IN_APPROVAL, PROCESSING, SENT, OVERDUE, unknown
  }
}

const clean = (x: string) => x.replace(/[\s-]/g, '').toUpperCase();
const isIban = (x: string) => /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(clean(x));

/** LOCAL where the currency has a rail and the row has the right identifiers, else SWIFT. */
export function railFor(r: BankPayRow): { method: 'LOCAL' | 'SWIFT'; beneficiary: Record<string, unknown> } | { error: string } {
  const iban = [r.account, r.ifscOrIban].find(isIban);
  const local = LOCAL_RAILS[r.currency];
  const bankDetails: Record<string, unknown> = { account_name: r.beneficiaryName, account_currency: r.currency };
  let method: 'LOCAL' | 'SWIFT' = 'SWIFT';
  let country = iban ? clean(iban).slice(0, 2) : local?.country ?? '';

  if (r.mode !== 'SWIFT' && r.mode !== 'WIRE' && local) {
    if (r.currency === 'EUR' && iban) {
      method = 'LOCAL';
      Object.assign(bankDetails, { iban: clean(iban) });
    } else if (local.routing && !iban && r.account && r.ifscOrIban) {
      method = 'LOCAL';
      country = local.country;
      Object.assign(bankDetails, {
        account_number: r.account.replace(/\s/g, ''), account_routing_type1: local.routing, account_routing_value1: r.ifscOrIban.replace(/\D/g, ''), local_clearing_system: local.system,
        ...(r.currency === 'USD' ? { bank_account_category: 'Checking' } : {}),
      });
    }
  }
  if (method === 'SWIFT') {
    if (!r.bic) return { error: 'SWIFT_NEEDS_BIC' };
    if (!country) return { error: 'UNKNOWN_BANK_COUNTRY' };
    Object.assign(bankDetails, iban ? { iban: clean(iban) } : { account_number: r.account.replace(/\s/g, '') }, { swift_code: r.bic.toUpperCase() });
  }
  if (!country) return { error: 'UNKNOWN_BANK_COUNTRY' };
  bankDetails.bank_country_code = country;
  return {
    method,
    beneficiary: { type: 'BANK_ACCOUNT', entity_type: 'COMPANY', company_name: r.beneficiaryName, bank_details: bankDetails, address: addressFor(country) },
  };
}

/** A stable request id from our reference: Airwallex returns the same object for a repeated request_id. */
export function requestId(kind: string, reference: string): string {
  return `pl_${kind}_${createHash('sha256').update(`paylock:${reference}`).digest('hex').slice(0, 24)}`;
}

function reasonOf(r: AwResponse, step: string): string {
  const j = r.json ?? {};
  if (r.status === 401) return `${step}: AUTH_FAILED`;
  const code = j.code ?? j.error;
  const msg = j.message ?? j.error_description;
  return `${step}: HTTP ${r.status}${code ? ` ${String(code)}` : ''}${msg ? ` ${String(msg).slice(0, 120)}` : ''}`;
}
