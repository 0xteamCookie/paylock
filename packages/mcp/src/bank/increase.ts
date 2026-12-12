// Increase adapter for USD payouts: ACH credit, or a wire when the row's mode is SWIFT or WIRE. Sandbox only, https://sandbox.increase.com.
// account = US account number, ifscOrIban = 9 digit routing number. Amounts are cents.
// The Idempotency-Key header is our reference, so a repeated call returns the same Increase transfer.
// In the sandbox the simulation endpoints submit and settle the transfer so the demo does not wait days.
import type { BankAdapter, BankPayRow, PayoutResult, PayoutStatus, VerifyResult } from './types.js';

type FetchFn = typeof fetch;
interface IncreaseResponse { status: number; json: any }
type Kind = 'ach' | 'wire';

export class IncreaseBank implements BankAdapter {
  readonly name = 'increase';
  private accountId?: string;

  constructor(
    private fallback: BankAdapter,
    private key = process.env.INCREASE_API_KEY,
    private base = process.env.INCREASE_BASE_URL ?? 'https://sandbox.increase.com',
    private fetchFn: FetchFn = fetch,
  ) {}

  get configured(): boolean {
    return !!this.key;
  }

  private get sandbox(): boolean {
    return /sandbox/i.test(this.base);
  }

  async call(method: 'GET' | 'POST', path: string, body?: unknown, idempotencyKey?: string): Promise<IncreaseResponse> {
    const headers: Record<string, string> = { authorization: `Bearer ${this.key}`, 'content-type': 'application/json' };
    if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;
    const res = await this.fetchFn(this.base + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(25000),
    });
    let json: any = {};
    try { json = await res.json(); } catch { /* empty body */ }
    return { status: res.status, json };
  }

  /** Increase has no account-name check. */
  async verifyAccount(): Promise<VerifyResult> {
    return { ok: true, notAvailable: true, provider: this.name };
  }

  /** The first open account; a new sandbox group has none, so one is created on its first entity and program. */
  async resolveAccount(): Promise<string> {
    if (this.accountId) return this.accountId;
    const list = await this.call('GET', '/accounts?status=open&limit=1');
    if (list.status !== 200) throw new IncreaseError(reasonOf(list, 'ACCOUNTS'));
    const found = list.json?.data?.[0]?.id;
    if (found) return (this.accountId = String(found));

    const program = await this.call('GET', '/programs?limit=1');
    const programId = program.json?.data?.[0]?.id;
    if (program.status !== 200 || !programId) throw new IncreaseError(reasonOf(program, 'PROGRAMS'));
    const entityId = await this.resolveEntity();
    const made = await this.call('POST', '/accounts', { name: 'Paylock payouts', program_id: programId, entity_id: entityId });
    if (made.status !== 200 || !made.json?.id) throw new IncreaseError(reasonOf(made, 'ACCOUNT'));
    const id = String(made.json.id);
    if (this.sandbox) await this.fund(id);
    return (this.accountId = id);
  }

  private async resolveEntity(): Promise<string> {
    const list = await this.call('GET', '/entities?status=active&limit=1');
    const found = list.json?.data?.[0]?.id;
    if (list.status === 200 && found) return String(found);
    const addr = { line1: '33 Liberty Street', city: 'New York', state: 'NY', zip: '10045' };
    const made = await this.call('POST', '/entities', {
      structure: 'corporation',
      corporation: {
        name: 'Paylock Sandbox Co', website: 'https://example.com', tax_identifier: '602214076', incorporation_state: 'NY', address: addr,
        beneficial_owners: [{ prong: 'control', company_title: 'CEO', individual: { name: 'Test Owner', date_of_birth: '1970-01-31', address: addr, identification: { method: 'social_security_number', number: '078051120' } } }],
      },
    });
    if (made.status !== 200 || !made.json?.id) throw new IncreaseError(reasonOf(made, 'ENTITY'));
    return String(made.json.id);
  }

  /** Sandbox only: a fresh account has no balance, so credit it through a simulated inbound ACH. */
  private async fund(accountId: string): Promise<void> {
    const num = await this.call('POST', '/account_numbers', { account_id: accountId, name: 'Paylock funding' });
    if (num.status !== 200 || !num.json?.id) return;
    await this.call('POST', '/simulations/inbound_ach_transfers', { account_number_id: num.json.id, amount: 100_000_00 });
  }

  async pay(rows: BankPayRow[]): Promise<PayoutResult[]> {
    if (!this.configured) {
      const res = await this.fallback.pay(rows);
      return res.map((r) => ({ ...r, provider: 'increase(mock)' }));
    }
    const out: PayoutResult[] = [];
    for (const r of rows) out.push(await this.payOne(r));
    return out;
  }

  private async payOne(r: BankPayRow): Promise<PayoutResult> {
    const fail = (reason: string, payoutId = ''): PayoutResult => ({ rowId: r.rowId, payoutId, status: 'FAILED', reason, provider: this.name });
    if (r.currency !== 'USD') return fail(`UNSUPPORTED_CURRENCY: ${r.currency}`);
    const routing = r.ifscOrIban.replace(/\D/g, '');
    if (routing.length !== 9) return fail('INVALID_ROUTING_NUMBER');
    const kind: Kind = r.mode === 'SWIFT' || r.mode === 'WIRE' ? 'wire' : 'ach';
    let id = '';
    try {
      const accountId = await this.resolveAccount();
      const common = { account_id: accountId, amount: r.amount, routing_number: routing, account_number: r.account.replace(/\s/g, '') };
      const body = kind === 'ach'
        ? { ...common, company_name: 'Paylock', individual_name: r.beneficiaryName.slice(0, 22), individual_id: r.vendorId.slice(0, 15) }
        : { ...common, creditor: { name: r.beneficiaryName }, remittance: { category: 'unstructured', unstructured: { message: `Paylock ${r.rowId}` } } };
      const t = await this.call('POST', kind === 'ach' ? '/ach_transfers' : '/wire_transfers', body, r.reference);
      if (t.status !== 200 || !t.json?.id) return fail(reasonOf(t, 'TRANSFER'));
      id = String(t.json.id);
      let obj = t.json;
      if (this.sandbox) obj = (await this.simulate(kind, id)) ?? obj;
      const status = mapIncreaseStatus(kind, obj);
      return { rowId: r.rowId, payoutId: id, status, reason: status === 'SUCCESS' ? undefined : `increase:${String(obj.status ?? '')}`, provider: this.name };
    } catch (e) {
      // After the transfer exists, an unreadable answer is "unknown, check status", not a failure.
      if (id) return { rowId: r.rowId, payoutId: id, status: 'PENDING', reason: `UNCERTAIN_CHECK_STATUS: ${(e as Error).message}`, provider: this.name };
      return fail((e as Error).message);
    }
  }

  /** Sandbox only: submit, then acknowledge and settle an ACH; submit a wire. Returns the last transfer object. */
  private async simulate(kind: Kind, id: string): Promise<any | undefined> {
    const steps = kind === 'ach' ? ['submit', 'acknowledge', 'settle'] : ['submit'];
    let last: any;
    for (const step of steps) {
      const s = await this.call('POST', `/simulations/${kind}_transfers/${id}/${step}`);
      if (s.status !== 200) return last;
      last = s.json;
    }
    return last;
  }

  async status(payoutId: string): Promise<{ status: PayoutStatus; reason?: string }> {
    if (!this.configured) return this.fallback.status ? this.fallback.status(payoutId) : { status: 'SUCCESS' };
    const kind: Kind = payoutId.includes('wire_transfer') ? 'wire' : 'ach';
    try {
      const r = await this.call('GET', `/${kind}_transfers/${encodeURIComponent(payoutId)}`);
      if (r.status !== 200) return { status: 'PENDING', reason: 'STATUS_UNREADABLE' };
      const status = mapIncreaseStatus(kind, r.json);
      return { status, reason: status === 'SUCCESS' ? undefined : `increase:${String(r.json?.status ?? '')}` };
    } catch (e) {
      return { status: 'PENDING', reason: `STATUS_UNREADABLE: ${(e as Error).message}` };
    }
  }
}

class IncreaseError extends Error {}

/** ACH stays "submitted" after it settles, so the settlement object decides; a wire ends at "complete". */
export function mapIncreaseStatus(kind: Kind, t: any): PayoutStatus {
  const s = String(t?.status ?? '');
  if (s === 'returned' || s === 'reversed') return 'REVERSED';
  if (s === 'canceled' || s === 'rejected') return 'FAILED';
  if (s === 'complete') return 'SUCCESS';
  if (kind === 'ach' && s === 'submitted' && t?.settlement) return 'SUCCESS';
  return 'PENDING'; // pending_approval, pending_submission, pending_creating, submitted, requires_attention
}

function reasonOf(r: IncreaseResponse, step: string): string {
  const j = r.json ?? {};
  if (r.status === 401) return `${step}: AUTH_FAILED`;
  const msg = j.detail ?? j.title;
  return `${step}: HTTP ${r.status}${j.type ? ` ${String(j.type)}` : ''}${msg ? ` ${String(msg).slice(0, 120)}` : ''}`;
}
