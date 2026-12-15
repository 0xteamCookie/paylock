import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadCase, runChecks } from '../../core/src/index.js';
import { Store } from '../../mcp/src/store.js';
import { fixtureCase } from '../../mcp/test/helpers.js';
import { formatBankDetails, parseBankDetails, toBankColumns } from '../src/connectors/xero/bankDetails.js';
import { XeroClient } from '../src/connectors/xero/client.js';
import { DEFAULT_REDIRECT, TokenStore, XERO_SCOPES, type XeroTokens } from '../src/connectors/xero/config.js';
import { buildCase, vendorIdOf, xeroDate, type BuildInput } from '../src/connectors/xero/map.js';
import { authorizeUrl, consumeState, createState } from '../src/connectors/xero/oauth.js';
import { gbIban } from '../src/connectors/xero/seedData.js';
import { syncXero } from '../src/connectors/xero/sync.js';
import { adjustNote, heldNote, note, paymentBody, writeBackRun } from '../src/connectors/xero/writeback.js';

const creds = { clientId: 'cid', clientSecret: 'csecret', redirectUri: DEFAULT_REDIRECT };
let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'paylock-xero-'));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const tokens = (over: Partial<XeroTokens> = {}): XeroTokens => ({ accessToken: 'acc1', refreshToken: 'ref1', expiresAt: Date.now() + 3_600_000, tenantId: 'tenant-1', tenantName: 'Demo Co', ...over });
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

function makeClient(handler: (url: URL, init: RequestInit) => Response | Promise<Response>, t: Partial<XeroTokens> = {}, sleep = vi.fn(async () => {})) {
  const store = new TokenStore(path.join(tmp, 'xero-tokens.json'));
  store.write(tokens(t));
  const fetchMock = vi.fn(async (u: string | URL, init: RequestInit = {}) => handler(new URL(String(u)), init));
  const client = new XeroClient({ store, creds: () => creds, fetch: fetchMock as unknown as typeof fetch, sleep });
  return { client, store, fetchMock, sleep };
}

describe('authorize url', () => {
  it('has the exact redirect, granular scopes and a state', () => {
    const state = createState();
    const u = new URL(authorizeUrl(creds, state));
    expect(u.origin + u.pathname).toBe('https://login.xero.com/identity/connect/authorize');
    expect(u.searchParams.get('response_type')).toBe('code');
    expect(u.searchParams.get('client_id')).toBe('cid');
    expect(u.searchParams.get('redirect_uri')).toBe('http://localhost:8798/connect/xero/callback');
    expect(u.searchParams.get('state')).toBe(state);
    const scopes = u.searchParams.get('scope')!.split(' ');
    expect(scopes).toEqual(XERO_SCOPES.split(' '));
    expect(scopes).toContain('offline_access');
    expect(scopes).not.toContain('accounting.transactions');
  });

  it('accepts a state once', () => {
    const s = createState();
    expect(consumeState(s)).toBe(true);
    expect(consumeState(s)).toBe(false);
    expect(consumeState('nope')).toBe(false);
    const old = createState(1000);
    expect(consumeState(old, 1000 + 11 * 60_000)).toBe(false);
  });
});

describe('token refresh', () => {
  it('rotates and persists the refresh token (mode 600), once for concurrent calls', async () => {
    let refreshes = 0;
    const { client, store, fetchMock } = makeClient((url, init) => {
      if (url.hostname === 'identity.xero.com') {
        refreshes++;
        const form = new URLSearchParams(String(init.body));
        expect(form.get('grant_type')).toBe('refresh_token');
        expect(form.get('refresh_token')).toBe('ref1');
        expect((init.headers as Record<string, string>).authorization).toBe(`Basic ${Buffer.from('cid:csecret').toString('base64')}`);
        return json({ access_token: 'acc2', refresh_token: 'ref2', expires_in: 1800 });
      }
      expect((init.headers as Record<string, string>).authorization).toBe('Bearer acc2');
      expect((init.headers as Record<string, string>)['xero-tenant-id']).toBe('tenant-1');
      return json({ Invoices: [] });
    }, { expiresAt: Date.now() - 1000 });
    await Promise.all([client.get('/Invoices'), client.get('/Contacts')]);
    expect(refreshes).toBe(1);
    expect(store.read()?.refreshToken).toBe('ref2');
    expect(store.read()?.accessToken).toBe('acc2');
    expect(fs.statSync(store.file).mode & 0o777).toBe(0o600);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('refreshes once on a 401 and retries', async () => {
    let n = 0;
    const { client, store } = makeClient((url) => {
      if (url.hostname === 'identity.xero.com') return json({ access_token: 'acc9', refresh_token: 'ref9', expires_in: 1800 });
      return n++ === 0 ? json({}, 401) : json({ ok: true });
    });
    expect(await client.get('/Organisation')).toEqual({ ok: true });
    expect(store.read()?.refreshToken).toBe('ref9');
  });

  it('keeps the old tokens and hides secrets when the refresh is refused', async () => {
    const { client, store } = makeClient(() => json({ error: 'invalid_grant' }, 400), { expiresAt: 0 });
    await expect(client.get('/Invoices')).rejects.toThrow(/Connect again/);
    expect(store.read()?.refreshToken).toBe('ref1');
  });
});

describe('rate limits', () => {
  it('waits for Retry-After on 429 and retries', async () => {
    let n = 0;
    const { client, sleep } = makeClient(() => (n++ < 2 ? json({}, 429, { 'retry-after': '7' }) : json({ Invoices: [{ InvoiceID: 'a' }] })));
    expect(await client.get('/Invoices')).toEqual({ Invoices: [{ InvoiceID: 'a' }] });
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenNthCalledWith(1, 7000);
  });

  it('gives up after repeated 429s and stops on the daily limit', async () => {
    const a = makeClient(() => json({}, 429, { 'retry-after': '1' }));
    await expect(a.client.get('/Invoices')).rejects.toMatchObject({ code: 'rate_limited' });
    const b = makeClient(() => json({}, 429, { 'x-rate-limit-problem': 'Day' }));
    await expect(b.client.get('/Invoices')).rejects.toMatchObject({ code: 'daily_limit' });
    expect(b.sleep).not.toHaveBeenCalled();
  });

  it('caches repeated GETs', async () => {
    const { client, fetchMock } = makeClient(() => json({ Accounts: [] }));
    await client.get('/Accounts', { where: 'Type=="BANK"' });
    await client.get('/Accounts', { where: 'Type=="BANK"' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('BankAccountDetails', () => {
  it.each([
    ['IBAN GB29NWBK60161331926819 BIC NWBKGB2L', { kind: 'iban', iban: 'GB29NWBK60161331926819', bic: 'NWBKGB2L' }],
    ['iban: gb29 nwbk 6016 1331 9268 19, swift: nwbkgb2l', { kind: 'iban', iban: 'GB29NWBK60161331926819', bic: 'NWBKGB2L' }],
    ['GB29NWBK60161331926819', { kind: 'iban', iban: 'GB29NWBK60161331926819' }],
    ['SC 601613 AC 31926819', { kind: 'sort', sortCode: '601613', account: '31926819' }],
    ['Sort code: 60-16-13  Account no. 31926819', { kind: 'sort', sortCode: '601613', account: '31926819' }],
    ['60-16-13 31926819', { kind: 'sort', sortCode: '601613', account: '31926819' }],
    ['ABA 021000021 AC 123456789', { kind: 'aba', aba: '021000021', account: '123456789' }],
    ['Routing: 021000021 / Acct 123456789', { kind: 'aba', aba: '021000021', account: '123456789' }],
    ['', { kind: 'unknown' }],
    ['see supplier', { kind: 'unknown' }],
  ])('parses %j', (raw, want) => {
    expect(parseBankDetails(raw)).toMatchObject(want);
  });

  it('round-trips the fixed format and maps to payout columns', () => {
    for (const b of [{ iban: 'GB29NWBK60161331926819', bic: 'NWBKGB2L' }, { sortCode: '601613', account: '31926819' }, { aba: '021000021', account: '123456789' }]) {
      const text = formatBankDetails(b);
      expect(parseBankDetails(formatBankDetails(parseBankDetails(text) as never))).toEqual(parseBankDetails(text));
    }
    expect(toBankColumns(parseBankDetails('SC 601613 AC 31926819'))).toEqual({ account: '31926819', ifscOrIban: '60-16-13', bic: '', mode: 'SWIFT' });
    expect(toBankColumns(parseBankDetails('ABA 021000021 AC 123456789'))).toMatchObject({ ifscOrIban: '021000021', mode: 'ACH' });
  });

  it('generates valid GB IBANs', () => {
    expect(parseBankDetails(gbIban('NWBK', '601613', '31926819')).iban).toBe('GB29NWBK60161331926819');
  });
});

describe('xero dates', () => {
  it('reads both formats', () => {
    expect(xeroDate('2026-11-11T00:00:00')).toBe('2026-11-11');
    expect(xeroDate(`/Date(${Date.UTC(2026, 10, 11)}+0000)/`)).toBe('2026-11-11');
    expect(xeroDate(undefined)).toBe('');
  });
});

// ---- one small org: clean bill, duplicate of a paid bill, credit note, new vendor, changed bank ----
const C = { hf: 'aaaaaaaa-0000-0000-0000-000000000001', kf: 'bbbbbbbb-0000-0000-0000-000000000002', ta: 'cccccccc-0000-0000-0000-000000000003', vc: 'dddddddd-0000-0000-0000-000000000004', li: 'eeeeeeee-0000-0000-0000-000000000005' };
const inv = (id: string, no: string, cid: string, name: string, date: string, due: string, total: number, due2: number, status: string, cur = 'GBP') => ({
  InvoiceID: id, InvoiceNumber: no, Type: 'ACCPAY', Status: status, Contact: { ContactID: cid, Name: name }, DateString: `${date}T00:00:00`, DueDateString: `${due}T00:00:00`,
  Total: total, AmountDue: due2, AmountPaid: total - due2, CurrencyCode: cur, HasAttachments: false,
});
const FIXTURE: BuildInput = {
  openBills: [
    inv('i-hf2', 'INV-20417', C.hf, 'Harlow & Finch Packaging Ltd', '2026-11-11', '2026-12-11', 8420, 8420, 'AUTHORISED'),
    inv('i-kf2', 'KFS-90412', C.kf, 'Kestrel Freight Services Ltd', '2026-11-10', '2026-12-10', 6000, 6000, 'AUTHORISED'),
    inv('i-ta2', 'TA-2026-0381', C.ta, 'Tallis Analytics Ltd', '2026-11-12', '2026-12-12', 14700, 14700, 'AUTHORISED'),
    inv('i-vc1', 'VCL-0001', C.vc, 'Vantage Cloud Labs Ltd', '2026-12-03', '2026-12-13', 48000, 48000, 'AUTHORISED'),
    inv('i-hf3', 'INV-20388', C.hf, 'Harlow & Finch Packaging Ltd', '2026-12-01', '2026-12-30', 6915, 6915, 'AUTHORISED'),
    inv('i-li2', 'LS-4471', C.li, 'Lakeshore Industrial Supply Inc', '2026-11-02', '2026-12-02', 7250, 7250, 'AUTHORISED', 'USD'),
    inv('i-jp', 'JP-1', C.li, 'Lakeshore Industrial Supply Inc', '2026-11-02', '2026-12-02', 100, 100, 'AUTHORISED', 'JPY'),
  ],
  paidBills: [
    inv('i-hf1', 'INV-20388', C.hf, 'Harlow & Finch Packaging Ltd', '2026-09-14', '2026-10-14', 6915, 0, 'PAID'),
    inv('i-kf1', 'KFS-90377', C.kf, 'Kestrel Freight Services Ltd', '2026-10-01', '2026-10-31', 5400, 0, 'PAID'),
    inv('i-ta1', 'TA-2026-0344', C.ta, 'Tallis Analytics Ltd', '2026-09-05', '2026-10-05', 13900, 0, 'PAID'),
  ],
  payments: [
    { PaymentID: 'p1aaaaaa-1', DateString: '2026-10-12T00:00:00', Amount: 6915, Status: 'AUTHORISED', Invoice: { InvoiceID: 'i-hf1', InvoiceNumber: 'INV-20388', Contact: { ContactID: C.hf } } },
    { PaymentID: 'p2bbbbbb-2', DateString: '2026-10-30T00:00:00', Amount: 5400, Reference: 'PMT-310233', Status: 'AUTHORISED', Invoice: { InvoiceID: 'i-kf1', InvoiceNumber: 'KFS-90377', Contact: { ContactID: C.kf } } },
    { PaymentID: 'p3cccccc-3', DateString: '2026-10-05T00:00:00', Amount: 13900, Status: 'AUTHORISED', Invoice: { InvoiceID: 'i-ta1', InvoiceNumber: 'TA-2026-0344' } },
    { PaymentID: 'p4dddddd-4', DateString: '2026-10-05T00:00:00', Amount: 1, Status: 'DELETED', Invoice: { InvoiceID: 'i-ta1', InvoiceNumber: 'TA-2026-0344', Contact: { ContactID: C.ta } } },
  ],
  creditNotes: [{ CreditNoteID: 'cn-1', CreditNoteNumber: 'CN-2207', Reference: 'KFS-90412', Status: 'AUTHORISED', Contact: { ContactID: C.kf }, DateString: '2026-11-24T00:00:00', Total: 750, RemainingCredit: 750 }],
  contacts: [
    { ContactID: C.hf, Name: 'Harlow & Finch Packaging Ltd', EmailAddress: 'accounts@harlowfinch.example', ContactStatus: 'ACTIVE', BankAccountDetails: 'IBAN GB29NWBK60161331926819 BIC NWBKGB2L', Phones: [{ PhoneType: 'DEFAULT', PhoneNumber: '7946 0101', PhoneAreaCode: '20', PhoneCountryCode: '44' }] },
    { ContactID: C.kf, Name: 'Kestrel Freight Services Ltd', EmailAddress: 'accounts@kestrelfreight.example', ContactStatus: 'ACTIVE', BankAccountDetails: 'SC 200401 AC 34981698', PaymentTerms: { Bills: { Day: 45, Type: 'DAYSAFTERBILLDATE' } } },
    { ContactID: C.ta, Name: 'Tallis Analytics Ltd', EmailAddress: 'accounts@tallisanalytics.example', ContactStatus: 'ACTIVE', BankAccountDetails: 'IBAN GB15MIDL40051512345678 BIC MIDLGB22' },
    { ContactID: C.vc, Name: 'Vantage Cloud Labs Ltd', EmailAddress: 'accounts@vantagecloudlabs.example', ContactStatus: 'ACTIVE', BankAccountDetails: 'IBAN GB61CPBK08929910112233 BIC CPBKGB22' },
    { ContactID: C.li, Name: 'Lakeshore Industrial Supply Inc', EmailAddress: 'accounts@lakeshore-industrial.example', ContactStatus: 'ACTIVE', BankAccountDetails: 'ABA 021000021 AC 483920174455' },
  ],
  master: {
    [C.hf]: { bank: 'IBAN GB29NWBK60161331926819 BIC NWBKGB2L', verifiedOn: '2026-02-12' },
    [C.kf]: { bank: 'SC 200401 AC 34981698', verifiedOn: '2026-05-18' },
    [C.ta]: { bank: 'IBAN GB97LOYD30949011223344 BIC LOYDGB2L', verifiedOn: '2026-06-15' },
    [C.li]: { bank: 'ABA 021000021 AC 483920174455', verifiedOn: '2026-03-12' },
  },
  settings: { homeCountry: 'GB', newVendorDays: 30, newVendorLimit: { GBP: 10000, EUR: 10000, USD: 12000 }, runDate: '2026-12-14' },
};

describe('bills to case folder', () => {
  const built = buildCase(FIXTURE);

  it.each(['payment_run.csv', 'vendors.csv', 'ledger.csv', 'policy.yaml'] as const)('%s matches the golden file', (name) => {
    const golden = path.join(import.meta.dirname, 'golden', 'xero', name);
    if (process.env.UPDATE_GOLDEN) fs.writeFileSync(golden, built.files[name]);
    expect(built.files[name]).toBe(fs.readFileSync(golden, 'utf8'));
  });

  it('skips unsupported currencies and keeps the bill to row map', () => {
    expect(built.skipped).toEqual([{ invoiceNumber: 'JP-1', reason: 'currency JPY is not supported' }]);
    expect(built.rows.map((r) => r.invoiceNumber)).toEqual(['LS-4471', 'KFS-90412', 'INV-20417', 'TA-2026-0381', 'VCL-0001', 'INV-20388']);
    expect(built.rows[0]).toMatchObject({ rowId: 1, vendorId: vendorIdOf(C.li), invoiceId: 'i-li2', currency: 'USD' });
  });

  it('loads with loadCase and the checks hold what they should', async () => {
    const dir = path.join(tmp, 'case');
    fs.mkdirSync(dir);
    for (const [n, t] of Object.entries(built.files)) fs.writeFileSync(path.join(dir, n), t);
    const c = await loadCase(dir);
    expect(c.inputProblems).toEqual([]);
    expect(c.payments).toHaveLength(6);
    expect(c.vendors).toHaveLength(5);
    expect(c.ledger.filter((l) => l.docType === 'CN')).toHaveLength(1);
    const r = runChecks(c, { findings: [], extractions: [] });
    const by = new Map(r.decisions.map((d) => [c.payments.find((p) => p.rowId === d.rowId)!.invoiceRefs[0], d]));
    expect(by.get('LS-4471')?.decision).toBe('RELEASE');
    expect(by.get('KFS-90412')?.decision).toBe('ADJUST');
    expect(by.get('KFS-90412')?.payableAmount).toBe(525000);
    expect(by.get('TA-2026-0381')?.decision).toBe('HOLD');
    expect(by.get('VCL-0001')?.decision).toBe('HOLD');
  });
});

describe('sync', () => {
  it('pulls from Xero and writes the case folder, attachments and source.json', async () => {
    const b = FIXTURE;
    const open = b.openBills.map((x) => (x.InvoiceID === 'i-hf2' ? { ...x, HasAttachments: true } : x));
    const calls: string[] = [];
    const { client, store } = makeClient((url) => {
      calls.push(`${url.pathname}${url.search}`);
      const p = url.pathname.replace('/api.xro/2.0', '');
      const where = url.searchParams.get('where') ?? '';
      if (p === '/Invoices') return json({ Invoices: where.includes('AUTHORISED') ? open : b.paidBills });
      if (p === '/Payments') return json({ Payments: b.payments });
      if (p === '/CreditNotes') return json({ CreditNotes: b.creditNotes });
      if (p === '/Contacts') return json({ Contacts: b.contacts });
      if (p === '/Invoices/i-hf2/Attachments') return json({ Attachments: [{ FileName: 'INV-20417.pdf', ContentLength: 5 }] });
      if (p === '/Invoices/i-hf2/Attachments/INV-20417.pdf') return new Response('%PDF-', { status: 200 });
      return json({}, 404);
    });
    fs.mkdirSync(path.join(tmp, 'data'));
    fs.writeFileSync(path.join(tmp, 'data', 'xero-bank-master.json'), JSON.stringify(b.master));
    const res = await syncXero(client, { casesRoot: path.join(tmp, 'uploads', 'xero'), repoRoot: tmp, dataDir: path.join(tmp, 'data'), today: () => new Date('2026-12-14T09:00:00Z'), fetch: (async () => { throw new Error('offline'); }) as unknown as typeof fetch });
    expect(res).toMatchObject({ bills: 6, vendors: 5, documents: 1, inbox: 0 });
    expect(res.caseDir).toBe('uploads/xero/xero-20261214090000');
    const dir = path.join(tmp, res.caseDir);
    expect(fs.readdirSync(dir).sort()).toEqual(['inbox', 'invoices', 'ledger.csv', 'payment_run.csv', 'policy.yaml', 'source.json', 'vendors.csv']);
    expect(fs.readdirSync(path.join(dir, 'invoices'))).toEqual(['INV-20417__INV-20417.pdf']);
    const c = await loadCase(dir);
    expect(c.documents).toEqual(['invoices/INV-20417__INV-20417.pdf']);
    expect(calls.some((u) => u.includes('Contacts') && u.includes('IDs='))).toBe(true);
    expect(store.read()?.lastSync).toBeTruthy();
    expect(JSON.stringify(JSON.parse(fs.readFileSync(path.join(dir, 'source.json'), 'utf8')))).not.toMatch(/acc1|ref1/);
  });
});

describe('write-back', () => {
  it('builds the payment body and short notes', () => {
    expect(paymentBody('inv-1', 'acct-1', 525000, '2026-12-14', 'run-1')).toEqual({ Invoice: { InvoiceID: 'inv-1' }, Account: { AccountID: 'acct-1' }, Amount: 5250, Date: '2026-12-14', Reference: 'Paylock run-1' });
    expect(heldNote({ primaryReason: 'UNVERIFIED_BANK_CHANGE' }, 'run-1')).toBe('HELD: UNVERIFIED_BANK_CHANGE, Paylock run run-1');
    expect(note('x'.repeat(400)).length).toBeLessThan(250);
    expect(adjustNote({ requestedAmount: 600000, payableAmount: 525000, currency: 'GBP', primaryReason: 'CREDIT_NOTE_APPLIED' as never }, 'r1')).toMatch(/^ADJUSTED: paid GBP 5250.00 of 6000.00/);
  });

  it('pays released and adjusted rows, notes held rows, and writes each row once', async () => {
    const runsDir = path.join(tmp, '.runs');
    const runId = '20261214120000-abc123';
    const caseDir = path.join(tmp, 'case');
    fs.mkdirSync(caseDir);
    const rows = [1, 2, 3, 4].map((n) => ({ rowId: n, invoiceId: `inv-${n}`, invoiceNumber: `N${n}`, contactId: 'c', vendorId: 'V', currency: 'GBP', amount: 100, total: 100 }));
    fs.writeFileSync(path.join(caseDir, 'source.json'), JSON.stringify({ source: 'xero', tenantId: 't', orgName: 'o', syncedAt: 'x', rows }));
    fs.mkdirSync(path.join(runsDir, runId), { recursive: true });
    const dec = (rowId: number, decision: string, payable: number, reason?: string) => ({ rowId, vendorId: 'V', decision, primaryReason: reason, requestedAmount: 100000, payableAmount: payable, currency: 'GBP', hits: [], flags: [], needsDualApproval: false });
    fs.writeFileSync(path.join(runsDir, runId, 'decisions.json'), JSON.stringify({ result: { decisions: [dec(1, 'RELEASE', 100000), dec(2, 'ADJUST', 90000, 'CREDIT_NOTE_APPLIED'), dec(3, 'HOLD', 100000, 'BANK_MISMATCH'), dec(4, 'RELEASE', 100000)] } }));
    const store = new Store(runId, runsDir);
    store.setCase(fixtureCase(tmp));
    for (const [rowId, amount, status] of [[1, 100000, 'SUCCESS'], [2, 90000, 'PENDING']] as const) store.addPayout({ runId, rowId, vendorId: 'V', amount, currency: 'GBP', payoutId: `P${rowId}`, status, provider: 'mock', at: '2026-12-14T00:00:00Z' });
    store.db.close();

    const sent: { method: string; path: string; body: unknown }[] = [];
    const { client } = makeClient((url, init) => {
      const p = url.pathname.replace('/api.xro/2.0', '');
      if (init.method === 'GET') return json({ Accounts: [{ AccountID: 'bank-1' }] });
      sent.push({ method: String(init.method), path: p, body: JSON.parse(String(init.body)) });
      return json({});
    });
    const out = await writeBackRun(client, { caseDir, runId, runsDir, today: () => new Date('2026-12-14T10:00:00Z') });
    expect(out).toMatchObject({ paid: [1], adjusted: [2], held: [3], skipped: [{ rowId: 4 }] });
    expect(sent).toEqual([
      { method: 'PUT', path: '/Payments', body: { Invoice: { InvoiceID: 'inv-1' }, Account: { AccountID: 'bank-1' }, Amount: 1000, Date: '2026-12-14', Reference: `Paylock ${runId}` } },
      { method: 'PUT', path: '/Payments', body: { Invoice: { InvoiceID: 'inv-2' }, Account: { AccountID: 'bank-1' }, Amount: 900, Date: '2026-12-14', Reference: `Paylock ${runId}` } },
      { method: 'PUT', path: '/Invoices/inv-2/History', body: { HistoryRecords: [{ Details: expect.stringMatching(/^ADJUSTED: paid GBP 900.00 of 1000.00/) }] } },
      { method: 'PUT', path: '/Invoices/inv-3/History', body: { HistoryRecords: [{ Details: `HELD: BANK_MISMATCH, Paylock run ${runId}` }] } },
    ]);
    const again = await writeBackRun(client, { caseDir, runId, runsDir });
    expect(again).toMatchObject({ paid: [], adjusted: [], held: [] });
    expect(sent).toHaveLength(4);
  });

  it('does nothing for runs that did not come from Xero', async () => {
    const { client } = makeClient(() => json({}));
    expect(await writeBackRun(client, { caseDir: tmp, runId: 'run-000001', runsDir: tmp })).toBeUndefined();
  });
});

describe('routes', () => {
  it('redirects to Xero, reports status without tokens, and disconnects', async () => {
    const { startApi } = await import('../src/api.js');
    const saved = { id: process.env.XERO_CLIENT_ID, secret: process.env.XERO_CLIENT_SECRET, data: process.env.PAYLOCK_DATA_DIR };
    process.env.XERO_CLIENT_ID = 'cid';
    process.env.XERO_CLIENT_SECRET = 'csecret';
    process.env.PAYLOCK_DATA_DIR = tmp;
    new TokenStore(path.join(tmp, 'xero-tokens.json')).write(tokens({ lastSync: '2026-12-14T09:00:00Z' }));
    const server = startApi(0, { auth: 'off', runsDir: path.join(tmp, '.runs') });
    await new Promise((r) => server.once('listening', r));
    const base = `http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
    try {
      const r = await fetch(`${base}/connect/xero`, { redirect: 'manual' });
      expect(r.status).toBe(302);
      const loc = new URL(r.headers.get('location')!);
      expect(loc.hostname).toBe('login.xero.com');
      expect(loc.searchParams.get('state')).toMatch(/^[0-9a-f]{32}$/);
      const s = await fetch(`${base}/connect/xero/status`);
      const text = await s.text();
      expect(JSON.parse(text)).toEqual({ configured: true, connected: true, orgName: 'Demo Co', tenantId: 'tenant-1', lastSync: '2026-12-14T09:00:00Z' });
      expect(text).not.toMatch(/acc1|ref1/);
      expect((await fetch(`${base}/connect/xero/callback?code=x&state=bad`)).status).toBe(400);
      expect((await fetch(`${base}/connect/xero/disconnect`, { method: 'POST' })).status).toBe(200);
      expect(await (await fetch(`${base}/connect/xero/status`)).json()).toMatchObject({ connected: false, orgName: null });
    } finally {
      server.close();
      for (const [k, v] of Object.entries({ XERO_CLIENT_ID: saved.id, XERO_CLIENT_SECRET: saved.secret, PAYLOCK_DATA_DIR: saved.data })) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

describe('seed generations', () => {
  it('names and tags a re-created seed contact', async () => {
    const { genName, genTag } = await import('../src/connectors/xero/seed.js');
    expect(genTag('PL-HF', 0)).toBe('PL-HF');
    expect(genTag('PL-HF', 1)).toBe('PL-HF2');
    expect(genName('Harlow & Finch Packaging Ltd', 1)).toBe('Harlow & Finch Packaging Limited');
    expect(genName('Lakeshore Industrial Supply Inc', 1)).toBe('Lakeshore Industrial Supply, Inc.');
    expect(genName('Brennholt Maschinenbau GmbH', 1)).toBe('Brennholt Maschinenbau GmbH & Co. KG');
    expect(genName('Harlow & Finch Packaging Ltd', 2)).toBe('Harlow & Finch Packaging Limited (2)');
  });
});
